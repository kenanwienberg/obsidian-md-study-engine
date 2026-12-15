import { type MarkdownView, Notice, type TFile } from "obsidian";
import { formatNumber } from "../formats";
import type MdStudyEnginePlugin from "../main";
import { buildFixQuizPrompt } from "../templates/agentFiles";
import { ValidationModal } from "./ValidationModal";

const BANNER_CLASS = "mse-note-banner";

export function clearNoteBanner(view: MarkdownView): void {
  const existing = view.contentEl.querySelector(`.${BANNER_CLASS}`);
  if (existing) {
    existing.remove();
  }
}

export async function renderNoteBanner(
  plugin: MdStudyEnginePlugin,
  view: MarkdownView,
  file: TFile,
): Promise<void> {
  clearNoteBanner(view);

  if (!plugin.settings.showNoteBanner) {
    return;
  }

  const docType = plugin.vaultService.getCachedDocumentType(file);
  if (docType !== "quiz" && docType !== "session") {
    return;
  }

  if (docType === "quiz") {
    const { quiz, errors } = await plugin.vaultService.loadQuizFile(file);
    // Guard against view switching while reading asynchronously
    if (view.file?.path !== file.path) {
      return;
    }

    const banner = createDiv({ cls: BANNER_CLASS });

    if (quiz) {
      const totalPts = quiz.questions.reduce((sum, q) => sum + q.points, 0);
      const qCount = quiz.questions.length;
      const meta = [
        `${qCount} question${qCount === 1 ? "" : "s"}`,
        `${formatNumber(totalPts)} pts`,
        quiz.timeMin !== null ? `${quiz.timeMin} min` : "No time limit",
      ].join(" · ");

      const left = banner.createDiv({ cls: "mse-note-banner-info" });
      left.createSpan({ cls: "mse-badge mse-badge-accent", text: "Quiz" });
      left.createSpan({ cls: "mse-note-banner-title", text: quiz.title });
      left.createSpan({ cls: "mse-muted", text: meta });

      const actions = banner.createDiv({ cls: "mse-btn-row" });

      const startBtn = actions.createEl("button", {
        text: "Start mock exam",
        cls: "mod-cta mse-btn-sm",
      });
      startBtn.addEventListener("click", () => {
        void plugin.startNewExamFromQuizFile(file);
      });
    } else {
      banner.addClass("mse-note-banner-error");
      const left = banner.createDiv({ cls: "mse-note-banner-info" });
      left.createSpan({ cls: "mse-badge mse-badge-err", text: "Invalid quiz" });
      left.createSpan({
        cls: "mse-note-banner-title",
        text: `${errors.length} syntax error${errors.length === 1 ? "" : "s"} found`,
      });
      const firstErr = errors[0];
      if (firstErr) {
        left.createSpan({
          cls: "mse-muted mse-truncate",
          text: `${firstErr.line ? `Line ${firstErr.line}: ` : ""}${firstErr.message}`,
        });
      }

      const actions = banner.createDiv({ cls: "mse-btn-row" });

      const inspectBtn = actions.createEl("button", {
        text: "Inspect errors",
        cls: "mse-btn-sm",
      });
      inspectBtn.addEventListener("click", () => {
        const paths = plugin.vaultService.getStudyPaths();
        new ValidationModal(
          plugin.app,
          "Quiz validation errors",
          [{ filePath: file.path, file, errors }],
          paths.formatFile,
        ).open();
      });

      const copyBtn = actions.createEl("button", {
        text: "Copy fix prompt",
        cls: "mod-cta mse-btn-sm",
      });
      copyBtn.addEventListener("click", async () => {
        const paths = plugin.vaultService.getStudyPaths();
        const prompt = buildFixQuizPrompt(file.path, errors, paths.formatFile);
        await navigator.clipboard.writeText(prompt);
        new Notice("Fix prompt copied to clipboard.");
      });
    }

    view.contentEl.prepend(banner);
    return;
  }

  // docType === "session"
  const { session } = await plugin.vaultService.loadSessionFile(file);
  if (view.file?.path !== file.path || !session) {
    return;
  }

  const banner = createDiv({ cls: BANNER_CLASS });
  const left = banner.createDiv({ cls: "mse-note-banner-info" });

  if (session.status === "in_progress") {
    left.createSpan({ cls: "mse-badge mse-badge-warn", text: "Exam in progress" });
    left.createSpan({ cls: "mse-note-banner-title", text: session.quizTitle });
    const answered = session.answers.filter((a) =>
      a.type === "mc"
        ? a.selected.length > 0
        : a.answerText !== null && a.answerText.trim() !== "",
    ).length;
    left.createSpan({
      cls: "mse-muted",
      text: `${answered} / ${session.answers.length} answered`,
    });

    const actions = banner.createDiv({ cls: "mse-btn-row" });
    const resumeBtn = actions.createEl("button", {
      text: "Resume mock exam",
      cls: "mod-cta mse-btn-sm",
    });
    resumeBtn.addEventListener("click", () => {
      void plugin.openSessionFileInExamView(file);
    });
  } else {
    left.createSpan({ cls: "mse-badge mse-badge-ok", text: "Submitted session" });
    left.createSpan({ cls: "mse-note-banner-title", text: session.quizTitle });

    const actions = banner.createDiv({ cls: "mse-btn-row" });
    const viewBtn = actions.createEl("button", {
      text: "Open results summary",
      cls: "mse-btn-sm",
    });
    viewBtn.addEventListener("click", () => {
      void plugin.openSessionFileInExamView(file);
    });

    const copyBtn = actions.createEl("button", {
      text: "Copy agent grading prompt",
      cls: "mod-cta mse-btn-sm",
    });
    copyBtn.addEventListener("click", async () => {
      await plugin.copyGradingPromptForSession(session.sessionId, file.path);
    });
  }

  view.contentEl.prepend(banner);
}
