import { type App, Modal } from "obsidian";

export interface ConfirmSubmitInfo {
  readonly totalCount: number;
  readonly answeredCount: number;
  readonly unansweredNumbers: readonly number[];
  readonly elapsedSeconds: number;
  readonly overtimeSeconds: number;
  /** File name of the filled-in handwritten PDF, if one was found next to the session. */
  readonly handwrittenPdfName?: string | null;
}

export class ConfirmSubmitModal extends Modal {
  private readonly info: ConfirmSubmitInfo;
  private readonly onConfirm: () => void;

  constructor(app: App, info: ConfirmSubmitInfo, onConfirm: () => void) {
    super(app);
    this.info = info;
    this.onConfirm = onConfirm;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("mse-modal");

    this.titleEl.setText("Submit mock exam?");

    const summary = contentEl.createDiv({ cls: "mse-confirm-summary" });
    summary.createEl("p", {
      text: `You have answered ${this.info.answeredCount} of ${this.info.totalCount} questions.`,
    });

    if (this.info.handwrittenPdfName) {
      contentEl.createEl("p", {
        text: `Free-text and flashcard answers you did not type are graded from ${this.info.handwrittenPdfName}.`,
      });
    }

    if (this.info.unansweredNumbers.length > 0) {
      const warn = contentEl.createDiv({ cls: "mse-alert mse-alert-warn" });
      const label =
        this.info.unansweredNumbers.length === 1
          ? "1 unanswered question"
          : `${this.info.unansweredNumbers.length} unanswered questions`;
      warn.createEl("strong", { text: `${label}: ` });
      warn.createSpan({
        text: this.info.unansweredNumbers.map((n) => `#${n}`).join(", "),
      });
    }

    const elapsedMin = Math.floor(this.info.elapsedSeconds / 60);
    const elapsedSec = this.info.elapsedSeconds % 60;
    const timeNote =
      this.info.overtimeSeconds > 0
        ? `Elapsed time: ${elapsedMin} min ${elapsedSec} s (overtime: ${this.info.overtimeSeconds} s).`
        : `Elapsed time: ${elapsedMin} min ${elapsedSec} s.`;
    contentEl.createEl("p", { cls: "mse-muted", text: timeNote });

    contentEl.createEl("p", {
      cls: "mse-muted",
      text: "Submitting auto-grades all multiple-choice questions, writes the final session Markdown report, and reveals reference solutions.",
    });

    const footer = contentEl.createDiv({ cls: "mse-modal-footer" });
    const cancelBtn = footer.createEl("button", { text: "Keep working" });
    cancelBtn.addEventListener("click", () => this.close());

    const submitBtn = footer.createEl("button", { text: "Submit exam", cls: "mod-cta" });
    submitBtn.addEventListener("click", () => {
      this.close();
      this.onConfirm();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
