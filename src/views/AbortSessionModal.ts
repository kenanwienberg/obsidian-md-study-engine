import { type App, Modal } from "obsidian";

/** Confirm aborting an in-progress run: no grading, the session file is deleted. */
export class AbortSessionModal extends Modal {
  private readonly runTitle: string;
  private readonly onConfirm: () => void;

  constructor(app: App, runTitle: string, onConfirm: () => void) {
    super(app);
    this.runTitle = runTitle;
    this.onConfirm = onConfirm;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("mse-modal");

    this.titleEl.setText("Abort this run?");

    contentEl.createEl("p", { text: this.runTitle });
    contentEl.createEl("p", {
      cls: "mse-muted",
      text: "Nothing is graded. The session file is deleted (as set under Files and links → Deleted files), so this run disappears from your in-progress list.",
    });

    const footer = contentEl.createDiv({ cls: "mse-modal-footer" });
    const cancelBtn = footer.createEl("button", { text: "Keep working" });
    cancelBtn.addEventListener("click", () => this.close());

    const abortBtn = footer.createEl("button", { text: "Abort & delete", cls: "mod-warning" });
    abortBtn.addEventListener("click", () => {
      this.close();
      this.onConfirm();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
