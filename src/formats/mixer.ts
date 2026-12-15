/** Pure filtering, sampling, and session-target resolution for Custom Mixed Exams. */

import type { Question, QuestionType, Quiz } from "./models";

export interface CustomExamFilter {
  /** Restrict to questions coming from these quiz IDs. Empty/undefined includes all provided quizzes. */
  readonly quizIds?: readonly string[];
  /** Allowed question types (mc, free, card). Empty/undefined allows all types. */
  readonly types?: readonly QuestionType[];
  /** Optional topic tags (OR match: question matches if it contains at least one selected tag). */
  readonly tags?: readonly string[];
  /** Maximum number of questions to draw. */
  readonly count: number;
  /** Optional time limit in minutes (null = untimed). */
  readonly timeMin: number | null;
  /** Whether to shuffle the drawn questions (default: true). */
  readonly shuffleQuestions?: boolean;
  /** Optional custom exam title. */
  readonly title?: string;
}

/** Filter questions across quizzes by quiz IDs, question types, and optional topic tags. */
export function filterQuestionsForCustomExam(
  quizzes: readonly Quiz[],
  filter: Pick<CustomExamFilter, "quizIds" | "types" | "tags">,
): Question[] {
  const quizIdSet =
    filter.quizIds && filter.quizIds.length > 0 ? new Set(filter.quizIds) : null;
  const typeSet = filter.types && filter.types.length > 0 ? new Set(filter.types) : null;
  const tagSet =
    filter.tags && filter.tags.length > 0
      ? new Set(filter.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))
      : null;

  const seenIds = new Set<string>();
  const matched: Question[] = [];

  for (const quiz of quizzes) {
    if (quizIdSet && !quizIdSet.has(quiz.quizId)) {
      continue;
    }
    for (const question of quiz.questions) {
      if (seenIds.has(question.questionId)) {
        continue;
      }
      if (typeSet && !typeSet.has(question.type)) {
        continue;
      }
      if (tagSet) {
        const hasTag = question.tags.some((t) => tagSet.has(t.toLowerCase()));
        if (!hasTag) {
          continue;
        }
      }
      seenIds.add(question.questionId);
      matched.push(question);
    }
  }

  return matched;
}

/** Collect all unique tags present across the given quizzes (sorted alphabetically). */
export function collectAvailableTags(quizzes: readonly Quiz[]): string[] {
  const tags = new Set<string>();
  for (const quiz of quizzes) {
    for (const tag of quiz.tags) {
      if (tag) tags.add(tag);
    }
    for (const question of quiz.questions) {
      for (const tag of question.tags) {
        if (tag) tags.add(tag);
      }
    }
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}

/**
 * Build an in-memory synthetic `Quiz` (`quizId: "custom"`) by filtering and randomly sampling
 * questions across one or more vault quizzes. Returns `null` if no questions match.
 */
export function buildCustomExamQuiz(
  quizzes: readonly Quiz[],
  filter: CustomExamFilter,
  rng: () => number = Math.random,
): Quiz | null {
  const pool = filterQuestionsForCustomExam(quizzes, filter);
  if (pool.length === 0) {
    return null;
  }

  const ordered = [...pool];
  const shouldShuffle = filter.shuffleQuestions !== false;
  if (shouldShuffle && ordered.length > 1) {
    for (let i = ordered.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = ordered[i]!;
      ordered[i] = ordered[j]!;
      ordered[j] = tmp;
    }
  }

  const limit = Math.max(1, Math.min(Math.floor(filter.count), ordered.length));
  const selected = ordered.slice(0, limit);

  const mergedTags: string[] = [];
  for (const q of selected) {
    for (const tag of q.tags) {
      if (!mergedTags.includes(tag)) {
        mergedTags.push(tag);
      }
    }
  }

  const countLabel = selected.length === 1 ? "1 question" : `${selected.length} questions`;
  const title = filter.title?.trim() || `Custom Exam – ${countLabel}`;

  return {
    quizId: "custom",
    title,
    questions: selected,
    tags: mergedTags,
    timeMin: filter.timeMin !== null && filter.timeMin > 0 ? Math.floor(filter.timeMin) : null,
    source: null,
    formatVersion: 1,
    path: null,
  };
}
