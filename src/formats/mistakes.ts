/**
 * "Repeat mistakes": derive which questions still need practice from existing session and review
 * notes. No extra state file and no scheduling algorithm: the latest graded attempt of a question
 * decides. A question stays in the pool until it is answered correctly (and confidently) once.
 */

import { gradingKind } from "./review";
import type { Answer, Review, Session } from "./models";

export interface GradedAttemptSource {
  readonly session: Session;
  readonly review: Review | null;
}

export type AttemptOutcome = "weak" | "ok";

/**
 * Outcome of one answer, or `null` when it is not graded yet (open answer without review points).
 * MC: incorrect or marked "guessed" counts as weak. Free/card: fewer points than the maximum.
 */
export function classifyAttempt(answer: Answer, review: Review | null, mode: Session["mode"] = "exam"): AttemptOutcome | null {
  const kind = gradingKind(answer, mode);
  if (kind === "skipped" || kind === "unresolved") return null;
  if (kind === "blank") return "weak";
  if (kind === "mc") {
    return answer.result === "correct" && !answer.guessed ? "ok" : "weak";
  }
  const entry = review?.entries[answer.answerId];
  if (!entry || entry.points === null) return null;
  return entry.points < answer.maxPoints - 1e-9 ? "weak" : "ok";
}

/**
 * Outcome of the most recent graded attempt per question ID (submitted sessions only).
 * Questions without any graded attempt are absent from the map.
 */
export function collectLatestOutcomes(
  history: readonly GradedAttemptSource[],
): Map<string, AttemptOutcome> {
  const submitted = history
    .filter((h) => h.session.status === "submitted")
    .map((h) => ({ ...h, at: h.session.submittedAt ?? h.session.startedAt }))
    .sort((a, b) => a.at.localeCompare(b.at));

  const latest = new Map<string, AttemptOutcome>();
  for (const { session, review } of submitted) {
    for (const answer of session.answers) {
      const outcome = classifyAttempt(answer, review, session.mode);
      if (outcome !== null) {
        latest.set(answer.questionId, outcome);
      }
    }
  }
  return latest;
}

/** Question IDs whose most recent graded attempt (submitted sessions only) was weak. */
export function collectWeakQuestionIds(history: readonly GradedAttemptSource[]): Set<string> {
  const weak = new Set<string>();
  for (const [questionId, outcome] of collectLatestOutcomes(history)) {
    if (outcome === "weak") weak.add(questionId);
  }
  return weak;
}
