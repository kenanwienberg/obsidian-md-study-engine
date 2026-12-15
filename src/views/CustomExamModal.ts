import { type App, Modal, Notice } from "obsidian";
import {
  type QuestionType,
  type Quiz,
  buildCustomExamQuiz,
  collectAvailableTags,
  filterQuestionsForCustomExam,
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
  private desiredCount = 15;
  private timeMin: number | null = null;
  private shuffleQuestions = true;

  private tagsWrapEl: HTMLElement | null = null;
  private matchBadgeEl: HTMLElement | null = null;
  private destNoteEl: HTMLElement | null = null;
  private countInputEl: HTMLInputElement | null = null;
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

    this.setTitle("Build custom mixed exam");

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
      text: "Mix questions from one or more quizzes in memory — no extra quiz file is created, only the exam session.",
    });

    // 1. Source quizzes grouped by folder
    const sourcesSection = contentEl.createDiv({ cls: "mse-mixer-section" });
    const sourcesHead = sourcesSection.createDiv({ cls: "mse-mixer-section-head" });
    sourcesHead.createEl("strong", { text: "Source quizzes" });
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
      folderLabel.createSpan({
        cls: "mse-muted",
        text: `(${folderQCount} question${folderQCount === 1 ? "" : "s"})`,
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
        qLabel.createSpan({
          cls: "mse-muted",
          text: `${item.quiz.questions.length} q`,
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

    // 4. Count, time limit & shuffle
    const configSection = contentEl.createDiv({ cls: "mse-mixer-section mse-mixer-config-grid" });

    const countField = configSection.createDiv({ cls: "mse-mixer-field" });
    countField.createEl("label", { text: "Questions to draw", attr: { for: "mse-mixer-count" } });
    this.countInputEl = countField.createEl("input", {
      attr: { id: "mse-mixer-count", type: "number", min: "1", max: "500" },
    });
    this.countInputEl.value = String(this.desiredCount);
    this.countInputEl.addEventListener("input", () => {
      const parsed = Number.parseInt(this.countInputEl?.value ?? "", 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        this.desiredCount = parsed;
      }
    });

    const timeField = configSection.createDiv({ cls: "mse-mixer-field" });
    timeField.createEl("label", {
      text: "Time limit in minutes (optional)",
      attr: { for: "mse-mixer-time" },
    });
    const timeInput = timeField.createEl("input", {
      attr: { id: "mse-mixer-time", type: "number", min: "1", max: "600", placeholder: "Untimed" },
    });
    timeInput.addEventListener("input", () => {
      const raw = timeInput.value.trim();
      if (!raw) {
        this.timeMin = null;
        return;
      }
      const parsed = Number.parseInt(raw, 10);
      this.timeMin = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    });

    const shuffleRow = contentEl.createDiv({ cls: "mse-mixer-shuffle-row" });
    const shuffleLabel = shuffleRow.createEl("label", { cls: "mse-chip-toggle" });
    const shuffleInput = shuffleLabel.createEl("input", { attr: { type: "checkbox" } });
    shuffleInput.checked = this.shuffleQuestions;
    shuffleLabel.createSpan({ text: "Shuffle question order" });
    shuffleInput.addEventListener("change", () => {
      this.shuffleQuestions = shuffleInput.checked;
    });

    // Live match summary + destination folder indicator
    const statusBox = contentEl.createDiv({ cls: "mse-mixer-status" });
    this.matchBadgeEl = statusBox.createSpan({ cls: "mse-badge mse-badge-accent" });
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

    this.refreshTagsUI();
    this.refreshMatchSummary();
  }

  onClose(): void {
    this.contentEl.empty();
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

    // Drop previously selected tags that no longer exist in selected quizzes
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

  private getMatchingQuestionCount(): number {
    const selected = this.getSelectedQuizzes().map((v) => v.quiz);
    if (selected.length === 0 || this.selectedTypes.size === 0) {
      return 0;
    }
    return filterQuestionsForCustomExam(selected, {
      types: [...this.selectedTypes],
      tags: [...this.selectedTags],
    }).length;
  }

  private refreshMatchSummary(): void {
    const count = this.getMatchingQuestionCount();
    if (this.matchBadgeEl) {
      this.matchBadgeEl.setText(
        `${count} matching question${count === 1 ? "" : "s"} available`,
      );
      this.matchBadgeEl.toggleClass("mse-badge-accent", count > 0);
      this.matchBadgeEl.toggleClass("mse-badge-err", count === 0);
    }

    if (this.countInputEl && count > 0) {
      this.countInputEl.max = String(count);
    }

    if (this.destNoteEl) {
      const selectedPaths = this.getSelectedQuizzes().map((v) => v.entry.file.path);
      const destDir = this.plugin.vaultService.getCustomExamSessionsDir(selectedPaths);
      this.destNoteEl.setText(`Saves session to: ${destDir}/`);
    }

    if (this.startBtnEl) {
      this.startBtnEl.disabled = count === 0;
    }
  }

  private async handleStartCustomExam(): Promise<void> {
    const selectedEntries = this.getSelectedQuizzes();
    if (selectedEntries.length === 0 || this.selectedTypes.size === 0) {
      new Notice("Select at least one quiz and one question type.");
      return;
    }

    const customQuiz = buildCustomExamQuiz(
      selectedEntries.map((v) => v.quiz),
      {
        types: [...this.selectedTypes],
        tags: [...this.selectedTags],
        count: this.desiredCount,
        timeMin: this.timeMin,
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
