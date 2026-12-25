import {
  type Answer,
  MC_LETTERS,
  type Question,
  type Session,
  answerKeyForQuestion,
  deterministicShuffleOrder,
  extractMcPromptAndOptions,
} from "../formats";

export const VIEW_TYPE_EXAM = "md-study-engine-exam-view";

export interface ExamViewState extends Record<string, unknown> {
  sessionPath?: string;
  quizPath?: string | null;
}

export interface ResolvedMcOption {
  readonly letter: string;
  readonly text: string;
}

export interface QuestionDisplayContext {
  readonly index: number;
  readonly num: number;
  readonly answer: Answer;
  readonly sourceQuestion: Question | null;
  readonly promptMd: string;
  readonly canonicalOptions: readonly ResolvedMcOption[];
  readonly displayedOptions: readonly ResolvedMcOption[];
  /** More than one option is correct (shows the "Multiple answers correct" hint). */
  readonly isMulti: boolean;
  /** Checkboxes instead of radio buttons: multi-select, or unknown because no answer key is at hand. */
  readonly allowMultiple: boolean;
}

export interface ExamProgress {
  readonly answered: number;
  readonly total: number;
  readonly percent: number;
  readonly reportedIds: ReadonlySet<string>;
}

export interface SubmitSummary {
  readonly totalCount: number;
  readonly answeredCount: number;
  readonly unansweredNumbers: number[];
  readonly elapsedSeconds: number;
  readonly overtimeSeconds: number;
  readonly handwrittenPdfName: string | null;
}

export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number): string => String(n).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

/**
 * Number of correct MC options, taken from the source question when available. In-progress
 * sessions carry no answer key, so without a source only older session notes still provide it;
 * 0 means unknown.
 */
export function correctOptionCount(answer: Answer, sourceQuestion: Question | null): number {
  if (sourceQuestion && sourceQuestion.type === "mc") {
    return answerKeyForQuestion(sourceQuestion).correct.length;
  }
  return answer.correct.length;
}

/** Summary header badge class for a percentage score: green >= 75%, accent >= 50%, red < 50%. */
export function summaryScoreBadgeClass(percent: number | null): string {
  if (percent === null) {
    return "mse-badge mse-badge-accent mse-badge-lg";
  }
  if (percent >= 75) {
    return "mse-badge mse-badge-ok mse-badge-lg";
  }
  if (percent >= 50) {
    return "mse-badge mse-badge-accent mse-badge-lg";
  }
  return "mse-badge mse-badge-err mse-badge-lg";
}

export function buildQuestionContexts(
  session: Session,
  sourceQuestionsById: ReadonlyMap<string, Question>,
): QuestionDisplayContext[] {
  return session.answers.map((answer, index) => {
    const sourceQuestion = sourceQuestionsById.get(answer.questionId) ?? null;

    let promptMd = answer.questionCopyMd;
    let canonicalOptions: ResolvedMcOption[] = [];

    if (answer.type === "mc") {
      if (sourceQuestion && sourceQuestion.options.length > 0) {
        promptMd = sourceQuestion.questionMd;
        canonicalOptions = sourceQuestion.options.map((opt, i) => ({
          letter: MC_LETTERS[i]!,
          text: opt.text,
        }));
      } else {
        const extracted = extractMcPromptAndOptions(answer.questionCopyMd);
        promptMd = extracted.promptMd;
        canonicalOptions = extracted.options;
      }
    } else if (sourceQuestion) {
      promptMd = sourceQuestion.questionMd;
    }

    const shouldShuffle =
      answer.type === "mc" &&
      session.status === "in_progress" &&
      (sourceQuestion ? sourceQuestion.shuffle : true);

    const displayedOptions = shouldShuffle
      ? deterministicShuffleOrder(
          canonicalOptions.length,
          `${session.sessionId}:${answer.questionId}`,
        ).map((idx) => canonicalOptions[idx]!)
      : canonicalOptions;

    const correctCount = answer.type === "mc" ? correctOptionCount(answer, sourceQuestion) : 0;
    return {
      index,
      num: index + 1,
      answer,
      sourceQuestion,
      promptMd,
      canonicalOptions,
      displayedOptions,
      isMulti: correctCount > 1,
      allowMultiple: correctCount !== 1,
    };
  });
}
