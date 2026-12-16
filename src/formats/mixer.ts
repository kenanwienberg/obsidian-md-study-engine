/** Pure filtering, point/folder-balanced sampling, and session-target resolution for Custom Mixed Exams. */

import type { Question, QuestionType, Quiz } from "./models";

/** `quiz_id` of mixed custom exams; their questions come from several source quizzes. */
export const CUSTOM_QUIZ_ID = "custom";

export type CustomExamTargetMode = "count" | "points";

export interface CustomExamFilter {
  /** Restrict to questions coming from these quiz IDs. Empty/undefined includes all provided quizzes. */
  readonly quizIds?: readonly string[];
  /** Allowed question types (mc, free, card). Empty/undefined allows all types. */
  readonly types?: readonly QuestionType[];
  /** Optional topic tags (OR match: question matches if it contains at least one selected tag). */
  readonly tags?: readonly string[];
  /** Optional allow-list of question IDs (e.g. "repeat mistakes"). Undefined allows all questions. */
  readonly onlyQuestionIds?: ReadonlySet<string>;
  /**
   * Only questions that struggled in Anki (`ankiStrugglingIds`). Like the other focus options it
   * is unioned with `onlyQuestionIds`: with both set, a question qualifies if it is in either.
   */
  readonly onlyAnkiStruggling?: boolean;
  readonly ankiStrugglingIds?: ReadonlySet<string>;
  /** Draw by question count (default) or by target total points (e.g. 60 or 120 pts). */
  readonly targetMode?: CustomExamTargetMode;
  /** Maximum number of questions to draw when targetMode === "count". */
  readonly count: number;
  /** Target total points when targetMode === "points" (e.g. 60 pts for a 60-min exam). */
  readonly targetPoints?: number;
  /** Split target count/points evenly across selected subject/module folders (ideal for 2x60 pt combined exams). */
  readonly balanceByFolder?: boolean;
  /** Optional explicit folder key per quizId for balancing (defaults to parent folder of quiz.path). */
  readonly folderByQuizId?: ReadonlyMap<string, string>;
  /**
   * Optional relative weight per balancing key (e.g. course parts 60 / 40). Keys without a weight
   * get none of the budget and only fill up what the weighted groups could not supply.
   * Undefined: every group gets an equal share.
   */
  readonly folderWeights?: ReadonlyMap<string, number>;
  /** Automatically set time limit to 1 minute per point (rounded up, min 1 min) based on drawn questions. */
  readonly autoTimeFromPoints?: boolean;
  /** Explicit time limit in minutes (used when autoTimeFromPoints is false; null = untimed). */
  readonly timeMin: number | null;
  /** Whether to shuffle the drawn questions (default: true). */
  readonly shuffleQuestions?: boolean;
  /** Optional custom exam title. */
  readonly title?: string;
}

export interface PoolStats {
  readonly totalQuestions: number;
  readonly totalPoints: number;
  readonly mcCount: number;
  readonly freeCount: number;
  readonly cardCount: number;
}

/** Filter questions across quizzes by quiz IDs, question types, and optional topic tags. */
export function filterQuestionsForCustomExam(
  quizzes: readonly Quiz[],
  filter: Pick<
    CustomExamFilter,
    "quizIds" | "types" | "tags" | "onlyQuestionIds" | "onlyAnkiStruggling" | "ankiStrugglingIds"
  >,
): Question[] {
  const quizIdSet =
    filter.quizIds && filter.quizIds.length > 0 ? new Set(filter.quizIds) : null;
  const typeSet = filter.types && filter.types.length > 0 ? new Set(filter.types) : null;
  const tagSet =
    filter.tags && filter.tags.length > 0
      ? new Set(filter.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))
      : null;

  const ankiIds = filter.onlyAnkiStruggling ? (filter.ankiStrugglingIds ?? new Set<string>()) : null;
  const inFocus = (questionId: string): boolean => {
    if (!filter.onlyQuestionIds && !ankiIds) return true;
    return (
      (filter.onlyQuestionIds?.has(questionId) ?? false) || (ankiIds?.has(questionId) ?? false)
    );
  };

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
      if (!inFocus(question.questionId)) {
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

/** Compute question count, type breakdown, and total points for a question pool. */
export function summarizeQuestionPool(questions: readonly Question[]): PoolStats {
  let totalPoints = 0;
  let mcCount = 0;
  let freeCount = 0;
  let cardCount = 0;

  for (const q of questions) {
    totalPoints += q.points;
    if (q.type === "mc") mcCount += 1;
    else if (q.type === "free") freeCount += 1;
    else cardCount += 1;
  }

  return {
    totalQuestions: questions.length,
    totalPoints: Math.round(totalPoints * 100) / 100,
    mcCount,
    freeCount,
    cardCount,
  };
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

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i]!;
    items[i] = items[j]!;
    items[j] = tmp;
  }
  return items;
}

function drawByPoints(pool: readonly Question[], targetPoints: number): Question[] {
  const budget = Math.max(0.5, targetPoints);
  const picked: Question[] = [];
  let sum = 0;

  for (const q of pool) {
    if (sum + q.points <= budget + 1e-9) {
      picked.push(q);
      sum += q.points;
    }
    if (sum >= budget - 1e-9) {
      break;
    }
  }

  // Ensure at least one question is drawn if every single question exceeded the tiny budget
  if (picked.length === 0 && pool.length > 0) {
    picked.push(pool[0]!);
  }
  return picked;
}

function defaultFolderKey(quiz: Quiz): string {
  if (!quiz.path) return quiz.quizId;
  const norm = quiz.path.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? "/" : norm.slice(0, idx);
}

/** Share of the budget per balancing group: by `weights` if any group has one, else equal. */
function folderShares(keys: readonly string[], weights?: ReadonlyMap<string, number>): number[] {
  const raw = keys.map((k) => {
    const w = weights?.get(k);
    return w !== undefined && Number.isFinite(w) && w > 0 ? w : 0;
  });
  const sum = raw.reduce((a, b) => a + b, 0);
  if (!weights || sum <= 0) return keys.map(() => 1 / keys.length);
  return raw.map((w) => w / sum);
}

/** Whole question counts per group that add up to `total` (largest remainder first, ties by order). */
function countQuotas(total: number, shares: readonly number[]): number[] {
  const exact = shares.map((s) => s * total);
  const quotas = exact.map(Math.floor);
  let left = total - quotas.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, frac: x - Math.floor(x), share: shares[i]! }))
    .filter((o) => o.share > 0)
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    quotas[o.i]! += 1;
    left -= 1;
  }
  return quotas;
}

/**
 * Build an in-memory synthetic `Quiz` (`quizId: "custom"`) by filtering and sampling questions
 * across one or more vault quizzes. Supports count or target-points sampling, optional balanced
 * drawing across selected subject folders (e.g. 2x60 pt combined exams), and 1 pt = 1 min auto-timing.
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

  const targetMode: CustomExamTargetMode = filter.targetMode ?? "count";
  const shouldShuffle = filter.shuffleQuestions !== false;

  const folderMap = new Map<string, string>();
  for (const quiz of quizzes) {
    folderMap.set(quiz.quizId, filter.folderByQuizId?.get(quiz.quizId) ?? defaultFolderKey(quiz));
  }

  let selected: Question[] = [];

  // Group by folder when balancing across multiple folders
  const byFolder = new Map<string, Question[]>();
  for (const q of pool) {
    const folder = folderMap.get(q.quizId) ?? q.quizId;
    const list = byFolder.get(folder);
    if (list) list.push(q);
    else byFolder.set(folder, [q]);
  }

  if (filter.balanceByFolder && byFolder.size > 1) {
    const folderKeys = [...byFolder.keys()];
    const folderBuckets = [...byFolder.values()].map((list) =>
      shouldShuffle ? shuffleInPlace([...list], rng) : [...list],
    );
    const shares = folderShares(folderKeys, filter.folderWeights);

    if (targetMode === "points") {
      const totalTargetPts = Math.max(1, filter.targetPoints ?? 60);
      const pickedIds = new Set<string>();
      let accumulatedPts = 0;

      for (const [i, bucket] of folderBuckets.entries()) {
        if (shares[i]! <= 0) continue;
        const slice = drawByPoints(bucket, totalTargetPts * shares[i]!);
        for (const q of slice) {
          selected.push(q);
          pickedIds.add(q.questionId);
          accumulatedPts += q.points;
        }
      }

      // Top up remaining point budget from any unpicked questions if one folder ran short
      const remainingBudget = totalTargetPts - accumulatedPts;
      if (remainingBudget >= 0.5) {
        const leftovers = folderBuckets.flat().filter((q) => !pickedIds.has(q.questionId));
        if (shouldShuffle) shuffleInPlace(leftovers, rng);
        for (const q of leftovers) {
          if (accumulatedPts + q.points <= totalTargetPts + 1e-9) {
            selected.push(q);
            accumulatedPts += q.points;
          }
          if (accumulatedPts >= totalTargetPts - 1e-9) break;
        }
      }
    } else {
      const totalCount = Math.max(1, Math.min(Math.floor(filter.count), pool.length));
      const quotas = countQuotas(totalCount, shares);
      const pickedIds = new Set<string>();

      for (const [i, bucket] of folderBuckets.entries()) {
        const slice = bucket.slice(0, quotas[i]);
        for (const q of slice) {
          selected.push(q);
          pickedIds.add(q.questionId);
        }
      }

      // Top up if a folder had fewer questions than its quota
      if (selected.length < totalCount) {
        const leftovers = folderBuckets.flat().filter((q) => !pickedIds.has(q.questionId));
        if (shouldShuffle) shuffleInPlace(leftovers, rng);
        selected.push(...leftovers.slice(0, totalCount - selected.length));
      }
    }

    if (shouldShuffle && selected.length > 1) {
      shuffleInPlace(selected, rng);
    }
  } else {
    const ordered = shouldShuffle ? shuffleInPlace([...pool], rng) : [...pool];
    if (targetMode === "points") {
      selected = drawByPoints(ordered, Math.max(1, filter.targetPoints ?? 60));
    } else {
      const limit = Math.max(1, Math.min(Math.floor(filter.count), ordered.length));
      selected = ordered.slice(0, limit);
    }
  }

  if (selected.length === 0) {
    return null;
  }

  const mergedTags: string[] = [];
  let totalPts = 0;
  for (const q of selected) {
    totalPts += q.points;
    for (const tag of q.tags) {
      if (!mergedTags.includes(tag)) {
        mergedTags.push(tag);
      }
    }
  }

  const roundedPts = Math.round(totalPts * 100) / 100;
  const resolvedTimeMin = filter.autoTimeFromPoints
    ? Math.max(1, Math.ceil(roundedPts))
    : filter.timeMin !== null && filter.timeMin > 0
      ? Math.floor(filter.timeMin)
      : null;

  const countLabel = selected.length === 1 ? "1 question" : `${selected.length} questions`;
  const title =
    filter.title?.trim() ||
    (targetMode === "points"
      ? `Custom Exam – ${countLabel} (${roundedPts} pts)`
      : `Custom Exam – ${countLabel}`);

  return {
    quizId: CUSTOM_QUIZ_ID,
    title,
    questions: selected,
    tags: mergedTags,
    timeMin: resolvedTimeMin,
    source: null,
    formatVersion: 1,
    path: null,
  };
}
