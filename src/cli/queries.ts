/** Read-only agent queries. Keep filesystem discovery and reporting out of the Obsidian UI. */
import { existsSync } from "node:fs";
import { isAbsolute, join, posix, relative, sep } from "node:path";
import {
  type AnkiSnapshot, type GradedAttemptSource, type Quiz, type Review, type Session,
  classifyAttempt, collectLatestOutcomes, collectPracticedQuestionIds, computeReadiness,
  computeSessionScore, computeWeakTopicTags, examSignalFor, gradingKind, normalizeTag, parseFrontmatter,
  parseQuiz, parseReview, parseSession, pickClosestPath, resolveQuizSubject, validateReview,
} from "../formats";
import { ankiSnapshotFromFrontmatter, ankiStatsPathsFor } from "../hub/subjectSignals";
import { identify, markdown, read } from "./files";

type Command = "pending-reviews" | "profile";
type Run = GradedAttemptSource & { sessionPath: string; reviewPath: string };
type Issue = { path: string; code: string };

function subjectPath(input: string): string {
  const path = posix.normalize(input.replace(/\\/g, "/")).replace(/\/$/, "");
  if (!input.trim() || !path || isAbsolute(input) || /^([A-Za-z]:|\/|\.\.(\/|$))/.test(path)) {
    throw new Error("--subject must be a vault-relative folder. Use . for the vault root.");
  }
  return path === "." ? "" : path;
}

function scan(root: string) {
  const issues: Issue[] = [];
  const quizzes = new Map<string, Quiz[]>();
  const owners = new Map<string, string | null>();
  const sessions: Session[] = [];
  const sessionIds = new Set<string>();
  const reviews = new Map<string, Review>();
  const bySession = new Map<string, string[]>();
  const anki = new Map<string, AnkiSnapshot>();
  const paths = new Set<string>();
  for (const file of [...markdown(root)].sort()) {
    const path = relative(root, file).split(sep).join("/");
    paths.add(path);
    try {
      const text = read(file);
      if (posix.basename(path) === "anki-stats.md") {
        const snapshot = ankiSnapshotFromFrontmatter(parseFrontmatter(text, path).data, path);
        if (snapshot) anki.set(path, snapshot);
        continue;
      }
      switch (identify(path, text, false)) {
        case "quiz": {
          const quiz = parseQuiz(text, path);
          const { folder } = resolveQuizSubject(quiz);
          const group = quizzes.get(folder) ?? [];
          group.push(quiz);
          quizzes.set(folder, group);
          for (const q of quiz.questions) {
            if (owners.has(q.questionId)) {
              owners.set(q.questionId, null);
              issues.push({ path, code: "duplicate_question_id" });
            } else owners.set(q.questionId, folder);
          }
          break;
        }
        case "session": {
          const session = parseSession(text, path);
          if (session.status !== "submitted") break;
          if (/[/\\]/.test(session.sessionId) || sessionIds.has(session.sessionId)) {
            issues.push({ path, code: "invalid_or_duplicate_session_id" });
            break;
          }
          sessionIds.add(session.sessionId);
          sessions.push(session);
          break;
        }
        case "review": {
          const review = parseReview(text, path);
          reviews.set(path, review);
          const candidates = bySession.get(review.sessionId) ?? [];
          candidates.push(path);
          bySession.set(review.sessionId, candidates);
          break;
        }
      }
    } catch {
      // Parser messages can quote note content. Only expose locations in agent reports.
      issues.push({ path, code: "unreadable_or_invalid_note" });
    }
  }

  const runs: Run[] = sessions.map(session => {
    const sessionPath = session.path!;
    const dir = posix.dirname(sessionPath);
    const parent = ["sessions", "sitzungen"].includes(posix.basename(dir)) ? posix.dirname(dir) : dir;
    const siblings = ["reviews", "bewertungen"].map(name => posix.join(parent, name, session.sessionId + ".md"));
    const reviewPath = siblings.find(path => paths.has(path))
      ?? pickClosestPath(bySession.get(session.sessionId) ?? [], sessionPath)
      ?? siblings.find(path => existsSync(join(root, posix.dirname(path)))) ?? siblings[0]!;
    const raw = reviews.get(reviewPath);
    if (paths.has(reviewPath) && raw?.sessionId !== session.sessionId) {
      issues.push({ path: reviewPath, code: "invalid_matching_review" });
    }
    const review = raw?.sessionId === session.sessionId ? validateReview(raw, session) : null;
    return { session, sessionPath, reviewPath, review };
  });
  return { runs, quizzes, owners, issues, anki };
}

function pendingReviews(runs: Run[]) {
  return runs.flatMap(({ session, sessionPath, reviewPath, review }) => {
    const { pendingAnswerIds, unresolvedMcIds } = computeSessionScore(session, review);
    const invalidEntries = (review?.notices ?? []).map(n => ({
      answerId: n.answerId, line: n.line, code: n.kind,
    }));
    if (!pendingAnswerIds.length && !unresolvedMcIds.length && !invalidEntries.length) return [];
    return [{ sessionPath, reviewPath, pendingAnswerIds, unresolvedMcIds, invalidEntries }];
  });
}

function profile(subject: string, quizzes: Quiz[], runs: Run[], anki: AnkiSnapshot | null) {
  const latest = collectLatestOutcomes(runs);
  const practiced = collectPracticedQuestionIds(runs.map(r => r.session));
  const ids = quizzes.flatMap(q => q.questions.map(item => item.questionId));
  const signal = examSignalFor(ids, practiced, latest);
  const readiness = computeReadiness(signal, anki, new Date());
  const weakTopics = computeWeakTopicTags(quizzes, latest, anki?.strugglingIds ?? []);
  const weakQuestionIds = ids.filter(id => latest.get(id) === "weak").sort();
  const weakTags = new Set(quizzes.flatMap(q => q.questions
    .filter(item => latest.get(item.questionId) === "weak")
    .flatMap(item => [...q.tags, ...item.tags].map(normalizeTag))));
  const weakCounts = new Map<string, number>();
  const errorCounts = new Map<string, number>();
  const recommendations: { reviewPath: string; index: number; tags: string[] }[] = [];
  let attempts = 0;
  let gradedAttempts = 0;
  for (const { session, review, reviewPath } of runs) {
    for (const answer of session.answers) {
      if (gradingKind(answer, session.mode) === "skipped") continue;
      attempts++;
      const outcome = classifyAttempt(answer, review, session.mode);
      if (outcome !== null) gradedAttempts++;
      if (outcome === "weak") {
        weakCounts.set(answer.questionId, (weakCounts.get(answer.questionId) ?? 0) + 1);
      }
      for (const slug of review?.entries[answer.answerId]?.errorTypes ?? []) {
        errorCounts.set(slug, (errorCounts.get(slug) ?? 0) + 1);
      }
    }
    review?.recommendations.forEach((rec, index) => {
      const tags = rec.tags.filter(tag => weakTags.has(normalizeTag(tag)));
      if (tags.length) recommendations.push({ reviewPath, index: index + 1, tags });
    });
  }
  return {
    subject: subject || ".", sessions: runs.length, attempts, gradedAttempts,
    ...signal, gradedQuestions: signal.ok + signal.weak,
    coverage: signal.total ? signal.practiced / signal.total : null,
    readiness: { score: readiness.score, light: readiness.light },
    weakTopics, weakQuestionIds,
    repeatedWeak: Object.fromEntries([...weakCounts].filter(([, n]) => n > 1).sort()),
    errorTypes: Object.fromEntries([...errorCounts].sort()), recommendations,
  };
}

export function queryVault(command: Command, root: string, filter?: string) {
  const subject = filter === undefined ? undefined : subjectPath(filter);
  const { runs, quizzes, owners, issues, anki } = scan(root);
  const grouped = new Map<string, Run[]>();
  let unassignedAnswers = 0;
  for (const run of runs) {
    const buckets = new Map<string, Session["answers"]>();
    for (const answer of run.session.answers) {
      const owner = owners.get(answer.questionId);
      if (owner == null) {
        unassignedAnswers++;
        continue;
      }
      const answers = buckets.get(owner) ?? [];
      answers.push(answer);
      buckets.set(owner, answers);
    }
    for (const [folder, answers] of buckets) {
      if (subject !== undefined && folder !== subject) continue;
      const group = grouped.get(folder) ?? [];
      if (answers.length === run.session.answers.length) {
        group.push(run);
      } else {
        const ids = new Set(answers.map(a => a.answerId));
        const review = run.review;
        group.push({
          ...run,
          session: { ...run.session, answers },
          review: review && { ...review, notices: review.notices.filter(n => n.answerId && ids.has(n.answerId)) },
        });
      }
      grouped.set(folder, group);
    }
  }
  if (subject !== undefined && !quizzes.has(subject)) {
    throw new Error("No matching subject. Use a vault-relative quiz subject folder.");
  }
  const meta = { version: 1, ok: issues.length === 0, issues, unassignedAnswers };
  if (command === "pending-reviews") {
    const selected = subject === undefined ? runs : grouped.get(subject) ?? [];
    return { ...meta, command, pending: pendingReviews(selected) };
  }
  const studyFolder = relative(root, __dirname).split(sep).join("/");
  const folders = subject === undefined ? [...quizzes.keys()].sort() : [subject];
  const profiles = folders.map(folder => {
    const snapshot = ankiStatsPathsFor(folder, studyFolder).map(path => anki.get(path)).find(Boolean);
    return profile(folder, quizzes.get(folder)!, grouped.get(folder) ?? [], snapshot ?? null);
  });
  return { ...meta, command, profiles };
}

export function renderQuery(result: ReturnType<typeof queryVault>): string {
  const lines = result.issues.map(i => `${i.path}: ${i.code}`);
  if (result.unassignedAnswers) lines.push(`Vault answers without a unique source: ${result.unassignedAnswers}`);
  if (result.command === "pending-reviews") {
    lines.push(`Sessions needing attention: ${result.pending.length}`);
    for (const r of result.pending) {
      lines.push(`${r.sessionPath} → ${r.reviewPath}`);
      if (r.pendingAnswerIds.length) lines.push("  Missing grades: " + r.pendingAnswerIds.join(", "));
      if (r.unresolvedMcIds.length) lines.push("  Unresolved MC: " + r.unresolvedMcIds.join(", "));
      for (const i of r.invalidEntries) lines.push(`  ${i.code} at line ${i.line ?? "?"} (${i.answerId ?? "?"})`);
    }
  } else {
    for (const p of result.profiles) {
      lines.push(`${p.subject}: ${p.practiced}/${p.total} practiced, ${p.gradedQuestions} graded, ${p.attempts} attempts`);
      lines.push(`  Readiness: ${p.readiness.score ?? "—"} (${p.readiness.light})`);
      if (p.weakQuestionIds.length) lines.push("  Weak questions: " + p.weakQuestionIds.join(", "));
      for (const t of p.weakTopics) lines.push(`  ${t.tag}: ${t.total} weak`);
      for (const [id, n] of Object.entries(p.repeatedWeak)) lines.push(`  ${id}: ${n} weak attempts`);
      for (const [slug, n] of Object.entries(p.errorTypes)) lines.push(`  ${slug}: ${n}`);
      for (const rec of p.recommendations) lines.push(`  ${rec.reviewPath} #${rec.index}: ${rec.tags.join(", ")}`);
    }
    if (!result.profiles.length) lines.push("No quiz subjects found.");
  }
  return lines.join("\n");
}
