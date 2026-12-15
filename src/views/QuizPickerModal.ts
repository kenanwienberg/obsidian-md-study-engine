import { type App, type FuzzyMatch, FuzzySuggestModal } from "obsidian";
import { formatNumber } from "../formats";
import type { QuizFileEntry, SessionFileEntry } from "../vaultService";

export class QuizPickerModal extends FuzzySuggestModal<QuizFileEntry> {
  private readonly items: readonly QuizFileEntry[];
  private readonly onSelect: (entry: QuizFileEntry) => void;

  constructor(app: App, items: readonly QuizFileEntry[], onSelect: (entry: QuizFileEntry) => void) {
    super(app);
    this.items = items;
    this.onSelect = onSelect;
    this.setPlaceholder("Search quizzes by title, folder, ID, or tag…");
    this.emptyStateText = "No quiz notes (exam: quiz) found in this vault.";
  }

  getItems(): QuizFileEntry[] {
    return [...this.items];
  }

  getItemText(item: QuizFileEntry): string {
    if (item.quiz) {
      const tags = item.quiz.tags.join(" ");
      return `${item.quiz.title} ${item.folder} ${item.quiz.quizId} ${tags}`.trim();
    }
    return `${item.file.basename} ${item.folder}`;
  }

  renderSuggestion(match: FuzzyMatch<QuizFileEntry>, el: HTMLElement): void {
    const item = match.item;
    el.addClass("mse-picker-item");

    const topRow = el.createDiv({ cls: "mse-picker-top" });
    topRow.createSpan({
      cls: "mse-picker-title",
      text: item.quiz ? item.quiz.title : item.file.basename,
    });

    if (item.quiz) {
      const totalPts = item.quiz.questions.reduce((sum, q) => sum + q.points, 0);
      const countLabel =
        item.quiz.questions.length === 1 ? "1 question" : `${item.quiz.questions.length} questions`;
      const metaParts = [countLabel, `${formatNumber(totalPts)} pts`];
      if (item.quiz.timeMin !== null) {
        metaParts.push(`${item.quiz.timeMin} min`);
      }
      topRow.createSpan({ cls: "mse-badge", text: metaParts.join(" · ") });
    } else {
      topRow.createSpan({
        cls: "mse-badge mse-badge-err",
        text: `${item.errors.length} format error${item.errors.length === 1 ? "" : "s"}`,
      });
    }

    const subRow = el.createDiv({ cls: "mse-picker-sub" });
    const folderLabel = item.folder || "/";
    subRow.createSpan({ cls: "mse-muted", text: folderLabel });

    if (item.quiz && item.quiz.tags.length > 0) {
      const tagsWrap = subRow.createSpan({ cls: "mse-picker-tags" });
      for (const tag of item.quiz.tags.slice(0, 4)) {
        tagsWrap.createSpan({ cls: "mse-tag", text: tag });
      }
    }
  }

  onChooseItem(item: QuizFileEntry): void {
    this.onSelect(item);
  }
}

export class SessionPickerModal extends FuzzySuggestModal<SessionFileEntry> {
  private readonly items: readonly SessionFileEntry[];
  private readonly onSelect: (entry: SessionFileEntry) => void;

  constructor(
    app: App,
    items: readonly SessionFileEntry[],
    onSelect: (entry: SessionFileEntry) => void,
  ) {
    super(app);
    this.items = items;
    this.onSelect = onSelect;
    this.setPlaceholder("Choose an in-progress exam session to resume…");
    this.emptyStateText = "No in-progress exam sessions found.";
  }

  getItems(): SessionFileEntry[] {
    return [...this.items];
  }

  getItemText(item: SessionFileEntry): string {
    if (item.session) {
      return `${item.session.quizTitle} ${item.session.sessionId} ${item.session.quizId}`;
    }
    return item.file.path;
  }

  renderSuggestion(match: FuzzyMatch<SessionFileEntry>, el: HTMLElement): void {
    const item = match.item;
    el.addClass("mse-picker-item");

    const topRow = el.createDiv({ cls: "mse-picker-top" });
    topRow.createSpan({
      cls: "mse-picker-title",
      text: item.session ? item.session.quizTitle : item.file.basename,
    });

    if (item.session) {
      const answered = item.session.answers.filter((a) =>
        a.type === "mc"
          ? a.selected.length > 0
          : a.answerText !== null && a.answerText.trim() !== "",
      ).length;
      topRow.createSpan({
        cls: "mse-badge mse-badge-warn",
        text: `${answered} / ${item.session.answers.length} answered`,
      });
    }

    const subRow = el.createDiv({ cls: "mse-picker-sub" });
    subRow.createSpan({ cls: "mse-muted", text: item.file.path });
  }

  onChooseItem(item: SessionFileEntry): void {
    this.onSelect(item);
  }
}
