/** Pick the questions of a graded session that still need practice, for pushing to Anki. */

import { type Question, type Quiz, type Review, type Session, classifyAttempt } from "../formats";
import type { AnkiPushItem } from "./ankiConnect";

export type AnkiSourceQuiz = Pick<Quiz, "quizId" | "title" | "tags" | "path" | "questions">;

/** Question IDs whose answer in this session was weak (missed, partial or guessed). */
export function weakQuestionIdsOfSession(session: Session, review: Review | null): string[] {
  const ids: string[] = [];
  for (const answer of session.answers) {
    if (classifyAttempt(answer, review, session.mode) === "weak" && !ids.includes(answer.questionId)) {
      ids.push(answer.questionId);
    }
  }
  return ids;
}

/**
 * Pair each weak question with its source quiz, so cards in a mixed exam land in the deck of the
 * set they came from. Questions whose source set can't be found are skipped.
 */
export function collectMistakeAnkiItems(
  session: Session,
  review: Review | null,
  questionsById: ReadonlyMap<string, Question>,
  quizzes: readonly AnkiSourceQuiz[],
): AnkiPushItem[] {
  const items: AnkiPushItem[] = [];
  for (const questionId of weakQuestionIdsOfSession(session, review)) {
    const question = questionsById.get(questionId);
    if (!question) continue;
    const quiz =
      quizzes.find((candidate) => candidate.quizId === question.quizId) ??
      quizzes.find((candidate) => candidate.questions.some((q) => q.questionId === questionId));
    if (quiz) items.push({ quiz, question });
  }
  return items;
}
