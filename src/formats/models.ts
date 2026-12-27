/** Data models for quizzes and exam sessions. */

export type QuestionType = "mc" | "free" | "card";
export type SessionMode = "exam" | "practice";
export type SessionStatus = "in_progress" | "submitted";
export type McResult = "correct" | "incorrect";

export interface Option {
  readonly text: string;
  readonly correct: boolean;
}

export interface Question {
  questionId: string;
  quizId: string;
  type: QuestionType;
  questionMd: string;
  title: string | null;
  tags: string[];
  points: number;
  reference: string | null;
  options: Option[];
  solutionMd: string | null;
  rubricMd: string | null;
  explanationMd: string | null;
  shuffle: boolean;
  line: number | null;
}

export interface Quiz {
  quizId: string;
  title: string;
  questions: Question[];
  tags: string[];
  timeMin: number | null;
  source: string | null;
  formatVersion: number;
  path: string | null;
}

export interface Answer {
  answerId: string;
  questionId: string;
  type: QuestionType;
  questionCopyMd: string;
  tags: string[];
  maxPoints: number;
  reference: string | null;
  durationS: number | null;
  answerText: string | null;
  selected: string[];
  correct: string[];
  result: McResult | null;
  selfRating: number | null;
  guessed: boolean;
  solutionMd: string | null;
  rubricMd: string | null;
  /** Lightweight hash of the source question when the session started, to detect mid-run edits. */
  sourceHash?: string | null;
}

export interface ReportedQuestion {
  readonly questionId: string;
  readonly comment: string;
  readonly reason: string | null;
}

export interface Session {
  sessionId: string;
  quizId: string;
  quizTitle: string;
  mode: SessionMode;
  status: SessionStatus;
  startedAt: string;
  answers: Answer[];
  submittedAt: string | null;
  timeMin: number | null;
  overtimeS: number | null;
  durationS: number | null;
  appVersion: string;
  formatVersion: number | null;
  reported: ReportedQuestion[];
  path: string | null;
}

export interface ReviewNotice {
  readonly kind: string;
  readonly message: string;
  readonly line: number | null;
  readonly answerId: string | null;
  readonly path: string | null;
}

export interface ReviewEntry {
  readonly answerId: string;
  readonly points: number | null;
  readonly errorTypes: readonly string[];
  readonly feedbackMd: string;
  /** `### Transcription`: what the agent read from a handwritten answer (absent for typed answers). */
  readonly transcriptionMd?: string | null;
  readonly line: number | null;
}

export interface Recommendation {
  readonly text: string;
  readonly tags: readonly string[];
}

export interface QuestionCorrection {
  readonly questionId: string;
  readonly note: string;
}

export interface NewErrorTypeSuggestion {
  readonly slug: string;
  readonly description: string;
}

export interface Review {
  readonly sessionId: string;
  readonly date: string;
  readonly reviewedBy: string | null;
  readonly formatVersion: number | null;
  readonly overallMd: string | null;
  readonly overallPointsText: string | null;
  readonly entries: Readonly<Record<string, ReviewEntry>>;
  readonly recommendations: readonly Recommendation[];
  readonly questionCorrections: readonly QuestionCorrection[];
  readonly newErrorTypes: readonly NewErrorTypeSuggestion[];
  readonly notices: readonly ReviewNotice[];
  readonly path: string | null;
}
