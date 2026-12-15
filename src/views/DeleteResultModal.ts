import { type App, Modal } from "obsidian";

/** Confirm deleting a submitted result (session note and, if present, its review note). */
export class DeleteResultModal extends Modal {
  private readonly runTitle: string;
  private readonly hasReview: boolean;
  private readonly onConfirm: () => void;

  constructor(app: App, runTitle: string, hasReview: boolean, onConfirm: () => void) {
    super(app);
    this.runTitle = runTitle;
    this.hasReview = hasReview;
    this.onConfirm = onConfirm;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("mse-modal");

    this.titleEl.setText("Delete this result?");

    contentEl.createEl("p", { text: this.runTitle });
    contentEl.createEl("p", {
      cls: "mse-muted",
      text:
        (this.hasReview
          ? "The session note and its review note are deleted"
          : "The session note is deleted") +
        " (as set under Files and links → Deleted files). Its questions no longer count as practiced or as mistakes to repeat. To only hide it from the list, archive it instead.",
    });

    const footer = contentEl.createDiv({ cls: "mse-modal-footer" });
    const cancelBtn = footer.createEl("button", { text: "Cancel" });
    cancelBtn.addEventListener("click", () => this.close());

    const deleteBtn = footer.createEl("button", { text: "Delete", cls: "mod-warning" });
    deleteBtn.addEventListener("click", () => {
      this.close();
      this.onConfirm();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
