import { Notice } from "obsidian";

export interface UnsavedAnswersActions {
  /** Write the answers over the session note; resolves to true when the note was written. */
  readonly overwrite: () => Promise<boolean>;
  /** Copy the answers (the whole session as Markdown) to the clipboard. */
  readonly copy: () => Promise<void>;
}

/**
 * Sticky notice shown when an exam tab closes with answers that autosave refused to write
 * because the session note was changed elsewhere. It stays until the user picks an action or
 * dismisses it, so the answers are not dropped silently.
 */
export function showUnsavedAnswersNotice(
  quizTitle: string,
  actions: UnsavedAnswersActions,
): Notice {
  const wrap = createDiv();
  wrap.createEl("strong", { text: `Unsaved answers: ${quizTitle}` });
  wrap.createEl("p", {
    text:
      "The exam tab was closed, but your latest answers were not saved because the session note " +
      "was changed outside the exam view (for example by sync, an agent or the Markdown editor).",
  });
  const row = wrap.createDiv({ cls: "mse-btn-row" });
  const overwriteBtn = row.createEl("button", {
    text: "Overwrite note with my answers",
    cls: "mod-cta",
  });
  const copyBtn = row.createEl("button", { text: "Copy answers" });

  const fragment = createFragment();
  fragment.append(wrap);
  const notice = new Notice(fragment, 0);

  overwriteBtn.addEventListener("click", (evt) => {
    evt.stopPropagation();
    void actions.overwrite().then((saved) => {
      if (saved) {
        notice.hide();
        new Notice("Your answers were written to the session note.");
      }
    });
  });
  copyBtn.addEventListener("click", (evt) => {
    evt.stopPropagation();
    void actions.copy().then(() => {
      new Notice("Answers copied to the clipboard.");
    });
  });
  return notice;
}
