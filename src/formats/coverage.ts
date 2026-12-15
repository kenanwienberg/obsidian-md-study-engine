/**
 * "Material covered": which questions of a set were already answered in a submitted session.
 * Derived from existing session notes only; no extra state file. Meant for the last weeks before
 * an exam ("have I been through every lecture once?"), not for long-term scheduling.
 */

import type { Answer, Session } from "./models";

/** An answer counts once something was given: an MC selection or non-empty free/card text. */
export function isAnswered(answer: Answer): boolean {
  if (answer.type === "mc") return answer.selected.length > 0;
  return answer.answerText !== null && answer.answerText.trim() !== "";
}

/** Question IDs answered in at least one submitted session (set runs and mixed exams alike). */
export function collectPracticedQuestionIds(sessions: readonly Session[]): Set<string> {
  const practiced = new Set<string>();
  for (const session of sessions) {
    if (session.status !== "submitted") continue;
    for (const answer of session.answers) {
      if (isAnswered(answer)) practiced.add(answer.questionId);
    }
  }
  return practiced;
}

export interface Coverage {
  readonly practiced: number;
  readonly total: number;
}

export function computeCoverage(
  questionIds: Iterable<string>,
  practiced: ReadonlySet<string>,
): Coverage {
  let total = 0;
  let done = 0;
  for (const id of questionIds) {
    total += 1;
    if (practiced.has(id)) done += 1;
  }
  return { practiced: done, total };
}

export function addCoverage(a: Coverage, b: Coverage): Coverage {
  return { practiced: a.practiced + b.practiced, total: a.total + b.total };
}

/** Short label, e.g. "5/7 practiced" or "all practiced". */
export function formatCoverage(coverage: Coverage): string {
  if (coverage.total > 0 && coverage.practiced === coverage.total) return "all practiced";
  return `${coverage.practiced}/${coverage.total} practiced`;
}
