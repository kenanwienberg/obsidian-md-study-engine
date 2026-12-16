import { createFormatError, type FormatError } from "./common";
import type { Quiz, Review, Session } from "./models";
import { computeSessionScore } from "./review";

export interface Diagnostic extends FormatError {
  severity: "error" | "warning";
}

export function diagnostic(error: FormatError, severity: Diagnostic["severity"] = "error"): Diagnostic {
  return { ...error, severity };
}

export function checkRubrics(quiz: Quiz): Diagnostic[] {
  const issues: Diagnostic[] = [];
  for (const q of quiz.questions) {
    if (q.type !== "free") continue;
    const issue = (message: string) => createFormatError(message, quiz.path, q.line, q.questionId);
    if (!q.rubricMd?.trim()) {
      issues.push(diagnostic(issue("Missing or empty ### Rubric.")));
      continue;
    }
    // Only add explicit leading weights when every nonempty line is a weighted bullet.
    if (/\b(?:je|pro|per|each|max|maximum|bis zu|up to)\b/i.test(q.rubricMd)) continue;
    const weights = q.rubricMd.split("\n").filter(line => line.trim()).map(line =>
      /^[-*]\s+(\d+(?:[.,]\d+)?)\s*(?:pts?|points?|pkt|punkte?)\b/i.exec(line)?.[1]);
    if (weights.every(w => w !== undefined)) {
      const sum = weights.reduce((n, w) => n + Number(w.replace(",", ".")), 0);
      if (Math.abs(sum - q.points) > 1e-8) {
        issues.push(diagnostic(issue(`Rubric weights total ${sum}, expected ${q.points}. Check manually.`), "warning"));
      }
    }
  }
  return issues;
}

export function checkReview(
  review: Review, session: Session, strict: boolean, catalog?: ReadonlySet<string>,
): Diagnostic[] {
  const issues = review.notices.map(n => diagnostic(
    createFormatError(n.message, review.path, n.line, n.answerId), strict ? "error" : "warning",
  ));
  if (!strict) return issues;
  function fail(message: string, id: string | null = null) {
    issues.push(diagnostic(createFormatError(message, review.path, id ? review.entries[id]?.line ?? null : null, id)));
  }
  if (session.status !== "submitted") fail("Review requires a submitted session.");
  const score = computeSessionScore(session, review);
  for (const id of score.pendingAnswerIds) fail("Missing valid grade.", id);
  for (const id of score.unresolvedMcIds) {
    issues.push(diagnostic(createFormatError("MC result unavailable. Check the source quiz.",
      session.path, null, id), "warning"));
  }
  const tags = new Set(session.answers.flatMap(a => a.tags));
  for (const a of session.answers) {
    const entry = review.entries[a.answerId];
    if (!entry) continue;
    if (!entry.feedbackMd.trim()) fail("Missing ### Feedback.", a.answerId);
    for (const slug of entry.errorTypes) {
      if (catalog && !catalog.has(slug)) fail(`Unknown error type '${slug}'.`, a.answerId);
    }
  }
  if (review.overallPointsText !== null && score.unresolvedMcIds.length) {
    fail("Omit Overall points while an MC result is unresolved.");
  } else if (review.overallPointsText !== null) {
    const m = /^(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)$/.exec(review.overallPointsText.trim());
    if (!m || [score.earnedPoints, score.maxPoints].some((v,i) =>
      Math.abs(Number(m[i+1]!.replace(",", ".")) - v) > 1e-8)) {
      fail(`Expected Overall points: ${score.earnedPoints} / ${score.maxPoints}.`);
    }
  }
  if (review.recommendations.length < 2 || review.recommendations.length > 5) {
    fail("Provide 2–5 recommendations with trailing topic tags.");
  }
  review.recommendations.forEach((rec, i) => {
    if (!rec.tags.length || rec.tags.some(tag => tags.size && !tags.has(tag))) {
      fail(`Recommendation ${i+1}: use trailing backtick tags from the session.`);
    }
  });
  return issues;
}
