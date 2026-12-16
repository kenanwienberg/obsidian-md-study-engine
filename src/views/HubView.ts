import { ItemView, Notice, setIcon, type TAbstractFile, TFile, type WorkspaceLeaf } from "obsidian";
import {
  computeCoverage,
  formatCoverage,
  formatNumber,
  groupBySubject,
  isAnswered,
  isInArchivedSubject,
} from "../formats";
import type MdStudyEnginePlugin from "../main";
import { buildAnkiExportPrompt, buildFirstQuizPrompt } from "../templates/agentFiles";
import type {
  QuizFileEntry,
  SessionFileEntry,
  SubmittedSessionSummaryEntry,
} from "../vaultService";
import { ValidationModal } from "./ValidationModal";

export const VIEW_TYPE_HUB = "md-study-engine-hub-view";

/** Delay before re-rendering after vault changes, so bursts (sync, an agent writing) render once. */
export const HUB_AUTO_REFRESH_DELAY_MS = 500;

export class HubView extends ItemView {
  private readonly plugin: MdStudyEnginePlugin;
  private filterQuery = "";
  private renderToken = 0;
  /** Questions answered in a submitted session, for the "x/y practiced" hint per set. */
  private practicedQuestionIds: ReadonlySet<string> = new Set();
  private allQuizzes: QuizFileEntry[] = [];
  private inProgressQuizIds = new Set<string>();
  private quizListEl: HTMLElement | null = null;
  private feedbackTimers: number[] = [];
  /** Whether the user opened the "How it works" guide via the "?" button (kept across re-renders). */
  private guideRequested = false;
  /** Subject groups the user expanded in the Sets list (collapsed by default; kept while Obsidian runs). */
  private expandedSubjects = new Set<string>();
  private autoRefreshTimerId: number | null = null;
  /** A vault change arrived while the hub was hidden; re-render once it is shown again. */
  private refreshPending = false;

  constructor(leaf: WorkspaceLeaf, plugin: MdStudyEnginePlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_HUB;
  }

  getDisplayText(): string {
    return "Mockdown Exams";
  }

  getIcon(): string {
    return "graduation-cap";
  }

  async onOpen(): Promise<void> {
    // Keep the hub current when notes change outside it: new quizzes, agent-written reviews,
    // sessions saved, deleted or moved. `changed` fires once Obsidian has indexed the note.
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => this.onVaultFileChanged(file, file.path)),
    );
    this.registerEvent(this.app.vault.on("delete", (file) => this.onVaultFileChanged(file, file.path)));
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => this.onVaultFileChanged(file, oldPath)),
    );
    this.registerEvent(this.app.workspace.on("layout-change", () => this.flushPendingRefresh()));
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.flushPendingRefresh()),
    );
    await this.render();
  }

  async onClose(): Promise<void> {
    this.clearFeedbackTimers();
    if (this.autoRefreshTimerId !== null) {
      window.clearTimeout(this.autoRefreshTimerId);
      this.autoRefreshTimerId = null;
    }
    this.refreshPending = false;
    this.contentEl.empty();
  }

  private onVaultFileChanged(file: TAbstractFile, oldPath: string): void {
    if (!(file instanceof TFile) || file.extension !== "md") {
      return;
    }
    const vaultService = this.plugin.vaultService;
    const docType = vaultService.getCachedDocumentType(file);
    const relevant =
      docType === "quiz" ||
      docType === "session" ||
      docType === "review" ||
      // Deleted, renamed, or no longer a study note: only known from what the hub already showed.
      vaultService.isKnownStudyPath(file.path) ||
      vaultService.isKnownStudyPath(oldPath);
    if (relevant) {
      this.scheduleAutoRefresh();
    }
  }

  private scheduleAutoRefresh(): void {
    if (this.autoRefreshTimerId !== null) {
      window.clearTimeout(this.autoRefreshTimerId);
    }
    this.autoRefreshTimerId = window.setTimeout(() => {
      this.autoRefreshTimerId = null;
      this.refreshPending = true;
      this.flushPendingRefresh();
    }, HUB_AUTO_REFRESH_DELAY_MS);
  }

  /** Render a pending auto-refresh, but only while the hub is visible (not a background tab). */
  private flushPendingRefresh(): void {
    if (!this.refreshPending || !this.containerEl.isShown()) {
      return;
    }
    this.refreshPending = false;
    void this.render();
  }

  private clearFeedbackTimers(): void {
    for (const id of this.feedbackTimers) {
      window.clearTimeout(id);
    }
    this.feedbackTimers = [];
  }

  private createIconButton(
    parent: HTMLElement,
    opts: {
      icon: string;
      text: string;
      cls?: string;
      title?: string;
    },
  ): { btn: HTMLButtonElement; iconEl: HTMLSpanElement; labelEl: HTMLSpanElement } {
    const cls = ["mse-btn-with-icon", opts.cls ?? ""].filter(Boolean).join(" ");
    const btn = parent.createEl("button", {
      cls,
      attr: {
        type: "button",
        ...(opts.title ? { title: opts.title, "aria-label": `${opts.text} — ${opts.title}` } : {}),
      },
    });
    const iconEl = btn.createSpan({ cls: "mse-btn-icon" });
    setIcon(iconEl, opts.icon);
    const labelEl = btn.createSpan({ cls: "mse-btn-label", text: opts.text });
    return { btn, iconEl, labelEl };
  }

  private flashButtonFeedback(
    target: { btn: HTMLButtonElement; iconEl: HTMLSpanElement; labelEl: HTMLSpanElement },
    opts: {
      originalIcon: string;
      originalText: string;
      feedbackIcon: string;
      feedbackText: string;
      variant: "ok" | "warn";
      durationMs?: number;
    },
  ): void {
    const feedbackCls = opts.variant === "ok" ? "is-feedback-ok" : "is-feedback-warn";
    target.btn.removeClass("is-feedback-ok", "is-feedback-warn");
    target.btn.addClass(feedbackCls);
    setIcon(target.iconEl, opts.feedbackIcon);
    target.labelEl.setText(opts.feedbackText);

    const timerId = window.setTimeout(() => {
      target.btn.removeClass(feedbackCls);
      setIcon(target.iconEl, opts.originalIcon);
      target.labelEl.setText(opts.originalText);
    }, opts.durationMs ?? 1600);
    this.feedbackTimers.push(timerId);
  }

  async render(options?: { showRefreshedFeedback?: boolean }): Promise<void> {
    const token = ++this.renderToken;
    const archivedResultIds = new Set(this.plugin.settings.archivedSessionIds);
    const [quizzes, inProgress, recentSubmitted, archivedResults, practiced] = await Promise.all([
      this.plugin.vaultService.discoverAllQuizzes(),
      this.plugin.vaultService.discoverInProgressSessions(),
      this.plugin.vaultService.discoverRecentSubmittedSessions(
        6,
        (session) => !archivedResultIds.has(session.sessionId),
      ),
      archivedResultIds.size > 0
        ? this.plugin.vaultService.discoverRecentSubmittedSessions(
            Number.POSITIVE_INFINITY,
            (session) => archivedResultIds.has(session.sessionId),
          )
        : Promise.resolve([]),
      this.plugin.vaultService.collectPracticedQuestionIds(),
    ]);
    if (token !== this.renderToken) {
      return;
    }

    this.clearFeedbackTimers();
    // A render (manual or automatic) replaces the whole view: keep the scroll position and the
    // focus in the filter box, so an auto-refresh while typing or reading doesn't disrupt.
    const scrollTop = this.contentEl.scrollTop;
    const filterHadFocus =
      this.contentEl.ownerDocument.activeElement?.classList.contains("mse-hub-search") ?? false;
    this.allQuizzes = quizzes;
    this.practicedQuestionIds = practiced;
    this.inProgressQuizIds = new Set(
      inProgress.flatMap((e) => (e.session ? [e.session.quizId] : [])),
    );
    const status = this.plugin.vaultService.getAgentFilesStatus();
    const suggestedFolder = this.plugin.vaultService.detectSuggestedStudyFolder();

    this.contentEl.empty();
    const container = this.contentEl.createDiv({ cls: "mse-exam-container mse-hub-root" });

    // Header: action buttons only. The plugin name already shows in the tab and view header.
    const header = container.createDiv({ cls: "mse-hub-header" });

    const headerActions = header.createDiv({ cls: "mse-btn-row" });

    const mixerControl = this.createIconButton(headerActions, {
      icon: "shuffle",
      text: "Custom exam mixer",
      cls: "mod-cta mse-btn-sm",
      title: "Mix questions across folders, quizzes, tags, and question types",
    });
    mixerControl.btn.addEventListener("click", () => {
      void this.plugin.openCustomExamMixer();
    });

    if (this.plugin.isAnkiConnectAvailable()) {
      const pullControl = this.createIconButton(headerActions, {
        icon: "refresh-cw",
        text: "Pull Anki stats",
        cls: "mse-btn-sm",
        title: "Read your Anki review history into anki-stats.md for each subject",
      });
      pullControl.btn.addEventListener("click", () => {
        pullControl.btn.disabled = true;
        void this.plugin.pullAnkiStats().finally(() => {
          pullControl.btn.disabled = false;
        });
      });
    }

    const validateControl = this.createIconButton(headerActions, {
      icon: "shield-check",
      text: "Validate sets",
      cls: "mse-btn-sm",
      title: "Check all sets for format errors and duplicate IDs",
    });
    validateControl.btn.addEventListener("click", () => {
      void (async () => {
        validateControl.btn.disabled = true;
        validateControl.btn.addClass("is-busy");
        setIcon(validateControl.iconEl, "loader-2");
        validateControl.iconEl.addClass("is-spinning");
        try {
          const result = await this.plugin.validateAllVaultQuizzes();
          validateControl.iconEl.removeClass("is-spinning");
          if (result.status === "valid") {
            this.flashButtonFeedback(validateControl, {
              originalIcon: "shield-check",
              originalText: "Validate sets",
              feedbackIcon: "check",
              feedbackText: "All valid",
              variant: "ok",
            });
          } else if (result.status === "issues") {
            this.flashButtonFeedback(validateControl, {
              originalIcon: "shield-check",
              originalText: "Validate sets",
              feedbackIcon: "alert-triangle",
              feedbackText: `${result.issueCount} issue${result.issueCount === 1 ? "" : "s"}`,
              variant: "warn",
              durationMs: 2200,
            });
          } else {
            this.flashButtonFeedback(validateControl, {
              originalIcon: "shield-check",
              originalText: "Validate sets",
              feedbackIcon: "info",
              feedbackText: "No sets",
              variant: "warn",
            });
          }
        } finally {
          validateControl.iconEl.removeClass("is-spinning");
          validateControl.btn.removeClass("is-busy");
          validateControl.btn.disabled = false;
        }
      })();
    });

    const refreshControl = this.createIconButton(headerActions, {
      icon: "refresh-cw",
      text: "Refresh",
      cls: "mse-btn-sm",
      title: "Rescan vault for new or updated sets, sessions, and reviews",
    });
    refreshControl.btn.addEventListener("click", () => {
      void (async () => {
        refreshControl.btn.disabled = true;
        refreshControl.btn.addClass("is-busy");
        refreshControl.iconEl.addClass("is-spinning");
        await this.render({ showRefreshedFeedback: true });
      })();
    });
    if (options?.showRefreshedFeedback) {
      this.flashButtonFeedback(refreshControl, {
        originalIcon: "refresh-cw",
        originalText: "Refresh",
        feedbackIcon: "check",
        feedbackText: "Refreshed",
        variant: "ok",
      });
      new Notice(
        `Study hub refreshed — ${quizzes.length} set${quizzes.length === 1 ? "" : "s"} found.`,
      );
    }

    const settingsControl = this.createIconButton(headerActions, {
      icon: "settings",
      text: "Settings",
      cls: "mse-btn-sm",
      title: "Open Mockdown Exams settings",
    });
    settingsControl.btn.addEventListener("click", () => {
      this.plugin.openPluginSettings();
    });

    // Guide visibility: always shown while setup is incomplete; otherwise only via the "?" button.
    const needsOnboarding = !status.allReady || quizzes.length === 0;
    let guideDetails: HTMLDetailsElement | null = null;
    if (!needsOnboarding) {
      const helpBtn = headerActions.createEl("button", {
        text: "?",
        cls: "mse-btn-sm mse-hub-help-btn",
        attr: {
          type: "button",
          title: "How it works & AI agent setup",
          "aria-label": "How it works & AI agent setup",
          "aria-expanded": String(this.guideRequested),
        },
      });
      helpBtn.addEventListener("click", () => {
        this.guideRequested = !this.guideRequested;
        helpBtn.setAttribute("aria-expanded", String(this.guideRequested));
        if (guideDetails) {
          guideDetails.toggleClass("mse-hidden", !this.guideRequested);
          guideDetails.open = this.guideRequested;
        }
      });
    }

    // Auto-detect banner if another folder in the vault already holds quizzes/quizze
    if (suggestedFolder !== null) {
      const detectBanner = container.createDiv({ cls: "mse-alert mse-alert-info mse-hub-detect" });
      const detectText = detectBanner.createDiv();
      detectText.createEl("strong", { text: "Existing study folder detected: " });
      detectText.createEl("code", { text: suggestedFolder || "/" });
      detectText.createEl("p", {
        cls: "mse-muted",
        text: "Switch your Study folder setting to reuse your existing quizzes and sessions without creating duplicate folders.",
      });

      const useBtn = detectBanner.createEl("button", {
        text: `Use "${suggestedFolder}"`,
        cls: "mod-cta mse-btn-sm",
      });
      useBtn.addEventListener("click", () => {
        void (async () => {
          this.plugin.settings.studyFolder = suggestedFolder;
          await this.plugin.saveSettings();
          new Notice(`Study folder set to "${suggestedFolder}".`);
          await this.render();
        })();
      });
    }

    // How It Works & Agent Setup (expanded automatically until setup + quizzes are in place)
    guideDetails = container.createEl("details", { cls: "mse-hub-guide" });
    const guideVisible = needsOnboarding || this.guideRequested;
    guideDetails.toggleClass("mse-hidden", !guideVisible);
    guideDetails.open = guideVisible;

    const guideSummary = guideDetails.createEl("summary", { cls: "mse-hub-guide-summary" });
    const summaryLeft = guideSummary.createSpan({ cls: "mse-hub-guide-summary-left" });
    summaryLeft.createSpan({ text: "How it works & AI Agent Setup" });
    if (!status.allReady) {
      const missing = [
        status.hasFormatMd ? null : "FORMAT.md",
        status.hasAgentsMd ? null : "AGENTS.md",
      ].filter((name): name is string => name !== null);
      summaryLeft.createSpan({
        cls: "mse-badge mse-badge-warn",
        text: `${missing.join(" & ")} missing`,
      });
    }

    const guideBody = guideDetails.createDiv({ cls: "mse-hub-guide-body" });

    // 3-step visual workflow cards
    const stepsGrid = guideBody.createDiv({ cls: "mse-steps-grid" });
    const steps: Array<{ num: string; title: string; body: string }> = [
      {
        num: "Step 1",
        title: "Your AI agent builds quizzes",
        body: "Point Claude Code, Cowork, Antigravity, Codex, or Cursor to AGENTS.md & FORMAT.md to generate exam notes directly inside each subject's folder.",
      },
      {
        num: "Step 2",
        title: "Take exams distraction-free",
        body: "Open any quiz note (spoiler-free cover!) or launch from below. Solutions stay hidden while you work with shuffled MC, free-text, own-words flashcards, timer & autosave.",
      },
      {
        num: "Step 3",
        title: "Your AI agent grades & coaches",
        body: "Submit to auto-grade MC and save a structured Markdown report in sessions/. Copy the 1-click grading prompt so your agent writes feedback into reviews/.",
      },
    ];

    for (const step of steps) {
      const card = stepsGrid.createDiv({ cls: "mse-step-card" });
      card.createSpan({ cls: "mse-badge mse-badge-accent", text: step.num });
      card.createEl("h3", { cls: "mse-step-title", text: step.title });
      card.createEl("p", { cls: "mse-muted mse-step-desc", text: step.body });
    }

    // Inline Study Folder & Recommended Setup panel
    const setupPanel = guideBody.createDiv({ cls: "mse-setup-panel" });

    const folderRow = setupPanel.createDiv({ cls: "mse-setup-folder-row" });
    const folderLabelWrap = folderRow.createDiv({ cls: "mse-setup-folder-label" });
    folderLabelWrap.createEl("strong", { text: "Recommended setup · Shared agent folder" });
    const modeSummary =
      this.plugin.settings.sessionStorageMode === "module"
        ? "Sessions & reviews save inside each quiz's module folder (keeps subject AI projects isolated)"
        : `All sessions save centrally to "${status.paths.sessionsDir}/"`;
    folderLabelWrap.createDiv({
      cls: "mse-muted",
      text: modeSummary,
    });

    const folderInputGroup = folderRow.createDiv({ cls: "mse-setup-folder-controls" });
    const folderInput = folderInputGroup.createEl("input", {
      attr: {
        type: "text",
        placeholder: "md-study-engine",
        "aria-label": "Study folder path",
      },
      cls: "mse-setup-input",
    });
    folderInput.value = this.plugin.settings.studyFolder;

    const saveFolderBtn = folderInputGroup.createEl("button", {
      text: "Apply",
      cls: "mse-btn-sm",
    });
    const applyFolder = async (): Promise<void> => {
      const next = folderInput.value.trim();
      this.plugin.settings.studyFolder = next;
      await this.plugin.saveSettings();
      new Notice(`Study folder updated to "${next || "/"}".`);
      await this.render();
    };
    saveFolderBtn.addEventListener("click", () => void applyFolder());
    folderInput.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        void applyFolder();
      }
    });

    // Agent file readiness chips (clickable when file exists!)
    const filesRow = setupPanel.createDiv({ cls: "mse-setup-files-row" });
    const fileChecks: Array<{ label: string; path: string; exists: boolean }> = [
      { label: "FORMAT.md", path: status.paths.formatFile, exists: status.hasFormatMd },
      { label: "AGENTS.md", path: status.paths.agentsFile, exists: status.hasAgentsMd },
    ];

    for (const item of fileChecks) {
      const chip = filesRow.createEl("button", {
        cls: item.exists ? "mse-file-chip is-ready" : "mse-file-chip is-missing",
        attr: {
          type: "button",
          title: item.exists ? `Open ${item.path}` : `Will be created at ${item.path}`,
        },
      });
      chip.createSpan({ cls: "mse-file-chip-icon", text: item.exists ? "✓" : "○" });
      chip.createSpan({ text: item.label });
      if (item.exists) {
        chip.addEventListener("click", () => {
          const file = this.app.vault.getAbstractFileByPath(item.path);
          if (file instanceof TFile) {
            void this.app.workspace.getLeaf("tab").openFile(file);
          }
        });
      }
    }

    // Optional starter quiz + initialize / copy prompt buttons
    const actionsRow = setupPanel.createDiv({ cls: "mse-setup-actions-row" });
    const optionsCol = actionsRow.createDiv({ cls: "mse-setup-options" });

    const starterLabel = optionsCol.createEl("label", { cls: "mse-chip-toggle" });
    const starterCheck = starterLabel.createEl("input", { attr: { type: "checkbox" } });
    starterCheck.checked = quizzes.length === 0;
    starterLabel.createSpan({ text: "Include 3-question Quick Start Demo quiz" });

    const btnRow = actionsRow.createDiv({ cls: "mse-btn-row" });

    const initBtn = btnRow.createEl("button", {
      text: status.allReady
        ? "Create missing files / demo quiz"
        : "Initialize agent files",
      cls: status.allReady ? "" : "mod-cta",
    });
    initBtn.addEventListener("click", () => {
      void (async () => {
        const result = await this.plugin.vaultService.initializeAgentFiles({
          includeStarterQuiz: starterCheck.checked,
        });
        if (result.created.length === 0) {
          new Notice("All selected folders and files already exist.");
        } else {
          new Notice(
            `Initialized ${result.created.length} item(s) in "${result.studyFolder || "/"}".`,
          );
        }
        await this.render();
      })();
    });

    const copyPromptText = "Copy prompt: Create quiz with AI agent";
    const copyFirstPromptControl = this.createIconButton(btnRow, {
      icon: "copy",
      text: copyPromptText,
      cls: status.allReady ? "mod-cta" : "",
      title: "Copy a ready-to-paste prompt for your AI agent to generate a quiz note",
    });
    copyFirstPromptControl.btn.addEventListener("click", () => {
      void (async () => {
        const latestPaths = this.plugin.vaultService.getStudyPaths();
        const prompt = buildFirstQuizPrompt(latestPaths, this.plugin.settings.sessionStorageMode);
        await navigator.clipboard.writeText(prompt);
        new Notice("Agent quiz-creation prompt copied to clipboard.");
        this.flashButtonFeedback(copyFirstPromptControl, {
          originalIcon: "copy",
          originalText: copyPromptText,
          feedbackIcon: "check",
          feedbackText: "Copied to clipboard",
          variant: "ok",
        });
      })();
    });

    const ankiPromptText = "Copy prompt: Export set to Anki";
    const copyAnkiPromptControl = this.createIconButton(btnRow, {
      icon: "copy",
      text: ankiPromptText,
      title:
        "Copy a prompt for your AI agent to turn a set into an Anki import file (no Anki add-on or network needed)",
    });
    copyAnkiPromptControl.btn.addEventListener("click", () => {
      void (async () => {
        const prompt = buildAnkiExportPrompt(this.plugin.vaultService.getStudyPaths());
        await navigator.clipboard.writeText(prompt);
        new Notice("Anki export prompt copied to clipboard.");
        this.flashButtonFeedback(copyAnkiPromptControl, {
          originalIcon: "copy",
          originalText: ankiPromptText,
          feedbackIcon: "check",
          feedbackText: "Copied to clipboard",
          variant: "ok",
        });
      })();
    });

    // Section: In-Progress Sessions
    if (inProgress.length > 0) {
      this.renderInProgressSection(container, inProgress);
    }

    // Section: Vault Quizzes
    const quizzesSection = container.createDiv({ cls: "mse-hub-section" });
    const quizzesHead = quizzesSection.createDiv({ cls: "mse-hub-section-head" });

    const activeQuizzes = this.activeQuizzes();
    const totalQuestions = activeQuizzes.reduce(
      (sum, q) => sum + (q.quiz?.questions.length ?? 0),
      0,
    );
    const leftTitle = quizzesHead.createDiv({ cls: "mse-hub-section-title-wrap" });
    leftTitle.createEl("h2", { cls: "mse-hub-section-title", text: "Subjects" });
    leftTitle.createSpan({
      cls: "mse-badge",
      text: `${activeQuizzes.length} set${activeQuizzes.length === 1 ? "" : "s"} · ${totalQuestions} questions`,
    });

    const filterInput = quizzesHead.createEl("input", {
      attr: {
        type: "search",
        placeholder: "Filter by title, folder, or tag…",
        "aria-label": "Filter sets",
      },
      cls: "mse-hub-search",
    });
    filterInput.value = this.filterQuery;
    filterInput.addEventListener("input", () => {
      this.filterQuery = filterInput.value;
      this.renderQuizList();
    });

    this.quizListEl = quizzesSection.createDiv({ cls: "mse-hub-quiz-list" });
    this.renderQuizList();

    // Section: Recent Submitted Results & Reviews
    if (recentSubmitted.length > 0 || archivedResults.length > 0) {
      this.renderRecentResultsSection(container, recentSubmitted, archivedResults);
    }

    this.contentEl.scrollTop = scrollTop;
    if (filterHadFocus) {
      const input = this.contentEl.querySelector<HTMLInputElement>(".mse-hub-search");
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    }
  }

  private renderRecentResultsSection(
    container: HTMLElement,
    entries: readonly SubmittedSessionSummaryEntry[],
    archivedEntries: readonly SubmittedSessionSummaryEntry[] = [],
  ): void {
    const section = container.createDiv({ cls: "mse-hub-section" });
    const head = section.createDiv({ cls: "mse-hub-section-head" });
    const titleWrap = head.createDiv({ cls: "mse-hub-section-title-wrap" });
    titleWrap.createEl("h2", { cls: "mse-hub-section-title", text: "Recent results & reviews" });
    titleWrap.createSpan({ cls: "mse-badge", text: String(entries.length) });

    const list = section.createDiv({ cls: "mse-hub-cards" });
    for (const item of entries) {
      this.renderResultCard(list, item, false);
    }

    if (archivedEntries.length > 0) {
      const archive = section.createEl("details", { cls: "mse-hub-archive" });
      archive.createEl("summary", {
        cls: "mse-hub-archive-summary mse-muted",
        text: `Archived results (${archivedEntries.length})`,
      });
      const archivedList = archive.createDiv({ cls: "mse-hub-cards" });
      for (const item of archivedEntries) {
        this.renderResultCard(archivedList, item, true);
      }
    }
  }

  private renderResultCard(
    list: HTMLElement,
    item: SubmittedSessionSummaryEntry,
    archived: boolean,
  ): void {
    const card = list.createDiv({ cls: "mse-hub-card" });
    if (item.review) {
      card.addClass("mse-hub-card-reviewed");
    }

    const info = card.createDiv({ cls: "mse-hub-card-info" });
    info.createDiv({ cls: "mse-hub-card-title", text: item.session.quizTitle });

    const metaRow = info.createDiv({ cls: "mse-hub-card-meta" });
    const stamp = (item.session.submittedAt ?? item.session.startedAt)
      .slice(0, 16)
      .replace("T", " ");
    metaRow.createSpan({ cls: "mse-muted", text: stamp });

    if (item.review) {
      const pctStr = item.score.percent !== null ? ` (${item.score.percent}%)` : "";
      metaRow.createSpan({
        cls: scoreBadgeClass(item.score.percent),
        text: `Reviewed · ${formatNumber(item.score.earnedPoints)} / ${formatNumber(item.score.maxPoints)} pts${pctStr}`,
      });
    } else if (item.score.openTotalCount === 0 && item.score.mcTotal > 0) {
      const pct = Math.round((item.score.mcCorrect / item.score.mcTotal) * 100);
      metaRow.createSpan({
        cls: scoreBadgeClass(pct),
        text: `MC: ${item.score.mcCorrect} / ${item.score.mcTotal} (${pct}%)`,
      });
    } else {
      metaRow.createSpan({ cls: "mse-badge mse-badge-warn", text: "Awaiting AI review" });
    }

    const actions = card.createDiv({ cls: "mse-btn-row" });
    const openBtn = actions.createEl("button", {
      text: item.review ? "View review" : "View results",
      cls: "mse-btn-sm",
    });
    openBtn.addEventListener("click", () => {
      void this.plugin.openSessionFileInExamView(item.file);
    });

    const iconButton = (icon: string, title: string, onClick: () => void): void => {
      const btn = actions.createEl("button", {
        cls: "mse-btn-sm mse-hub-icon-btn",
        attr: { type: "button", title, "aria-label": title },
      });
      setIcon(btn, icon);
      btn.addEventListener("click", onClick);
    };
    // Archive is the default action: it only hides the card. Session and review notes stay,
    // so your agent can still analyse mistakes and they keep counting for coverage/mistakes.
    const archiveBtn = actions.createEl("button", {
      text: archived ? "Restore" : "Archive",
      cls: "mse-btn-sm",
      attr: {
        type: "button",
        title: archived
          ? "Restore to recent results"
          : "Archive: hide from recent results. Files stay, so they still count as practiced and for repeating mistakes",
      },
    });
    archiveBtn.addEventListener("click", () => {
      void this.plugin.setResultArchived(item.session.sessionId, !archived);
    });
    iconButton("trash-2", "Delete result (asks first)", () => {
      this.plugin.confirmDeleteResult(item);
    });
  }


  private renderInProgressSection(
    container: HTMLElement,
    sessions: readonly SessionFileEntry[],
  ): void {
    const section = container.createDiv({ cls: "mse-hub-section" });
    const head = section.createDiv({ cls: "mse-hub-section-head" });
    const titleWrap = head.createDiv({ cls: "mse-hub-section-title-wrap" });
    titleWrap.createEl("h2", { cls: "mse-hub-section-title", text: "In progress" });
    titleWrap.createSpan({ cls: "mse-badge mse-badge-warn", text: String(sessions.length) });

    const grid = section.createDiv({ cls: "mse-hub-cards" });
    for (const entry of sessions) {
      if (!entry.session) continue;
      const s = entry.session;
      const answered = s.answers.filter(isAnswered).length;

      const card = grid.createDiv({ cls: "mse-hub-card mse-hub-card-resume" });
      const info = card.createDiv({ cls: "mse-hub-card-info" });
      info.createDiv({ cls: "mse-hub-card-title", text: s.quizTitle });
      const elapsedS = s.durationS ?? 0;
      const meta = [
        `${answered} / ${s.answers.length} answered`,
        `${Math.floor(elapsedS / 60)}m ${elapsedS % 60}s elapsed`,
        s.sessionId,
      ].join(" · ");
      info.createDiv({ cls: "mse-muted", text: meta });

      const actions = card.createDiv({ cls: "mse-btn-row" });
      const btn = actions.createEl("button", { text: "Resume", cls: "mod-cta mse-btn-sm" });
      btn.addEventListener("click", () => {
        void this.plugin.openSessionFileInExamView(entry.file);
      });

      const abortBtn = actions.createEl("button", {
        text: "✕",
        cls: "mse-btn-sm mse-abort-btn",
        attr: { title: "Abort without grading (deletes this session)", "aria-label": "Abort run" },
      });
      abortBtn.addEventListener("click", () => {
        this.plugin.confirmAbortSession(entry.file, s.quizTitle);
      });
    }
  }

  private activeQuizzes(): QuizFileEntry[] {
    const archived = this.plugin.settings.archivedSubjectFolders;
    return this.allQuizzes.filter((e) => !isInArchivedSubject(e.file.path, archived));
  }

  private async setSubjectArchived(folder: string, archived: boolean): Promise<void> {
    const current = this.plugin.settings.archivedSubjectFolders.filter((f) => f !== folder);
    this.plugin.settings.archivedSubjectFolders = archived ? [...current, folder] : current;
    await this.plugin.saveSettings();
    await this.render();
  }

  /** Collapsed "Archived (n)" section below the subjects, one Restore button per subject. */
  private renderArchivedSection(): void {
    if (!this.quizListEl) return;
    const archived = this.plugin.settings.archivedSubjectFolders;
    const archivedEntries = this.allQuizzes.filter((e) => isInArchivedSubject(e.file.path, archived));
    if (archivedEntries.length === 0) return;
    const groups = groupBySubject(archivedEntries, (entry) => ({
      title: entry.quiz?.title ?? entry.file.basename,
      path: entry.file.path,
    }));

    const section = this.quizListEl.createEl("details", { cls: "mse-hub-archive" });
    section.createEl("summary", {
      cls: "mse-hub-archive-summary mse-muted",
      text: `Archived (${groups.length})`,
    });
    for (const group of groups) {
      const row = section.createDiv({ cls: "mse-hub-archive-row" });
      const text = row.createDiv({ cls: "mse-hub-folder-text" });
      text.createSpan({ cls: "mse-hub-folder-name", text: group.name });
      text.createSpan({ cls: "mse-hub-folder-path", text: group.folder || "Vault root" });
      row.createSpan({
        cls: "mse-muted mse-hub-folder-stats",
        text: `${group.items.length} set${group.items.length === 1 ? "" : "s"}`,
      });
      const restoreBtn = row.createEl("button", {
        text: "Restore",
        cls: "mse-btn-sm",
        attr: { type: "button", title: "Show this subject in the hub and the exam mixer again" },
      });
      restoreBtn.addEventListener("click", () => {
        void this.setSubjectArchived(group.folder, false);
      });
    }
  }

  private renderQuizList(): void {
    if (!this.quizListEl) {
      return;
    }
    this.quizListEl.empty();
    try {
      this.renderActiveQuizList();
    } finally {
      this.renderArchivedSection();
    }
  }

  private renderActiveQuizList(): void {
    if (!this.quizListEl) {
      return;
    }

    if (this.allQuizzes.length === 0) {
      const empty = this.quizListEl.createDiv({ cls: "mse-hub-empty" });
      empty.createEl("p", {
        text: "No sets (`exam: quiz` notes) found in this vault yet.",
      });
      empty.createEl("p", {
        cls: "mse-muted",
        text: "Click 'Initialize agent files' above (with the Quick Start Demo quiz checked) to try an exam right away, or copy the AI agent prompt to generate one from your notes.",
      });
      return;
    }

    const active = this.activeQuizzes();
    if (active.length === 0) {
      this.quizListEl.createDiv({
        cls: "mse-muted mse-hub-empty",
        text: "All subjects are archived. Restore one below to practice it again.",
      });
      return;
    }

    const q = this.filterQuery.trim().toLowerCase();
    const filtered = active.filter((entry) => {
      if (!q) return true;
      const haystack = [
        entry.file.path,
        entry.folder,
        entry.quiz?.title ?? entry.file.basename,
        entry.quiz?.quizId ?? "",
        ...(entry.quiz?.tags ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });

    if (filtered.length === 0) {
      this.quizListEl.createDiv({
        cls: "mse-muted mse-hub-empty",
        text: `No sets match "${this.filterQuery}".`,
      });
      return;
    }

    // Group by subject (module folder, same rules as the exam mixer). Collapsed by default;
    // while a filter is active every group with matches is shown expanded.
    const filtering = q.length > 0;
    const groups = groupBySubject(filtered, (entry) => ({
      title: entry.quiz?.title ?? entry.file.basename,
      path: entry.file.path,
    }));

    for (const group of groups) {
      const items = group.items;
      const groupWrap = this.quizListEl.createEl("details", { cls: "mse-hub-folder-group" });
      groupWrap.open = filtering || this.expandedSubjects.has(group.key);
      groupWrap.addEventListener("toggle", () => {
        // Only remember choices made on the unfiltered list.
        if (this.filterQuery.trim()) return;
        if (groupWrap.open) {
          this.expandedSubjects.add(group.key);
        } else {
          this.expandedSubjects.delete(group.key);
        }
      });

      const summary = groupWrap.createEl("summary", { cls: "mse-hub-folder-summary" });
      const chevron = summary.createSpan({ cls: "mse-hub-folder-chevron" });
      setIcon(chevron, "chevron-right");
      const nameWrap = summary.createDiv({ cls: "mse-hub-folder-text" });
      const folderHint = group.folder || "Vault root";
      nameWrap.createSpan({
        cls: "mse-hub-folder-name",
        text: group.name,
        attr: { title: folderHint },
      });
      nameWrap.createSpan({ cls: "mse-hub-folder-path", text: folderHint });

      const validQuizzes = items.flatMap((entry) => (entry.quiz ? [entry.quiz] : []));
      const questionIds = validQuizzes.flatMap((quiz) => quiz.questions.map((x) => x.questionId));
      const coverage = computeCoverage(questionIds, this.practicedQuestionIds);
      const summaryParts = [
        `${items.length} set${items.length === 1 ? "" : "s"}`,
        `${questionIds.length} q`,
        formatCoverage(coverage),
      ];
      const brokenCount = items.length - validQuizzes.length;
      if (brokenCount > 0) {
        summaryParts.push(`${brokenCount} with errors`);
      }
      summary.createSpan({ cls: "mse-muted mse-hub-folder-stats", text: summaryParts.join(" · ") });

      // Practice straight from the subject: opens the mixer with this subject preselected.
      const subjectActions = summary.createDiv({ cls: "mse-btn-row mse-hub-folder-actions" });
      const addSubjectAction = (
        text: string,
        title: string,
        preset: { onlyUnpracticed?: boolean },
        disabled = false,
      ): void => {
        const btn = subjectActions.createEl("button", {
          text,
          cls: "mse-btn-sm",
          attr: { type: "button", title },
        });
        btn.disabled = disabled;
        btn.addEventListener("click", (evt) => {
          // Buttons live inside <summary>: don't toggle the group.
          evt.preventDefault();
          evt.stopPropagation();
          void this.plugin.openCustomExamMixer({ subjectKey: group.key, ...preset });
        });
      };
      const archiveBtn = subjectActions.createEl("button", {
        cls: "mse-btn-sm mse-hub-archive-btn",
        attr: {
          type: "button",
          title: "Archive subject: hide it from the hub and the exam mixer (files stay untouched)",
          "aria-label": `Archive ${group.name}`,
        },
      });
      setIcon(archiveBtn, "archive");
      archiveBtn.addEventListener("click", (evt) => {
        evt.preventDefault();
        evt.stopPropagation();
        void this.setSubjectArchived(group.folder, true);
      });
      if (validQuizzes.length > 0) {
        const allPracticed = coverage.total > 0 && coverage.practiced === coverage.total;
        addSubjectAction(
          "Not practiced yet",
          allPracticed
            ? "You have answered every question of this subject at least once"
            : `Mixed exam from the ${coverage.total - coverage.practiced} questions you haven't answered yet`,
          { onlyUnpracticed: true },
          allPracticed,
        );
        addSubjectAction(
          "Mixed exam",
          `Mixed exam across all sets of ${group.name}`,
          {},
        );
      }
      // Archive sits last, as a quiet icon button.
      subjectActions.appendChild(archiveBtn);

      const cardsWrap = groupWrap.createDiv({ cls: "mse-hub-cards" });
      for (const entry of items) {
        const card = cardsWrap.createDiv({ cls: "mse-hub-card" });
        const info = card.createDiv({ cls: "mse-hub-card-info" });

        if (entry.quiz) {
          info.createDiv({ cls: "mse-hub-card-title", text: entry.quiz.title });

          const metaRow = info.createDiv({ cls: "mse-hub-card-meta" });
          const totalPts = entry.quiz.questions.reduce((sum, item) => sum + item.points, 0);
          const countText = `${entry.quiz.questions.length} question${entry.quiz.questions.length === 1 ? "" : "s"}`;
          const metaParts = [countText, `${formatNumber(totalPts)} pts`];
          if (entry.quiz.timeMin !== null) {
            metaParts.push(`${entry.quiz.timeMin} min`);
          }
          metaParts.push(
            formatCoverage(
              computeCoverage(
                new Set(entry.quiz.questions.map((item) => item.questionId)),
                this.practicedQuestionIds,
              ),
            ),
          );
          metaRow.createSpan({ cls: "mse-muted", text: metaParts.join(" · ") });

          if (entry.quiz.tags.length > 0) {
            const tagsWrap = metaRow.createSpan({ cls: "mse-picker-tags" });
            for (const tag of entry.quiz.tags.slice(0, 5)) {
              tagsWrap.createSpan({ cls: "mse-tag", text: tag });
            }
          }

          const actions = card.createDiv({ cls: "mse-btn-row" });
          const openBtn = actions.createEl("button", {
            text: "Open",
            cls: "mse-btn-sm",
            attr: { title: "Open set note" },
          });
          openBtn.addEventListener("click", () => {
            void this.app.workspace.getLeaf("tab").openFile(entry.file);
          });

          const hasOpenRun = this.inProgressQuizIds.has(entry.quiz.quizId);
          const startBtn = actions.createEl("button", {
            text: hasOpenRun ? "Continue" : "Start",
            cls: "mod-cta mse-btn-sm",
            attr: {
              title: hasOpenRun
                ? "Continue your unfinished run of this set"
                : "Start a timed run of this set",
            },
          });
          startBtn.addEventListener("click", () => {
            void this.plugin.startNewExamFromQuizFile(entry.file);
          });

          const ankiQuiz = entry.quiz;
          if (this.plugin.isAnkiConnectAvailable()) {
            const ankiBtn = actions.createEl("button", {
              text: "Anki",
              cls: "mse-btn-sm",
              attr: { title: "Push set to Anki", "aria-label": "Push set to Anki" },
            });
            ankiBtn.addEventListener("click", () => {
              ankiBtn.disabled = true;
              void this.plugin.pushQuizToAnki(ankiQuiz).finally(() => {
                ankiBtn.disabled = false;
              });
            });
          }
        } else {
          card.addClass("mse-hub-card-error");
          info.createDiv({ cls: "mse-hub-card-title", text: entry.file.basename });
          info.createDiv({
            cls: "mse-muted",
            text: `${entry.errors.length} format error${entry.errors.length === 1 ? "" : "s"} · ${entry.errors[0]?.message ?? ""}`,
          });

          const actions = card.createDiv({ cls: "mse-btn-row" });
          const fixBtn = actions.createEl("button", {
            text: "Inspect / Fix",
            cls: "mse-btn-sm",
          });
          fixBtn.addEventListener("click", () => {
            const paths = this.plugin.vaultService.getStudyPaths();
            new ValidationModal(
              this.app,
              "Quiz validation errors",
              [{ filePath: entry.file.path, file: entry.file, errors: entry.errors }],
              paths.formatFile,
              (targetFile, line) => this.plugin.openNoteForEditing(targetFile, line),
            ).open();
          });
        }
      }
    }
  }
}

/** Badge colour for a score: green from 75 %, accent from 50 %, orange below (or unknown). */
function scoreBadgeClass(percent: number | null): string {
  if (percent !== null && percent >= 75) return "mse-badge mse-badge-ok";
  if (percent !== null && percent >= 50) return "mse-badge mse-badge-accent";
  return "mse-badge mse-badge-warn";
}
