import { MarkdownView, Notice, Platform, Plugin, TFile } from "obsidian";
import {
  type AnkiPushItem,
  AnkiConnectClient,
  ankiConnectTroubleshooting,
  formatAnkiPushSummary,
  pushToAnki,
} from "./anki/ankiConnect";
import {
  type AnkiQuestionStats,
  type AnkiReportQuestionInfo,
  classifyAnkiStats,
  fetchAnkiCardStats,
  renderAnkiStatsReport,
} from "./anki/ankiStats";
import {
  groupBySubject,
  handwrittenPdfsOfSession,
  isInArchivedSubject,
  type Quiz,
  sanitizeExamDateOverrides,
} from "./formats";
import {
  DEFAULT_SETTINGS,
  type MdStudyEngineSettings,
  MdStudyEngineSettingTab,
} from "./settings";
import { buildGradingPrompt } from "./templates/agentFiles";
import { type QuizFileEntry, type SubmittedSessionSummaryEntry, VaultService } from "./vaultService";
import { AbortSessionModal } from "./views/AbortSessionModal";
import { DeleteResultModal } from "./views/DeleteResultModal";
import { CustomExamModal, type CustomExamPreset } from "./views/CustomExamModal";
import { ExamView, type ExamViewState, VIEW_TYPE_EXAM } from "./views/ExamView";
import { HubView, VIEW_TYPE_HUB } from "./views/HubView";
import {
  clearNoteChrome,
  renderNoteBanner,
  revealMarkdownInView,
} from "./views/NoteBanner";
import { QuizPickerModal, SessionPickerModal } from "./views/QuizPickerModal";
import { type ValidationIssueGroup, ValidationModal } from "./views/ValidationModal";

export default class MdStudyEnginePlugin extends Plugin {
  settings: MdStudyEngineSettings = { ...DEFAULT_SETTINGS };
  vaultService!: VaultService;

  private bannerRefreshTimerId: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.vaultService = new VaultService(
      this.app,
      () => this.settings.studyFolder,
      () => this.settings.sessionStorageMode,
      this.manifest.version,
    );

    this.registerView(VIEW_TYPE_EXAM, (leaf) => new ExamView(leaf, this));
    this.registerView(VIEW_TYPE_HUB, (leaf) => new HubView(leaf, this));

    this.addSettingTab(new MdStudyEngineSettingTab(this.app, this));

    this.addRibbonIcon("graduation-cap", "Mockdown Exams: Open study hub", () => {
      void this.openHubView();
    });

    this.addCommand({
      id: "open-study-hub",
      name: "Open study hub & onboarding",
      callback: () => {
        void this.openHubView();
      },
    });

    this.addCommand({
      id: "start-exam-current-note",
      name: "Start mock exam from current note",
      callback: () => {
        void this.startFromActiveNote();
      },
    });

    this.addCommand({
      id: "open-quiz-picker",
      name: "Open quiz picker (quick modal)",
      callback: () => {
        void this.openQuizPicker();
      },
    });

    this.addCommand({
      id: "open-custom-exam-mixer",
      name: "Build custom mixed exam",
      callback: () => {
        void this.openCustomExamMixer();
      },
    });

    this.addCommand({
      id: "resume-exam-session",
      name: "Resume in-progress exam session",
      callback: () => {
        void this.openInProgressSessionPicker();
      },
    });

    this.addCommand({
      id: "push-quiz-to-anki",
      name: "Push quiz set to Anki",
      checkCallback: (checking) => {
        if (!this.isAnkiConnectAvailable()) return false;
        if (!checking) void this.pushActiveOrPickedQuizToAnki();
        return true;
      },
    });

    this.addCommand({
      id: "pull-anki-stats",
      name: "Pull Anki stats",
      checkCallback: (checking) => {
        if (!this.isAnkiConnectAvailable()) return false;
        if (!checking) void this.pullAnkiStats();
        return true;
      },
    });

    this.addCommand({
      id: "validate-current-quiz",
      name: "Validate current quiz note",
      callback: () => {
        void this.validateActiveQuizNote();
      },
    });

    this.addCommand({
      id: "validate-all-quizzes",
      name: "Validate all quiz notes in vault",
      callback: () => {
        void this.validateAllVaultQuizzes();
      },
    });

    this.addCommand({
      id: "initialize-agent-files",
      name: "Initialize agent files (FORMAT.md, AGENTS.md, validate.cjs)",
      callback: async () => {
        const result = await this.vaultService.initializeAgentFiles();
        this.refreshOpenHubViews();
        if (result.created.length === 0) {
          new Notice("All study folders and agent files already exist.");
        } else {
          new Notice(
            `Initialized ${result.created.length} item(s) in "${result.studyFolder || "/"}".`,
          );
        }
      },
    });

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.refreshActiveBanner();
      }),
    );

    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        this.refreshActiveBanner();
      }),
    );

    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (activeView?.file?.path === file.path) {
          this.scheduleBannerRefresh();
        }
      }),
    );

    this.app.workspace.onLayoutReady(() => {
      this.refreshAllMarkdownBanners();
      void this.vaultService.syncValidator().then(changed => {
        if (changed) this.refreshOpenHubViews();
      }).catch((error: unknown) => {
        console.error("Mockdown Exams: validator update failed", error);
        new Notice("Could not update validate.cjs. Check the shared study folder.");
      });
      if (!this.settings.hasOpenedHubOnFirstRun) {
        this.settings.hasOpenedHubOnFirstRun = true;
        void this.saveSettings();
        void this.openHubView();
      }
    });
  }

  onunload(): void {
    if (this.bannerRefreshTimerId !== null) {
      window.clearTimeout(this.bannerRefreshTimerId);
      this.bannerRefreshTimerId = null;
    }

    // Remove any injected banners and spoiler covers from open MarkdownViews cleanly
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view instanceof MarkdownView) {
        clearNoteChrome(leaf.view);
      }
    }
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<MdStudyEngineSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved ?? {});
    const stringList = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((f): f is string => typeof f === "string") : [];
    this.settings.archivedSubjectFolders = stringList(this.settings.archivedSubjectFolders);
    this.settings.archivedSessionIds = stringList(this.settings.archivedSessionIds);
    this.settings.subjectExamDates = sanitizeExamDateOverrides(this.settings.subjectExamDates);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private scheduleBannerRefresh(): void {
    if (this.bannerRefreshTimerId !== null) {
      window.clearTimeout(this.bannerRefreshTimerId);
    }
    this.bannerRefreshTimerId = window.setTimeout(() => {
      this.bannerRefreshTimerId = null;
      this.refreshActiveBanner();
    }, 250);
  }

  refreshActiveBanner(): void {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!activeView) {
      return;
    }
    const file = activeView.file;
    if (!file) {
      clearNoteChrome(activeView);
      return;
    }
    void renderNoteBanner(this, activeView, file);
  }

  refreshAllMarkdownBanners(): void {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view instanceof MarkdownView) {
        if (leaf.view.file) {
          void renderNoteBanner(this, leaf.view, leaf.view.file);
        } else {
          clearNoteChrome(leaf.view);
        }
      }
    }
  }

  /** Open a note in raw Markdown mode (lifting the spoiler cover) and scroll to `line` (1-based). */
  async openNoteForEditing(file: TFile, line = 1): Promise<void> {
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(file, {
      eState: { line: Math.max(0, line - 1) },
    });
    if (leaf.view instanceof MarkdownView) {
      revealMarkdownInView(leaf.view, file.path);
      await renderNoteBanner(this, leaf.view, file);
    }
  }

  async openHubView(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_HUB);
    if (existing.length > 0) {
      const leaf = existing[0]!;
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
      if (leaf.view instanceof HubView) {
        await leaf.view.render();
      }
      return;
    }

    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({
      type: VIEW_TYPE_HUB,
      active: true,
    });
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  /**
   * Re-render open hubs right away. Hubs follow vault changes on their own (debounced); this is
   * for state outside the vault, such as archive settings, or when a change must show at once.
   */
  refreshOpenHubViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_HUB)) {
      if (leaf.view instanceof HubView) {
        void leaf.view.render();
      }
    }
  }

  openPluginSettings(): void {
    const appWithSettings = this.app as unknown as {
      setting?: {
        open?: () => void;
        openTabById?: (id: string) => void;
      };
    };
    appWithSettings.setting?.open?.();
    appWithSettings.setting?.openTabById?.(this.manifest.id);
  }

  async openQuizPicker(): Promise<void> {
    const archived = this.settings.archivedSubjectFolders;
    const allEntries = await this.vaultService.discoverAllQuizzes();
    const entries = allEntries.filter((e) => !isInArchivedSubject(e.file.path, archived));
    if (entries.length === 0) {
      new Notice(
        allEntries.length > 0
          ? "All subjects are archived — restore one in the Study Hub."
          : "No quiz notes found yet — opening Study Hub to get started.",
      );
      await this.openHubView();
      return;
    }

    new QuizPickerModal(this.app, entries, (entry: QuizFileEntry) => {
      if (entry.quiz) {
        void this.startNewExamFromQuizFile(entry.file);
      } else {
        const paths = this.vaultService.getStudyPaths();
        new ValidationModal(
          this.app,
          "Quiz validation errors",
          [{ filePath: entry.file.path, file: entry.file, errors: entry.errors }],
          paths.formatFile,
          (targetFile, line) => this.openNoteForEditing(targetFile, line),
        ).open();
      }
    }).open();
  }

  /** Anki push is opt-in (settings) and needs AnkiConnect on the desktop app. */
  isAnkiConnectAvailable(): boolean {
    return Platform.isDesktopApp && this.settings.ankiConnectEnabled;
  }

  async pushQuizToAnki(quiz: Quiz): Promise<void> {
    await this.pushItemsToAnki(
      quiz.questions.map((question) => ({ quiz, question })),
      `"${quiz.title}"`,
    );
  }

  /** Push every question of a subject's valid sets to Anki in one batch (one notice, one sync). */
  async pushSubjectToAnki(subjectName: string, quizzes: readonly Quiz[]): Promise<void> {
    const seen = new Set<string>();
    const items: AnkiPushItem[] = [];
    for (const quiz of quizzes) {
      for (const question of quiz.questions) {
        // A question shared by two sets becomes one card.
        if (seen.has(question.questionId)) continue;
        seen.add(question.questionId);
        items.push({ quiz, question });
      }
    }
    await this.pushItemsToAnki(items, `"${subjectName}"`);
  }

  async pushItemsToAnki(
    items: AnkiPushItem[],
    label: string,
    extra: { markDueToday?: boolean } = {},
  ): Promise<void> {
    if (items.length === 0) {
      new Notice("Nothing to push to Anki.");
      return;
    }
    const progress = new Notice(`Pushing ${items.length} card(s) to Anki…`, 0);
    try {
      const client = new AnkiConnectClient(this.settings.ankiConnectUrl);
      const result = await pushToAnki(client, items, {
        rootDeck: this.settings.ankiRootDeck,
        autoSync: this.settings.ankiAutoSync,
        markDueToday: extra.markDueToday ?? false,
      });
      progress.hide();
      new Notice(formatAnkiPushSummary(label, result), 8000);
    } catch (err: unknown) {
      progress.hide();
      new Notice(ankiConnectTroubleshooting(err), 10000);
    }
  }

  /**
   * Read review stats of pushed cards from Anki and write one `anki-stats.md` per subject.
   * `subjectFolder` limits it to one subject (`""` is the vault root); omit it for all subjects.
   */
  async pullAnkiStats(subjectFolder?: string): Promise<void> {
    if (!this.isAnkiConnectAvailable()) {
      new Notice("Turn on AnkiConnect in the plugin settings first (desktop only).");
      return;
    }
    const progress = new Notice("Pulling stats from Anki…", 0);
    try {
      const client = new AnkiConnectClient(this.settings.ankiConnectUrl);
      const fetched = await fetchAnkiCardStats(client, { syncFirst: this.settings.ankiAutoSync });
      const archived = this.settings.archivedSubjectFolders;
      const entries = (await this.vaultService.discoverAllQuizzes()).filter(
        (e): e is typeof e & { quiz: Quiz } =>
          e.quiz !== null && !isInArchivedSubject(e.file.path, archived),
      );
      const groups = groupBySubject(entries, (e) => ({ title: e.quiz.title, path: e.file.path })).filter(
        (g) => subjectFolder === undefined || g.folder === subjectFolder,
      );

      let subjects = 0;
      let struggling = 0;
      let unseen = 0;
      for (const group of groups) {
        const stats = new Map<string, AnkiQuestionStats>();
        const questions = new Map<string, AnkiReportQuestionInfo>();
        for (const { quiz } of group.items) {
          for (const question of quiz.questions) {
            const found = fetched.statsByQuestionId.get(question.questionId);
            if (!found || stats.has(question.questionId)) continue;
            stats.set(question.questionId, found);
            questions.set(question.questionId, {
              quizTitle: quiz.title,
              questionMd: question.questionMd,
            });
          }
        }
        if (stats.size === 0) continue;
        const markdown = renderAnkiStatsReport({
          subjectLabel: group.name,
          stats,
          questions,
          now: new Date(),
          synced: fetched.synced,
          syncError: fetched.syncError,
        });
        await this.vaultService.writeAnkiStatsReport(group.folder, markdown);
        subjects++;
        for (const s of stats.values()) {
          const cls = classifyAnkiStats(s);
          if (cls === "struggling") struggling++;
          else if (cls === "unseen") unseen++;
        }
      }
      progress.hide();

      if (subjects === 0) {
        new Notice(
          "No pushed cards found in Anki for your sets yet. Push a set to Anki first, then pull again.",
          8000,
        );
        return;
      }
      let text = `Anki stats updated for ${subjects} subject${subjects === 1 ? "" : "s"}: ${struggling} struggling, ${unseen} unseen.`;
      if (fetched.synced === false) {
        text += " AnkiWeb sync failed, so these numbers come from the local collection.";
      }
      new Notice(text, 8000);
    } catch (err: unknown) {
      progress.hide();
      new Notice(ankiConnectTroubleshooting(err), 10000);
    }
  }

  private async pushActiveOrPickedQuizToAnki(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (file && this.vaultService.getCachedDocumentType(file) === "quiz") {
      const { quiz, errors } = await this.vaultService.loadQuizFile(file);
      if (quiz) {
        await this.pushQuizToAnki(quiz);
        return;
      }
      new Notice(errors[0]?.message ?? "This quiz note could not be parsed.");
      return;
    }
    const archived = this.settings.archivedSubjectFolders;
    const entries = (await this.vaultService.discoverAllQuizzes()).filter(
      (e) => e.quiz !== null && !isInArchivedSubject(e.file.path, archived),
    );
    if (entries.length === 0) {
      new Notice("No valid quiz sets found to push.");
      return;
    }
    new QuizPickerModal(this.app, entries, (entry: QuizFileEntry) => {
      if (entry.quiz) void this.pushQuizToAnki(entry.quiz);
    }).open();
  }

  async openCustomExamMixer(preset?: CustomExamPreset): Promise<void> {
    const archived = this.settings.archivedSubjectFolders;
    const allEntries = await this.vaultService.discoverAllQuizzes();
    const entries = allEntries.filter((e) => !isInArchivedSubject(e.file.path, archived));
    const hasValid = entries.some((e) => e.quiz !== null);
    if (!hasValid) {
      new Notice(
        entries.length < allEntries.length
          ? "All subjects are archived — restore one in the Study Hub."
          : "No valid quiz notes found yet — opening Study Hub to get started.",
      );
      await this.openHubView();
      return;
    }

    const [weakQuestionIds, practicedQuestionIds, ankiStrugglingIds] = await Promise.all([
      this.vaultService.collectWeakQuestionIds(),
      this.vaultService.collectPracticedQuestionIds(),
      this.vaultService.collectAnkiStrugglingQuestionIds(),
    ]);
    new CustomExamModal(
      this.app,
      this,
      entries,
      weakQuestionIds,
      practicedQuestionIds,
      preset,
      ankiStrugglingIds,
    ).open();
  }

  async startCustomExam(customQuiz: Quiz, sessionsDir: string): Promise<void> {
    try {
      const { file: sessionFile } = await this.vaultService.createNewSessionFile(
        customQuiz,
        undefined,
        sessionsDir,
      );
      await this.openExamLeaf({
        sessionPath: sessionFile.path,
        quizPath: null,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`Failed to start custom exam: ${msg}`);
    }
  }

  async openInProgressSessionPicker(): Promise<void> {
    const sessions = await this.vaultService.discoverInProgressSessions();
    if (sessions.length === 0) {
      new Notice("No in-progress exam sessions found.");
      return;
    }

    new SessionPickerModal(this.app, sessions, (entry) => {
      void this.openSessionFileInExamView(entry.file);
    }).open();
  }

  async startFromActiveNote(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice("Open a quiz note (exam: quiz) first, or use 'Open quiz picker'.");
      return;
    }

    const docType = this.vaultService.getCachedDocumentType(file);
    if (docType === "session") {
      await this.openSessionFileInExamView(file);
      return;
    }

    await this.startNewExamFromQuizFile(file);
  }

  async startNewExamFromQuizFile(file: TFile): Promise<void> {
    const { quiz, errors } = await this.vaultService.loadQuizFile(file);
    if (!quiz) {
      const paths = this.vaultService.getStudyPaths();
      new ValidationModal(
        this.app,
        "Quiz validation errors",
        [{ filePath: file.path, file, errors }],
        paths.formatFile,
        (targetFile, line) => this.openNoteForEditing(targetFile, line),
      ).open();
      return;
    }

    // One open run per set: starting again continues the unfinished run instead of
    // piling up identical in-progress sessions. Abort it (orange ✕) to start fresh.
    const existing = await this.findInProgressSessionForQuiz(quiz.quizId);
    if (existing) {
      new Notice("Continuing your unfinished run of this set.");
      await this.openSessionFileInExamView(existing);
      return;
    }

    try {
      const { file: sessionFile } = await this.vaultService.createNewSessionFile(quiz, file.path);
      await this.openExamLeaf({
        sessionPath: sessionFile.path,
        quizPath: file.path,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`Failed to start mock exam: ${msg}`);
    }
  }

  /** Most recently started in-progress session of a set, if any. */
  async findInProgressSessionForQuiz(quizId: string): Promise<TFile | null> {
    const sessions = await this.vaultService.discoverInProgressSessions();
    const matches = sessions
      .filter((e) => e.session?.quizId === quizId)
      .sort((a, b) => (b.session?.startedAt ?? "").localeCompare(a.session?.startedAt ?? ""));
    return matches[0]?.file ?? null;
  }

  /** Ask, then abort an in-progress run without grading and delete its session file. */
  confirmAbortSession(sessionFile: TFile, setTitle: string): void {
    new AbortSessionModal(this.app, setTitle, () => {
      void this.abortSession(sessionFile);
    }).open();
  }

  confirmDeleteResult(entry: SubmittedSessionSummaryEntry): void {
    new DeleteResultModal(this.app, entry.session.quizTitle, entry.reviewFile !== null, () => {
      void this.deleteResult(entry);
    }).open();
  }

  async deleteResult(entry: SubmittedSessionSummaryEntry): Promise<void> {
    try {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_EXAM)) {
        if (leaf.view instanceof ExamView && leaf.view.isShowingSession(entry.file.path)) {
          await leaf.view.discardWithoutSaving();
          leaf.detach();
        }
      }
      await this.vaultService.trashSubmittedSession(entry.file, entry.reviewFile);
      const id = entry.session.sessionId;
      if (this.settings.archivedSessionIds.includes(id)) {
        this.settings.archivedSessionIds = this.settings.archivedSessionIds.filter((x) => x !== id);
        await this.saveSettings();
      }
      new Notice(entry.reviewFile ? "Result and review deleted." : "Result deleted.");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`Failed to delete result: ${msg}`);
    }
    this.refreshOpenHubViews();
  }

  async setResultArchived(sessionId: string, archived: boolean): Promise<void> {
    const rest = this.settings.archivedSessionIds.filter((x) => x !== sessionId);
    this.settings.archivedSessionIds = archived ? [...rest, sessionId] : rest;
    await this.saveSettings();
    this.refreshOpenHubViews();
  }

  async abortSession(sessionFile: TFile): Promise<void> {
    try {
      // Stop open exam tabs of this session first, so no autosave recreates the file.
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_EXAM)) {
        if (leaf.view instanceof ExamView && leaf.view.isShowingSession(sessionFile.path)) {
          await leaf.view.discardWithoutSaving();
          leaf.detach();
        }
      }
      await this.vaultService.trashInProgressSession(sessionFile);
      new Notice("Run aborted. The session was deleted without grading.");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`Failed to abort session: ${msg}`);
    }
  }

  async openSessionFileInExamView(sessionFile: TFile): Promise<void> {
    await this.openExamLeaf({
      sessionPath: sessionFile.path,
      quizPath: null,
    });
  }

  private async openExamLeaf(state: ExamViewState): Promise<void> {
    // Reuse an already-open ExamView tab if it shows the exact same session
    if (state.sessionPath) {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_EXAM)) {
        const existingState = leaf.getViewState().state;
        if (existingState?.sessionPath === state.sessionPath) {
          this.app.workspace.setActiveLeaf(leaf, { focus: true });
          return;
        }
      }
    }

    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({
      type: VIEW_TYPE_EXAM,
      active: true,
      state,
    });
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  async validateActiveQuizNote(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice("No active note to validate.");
      return;
    }

    const { quiz, errors } = await this.vaultService.loadQuizFile(file);
    if (quiz) {
      new Notice(
        `Valid quiz: "${quiz.title}" (${quiz.questions.length} question${quiz.questions.length === 1 ? "" : "s"}).`,
      );
      return;
    }

    const paths = this.vaultService.getStudyPaths();
    new ValidationModal(
      this.app,
      "Quiz validation errors",
      [{ filePath: file.path, file, errors }],
      paths.formatFile,
      (targetFile, line) => this.openNoteForEditing(targetFile, line),
    ).open();
  }

  async validateAllVaultQuizzes(): Promise<{
    status: "empty" | "valid" | "issues";
    quizCount: number;
    issueCount: number;
  }> {
    const { entries, duplicateErrors } = await this.vaultService.validateAllQuizzes();
    if (entries.length === 0) {
      new Notice("No quiz notes (exam: quiz) found in this vault.");
      return { status: "empty", quizCount: 0, issueCount: 0 };
    }

    const issueGroups: ValidationIssueGroup[] = [];
    for (const entry of entries) {
      const dupForFile = duplicateErrors.get(entry.file.path) ?? [];
      const combined = [...entry.errors, ...dupForFile];
      if (combined.length > 0) {
        issueGroups.push({
          filePath: entry.file.path,
          file: entry.file,
          errors: combined,
        });
      }
    }

    if (issueGroups.length === 0) {
      const totalQuestions = entries.reduce((sum, e) => sum + (e.quiz?.questions.length ?? 0), 0);
      new Notice(
        `All ${entries.length} quiz note${entries.length === 1 ? "" : "s"} valid (${totalQuestions} questions total).`,
      );
      return { status: "valid", quizCount: entries.length, issueCount: 0 };
    }

    const paths = this.vaultService.getStudyPaths();
    new ValidationModal(
      this.app,
      "Vault quiz validation errors",
      issueGroups,
      paths.formatFile,
      (targetFile, line) => this.openNoteForEditing(targetFile, line),
    ).open();
    return { status: "issues", quizCount: entries.length, issueCount: issueGroups.length };
  }

  /**
   * PDFs with handwritten answers of a session: the ones its answers link to, or else a PDF
   * named after the session next to its note (e.g. exported after submitting).
   */
  async handwrittenPdfsForSession(sessionId: string, sessionFilePath: string): Promise<string[]> {
    const file = this.app.vault.getAbstractFileByPath(sessionFilePath);
    if (file instanceof TFile) {
      const { session } = await this.vaultService.loadSessionFile(file);
      const linked = session ? handwrittenPdfsOfSession(session) : [];
      if (linked.length > 0) return linked;
    }
    const found = this.vaultService.findHandwrittenPdf(sessionFilePath, sessionId);
    return found ? [found.path] : [];
  }

  async copyGradingPromptForSession(sessionId: string, sessionFilePath: string): Promise<void> {
    const paths = this.vaultService.getStudyPaths();
    const reviewsDir = this.vaultService.getReviewsDirForSession(sessionFilePath);
    const prompt = buildGradingPrompt(
      sessionId,
      sessionFilePath,
      paths,
      reviewsDir,
      await this.handwrittenPdfsForSession(sessionId, sessionFilePath),
    );
    await navigator.clipboard.writeText(prompt);
    new Notice("Agent grading prompt copied to clipboard.");
  }
}
