import {
  type Answer,
  type FormatError,
  type Question,
  type Quiz,
  type ReportedQuestion,
  type Review,
  type Session,
  type SourceQuestionDrift,
  applyAnswerKey,
  detectSourceQuestionDrift,
  formatLocalIsoTimestamp,
  formatSourceDriftList,
  gradeMcAnswers,
  isAnswered,
  linkHandwrittenAnswers,
} from "../formats";
import { ExamClock } from "./examClock";
import {
  type ExamProgress,
  type ExamViewState,
  type QuestionDisplayContext,
  type SubmitSummary,
  buildQuestionContexts,
} from "./examViewTypes";

export interface ExamFileRef {
  path: string;
  basename: string;
  name?: string;
  stat: { mtime: number; size: number };
}

export interface ExamControllerStore<F extends ExamFileRef = ExamFileRef> {
  getFileByPath(path: string): F | null;
  loadSessionFile(
    file: F,
  ): Promise<{ session: Session | null; errors: readonly FormatError[]; content: string }>;
  loadQuizFile(file: F): Promise<{ quiz: Quiz | null; errors: readonly FormatError[] }>;
  findSessionSources(session: Session): Promise<{
    quizFile: F | null;
    quiz: Quiz | null;
    questionsById: Map<string, Question>;
  }>;
  findReviewForSession(
    session: Session,
    sessionFilePath: string,
  ): Promise<{ file: F; review: Review | null; errors: readonly FormatError[] } | null>;
  findHandwrittenPdf?(sessionFilePath: string, sessionId: string): F | null;
  saveSessionFile(
    file: F,
    session: Session,
    options?: { expectedContent?: string | null; force?: boolean },
  ): Promise<{ saved: boolean; content: string }>;
}

export interface ExamControllerCallbacks<F extends ExamFileRef = ExamFileRef> {
  getAutosaveDelayMs(): number;
  onSaveStatusChange?(status: string): void;
  onNotice?(message: string, timeoutMs?: number): void;
  onUnsavedRecovery?(file: F, session: Session): void;
  onLayoutDirty?(): void;
}

export interface ExamControllerTimers<TId = number> {
  setTimeout(fn: () => void, ms: number): TId;
  clearTimeout(id: TId): void;
}

export type LoadSessionResult = { ok: true } | { ok: false; error: string };

export interface SubmitExamResult {
  readonly submitted: boolean;
  readonly ungradable: string[];
  readonly drifted: SourceQuestionDrift[];
}

/**
 * DOM-free state machine for an open exam session: owns loaded session/quiz/review data,
 * dirty tracking, serialized autosave with external-edit conflict detection, file rename
 * tracking, timer state, and submit with rollback on write failure.
 */
export class ExamController<F extends ExamFileRef = ExamFileRef, TTimerId = number> {
  sessionPath: string | null = null;
  quizPath: string | null = null;
  sessionFile: F | null = null;
  quizFile: F | null = null;
  reviewFile: F | null = null;
  // Obsidian mutates TFile.stat before firing "modify". Keep the version we loaded.
  loadedReviewKey: string | null = null;
  session: Session | null = null;
  quiz: Quiz | null = null;
  sourceQuestionsById: Map<string, Question> = new Map();
  driftedQuestions: SourceQuestionDrift[] = [];
  review: Review | null = null;
  reviewParseErrors: readonly FormatError[] = [];

  private readonly store: ExamControllerStore<F>;
  private readonly callbacks: ExamControllerCallbacks<F>;
  private readonly timers: ExamControllerTimers<TTimerId>;
  private readonly clock: ExamClock;
  /** Last known on-disk content per session file, to detect edits made outside this view. */
  private readonly knownContent = new WeakMap<object, string>();
  private conflictNoticeShown = false;
  private autosaveTimerId: TTimerId | null = null;
  private dirty = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    store: ExamControllerStore<F>,
    callbacks: ExamControllerCallbacks<F>,
    options: { timers: ExamControllerTimers<TTimerId>; clock?: ExamClock },
  ) {
    this.store = store;
    this.callbacks = callbacks;
    this.clock = options.clock ?? new ExamClock();
    this.timers = options.timers;
  }

  get elapsedSeconds(): number {
    return this.clock.elapsedSeconds;
  }

  get isDirty(): boolean {
    return this.dirty;
  }

  getDisplayText(): string {
    if (this.session) {
      return this.session.status === "submitted"
        ? `Results: ${this.session.quizTitle}`
        : `Exam: ${this.session.quizTitle}`;
    }
    return "Mockdown Exams";
  }

  getViewState(): ExamViewState {
    return {
      sessionPath: this.sessionFile?.path ?? this.sessionPath ?? undefined,
      quizPath: this.quizFile?.path ?? this.quizPath,
    };
  }

  getSourcePath(): string {
    return this.quizFile?.path ?? this.sessionFile?.path ?? "";
  }

  isShowingSession(path: string): boolean {
    return (
      this.sessionPath === path || (this.sessionFile !== null && this.sessionFile.path === path)
    );
  }

  buildQuestionContexts(): QuestionDisplayContext[] {
    if (!this.session) {
      return [];
    }
    return buildQuestionContexts(this.session, this.sourceQuestionsById);
  }

  getProgress(): ExamProgress {
    if (!this.session) {
      return { answered: 0, total: 0, percent: 0, reportedIds: new Set() };
    }
    const total = this.session.answers.length;
    let answered = 0;
    for (const answer of this.session.answers) {
      if (isAnswered(answer)) {
        answered++;
      }
    }
    const percent = total > 0 ? Math.round((answered / total) * 100) : 0;
    const reportedIds = new Set(this.session.reported.map((r) => r.questionId));
    return { answered, total, percent, reportedIds };
  }

  findHandwrittenPdf(): F | null {
    if (!this.session || !this.sessionFile || !this.store.findHandwrittenPdf) {
      return null;
    }
    return this.store.findHandwrittenPdf(this.sessionFile.path, this.session.sessionId);
  }

  getSubmitSummary(): SubmitSummary | null {
    if (!this.session) {
      return null;
    }
    this.syncTimingOntoSession();

    const unansweredNumbers: number[] = [];
    let answeredCount = 0;
    const handwrittenPdf = this.findHandwrittenPdf();

    this.session.answers.forEach((answer, idx) => {
      if (isAnswered(answer) || (handwrittenPdf !== null && answer.type !== "mc")) {
        answeredCount++;
      } else {
        unansweredNumbers.push(idx + 1);
      }
    });

    return {
      totalCount: this.session.answers.length,
      answeredCount,
      unansweredNumbers,
      elapsedSeconds: this.elapsedSeconds,
      overtimeSeconds: this.session.overtimeS ?? 0,
      handwrittenPdfName: handwrittenPdf?.name ?? null,
    };
  }

  findReport(questionId: string): ReportedQuestion | undefined {
    return this.session?.reported.find((r) => r.questionId === questionId);
  }

  setMcSelection(answer: Answer, selectedLetters: string[]): void {
    // Store canonical original option letters in deterministic A..I order
    answer.selected = [...selectedLetters].sort();
    this.scheduleAutosave();
  }

  setMcGuessed(answer: Answer, guessed: boolean): void {
    answer.guessed = guessed;
    this.scheduleAutosave();
  }

  setTextAnswer(answer: Answer, rawText: string): void {
    answer.answerText = rawText.trim() === "" ? null : rawText;
    this.scheduleAutosave();
  }

  upsertReport(questionId: string, reason: string, commentRaw: string): void {
    if (!this.session) {
      return;
    }
    const comment = commentRaw.trim();
    const remaining = this.session.reported.filter((r) => r.questionId !== questionId);
    if (comment !== "") {
      remaining.push({
        questionId,
        reason: reason.trim() || null,
        comment,
      });
    }
    this.session.reported = remaining;
    this.scheduleAutosave();
  }

  startClock(): void {
    this.clock.start();
  }

  stopClock(): void {
    this.clock.stop();
  }

  syncTimingOntoSession(): void {
    if (!this.session) {
      return;
    }
    this.session.durationS = this.elapsedSeconds;
    if (this.session.timeMin !== null) {
      const limitS = this.session.timeMin * 60;
      const overtime = Math.max(0, this.elapsedSeconds - limitS);
      this.session.overtimeS = overtime > 0 ? overtime : null;
    }
  }

  clearAutosaveTimer(): void {
    if (this.autosaveTimerId !== null) {
      this.timers.clearTimeout(this.autosaveTimerId);
      this.autosaveTimerId = null;
    }
  }

  scheduleAutosave(): void {
    this.dirty = true;
    this.callbacks.onSaveStatusChange?.("Unsaved…");
    this.clearAutosaveTimer();

    const delay = Math.max(200, this.callbacks.getAutosaveDelayMs());
    this.autosaveTimerId = this.timers.setTimeout(() => {
      this.autosaveTimerId = null;
      void this.flushSave("auto");
    }, delay);
  }

  /**
   * Write the in-memory session to its note. Autosaves never overwrite a note that was changed
   * outside this view since it was loaded or last saved (sync, an agent, the raw editor); an
   * explicit save ("manual") or submit ("submit") does. Resolves to true only when the note was
   * written.
   */
  flushSave(trigger: "auto" | "manual" | "submit"): Promise<boolean> {
    this.clearAutosaveTimer();

    if (!this.session || !this.sessionFile) {
      return this.writeChain.then(() => false);
    }

    this.syncTimingOntoSession();
    const targetFile = this.sessionFile;
    const sessionRef = this.session;
    const hadUnsavedAnswers = this.dirty;
    this.dirty = false;
    this.callbacks.onSaveStatusChange?.("Saving…");

    const run = this.writeChain.then(async (): Promise<boolean> => {
      try {
        const result = await this.store.saveSessionFile(targetFile, sessionRef, {
          expectedContent: this.knownContent.get(targetFile) ?? null,
          force: trigger !== "auto",
        });
        if (!result.saved) {
          this.dirty = this.dirty || hadUnsavedAnswers;
          this.callbacks.onSaveStatusChange?.("Not saved: note changed elsewhere");
          if (hadUnsavedAnswers && !this.conflictNoticeShown) {
            this.conflictNoticeShown = true;
            this.callbacks.onNotice?.(
              "Your latest answers were not autosaved: this session note was changed outside the exam view (for example by sync, an agent or the Markdown editor). Press Save to overwrite the note with the answers shown here, or close and reopen the exam to load the note's version.",
              15000,
            );
          }
          return false;
        }
        this.knownContent.set(targetFile, result.content);
        this.conflictNoticeShown = false;
        if (!this.dirty) {
          this.callbacks.onSaveStatusChange?.("Saved");
        }
        if (trigger === "manual") {
          this.callbacks.onNotice?.("Exam progress saved to vault.");
        }
        return true;
      } catch (err: unknown) {
        this.dirty = this.dirty || hadUnsavedAnswers;
        const msg = err instanceof Error ? err.message : String(err);
        this.callbacks.onSaveStatusChange?.("Save failed");
        this.callbacks.onNotice?.(`Failed to save exam session: ${msg}`);
        return false;
      }
    });
    this.writeChain = run.then(() => undefined);
    return run;
  }

  async forceOverwrite(file: F, session: Session): Promise<boolean> {
    try {
      const result = await this.store.saveSessionFile(file, session, { force: true });
      if (result.saved) {
        this.knownContent.set(file, result.content);
      }
      return result.saved;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.callbacks.onNotice?.(`Failed to save exam session: ${msg}`);
      return false;
    }
  }

  /** Follow the open session (and its source quiz) when the note is renamed or moved. */
  handleFileRename(file: F, oldPath: string): boolean {
    let changed = false;
    if (file === this.sessionFile || oldPath === this.sessionPath) {
      if (this.sessionFile && file !== this.sessionFile) {
        // Keep conflict detection working for the file object the vault now reports.
        const known = this.knownContent.get(this.sessionFile);
        if (known !== undefined) this.knownContent.set(file, known);
        this.sessionFile = file;
      }
      this.sessionPath = file.path;
      changed = true;
    }
    if (file === this.quizFile || (this.quizPath !== null && oldPath === this.quizPath)) {
      if (this.quizFile) this.quizFile = file;
      this.quizPath = file.path;
      changed = true;
    }
    if (changed) {
      this.callbacks.onLayoutDirty?.();
    }
    return changed;
  }

  /**
   * Drop the loaded session without writing it back (used when the run is aborted
   * and its file is about to be deleted). Waits for any write already in flight.
   */
  async discardWithoutSaving(): Promise<void> {
    this.stopClock();
    this.clearAutosaveTimer();
    this.dirty = false;
    this.session = null;
    this.sessionFile = null;
    await this.writeChain;
  }

  async flushOnClose(): Promise<void> {
    this.stopClock();
    if (this.session?.status === "in_progress") {
      await this.flushSave("auto");
      // Still dirty: autosave refused to overwrite a note changed elsewhere. Don't drop the answers.
      if (this.dirty && this.session && this.sessionFile) {
        this.callbacks.onUnsavedRecovery?.(this.sessionFile, this.session);
      }
    } else {
      this.clearAutosaveTimer();
    }
  }

  private async loadMatchingReview(session: Session, sessionFilePath: string): Promise<void> {
    this.reviewFile = null;
    this.loadedReviewKey = null;
    this.review = null;
    this.reviewParseErrors = [];
    if (session.status !== "submitted") {
      return;
    }
    const lookup = await this.store.findReviewForSession(session, sessionFilePath);
    if (lookup) {
      this.reviewFile = lookup.file;
      this.loadedReviewKey = `${lookup.file.path}:${lookup.file.stat.mtime}:${lookup.file.stat.size}`;
      this.review = lookup.review;
      this.reviewParseErrors = lookup.errors;
    }
  }

  async refreshReview(): Promise<boolean> {
    if (!this.session || !this.sessionFile || this.session.status !== "submitted") {
      return false;
    }
    const prevKey = this.loadedReviewKey;
    await this.loadMatchingReview(this.session, this.sessionFile.path);
    return prevKey !== this.loadedReviewKey || this.reviewParseErrors.length > 0;
  }

  /** Load a session file (and optional source quiz file) into the controller. */
  async loadSessionByPath(
    sessionPath: string,
    quizPath: string | null = null,
  ): Promise<LoadSessionResult> {
    // Persist any previous dirty in-progress session before switching
    if (this.session && this.session.status === "in_progress" && this.sessionFile && this.dirty) {
      await this.flushSave("auto");
      if (this.dirty) {
        this.callbacks.onUnsavedRecovery?.(this.sessionFile, this.session);
      }
    }
    this.dirty = false;
    this.stopClock();

    this.sessionPath = sessionPath;
    this.quizPath = quizPath;
    this.sessionFile = null;
    this.quizFile = null;
    this.reviewFile = null;
    this.loadedReviewKey = null;
    this.session = null;
    this.quiz = null;
    this.sourceQuestionsById = new Map();
    this.driftedQuestions = [];
    this.review = null;
    this.reviewParseErrors = [];

    const abstractSession = this.store.getFileByPath(sessionPath);
    if (!abstractSession) {
      return { ok: false, error: `Session file not found: ${sessionPath}` };
    }

    const { session, errors, content } = await this.store.loadSessionFile(abstractSession);
    if (!session) {
      return {
        ok: false,
        error: `Could not parse session file (${abstractSession.path}): ${errors[0]?.message ?? "Unknown error"}`,
      };
    }

    this.sessionFile = abstractSession;
    this.session = session;
    this.knownContent.set(abstractSession, content);
    this.conflictNoticeShown = false;
    this.clock.reset(session.durationS ?? 0);

    // Resolve source quiz if available (gives explanationMd, shuffle flag, and sourcePath for links)
    if (quizPath) {
      const abstractQuiz = this.store.getFileByPath(quizPath);
      if (abstractQuiz) {
        const loaded = await this.store.loadQuizFile(abstractQuiz);
        if (loaded.quiz) {
          this.quizFile = abstractQuiz;
          this.quiz = loaded.quiz;
        }
      }
    }

    // Build source question lookup (handles both single-quiz and multi-quiz "custom" sessions)
    if (this.quiz) {
      for (const q of this.quiz.questions) {
        this.sourceQuestionsById.set(q.questionId, q);
      }
    } else {
      const sources = await this.store.findSessionSources(session);
      this.sourceQuestionsById = sources.questionsById;
      if (sources.quiz && sources.quizFile) {
        this.quizFile = sources.quizFile;
        this.quiz = sources.quiz;
        this.quizPath = sources.quizFile.path;
      }
    }

    if (session.status === "submitted") {
      await this.loadMatchingReview(session, abstractSession.path);
    } else {
      this.driftedQuestions = detectSourceQuestionDrift(session, this.sourceQuestionsById);
    }

    return { ok: true };
  }

  private async refreshSourceQuestions(session: Session): Promise<void> {
    if (this.quizFile) {
      const loaded = await this.store.loadQuizFile(this.quizFile);
      if (loaded.quiz) {
        this.quiz = loaded.quiz;
        this.sourceQuestionsById = new Map(loaded.quiz.questions.map((q) => [q.questionId, q]));
      }
      return;
    }
    const sources = await this.store.findSessionSources(session);
    this.sourceQuestionsById = sources.questionsById;
    if (sources.quiz && sources.quizFile) {
      this.quizFile = sources.quizFile;
      this.quiz = sources.quiz;
      this.quizPath = sources.quizFile.path;
    }
  }

  async submitExam(): Promise<SubmitExamResult> {
    if (!this.session || !this.sessionFile) {
      return { submitted: false, ungradable: [], drifted: [] };
    }

    this.stopClock();
    this.syncTimingOntoSession();
    const beforeSubmit = JSON.parse(JSON.stringify(this.session)) as Session;
    const prevDrifted = this.driftedQuestions;

    await this.refreshSourceQuestions(this.session);
    const drifted = detectSourceQuestionDrift(this.session, this.sourceQuestionsById);
    const handwrittenPdf = this.findHandwrittenPdf();
    const linkedCount = handwrittenPdf ? linkHandwrittenAnswers(this.session, handwrittenPdf.path) : 0;

    // The note only gets the answer key (MC letters, solutions, rubrics) now, at submission.
    const ungradable = applyAnswerKey(this.session, this.sourceQuestionsById);
    gradeMcAnswers(this.session);
    this.session.status = "submitted";
    this.session.submittedAt = formatLocalIsoTimestamp(new Date());

    const saved = await this.flushSave("submit");
    if (!saved) {
      // Keep the run open: the note on disk is still in progress, so the view must be too.
      this.session = beforeSubmit;
      this.driftedQuestions = prevDrifted;
      this.dirty = true;
      this.callbacks.onNotice?.(
        "The exam was not submitted because the session note could not be saved. Your answers are still here, please try again.",
      );
      return { submitted: false, ungradable: [], drifted: [] };
    }

    this.driftedQuestions = drifted;
    this.callbacks.onNotice?.(
      "Exam submitted! Multiple-choice questions have been auto-graded.",
    );
    if (handwrittenPdf && linkedCount > 0) {
      const pdfName = handwrittenPdf.name ?? handwrittenPdf.path.split("/").pop() ?? handwrittenPdf.path;
      this.callbacks.onNotice?.(
        `${linkedCount} answer${linkedCount === 1 ? "" : "s"} linked to ${pdfName}. The grading prompt tells your agent to read it.`,
        8000,
      );
    }
    if (ungradable.length > 0) {
      this.callbacks.onNotice?.(
        `${ungradable.length} multiple-choice question${ungradable.length === 1 ? " was" : "s were"} not auto-graded: the source question could not be found in the vault (${ungradable.join(", ")}).`,
        10000,
      );
    }
    if (drifted.length > 0) {
      this.callbacks.onNotice?.(
        `${drifted.length} source question${drifted.length === 1 ? " was" : "s were"} edited while this session was in progress (${formatSourceDriftList(drifted)}). Grading may be affected.`,
        12000,
      );
    }

    return { submitted: true, ungradable, drifted };
  }
}
