import { type App, Component, MarkdownRenderer } from "obsidian";

/** Delay between the last keystroke and re-rendering the preview. */
export const ANSWER_PREVIEW_DELAY_MS = 300;

/**
 * True when an answer contains `$…$` / `$$…$$` math. Only then is a preview shown, so plain-text
 * answers keep the quiet exam layout.
 */
export function containsMath(text: string | null | undefined): boolean {
  if (!text) return false;
  return /\$\$[\s\S]+?\$\$|\$[^$\s](?:[^$\n]*[^$\s])?\$/.test(text);
}

/**
 * Show a rendered Markdown/LaTeX preview below an answer textarea while the student types.
 * The preview appears only while the answer contains math and is rebuilt after a short pause,
 * using its own child component so earlier renders are unloaded instead of piling up.
 */
export function attachAnswerPreview(options: {
  app: App;
  parent: Component;
  textarea: HTMLTextAreaElement;
  container: HTMLElement;
  sourcePath: string;
}): { refresh: () => void } {
  const { app, parent, textarea, container, sourcePath } = options;
  const previewEl = container.createDiv({
    cls: "mse-answer-preview markdown-rendered",
    attr: { "aria-live": "polite", "aria-label": "Preview of your answer" },
  });
  previewEl.hide();

  let child: Component | null = null;
  let timerId: number | null = null;
  let token = 0;

  const render = async (): Promise<void> => {
    const text = textarea.value;
    const current = ++token;
    if (child) {
      parent.removeChild(child);
      child = null;
    }
    previewEl.empty();
    if (!containsMath(text)) {
      previewEl.hide();
      return;
    }
    previewEl.show();
    const next = new Component();
    parent.addChild(next);
    child = next;
    const body = previewEl.createDiv({ cls: "mse-answer-preview-body" });
    await MarkdownRenderer.render(app, text, body, sourcePath, next);
    if (current !== token) body.remove();
  };

  const refresh = (): void => {
    if (timerId !== null) window.clearTimeout(timerId);
    timerId = window.setTimeout(() => {
      timerId = null;
      void render();
    }, ANSWER_PREVIEW_DELAY_MS);
  };

  parent.register(() => {
    if (timerId !== null) window.clearTimeout(timerId);
    timerId = null;
  });
  textarea.addEventListener("input", refresh);
  void render();
  return { refresh };
}
