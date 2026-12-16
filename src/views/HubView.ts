import { ItemView, Menu, Notice, setIcon, type TAbstractFile, TFile, type WorkspaceLeaf } from "obsidian";
import {
  type AnkiSnapshot,
  type AttemptOutcome,
  computeCoverage,
  assignQuizzesToParts,
  computePartCoverage,
  computeReadiness,
  computeRecentActivity,
  computeWeakTopicTags,
  collectLatestOutcomes,
  collectPracticedQuestionIds,
  type ExamDateCandidate,
  type ExamDateInfo,
  type ExamSignal,
  examDateOverride,
  examSignalFor,
  formatCountdown,
  formatCoverage,
  formatNumber,
  formatSessionScore,
  formatRelativeAge,
  GREEN_MIN_COVERAGE,
  groupBySubject,
  isAnswered,
  isAnkiStale,
  isInArchivedSubject,
  type NextBestAction,
  needsAttention,
  normalizeSubjectFolder,
  type PartCoverage,
  pickExamDate,
  pickNextBestAction,
  type Quiz,
  type Readiness,
  type RecentActivity,
  readinessLabel,
  resolveExamDate,
  type SubjectGroup,
  type WeakTopicTag,
  handwrittenPdfsOfSession,
} from "../formats";
import {
  collectExamDateCandidatesBySubject,
  collectSubjectContentSubfolders,
  discoverExamDateSubjectFolders,
  readAnkiSnapshot,
  readExamNoteParts,
  readExamMinutes,
} from "../hub/subjectSignals";
import type { CustomExamPreset, FullLengthPreset } from "./CustomExamModal";
import type MdStudyEnginePlugin from "../main";
import {
  buildAnkiExportPrompt,
  buildFirstQuizPrompt,
  buildGradeAllPendingPrompt,
  joinVaultPath,
} from "../templates/agentFiles";
import type {
  QuizFileEntry,
  SessionFileEntry,
  SubmittedSessionSummaryEntry,
} from "../vaultService";
import { ExamDateModal } from "./ExamDateModal";
import { ValidationModal } from "./ValidationModal";

export const VIEW_TYPE_HUB = "md-study-engine-hub-view";

/** Delay before re-rendering after vault changes, so bursts (sync, an agent writing) render once. */
export const HUB_AUTO_REFRESH_DELAY_MS = 500;

const ANKI_STATS_FILE = "anki-stats.md";
const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** What the dashboard sort needs from a module card. */
export interface DashboardSortKey {
  readonly name: string;
  readonly folder?: string;
  readonly examDate: Pick<ExamDateInfo, "daysLeft">;
}

function dashboardBucket(daysLeft: number | null): number {
  if (daysLeft === null) return 1;
  return daysLeft >= 0 ? 0 : 2;
}

/**
 * Dashboard order: upcoming exams soonest first, then modules without an exam date
 * alphabetically, then past exams most recent first. Ties sort by name (natural order).
 */
export function compareDashboardModules(a: DashboardSortKey, b: DashboardSortKey): number {
  const da = a.examDate.daysLeft;
  const db = b.examDate.daysLeft;
  const bucket = dashboardBucket(da) - dashboardBucket(db);
  if (bucket !== 0) return bucket;
  if (da !== null && db !== null && da !== db) {
    return da >= 0 ? da - db : db - da;
  }
  return (
    naturalCollator.compare(a.name, b.name) ||
    naturalCollator.compare(a.folder ?? "", b.folder ?? "")
  );
}

/** One module (subject) card on the dashboard, computed once per data load. */
interface DashboardModule extends DashboardSortKey {
  readonly key: string;
  readonly group: SubjectGroup<QuizFileEntry>;
  readonly folder: string;
  readonly examDate: ExamDateInfo;
  readonly examCandidates: readonly ExamDateCandidate[];
  readonly readiness: Readiness;
  readonly attention: boolean;
  readonly signal: ExamSignal;
  readonly validQuizzes: readonly Quiz[];
  readonly validCount: number;
  /** Same as `validCount`; the name `pickNextBestAction` expects. */
  readonly setsCount: number;
  readonly anki: AnkiSnapshot | null;
  /** Most frequent topics among weak (exam) and struggling (Anki) questions. */
  readonly weakTags: readonly WeakTopicTag[];
  /** Coverage per course part; empty for single-part modules. */
  readonly parts: readonly PartCoverage[];
  /** Mock exam as long as the real one, when the exam note gives its length. */
  readonly fullLength: FullLengthPreset | null;
}

export class HubView extends ItemView {
  private readonly plugin: MdStudyEnginePlugin;
  private filterQuery = "";
  private renderToken = 0;
  /** Questions answered in a submitted session, for the "x/y practiced" hint per set. */
  private practicedQuestionIds: ReadonlySet<string> = new Set();
  /** Latest graded outcome per question ID (drives readiness and "Repeat mistakes"). */
  private latestOutcomes: ReadonlyMap<string, AttemptOutcome> = new Map();
  /** Active module cards, sorted for display. */
  private dashboardModules: DashboardModule[] = [];
  /** Notes that supplied an exam date in the last render (to notice when it is removed). */
  private examDateNotePaths = new Set<string>();
  /** Submitted sessions and answered questions in the last 7 days (all subjects). */
  private recentActivity: RecentActivity | null = null;
  private allQuizzes: QuizFileEntry[] = [];
  private inProgressQuizIds = new Set<string>();
  private quizListEl: HTMLElement | null = null;
  private feedbackTimers: number[] = [];
  /** Whether the user opened the "How it works" guide via the "?" button (kept across re-renders). */
  private guideRequested = false;
  /** Module cards whose Sets list the user expanded (collapsed by default; kept while Obsidian runs). */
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
      vaultService.isKnownStudyPath(oldPath) ||
      // Dashboard signals: Anki reports and notes that set (or used to set) an exam date.
      file.name === ANKI_STATS_FILE ||
      this.examDateNotePaths.has(file.path) ||
      this.examDateNotePaths.has(oldPath) ||
      this.app.metadataCache.getFileCache(file)?.frontmatter?.["exam_date"] !== undefined;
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
    const [quizzes, inProgress, activeSubmitted, archivedResults, history, status] = await Promise.all([
      this.plugin.vaultService.discoverAllQuizzes(),
      this.plugin.vaultService.discoverInProgressSessions(),
      // All active results, newest first: the list shows six, the grading hint counts them all.
      this.plugin.vaultService.discoverRecentSubmittedSessions(
        Number.POSITIVE_INFINITY,
        (session) => !archivedResultIds.has(session.sessionId),
      ),
      archivedResultIds.size > 0
        ? this.plugin.vaultService.discoverRecentSubmittedSessions(
            Number.POSITIVE_INFINITY,
            (session) => archivedResultIds.has(session.sessionId),
          )
        : Promise.resolve([]),
      this.plugin.vaultService.collectGradedHistory(),
      this.plugin.vaultService.getAgentFilesStatus(),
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
    this.practicedQuestionIds = collectPracticedQuestionIds(history.map((h) => h.session));
    this.latestOutcomes = collectLatestOutcomes(history);
    this.recentActivity = computeRecentActivity(
      history.map((h) => h.session),
      new Date(),
      7,
    );
    this.inProgressQuizIds = new Set(
      inProgress.flatMap((e) => (e.session ? [e.session.quizId] : [])),
    );
    const suggestedFolder = this.plugin.vaultService.detectSuggestedStudyFolder();

    this.contentEl.empty();
    const container = this.contentEl.createDiv({ cls: "mse-exam-container mse-hub-root" });

    // Precompute dashboard modules so header CTA discipline knows whether Focus Banner owns mod-cta.
    this.dashboardModules = this.buildDashboardModules();
    const focusAction =
      this.dashboardModules.length > 0 ? pickNextBestAction(this.dashboardModules) : null;
    const hasFocusCta = focusAction !== null && focusAction.kind !== "on-track";

    // Header: calm macOS-style toolbar (primary mixer left, utility icons right).
    const header = container.createDiv({ cls: "mse-hub-header" });
    const primaryToolbar = header.createDiv({ cls: "mse-btn-row mse-hub-toolbar-primary" });

    const mixerControl = this.createIconButton(primaryToolbar, {
      icon: "shuffle",
      text: "Custom exam mixer",
      cls: hasFocusCta ? "mse-btn-sm" : "mod-cta mse-btn-sm",
      title: "Mix questions across folders, quizzes, tags, and question types",
    });
    mixerControl.btn.addEventListener("click", () => {
      void this.plugin.openCustomExamMixer();
    });

    const utilityToolbar = header.createDiv({ cls: "mse-btn-row mse-hub-toolbar-utility" });

    if (this.plugin.isAnkiConnectAvailable()) {
      const pullControl = this.createIconButton(utilityToolbar, {
        icon: "refresh-cw",
        text: "Pull Anki stats",
        cls: "mse-btn-sm mse-btn-ghost",
        title: "Read your Anki review history into anki-stats.md for each subject",
      });
      pullControl.btn.addEventListener("click", () => {
        pullControl.btn.disabled = true;
        pullControl.btn.addClass("is-busy");
        void this.plugin.pullAnkiStats().finally(() => {
          pullControl.btn.removeClass("is-busy");
          pullControl.btn.disabled = false;
        });
      });
    }

    const validateControl = this.createIconButton(utilityToolbar, {
      icon: "shield-check",
      text: "Validate",
      cls: "mse-btn-sm mse-btn-ghost",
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
              originalText: "Validate",
              feedbackIcon: "check",
              feedbackText: "All valid",
              variant: "ok",
            });
          } else if (result.status === "issues") {
            this.flashButtonFeedback(validateControl, {
              originalIcon: "shield-check",
              originalText: "Validate",
              feedbackIcon: "alert-triangle",
              feedbackText: `${result.issueCount} issue${result.issueCount === 1 ? "" : "s"}`,
              variant: "warn",
              durationMs: 2200,
            });
          } else {
            this.flashButtonFeedback(validateControl, {
              originalIcon: "shield-check",
              originalText: "Validate",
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

    const refreshBtn = utilityToolbar.createEl("button", {
      cls: "mse-btn-sm mse-btn-ghost mse-hub-icon-btn",
      attr: {
        type: "button",
        title: "Rescan vault for new or updated sets, sessions, and reviews",
        "aria-label": "Refresh",
      },
    });
    const refreshIconEl = refreshBtn.createSpan({ cls: "mse-btn-icon" });
    setIcon(refreshIconEl, "refresh-cw");
    refreshBtn.addEventListener("click", () => {
      void (async () => {
        refreshBtn.disabled = true;
        refreshBtn.addClass("is-busy");
        refreshIconEl.addClass("is-spinning");
        await this.render({ showRefreshedFeedback: true });
      })();
    });
    if (options?.showRefreshedFeedback) {
      new Notice(
        `Study hub refreshed — ${quizzes.length} set${quizzes.length === 1 ? "" : "s"} found.`,
      );
    }

    const settingsBtn = utilityToolbar.createEl("button", {
      cls: "mse-btn-sm mse-btn-ghost mse-hub-icon-btn",
      attr: {
        type: "button",
        title: "Open Mockdown Exams settings",
        "aria-label": "Settings",
      },
    });
    setIcon(settingsBtn, "settings");
    settingsBtn.addEventListener("click", () => {
      this.plugin.openPluginSettings();
    });

    // Guide visibility: always shown while setup is incomplete; otherwise only via the "?" button.
    const needsOnboarding = !status.allReady || quizzes.length === 0;
    let guideDetails: HTMLDetailsElement | null = null;
    if (!needsOnboarding) {
      const helpBtn = utilityToolbar.createEl("button", {
        text: "?",
        cls: "mse-btn-sm mse-btn-ghost mse-hub-help-btn",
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
        status.validator === "missing" ? "validate.cjs" : null,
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

    // A CLI is not a Markdown note. Copy its path instead of trying to open or run it.
    const ready = status.validator === "ready";
    const validatorChip = filesRow.createEl("button", {
      cls: ready ? "mse-file-chip is-ready" : "mse-file-chip is-missing",
      attr: { type: "button", title: `Copy path: ${status.validatorPath}` },
    });
    validatorChip.createSpan({ cls: "mse-file-chip-icon", text: ready ? "✓" : "○" });
    validatorChip.createSpan({ text: ready ? "validate.cjs" : `validate.cjs (${status.validator})` });
    validatorChip.addEventListener("click", () => {
      void navigator.clipboard.writeText(status.validatorPath).then(() => {
        new Notice("Validator path copied to clipboard.");
      });
    });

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

    // Focus banner: the one next step across all modules, plus recent activity.
    if (this.dashboardModules.length > 0) {
      this.renderFocusBanner(container, focusAction);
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
    const recentSubmitted = activeSubmitted.slice(0, 6);
    if (recentSubmitted.length > 0 || archivedResults.length > 0) {
      this.renderRecentResultsSection(container, recentSubmitted, archivedResults, activeSubmitted);
    }

    this.contentEl.scrollTop = scrollTop;
    if (filterHadFocus) {
      const input = this.contentEl.querySelector<HTMLInputElement>(".mse-hub-search");
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    }
  }

  /**
   * Submitted exams whose free-text answers were never graded don't count for mistakes or
   * readiness. Show how many there are and copy one prompt that grades them all.
   */
  private renderPendingGrading(
    head: HTMLElement,
    entries: readonly SubmittedSessionSummaryEntry[],
  ): void {
    const pending = entries.filter((e) => e.score.pendingAnswerIds.length > 0);
    if (pending.length === 0) return;
    const text = `Grade ${pending.length} pending`;
    const control = this.createIconButton(head, {
      icon: "copy",
      text,
      cls: "mse-btn-sm mse-hub-pending-grading",
      title: `${pending.length} submitted exam${pending.length === 1 ? " has" : "s have"} ungraded answers. Copy one prompt for your agent to grade them all`,
    });
    control.btn.addEventListener("click", () => {
      void (async () => {
        const targets = pending.map((e) => ({
          sessionFilePath: e.file.path,
          reviewFilePath:
            e.reviewFile?.path ??
            joinVaultPath(
              this.plugin.vaultService.getReviewsDirForSession(e.file.path),
              `${e.session.sessionId}.md`,
            ),
          reviewExists: e.reviewFile !== null,
          handwrittenPdfPaths: handwrittenPdfsOfSession(e.session),
        }));
        const prompt = buildGradeAllPendingPrompt(
          targets,
          this.plugin.vaultService.getStudyPaths(),
        );
        await navigator.clipboard.writeText(prompt);
        new Notice(`Grading prompt for ${pending.length} exam${pending.length === 1 ? "" : "s"} copied.`);
        this.flashButtonFeedback(control, {
          originalIcon: "copy",
          originalText: text,
          feedbackIcon: "check",
          feedbackText: "Copied to clipboard",
          variant: "ok",
        });
      })();
    });
  }

  private renderRecentResultsSection(
    container: HTMLElement,
    entries: readonly SubmittedSessionSummaryEntry[],
    archivedEntries: readonly SubmittedSessionSummaryEntry[] = [],
    allActiveEntries: readonly SubmittedSessionSummaryEntry[] = entries,
  ): void {
    const section = container.createDiv({ cls: "mse-hub-section" });
    const head = section.createDiv({ cls: "mse-hub-section-head" });
    const titleWrap = head.createDiv({ cls: "mse-hub-section-title-wrap" });
    titleWrap.createEl("h2", { cls: "mse-hub-section-title", text: "Recent results & reviews" });
    titleWrap.createSpan({ cls: "mse-badge", text: String(entries.length) });
    this.renderPendingGrading(head, allActiveEntries);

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
    if (item.review && item.score.isFullyGraded) {
      card.addClass("mse-hub-card-reviewed");
    }

    const info = card.createDiv({ cls: "mse-hub-card-info" });
    info.createDiv({ cls: "mse-hub-card-title", text: item.session.quizTitle });

    const metaRow = info.createDiv({ cls: "mse-hub-card-meta" });
    const stamp = (item.session.submittedAt ?? item.session.startedAt)
      .slice(0, 16)
      .replace("T", " ");
    metaRow.createSpan({ cls: "mse-muted", text: stamp });

    metaRow.createSpan({
      cls: scoreBadgeClass(item.score.percent),
      text: formatSessionScore(item.score, !!item.review),
    });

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
      const btn = actions.createEl("button", { text: "Resume", cls: "mse-btn-tinted mse-btn-sm" });
      btn.addEventListener("click", () => {
        void this.plugin.openSessionFileInExamView(entry.file);
      });

      const abortBtn = actions.createEl("button", {
        cls: "mse-btn-sm mse-abort-btn",
        attr: {
          type: "button",
          title: "Abort without grading (deletes this session)",
          "aria-label": "Abort exam",
        },
      });
      setIcon(abortBtn, "x");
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
    const archivedSet = new Set(archived.map(normalizeSubjectFolder));
    const archivedEntries = this.allQuizzes.filter((e) => isInArchivedSubject(e.file.path, archived));
    const quizGroups = groupBySubject(archivedEntries, (entry) => ({
      title: entry.quiz?.title ?? entry.file.basename,
      path: entry.file.path,
    }));
    const archivedExamOnlyFolders = discoverExamDateSubjectFolders(
      this.app,
      quizGroups.map((g) => g.folder),
    ).filter((folder) => archivedSet.has(folder));
    if (archivedEntries.length === 0 && archivedExamOnlyFolders.length === 0) return;
    const groups =
      archivedExamOnlyFolders.length > 0
        ? groupBySubject(
            archivedEntries,
            (entry) => ({
              title: entry.quiz?.title ?? entry.file.basename,
              path: entry.file.path,
            }),
            archivedExamOnlyFolders,
          )
        : quizGroups;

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

    if (this.allQuizzes.length === 0 && this.dashboardModules.length === 0) {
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

    if (this.dashboardModules.length === 0) {
      this.quizListEl.createDiv({
        cls: "mse-muted mse-hub-empty",
        text: "All subjects are archived. Restore one below to practice it again.",
      });
      return;
    }

    const q = this.filterQuery.trim().toLowerCase();
    const matches = (entry: QuizFileEntry): boolean => {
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
    };

    // Readiness and exam dates always use the whole module; the filter only narrows which cards
    // and sets are shown. While filtering, every card with matches shows its sets expanded.
    const visible = this.dashboardModules.flatMap((module) => {
      if (!q) return [{ module, sets: module.group.items }];
      const sets = module.group.items.filter(matches);
      if (sets.length > 0) return [{ module, sets }];
      const moduleHaystack = [module.name, module.folder, module.examDate.date ?? ""]
        .join(" ")
        .toLowerCase();
      return moduleHaystack.includes(q) ? [{ module, sets: module.group.items }] : [];
    });

    if (visible.length === 0) {
      this.quizListEl.createDiv({
        cls: "mse-muted mse-hub-empty",
        text: `No sets match "${this.filterQuery}".`,
      });
      return;
    }

    const grid = this.quizListEl.createDiv({ cls: "mse-dash-grid" });
    for (const { module, sets } of visible) {
      this.renderModuleCard(grid, module, sets, q.length > 0);
    }
  }

  /** Readiness, exam date and Anki signals for every active module, sorted for display. */
  private buildDashboardModules(): DashboardModule[] {
    const activeQuizzes = this.activeQuizzes();
    const archivedFolders = this.plugin.settings.archivedSubjectFolders.map(normalizeSubjectFolder);
    const quizGroups = groupBySubject(activeQuizzes, (entry) => ({
      title: entry.quiz?.title ?? entry.file.basename,
      path: entry.file.path,
    }));
    const examOnlyFolders = discoverExamDateSubjectFolders(this.app, [
      ...quizGroups.map((g) => g.folder),
      ...archivedFolders,
    ]);
    const groups =
      examOnlyFolders.length > 0
        ? groupBySubject(
            activeQuizzes,
            (entry) => ({
              title: entry.quiz?.title ?? entry.file.basename,
              path: entry.file.path,
            }),
            examOnlyFolders,
          )
        : quizGroups;
    const now = new Date();
    const overrides = this.plugin.settings.subjectExamDates ?? {};
    const studyFolder = this.plugin.vaultService.getStudyPaths().studyFolder;
    const candidatesBySubject = collectExamDateCandidatesBySubject(
      this.app,
      groups.map((g) => g.folder),
    );

    this.examDateNotePaths = new Set();
    const modules = groups.map((group): DashboardModule => {
      const validQuizzes = group.items.flatMap((entry) => (entry.quiz ? [entry.quiz] : []));
      const questionIds = validQuizzes.flatMap((quiz) => quiz.questions.map((x) => x.questionId));
      const signal = examSignalFor(questionIds, this.practicedQuestionIds, this.latestOutcomes);
      const examCandidates = candidatesBySubject.get(normalizeSubjectFolder(group.folder)) ?? [];
      for (const c of examCandidates) this.examDateNotePaths.add(c.path);
      const examDate = resolveExamDate(group.folder, overrides, examCandidates, now);
      const anki = readAnkiSnapshot(this.app, group.folder, studyFolder);
      const readiness = computeReadiness(signal, anki, now);
      // `parts:` live on the exam note, even when a manual date overrides its exam_date.
      const examNotePath = examDate.notePath ?? pickExamDate(examCandidates, now)?.path ?? null;
      const partInput = {
        moduleFolder: group.folder,
        quizzes: validQuizzes,
        examNoteParts: examNotePath ? readExamNoteParts(this.app, examNotePath) : [],
        // The vault root has no module subfolders, only other subjects.
        contentSubfolders: group.folder ? collectSubjectContentSubfolders(this.app, group.folder) : [],
      };
      const parts = computePartCoverage({
        ...partInput,
        practicedIds: this.practicedQuestionIds,
        latestOutcomes: this.latestOutcomes,
      });
      const examMinutes = examNotePath ? readExamMinutes(this.app, examNotePath) : null;
      let fullLength: FullLengthPreset | null = null;
      if (examMinutes !== null) {
        const assigned = assignQuizzesToParts(partInput);
        const partByQuizId = new Map<string, string>();
        for (const [quizId, index] of assigned.partIndexByQuizId) {
          const part = assigned.parts[index];
          if (part) partByQuizId.set(quizId, part.name);
        }
        fullLength = {
          minutes: examMinutes,
          subjectName: group.name,
          partByQuizId,
          parts: assigned.parts.map((p) => ({ name: p.name, weight: p.weight ?? null })),
        };
      }
      return {
        key: group.key,
        group,
        name: group.name,
        folder: group.folder,
        examDate,
        examCandidates,
        readiness,
        attention: needsAttention(readiness, examDate.state),
        signal,
        validQuizzes,
        validCount: validQuizzes.length,
        setsCount: validQuizzes.length,
        anki,
        weakTags: computeWeakTopicTags(
          validQuizzes,
          this.latestOutcomes,
          new Set(anki?.strugglingIds ?? []),
          3,
        ),
        parts,
        fullLength,
      };
    });
    return modules.sort(compareDashboardModules);
  }

  private renderModuleCard(
    grid: HTMLElement,
    module: DashboardModule,
    sets: readonly QuizFileEntry[],
    filtering: boolean,
  ): void {
    const { group, readiness, examDate, signal } = module;
    const card = grid.createDiv({ cls: `mse-dash-card is-${readiness.light}` });
    card.toggleClass("is-attention", module.attention);

    // Header: SVG readiness ring, module title + countdown subrow, overflow menu.
    const head = card.createDiv({ cls: "mse-dash-card-head" });
    const ringTitle = readinessTooltip(readiness);
    createReadinessRing(head, readiness, ringTitle);

    const heading = head.createDiv({ cls: "mse-dash-heading" });
    const folderHint = group.folder || "Vault root";
    heading.createSpan({ cls: "mse-dash-title", text: group.name, attr: { title: folderHint } });

    const subrow = heading.createDiv({ cls: "mse-dash-subrow" });
    if (group.folder && group.folder !== group.name) {
      subrow.createSpan({ cls: "mse-dash-subtitle", text: group.folder });
    }

    const countdownTitle = countdownTooltip(examDate, group.name);
    const countdownBtn = subrow.createEl("button", {
      cls: `mse-countdown is-${examDate.state}`,
      text: formatCountdown(examDate),
      attr: { type: "button", title: countdownTitle, "aria-label": countdownTitle },
    });
    countdownBtn.addEventListener("click", () => this.openExamDateModal(module));

    if (module.attention) {
      subrow.createSpan({ cls: "mse-attention-label", text: "Exam soon" });
    }

    const moreBtn = head.createEl("button", {
      cls: "mse-dash-more-btn",
      attr: {
        type: "button",
        title: `More actions for ${group.name}`,
        "aria-label": `More actions for ${group.name}`,
      },
    });
    setIcon(moreBtn, "more-horizontal");
    moreBtn.addEventListener("click", (evt) => {
      const menu = new Menu();
      menu.addItem((item) => {
        item
          .setTitle("Set exam date…")
          .setIcon("calendar")
          .onClick(() => this.openExamDateModal(module));
      });
      if (module.validCount > 0 && this.plugin.isAnkiConnectAvailable()) {
        menu.addItem((item) => {
          item
            .setTitle("Push all sets to Anki")
            .setIcon("upload")
            .onClick(() => {
              void this.plugin.pushSubjectToAnki(group.name, module.validQuizzes);
            });
        });
      }
      if (examDate.notePath) {
        const notePath = examDate.notePath;
        menu.addItem((item) => {
          item
            .setTitle("Open exam note")
            .setIcon("file-text")
            .onClick(() => this.openNote(notePath));
        });
      }
      menu.addSeparator();
      menu.addItem((item) => {
        item
          .setTitle("Archive subject")
          .setIcon("archive")
          .onClick(() => {
            void this.setSubjectArchived(group.folder, true);
          });
      });
      menu.showAtMouseEvent(evt);
    });

    // Signal metrics (calm typographic row). Skip redundant "No sets yet" when every course part
    // row below already states "No sets yet".
    const brokenCount = group.items.length - module.validCount;
    const partsAlreadyShowEmpty =
      readiness.chips.length === 0 &&
      group.items.length === 0 &&
      brokenCount === 0 &&
      module.parts.length >= 2;
    if (!partsAlreadyShowEmpty) {
      const signals = card.createDiv({ cls: "mse-dash-signals" });
      for (const chip of readiness.chips) {
        signals.createSpan({
          cls: chip.kind === "anki" ? "mse-chip is-anki" : "mse-chip",
          text: chip.text,
        });
      }
      if (readiness.chips.length === 0) {
        signals.createSpan({
          cls: "mse-chip",
          text:
            group.items.length === 0
              ? "No sets yet"
              : `${signal.total} question${signal.total === 1 ? "" : "s"} · not practiced yet`,
        });
      }
      if (brokenCount > 0) {
        signals.createSpan({
          cls: "mse-chip",
          text: `${brokenCount} set${brokenCount === 1 ? "" : "s"} with errors`,
        });
      }
    }

    if (module.weakTags.length > 0) {
      this.renderWeakTags(card, module);
    }
    if (module.parts.length >= 2) {
      renderPartRows(card, module.parts);
    }

    // Quick actions: practice straight from the module (tinted secondary — Focus Banner owns mod-cta).
    const actions = card.createDiv({ cls: "mse-dash-actions" });
    const addAction = (
      text: string,
      title: string,
      preset: Omit<CustomExamPreset, "subjectKey">,
      opts: { tinted?: boolean; disabled?: boolean } = {},
    ): void => {
      const btn = actions.createEl("button", {
        text,
        cls: opts.tinted ? "mse-btn-tinted mse-btn-sm" : "mse-btn-sm",
        attr: { type: "button", title },
      });
      btn.disabled = opts.disabled ?? false;
      btn.addEventListener("click", () => {
        void this.plugin.openCustomExamMixer({ subjectKey: group.key, ...preset });
      });
    };
    if (module.validCount > 0) {
      addAction("Mixed exam", `Mixed exam across all sets of ${group.name}`, {}, { tinted: true });
      if (module.fullLength) {
        const { minutes } = module.fullLength;
        addAction(
          `Mock exam (${minutes} min)`,
          `A mock exam as long as the real one: ${minutes} min, ${minutes} pts (1 pt = 1 min), split by course part as in the exam note`,
          { fullLength: module.fullLength },
        );
      }
      if (signal.weak > 0) {
        addAction(
          `Repeat mistakes (${signal.weak})`,
          `Mixed exam from the ${signal.weak} question${signal.weak === 1 ? "" : "s"} whose latest attempt was wrong, partial, or guessed`,
          { onlyMistakes: true },
        );
      }
      const unpracticed = signal.total - signal.practiced;
      addAction(
        "Not practiced",
        unpracticed > 0
          ? `Mixed exam from the ${unpracticed} question${unpracticed === 1 ? "" : "s"} you haven't answered yet`
          : "You have answered every question of this subject at least once",
        { onlyUnpracticed: true },
        { disabled: unpracticed <= 0 },
      );
    }

    if (group.items.length === 0 && examDate.notePath) {
      const notePath = examDate.notePath;
      const openNoteBtn = actions.createEl("button", {
        text: "Open exam note",
        cls: "mse-btn-sm",
        attr: { type: "button", title: `Open ${notePath}` },
      });
      openNoteBtn.addEventListener("click", () => this.openNote(notePath));
    }

    if (group.items.length > 0) {
      const expanded = filtering || this.expandedSubjects.has(group.key);
      const setsToggle = actions.createEl("button", {
        cls: "mse-btn-sm mse-dash-sets-toggle",
        attr: { type: "button", "aria-expanded": String(expanded) },
      });
      setsToggle.createSpan({ text: `Sets (${sets.length})` });
      const chevron = setsToggle.createSpan({ cls: "mse-dash-sets-chevron" });
      setIcon(chevron, "chevron-right");
      setsToggle.toggleClass("is-open", expanded);

      const setsEl = card.createDiv({ cls: "mse-dash-sets" });
      setsEl.toggleClass("is-open", expanded);
      for (const entry of sets) {
        this.renderSetRow(setsEl, entry);
      }

      setsToggle.addEventListener("click", () => {
        const open = !setsEl.hasClass("is-open");
        setsEl.toggleClass("is-open", open);
        setsToggle.toggleClass("is-open", open);
        setsToggle.setAttribute("aria-expanded", String(open));
        // Only remember choices made on the unfiltered list.
        if (this.filterQuery.trim()) return;
        if (open) this.expandedSubjects.add(group.key);
        else this.expandedSubjects.delete(group.key);
      });
    }
  }

  private openNote(path: string): void {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      void this.app.workspace.getLeaf("tab").openFile(file);
    }
  }

  /** "Weak topics:" pills; each opens the mixer for this module, filtered to that tag. */
  private renderWeakTags(card: HTMLElement, module: DashboardModule): void {
    const wrap = card.createDiv({ cls: "mse-weak-tags" });
    wrap.createSpan({ cls: "mse-weak-tags-label", text: "Weak topics:" });
    for (const wt of module.weakTags) {
      const breakdown = [
        wt.examWeak > 0 ? `${wt.examWeak} weak in mock exams` : null,
        wt.ankiStruggling > 0 ? `${wt.ankiStruggling} struggling in Anki` : null,
      ].filter((part): part is string => part !== null);
      const title = `${breakdown.join(" · ")} · click to practice #${wt.tag}`;
      const pill = wrap.createEl("button", {
        cls: "mse-weak-tag",
        attr: { type: "button", title, "aria-label": title },
      });
      pill.createSpan({ text: `#${wt.tag}` });
      pill.createSpan({ cls: "mse-weak-tag-count", text: `(${wt.total})` });
      pill.addEventListener("click", () => {
        void this.plugin.openCustomExamMixer({ subjectKey: module.key, tags: [wt.tag] });
      });
    }
  }

  /** Banner with the one recommended next step, plus 7-day activity and Anki freshness. */
  private renderFocusBanner(container: HTMLElement, action: NextBestAction | null): void {
    const showAnki =
      this.plugin.isAnkiConnectAvailable() || this.dashboardModules.some((m) => m.anki !== null);
    if (!action && !this.recentActivity && !showAnki) return;

    const banner = container.createDiv({ cls: "mse-focus-banner" });
    if (action) {
      const main = banner.createDiv({ cls: "mse-focus-main" });
      if (action.kind === "on-track") {
        banner.addClass("is-on-track");
        main.createSpan({ cls: "mse-focus-label", text: "On track" });
        main.createSpan({ cls: "mse-focus-title", text: action.reason });
        main.createSpan({
          cls: "mse-focus-reason",
          text: "Every module with sets is green. Keep it fresh with a mixed exam now and then.",
        });
      } else {
        const module = this.dashboardModules.find((m) => m.key === action.moduleKey);
        banner.toggleClass("is-attention", module?.attention ?? false);
        main.createSpan({ cls: "mse-focus-label", text: "Focus today" });
        main.createSpan({ cls: "mse-focus-title", text: action.moduleName });
        main.createSpan({ cls: "mse-focus-reason", text: action.reason });
        const actionsEl = banner.createDiv({ cls: "mse-focus-actions" });
        const cta = actionsEl.createEl("button", {
          text: action.cta,
          cls: "mod-cta mse-btn-sm",
          attr: { type: "button" },
        });
        cta.addEventListener("click", () => this.runNextBestAction(action));
      }
    }

    const strip = banner.createDiv({ cls: "mse-activity-strip" });
    const activity = this.recentActivity;
    const days = activity?.windowDays ?? 7;
    if (activity && activity.sessions > 0) {
      strip.createSpan({
        cls: "mse-activity-item",
        text: `Last ${days}d: ${activity.sessions} session${activity.sessions === 1 ? "" : "s"} · ${activity.answered} question${activity.answered === 1 ? "" : "s"}`,
      });
    } else {
      const lastAge = formatRelativeAge(activity?.lastAt ?? null, new Date());
      strip.createSpan({
        cls: "mse-activity-item is-idle",
        text: lastAge
          ? `Last ${days}d: no sessions (last ${lastAge})`
          : `Last ${days}d: no sessions yet`,
      });
    }

    if (showAnki) {
      const latest = latestAnkiUpdate(this.dashboardModules);
      const now = new Date();
      const age = formatRelativeAge(latest, now);
      const ankiItem = strip.createSpan({
        cls: "mse-activity-item",
        text: age ? `Anki stats: ${age}` : "Anki stats: not pulled yet",
      });
      ankiItem.toggleClass("is-stale", latest !== null && isAnkiStale(latest, now));
      ankiItem.toggleClass("is-idle", latest === null);
      if (this.plugin.isAnkiConnectAvailable()) {
        const pullBtn = strip.createEl("button", {
          text: "Pull",
          cls: "mse-btn-sm",
          attr: { type: "button", title: "Read your Anki review history into anki-stats.md" },
        });
        pullBtn.addEventListener("click", () => {
          pullBtn.disabled = true;
          void this.plugin.pullAnkiStats().finally(() => {
            pullBtn.disabled = false;
          });
        });
      }
    }
  }

  private runNextBestAction(action: Exclude<NextBestAction, { kind: "on-track" }>): void {
    const subjectKey = action.moduleKey;
    switch (action.kind) {
      case "open-exam-note":
        if (action.notePath) this.openNote(action.notePath);
        return;
      case "mistakes":
        void this.plugin.openCustomExamMixer({ subjectKey, onlyMistakes: true });
        return;
      case "anki-struggling":
        void this.plugin.openCustomExamMixer({ subjectKey, onlyAnkiStruggling: true });
        return;
      case "unpracticed":
        void this.plugin.openCustomExamMixer({ subjectKey, onlyUnpracticed: true });
        return;
      case "mixed":
        void this.plugin.openCustomExamMixer({ subjectKey });
        return;
    }
  }

  private openExamDateModal(module: DashboardModule): void {
    const overrides = this.plugin.settings.subjectExamDates ?? {};
    const fromNote = pickExamDate(module.examCandidates, new Date());
    const folderKey = normalizeSubjectFolder(module.group.folder);
    new ExamDateModal(this.app, {
      subjectName: module.group.name,
      overrideDate: examDateOverride(module.group.folder, overrides),
      noteDate: fromNote ? { date: fromNote.date, path: fromNote.path } : null,
      onSubmit: (date) => {
        void this.setExamDateOverride(folderKey, date);
      },
    }).open();
  }

  private async setExamDateOverride(folderKey: string, date: string | null): Promise<void> {
    const rest = Object.entries(this.plugin.settings.subjectExamDates ?? {}).filter(
      ([key]) => key !== folderKey,
    );
    this.plugin.settings.subjectExamDates = Object.fromEntries(
      date === null ? rest : [...rest, [folderKey, date]],
    );
    await this.plugin.saveSettings();
    await this.render();
  }

  /** One quiz set row inside a module card: Open / Start / Anki, or the fix prompt if invalid. */
  private renderSetRow(parent: HTMLElement, entry: QuizFileEntry): void {
    const card = parent.createDiv({ cls: "mse-hub-card" });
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
        cls: "mse-btn-tinted mse-btn-sm",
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

const SVG_NS = "http://www.w3.org/2000/svg";
const RING_RADIUS = 18;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** Precision Apple-Health SVG readiness ring (progressbar with tabular score & semantic tone). */
function createReadinessRing(parent: HTMLElement, r: Readiness, tooltip: string): HTMLElement {
  const score = r.score ?? 0;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = RING_CIRCUMFERENCE * (1 - clamped / 100);

  const ring = parent.createDiv({
    cls: `mse-ready-ring is-${r.light}`,
    attr: {
      role: "progressbar",
      "aria-valuenow": String(clamped),
      "aria-valuemin": "0",
      "aria-valuemax": "100",
      "aria-label": tooltip.replace(/\n/g, ". "),
      title: tooltip,
    },
  });

  const doc = parent.ownerDocument;
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "mse-ready-ring-svg");
  svg.setAttribute("viewBox", "0 0 44 44");
  svg.setAttribute("aria-hidden", "true");

  const track = doc.createElementNS(SVG_NS, "circle");
  track.setAttribute("class", "mse-ready-ring-track");
  track.setAttribute("cx", "22");
  track.setAttribute("cy", "22");
  track.setAttribute("r", String(RING_RADIUS));
  svg.appendChild(track);

  if (r.score !== null && clamped > 0) {
    const fill = doc.createElementNS(SVG_NS, "circle");
    fill.setAttribute("class", "mse-ready-ring-fill");
    fill.setAttribute("cx", "22");
    fill.setAttribute("cy", "22");
    fill.setAttribute("r", String(RING_RADIUS));
    fill.setAttribute("transform", "rotate(-90 22 22)");
    fill.setAttribute("stroke-dasharray", RING_CIRCUMFERENCE.toFixed(2));
    fill.setAttribute("stroke-dashoffset", offset.toFixed(2));
    svg.appendChild(fill);
  }

  ring.appendChild(svg);
  ring.createSpan({
    cls: "mse-ready-ring-value",
    text: r.score !== null ? `${r.score}%` : "—",
  });
  return ring;
}

/** Latest `updated_at` across the modules' Anki reports, or null without any report. */
function latestAnkiUpdate(modules: readonly DashboardModule[]): string | null {
  let latest: string | null = null;
  let latestMs = -Infinity;
  for (const m of modules) {
    const at = m.anki?.updatedAt ?? null;
    const ms = at === null ? Number.NaN : Date.parse(at);
    if (!Number.isNaN(ms) && ms > latestMs) {
      latest = at;
      latestMs = ms;
    }
  }
  return latest;
}

/** Coverage per course part; parts without any set are flagged so gaps stand out. */
function renderPartRows(card: HTMLElement, parts: readonly PartCoverage[]): void {
  const weighted = parts.filter((p) => p.weight !== null);
  const weightSum = weighted.reduce((sum, p) => sum + (p.weight ?? 0), 0);
  const wrap = card.createDiv({ cls: "mse-dash-parts" });
  for (const part of parts) {
    const row = wrap.createDiv({ cls: "mse-part-row" });
    row.toggleClass("mse-part-empty", part.total === 0);
    const share =
      part.weight !== null && weightSum > 0 ? Math.round((part.weight / weightSum) * 100) : null;
    row.createSpan({
      cls: "mse-part-name",
      text: share !== null ? `${part.name} (${share}%)` : part.name,
      attr: { title: part.name },
    });
    const stats =
      part.total === 0
        ? "No sets yet"
        : [`${part.practiced}/${part.total} practiced`, part.weak > 0 ? `${part.weak} weak` : null]
            .filter((x): x is string => x !== null)
            .join(" · ");
    row.createSpan({ cls: "mse-part-stats", text: stats });
    const percent = part.total > 0 ? Math.round((part.practiced / part.total) * 100) : 0;
    row.createEl("progress", {
      cls: "mse-part-bar",
      attr: { max: "100", value: String(percent), "aria-label": `${part.name}: ${stats}` },
    });
  }
}

function percentText(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** Multi-line pill tooltip: light, sub-scores with their weights, and why the light is capped. */
function readinessTooltip(r: Readiness): string {
  if (r.score === null) {
    return "Not started: no mock exam answers or Anki stats yet";
  }
  const lines = [`${readinessLabel(r.light)} · readiness ${r.score}%`];
  const both = r.exam !== null && r.anki !== null;
  if (r.exam) {
    const accuracy =
      r.exam.accuracy === null ? "nothing graded yet" : `${percentText(r.exam.accuracy)} correct`;
    lines.push(
      `Mock exams ${Math.round(r.exam.score)}/100${both ? " (60%)" : ""}: ${percentText(r.exam.coverage)} practiced, ${accuracy}`,
    );
  }
  if (r.anki) {
    lines.push(
      `Anki ${Math.round(r.anki.score)}/100${both ? " (40%)" : ""}: ${percentText(r.anki.seenShare)} of cards seen, ${percentText(r.anki.strugglingShare)} struggling${r.anki.stale ? " (report older than 14 days)" : ""}`,
    );
  }
  if (r.capReason === "low-coverage") {
    lines.push(
      `Capped at yellow: practice at least ${percentText(GREEN_MIN_COVERAGE)} of the questions for green`,
    );
  } else if (r.capReason === "low-evidence") {
    lines.push("Not red yet: too little practice to judge");
  }
  return lines.join("\n");
}

function countdownTooltip(info: ExamDateInfo, subjectName: string): string {
  if (info.date === null) return `Set the exam date for ${subjectName}`;
  const when = info.time ? `${info.date} ${info.time}` : info.date;
  const source =
    info.source === "override"
      ? "set manually"
      : `from "${(info.notePath ?? "").replace(/^.*\//, "").replace(/\.md$/i, "")}"`;
  return `Exam on ${when} (${source}) · click to change`;
}

/** Badge colour for a score: green from 75 %, accent from 50 %, orange below (or unknown). */
function scoreBadgeClass(percent: number | null): string {
  if (percent !== null && percent >= 75) return "mse-badge mse-badge-ok";
  if (percent !== null && percent >= 50) return "mse-badge mse-badge-accent";
  return "mse-badge mse-badge-warn";
}
