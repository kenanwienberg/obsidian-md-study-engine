/**
 * Study Hub dashboard insights derived from data the hub already has (quizzes, graded history,
 * Anki reports, exam dates): weak-topic tags per module, recent activity, the single "next best
 * action" across modules, and coverage per course part of multi-part modules. All pure.
 */

import type { ExamDateInfo } from "./examDates";
import type { AttemptOutcome } from "./mistakes";
import type { Question, Quiz, Session } from "./models";
import type { ExamSignal, Readiness } from "./readiness";
import { isAnswered } from "./coverage";

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

// ---------------------------------------------------------------------------------------------
// Weak-topic tags
// ---------------------------------------------------------------------------------------------

export interface WeakTopicTag {
  readonly tag: string;
  /** Questions with this tag that are weak in mock exams and/or struggling in Anki. */
  readonly total: number;
  readonly examWeak: number;
  readonly ankiStruggling: number;
}

type TaggedQuiz = Pick<Quiz, "tags"> & {
  readonly questions: readonly Pick<Question, "questionId" | "tags">[];
};

export function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#+/, "").toLowerCase();
}

/**
 * The module's most frequent weak topics: tags (set + question tags) counted over questions whose
 * latest graded attempt was weak or that struggle in Anki. A tag on every question of the module
 * (usually the module name) is left out when more specific tags are available.
 */
export function computeWeakTopicTags(
  quizzes: readonly TaggedQuiz[],
  latestOutcomes: ReadonlyMap<string, AttemptOutcome>,
  ankiStrugglingIds: Iterable<string>,
  limit = 3,
): WeakTopicTag[] {
  const tagsByQuestion = new Map<string, Set<string>>();
  for (const quiz of quizzes) {
    for (const question of quiz.questions) {
      const tags = tagsByQuestion.get(question.questionId) ?? new Set<string>();
      for (const raw of [...quiz.tags, ...question.tags]) {
        const tag = normalizeTag(raw);
        if (tag) tags.add(tag);
      }
      tagsByQuestion.set(question.questionId, tags);
    }
  }
  const questionCount = tagsByQuestion.size;
  if (questionCount === 0 || limit <= 0) return [];

  const struggling = new Set(ankiStrugglingIds);
  const tagFrequency = new Map<string, number>();
  const counts = new Map<string, { total: number; examWeak: number; ankiStruggling: number }>();
  for (const [questionId, tags] of tagsByQuestion) {
    for (const tag of tags) tagFrequency.set(tag, (tagFrequency.get(tag) ?? 0) + 1);
    const weak = latestOutcomes.get(questionId) === "weak";
    const anki = struggling.has(questionId);
    if (!weak && !anki) continue;
    for (const tag of tags) {
      const c = counts.get(tag) ?? { total: 0, examWeak: 0, ankiStruggling: 0 };
      c.total += 1;
      if (weak) c.examWeak += 1;
      if (anki) c.ankiStruggling += 1;
      counts.set(tag, c);
    }
  }

  const isUbiquitous = (tag: string): boolean => tagFrequency.get(tag) === questionCount;
  const hasSpecific = [...counts.keys()].some((tag) => !isUbiquitous(tag));
  return [...counts.entries()]
    .filter(([tag]) => !(hasSpecific && isUbiquitous(tag)))
    .map(([tag, c]) => ({ tag, ...c }))
    .sort(
      (a, b) =>
        b.total - a.total || b.examWeak - a.examWeak || a.tag.localeCompare(b.tag),
    )
    .slice(0, limit);
}

// ---------------------------------------------------------------------------------------------
// Activity and freshness
// ---------------------------------------------------------------------------------------------

export interface RecentActivity {
  /** Submitted sessions within the window. */
  readonly sessions: number;
  /** Answered questions across those sessions. */
  readonly answered: number;
  readonly windowDays: number;
  /** Most recent submission of any age (ISO), or null without submitted sessions. */
  readonly lastAt: string | null;
}

type ActivitySession = Pick<Session, "status" | "submittedAt" | "startedAt" | "answers">;

/** Submitted sessions and answered questions in the last `windowDays` days. */
export function computeRecentActivity(
  sessions: readonly ActivitySession[],
  now: Date,
  windowDays = 7,
): RecentActivity {
  const cutoff = now.getTime() - windowDays * MS_PER_DAY;
  let count = 0;
  let answered = 0;
  let lastAt: string | null = null;
  let lastMs = -Infinity;
  for (const session of sessions) {
    if (session.status !== "submitted") continue;
    const at = session.submittedAt ?? session.startedAt;
    const ms = Date.parse(at);
    if (Number.isNaN(ms)) continue;
    if (ms > lastMs) {
      lastMs = ms;
      lastAt = at;
    }
    if (ms < cutoff) continue;
    count += 1;
    answered += session.answers.filter(isAnswered).length;
  }
  return { sessions: count, answered, windowDays, lastAt };
}

/** "just now" (under an hour or in the future), "5h ago", "3d ago"; null for bad timestamps. */
export function formatRelativeAge(isoTimestamp: string | null, now: Date): string | null {
  if (!isoTimestamp) return null;
  const at = Date.parse(isoTimestamp);
  if (Number.isNaN(at)) return null;
  const diff = now.getTime() - at;
  if (diff < MS_PER_HOUR) return "just now";
  if (diff < MS_PER_DAY) return `${Math.floor(diff / MS_PER_HOUR)}h ago`;
  return `${Math.floor(diff / MS_PER_DAY)}d ago`;
}

// ---------------------------------------------------------------------------------------------
// Next best action
// ---------------------------------------------------------------------------------------------

export type NextActionKind =
  | "open-exam-note"
  | "mistakes"
  | "anki-struggling"
  | "unpracticed"
  | "mixed";

/** What the recommendation needs from a dashboard module. */
export interface NextActionModule {
  readonly key: string;
  readonly name: string;
  readonly examDate: Pick<ExamDateInfo, "daysLeft" | "notePath">;
  readonly readiness: Pick<Readiness, "light" | "score">;
  readonly attention: boolean;
  readonly signal: ExamSignal;
  /** Struggling Anki cards of the module (from `anki-stats.md`), if a report exists. */
  readonly anki?: { readonly struggling: number } | null;
  /** Valid quiz sets in the module. */
  readonly setsCount: number;
}

export type NextBestAction =
  | {
      readonly kind: NextActionKind;
      readonly moduleKey: string;
      readonly moduleName: string;
      /** Button label, e.g. "Repeat mistakes (4)". */
      readonly cta: string;
      /** Short reason, e.g. "Exam in 5d · 54% ready". */
      readonly reason: string;
      /** Questions or cards the action covers (mistakes, struggles, unpracticed), if any. */
      readonly count: number | null;
      /** Exam note to open for "open-exam-note". */
      readonly notePath: string | null;
    }
  | {
      readonly kind: "on-track";
      readonly reason: string;
    };

function struggles(m: NextActionModule): number {
  return m.anki?.struggling ?? 0;
}

function scoreOf(m: NextActionModule): number {
  return m.readiness.score ?? -1;
}

function byName(a: NextActionModule, b: NextActionModule): number {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

function soonestFirst(a: NextActionModule, b: NextActionModule): number {
  return (
    (a.examDate.daysLeft ?? Infinity) - (b.examDate.daysLeft ?? Infinity) ||
    scoreOf(a) - scoreOf(b) ||
    byName(a, b)
  );
}

function examPhrase(daysLeft: number | null): string | null {
  if (daysLeft === null || daysLeft < 0) return null;
  if (daysLeft === 0) return "Exam today";
  if (daysLeft === 1) return "Exam tomorrow";
  return `Exam in ${daysLeft}d`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function actionFor(m: NextActionModule): NextBestAction {
  const parts: string[] = [];
  const exam = examPhrase(m.examDate.daysLeft);
  if (exam) parts.push(exam);
  parts.push(m.readiness.score === null ? "not started" : `${m.readiness.score}% ready`);
  const base = { moduleKey: m.key, moduleName: m.name, notePath: null };

  if (m.setsCount === 0 && m.examDate.notePath) {
    return {
      ...base,
      kind: "open-exam-note",
      cta: "Open exam note",
      reason: [...parts, "no sets yet"].join(" · "),
      count: null,
      notePath: m.examDate.notePath,
    };
  }
  if (m.signal.weak > 0) {
    return {
      ...base,
      kind: "mistakes",
      cta: `Repeat mistakes (${m.signal.weak})`,
      reason: [...parts, plural(m.signal.weak, "weak question")].join(" · "),
      count: m.signal.weak,
    };
  }
  if (struggles(m) > 0) {
    return {
      ...base,
      kind: "anki-struggling",
      cta: `Drill Anki struggles (${struggles(m)})`,
      reason: [...parts, plural(struggles(m), "struggling card")].join(" · "),
      count: struggles(m),
    };
  }
  const unpracticed = m.signal.total - m.signal.practiced;
  if (unpracticed > 0) {
    return {
      ...base,
      kind: "unpracticed",
      cta: "Practice new questions",
      reason: [...parts, `${unpracticed} not practiced`].join(" · "),
      count: unpracticed,
    };
  }
  return { ...base, kind: "mixed", cta: "Mixed exam", reason: parts.join(" · "), count: null };
}

/**
 * The one recommendation for the dashboard banner:
 * 1. modules needing attention (exam within two weeks, not green), soonest exam first;
 * 2. other non-green modules with an upcoming exam, soonest first;
 * 3. non-green modules without an exam date: those with mistakes or Anki struggles first (most
 *    first), then the lowest readiness.
 * Modules whose exam already passed are not recommended. When nothing qualifies, "on-track"
 * (or null when there is no module with sets at all).
 */
export function pickNextBestAction(modules: readonly NextActionModule[]): NextBestAction | null {
  const actionable = modules.filter(
    (m) =>
      m.readiness.light !== "green" &&
      (m.setsCount > 0 || m.examDate.notePath !== null) &&
      !(m.examDate.daysLeft !== null && m.examDate.daysLeft < 0),
  );

  const attention = actionable.filter((m) => m.attention).sort(soonestFirst);
  const upcoming = actionable
    .filter((m) => !m.attention && m.examDate.daysLeft !== null)
    .sort(soonestFirst);
  const undated = actionable.filter((m) => m.examDate.daysLeft === null);
  const withIssues = undated
    .filter((m) => m.signal.weak + struggles(m) > 0)
    .sort(
      (a, b) =>
        b.signal.weak + struggles(b) - (a.signal.weak + struggles(a)) ||
        scoreOf(a) - scoreOf(b) ||
        byName(a, b),
    );
  const rest = undated
    .filter((m) => m.signal.weak + struggles(m) === 0)
    .sort((a, b) => scoreOf(a) - scoreOf(b) || byName(a, b));

  const picked = attention[0] ?? upcoming[0] ?? withIssues[0] ?? rest[0];
  if (picked) return actionFor(picked);

  const withSets = modules.filter((m) => m.setsCount > 0);
  if (withSets.length === 0) return null;
  return {
    kind: "on-track",
    reason:
      withSets.length === 1
        ? `${withSets[0]?.name ?? "Your module"} is on track`
        : `All ${withSets.length} modules are on track`,
  };
}

// ---------------------------------------------------------------------------------------------
// Course-part coverage
// ---------------------------------------------------------------------------------------------

/** A course part of a module, from an exam note's `parts` list or the module's folders. */
export interface PartDefinition {
  readonly name: string;
  readonly tags?: readonly string[];
  /** Folder relative to the module folder (or a full vault path). */
  readonly folder?: string;
  /** Relative weight in the exam, if given (e.g. 60 / 40). */
  readonly weight?: number;
}

/**
 * Parse an exam note's `parts` frontmatter: a list of names, or of objects with `name` and
 * optional `tag` / `tags`, `folder` and `weight`. Invalid entries are skipped.
 */
export function parsePartDefinitions(value: unknown): PartDefinition[] {
  if (!Array.isArray(value)) return [];
  const parts: PartDefinition[] = [];
  for (const item of value as unknown[]) {
    if (typeof item === "string") {
      if (item.trim()) parts.push({ name: item.trim() });
      continue;
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj["name"] === "string" ? obj["name"].trim() : "";
    if (!name) continue;
    const tags = [
      ...(typeof obj["tag"] === "string" ? [obj["tag"]] : []),
      ...(Array.isArray(obj["tags"])
        ? (obj["tags"] as unknown[]).filter((t): t is string => typeof t === "string")
        : []),
    ]
      .map(normalizeTag)
      .filter(Boolean);
    const folder = typeof obj["folder"] === "string" ? obj["folder"].trim() : "";
    const weight = typeof obj["weight"] === "number" ? obj["weight"] : Number.NaN;
    parts.push({
      name,
      ...(tags.length > 0 ? { tags } : {}),
      ...(folder ? { folder } : {}),
      ...(Number.isFinite(weight) && weight > 0 ? { weight } : {}),
    });
  }
  return parts;
}

export interface PartCoverage {
  readonly name: string;
  readonly weight: number | null;
  readonly setsCount: number;
  /** Distinct questions in the part's sets. */
  readonly total: number;
  readonly practiced: number;
  readonly weak: number;
}

type PartQuiz = Pick<Quiz, "quizId" | "title" | "tags" | "source" | "path"> & {
  readonly questions: readonly Pick<Question, "questionId" | "tags">[];
};

export interface PartCoverageInput {
  /** The module (subject) folder. */
  readonly moduleFolder: string;
  readonly quizzes: readonly PartQuiz[];
  readonly practicedIds: ReadonlySet<string>;
  readonly latestOutcomes: ReadonlyMap<string, AttemptOutcome>;
  /** `parts` from the module's exam note. */
  readonly examNoteParts?: readonly PartDefinition[];
  /** Direct child content folders of the module folder. */
  readonly contentSubfolders?: readonly string[];
}

const STOP_WORDS = new Set([
  "und",
  "oder",
  "in",
  "im",
  "der",
  "die",
  "das",
  "den",
  "des",
  "dem",
  "fuer",
  "mit",
  "von",
  "zu",
  "and",
  "or",
  "of",
  "the",
  "for",
  "to",
]);
const MIN_STEM = 5;
const QUIZ_FOLDERS = new Set(["quizzes", "quizze"]);

/** Lowercase with German umlauts folded (ä → ae, ö → oe, ü → ue, ß → ss). */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss");
}

function tokens(text: string): string[] {
  return foldText(text)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0);
}

/** Matching stems of a part name: words of at least five letters that are not stop words. */
export function partStems(name: string): string[] {
  return [...new Set(tokens(name).filter((t) => t.length >= MIN_STEM && !STOP_WORDS.has(t)))];
}

/** 2 for the same word, 1 when one is a prefix of the other ("handels" / "handelsregister"), else 0. */
function stemScore(stem: string, token: string): number {
  if (token.length < MIN_STEM) return 0;
  if (token === stem) return 2;
  return token.startsWith(stem) || stem.startsWith(token) ? 1 : 0;
}

function normalizePath(p: string): string {
  return p
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
}

/** Path of a quiz below its module folder, e.g. "quizzes/Makro/set.md". */
function relativeQuizPath(quiz: PartQuiz, moduleFolder: string): string | null {
  if (!quiz.path) return null;
  const path = normalizePath(quiz.path);
  const folder = normalizePath(moduleFolder);
  if (!folder) return path;
  return path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : null;
}

/** The subfolder of `quizzes/` a quiz lives in ("quizzes/<sub>/set.md" → "<sub>"). */
function nestedQuizSubpart(rel: string | null): string | null {
  if (!rel) return null;
  const segments = rel.split("/");
  if (segments.length < 3) return null;
  return QUIZ_FOLDERS.has((segments[0] ?? "").toLowerCase()) ? (segments[1] ?? null) : null;
}

function folderMatches(part: PartDefinition, quiz: PartQuiz, rel: string | null): boolean {
  if (!part.folder) return false;
  const folder = normalizePath(part.folder);
  if (!folder) return false;
  const lower = folder.toLowerCase();
  if (rel) {
    const relLower = rel.toLowerCase();
    if (relLower.startsWith(`${lower}/`)) return true;
    const sub = nestedQuizSubpart(rel);
    if (sub && sub.toLowerCase() === lower) return true;
  }
  return quiz.path ? normalizePath(quiz.path).toLowerCase().startsWith(`${lower}/`) : false;
}

function quizTags(quiz: PartQuiz): Set<string> {
  const tags = new Set<string>();
  for (const t of quiz.tags) tags.add(normalizeTag(t));
  for (const q of quiz.questions) for (const t of q.tags) tags.add(normalizeTag(t));
  tags.delete("");
  return tags;
}

function resolveParts(
  input: Pick<PartCoverageInput, "moduleFolder" | "quizzes" | "examNoteParts" | "contentSubfolders">,
): PartDefinition[] {
  const explicit = input.examNoteParts ?? [];
  if (explicit.length >= 2) return [...explicit];

  const nested: string[] = [];
  for (const quiz of input.quizzes) {
    const sub = nestedQuizSubpart(relativeQuizPath(quiz, input.moduleFolder));
    if (sub && !nested.includes(sub)) nested.push(sub);
  }
  if (nested.length >= 2) {
    return nested
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((name) => ({ name, folder: name }));
  }

  const content = input.contentSubfolders ?? [];
  if (content.length >= 2) return content.map((name) => ({ name, folder: name }));
  return [];
}

function matchPart(
  parts: readonly PartDefinition[],
  quiz: PartQuiz,
  rel: string | null,
): number {
  const byFolder = parts.findIndex((p) => folderMatches(p, quiz, rel));
  if (byFolder !== -1) return byFolder;

  const tags = quizTags(quiz);
  const byTag = parts.findIndex((p) => (p.tags ?? []).some((t) => tags.has(normalizeTag(t))));
  if (byTag !== -1) return byTag;

  const quizTokens = [
    ...[...tags].flatMap(tokens),
    ...tokens(quiz.title),
    ...tokens(quiz.source ?? ""),
    ...tokens(quiz.quizId),
  ];
  let best = -1;
  let bestScore = 0;
  parts.forEach((part, index) => {
    let score = 0;
    for (const stem of partStems(part.name)) {
      score += Math.max(0, ...quizTokens.map((token) => stemScore(stem, token)));
    }
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  });
  return best;
}

/**
 * The module's course parts (see `computePartCoverage` for where they come from) and the part
 * each set belongs to (index into `parts`, -1 when no part matches). Fewer than two parts →
 * `parts: []`.
 */
export function assignQuizzesToParts(
  input: Pick<PartCoverageInput, "moduleFolder" | "quizzes" | "examNoteParts" | "contentSubfolders">,
): { parts: PartDefinition[]; partIndexByQuizId: Map<string, number> } {
  const parts = resolveParts(input);
  const partIndexByQuizId = new Map<string, number>();
  if (parts.length < 2) return { parts: [], partIndexByQuizId };
  for (const quiz of input.quizzes) {
    partIndexByQuizId.set(
      quiz.quizId,
      matchPart(parts, quiz, relativeQuizPath(quiz, input.moduleFolder)),
    );
  }
  return { parts, partIndexByQuizId };
}

/**
 * Coverage per course part of a module, so a part without any sets stands out. Parts come from
 * the exam note's `parts` (2+), else from 2+ subfolders of `quizzes/`, else from 2+ content
 * folders of the module. Each set goes to one part: by folder, then by tag, then by words of the
 * part name found in the set's tags, title, source or ID (same word scores higher than a shared
 * prefix; ties go to the earlier part). Fewer than two parts → `[]`.
 */
export function computePartCoverage(input: PartCoverageInput): PartCoverage[] {
  const { parts, partIndexByQuizId } = assignQuizzesToParts(input);
  if (parts.length < 2) return [];

  const buckets = parts.map(() => ({ sets: 0, ids: new Set<string>() }));
  for (const quiz of input.quizzes) {
    const bucket = buckets[partIndexByQuizId.get(quiz.quizId) ?? -1];
    if (!bucket) continue;
    bucket.sets += 1;
    for (const q of quiz.questions) bucket.ids.add(q.questionId);
  }

  return parts.map((part, i) => {
    const ids = buckets[i]?.ids ?? new Set<string>();
    let practiced = 0;
    let weak = 0;
    for (const id of ids) {
      if (input.practicedIds.has(id)) practiced += 1;
      if (input.latestOutcomes.get(id) === "weak") weak += 1;
    }
    return {
      name: part.name,
      weight: part.weight ?? null,
      setsCount: buckets[i]?.sets ?? 0,
      total: ids.size,
      practiced,
      weak,
    };
  });
}
