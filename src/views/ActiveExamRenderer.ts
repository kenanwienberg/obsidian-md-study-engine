import { type App, type Component, MarkdownRenderer, Platform, setIcon, type TFile } from "obsidian";
import {
  type Answer,
  type ReportedQuestion,
  type Session,
  type SourceQuestionDrift,
  formatNumber,
  formatSourceDriftList,
  isAnswered,
} from "../formats";
import { attachAnswerPreview } from "./answerPreview";
import {
  type ExamProgress,
  type QuestionDisplayContext,
  formatClock,
} from "./examViewTypes";

export interface ActiveExamRenderParams {
  readonly session: Session;
  readonly sessionFilePath: string | null;
  readonly sessionFolderPath: string;
  readonly sourcePath: string;
  readonly questionContexts: readonly QuestionDisplayContext[];
  readonly driftedQuestions: readonly SourceQuestionDrift[];
  readonly elapsedSeconds: number;
  readonly enableMcNumberShortcuts: boolean;
  readonly hasWorksheetNote: boolean;
  readonly findHandwrittenPdf: () => TFile | null;
  readonly findReport: (questionId: string) => ReportedQuestion | undefined;
  readonly getProgress: () => ExamProgress;
}

export interface ActiveExamCallbacks {
  readonly onAbort: () => void;
  readonly onSave: () => void;
  readonly onSubmit: () => void;
  readonly onCreateWorksheet: () => Promise<void>;
  readonly onOpenHandwrittenPdf: (pdf: TFile) => void;
  readonly onMcSelectionChange: (answer: Answer, selectedLetters: string[]) => void;
  readonly onMcGuessedChange: (answer: Answer, guessed: boolean) => void;
  readonly onTextAnswerChange: (answer: Answer, rawText: string) => void;
  readonly onReportChange: (questionId: string, reason: string, commentRaw: string) => void;
}

/** A text answer field inside the exam questions (free-text textarea or single-line input). */
function isAnswerField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement) || !target.closest(".mse-exam-container")) return false;
  return (
    target.tagName === "TEXTAREA" ||
    (target.tagName === "INPUT" && (target as HTMLInputElement).type === "text")
  );
}

/** Phone layout: Obsidian mobile on a phone, or desktop with app.emulateMobile(true) in a narrow window. */
export function isPhoneLayout(el: HTMLElement): boolean {
  return Platform.isPhone || el.ownerDocument.body.classList.contains("is-phone");
}

/** Renders the in-progress exam UI (strictly spoiler-free) and manages live DOM updates. */
export class ActiveExamRenderer {
  private readonly app: App;

  private activeQuestionIndex = 0;
  private questionCount = 0;
  private navButtons: HTMLButtonElement[] = [];
  private questionSections: HTMLElement[] = [];
  private mcOptionInputs: Map<number, HTMLInputElement[]> = new Map();

  // Live header & handwriting status elements
  private examHeaderEl: HTMLElement | null = null;
  private timerEl: HTMLElement | null = null;
  private overtimeBannerEl: HTMLElement | null = null;
  private handwritingStatusEl: HTMLElement | null = null;
  private progressCounterEl: HTMLElement | null = null;
  private progressFillEl: HTMLElement | null = null;
  private saveStatusEl: HTMLElement | null = null;

  constructor(app: App) {
    this.app = app;
  }

  async render(
    containerEl: HTMLElement,
    params: ActiveExamRenderParams,
    callbacks: ActiveExamCallbacks,
    renderComp: Component,
    isStale: () => boolean,
  ): Promise<void> {
    const { session, questionContexts, sourcePath } = params;
    containerEl.empty();
    this.navButtons = [];
    this.questionSections = [];
    this.mcOptionInputs = new Map();
    this.questionCount = questionContexts.length;

    const root = containerEl.createDiv({ cls: "mse-exam-root" });
    // Phones get a compact exam layout (styles.css, "Phone exam layout"); desktop and tablets are unchanged.
    root.toggleClass("mse-is-phone", isPhoneLayout(containerEl));
    // While an answer field has focus the phone keyboard takes half the screen: styles.css then hides
    // the question navigator. A class instead of a CSS :has() selector keeps style recalculation cheap.
    root.addEventListener("focusin", (evt) => {
      root.toggleClass("mse-is-typing", isAnswerField(evt.target));
    });
    root.addEventListener("focusout", (evt) => {
      root.toggleClass("mse-is-typing", isAnswerField(evt.relatedTarget));
    });

    // Sticky responsive top header (no side-panel overlap on narrow panes or mobile)
    const header = root.createDiv({ cls: "mse-exam-header" });
    this.examHeaderEl = header;
    const headerTop = header.createDiv({ cls: "mse-exam-header-top" });

    const titleWrap = headerTop.createDiv({ cls: "mse-exam-header-title-wrap" });
    titleWrap.createDiv({ cls: "mse-exam-title", text: session.quizTitle });
    this.progressCounterEl = titleWrap.createDiv({ cls: "mse-muted mse-exam-subtitle" });

    const controls = headerTop.createDiv({ cls: "mse-exam-header-controls" });
    this.timerEl = controls.createDiv({ cls: "mse-timer-pill" });
    this.saveStatusEl = controls.createSpan({ cls: "mse-save-status", text: "Saved" });

    const abortBtn = controls.createEl("button", {
      cls: "mse-btn-sm mse-abort-btn",
      attr: {
        type: "button",
        title: "Abort without grading (deletes this session)",
        "aria-label": "Abort exam",
      },
    });
    setIcon(abortBtn, "x");
    abortBtn.addEventListener("click", callbacks.onAbort);

    const saveBtn = controls.createEl("button", {
      text: "Save",
      cls: "mse-btn-sm mse-btn-ghost mse-save-btn",
      attr: { type: "button", title: "Save now (Cmd/Ctrl+S)" },
    });
    saveBtn.addEventListener("click", callbacks.onSave);

    const submitBtn = controls.createEl("button", {
      text: "Submit exam",
      cls: "mod-cta mse-btn-sm",
    });
    submitBtn.addEventListener("click", callbacks.onSubmit);

    const progressTrack = header.createDiv({ cls: "mse-progress-track" });
    this.progressFillEl = progressTrack.createDiv({ cls: "mse-progress-fill" });

    // Compact question navigator pill bar
    const navStrip = header.createDiv({
      cls: "mse-question-nav",
      attr: { role: "navigation", "aria-label": "Question navigator" },
    });

    for (const ctx of questionContexts) {
      const pill = navStrip.createEl("button", {
        cls: "mse-nav-pill",
        text: String(ctx.num),
        attr: {
          type: "button",
          title: `Jump to question ${ctx.num} (${ctx.answer.questionId})`,
        },
      });
      pill.addEventListener("click", () => {
        this.setActiveQuestion(ctx.index);
        const reduceMotion =
          typeof window !== "undefined" &&
          window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        this.questionSections[ctx.index]?.scrollIntoView({
          behavior: reduceMotion ? "auto" : "smooth",
          block: "start",
        });
      });
      this.navButtons.push(pill);
    }

    // Main exam scroll body
    const body = root.createDiv({ cls: "mse-exam-container" });

    this.overtimeBannerEl = body.createDiv({
      cls: "mse-alert mse-alert-warn mse-overtime-banner",
    });
    this.overtimeBannerEl.createEl("strong", { text: "Time limit exceeded. " });
    this.overtimeBannerEl.createSpan({
      text: "You can keep working and submit anytime — overtime is recorded in the session file.",
    });
    this.overtimeBannerEl.toggleClass("mse-hidden", !(session.overtimeS && session.overtimeS > 0));

    const driftedIds = new Set(params.driftedQuestions.map((d) => d.questionId));
    if (params.driftedQuestions.length > 0) {
      const driftBanner = body.createDiv({
        cls: "mse-alert mse-alert-warn mse-drift-banner",
      });
      driftBanner.createEl("strong", { text: "Source quiz edited mid-session. " });
      driftBanner.createSpan({
        text: `${params.driftedQuestions.length} question${params.driftedQuestions.length === 1 ? "" : "s"} changed in the source quiz since this session started (${formatSourceDriftList(params.driftedQuestions)}). Grading when you submit may be affected.`,
      });
    }

    this.renderHandwritingPanel(body, params, callbacks);

    // Build each question card (NEVER renders solutionMd, rubricMd, explanationMd, reference, or answer.correct!)
    for (const ctx of questionContexts) {
      if (isStale()) {
        return;
      }
      const { answer } = ctx;
      const card = body.createEl("section", {
        cls: "mse-question-card",
        attr: { "data-question-index": String(ctx.index) },
      });
      card.addEventListener("pointerdown", () => this.setActiveQuestion(ctx.index));
      card.addEventListener("focusin", () => this.setActiveQuestion(ctx.index));
      this.questionSections.push(card);

      // Card header
      const cardHeader = card.createDiv({ cls: "mse-question-header" });
      const leftMeta = cardHeader.createDiv({ cls: "mse-question-meta-left" });
      leftMeta.createSpan({ cls: "mse-question-num", text: `Question ${ctx.num}` });
      leftMeta.createSpan({
        cls: "mse-badge",
        text:
          answer.type === "mc"
            ? "Multiple Choice"
            : answer.type === "free"
              ? "Free-text"
              : "Flashcard",
      });
      if (answer.type === "mc" && ctx.isMulti) {
        leftMeta.createSpan({
          cls: "mse-badge mse-badge-accent",
          text: "Multiple answers correct",
        });
      }
      if (driftedIds.has(answer.questionId)) {
        leftMeta.createSpan({
          cls: "mse-badge mse-badge-warn",
          text: "Source edited",
          attr: {
            title: "This question was edited in the source quiz after this session started.",
          },
        });
      }

      const rightMeta = cardHeader.createDiv({ cls: "mse-question-meta-right mse-muted" });
      rightMeta.createSpan({ text: `${formatNumber(answer.maxPoints)} pts` });
      rightMeta.createSpan({ cls: "mse-question-id-sep", text: " · " });
      rightMeta.createEl("code", { cls: "mse-question-id", text: answer.questionId });

      // Question Markdown body (rendered natively via Obsidian's MarkdownRenderer)
      const promptEl = card.createDiv({ cls: "mse-md-body markdown-rendered" });
      await MarkdownRenderer.render(this.app, ctx.promptMd, promptEl, sourcePath, renderComp);

      // Answer input controls
      if (answer.type === "mc") {
        const optionsGroup = card.createDiv({
          cls: "mse-mc-options",
          attr: { role: "group", "aria-label": `Options for question ${ctx.num}` },
        });
        const inputsForQuestion: HTMLInputElement[] = [];

        for (let optPos = 0; optPos < ctx.displayedOptions.length; optPos++) {
          const opt = ctx.displayedOptions[optPos]!;
          const label = optionsGroup.createEl("label", { cls: "mse-mc-option" });
          const input = label.createEl("input", {
            attr: {
              type: ctx.allowMultiple ? "checkbox" : "radio",
              name: `mse-mc-${answer.answerId}`,
              value: opt.letter,
            },
          });
          input.checked = answer.selected.includes(opt.letter);
          label.toggleClass("is-selected", input.checked);

          input.addEventListener("change", () => {
            const selected = this.collectSelectedOptions(optionsGroup);
            callbacks.onMcSelectionChange(answer, selected);
            this.updateProgressUI(session, params.getProgress());
          });
          inputsForQuestion.push(input);

          if (params.enableMcNumberShortcuts && optPos < 9) {
            label.createSpan({ cls: "mse-keycap", text: String(optPos + 1) });
          }

          const optTextEl = label.createDiv({ cls: "mse-mc-option-text" });
          await MarkdownRenderer.render(this.app, opt.text, optTextEl, sourcePath, renderComp);
        }

        this.mcOptionInputs.set(ctx.index, inputsForQuestion);

        // Optional "Guessed / unsure" toggle
        const guessedWrap = card.createDiv({ cls: "mse-guessed-row" });
        const guessedLabel = guessedWrap.createEl("label", { cls: "mse-chip-toggle" });
        const guessedInput = guessedLabel.createEl("input", { attr: { type: "checkbox" } });
        guessedInput.checked = answer.guessed;
        guessedInput.addEventListener("change", () => {
          callbacks.onMcGuessedChange(answer, guessedInput.checked);
        });
        guessedLabel.createSpan({ text: "Guessed / unsure" });
      } else {
        if (answer.type === "card") {
          card.createEl("p", {
            cls: "mse-muted mse-card-hint",
            text: "Answer this flashcard in your own words — the reference solution stays hidden until you submit.",
          });
        }

        const textarea = card.createEl("textarea", {
          cls: "mse-answer-textarea",
          attr: {
            rows: answer.type === "free" ? "7" : "4",
            placeholder:
              answer.type === "card"
                ? "Explain in your own words…"
                : "Write your structured answer…",
            "aria-label": `Answer to question ${ctx.num}`,
          },
        });
        textarea.value = answer.answerText ?? "";
        textarea.addEventListener("input", () => {
          callbacks.onTextAnswerChange(answer, textarea.value);
          this.updateProgressUI(session, params.getProgress());
        });
        attachAnswerPreview({
          app: this.app,
          parent: renderComp,
          textarea,
          container: card,
          sourcePath,
        });
      }

      // Optional per-question "Report question" disclosure
      const existingReport = params.findReport(answer.questionId);
      const reportDetails = card.createEl("details", { cls: "mse-report-details" });
      if (existingReport) {
        reportDetails.open = true;
      }
      reportDetails.createEl("summary", { text: "Report question (unclear / wrong solution)" });

      const reportGrid = reportDetails.createDiv({ cls: "mse-report-grid" });
      const reasonSelect = reportGrid.createEl("select", {
        cls: "dropdown",
        attr: { "aria-label": "Report reason" },
      });
      const reasons: Array<[string, string]> = [
        ["unclear", "Unclear wording"],
        ["wrong-solution", "Wrong answer / solution"],
        ["other", "Other issue"],
      ];
      for (const [val, labelText] of reasons) {
        reasonSelect.createEl("option", { value: val, text: labelText });
      }
      reasonSelect.value = existingReport?.reason ?? "unclear";

      const commentInput = reportGrid.createEl("input", {
        attr: {
          type: "text",
          placeholder: "Short note for your AI agent (leave empty to clear)…",
        },
        cls: "mse-report-input",
      });
      commentInput.value = existingReport?.comment ?? "";

      const syncReport = (): void => {
        callbacks.onReportChange(answer.questionId, reasonSelect.value, commentInput.value);
        this.updateProgressUI(session, params.getProgress());
      };
      reasonSelect.addEventListener("change", syncReport);
      commentInput.addEventListener("input", syncReport);
    }

    // Bottom submission bar
    const bottomBar = body.createDiv({ cls: "mse-bottom-bar" });
    bottomBar.createSpan({
      cls: "mse-muted",
      text: `Autosaving directly to ${params.sessionFilePath ?? "vault"}`,
    });
    const bottomActions = bottomBar.createDiv({ cls: "mse-btn-row" });

    const bottomSaveBtn = bottomActions.createEl("button", { text: "Save now" });
    bottomSaveBtn.addEventListener("click", callbacks.onSave);

    const bottomSubmitBtn = bottomActions.createEl("button", {
      text: "Submit exam",
      cls: "mod-cta",
    });
    bottomSubmitBtn.addEventListener("click", callbacks.onSubmit);

    this.setActiveQuestion(0);
    this.updateProgressUI(session, params.getProgress());
    this.updateTimerUI(session, params.elapsedSeconds);
  }

  /** "Write by hand": worksheet PDF button and whether the filled-in PDF has arrived. */
  private renderHandwritingPanel(
    body: HTMLElement,
    params: ActiveExamRenderParams,
    callbacks: ActiveExamCallbacks,
  ): void {
    const details = body.createEl("details", { cls: "mse-handwriting" });
    details.createEl("summary", { text: "Write by hand (PDF worksheet)" });
    details.createEl("p", {
      cls: "mse-muted",
      text: "Print this exam as a worksheet with answer boxes, write on paper or a tablet, then export the filled-in PDF into this session's folder with a file name that starts with the session ID. On submit, every free-text and flashcard answer you did not type is linked to that PDF, and the grading prompt tells your agent to read it.",
    });
    const row = details.createDiv({ cls: "mse-btn-row" });
    const btn = row.createEl("button", {
      cls: "mse-btn-sm mse-btn-with-icon",
      attr: { type: "button", title: "Write a worksheet note and open Obsidian's Export to PDF" },
    });
    setIcon(btn.createSpan({ cls: "mse-btn-icon" }), "printer");
    btn.createSpan({ text: "Create worksheet PDF" });
    btn.addEventListener("click", () => {
      btn.disabled = true;
      void callbacks.onCreateWorksheet().finally(() => {
        btn.disabled = false;
      });
    });
    this.handwritingStatusEl = details.createDiv({ cls: "mse-handwriting-status" });
    const pdf = params.findHandwrittenPdf();
    this.updateHandwritingStatus(
      pdf,
      params.session.sessionId,
      params.sessionFolderPath,
      callbacks.onOpenHandwrittenPdf,
    );
    details.open = params.hasWorksheetNote || pdf !== null;
  }

  updateHandwritingStatus(
    pdf: TFile | null,
    sessionId: string,
    sessionFolderPath: string,
    onOpenPdf: (pdf: TFile) => void,
  ): void {
    const el = this.handwritingStatusEl;
    if (!el) return;
    el.empty();
    if (pdf) {
      el.addClass("is-found");
      el.createSpan({ text: "Filled-in PDF found: " });
      const link = el.createEl("a", { text: pdf.name, href: "#" });
      link.addEventListener("click", (evt) => {
        evt.preventDefault();
        onOpenPdf(pdf);
      });
      el.createSpan({
        text: ". It is linked to your unanswered free-text and flashcard questions when you submit.",
      });
      return;
    }
    el.removeClass("is-found");
    el.createSpan({ text: "No filled-in PDF yet. Save it to " });
    el.createEl("code", {
      text: sessionFolderPath === "/" || sessionFolderPath === "" ? "(vault root)" : sessionFolderPath,
    });
    el.createSpan({ text: " as " });
    el.createEl("code", { text: `${sessionId}….pdf` });
    el.createSpan({ text: "." });
  }

  private collectSelectedOptions(optionsGroup: HTMLElement): string[] {
    const inputs = optionsGroup.querySelectorAll<HTMLInputElement>("input[value]");
    const selected: string[] = [];

    inputs.forEach((input) => {
      const parentLabel = input.closest(".mse-mc-option");
      if (parentLabel) {
        parentLabel.toggleClass("is-selected", input.checked);
      }
      if (input.checked) {
        selected.push(input.value);
      }
    });
    return selected;
  }

  setActiveQuestion(index: number): void {
    if (index < 0 || index >= this.questionCount) {
      return;
    }
    this.activeQuestionIndex = index;
    this.navButtons.forEach((btn, i) => {
      const active = i === index;
      btn.toggleClass("is-active", active);
      if (active) {
        btn.setAttribute("aria-current", "step");
      } else {
        btn.removeAttribute("aria-current");
      }
    });
    this.questionSections.forEach((section, i) => {
      section.toggleClass("is-active", i === index);
    });
  }

  updateProgressUI(session: Session, progress: ExamProgress): void {
    session.answers.forEach((answer, idx) => {
      const pill = this.navButtons[idx];
      if (pill) {
        pill.toggleClass("is-answered", isAnswered(answer));
        pill.toggleClass("is-reported", progress.reportedIds.has(answer.questionId));
      }
    });

    if (this.progressCounterEl) {
      const timeMeta =
        session.timeMin !== null ? `Time limit: ${session.timeMin} min` : "No time limit";
      this.progressCounterEl.setText(
        `${progress.answered} / ${progress.total} answered · ${timeMeta}`,
      );
    }

    if (this.progressFillEl) {
      this.progressFillEl.setCssProps({ "--mse-progress": `${progress.percent}%` });
    }
  }

  updateTimerUI(session: Session, elapsedSeconds: number): void {
    if (!this.timerEl) {
      return;
    }
    if (session.timeMin !== null) {
      const limitS = session.timeMin * 60;
      const remaining = limitS - elapsedSeconds;
      if (remaining >= 0) {
        this.timerEl.setText(formatClock(remaining));
        const warnThreshold = Math.min(300, Math.floor(limitS * 0.2));
        this.timerEl.toggleClass("is-warning", remaining <= warnThreshold);
        this.timerEl.removeClass("is-overtime");
      } else {
        const overtime = -remaining;
        this.timerEl.setText(`+${formatClock(overtime)} overtime`);
        this.timerEl.removeClass("is-warning");
        this.timerEl.addClass("is-overtime");
        this.overtimeBannerEl?.removeClass("mse-hidden");
      }
    } else {
      this.timerEl.setText(formatClock(elapsedSeconds));
      this.timerEl.removeClass("is-warning");
      this.timerEl.removeClass("is-overtime");
    }
  }

  setSaveStatus(text: string): void {
    if (this.saveStatusEl) {
      this.saveStatusEl.setText(text);
    }
    // On phones the Save button is only shown when autosave could not write the note.
    this.examHeaderEl?.toggleClass(
      "has-save-problem",
      text === "Save failed" || text.startsWith("Not saved"),
    );
  }

  triggerMcShortcut(optionIndex: number): boolean {
    const inputs = this.mcOptionInputs.get(this.activeQuestionIndex);
    if (inputs && optionIndex >= 0 && optionIndex < inputs.length) {
      inputs[optionIndex]!.click();
      return true;
    }
    return false;
  }
}
