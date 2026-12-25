import {
  Component,
  ItemView,
  type Menu,
  Notice,
  Platform,
  TFile,
  type ViewStateResult,
  type WorkspaceLeaf,
} from "obsidian";
import {
  type Session,
  buildWorksheetMarkdown,
  worksheetNotePath,
  writeSession,
} from "../formats";
import type MdStudyEnginePlugin from "../main";
import { buildRegradeTranscriptionPrompt } from "../templates/agentFiles";
import { collectMistakeAnkiItems } from "../anki/ankiMistakes";
import { ActiveExamRenderer, isPhoneLayout } from "./ActiveExamRenderer";
import { ConfirmSubmitModal } from "./ConfirmSubmitModal";
import { ExamController, type ExamControllerStore } from "./ExamController";
import { SummaryRenderer } from "./SummaryRenderer";
import {
  type ExamViewState,
  VIEW_TYPE_EXAM,
  summaryScoreBadgeClass,
} from "./examViewTypes";
import { showUnsavedAnswersNotice } from "./unsavedAnswersNotice";

export { type ExamViewState, VIEW_TYPE_EXAM, summaryScoreBadgeClass };

export class ExamView extends ItemView {
  private readonly plugin: MdStudyEnginePlugin;
  private readonly controller: ExamController<TFile>;
  private readonly activeRenderer: ActiveExamRenderer;
  private readonly summaryRenderer: SummaryRenderer;

  private renderComponent: Component | null = null;
  private renderToken = 0;
  private reviewRefreshTimerId: number | null = null;
  private timerIntervalId: number | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: MdStudyEnginePlugin) {
    super(leaf);
    this.plugin = plugin;
    this.activeRenderer = new ActiveExamRenderer(this.app);
    this.summaryRenderer = new SummaryRenderer(this.app);

    const store: ExamControllerStore<TFile> = {
      getFileByPath: (path) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        return file instanceof TFile ? file : null;
      },
      loadSessionFile: (file) => this.plugin.vaultService.loadSessionFile(file),
      loadQuizFile: (file) => this.plugin.vaultService.loadQuizFile(file),
      findSessionSources: (session) => this.plugin.vaultService.findSessionSources(session),
      findReviewForSession: (session, path) =>
        this.plugin.vaultService.findReviewForSession(session, path),
      findHandwrittenPdf: (sessionFilePath, sessionId) =>
        this.plugin.vaultService.findHandwrittenPdf(sessionFilePath, sessionId),
      saveSessionFile: (file, session, opts) =>
        this.plugin.vaultService.saveSessionFile(file, session, opts),
    };

    this.controller = new ExamController<TFile>(
      store,
      {
        getAutosaveDelayMs: () => this.plugin.settings.autosaveDelayMs,
        onSaveStatusChange: (status) => this.activeRenderer.setSaveStatus(status),
        onNotice: (message, timeoutMs) => {
          new Notice(message, timeoutMs);
        },
        onUnsavedRecovery: (file, session) => this.offerUnsavedAnswersRecovery(file, session),
        onLayoutDirty: () => this.app.workspace.requestSaveLayout(),
      },
      {
        timers: {
          setTimeout: (fn, ms) => window.setTimeout(fn, ms),
          clearTimeout: (id) => window.clearTimeout(id),
        },
      },
    );
  }

  getViewType(): string {
    return VIEW_TYPE_EXAM;
  }

  getDisplayText(): string {
    return this.controller.getDisplayText();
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
    const session = this.controller.session;
    const file = this.controller.sessionFile;
    if (!isPhoneLayout(this.contentEl) || !session || !file || session.status === "submitted") {
      return;
    }
    menu.addItem((item) =>
      item
        .setTitle("Save answers now")
        .setIcon("save")
        .onClick(() => {
          void this.controller.flushSave("manual");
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
    return this.controller.getViewState();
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
      const session = this.controller.session;
      if (!session || session.status !== "submitted") {
        return;
      }
      if (
        file.basename === session.sessionId ||
        file.path === this.controller.reviewFile?.path ||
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
      if (this.controller.session?.status === "in_progress") {
        this.refreshHandwritingStatus();
      }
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
    await this.controller.flushOnClose();
    this.resetRenderComponent();
  }

  isShowingSession(path: string): boolean {
    return this.controller.isShowingSession(path);
  }

  /**
   * Drop the loaded session without writing it back (used when the run is aborted
   * and its file is about to be deleted). Waits for any write already in flight.
   */
  async discardWithoutSaving(): Promise<void> {
    this.stopTimer();
    await this.controller.discardWithoutSaving();
  }

  /** Load a session file (and optional source quiz file) into this ExamView. */
  async loadSessionByPath(sessionPath: string, quizPath: string | null = null): Promise<void> {
    this.stopTimer();
    const loaded = await this.controller.loadSessionByPath(sessionPath, quizPath);
    if (!loaded.ok) {
      this.renderErrorState(loaded.error);
      return;
    }
    this.refreshTabHeader();
    await this.renderCurrentMode();
  }

  private offerUnsavedAnswersRecovery(file: TFile, session: Session): void {
    showUnsavedAnswersNotice(session.quizTitle, {
      overwrite: () => this.controller.forceOverwrite(file, session),
      copy: () => navigator.clipboard.writeText(writeSession(session)),
    });
  }

  private handleFileRename(file: unknown, oldPath: string): void {
    if (file instanceof TFile) {
      this.controller.handleFileRename(file, oldPath);
    }
  }

  private scheduleAutosave(): void {
    this.controller.scheduleAutosave();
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
    if (await this.controller.refreshReview()) {
      await this.renderCurrentMode();
    }
  }

  private refreshHandwritingStatus(): void {
    const session = this.controller.session;
    const sessionFile = this.controller.sessionFile;
    if (!session || !sessionFile) return;
    this.activeRenderer.updateHandwritingStatus(
      this.controller.findHandwrittenPdf(),
      session.sessionId,
      sessionFile.parent?.path ?? "",
      (pdf) => {
        void this.app.workspace.getLeaf("tab").openFile(pdf);
      },
    );
  }

  /** Write the worksheet note, open it and start Obsidian's own Export to PDF where it exists. */
  private async createWorksheet(): Promise<void> {
    const session = this.controller.session;
    const sessionFile = this.controller.sessionFile;
    if (!session || !sessionFile) return;

    const contexts = this.controller.buildQuestionContexts();
    const markdown = buildWorksheetMarkdown(
      session,
      contexts.map((ctx) => ({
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
        sessionFile.path,
        session.sessionId,
        markdown,
      );
    } catch (err: unknown) {
      new Notice(
        `Could not write the worksheet: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(file, { active: true, state: { mode: "preview" } });
    this.refreshHandwritingStatus();
    // Obsidian's built-in "Export to PDF" (desktop). Not part of the public API, so fall back gracefully.
    const commands = (
      this.app as unknown as {
        commands?: { executeCommandById?: (id: string) => boolean };
      }
    ).commands;
    const started =
      Platform.isDesktopApp && commands?.executeCommandById?.("workspace:export-pdf") === true;
    new Notice(
      started
        ? "Worksheet ready. Export it as PDF, write your answers, then save the filled-in PDF into the session folder."
        : "Worksheet note opened. Export it as PDF from the note menu (⋯ → Export to PDF), or print it.",
      10000,
    );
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
    const session = this.controller.session;
    if (!session) {
      this.renderEmptyState();
      return;
    }

    const token = ++this.renderToken;
    const renderComp = this.resetRenderComponent();
    const isStale = (): boolean => token !== this.renderToken;
    const questionContexts = this.controller.buildQuestionContexts();

    if (session.status === "submitted") {
      this.stopTimer();
      await this.summaryRenderer.render(
        this.contentEl,
        {
          session,
          sessionFilePath: this.controller.sessionFile?.path ?? null,
          review: this.controller.review,
          reviewFilePath: this.controller.reviewFile?.path ?? null,
          reviewParseErrors: this.controller.reviewParseErrors,
          hasQuizFile: this.controller.quizFile !== null,
          sourcePath: this.controller.getSourcePath(),
          questionContexts,
          driftedQuestions: this.controller.driftedQuestions,
          isAnkiAvailable: this.plugin.isAnkiConnectAvailable(),
        },
        {
          onCopyGradingPrompt: () => {
            if (this.controller.sessionFile) {
              void this.plugin.copyGradingPromptForSession(
                session.sessionId,
                this.controller.sessionFile.path,
              );
            }
          },
          onOpenSessionFile: () => {
            if (this.controller.sessionFile) {
              const leaf = this.app.workspace.getLeaf("tab");
              void leaf.openFile(this.controller.sessionFile);
            }
          },
          onOpenReviewFile: () => {
            if (this.controller.reviewFile) {
              const leaf = this.app.workspace.getLeaf("tab");
              void leaf.openFile(this.controller.reviewFile);
            }
          },
          onOpenReviewAtLine: (line) => {
            if (this.controller.reviewFile) {
              void this.app.workspace.getLeaf("tab").openFile(this.controller.reviewFile, {
                active: true,
                eState: { line },
              });
            }
          },
          onCopyRegradePrompt: (answerId) => {
            const reviewFile = this.controller.reviewFile;
            if (!reviewFile) return;
            const prompt = buildRegradeTranscriptionPrompt(
              reviewFile.path,
              this.controller.sessionFile?.path ?? session.path ?? "",
              [answerId],
              this.plugin.vaultService.getStudyPaths(),
            );
            void navigator.clipboard.writeText(prompt).then(() => {
              new Notice(
                "Regrade prompt copied. Paste it to your agent after correcting the transcription.",
              );
            });
          },
          onRetakeQuiz: () => {
            if (this.controller.quizFile) {
              void this.plugin.startNewExamFromQuizFile(this.controller.quizFile);
            }
          },
          onPushMistakesToAnki: async () => {
            const entries = await this.plugin.vaultService.discoverAllQuizzes();
            const quizzes = entries.flatMap((e) => (e.quiz ? [e.quiz] : []));
            const items = collectMistakeAnkiItems(
              session,
              this.controller.review,
              this.controller.sourceQuestionsById,
              quizzes,
            );
            await this.plugin.pushItemsToAnki(items, "your mistakes", { markDueToday: true });
          },
        },
        renderComp,
        isStale,
      );
    } else {
      const sessionFile = this.controller.sessionFile;
      const hasWorksheetNote =
        sessionFile !== null &&
        this.app.vault.getAbstractFileByPath(
          worksheetNotePath(sessionFile.path, session.sessionId),
        ) !== null;
      await this.activeRenderer.render(
        this.contentEl,
        {
          session,
          sessionFilePath: sessionFile?.path ?? null,
          sessionFolderPath: sessionFile?.parent?.path ?? "",
          sourcePath: this.controller.getSourcePath(),
          questionContexts,
          driftedQuestions: this.controller.driftedQuestions,
          elapsedSeconds: this.controller.elapsedSeconds,
          enableMcNumberShortcuts: this.plugin.settings.enableMcNumberShortcuts,
          hasWorksheetNote,
          findHandwrittenPdf: () => this.controller.findHandwrittenPdf(),
          findReport: (questionId) => this.controller.findReport(questionId),
          getProgress: () => this.controller.getProgress(),
        },
        {
          onAbort: () => {
            if (this.controller.sessionFile) {
              this.plugin.confirmAbortSession(this.controller.sessionFile, session.quizTitle);
            }
          },
          onSave: () => {
            void this.controller.flushSave("manual");
          },
          onSubmit: () => {
            this.openConfirmSubmit();
          },
          onCreateWorksheet: () => this.createWorksheet(),
          onOpenHandwrittenPdf: (pdf) => {
            void this.app.workspace.getLeaf("tab").openFile(pdf);
          },
          onMcSelectionChange: (answer, selected) => {
            this.controller.setMcSelection(answer, selected);
          },
          onMcGuessedChange: (answer, guessed) => {
            this.controller.setMcGuessed(answer, guessed);
          },
          onTextAnswerChange: (answer, rawText) => {
            this.controller.setTextAnswer(answer, rawText);
          },
          onReportChange: (questionId, reason, commentRaw) => {
            this.controller.upsertReport(questionId, reason, commentRaw);
          },
        },
        renderComp,
        isStale,
      );
      if (!isStale()) {
        this.startTimer();
      }
    }
  }

  private startTimer(): void {
    this.stopTimer();
    this.controller.startClock();
    if (this.controller.session) {
      this.activeRenderer.updateTimerUI(this.controller.session, this.controller.elapsedSeconds);
    }
    this.timerIntervalId = window.setInterval(() => {
      const session = this.controller.session;
      if (!session || session.status !== "in_progress") {
        this.stopTimer();
        return;
      }
      this.controller.syncTimingOntoSession();
      this.activeRenderer.updateTimerUI(session, this.controller.elapsedSeconds);
    }, 1000);
  }

  private stopTimer(): void {
    this.controller.stopClock();
    if (this.timerIntervalId !== null) {
      window.clearInterval(this.timerIntervalId);
      this.timerIntervalId = null;
    }
  }

  private openConfirmSubmit(): void {
    const summary = this.controller.getSubmitSummary();
    if (!summary) {
      return;
    }
    new ConfirmSubmitModal(this.app, summary, () => {
      void this.submitExam();
    }).open();
  }

  private async submitExam(): Promise<void> {
    if (!this.controller.session || !this.controller.sessionFile) {
      return;
    }
    this.stopTimer();
    const { submitted } = await this.controller.submitExam();
    if (!submitted) {
      await this.renderCurrentMode();
      return;
    }
    this.refreshTabHeader();
    await this.renderCurrentMode();
    this.plugin.refreshActiveBanner();
  }

  private handleKeydown(evt: KeyboardEvent): void {
    const session = this.controller.session;
    if (!session || session.status !== "in_progress") {
      return;
    }
    // Only react when this ExamView leaf is the active workspace view
    if (this.app.workspace.getActiveViewOfType(ExamView) !== this) {
      return;
    }

    if ((evt.metaKey || evt.ctrlKey) && evt.key.toLowerCase() === "s") {
      evt.preventDefault();
      void this.controller.flushSave("manual");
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
      if (this.activeRenderer.triggerMcShortcut(idx)) {
        evt.preventDefault();
      }
    }
  }
}
