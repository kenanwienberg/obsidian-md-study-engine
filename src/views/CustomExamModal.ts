import { type App, Modal, Notice } from "obsidian";
import {
  type CustomExamTargetMode,
  type QuestionType,
  type Quiz,
  type SubjectGroup,
  SubjectSelection,
  addCoverage,
  buildCustomExamQuiz,
  collectAvailableTags,
  computeCoverage,
  filterQuestionsForCustomExam,
  formatCoverage,
  formatNumber,
  groupBySubject,
  normalizeTag,
  summarizeQuestionPool,
} from "../formats";
import type MdStudyEnginePlugin from "../main";
import type { QuizFileEntry } from "../vaultService";

interface ValidQuizEntry {
  readonly entry: QuizFileEntry;
  readonly quiz: Quiz;
  readonly folder: string;
  /** Subject grouping key (see `resolveQuizSubject`); also used for balanced multi-subject draws. */
  readonly subjectKey: string;
}

/** Optional starting state, e.g. when opened from a subject row in the Study Hub. */
export interface CustomExamPreset {
  /** Subject key (`resolveQuizSubject().key`) whose sets start selected. */
  readonly subjectKey?: string;
  readonly onlyUnpracticed?: boolean;
  readonly onlyMistakes?: boolean;
  /** Only questions struggling in Anki (ignored when no `anki-stats.md` lists any). */
  readonly onlyAnkiStruggling?: boolean;
  /** Topic tags to preselect, matched case-insensitively (a leading `#` is ignored). */
  readonly tags?: readonly string[];
}

interface SubjectRowRefs {
  readonly group: SubjectGroup<ValidQuizEntry>;
  readonly input: HTMLInputElement;
  readonly summaryEl: HTMLElement;
}

export class CustomExamModal extends Modal {
  private readonly plugin: MdStudyEnginePlugin;
  private readonly validEntries: readonly ValidQuizEntry[];
  private readonly subjectGroups: readonly SubjectGroup<ValidQuizEntry>[];
  /**
   * Starts empty: the user picks subjects explicitly (see tests/custom-exam-modal.test.ts).
   * Not named `selection`: Obsidian's Modal uses that property internally and overwrites it on open().
   */
  private readonly subjectSelection: SubjectSelection;
  /** Questions whose latest graded attempt was wrong, partial, or guessed (see formats/mistakes.ts). */
  private readonly weakQuestionIds: ReadonlySet<string>;
  private onlyMistakes = false;
  /** Questions answered in at least one submitted session (see formats/coverage.ts). */
  private readonly practicedQuestionIds: ReadonlySet<string>;
  private onlyUnpracticed = false;
  /** Questions listed as struggling in an `anki-stats.md` report (empty: the toggle is hidden). */
  private readonly ankiStrugglingIds: ReadonlySet<string>;
  private onlyAnkiStruggling = false;
  private selectedTypes: Set<QuestionType> = new Set(["mc", "free", "card"]);
  private selectedTags: Set<string> = new Set();

  private targetMode: CustomExamTargetMode = "points";
  private desiredCount = 15;
  private desiredPoints = 40;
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
  private mistakesNoteEl: HTMLElement | null = null;
  private quizCheckboxes: Map<string, HTMLInputElement> = new Map();
  private subjectRows: Map<string, SubjectRowRefs> = new Map();

  constructor(
    app: App,
    plugin: MdStudyEnginePlugin,
    entries: readonly QuizFileEntry[],
    weakQuestionIds: ReadonlySet<string> = new Set(),
    practicedQuestionIds: ReadonlySet<string> = new Set(),
    preset: CustomExamPreset = {},
    ankiStrugglingIds: ReadonlySet<string> = new Set(),
  ) {
    super(app);
    this.ankiStrugglingIds = ankiStrugglingIds;
    this.plugin = plugin;
    this.weakQuestionIds = weakQuestionIds;
    this.practicedQuestionIds = practicedQuestionIds;
    const valid = entries
      .filter((e): e is QuizFileEntry & { quiz: Quiz } => e.quiz !== null)
      .map((entry) => ({ entry, quiz: entry.quiz, folder: entry.folder || "/" }));

    // Use the real vault path for folder-based subject detection.
    const groups = groupBySubject(valid, (v) => ({
      title: v.quiz.title,
      path: v.entry.file.path,
    }));
    const subjectKeyByQuizId = new Map<string, string>();
    for (const g of groups) {
      for (const item of g.items) subjectKeyByQuizId.set(item.quiz.quizId, g.key);
    }

    this.validEntries = valid.map((v) => ({
      ...v,
      subjectKey: subjectKeyByQuizId.get(v.quiz.quizId) ?? v.folder,
    }));
    const byId = new Map(this.validEntries.map((v) => [v.quiz.quizId, v]));
    this.subjectGroups = groups.map((g) => ({
      ...g,
      items: g.items.map((i) => byId.get(i.quiz.quizId) ?? { ...i, subjectKey: g.key }),
    }));

    this.subjectSelection = new SubjectSelection(
      new Map(this.subjectGroups.map((g) => [g.key, g.items.map((i) => i.quiz.quizId)])),
    );
    if (preset.subjectKey) this.subjectSelection.setSubject(preset.subjectKey, true);
    this.onlyUnpracticed = preset.onlyUnpracticed ?? false;
    this.onlyMistakes = preset.onlyMistakes ?? false;
    // The Anki toggle is hidden without struggling IDs, so an invisible filter is never applied.
    this.onlyAnkiStruggling = (preset.onlyAnkiStruggling ?? false) && ankiStrugglingIds.size > 0;
    if (preset.tags && preset.tags.length > 0) {
      // Weak-topic tags come normalized ("prokura"); select them in the sets' own spelling.
      const wanted = new Set(preset.tags.map(normalizeTag).filter(Boolean));
      for (const tag of collectAvailableTags(this.validEntries.map((v) => v.quiz))) {
        if (wanted.has(normalizeTag(tag))) this.selectedTags.add(tag);
      }
    }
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

    // 1. Subjects first; individual quizzes (lectures) only on demand. Nothing is pre-selected.
    const sourcesSection = contentEl.createDiv({ cls: "mse-mixer-section" });
    const sourcesHead = sourcesSection.createDiv({ cls: "mse-mixer-section-head" });
    sourcesHead.createEl("strong", { text: "Subjects & source quizzes" });
    const bulkBtns = sourcesHead.createDiv({ cls: "mse-btn-row" });

    const clearAllBtn = bulkBtns.createEl("button", {
      text: "Clear",
      cls: "mse-btn-sm",
      attr: { type: "button" },
    });
    clearAllBtn.addEventListener("click", () => {
      this.subjectSelection.clear();
      this.selectedTags.clear();
      this.onSelectionChanged();
    });

    const sourcesList = sourcesSection.createDiv({ cls: "mse-mixer-sources" });
    this.subjectRows.clear();
    this.quizCheckboxes.clear();

    for (const group of this.subjectGroups) {
      this.renderSubjectGroup(sourcesList, group);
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

    // 2b. Repeat mistakes / not practiced yet (derived from past sessions + reviews, no extra state)
    const mistakesSection = contentEl.createDiv({ cls: "mse-mixer-section" });
    mistakesSection.createEl("strong", { text: "Focus" });
    const focusList = mistakesSection.createDiv({ cls: "mse-mixer-focus-list" });
    const mistakesLabel = focusList.createEl("label", { cls: "mse-chip-toggle" });
    const mistakesInput = mistakesLabel.createEl("input", { attr: { type: "checkbox" } });
    mistakesInput.checked = this.onlyMistakes;
    mistakesLabel.createSpan({
      text: "Only questions I got wrong, partially right, or guessed last time",
    });
    mistakesInput.addEventListener("change", () => {
      this.onlyMistakes = mistakesInput.checked;
      this.refreshMatchSummary();
    });
    const unpracticedLabel = focusList.createEl("label", { cls: "mse-chip-toggle" });
    const unpracticedInput = unpracticedLabel.createEl("input", { attr: { type: "checkbox" } });
    unpracticedInput.checked = this.onlyUnpracticed;
    unpracticedLabel.createSpan({
      text: "Only material I haven't practiced yet",
    });
    unpracticedInput.addEventListener("change", () => {
      this.onlyUnpracticed = unpracticedInput.checked;
      this.refreshMatchSummary();
    });
    if (this.ankiStrugglingIds.size > 0) {
      const ankiLabel = focusList.createEl("label", { cls: "mse-chip-toggle" });
      const ankiInput = ankiLabel.createEl("input", { attr: { type: "checkbox" } });
      ankiInput.checked = this.onlyAnkiStruggling;
      ankiLabel.createSpan({ text: "Struggled in Anki" });
      ankiInput.addEventListener("change", () => {
        this.onlyAnkiStruggling = ankiInput.checked;
        this.refreshMatchSummary();
      });
    }
    this.mistakesNoteEl = mistakesSection.createDiv({ cls: "mse-muted mse-mixer-focus-note" });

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
    for (const presetPts of [10, 20, 40]) {
      const presetBtn = presetsRow.createEl("button", {
        text: `${presetPts} pts`,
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
    modeSelect.createEl("option", { value: "points", text: "Target points" });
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
      text: "Balance evenly across selected subjects (ideal for 2 × 60 pt combined exams)",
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
    this.syncSelectionElements();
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
    return this.validEntries.filter((v) => this.subjectSelection.isQuizSelected(v.quiz.quizId));
  }

  private renderSubjectGroup(parent: HTMLElement, group: SubjectGroup<ValidQuizEntry>): void {
    const groupEl = parent.createDiv({ cls: "mse-mixer-folder-group" });
    const subjectLabel = groupEl.createEl("label", { cls: "mse-mixer-folder-row" });
    const subjectInput = subjectLabel
      .createSpan({ cls: "mse-mixer-check" })
      .createEl("input", { attr: { type: "checkbox" } });
    subjectInput.checked = false;
    const nameWrap = subjectLabel.createDiv({ cls: "mse-mixer-subject-text" });
    const folderHint = group.folder || "Vault root";
    nameWrap.createSpan({
      cls: "mse-mixer-folder-name",
      text: group.name,
      attr: { title: folderHint },
    });
    nameWrap.createDiv({ cls: "mse-mixer-subject-path", text: folderHint });
    const summaryEl = subjectLabel.createSpan({
      cls: "mse-muted mse-mixer-count mse-mixer-subject-summary",
    });

    subjectInput.addEventListener("change", () => {
      this.subjectSelection.setSubject(group.key, subjectInput.checked);
      this.onSelectionChanged();
    });
    this.subjectRows.set(group.key, { group, input: subjectInput, summaryEl });

    const itemsWrap = groupEl.createDiv({ cls: "mse-mixer-quiz-items" });

    for (const item of group.items) {
      const qLabel = itemsWrap.createEl("label", { cls: "mse-mixer-quiz-row" });
      const qInput = qLabel
        .createSpan({ cls: "mse-mixer-check" })
        .createEl("input", { attr: { type: "checkbox" } });
      qInput.checked = false;
      qLabel.createSpan({ cls: "mse-mixer-quiz-title", text: item.quiz.title });
      // Count and practice coverage share the right-hand grid column, so they never wrap
      // into a row of their own under the checkbox.
      const metaEl = qLabel.createSpan({ cls: "mse-muted mse-mixer-meta" });
      metaEl.createSpan({ cls: "mse-mixer-count", text: `${item.quiz.questions.length} q` });
      metaEl.appendText(" · ");
      metaEl.createSpan({
        cls: "mse-mixer-coverage",
        text: formatCoverage(this.coverageOf([item])),
      });

      this.quizCheckboxes.set(item.quiz.quizId, qInput);
      qInput.addEventListener("change", () => {
        this.subjectSelection.setQuiz(item.quiz.quizId, qInput.checked);
        this.onSelectionChanged();
      });
    }
  }

  private onSelectionChanged(): void {
    this.syncSelectionElements();
    this.refreshTagsUI();
    this.refreshMatchSummary();
  }

  private syncSelectionElements(): void {
    for (const [quizId, input] of this.quizCheckboxes.entries()) {
      input.checked = this.subjectSelection.isQuizSelected(quizId);
    }
    for (const { group, input, summaryEl } of this.subjectRows.values()) {
      const state = this.subjectSelection.subjectState(group.key);
      input.checked = state === "all";
      input.indeterminate = state === "some";

      const items =
        state === "some"
          ? group.items.filter((i) => this.subjectSelection.isQuizSelected(i.quiz.quizId))
          : group.items;
      const countQ = (list: readonly ValidQuizEntry[]) =>
        list.reduce((sum, i) => sum + i.quiz.questions.length, 0);
      const totalQ = countQ(group.items);
      const counts = state === "some" ? `${countQ(items)} of ${totalQ} q` : `${totalQ} q`;
      summaryEl.setText(`${counts} · ${formatCoverage(this.coverageOf(group.items))}`);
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
        text: this.subjectSelection.isEmpty
          ? "Select a subject first."
          : "No tags in selected quizzes.",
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
            onlyQuestionIds: this.getFocusQuestionIds(),
            onlyAnkiStruggling: this.onlyAnkiStruggling,
            ankiStrugglingIds: this.ankiStrugglingIds,
          });

    this.refreshMistakesNote(selectedQuizzes);

    const stats = summarizeQuestionPool(matching);
    const selectedSubjects = new Set(selectedEntries.map((e) => e.subjectKey));
    const folderCount = selectedSubjects.size;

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

  /** Practiced vs. total questions of the given sets (unique question IDs per set). */
  private coverageOf(items: readonly ValidQuizEntry[]) {
    return items
      .map((i) =>
        computeCoverage(
          new Set(i.quiz.questions.map((q) => q.questionId)),
          this.practicedQuestionIds,
        ),
      )
      .reduce(addCoverage, { practiced: 0, total: 0 });
  }

  /**
   * Allow-list for the draw. With both focus options on, a question qualifies if it is either
   * still weak or not practiced yet ("everything still open").
   */
  private getFocusQuestionIds(): ReadonlySet<string> | undefined {
    if (!this.onlyMistakes && !this.onlyUnpracticed) return undefined;
    const ids = new Set<string>();
    if (this.onlyMistakes) for (const id of this.weakQuestionIds) ids.add(id);
    if (this.onlyUnpracticed) {
      for (const v of this.validEntries) {
        for (const q of v.quiz.questions) {
          if (!this.practicedQuestionIds.has(q.questionId)) ids.add(q.questionId);
        }
      }
    }
    return ids;
  }

  private refreshMistakesNote(selectedQuizzes: readonly Quiz[]): void {
    if (!this.mistakesNoteEl) return;
    const plural = (n: number) => (n === 1 ? "" : "s");
    if (selectedQuizzes.length === 0) {
      const weak =
        this.weakQuestionIds.size === 0
          ? "Nothing to repeat yet: no graded wrong, partial, or guessed answers found."
          : `${this.weakQuestionIds.size} question${plural(this.weakQuestionIds.size)} to repeat across all sets.`;
      this.mistakesNoteEl.setText(`${weak} Select a subject first.`);
      return;
    }
    let weakInSelection = 0;
    let unpracticedInSelection = 0;
    for (const quiz of selectedQuizzes) {
      for (const q of quiz.questions) {
        if (this.weakQuestionIds.has(q.questionId)) weakInSelection += 1;
        if (!this.practicedQuestionIds.has(q.questionId)) unpracticedInSelection += 1;
      }
    }
    this.mistakesNoteEl.setText(
      `In the selected sets: ${weakInSelection} question${plural(weakInSelection)} to repeat, ${unpracticedInSelection} not practiced yet. A question drops out of "repeat" once its latest graded attempt is fully correct.`,
    );
  }

  private async handleStartCustomExam(): Promise<void> {
    const selectedEntries = this.getSelectedQuizzes();
    if (selectedEntries.length === 0 || this.selectedTypes.size === 0) {
      new Notice("Select at least one quiz and one question type.");
      return;
    }

    const folderByQuizId = new Map<string, string>();
    for (const item of selectedEntries) {
      folderByQuizId.set(item.quiz.quizId, item.subjectKey);
    }

    const customQuiz = buildCustomExamQuiz(
      selectedEntries.map((v) => v.quiz),
      {
        types: [...this.selectedTypes],
        tags: [...this.selectedTags],
        onlyQuestionIds: this.getFocusQuestionIds(),
        onlyAnkiStruggling: this.onlyAnkiStruggling,
        ankiStrugglingIds: this.ankiStrugglingIds,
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
