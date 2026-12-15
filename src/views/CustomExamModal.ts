import { type App, Modal, Notice } from "obsidian";
import {
  type CustomExamTargetMode,
  type QuestionType,
  type Quiz,
  buildCustomExamQuiz,
  collectAvailableTags,
  filterQuestionsForCustomExam,
  formatNumber,
  summarizeQuestionPool,
} from "../formats";
import type MdStudyEnginePlugin from "../main";
import type { QuizFileEntry } from "../vaultService";

interface ValidQuizEntry {
  readonly entry: QuizFileEntry;
  readonly quiz: Quiz;
  readonly folder: string;
}

export class CustomExamModal extends Modal {
  private readonly plugin: MdStudyEnginePlugin;
  private readonly validEntries: readonly ValidQuizEntry[];

  private selectedQuizIds: Set<string>;
  private selectedTypes: Set<QuestionType> = new Set(["mc", "free", "card"]);
  private selectedTags: Set<string> = new Set();

  private targetMode: CustomExamTargetMode = "points";
  private desiredCount = 15;
  private desiredPoints = 60;
  private balanceByFolder = true;
  private autoTimeFromPoints = true;
  private manualTimeMin: number | null = null;
  private shuffleQuestions = true;

  private tagsWrapEl: HTMLElement | null = null;
  private matchBadgeEl: HTMLElement | null = null;
  private breakdownNoteEl: HTMLElement | null = null;
  private destNoteEl: HTMLElement | null = null;
  private targetLabelEl: HTMLLabelElement | null = null;
  private targetInputEl: HTMLInputElement | null = null;
  private timeInputEl: HTMLInputElement | null = null;
  private balanceWrapEl: HTMLElement | null = null;
  private startBtnEl: HTMLButtonElement | null = null;
  private quizCheckboxes: Map<string, HTMLInputElement> = new Map();
  private folderCheckboxes: Map<string, { input: HTMLInputElement; quizIds: string[] }> = new Map();

  constructor(app: App, plugin: MdStudyEnginePlugin, entries: readonly QuizFileEntry[]) {
    super(app);
    this.plugin = plugin;
    this.validEntries = entries
      .filter((e): e is QuizFileEntry & { quiz: Quiz } => e.quiz !== null)
      .map((entry) => ({
        entry,
        quiz: entry.quiz,
        folder: entry.folder || "/",
      }));

    this.selectedQuizIds = new Set(this.validEntries.map((v) => v.quiz.quizId));
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("mse-modal", "mse-mixer-modal");

    this.titleEl.setText("Build custom mixed exam");

    if (this.validEntries.length === 0) {
      contentEl.createEl("p", {
        cls: "mse-muted",
        text: "No valid quiz notes found in this vault yet.",
      });
      const footer = contentEl.createDiv({ cls: "mse-modal-footer" });
      const closeBtn = footer.createEl("button", { text: "Close" });
      closeBtn.addEventListener("click", () => this.close());
      return;
    }

    contentEl.createEl("p", {
      cls: "mse-muted",
      text: "Mix questions across subjects, question types, and tags in memory — supports point budgets (1 pt = 1 min) and balanced multi-subject exams (e.g. 2 × 60 pts = 120 min).",
    });

    // 1. Source quizzes grouped by folder
    const sourcesSection = contentEl.createDiv({ cls: "mse-mixer-section" });
    const sourcesHead = sourcesSection.createDiv({ cls: "mse-mixer-section-head" });
    sourcesHead.createEl("strong", { text: "Subjects & source quizzes" });
    const bulkBtns = sourcesHead.createDiv({ cls: "mse-btn-row" });

    const selectAllBtn = bulkBtns.createEl("button", { text: "Select all", cls: "mse-btn-sm" });
    selectAllBtn.addEventListener("click", () => {
      for (const item of this.validEntries) {
        this.selectedQuizIds.add(item.quiz.quizId);
      }
      this.syncQuizCheckboxElements();
      this.refreshTagsUI();
      this.refreshMatchSummary();
    });

    const clearAllBtn = bulkBtns.createEl("button", { text: "Clear", cls: "mse-btn-sm" });
    clearAllBtn.addEventListener("click", () => {
      this.selectedQuizIds.clear();
      this.selectedTags.clear();
      this.syncQuizCheckboxElements();
      this.refreshTagsUI();
      this.refreshMatchSummary();
    });

    const folderGroups = new Map<string, ValidQuizEntry[]>();
    for (const item of this.validEntries) {
      const list = folderGroups.get(item.folder);
      if (list) {
        list.push(item);
      } else {
        folderGroups.set(item.folder, [item]);
      }
    }

    const sourcesList = sourcesSection.createDiv({ cls: "mse-mixer-sources" });
    this.quizCheckboxes.clear();
    this.folderCheckboxes.clear();

    for (const [folder, items] of folderGroups.entries()) {
      const groupEl = sourcesList.createDiv({ cls: "mse-mixer-folder-group" });
      const folderQuizIds = items.map((i) => i.quiz.quizId);

      const folderLabel = groupEl.createEl("label", { cls: "mse-mixer-folder-row" });
      const folderInput = folderLabel.createEl("input", { attr: { type: "checkbox" } });
      folderInput.checked = true;
      folderLabel.createSpan({ cls: "mse-mixer-folder-name", text: folder });
      const folderQCount = items.reduce((sum, i) => sum + i.quiz.questions.length, 0);
      const folderPts = items.reduce(
        (sum, i) => sum + i.quiz.questions.reduce((qs, q) => qs + q.points, 0),
        0,
      );
      folderLabel.createSpan({
        cls: "mse-muted",
        text: `(${folderQCount} q · ${formatNumber(folderPts)} pts)`,
      });

      this.folderCheckboxes.set(folder, { input: folderInput, quizIds: folderQuizIds });

      folderInput.addEventListener("change", () => {
        for (const qid of folderQuizIds) {
          if (folderInput.checked) {
            this.selectedQuizIds.add(qid);
          } else {
            this.selectedQuizIds.delete(qid);
          }
        }
        this.syncQuizCheckboxElements();
        this.refreshTagsUI();
        this.refreshMatchSummary();
      });

      const itemsWrap = groupEl.createDiv({ cls: "mse-mixer-quiz-items" });
      for (const item of items) {
        const qLabel = itemsWrap.createEl("label", { cls: "mse-mixer-quiz-row" });
        const qInput = qLabel.createEl("input", { attr: { type: "checkbox" } });
        qInput.checked = true;
        qLabel.createSpan({ text: item.quiz.title });
        const quizPts = item.quiz.questions.reduce((sum, q) => sum + q.points, 0);
        qLabel.createSpan({
          cls: "mse-muted",
          text: `${item.quiz.questions.length} q · ${formatNumber(quizPts)} pts`,
        });

        this.quizCheckboxes.set(item.quiz.quizId, qInput);
        qInput.addEventListener("change", () => {
          if (qInput.checked) {
            this.selectedQuizIds.add(item.quiz.quizId);
          } else {
            this.selectedQuizIds.delete(item.quiz.quizId);
          }
          this.syncFolderCheckboxStates();
          this.refreshTagsUI();
          this.refreshMatchSummary();
        });
      }
    }

    // 2. Question types
    const typesSection = contentEl.createDiv({ cls: "mse-mixer-section" });
    typesSection.createEl("strong", { text: "Question types" });
    const typesRow = typesSection.createDiv({ cls: "mse-mixer-types-row" });
    const typeDefs: Array<[QuestionType, string]> = [
      ["mc", "Multiple choice"],
      ["free", "Free-text"],
      ["card", "Flashcard"],
    ];
    for (const [qType, labelText] of typeDefs) {
      const label = typesRow.createEl("label", { cls: "mse-chip-toggle" });
      const input = label.createEl("input", { attr: { type: "checkbox" } });
      input.checked = this.selectedTypes.has(qType);
      label.createSpan({ text: labelText });
      input.addEventListener("change", () => {
        if (input.checked) {
          this.selectedTypes.add(qType);
        } else {
          this.selectedTypes.delete(qType);
        }
        this.refreshMatchSummary();
      });
    }

    // 3. Optional tag filter
    const tagsSection = contentEl.createDiv({ cls: "mse-mixer-section" });
    const tagsHead = tagsSection.createDiv({ cls: "mse-mixer-section-head" });
    tagsHead.createEl("strong", { text: "Filter by tags (optional)" });
    const clearTagsBtn = tagsHead.createEl("button", { text: "Clear tags", cls: "mse-btn-sm" });
    clearTagsBtn.addEventListener("click", () => {
      this.selectedTags.clear();
      this.refreshTagsUI();
      this.refreshMatchSummary();
    });
    this.tagsWrapEl = tagsSection.createDiv({ cls: "mse-mixer-tags-wrap" });

    // 4. Target mode (Points vs. Question count) + quick presets (60 pts, 120 pts)
    const targetSection = contentEl.createDiv({ cls: "mse-mixer-section" });
    const targetHead = targetSection.createDiv({ cls: "mse-mixer-section-head" });
    targetHead.createEl("strong", { text: "Exam size & timing (1 pt = 1 min)" });

    const presetsRow = targetHead.createDiv({ cls: "mse-btn-row" });
    for (const presetPts of [30, 60, 120]) {
      const presetBtn = presetsRow.createEl("button", {
        text: `${presetPts} pts / ${presetPts} min`,
        cls: "mse-btn-sm",
        attr: { type: "button" },
      });
      presetBtn.addEventListener("click", () => {
        this.targetMode = "points";
        this.desiredPoints = presetPts;
        this.autoTimeFromPoints = true;
        modeSelect.value = "points";
        autoTimeCheck.checked = true;
        this.syncTargetControls();
        this.refreshMatchSummary();
      });
    }

    const configGrid = targetSection.createDiv({ cls: "mse-mixer-config-grid" });

    const modeField = configGrid.createDiv({ cls: "mse-mixer-field" });
    modeField.createEl("label", { text: "Draw target", attr: { for: "mse-mixer-mode" } });
    const modeSelect = modeField.createEl("select", {
      cls: "dropdown",
      attr: { id: "mse-mixer-mode" },
    });
    modeSelect.createEl("option", { value: "points", text: "Target points (e.g. 60 / 120 pts)" });
    modeSelect.createEl("option", { value: "count", text: "Question count" });
    modeSelect.value = this.targetMode;
    modeSelect.addEventListener("change", () => {
      this.targetMode = modeSelect.value === "count" ? "count" : "points";
      this.syncTargetControls();
      this.refreshMatchSummary();
    });

    const targetField = configGrid.createDiv({ cls: "mse-mixer-field" });
    this.targetLabelEl = targetField.createEl("label", {
      text: "Target points",
      attr: { for: "mse-mixer-target" },
    });
    this.targetInputEl = targetField.createEl("input", {
      attr: { id: "mse-mixer-target", type: "number", min: "1", max: "600" },
    });
    this.targetInputEl.addEventListener("input", () => {
      const parsed = Number.parseInt(this.targetInputEl?.value ?? "", 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        if (this.targetMode === "points") {
          this.desiredPoints = parsed;
        } else {
          this.desiredCount = parsed;
        }
        this.refreshMatchSummary();
      }
    });

    const timeField = configGrid.createDiv({ cls: "mse-mixer-field" });
    timeField.createEl("label", {
      text: "Time limit (minutes)",
      attr: { for: "mse-mixer-time" },
    });
    this.timeInputEl = timeField.createEl("input", {
      attr: { id: "mse-mixer-time", type: "number", min: "1", max: "600", placeholder: "Untimed" },
    });
    this.timeInputEl.addEventListener("input", () => {
      const raw = this.timeInputEl?.value.trim() ?? "";
      if (!raw) {
        this.manualTimeMin = null;
        return;
      }
      const parsed = Number.parseInt(raw, 10);
      this.manualTimeMin = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    });

    // Toggles row: auto 1 pt = 1 min, balanced multi-subject split, shuffle
    const togglesCol = targetSection.createDiv({ cls: "mse-mixer-toggles" });

    const autoTimeLabel = togglesCol.createEl("label", { cls: "mse-chip-toggle" });
    const autoTimeCheck = autoTimeLabel.createEl("input", { attr: { type: "checkbox" } });
    autoTimeCheck.checked = this.autoTimeFromPoints;
    autoTimeLabel.createSpan({
      text: "Auto time limit from drawn points (1 pt = 1 min)",
    });
    autoTimeCheck.addEventListener("change", () => {
      this.autoTimeFromPoints = autoTimeCheck.checked;
      this.syncTargetControls();
      this.refreshMatchSummary();
    });

    this.balanceWrapEl = togglesCol.createDiv();
    const balanceLabel = this.balanceWrapEl.createEl("label", { cls: "mse-chip-toggle" });
    const balanceCheck = balanceLabel.createEl("input", { attr: { type: "checkbox" } });
    balanceCheck.checked = this.balanceByFolder;
    balanceLabel.createSpan({
      text: "Balance evenly across selected subject folders (ideal for 2 × 60 pt combined exams)",
    });
    balanceCheck.addEventListener("change", () => {
      this.balanceByFolder = balanceCheck.checked;
      this.refreshMatchSummary();
    });

    const shuffleLabel = togglesCol.createEl("label", { cls: "mse-chip-toggle" });
    const shuffleInput = shuffleLabel.createEl("input", { attr: { type: "checkbox" } });
    shuffleInput.checked = this.shuffleQuestions;
    shuffleLabel.createSpan({ text: "Shuffle question order" });
    shuffleInput.addEventListener("change", () => {
      this.shuffleQuestions = shuffleInput.checked;
    });

    // Live match summary + destination folder indicator
    const statusBox = contentEl.createDiv({ cls: "mse-mixer-status" });
    this.matchBadgeEl = statusBox.createSpan({ cls: "mse-badge mse-badge-accent" });
    this.breakdownNoteEl = statusBox.createDiv({ cls: "mse-muted" });
    this.destNoteEl = statusBox.createDiv({ cls: "mse-muted" });

    // Footer buttons
    const footer = contentEl.createDiv({ cls: "mse-modal-footer" });
    const cancelBtn = footer.createEl("button", { text: "Cancel" });
    cancelBtn.addEventListener("click", () => this.close());

    this.startBtnEl = footer.createEl("button", {
      text: "Start custom exam",
      cls: "mod-cta",
    });
    this.startBtnEl.addEventListener("click", () => {
      void this.handleStartCustomExam();
    });

    this.syncTargetControls();
    this.refreshTagsUI();
    this.refreshMatchSummary();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private syncTargetControls(): void {
    if (this.targetLabelEl) {
      this.targetLabelEl.setText(
        this.targetMode === "points" ? "Target total points" : "Questions to draw",
      );
    }
    if (this.targetInputEl) {
      this.targetInputEl.value = String(
        this.targetMode === "points" ? this.desiredPoints : this.desiredCount,
      );
    }
    if (this.timeInputEl) {
      this.timeInputEl.disabled = this.autoTimeFromPoints;
      if (this.autoTimeFromPoints) {
        this.timeInputEl.placeholder = "Auto (1 pt = 1 min)";
        this.timeInputEl.value = "";
      } else {
        this.timeInputEl.placeholder = "Untimed";
        this.timeInputEl.value = this.manualTimeMin !== null ? String(this.manualTimeMin) : "";
      }
    }
  }

  private getSelectedQuizzes(): ValidQuizEntry[] {
    return this.validEntries.filter((v) => this.selectedQuizIds.has(v.quiz.quizId));
  }

  private syncQuizCheckboxElements(): void {
    for (const [quizId, input] of this.quizCheckboxes.entries()) {
      input.checked = this.selectedQuizIds.has(quizId);
    }
    this.syncFolderCheckboxStates();
  }

  private syncFolderCheckboxStates(): void {
    for (const { input, quizIds } of this.folderCheckboxes.values()) {
      const selectedCount = quizIds.filter((id) => this.selectedQuizIds.has(id)).length;
      input.checked = selectedCount === quizIds.length && quizIds.length > 0;
      input.indeterminate = selectedCount > 0 && selectedCount < quizIds.length;
    }
  }

  private refreshTagsUI(): void {
    if (!this.tagsWrapEl) return;
    this.tagsWrapEl.empty();

    const selectedQuizzes = this.getSelectedQuizzes().map((v) => v.quiz);
    const availableTags = collectAvailableTags(selectedQuizzes);

    const availableSet = new Set(availableTags);
    for (const tag of [...this.selectedTags]) {
      if (!availableSet.has(tag)) {
        this.selectedTags.delete(tag);
      }
    }

    if (availableTags.length === 0) {
      this.tagsWrapEl.createSpan({
        cls: "mse-muted",
        text: "No tags in selected quizzes.",
      });
      return;
    }

    for (const tag of availableTags) {
      const pill = this.tagsWrapEl.createEl("button", {
        cls: this.selectedTags.has(tag) ? "mse-tag-pill is-selected" : "mse-tag-pill",
        text: `#${tag}`,
        attr: { type: "button" },
      });
      pill.addEventListener("click", () => {
        if (this.selectedTags.has(tag)) {
          this.selectedTags.delete(tag);
        } else {
          this.selectedTags.add(tag);
        }
        pill.toggleClass("is-selected", this.selectedTags.has(tag));
        this.refreshMatchSummary();
      });
    }
  }

  private refreshMatchSummary(): void {
    const selectedEntries = this.getSelectedQuizzes();
    const selectedQuizzes = selectedEntries.map((v) => v.quiz);
    const matching =
      selectedQuizzes.length === 0 || this.selectedTypes.size === 0
        ? []
        : filterQuestionsForCustomExam(selectedQuizzes, {
            types: [...this.selectedTypes],
            tags: [...this.selectedTags],
          });

    const stats = summarizeQuestionPool(matching);
    const selectedFolders = new Set(selectedEntries.map((e) => e.folder));
    const folderCount = selectedFolders.size;

    if (this.balanceWrapEl) {
      this.balanceWrapEl.toggleClass("mse-hidden", folderCount < 2);
    }

    if (this.matchBadgeEl) {
      this.matchBadgeEl.setText(
        `${stats.totalQuestions} matching question${stats.totalQuestions === 1 ? "" : "s"} · ${formatNumber(stats.totalPoints)} pts available`,
      );
      this.matchBadgeEl.toggleClass("mse-badge-accent", stats.totalQuestions > 0);
      this.matchBadgeEl.toggleClass("mse-badge-err", stats.totalQuestions === 0);
    }

    if (this.breakdownNoteEl) {
      const parts = [
        `Pool: ${stats.mcCount} MC · ${stats.freeCount} Free · ${stats.cardCount} Card`,
      ];
      if (this.targetMode === "points" && stats.totalQuestions > 0) {
        const effPts = Math.min(this.desiredPoints, stats.totalPoints);
        const perFolderNote =
          this.balanceByFolder && folderCount > 1
            ? ` (~${formatNumber(Math.round((this.desiredPoints / folderCount) * 10) / 10)} pts × ${folderCount} subjects)`
            : "";
        const timeNote = this.autoTimeFromPoints ? ` → ~${Math.ceil(effPts)} min` : "";
        parts.push(`Target: ${formatNumber(effPts)} pts${perFolderNote}${timeNote}`);
      }
      this.breakdownNoteEl.setText(parts.join("  |  "));
    }

    if (this.destNoteEl) {
      const selectedPaths = selectedEntries.map((v) => v.entry.file.path);
      const destDir = this.plugin.vaultService.getCustomExamSessionsDir(selectedPaths);
      this.destNoteEl.setText(`Saves session to: ${destDir}/`);
    }

    if (this.startBtnEl) {
      this.startBtnEl.disabled = stats.totalQuestions === 0;
    }
  }

  private async handleStartCustomExam(): Promise<void> {
    const selectedEntries = this.getSelectedQuizzes();
    if (selectedEntries.length === 0 || this.selectedTypes.size === 0) {
      new Notice("Select at least one quiz and one question type.");
      return;
    }

    const folderByQuizId = new Map<string, string>();
    for (const item of selectedEntries) {
      folderByQuizId.set(item.quiz.quizId, item.folder);
    }

    const customQuiz = buildCustomExamQuiz(
      selectedEntries.map((v) => v.quiz),
      {
        types: [...this.selectedTypes],
        tags: [...this.selectedTags],
        targetMode: this.targetMode,
        count: this.desiredCount,
        targetPoints: this.desiredPoints,
        balanceByFolder: this.balanceByFolder,
        folderByQuizId,
        autoTimeFromPoints: this.autoTimeFromPoints,
        timeMin: this.manualTimeMin,
        shuffleQuestions: this.shuffleQuestions,
      },
    );

    if (!customQuiz) {
      new Notice("No questions match the selected filters.");
      return;
    }

    const sessionsDir = this.plugin.vaultService.getCustomExamSessionsDir(
      selectedEntries.map((v) => v.entry.file.path),
    );

    this.close();
    await this.plugin.startCustomExam(customQuiz, sessionsDir);
  }
}
