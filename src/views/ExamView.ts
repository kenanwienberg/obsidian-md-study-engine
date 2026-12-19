import {
  Component,
  ItemView,
  MarkdownRenderer,
  type Menu,
  Notice,
  Platform,
  setIcon,
  TFile,
  type ViewStateResult,
  type WorkspaceLeaf,
} from "obsidian";
import {
  type Answer,
  type FormatError,
  MC_LETTERS,
  type Question,
  type Quiz,
  type ReportedQuestion,
  type Review,
  type ReviewEntry,
  type Session,
  answerKeyForQuestion,
  applyAnswerKey,
  computeSessionScore,
  formatSessionScore,
  gradingKind,
  deterministicShuffleOrder,
  extractMcPromptAndOptions,
  formatErrorToString,
  formatLocalIsoTimestamp,
  formatNumber,
  formatReviewNotice,
  gradeMcAnswers,
  isAnswered,
  buildWorksheetMarkdown,
  handwrittenPdfOfAnswer,
  linkHandwrittenAnswers,
  worksheetNotePath,
  writeSession,
} from "../formats";
import type MdStudyEnginePlugin from "../main";
import { buildRegradeTranscriptionPrompt } from "../templates/agentFiles";
import { collectMistakeAnkiItems, weakQuestionIdsOfSession } from "../anki/ankiMistakes";
import { ConfirmSubmitModal } from "./ConfirmSubmitModal";
import { ExamClock } from "./examClock";
import { showUnsavedAnswersNotice } from "./unsavedAnswersNotice";
import { attachAnswerPreview } from "./answerPreview";

export const VIEW_TYPE_EXAM = "md-study-engine-exam-view";

export interface ExamViewState extends Record<string, unknown> {
  sessionPath?: string;
  quizPath?: string | null;
}

interface ResolvedMcOption {
  readonly letter: string;
  readonly text: string;
}

interface QuestionDisplayContext {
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

function formatClock(totalSeconds: number): string {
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
function correctOptionCount(answer: Answer, sourceQuestion: Question | null): number {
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

export class ExamView extends ItemView {
  private readonly plugin: MdStudyEnginePlugin;

  private sessionPath: string | null = null;
  private quizPath: string | null = null;
  private sessionFile: TFile | null = null;
  private quizFile: TFile | null = null;
  private reviewFile: TFile | null = null;
  // Obsidian mutates TFile.stat before firing "modify". Keep the version we loaded.
  private loadedReviewKey: string | null = null;
  private session: Session | null = null;
  private quiz: Quiz | null = null;
  private sourceQuestionsById: Map<string, Question> = new Map();
  private review: Review | null = null;
  private reviewParseErrors: readonly FormatError[] = [];

  private renderComponent: Component | null = null;
  private renderToken = 0;
  private reviewRefreshTimerId: number | null = null;

  private activeQuestionIndex = 0;
  private questionContexts: QuestionDisplayContext[] = [];
  private navButtons: HTMLButtonElement[] = [];
  private questionSections: HTMLElement[] = [];
  private mcOptionInputs: Map<number, HTMLInputElement[]> = new Map();

  // Live header elements
  private timerEl: HTMLElement | null = null;
  private overtimeBannerEl: HTMLElement | null = null;
  private progressCounterEl: HTMLElement | null = null;
  private examHeaderEl: HTMLElement | null = null;
  private handwritingStatusEl: HTMLElement | null = null;
  private progressFillEl: HTMLElement | null = null;
  private saveStatusEl: HTMLElement | null = null;

  // Timer & autosave state
  private readonly clock = new ExamClock();
  /** Last known on-disk content per session file, to detect edits made outside this view. */
  private readonly knownContent = new WeakMap<TFile, string>();
  private conflictNoticeShown = false;
  private timerIntervalId: number | null = null;
  private autosaveTimerId: number | null = null;
  private dirty = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(leaf: WorkspaceLeaf, plugin: MdStudyEnginePlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_EXAM;
  }

  getDisplayText(): string {
    if (this.session) {
      return this.session.status === "submitted"
        ? `Results: ${this.session.quizTitle}`
        : `Exam: ${this.session.quizTitle}`;
    }
    return "Mockdown Exams";
  }

  getIcon(): string {
    return "graduation-cap";
  }

  /**
   * On phones the header hides the abort (✕) and Save buttons to save space and avoid mistaps,
   * so both live in the view's "⋯" menu there. Desktop and tablets keep the inline buttons.
   */
  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    const session = this.session;
    const file = this.sessionFile;
    if (!isPhoneLayout(this.contentEl) || !session || !file || session.status === "submitted") {
      return;
    }
    menu.addItem((item) =>
      item
        .setTitle("Save answers now")
        .setIcon("save")
        .onClick(() => {
          void this.flushSave("manual");
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle("Abort exam (deletes this session)")
        .setIcon("x")
        .onClick(() => {
          this.plugin.confirmAbortSession(file, session.quizTitle);
        }),
    );
  }

  getState(): ExamViewState {
    return {
      sessionPath: this.sessionFile?.path ?? this.sessionPath ?? undefined,
      quizPath: this.quizFile?.path ?? this.quizPath,
    };
  }

  async setState(state: ExamViewState, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    if (state.sessionPath) {
      await this.loadSessionByPath(state.sessionPath, state.quizPath ?? null);
    } else {
      this.renderEmptyState();
    }
  }

  async onOpen(): Promise<void> {
    this.registerDomEvent(this.containerEl.doc, "keydown", (evt: KeyboardEvent) => {
      this.handleKeydown(evt);
    });

    const onVaultChange = (file: unknown): void => {
      if (!(file instanceof TFile) || file.extension !== "md") {
        return;
      }
      if (!this.session || this.session.status !== "submitted") {
        return;
      }
      if (
        file.basename === this.session.sessionId ||
        file.path === this.reviewFile?.path ||
        this.plugin.vaultService.getCachedDocumentType(file) === "review"
      ) {
        this.scheduleReviewRefresh();
      }
    };

    // A filled-in handwritten PDF landing next to an in-progress session updates its status line.
    const onPdfChange = (file: unknown, oldPath?: string): void => {
      if (!(file instanceof TFile) && !oldPath) return;
      const path = file instanceof TFile ? file.path : "";
      if (!path.toLowerCase().endsWith(".pdf") && !oldPath?.toLowerCase().endsWith(".pdf")) return;
      if (this.session?.status === "in_progress") this.updateHandwritingStatus();
    };
    this.registerEvent(this.app.vault.on("create", (file) => onPdfChange(file)));
    this.registerEvent(this.app.vault.on("delete", (file) => onPdfChange(file, file.path)));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => onPdfChange(file, oldPath)));

    this.registerEvent(this.app.vault.on("create", onVaultChange));
    this.registerEvent(this.app.vault.on("modify", onVaultChange));
    this.registerEvent(this.app.vault.on("delete", onVaultChange));
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        this.handleFileRename(file, oldPath);
        onVaultChange(file);
      }),
    );
  }

  async onClose(): Promise<void> {
    this.stopTimer();
    if (this.reviewRefreshTimerId !== null) {
      window.clearTimeout(this.reviewRefreshTimerId);
      this.reviewRefreshTimerId = null;
    }
    if (this.session?.status === "in_progress") {
      await this.flushSave("auto");
      // Still dirty: autosave refused to overwrite a note changed elsewhere. Don't drop the answers.
      if (this.dirty && this.session && this.sessionFile) {
        this.offerUnsavedAnswersRecovery(this.sessionFile, this.session);
      }
    } else if (this.autosaveTimerId !== null) {
      window.clearTimeout(this.autosaveTimerId);
      this.autosaveTimerId = null;
    }
    this.resetRenderComponent();
  }

  private offerUnsavedAnswersRecovery(file: TFile, session: Session): void {
    showUnsavedAnswersNotice(session.quizTitle, {
      overwrite: async () => {
        try {
          const result = await this.plugin.vaultService.saveSessionFile(file, session, {
            force: true,
          });
          return result.saved;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          new Notice(`Failed to save exam session: ${msg}`);
          return false;
        }
      },
      copy: () => navigator.clipboard.writeText(writeSession(session)),
    });
  }

  /** Follow the open session (and its source quiz) when the note is renamed or moved. */
  private handleFileRename(file: unknown, oldPath: string): void {
    if (!(file instanceof TFile)) {
      return;
    }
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
      // Persist the new path in the saved workspace layout (restored after a restart).
      this.app.workspace.requestSaveLayout();
    }
  }

  isShowingSession(path: string): boolean {
    return this.sessionPath === path || (this.sessionFile !== null && this.sessionFile.path === path);
  }

  /**
   * Drop the loaded session without writing it back (used when the run is aborted
   * and its file is about to be deleted). Waits for any write already in flight.
   */
  async discardWithoutSaving(): Promise<void> {
    this.stopTimer();
    if (this.autosaveTimerId !== null) {
      window.clearTimeout(this.autosaveTimerId);
      this.autosaveTimerId = null;
    }
    this.dirty = false;
    this.session = null;
    this.sessionFile = null;
    await this.writeChain;
  }

  private scheduleReviewRefresh(): void {
    if (this.reviewRefreshTimerId !== null) {
      window.clearTimeout(this.reviewRefreshTimerId);
    }
    this.reviewRefreshTimerId = window.setTimeout(() => {
      this.reviewRefreshTimerId = null;
      void this.refreshReviewAndRender();
    }, 350);
  }

  private async refreshReviewAndRender(): Promise<void> {
    if (!this.session || !this.sessionFile || this.session.status !== "submitted") {
      return;
    }
    const prevKey = this.loadedReviewKey;
    await this.loadMatchingReview(this.session, this.sessionFile.path);
    if (prevKey !== this.loadedReviewKey || this.reviewParseErrors.length > 0) {
      await this.renderCurrentMode();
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
    const lookup = await this.plugin.vaultService.findReviewForSession(session, sessionFilePath);
    if (lookup) {
      this.reviewFile = lookup.file;
      this.loadedReviewKey = `${lookup.file.path}:${lookup.file.stat.mtime}:${lookup.file.stat.size}`;
      this.review = lookup.review;
      this.reviewParseErrors = lookup.errors;
    }
  }

  /** Load a session file (and optional source quiz file) into this ExamView. */
  async loadSessionByPath(sessionPath: string, quizPath: string | null = null): Promise<void> {
    // Persist any previous dirty in-progress session before switching
    if (this.session && this.session.status === "in_progress" && this.sessionFile && this.dirty) {
      await this.flushSave("auto");
      if (this.dirty) {
        this.offerUnsavedAnswersRecovery(this.sessionFile, this.session);
      }
    }
    this.dirty = false;
    this.stopTimer();

    this.sessionPath = sessionPath;
    this.quizPath = quizPath;
    this.sessionFile = null;
    this.quizFile = null;
    this.reviewFile = null;
    this.loadedReviewKey = null;
    this.session = null;
    this.quiz = null;
    this.sourceQuestionsById = new Map();
    this.review = null;
    this.reviewParseErrors = [];
    this.activeQuestionIndex = 0;

    const abstractSession = this.app.vault.getAbstractFileByPath(sessionPath);
    if (!(abstractSession instanceof TFile)) {
      this.renderErrorState(`Session file not found: ${sessionPath}`);
      return;
    }

    const { session, errors, content } =
      await this.plugin.vaultService.loadSessionFile(abstractSession);
    if (!session) {
      this.renderErrorState(
        `Could not parse session file (${abstractSession.path}): ${errors[0]?.message ?? "Unknown error"}`,
      );
      return;
    }

    this.sessionFile = abstractSession;
    this.session = session;
    this.knownContent.set(abstractSession, content);
    this.conflictNoticeShown = false;
    this.clock.reset(session.durationS ?? 0);

    // Resolve source quiz if available (gives explanationMd, shuffle flag, and sourcePath for links)
    if (quizPath) {
      const abstractQuiz = this.app.vault.getAbstractFileByPath(quizPath);
      if (abstractQuiz instanceof TFile) {
        const loaded = await this.plugin.vaultService.loadQuizFile(abstractQuiz);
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
      const sources = await this.plugin.vaultService.findSessionSources(session);
      this.sourceQuestionsById = sources.questionsById;
      if (sources.quiz && sources.quizFile) {
        this.quizFile = sources.quizFile;
        this.quiz = sources.quiz;
        this.quizPath = sources.quizFile.path;
      }
    }

    if (session.status === "submitted") {
      await this.loadMatchingReview(session, abstractSession.path);
    }

    // Refresh tab title in Obsidian
    this.refreshTabHeader();

    await this.renderCurrentMode();
  }

  /** "Push mistakes to Anki (N)": missed, partial or guessed questions, each into its source deck. */
  private renderAnkiMistakesButton(
    container: HTMLElement,
    session: Session,
    review: Review | null,
  ): void {
    if (!this.plugin.isAnkiConnectAvailable()) return;
    const count = weakQuestionIdsOfSession(session, review).length;
    if (count === 0) return;
    const row = container.createDiv({ cls: "mse-btn-row" });
    const btn = row.createEl("button", {
      text: `Push mistakes to Anki (${count})`,
      cls: "mse-btn-sm",
      attr: {
        title:
          "Push missed, partial and unsure questions to Anki and make them due today (tag mse-mistake)",
      },
    });
    btn.addEventListener("click", () => {
      btn.disabled = true;
      void (async () => {
        const entries = await this.plugin.vaultService.discoverAllQuizzes();
        const quizzes = entries.flatMap((e) => (e.quiz ? [e.quiz] : []));
        const items = collectMistakeAnkiItems(session, review, this.sourceQuestionsById, quizzes);
        await this.plugin.pushItemsToAnki(items, "your mistakes", { markDueToday: true });
      })().finally(() => {
        btn.disabled = false;
      });
    });
  }

  private refreshTabHeader(): void {
    const displayText = this.getDisplayText();
    const viewWithTitle = this as ExamView & { titleEl?: HTMLElement };
    if (viewWithTitle.titleEl) {
      viewWithTitle.titleEl.setText(displayText);
    }
    const leafWithHeader = this.leaf as WorkspaceLeaf & { updateHeader?: () => void };
    if (typeof leafWithHeader.updateHeader === "function") {
      leafWithHeader.updateHeader();
    }
    this.app.workspace.requestSaveLayout();
  }

  private resetRenderComponent(): Component {
    if (this.renderComponent) {
      this.removeChild(this.renderComponent);
    }
    this.renderComponent = new Component();
    this.addChild(this.renderComponent);
    return this.renderComponent;
  }

  private getSourcePath(): string {
    return this.quizFile?.path ?? this.sessionFile?.path ?? "";
  }

  private buildQuestionContexts(session: Session): QuestionDisplayContext[] {
    return session.answers.map((answer, index) => {
      const sourceQuestion = this.sourceQuestionsById.get(answer.questionId) ?? null;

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

  private renderEmptyState(): void {
    this.contentEl.empty();
    const wrap = this.contentEl.createDiv({ cls: "mse-exam-container mse-empty-state" });
    wrap.createEl("h2", { text: "Mockdown Exams" });
    wrap.createEl("p", {
      cls: "mse-muted",
      text: "Open the Study Hub or choose a quiz note to start a distraction-free mock exam.",
    });
    const btns = wrap.createDiv({ cls: "mse-btn-row mse-empty-actions" });
    const hubBtn = btns.createEl("button", { text: "Open Study Hub", cls: "mod-cta" });
    hubBtn.addEventListener("click", () => {
      void this.plugin.openHubView();
    });
    const pickBtn = btns.createEl("button", { text: "Quick quiz picker" });
    pickBtn.addEventListener("click", () => {
      void this.plugin.openQuizPicker();
    });
  }

  private renderErrorState(message: string): void {
    this.contentEl.empty();
    const wrap = this.contentEl.createDiv({ cls: "mse-exam-container mse-empty-state" });
    wrap.createEl("h2", { text: "Unable to open exam session" });
    wrap.createDiv({ cls: "mse-alert mse-alert-err", text: message });
  }

  private async renderCurrentMode(): Promise<void> {
    if (!this.session) {
      this.renderEmptyState();
      return;
    }

    const token = ++this.renderToken;
    const renderComp = this.resetRenderComponent();
    this.questionContexts = this.buildQuestionContexts(this.session);

    if (this.session.status === "submitted") {
      this.stopTimer();
      await this.renderSummaryView(this.session, renderComp, token);
    } else {
      await this.renderActiveExamView(this.session, renderComp, token);
      if (token === this.renderToken) {
        this.startTimer();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Active Exam Mode (status === "in_progress") — Strict Spoiler Protection
  // ---------------------------------------------------------------------------

  private async renderActiveExamView(
    session: Session,
    renderComp: Component,
    token: number,
  ): Promise<void> {
    this.contentEl.empty();
    this.navButtons = [];
    this.questionSections = [];
    this.mcOptionInputs = new Map();

    const root = this.contentEl.createDiv({ cls: "mse-exam-root" });
    // Phones get a compact exam layout (styles.css, "Phone exam layout"); desktop and tablets are unchanged.
    root.toggleClass("mse-is-phone", isPhoneLayout(this.contentEl));
    // While an answer field has focus the phone keyboard takes half the screen: styles.css then hides
    // the question navigator. A class instead of a CSS :has() selector keeps style recalculation cheap.
    root.addEventListener("focusin", (evt) => {
      root.toggleClass("mse-is-typing", isAnswerField(evt.target));
    });
    root.addEventListener("focusout", (evt) => {
      root.toggleClass("mse-is-typing", isAnswerField(evt.relatedTarget));
    });

    // Sticky responsive top header (no side-panel overlap on narrow panes or mobile)
    const header = root.createDiv({ cls: "mse-exam-header" });
    this.examHeaderEl = header;
    const headerTop = header.createDiv({ cls: "mse-exam-header-top" });

    const titleWrap = headerTop.createDiv({ cls: "mse-exam-header-title-wrap" });
    titleWrap.createDiv({ cls: "mse-exam-title", text: session.quizTitle });
    this.progressCounterEl = titleWrap.createDiv({ cls: "mse-muted mse-exam-subtitle" });

    const controls = headerTop.createDiv({ cls: "mse-exam-header-controls" });
    this.timerEl = controls.createDiv({ cls: "mse-timer-pill" });
    this.saveStatusEl = controls.createSpan({ cls: "mse-save-status", text: "Saved" });

    const abortBtn = controls.createEl("button", {
      cls: "mse-btn-sm mse-abort-btn",
      attr: {
        type: "button",
        title: "Abort without grading (deletes this session)",
        "aria-label": "Abort exam",
      },
    });
    setIcon(abortBtn, "x");
    abortBtn.addEventListener("click", () => {
      if (this.sessionFile) {
        this.plugin.confirmAbortSession(this.sessionFile, session.quizTitle);
      }
    });

    const saveBtn = controls.createEl("button", {
      text: "Save",
      cls: "mse-btn-sm mse-btn-ghost mse-save-btn",
      attr: { type: "button", title: "Save now (Cmd/Ctrl+S)" },
    });
    saveBtn.addEventListener("click", () => {
      void this.flushSave("manual");
    });

    const submitBtn = controls.createEl("button", {
      text: "Submit exam",
      cls: "mod-cta mse-btn-sm",
    });
    submitBtn.addEventListener("click", () => {
      this.openConfirmSubmit();
    });

    const progressTrack = header.createDiv({ cls: "mse-progress-track" });
    this.progressFillEl = progressTrack.createDiv({ cls: "mse-progress-fill" });

    // Compact question navigator pill bar
    const navStrip = header.createDiv({
      cls: "mse-question-nav",
      attr: { role: "navigation", "aria-label": "Question navigator" },
    });

    for (const ctx of this.questionContexts) {
      const pill = navStrip.createEl("button", {
        cls: "mse-nav-pill",
        text: String(ctx.num),
        attr: {
          type: "button",
          title: `Jump to question ${ctx.num} (${ctx.answer.questionId})`,
        },
      });
      pill.addEventListener("click", () => {
        this.setActiveQuestion(ctx.index);
        const reduceMotion =
          typeof window !== "undefined" &&
          window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        this.questionSections[ctx.index]?.scrollIntoView({
          behavior: reduceMotion ? "auto" : "smooth",
          block: "start",
        });
      });
      this.navButtons.push(pill);
    }

    // Main exam scroll body
    const body = root.createDiv({ cls: "mse-exam-container" });

    this.overtimeBannerEl = body.createDiv({
      cls: "mse-alert mse-alert-warn mse-overtime-banner",
    });
    this.overtimeBannerEl.createEl("strong", { text: "Time limit exceeded. " });
    this.overtimeBannerEl.createSpan({
      text: "You can keep working and submit anytime — overtime is recorded in the session file.",
    });
    this.overtimeBannerEl.toggleClass("mse-hidden", !(session.overtimeS && session.overtimeS > 0));

    this.renderHandwritingPanel(body, session);

    const sourcePath = this.getSourcePath();

    // Build each question card (NEVER renders solutionMd, rubricMd, explanationMd, reference, or answer.correct!)
    for (const ctx of this.questionContexts) {
      if (token !== this.renderToken) {
        return;
      }
      const { answer } = ctx;
      const card = body.createEl("section", {
        cls: "mse-question-card",
        attr: { "data-question-index": String(ctx.index) },
      });
      card.addEventListener("pointerdown", () => this.setActiveQuestion(ctx.index));
      card.addEventListener("focusin", () => this.setActiveQuestion(ctx.index));
      this.questionSections.push(card);

      // Card header
      const cardHeader = card.createDiv({ cls: "mse-question-header" });
      const leftMeta = cardHeader.createDiv({ cls: "mse-question-meta-left" });
      leftMeta.createSpan({ cls: "mse-question-num", text: `Question ${ctx.num}` });
      leftMeta.createSpan({
        cls: "mse-badge",
        text:
          answer.type === "mc"
            ? "Multiple Choice"
            : answer.type === "free"
              ? "Free-text"
              : "Flashcard",
      });
      if (answer.type === "mc" && ctx.isMulti) {
        leftMeta.createSpan({
          cls: "mse-badge mse-badge-accent",
          text: "Multiple answers correct",
        });
      }

      const rightMeta = cardHeader.createDiv({ cls: "mse-question-meta-right mse-muted" });
      rightMeta.createSpan({ text: `${formatNumber(answer.maxPoints)} pts` });
      rightMeta.createSpan({ cls: "mse-question-id-sep", text: " · " });
      rightMeta.createEl("code", { cls: "mse-question-id", text: answer.questionId });

      // Question Markdown body (rendered natively via Obsidian's MarkdownRenderer)
      const promptEl = card.createDiv({ cls: "mse-md-body markdown-rendered" });
      await MarkdownRenderer.render(this.app, ctx.promptMd, promptEl, sourcePath, renderComp);

      // Answer input controls
      if (answer.type === "mc") {
        const optionsGroup = card.createDiv({
          cls: "mse-mc-options",
          attr: { role: "group", "aria-label": `Options for question ${ctx.num}` },
        });
        const inputsForQuestion: HTMLInputElement[] = [];

        for (let optPos = 0; optPos < ctx.displayedOptions.length; optPos++) {
          const opt = ctx.displayedOptions[optPos]!;
          const label = optionsGroup.createEl("label", { cls: "mse-mc-option" });
          const input = label.createEl("input", {
            attr: {
              type: ctx.allowMultiple ? "checkbox" : "radio",
              name: `mse-mc-${answer.answerId}`,
              value: opt.letter,
            },
          });
          input.checked = answer.selected.includes(opt.letter);
          label.toggleClass("is-selected", input.checked);

          input.addEventListener("change", () => {
            this.handleMcSelectionChange(ctx, optionsGroup);
          });
          inputsForQuestion.push(input);

          if (this.plugin.settings.enableMcNumberShortcuts && optPos < 9) {
            label.createSpan({ cls: "mse-keycap", text: String(optPos + 1) });
          }

          const optTextEl = label.createDiv({ cls: "mse-mc-option-text" });
          await MarkdownRenderer.render(this.app, opt.text, optTextEl, sourcePath, renderComp);
        }

        this.mcOptionInputs.set(ctx.index, inputsForQuestion);

        // Optional "Guessed / unsure" toggle
        const guessedWrap = card.createDiv({ cls: "mse-guessed-row" });
        const guessedLabel = guessedWrap.createEl("label", { cls: "mse-chip-toggle" });
        const guessedInput = guessedLabel.createEl("input", { attr: { type: "checkbox" } });
        guessedInput.checked = answer.guessed;
        guessedInput.addEventListener("change", () => {
          answer.guessed = guessedInput.checked;
          this.scheduleAutosave();
        });
        guessedLabel.createSpan({ text: "Guessed / unsure" });
      } else {
        if (answer.type === "card") {
          card.createEl("p", {
            cls: "mse-muted mse-card-hint",
            text: "Answer this flashcard in your own words — the reference solution stays hidden until you submit.",
          });
        }

        const textarea = card.createEl("textarea", {
          cls: "mse-answer-textarea",
          attr: {
            rows: answer.type === "free" ? "7" : "4",
            placeholder:
              answer.type === "card"
                ? "Explain in your own words…"
                : "Write your structured answer…",
            "aria-label": `Answer to question ${ctx.num}`,
          },
        });
        textarea.value = answer.answerText ?? "";
        textarea.addEventListener("input", () => {
          const val = textarea.value;
          answer.answerText = val.trim() === "" ? null : val;
          this.updateProgressUI();
          this.scheduleAutosave();
        });
        attachAnswerPreview({
          app: this.app,
          parent: renderComp,
          textarea,
          container: card,
          sourcePath,
        });
      }

      // Optional per-question "Report question" disclosure
      const existingReport = this.findReport(session, answer.questionId);
      const reportDetails = card.createEl("details", { cls: "mse-report-details" });
      if (existingReport) {
        reportDetails.open = true;
      }
      reportDetails.createEl("summary", { text: "Report question (unclear / wrong solution)" });

      const reportGrid = reportDetails.createDiv({ cls: "mse-report-grid" });
      const reasonSelect = reportGrid.createEl("select", {
        cls: "dropdown",
        attr: { "aria-label": "Report reason" },
      });
      const reasons: Array<[string, string]> = [
        ["unclear", "Unclear wording"],
        ["wrong-solution", "Wrong answer / solution"],
        ["other", "Other issue"],
      ];
      for (const [val, labelText] of reasons) {
        reasonSelect.createEl("option", { value: val, text: labelText });
      }
      reasonSelect.value = existingReport?.reason ?? "unclear";

      const commentInput = reportGrid.createEl("input", {
        attr: {
          type: "text",
          placeholder: "Short note for your AI agent (leave empty to clear)…",
        },
        cls: "mse-report-input",
      });
      commentInput.value = existingReport?.comment ?? "";

      const syncReport = (): void => {
        this.upsertReport(session, answer.questionId, reasonSelect.value, commentInput.value);
        this.updateProgressUI();
        this.scheduleAutosave();
      };
      reasonSelect.addEventListener("change", syncReport);
      commentInput.addEventListener("input", syncReport);
    }

    // Bottom submission bar
    const bottomBar = body.createDiv({ cls: "mse-bottom-bar" });
    bottomBar.createSpan({
      cls: "mse-muted",
      text: `Autosaving directly to ${this.sessionFile?.path ?? "vault"}`,
    });
    const bottomActions = bottomBar.createDiv({ cls: "mse-btn-row" });

    const bottomSaveBtn = bottomActions.createEl("button", { text: "Save now" });
    bottomSaveBtn.addEventListener("click", () => {
      void this.flushSave("manual");
    });

    const bottomSubmitBtn = bottomActions.createEl("button", {
      text: "Submit exam",
      cls: "mod-cta",
    });
    bottomSubmitBtn.addEventListener("click", () => {
      this.openConfirmSubmit();
    });

    this.setActiveQuestion(0);
    this.updateProgressUI();
    this.updateTimerUI();
  }

  /** "Write by hand": worksheet PDF button and whether the filled-in PDF has arrived. */
  private renderHandwritingPanel(body: HTMLElement, session: Session): void {
    const details = body.createEl("details", { cls: "mse-handwriting" });
    details.createEl("summary", { text: "Write by hand (PDF worksheet)" });
    details.createEl("p", {
      cls: "mse-muted",
      text: "Print this exam as a worksheet with answer boxes, write on paper or a tablet, then export the filled-in PDF into this session's folder with a file name that starts with the session ID. On submit, every free-text and flashcard answer you did not type is linked to that PDF, and the grading prompt tells your agent to read it.",
    });
    const row = details.createDiv({ cls: "mse-btn-row" });
    const btn = row.createEl("button", {
      cls: "mse-btn-sm mse-btn-with-icon",
      attr: { type: "button", title: "Write a worksheet note and open Obsidian's Export to PDF" },
    });
    setIcon(btn.createSpan({ cls: "mse-btn-icon" }), "printer");
    btn.createSpan({ text: "Create worksheet PDF" });
    btn.addEventListener("click", () => {
      btn.disabled = true;
      void this.createWorksheet().finally(() => {
        btn.disabled = false;
      });
    });
    this.handwritingStatusEl = details.createDiv({ cls: "mse-handwriting-status" });
    this.updateHandwritingStatus();
    const worksheetExists =
      this.sessionFile !== null &&
      this.app.vault.getAbstractFileByPath(worksheetNotePath(this.sessionFile.path, session.sessionId)) !== null;
    details.open = worksheetExists || this.findHandwrittenPdf() !== null;
  }

  private findHandwrittenPdf(): TFile | null {
    if (!this.session || !this.sessionFile) return null;
    return this.plugin.vaultService.findHandwrittenPdf(this.sessionFile.path, this.session.sessionId);
  }

  private updateHandwritingStatus(): void {
    const el = this.handwritingStatusEl;
    if (!el || !this.session || !this.sessionFile) return;
    el.empty();
    const pdf = this.findHandwrittenPdf();
    if (pdf) {
      el.addClass("is-found");
      el.createSpan({ text: "Filled-in PDF found: " });
      const link = el.createEl("a", { text: pdf.name, href: "#" });
      link.addEventListener("click", (evt) => {
        evt.preventDefault();
        void this.app.workspace.getLeaf("tab").openFile(pdf);
      });
      el.createSpan({ text: ". It is linked to your unanswered free-text and flashcard questions when you submit." });
      return;
    }
    el.removeClass("is-found");
    const folder = this.sessionFile.parent?.path ?? "";
    el.createSpan({ text: "No filled-in PDF yet. Save it to " });
    el.createEl("code", { text: folder === "/" || folder === "" ? "(vault root)" : folder });
    el.createSpan({ text: " as " });
    el.createEl("code", { text: `${this.session.sessionId}….pdf` });
    el.createSpan({ text: "." });
  }

  /** Write the worksheet note, open it and start Obsidian's own Export to PDF where it exists. */
  private async createWorksheet(): Promise<void> {
    if (!this.session || !this.sessionFile) return;
    const markdown = buildWorksheetMarkdown(
      this.session,
      this.questionContexts.map((ctx) => ({
        num: ctx.num,
        type: ctx.answer.type,
        maxPoints: ctx.answer.maxPoints,
        questionId: ctx.answer.questionId,
        promptMd: ctx.promptMd,
        options: ctx.displayedOptions.map((o) => o.text),
        isMulti: ctx.isMulti,
      })),
    );
    let file: TFile;
    try {
      file = await this.plugin.vaultService.writeWorksheetNote(
        this.sessionFile.path,
        this.session.sessionId,
        markdown,
      );
    } catch (err: unknown) {
      new Notice(`Could not write the worksheet: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(file, { active: true, state: { mode: "preview" } });
    this.updateHandwritingStatus();
    // Obsidian's built-in "Export to PDF" (desktop). Not part of the public API, so fall back gracefully.
    const commands = (
      this.app as unknown as {
        commands?: { executeCommandById?: (id: string) => boolean };
      }
    ).commands;
    const started = Platform.isDesktopApp && commands?.executeCommandById?.("workspace:export-pdf") === true;
    new Notice(
      started
        ? "Worksheet ready. Export it as PDF, write your answers, then save the filled-in PDF into the session folder."
        : "Worksheet note opened. Export it as PDF from the note menu (⋯ → Export to PDF), or print it.",
      10000,
    );
  }

  /**
   * A handwritten answer in the results: the link to the PDF and, once graded, what the agent
   * read from it (`### Transcription` in the review), with a way to correct it and regrade.
   */
  private async renderHandwrittenAnswer(
    card: HTMLElement,
    session: Session,
    answer: Answer,
    reviewEntry: ReviewEntry | null,
    sourcePath: string,
    renderComp: Component,
  ): Promise<void> {
    card.createEl("h4", { cls: "mse-sublabel", text: "Your answer (handwritten)" });
    const linkEl = card.createDiv({ cls: "mse-md-body markdown-rendered mse-handwritten-link mse-muted" });
    await MarkdownRenderer.render(this.app, answer.answerText ?? "", linkEl, sourcePath, renderComp);

    const transcription = reviewEntry?.transcriptionMd ?? null;
    if (!transcription) {
      card.createDiv({
        cls: "mse-answer-box mse-muted",
        text: reviewEntry
          ? "No transcription in the review."
          : "When grading, your agent writes down what it read here, so you can check it.",
      });
      return;
    }

    const box = card.createDiv({ cls: "mse-answer-box mse-transcription" });
    box.createDiv({ cls: "mse-transcription-label mse-muted", text: "Read from your handwriting" });
    const body = box.createDiv({ cls: "mse-md-body markdown-rendered" });
    await MarkdownRenderer.render(this.app, transcription, body, this.reviewFile?.path ?? sourcePath, renderComp);

    const reviewFile = this.reviewFile;
    if (!reviewFile) return;
    const row = card.createDiv({ cls: "mse-btn-row mse-transcription-actions" });
    const fixBtn = row.createEl("button", {
      cls: "mse-btn-sm",
      text: "Correct transcription",
      attr: { type: "button", title: "Open the review note at this answer and edit its Transcription" },
    });
    fixBtn.addEventListener("click", () => {
      void this.app.workspace.getLeaf("tab").openFile(reviewFile, {
        active: true,
        eState: { line: Math.max(0, (reviewEntry?.line ?? 1) - 1) },
      });
    });
    const regradeBtn = row.createEl("button", {
      cls: "mse-btn-sm",
      text: "Copy regrade prompt",
      attr: { type: "button", title: "After correcting: let your agent regrade from the corrected text" },
    });
    regradeBtn.addEventListener("click", () => {
      const prompt = buildRegradeTranscriptionPrompt(
        reviewFile.path,
        this.sessionFile?.path ?? session.path ?? "",
        [answer.answerId],
        this.plugin.vaultService.getStudyPaths(),
      );
      void navigator.clipboard.writeText(prompt).then(() => {
        new Notice("Regrade prompt copied. Paste it to your agent after correcting the transcription.");
      });
    });
  }

  private handleMcSelectionChange(ctx: QuestionDisplayContext, optionsGroup: HTMLElement): void {
    const inputs = optionsGroup.querySelectorAll<HTMLInputElement>("input[value]");
    const selected: string[] = [];

    inputs.forEach((input) => {
      const parentLabel = input.closest(".mse-mc-option");
      if (parentLabel) {
        parentLabel.toggleClass("is-selected", input.checked);
      }
      if (input.checked) {
        selected.push(input.value);
      }
    });

    // Store canonical original option letters in deterministic A..I order
    ctx.answer.selected = selected.sort();
    this.updateProgressUI();
    this.scheduleAutosave();
  }

  private findReport(session: Session, questionId: string): ReportedQuestion | undefined {
    return session.reported.find((r) => r.questionId === questionId);
  }

  private upsertReport(
    session: Session,
    questionId: string,
    reason: string,
    commentRaw: string,
  ): void {
    const comment = commentRaw.trim();
    const remaining = session.reported.filter((r) => r.questionId !== questionId);
    if (comment !== "") {
      remaining.push({
        questionId,
        reason: reason.trim() || null,
        comment,
      });
    }
    session.reported = remaining;
  }

  private setActiveQuestion(index: number): void {
    if (index < 0 || index >= this.questionContexts.length) {
      return;
    }
    this.activeQuestionIndex = index;
    this.navButtons.forEach((btn, i) => {
      const active = i === index;
      btn.toggleClass("is-active", active);
      if (active) {
        btn.setAttribute("aria-current", "step");
      } else {
        btn.removeAttribute("aria-current");
      }
    });
    this.questionSections.forEach((section, i) => {
      section.toggleClass("is-active", i === index);
    });
  }

  private updateProgressUI(): void {
    if (!this.session) {
      return;
    }
    const total = this.session.answers.length;
    let answered = 0;

    const reportedIds = new Set(this.session.reported.map((r) => r.questionId));

    this.session.answers.forEach((answer, idx) => {
      const filled = isAnswered(answer);
      if (filled) {
        answered++;
      }
      const pill = this.navButtons[idx];
      if (pill) {
        pill.toggleClass("is-answered", filled);
        pill.toggleClass("is-reported", reportedIds.has(answer.questionId));
      }
    });

    if (this.progressCounterEl) {
      const timeMeta =
        this.session.timeMin !== null
          ? `Time limit: ${this.session.timeMin} min`
          : "No time limit";
      this.progressCounterEl.setText(`${answered} / ${total} answered · ${timeMeta}`);
    }

    if (this.progressFillEl) {
      const pct = total > 0 ? Math.round((answered / total) * 100) : 0;
      this.progressFillEl.setCssProps({ "--mse-progress": `${pct}%` });
    }
  }

  private get elapsedSeconds(): number {
    return this.clock.elapsedSeconds;
  }

  private startTimer(): void {
    this.stopTimer();
    this.clock.start();
    this.updateTimerUI();
    this.timerIntervalId = window.setInterval(() => {
      if (!this.session || this.session.status !== "in_progress") {
        this.stopTimer();
        return;
      }
      this.syncTimingOntoSession();
      this.updateTimerUI();
    }, 1000);
  }

  private stopTimer(): void {
    this.clock.stop();
    if (this.timerIntervalId !== null) {
      window.clearInterval(this.timerIntervalId);
      this.timerIntervalId = null;
    }
  }

  private syncTimingOntoSession(): void {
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

  private updateTimerUI(): void {
    if (!this.session || !this.timerEl) {
      return;
    }
    if (this.session.timeMin !== null) {
      const limitS = this.session.timeMin * 60;
      const remaining = limitS - this.elapsedSeconds;
      if (remaining >= 0) {
        this.timerEl.setText(formatClock(remaining));
        const warnThreshold = Math.min(300, Math.floor(limitS * 0.2));
        this.timerEl.toggleClass("is-warning", remaining <= warnThreshold);
        this.timerEl.removeClass("is-overtime");
      } else {
        const overtime = -remaining;
        this.timerEl.setText(`+${formatClock(overtime)} overtime`);
        this.timerEl.removeClass("is-warning");
        this.timerEl.addClass("is-overtime");
        this.overtimeBannerEl?.removeClass("mse-hidden");
      }
    } else {
      this.timerEl.setText(formatClock(this.elapsedSeconds));
      this.timerEl.removeClass("is-warning");
      this.timerEl.removeClass("is-overtime");
    }
  }

  private scheduleAutosave(): void {
    this.dirty = true;
    this.setSaveStatus("Unsaved…");

    if (this.autosaveTimerId !== null) {
      window.clearTimeout(this.autosaveTimerId);
    }

    const delay = Math.max(200, this.plugin.settings.autosaveDelayMs);
    this.autosaveTimerId = window.setTimeout(() => {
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
  private flushSave(trigger: "auto" | "manual" | "submit"): Promise<boolean> {
    if (this.autosaveTimerId !== null) {
      window.clearTimeout(this.autosaveTimerId);
      this.autosaveTimerId = null;
    }

    if (!this.session || !this.sessionFile) {
      return this.writeChain.then(() => false);
    }

    this.syncTimingOntoSession();
    const targetFile = this.sessionFile;
    const sessionRef = this.session;
    const hadUnsavedAnswers = this.dirty;
    this.dirty = false;
    this.setSaveStatus("Saving…");

    const run = this.writeChain.then(async (): Promise<boolean> => {
      try {
        const result = await this.plugin.vaultService.saveSessionFile(targetFile, sessionRef, {
          expectedContent: this.knownContent.get(targetFile) ?? null,
          force: trigger !== "auto",
        });
        if (!result.saved) {
          this.dirty = this.dirty || hadUnsavedAnswers;
          this.setSaveStatus("Not saved: note changed elsewhere");
          if (hadUnsavedAnswers && !this.conflictNoticeShown) {
            this.conflictNoticeShown = true;
            new Notice(
              "Your latest answers were not autosaved: this session note was changed outside the exam view (for example by sync, an agent or the Markdown editor). Press Save to overwrite the note with the answers shown here, or close and reopen the exam to load the note's version.",
              15000,
            );
          }
          return false;
        }
        this.knownContent.set(targetFile, result.content);
        this.conflictNoticeShown = false;
        if (!this.dirty) {
          this.setSaveStatus("Saved");
        }
        if (trigger === "manual") {
          new Notice("Exam progress saved to vault.");
        }
        return true;
      } catch (err: unknown) {
        this.dirty = this.dirty || hadUnsavedAnswers;
        const msg = err instanceof Error ? err.message : String(err);
        this.setSaveStatus("Save failed");
        new Notice(`Failed to save exam session: ${msg}`);
        return false;
      }
    });
    this.writeChain = run.then(() => undefined);
    return run;
  }

  private setSaveStatus(text: string): void {
    if (this.saveStatusEl) {
      this.saveStatusEl.setText(text);
    }
    // On phones the Save button is only shown when autosave could not write the note.
    this.examHeaderEl?.toggleClass(
      "has-save-problem",
      text === "Save failed" || text.startsWith("Not saved"),
    );
  }

  private openConfirmSubmit(): void {
    if (!this.session) {
      return;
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

    new ConfirmSubmitModal(
      this.app,
      {
        totalCount: this.session.answers.length,
        answeredCount,
        unansweredNumbers,
        elapsedSeconds: this.elapsedSeconds,
        overtimeSeconds: this.session.overtimeS ?? 0,
        handwrittenPdfName: handwrittenPdf?.name ?? null,
      },
      () => {
        void this.submitExam();
      },
    ).open();
  }

  private async submitExam(): Promise<void> {
    if (!this.session || !this.sessionFile) {
      return;
    }

    this.stopTimer();
    this.syncTimingOntoSession();
    const beforeSubmit = JSON.parse(JSON.stringify(this.session)) as Session;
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
      this.dirty = true;
      new Notice("The exam was not submitted because the session note could not be saved. Your answers are still here, please try again.");
      await this.renderCurrentMode();
      return;
    }
    this.refreshTabHeader();
    new Notice("Exam submitted! Multiple-choice questions have been auto-graded.");
    if (handwrittenPdf && linkedCount > 0) {
      new Notice(
        `${linkedCount} answer${linkedCount === 1 ? "" : "s"} linked to ${handwrittenPdf.name}. The grading prompt tells your agent to read it.`,
        8000,
      );
    }
    if (ungradable.length > 0) {
      new Notice(
        `${ungradable.length} multiple-choice question${ungradable.length === 1 ? " was" : "s were"} not auto-graded: the source question could not be found in the vault (${ungradable.join(", ")}).`,
        10000,
      );
    }

    await this.renderCurrentMode();
    this.plugin.refreshActiveBanner();
  }

  private handleKeydown(evt: KeyboardEvent): void {
    if (!this.session || this.session.status !== "in_progress") {
      return;
    }
    // Only react when this ExamView leaf is the active workspace view
    if (this.app.workspace.getActiveViewOfType(ExamView) !== this) {
      return;
    }

    if ((evt.metaKey || evt.ctrlKey) && evt.key.toLowerCase() === "s") {
      evt.preventDefault();
      void this.flushSave("manual");
      return;
    }

    if (
      !this.plugin.settings.enableMcNumberShortcuts ||
      evt.metaKey ||
      evt.ctrlKey ||
      evt.altKey
    ) {
      return;
    }

    // Do not hijack number keys while typing in an input or textarea
    const target = evt.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName;
      if (
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target.isContentEditable ||
        (tag === "INPUT" && (target as HTMLInputElement).type === "text")
      ) {
        return;
      }
    }

    if (/^[1-9]$/.test(evt.key)) {
      const idx = Number(evt.key) - 1;
      const inputs = this.mcOptionInputs.get(this.activeQuestionIndex);
      if (inputs && idx < inputs.length) {
        const optInput = inputs[idx]!;
        evt.preventDefault();
        optInput.click();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Read-Only Post-Exam Summary (status === "submitted")
  // ---------------------------------------------------------------------------

  private async renderSummaryView(
    session: Session,
    renderComp: Component,
    token: number,
  ): Promise<void> {
    this.contentEl.empty();

    const container = this.contentEl.createDiv({ cls: "mse-exam-container mse-summary-root" });

    const review = this.review;
    const score = computeSessionScore(session, review);
    const mcAnswers = session.answers.filter((a) => gradingKind(a, session.mode) === "mc");
    const needsAgentGrading = score.pendingAnswerIds.length > 0;

    // Header & status badge
    const header = container.createDiv({ cls: "mse-summary-header" });
    header.createEl("h1", { cls: "mse-summary-title", text: session.quizTitle });

    header.createSpan({
      cls: score.isFullyGraded ? summaryScoreBadgeClass(score.percent) : "mse-badge mse-badge-warn mse-badge-lg",
      text: formatSessionScore(score, !!review, "MC Score"),
    });

    // Properties panel
    const props = container.createDiv({ cls: "mse-props-panel" });

    const addPropRow = (label: string, buildVal: (el: HTMLElement) => void): void => {
      const row = props.createDiv({ cls: "mse-props-row" });
      row.createSpan({ cls: "mse-props-key", text: label });
      const val = row.createDiv({ cls: "mse-props-val" });
      buildVal(val);
    };

    addPropRow("Session file", (el) => {
      el.createEl("code", { text: this.sessionFile?.path ?? session.sessionId });
    });

    if (review && this.reviewFile) {
      addPropRow("Review", (el) => {
        el.createEl("strong", { text: review.reviewedBy ?? "AI Agent" });
        el.createSpan({ cls: "mse-muted", text: ` · ${review.date} · ` });
        el.createEl("code", { text: this.reviewFile!.path });
      });
    }

    addPropRow("Submitted", (el) => {
      const stamp = (session.submittedAt ?? session.startedAt).slice(0, 16).replace("T", " ");
      el.createSpan({ text: stamp });
      if (session.durationS !== null) {
        const mins = Math.floor(session.durationS / 60);
        const secs = session.durationS % 60;
        el.createSpan({ cls: "mse-muted", text: ` · Duration: ${mins} min ${secs} s` });
      }
      if (session.overtimeS !== null && session.overtimeS > 0) {
        el.createSpan({ cls: "mse-muted", text: " · " });
        el.createSpan({
          cls: "mse-badge mse-badge-err",
          text: `Overtime +${session.overtimeS} s`,
        });
      }
    });

    if (mcAnswers.length > 0) {
      const mcEarned = mcAnswers
        .filter((a) => a.result === "correct")
        .reduce((sum, a) => sum + a.maxPoints, 0);
      const mcMax = mcAnswers.reduce((sum, a) => sum + a.maxPoints, 0);
      addPropRow("Multiple choice", (el) => {
        el.createEl("strong", {
          text: `${score.mcCorrect} / ${score.mcTotal} correct (${formatNumber(mcEarned)} / ${formatNumber(mcMax)} pts)`,
        });
        el.createSpan({ cls: "mse-muted", text: " · auto-graded" });
      });
    }

    if (score.unresolvedMcIds.length) {
      addPropRow("Unresolved MC", (el) => {
        el.createSpan({ text: "Check the source quiz. These questions have no recorded result." });
      });
    }
    if (score.openTotalCount > 0) {
      addPropRow("Open answers", (el) => {
        el.createSpan({
          text: `${score.openGradedCount} / ${score.openTotalCount} graded by ${review?.reviewedBy ?? "AI Agent"}`,
        });
      });
    }

    // Review parse errors (e.g. broken frontmatter in reviews/<id>.md)
    if (this.reviewParseErrors.length > 0 && this.reviewFile) {
      const errBox = container.createDiv({ cls: "mse-alert mse-alert-err" });
      errBox.createEl("strong", {
        text: `Could not parse review file (${this.reviewFile.path}):`,
      });
      const ul = errBox.createEl("ul", { cls: "mse-notice-ul" });
      for (const err of this.reviewParseErrors) {
        ul.createEl("li", { text: formatErrorToString(err) });
      }
    }

    // Fault-tolerant review notices (e.g. skipped entry with invalid points)
    if (review && review.notices.length > 0) {
      const warnBox = container.createDiv({ cls: "mse-alert mse-alert-warn" });
      warnBox.createEl("strong", {
        text: `Review notices (${review.notices.length}):`,
      });
      const ul = warnBox.createEl("ul", { cls: "mse-notice-ul" });
      for (const notice of review.notices) {
        ul.createEl("li", { text: formatReviewNotice(notice) });
      }
    }

    // Action Bar / Agent Handoff Box
    if (!review) {
      const handoff = container.createDiv({ cls: "mse-alert mse-alert-info mse-handoff-box" });
      handoff.createEl("strong", {
        text: needsAgentGrading
          ? "Next step: Grade with your AI agent"
          : "Session saved as Markdown",
      });
      handoff.createEl("p", {
        text: needsAgentGrading
          ? "Copy the ready-to-paste grading prompt below and send it to Claude Code, Cowork, Antigravity, Codex, or Cursor. This view updates automatically as soon as your agent writes the review file."
          : "No answers need agent grading. You can still request feedback on this session.",
      });

      const handoffBtns = handoff.createDiv({ cls: "mse-btn-row" });

      const copyPromptBtn = handoffBtns.createEl("button", {
        text: "Copy agent grading prompt",
        cls: "mod-cta",
      });
      copyPromptBtn.addEventListener("click", () => {
        if (this.sessionFile) {
          void this.plugin.copyGradingPromptForSession(session.sessionId, this.sessionFile.path);
        }
      });

      if (this.sessionFile) {
        const openSessionBtn = handoffBtns.createEl("button", { text: "Open session note" });
        openSessionBtn.addEventListener("click", () => {
          if (this.sessionFile) {
            const leaf = this.app.workspace.getLeaf("tab");
            void leaf.openFile(this.sessionFile);
          }
        });
      }

      if (this.quizFile) {
        const retakeBtn = handoffBtns.createEl("button", { text: "Start new attempt" });
        retakeBtn.addEventListener("click", () => {
          if (this.quizFile) {
            void this.plugin.startNewExamFromQuizFile(this.quizFile);
          }
        });
      }
    } else {
      const actionBar = container.createDiv({ cls: "mse-review-action-bar mse-btn-row" });
      if (this.reviewFile) {
        const openReviewBtn = actionBar.createEl("button", {
          text: "Open review note",
          cls: "mod-cta mse-btn-sm",
        });
        openReviewBtn.addEventListener("click", () => {
          if (this.reviewFile) {
            const leaf = this.app.workspace.getLeaf("tab");
            void leaf.openFile(this.reviewFile);
          }
        });
      }
      if (this.sessionFile) {
        const openSessionBtn = actionBar.createEl("button", {
          text: "Open session note",
          cls: "mse-btn-sm",
        });
        openSessionBtn.addEventListener("click", () => {
          if (this.sessionFile) {
            const leaf = this.app.workspace.getLeaf("tab");
            void leaf.openFile(this.sessionFile);
          }
        });
      }
      const copyPromptBtn = actionBar.createEl("button", {
        text: "Copy grading prompt",
        cls: "mse-btn-sm",
      });
      copyPromptBtn.addEventListener("click", () => {
        if (this.sessionFile) {
          void this.plugin.copyGradingPromptForSession(session.sessionId, this.sessionFile.path);
        }
      });
      if (this.quizFile) {
        const retakeBtn = actionBar.createEl("button", {
          text: "Start new attempt",
          cls: "mse-btn-sm",
        });
        retakeBtn.addEventListener("click", () => {
          if (this.quizFile) {
            void this.plugin.startNewExamFromQuizFile(this.quizFile);
          }
        });
      }
    }

    this.renderAnkiMistakesButton(container, session, review);

    const sourcePath = this.getSourcePath();
    const reviewSourcePath = this.reviewFile?.path ?? sourcePath;

    // Overall Assessment & Recommendations from Review
    if (review?.overallMd) {
      const overallBox = container.createDiv({ cls: "mse-review-panel" });
      const head = overallBox.createDiv({ cls: "mse-review-panel-head" });
      head.createEl("h2", {
        cls: "mse-review-panel-title",
        text: `Overall assessment (${review.reviewedBy ?? "AI Agent"}, ${review.date})`,
      });
      const bodyEl = overallBox.createDiv({ cls: "mse-md-body markdown-rendered" });
      await MarkdownRenderer.render(
        this.app,
        review.overallMd,
        bodyEl,
        reviewSourcePath,
        renderComp,
      );
    }

    if (review && review.recommendations.length > 0) {
      const recBox = container.createDiv({ cls: "mse-review-panel mse-review-recs" });
      recBox.createEl("h2", {
        cls: "mse-review-panel-title",
        text: "Recommended next steps",
      });
      const ol = recBox.createEl("ol", { cls: "mse-rec-ol" });
      for (const rec of review.recommendations) {
        const li = ol.createEl("li", { cls: "mse-rec-li" });
        const textEl = li.createDiv({ cls: "mse-md-body mse-rec-text markdown-rendered" });
        await MarkdownRenderer.render(this.app, rec.text, textEl, reviewSourcePath, renderComp);
        if (rec.tags.length > 0) {
          const tagsRow = li.createDiv({ cls: "mse-rec-tags" });
          for (const tag of rec.tags) {
            tagsRow.createSpan({ cls: "mse-tag", text: tag });
          }
        }
      }
    }

    // Per-question breakdown with solutions, rubrics, explanations, and review feedback
    const reportMap = new Map(session.reported.map((r) => [r.questionId, r]));

    for (const ctx of this.questionContexts) {
      if (token !== this.renderToken) {
        return;
      }
      const { answer } = ctx;
      const reviewEntry = review?.entries[answer.answerId] ?? null;
      const card = container.createEl("section", { cls: "mse-question-card mse-summary-card" });

      const cardHeader = card.createDiv({ cls: "mse-question-header" });
      const left = cardHeader.createDiv({ cls: "mse-question-meta-left" });
      left.createSpan({ cls: "mse-question-num", text: `Question ${ctx.num}` });
      left.createSpan({
        cls: "mse-badge",
        text: answer.type === "mc" ? "MC" : answer.type === "free" ? "Free-text" : "Flashcard",
      });

      const kind = gradingKind(answer, session.mode);
      if (answer.type === "mc") {
        if (kind === "unresolved") {
          left.createSpan({
            cls: "mse-badge mse-badge-warn",
            text: `Not auto-graded (max ${formatNumber(answer.maxPoints)} pts)`,
            attr: { title: "No answer key: the source question was not found when this exam was submitted." },
          });
        } else if (answer.result === "correct") {
          left.createSpan({
            cls: "mse-badge mse-badge-ok",
            text: `Correct (${formatNumber(answer.maxPoints)} / ${formatNumber(answer.maxPoints)} pts)`,
          });
        } else {
          left.createSpan({
            cls: "mse-badge mse-badge-err",
            text: `Incorrect (0 / ${formatNumber(answer.maxPoints)} pts)`,
          });
        }
        if (answer.guessed) {
          left.createSpan({ cls: "mse-badge mse-badge-warn", text: "Guessed" });
        }
      } else if (kind === "skipped" || kind === "blank") {
        left.createSpan({
          cls: "mse-badge mse-badge-warn",
          text: kind === "skipped" ? "Skipped" : `Unanswered (0 / ${formatNumber(answer.maxPoints)} pts)`,
        });
      } else if (reviewEntry && reviewEntry.points !== null) {
        const ptsCls =
          reviewEntry.points >= answer.maxPoints
            ? "mse-badge mse-badge-ok"
            : reviewEntry.points > 0
              ? "mse-badge mse-badge-accent"
              : "mse-badge mse-badge-err";
        left.createSpan({
          cls: ptsCls,
          text: `${formatNumber(reviewEntry.points)} / ${formatNumber(answer.maxPoints)} pts`,
        });
      } else {
        left.createSpan({
          cls: "mse-badge mse-badge-warn",
          text: `Awaiting review (max ${formatNumber(answer.maxPoints)} pts)`,
        });
      }

      const right = cardHeader.createDiv({ cls: "mse-muted" });
      right.createEl("code", { text: answer.answerId });

      // Prompt
      const promptEl = card.createDiv({ cls: "mse-md-body markdown-rendered" });
      await MarkdownRenderer.render(this.app, ctx.promptMd, promptEl, sourcePath, renderComp);

      // Visual MC diff or student's text answer
      if (answer.type === "mc") {
        const diffWrap = card.createDiv({ cls: "mse-mc-options mse-mc-diff" });
        for (const opt of ctx.canonicalOptions) {
          const isCorrect = answer.correct.includes(opt.letter);
          const isSelected = answer.selected.includes(opt.letter);

          const row = diffWrap.createDiv({ cls: "mse-mc-option mse-mc-option-static" });
          if (kind === "unresolved") {
            if (isSelected) row.createSpan({ cls: "mse-badge", text: "Your choice" });
          } else if (isSelected && isCorrect) {
            row.addClass("is-correct");
          } else if (isSelected && !isCorrect) {
            row.addClass("is-incorrect");
          } else if (!isSelected && isCorrect) {
            row.addClass("is-missed");
          }

          row.createEl("strong", { cls: "mse-mc-letter", text: `${opt.letter}.` });
          const textWrap = row.createDiv({ cls: "mse-mc-option-text" });
          await MarkdownRenderer.render(this.app, opt.text, textWrap, sourcePath, renderComp);

          if (kind === "unresolved") continue;
          if (isSelected && isCorrect) {
            row.createSpan({ cls: "mse-badge mse-badge-ok", text: "Your choice · Correct" });
          } else if (isSelected && !isCorrect) {
            row.createSpan({ cls: "mse-badge mse-badge-err", text: "Your choice · Wrong" });
          } else if (isCorrect) {
            row.createSpan({ cls: "mse-badge mse-badge-warn", text: "Missed · Correct" });
          }
        }
      } else if (handwrittenPdfOfAnswer(answer) !== null) {
        await this.renderHandwrittenAnswer(card, session, answer, reviewEntry, sourcePath, renderComp);
      } else {
        card.createEl("h4", { cls: "mse-sublabel", text: "Your answer" });
        const answerBox = card.createDiv({ cls: "mse-answer-box" });
        if (answer.answerText && answer.answerText.trim() !== "") {
          // Rendered like the rest of the results, so LaTeX and lists in the answer show properly.
          answerBox.addClass("mse-md-body", "markdown-rendered");
          await MarkdownRenderer.render(this.app, answer.answerText, answerBox, sourcePath, renderComp);
        } else {
          answerBox.addClass("mse-muted");
          answerBox.setText("(no answer)");
        }
      }

      // AI Agent Review Feedback Box (points already in header; error-type badges + feedback here)
      if (reviewEntry && (reviewEntry.errorTypes.length > 0 || reviewEntry.feedbackMd !== "")) {
        const fbBox = card.createDiv({ cls: "mse-feedback-box" });
        const fbHead = fbBox.createDiv({ cls: "mse-feedback-head" });
        fbHead.createEl("strong", {
          text: `Feedback from ${review?.reviewedBy ?? "AI Agent"}`,
        });

        if (reviewEntry.errorTypes.length > 0) {
          const etRow = fbBox.createDiv({ cls: "mse-et-row" });
          for (const slug of reviewEntry.errorTypes) {
            etRow.createEl("code", { cls: "mse-et-chip", text: slug });
          }
        }

        if (reviewEntry.feedbackMd) {
          const fbBody = fbBox.createDiv({ cls: "mse-md-body markdown-rendered" });
          await MarkdownRenderer.render(
            this.app,
            reviewEntry.feedbackMd,
            fbBody,
            reviewSourcePath,
            renderComp,
          );
        }
      }

      // Reference Solution + Rubric + Explanation (now safely revealed!)
      const explanationMd = ctx.sourceQuestion?.explanationMd ?? null;
      const hasSolutionBlock =
        answer.solutionMd !== null || answer.rubricMd !== null || explanationMd !== null;

      if (hasSolutionBlock) {
        const solBox = card.createDiv({ cls: "mse-solution-box" });

        if (answer.solutionMd !== null) {
          const solHead = solBox.createDiv({ cls: "mse-solution-head" });
          solHead.createEl("strong", { text: "Reference solution" });
          if (answer.reference) {
            solHead.createSpan({ cls: "mse-muted", text: `Reference: ${answer.reference}` });
          }
          const solBody = solBox.createDiv({ cls: "mse-md-body markdown-rendered" });
          await MarkdownRenderer.render(
            this.app,
            answer.solutionMd,
            solBody,
            sourcePath,
            renderComp,
          );
        }

        if (answer.rubricMd !== null) {
          const rubWrap = solBox.createDiv({ cls: "mse-rubric-block" });
          rubWrap.createEl("strong", { text: "Grading rubric" });
          const rubBody = rubWrap.createDiv({ cls: "mse-md-body markdown-rendered" });
          await MarkdownRenderer.render(this.app, answer.rubricMd, rubBody, sourcePath, renderComp);
        }

        if (explanationMd !== null) {
          const expWrap = solBox.createDiv({
            cls: answer.solutionMd !== null || answer.rubricMd !== null ? "mse-rubric-block" : "",
          });
          const expHead = expWrap.createDiv({ cls: "mse-solution-head" });
          expHead.createEl("strong", { text: "Explanation" });
          if (answer.solutionMd === null && answer.reference) {
            expHead.createSpan({ cls: "mse-muted", text: `Reference: ${answer.reference}` });
          }
          const expBody = expWrap.createDiv({ cls: "mse-md-body markdown-rendered" });
          await MarkdownRenderer.render(this.app, explanationMd, expBody, sourcePath, renderComp);
        }
      } else if (answer.reference) {
        card.createDiv({
          cls: "mse-muted mse-ref-line",
          text: `Reference: ${answer.reference}`,
        });
      }

      const reported = reportMap.get(answer.questionId);
      if (reported) {
        card.createDiv({
          cls: "mse-muted mse-report-note",
          text: `Reported (${reported.reason ?? "note"}): ${reported.comment}`,
        });
      }
    }

    // Optional AI Suggestions panel (Question Corrections / Suggested Error Types)
    if (
      review &&
      (review.questionCorrections.length > 0 || review.newErrorTypes.length > 0)
    ) {
      const sugBox = container.createDiv({ cls: "mse-review-panel" });
      sugBox.createEl("h2", {
        cls: "mse-review-panel-title",
        text: "Suggestions from your AI agent (read-only)",
      });

      if (review.questionCorrections.length > 0) {
        sugBox.createEl("h4", { cls: "mse-sublabel", text: "Question corrections" });
        const ul = sugBox.createEl("ul", { cls: "mse-notice-ul" });
        for (const qc of review.questionCorrections) {
          const li = ul.createEl("li");
          li.createEl("code", { text: qc.questionId });
          li.createSpan({ text: `: ${qc.note}` });
        }
      }

      if (review.newErrorTypes.length > 0) {
        sugBox.createEl("h4", { cls: "mse-sublabel", text: "Suggested error types" });
        const ul = sugBox.createEl("ul", { cls: "mse-notice-ul" });
        for (const net of review.newErrorTypes) {
          const li = ul.createEl("li");
          li.createEl("code", { text: net.slug });
          li.createSpan({ text: `: ${net.description}` });
        }
      }
    }
  }
}

/** A text answer field inside the exam questions (free-text textarea or single-line input). */
function isAnswerField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement) || !target.closest(".mse-exam-container")) return false;
  return target.tagName === "TEXTAREA" || (target.tagName === "INPUT" && (target as HTMLInputElement).type === "text");
}

/** Phone layout: Obsidian mobile on a phone, or desktop with app.emulateMobile(true) in a narrow window. */
function isPhoneLayout(el: HTMLElement): boolean {
  return Platform.isPhone || el.ownerDocument.body.classList.contains("is-phone");
}
