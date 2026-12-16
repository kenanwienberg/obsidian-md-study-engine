import { type App, Modal } from "obsidian";
import { parseExamDate } from "../formats";

export interface ExamDateModalOptions {
  /** Subject name shown in the description. */
  readonly subjectName: string;
  /** Manual date from the settings, if one is set. */
  readonly overrideDate: string | null;
  /** Date auto-detected from an `exam_date` note in the subject folder, if any. */
  readonly noteDate: { readonly date: string; readonly path: string } | null;
  /** Called with the new override ("YYYY-MM-DD"), or null to clear it. */
  readonly onSubmit: (date: string | null) => void;
}

function fileLabel(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.replace(/\.md$/i, "");
}

/** Set, change or clear a subject's manual exam date. */
export class ExamDateModal extends Modal {
  private readonly options: ExamDateModalOptions;

  constructor(app: App, options: ExamDateModalOptions) {
    super(app);
    this.options = options;
  }

  onOpen(): void {
    const { contentEl } = this;
    const { subjectName, overrideDate, noteDate } = this.options;
    contentEl.empty();
    contentEl.addClass("mse-modal", "mse-exam-date-modal");

    this.titleEl.setText(overrideDate || noteDate ? "Edit exam date" : "Set exam date");

    contentEl.createEl("p", {
      cls: "mse-muted",
      text: `Exam date for ${subjectName}. It drives the countdown on the dashboard and never changes the readiness light.`,
    });

    const field = contentEl.createDiv({ cls: "mse-exam-date-field" });
    const label = field.createEl("label", { text: "Exam date", attr: { for: "mse-exam-date-input" } });
    label.addClass("mse-exam-date-label");
    const input = field.createEl("input", {
      cls: "mse-exam-date-input",
      attr: { type: "date", id: "mse-exam-date-input" },
    });
    input.value = overrideDate ?? noteDate?.date ?? "";

    const hint = contentEl.createEl("p", { cls: "mse-exam-date-hint" });
    if (noteDate) {
      hint.setText(
        overrideDate
          ? `From note "${fileLabel(noteDate.path)}": ${noteDate.date}. Clearing the override uses this date again.`
          : `From note "${fileLabel(noteDate.path)}": ${noteDate.date}. Saving stores a manual override.`,
      );
    } else {
      hint.setText(
        "Tip: add exam_date: YYYY-MM-DD to a note in this module folder to set it automatically.",
      );
    }

    const footer = contentEl.createDiv({ cls: "mse-modal-footer" });
    if (overrideDate) {
      const clearBtn = footer.createEl("button", { text: "Clear override", cls: "mse-exam-date-clear" });
      clearBtn.addEventListener("click", () => this.submit(null));
    }
    const cancelBtn = footer.createEl("button", { text: "Cancel" });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = footer.createEl("button", { text: "Save", cls: "mod-cta" });
    const update = (): void => {
      saveBtn.disabled = parseExamDate(input.value) === null;
    };
    update();
    input.addEventListener("input", update);
    input.addEventListener("change", update);
    const save = (): void => {
      const date = parseExamDate(input.value);
      if (date !== null) this.submit(date);
    };
    saveBtn.addEventListener("click", save);
    input.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        evt.preventDefault();
        save();
      }
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private submit(date: string | null): void {
    this.close();
    this.options.onSubmit(date);
  }
}
