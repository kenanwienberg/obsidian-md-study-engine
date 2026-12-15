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
