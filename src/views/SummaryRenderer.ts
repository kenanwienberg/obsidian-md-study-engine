import { type App, type Component, MarkdownRenderer } from "obsidian";
import {
  type Answer,
  type FormatError,
  type Review,
  type ReviewEntry,
  type Session,
  type SourceQuestionDrift,
  computeSessionScore,
  formatErrorToString,
  formatNumber,
  formatReviewNotice,
  formatSessionScore,
  formatSourceDriftList,
  gradingKind,
  handwrittenPdfOfAnswer,
} from "../formats";
import { weakQuestionIdsOfSession } from "../anki/ankiMistakes";
import { type QuestionDisplayContext, summaryScoreBadgeClass } from "./examViewTypes";

export interface SummaryRenderParams {
  readonly session: Session;
  readonly sessionFilePath: string | null;
  readonly review: Review | null;
  readonly reviewFilePath: string | null;
  readonly reviewParseErrors: readonly FormatError[];
  readonly hasQuizFile: boolean;
  readonly sourcePath: string;
  readonly questionContexts: readonly QuestionDisplayContext[];
  readonly driftedQuestions: readonly SourceQuestionDrift[];
  readonly isAnkiAvailable: boolean;
}

export interface SummaryCallbacks {
  readonly onCopyGradingPrompt: () => void;
  readonly onOpenSessionFile: () => void;
  readonly onOpenReviewFile: () => void;
  readonly onOpenReviewAtLine: (line: number) => void;
  readonly onCopyRegradePrompt: (answerId: string) => void;
  readonly onRetakeQuiz: () => void;
  readonly onPushMistakesToAnki: () => Promise<void>;
}

/** Renders the read-only post-submit exam results, MC diffs, solutions, and AI review feedback. */
export class SummaryRenderer {
  private readonly app: App;

  constructor(app: App) {
    this.app = app;
  }

  async render(
    containerEl: HTMLElement,
    params: SummaryRenderParams,
    callbacks: SummaryCallbacks,
    renderComp: Component,
    isStale: () => boolean,
  ): Promise<void> {
    const { session, review, questionContexts, sourcePath } = params;
    containerEl.empty();

    const container = containerEl.createDiv({ cls: "mse-exam-container mse-summary-root" });

    const score = computeSessionScore(session, review);
    const mcAnswers = session.answers.filter((a) => gradingKind(a, session.mode) === "mc");
    const needsAgentGrading = score.pendingAnswerIds.length > 0;

    // Header & status badge
    const header = container.createDiv({ cls: "mse-summary-header" });
    header.createEl("h1", { cls: "mse-summary-title", text: session.quizTitle });

    header.createSpan({
      cls: score.isFullyGraded
        ? summaryScoreBadgeClass(score.percent)
        : "mse-badge mse-badge-warn mse-badge-lg",
      text: formatSessionScore(score, !!review, "MC Score"),
    });

    // Properties panel
    const props = container.createDiv({ cls: "mse-props-panel" });

    const addPropRow = (label: string, buildVal: (el: HTMLElement) => void): void => {
      const row = props.createDiv({ cls: "mse-props-row" });
      row.createSpan({ cls: "mse-props-key", text: label });
      const val = row.createDiv({ cls: "mse-props-val" });
      buildVal(val);
    };

    addPropRow("Session file", (el) => {
      el.createEl("code", { text: params.sessionFilePath ?? session.sessionId });
    });

    if (review && params.reviewFilePath) {
      addPropRow("Review", (el) => {
        el.createEl("strong", { text: review.reviewedBy ?? "AI Agent" });
        el.createSpan({ cls: "mse-muted", text: ` · ${review.date} · ` });
        el.createEl("code", { text: params.reviewFilePath! });
      });
    }

    addPropRow("Submitted", (el) => {
      const stamp = (session.submittedAt ?? session.startedAt).slice(0, 16).replace("T", " ");
      el.createSpan({ text: stamp });
      if (session.durationS !== null) {
        const mins = Math.floor(session.durationS / 60);
        const secs = session.durationS % 60;
        el.createSpan({ cls: "mse-muted", text: ` · Duration: ${mins} min ${secs} s` });
      }
      if (session.overtimeS !== null && session.overtimeS > 0) {
        el.createSpan({ cls: "mse-muted", text: " · " });
        el.createSpan({
          cls: "mse-badge mse-badge-err",
          text: `Overtime +${session.overtimeS} s`,
        });
      }
    });

    if (mcAnswers.length > 0) {
      const mcEarned = mcAnswers
        .filter((a) => a.result === "correct")
        .reduce((sum, a) => sum + a.maxPoints, 0);
      const mcMax = mcAnswers.reduce((sum, a) => sum + a.maxPoints, 0);
      addPropRow("Multiple choice", (el) => {
        el.createEl("strong", {
          text: `${score.mcCorrect} / ${score.mcTotal} correct (${formatNumber(mcEarned)} / ${formatNumber(mcMax)} pts)`,
        });
        el.createSpan({ cls: "mse-muted", text: " · auto-graded" });
      });
    }

    if (score.unresolvedMcIds.length) {
      addPropRow("Unresolved MC", (el) => {
        el.createSpan({ text: "Check the source quiz. These questions have no recorded result." });
      });
    }
    if (score.openTotalCount > 0) {
      addPropRow("Open answers", (el) => {
        el.createSpan({
          text: `${score.openGradedCount} / ${score.openTotalCount} graded by ${review?.reviewedBy ?? "AI Agent"}`,
        });
      });
    }

    // Review parse errors (e.g. broken frontmatter in reviews/<id>.md)
    if (params.reviewParseErrors.length > 0 && params.reviewFilePath) {
      const errBox = container.createDiv({ cls: "mse-alert mse-alert-err" });
      errBox.createEl("strong", {
        text: `Could not parse review file (${params.reviewFilePath}):`,
      });
      const ul = errBox.createEl("ul", { cls: "mse-notice-ul" });
      for (const err of params.reviewParseErrors) {
        ul.createEl("li", { text: formatErrorToString(err) });
      }
    }

    // Source-quiz drift warning if questions were edited while the session was in progress
    const driftedIds = new Set(params.driftedQuestions.map((d) => d.questionId));
    if (params.driftedQuestions.length > 0) {
      const driftBox = container.createDiv({ cls: "mse-alert mse-alert-warn mse-drift-banner" });
      driftBox.createEl("strong", { text: "Source quiz edited during this session. " });
      driftBox.createSpan({
        text: `${params.driftedQuestions.length} question${params.driftedQuestions.length === 1 ? "" : "s"} changed in the source quiz while this exam was in progress (${formatSourceDriftList(params.driftedQuestions)}). Grading for affected questions may not match the version you answered.`,
      });
    }

    // Fault-tolerant review notices (e.g. skipped entry with invalid points)
    if (review && review.notices.length > 0) {
      const warnBox = container.createDiv({ cls: "mse-alert mse-alert-warn" });
      warnBox.createEl("strong", {
        text: `Review notices (${review.notices.length}):`,
      });
      const ul = warnBox.createEl("ul", { cls: "mse-notice-ul" });
      for (const notice of review.notices) {
        ul.createEl("li", { text: formatReviewNotice(notice) });
      }
    }

    // Action Bar / Agent Handoff Box
    if (!review) {
      const handoff = container.createDiv({ cls: "mse-alert mse-alert-info mse-handoff-box" });
      handoff.createEl("strong", {
        text: needsAgentGrading
          ? "Next step: Grade with your AI agent"
          : "Session saved as Markdown",
      });
      handoff.createEl("p", {
        text: needsAgentGrading
          ? "Copy the ready-to-paste grading prompt below and send it to Claude Code, Cowork, Antigravity, Codex, or Cursor. This view updates automatically as soon as your agent writes the review file."
          : "No answers need agent grading. You can still request feedback on this session.",
      });

      const handoffBtns = handoff.createDiv({ cls: "mse-btn-row" });

      const copyPromptBtn = handoffBtns.createEl("button", {
        text: "Copy agent grading prompt",
        cls: "mod-cta",
      });
      copyPromptBtn.addEventListener("click", callbacks.onCopyGradingPrompt);

      if (params.sessionFilePath) {
        const openSessionBtn = handoffBtns.createEl("button", { text: "Open session note" });
        openSessionBtn.addEventListener("click", callbacks.onOpenSessionFile);
      }

      if (params.hasQuizFile) {
        const retakeBtn = handoffBtns.createEl("button", { text: "Start new attempt" });
        retakeBtn.addEventListener("click", callbacks.onRetakeQuiz);
      }
    } else {
      const actionBar = container.createDiv({ cls: "mse-review-action-bar mse-btn-row" });
      if (params.reviewFilePath) {
        const openReviewBtn = actionBar.createEl("button", {
          text: "Open review note",
          cls: "mod-cta mse-btn-sm",
        });
        openReviewBtn.addEventListener("click", callbacks.onOpenReviewFile);
      }
      if (params.sessionFilePath) {
        const openSessionBtn = actionBar.createEl("button", {
          text: "Open session note",
          cls: "mse-btn-sm",
        });
        openSessionBtn.addEventListener("click", callbacks.onOpenSessionFile);
      }
      const copyPromptBtn = actionBar.createEl("button", {
        text: "Copy grading prompt",
        cls: "mse-btn-sm",
      });
      copyPromptBtn.addEventListener("click", callbacks.onCopyGradingPrompt);
      if (params.hasQuizFile) {
        const retakeBtn = actionBar.createEl("button", {
          text: "Start new attempt",
          cls: "mse-btn-sm",
        });
        retakeBtn.addEventListener("click", callbacks.onRetakeQuiz);
      }
    }

    this.renderAnkiMistakesButton(container, params, callbacks);

    const reviewSourcePath = params.reviewFilePath ?? sourcePath;

    // Overall Assessment & Recommendations from Review
    if (review?.overallMd) {
      const overallBox = container.createDiv({ cls: "mse-review-panel" });
      const head = overallBox.createDiv({ cls: "mse-review-panel-head" });
      head.createEl("h2", {
        cls: "mse-review-panel-title",
        text: `Overall assessment (${review.reviewedBy ?? "AI Agent"}, ${review.date})`,
      });
      const bodyEl = overallBox.createDiv({ cls: "mse-md-body markdown-rendered" });
      await MarkdownRenderer.render(
        this.app,
        review.overallMd,
        bodyEl,
        reviewSourcePath,
        renderComp,
      );
    }

    if (review && review.recommendations.length > 0) {
      const recBox = container.createDiv({ cls: "mse-review-panel mse-review-recs" });
      recBox.createEl("h2", {
        cls: "mse-review-panel-title",
        text: "Recommended next steps",
      });
      const ol = recBox.createEl("ol", { cls: "mse-rec-ol" });
      for (const rec of review.recommendations) {
        const li = ol.createEl("li", { cls: "mse-rec-li" });
        const textEl = li.createDiv({ cls: "mse-md-body mse-rec-text markdown-rendered" });
        await MarkdownRenderer.render(this.app, rec.text, textEl, reviewSourcePath, renderComp);
        if (rec.tags.length > 0) {
          const tagsRow = li.createDiv({ cls: "mse-rec-tags" });
          for (const tag of rec.tags) {
            tagsRow.createSpan({ cls: "mse-tag", text: tag });
          }
        }
      }
    }

    // Per-question breakdown with solutions, rubrics, explanations, and review feedback
    const reportMap = new Map(session.reported.map((r) => [r.questionId, r]));

    for (const ctx of questionContexts) {
      if (isStale()) {
        return;
      }
      const { answer } = ctx;
      const reviewEntry = review?.entries[answer.answerId] ?? null;
      const card = container.createEl("section", { cls: "mse-question-card mse-summary-card" });

      const cardHeader = card.createDiv({ cls: "mse-question-header" });
      const left = cardHeader.createDiv({ cls: "mse-question-meta-left" });
      left.createSpan({ cls: "mse-question-num", text: `Question ${ctx.num}` });
      left.createSpan({
        cls: "mse-badge",
        text: answer.type === "mc" ? "MC" : answer.type === "free" ? "Free-text" : "Flashcard",
      });

      const kind = gradingKind(answer, session.mode);
      if (answer.type === "mc") {
        if (kind === "unresolved") {
          left.createSpan({
            cls: "mse-badge mse-badge-warn",
            text: `Not auto-graded (max ${formatNumber(answer.maxPoints)} pts)`,
            attr: {
              title: "No answer key: the source question was not found when this exam was submitted.",
            },
          });
        } else if (answer.result === "correct") {
          left.createSpan({
            cls: "mse-badge mse-badge-ok",
            text: `Correct (${formatNumber(answer.maxPoints)} / ${formatNumber(answer.maxPoints)} pts)`,
          });
        } else {
          left.createSpan({
            cls: "mse-badge mse-badge-err",
            text: `Incorrect (0 / ${formatNumber(answer.maxPoints)} pts)`,
          });
        }
        if (answer.guessed) {
          left.createSpan({ cls: "mse-badge mse-badge-warn", text: "Guessed" });
        }
      } else if (kind === "skipped" || kind === "blank") {
        left.createSpan({
          cls: "mse-badge mse-badge-warn",
          text:
            kind === "skipped"
              ? "Skipped"
              : `Unanswered (0 / ${formatNumber(answer.maxPoints)} pts)`,
        });
      } else if (reviewEntry && reviewEntry.points !== null) {
        const ptsCls =
          reviewEntry.points >= answer.maxPoints
            ? "mse-badge mse-badge-ok"
            : reviewEntry.points > 0
              ? "mse-badge mse-badge-accent"
              : "mse-badge mse-badge-err";
        left.createSpan({
          cls: ptsCls,
          text: `${formatNumber(reviewEntry.points)} / ${formatNumber(answer.maxPoints)} pts`,
        });
      } else {
        left.createSpan({
          cls: "mse-badge mse-badge-warn",
          text: `Awaiting review (max ${formatNumber(answer.maxPoints)} pts)`,
        });
      }

      if (driftedIds.has(answer.questionId)) {
        left.createSpan({
          cls: "mse-badge mse-badge-warn",
          text: "Source edited",
          attr: {
            title: "This question was edited in the source quiz while the session was in progress.",
          },
        });
      }

      const right = cardHeader.createDiv({ cls: "mse-muted" });
      right.createEl("code", { text: answer.answerId });

      // Prompt
      const promptEl = card.createDiv({ cls: "mse-md-body markdown-rendered" });
      await MarkdownRenderer.render(this.app, ctx.promptMd, promptEl, sourcePath, renderComp);

      // Visual MC diff, handwritten answer + transcription, or student's typed answer
      if (answer.type === "mc") {
        const diffWrap = card.createDiv({ cls: "mse-mc-options mse-mc-diff" });
        for (const opt of ctx.canonicalOptions) {
          const isCorrect = answer.correct.includes(opt.letter);
          const isSelected = answer.selected.includes(opt.letter);

          const row = diffWrap.createDiv({ cls: "mse-mc-option mse-mc-option-static" });
          if (kind === "unresolved") {
            if (isSelected) row.createSpan({ cls: "mse-badge", text: "Your choice" });
          } else if (isSelected && isCorrect) {
            row.addClass("is-correct");
          } else if (isSelected && !isCorrect) {
            row.addClass("is-incorrect");
          } else if (!isSelected && isCorrect) {
            row.addClass("is-missed");
          }

          row.createEl("strong", { cls: "mse-mc-letter", text: `${opt.letter}.` });
          const textWrap = row.createDiv({ cls: "mse-mc-option-text" });
          await MarkdownRenderer.render(this.app, opt.text, textWrap, sourcePath, renderComp);

          if (kind === "unresolved") continue;
          if (isSelected && isCorrect) {
            row.createSpan({ cls: "mse-badge mse-badge-ok", text: "Your choice · Correct" });
          } else if (isSelected && !isCorrect) {
            row.createSpan({ cls: "mse-badge mse-badge-err", text: "Your choice · Wrong" });
          } else if (isCorrect) {
            row.createSpan({ cls: "mse-badge mse-badge-warn", text: "Missed · Correct" });
          }
        }
      } else if (handwrittenPdfOfAnswer(answer) !== null) {
        await this.renderHandwrittenAnswer(
          card,
          answer,
          reviewEntry,
          sourcePath,
          reviewSourcePath,
          params.reviewFilePath !== null,
          callbacks,
          renderComp,
        );
      } else {
        card.createEl("h4", { cls: "mse-sublabel", text: "Your answer" });
        const answerBox = card.createDiv({ cls: "mse-answer-box" });
        if (answer.answerText && answer.answerText.trim() !== "") {
          // Rendered like the rest of the results, so LaTeX and lists in the answer show properly.
          answerBox.addClass("mse-md-body", "markdown-rendered");
          await MarkdownRenderer.render(this.app, answer.answerText, answerBox, sourcePath, renderComp);
        } else {
          answerBox.addClass("mse-muted");
          answerBox.setText("(no answer)");
        }
      }

      // AI Agent Review Feedback Box (points already in header; error-type badges + feedback here)
      if (reviewEntry && (reviewEntry.errorTypes.length > 0 || reviewEntry.feedbackMd !== "")) {
        const fbBox = card.createDiv({ cls: "mse-feedback-box" });
        const fbHead = fbBox.createDiv({ cls: "mse-feedback-head" });
        fbHead.createEl("strong", {
          text: `Feedback from ${review?.reviewedBy ?? "AI Agent"}`,
        });

        if (reviewEntry.errorTypes.length > 0) {
          const etRow = fbBox.createDiv({ cls: "mse-et-row" });
          for (const slug of reviewEntry.errorTypes) {
            etRow.createEl("code", { cls: "mse-et-chip", text: slug });
          }
        }

        if (reviewEntry.feedbackMd) {
          const fbBody = fbBox.createDiv({ cls: "mse-md-body markdown-rendered" });
          await MarkdownRenderer.render(
            this.app,
            reviewEntry.feedbackMd,
            fbBody,
            reviewSourcePath,
            renderComp,
          );
        }
      }

      // Reference Solution + Rubric + Explanation (now safely revealed!)
      const explanationMd = ctx.sourceQuestion?.explanationMd ?? null;
      const hasSolutionBlock =
        answer.solutionMd !== null || answer.rubricMd !== null || explanationMd !== null;

      if (hasSolutionBlock) {
        const solBox = card.createDiv({ cls: "mse-solution-box" });

        if (answer.solutionMd !== null) {
          const solHead = solBox.createDiv({ cls: "mse-solution-head" });
          solHead.createEl("strong", { text: "Reference solution" });
          if (answer.reference) {
            solHead.createSpan({ cls: "mse-muted", text: `Reference: ${answer.reference}` });
          }
          const solBody = solBox.createDiv({ cls: "mse-md-body markdown-rendered" });
          await MarkdownRenderer.render(
            this.app,
            answer.solutionMd,
            solBody,
            sourcePath,
            renderComp,
          );
        }

        if (answer.rubricMd !== null) {
          const rubWrap = solBox.createDiv({ cls: "mse-rubric-block" });
          rubWrap.createEl("strong", { text: "Grading rubric" });
          const rubBody = rubWrap.createDiv({ cls: "mse-md-body markdown-rendered" });
          await MarkdownRenderer.render(this.app, answer.rubricMd, rubBody, sourcePath, renderComp);
        }

        if (explanationMd !== null) {
          const expWrap = solBox.createDiv({
            cls: answer.solutionMd !== null || answer.rubricMd !== null ? "mse-rubric-block" : "",
          });
          const expHead = expWrap.createDiv({ cls: "mse-solution-head" });
          expHead.createEl("strong", { text: "Explanation" });
          if (answer.solutionMd === null && answer.reference) {
            expHead.createSpan({ cls: "mse-muted", text: `Reference: ${answer.reference}` });
          }
          const expBody = expWrap.createDiv({ cls: "mse-md-body markdown-rendered" });
          await MarkdownRenderer.render(this.app, explanationMd, expBody, sourcePath, renderComp);
        }
      } else if (answer.reference) {
        card.createDiv({
          cls: "mse-muted mse-ref-line",
          text: `Reference: ${answer.reference}`,
        });
      }

      const reported = reportMap.get(answer.questionId);
      if (reported) {
        card.createDiv({
          cls: "mse-muted mse-report-note",
          text: `Reported (${reported.reason ?? "note"}): ${reported.comment}`,
        });
      }
    }

    // Optional AI Suggestions panel (Question Corrections / Suggested Error Types)
    if (review && (review.questionCorrections.length > 0 || review.newErrorTypes.length > 0)) {
      const sugBox = container.createDiv({ cls: "mse-review-panel" });
      sugBox.createEl("h2", {
        cls: "mse-review-panel-title",
        text: "Suggestions from your AI agent (read-only)",
      });

      if (review.questionCorrections.length > 0) {
        sugBox.createEl("h4", { cls: "mse-sublabel", text: "Question corrections" });
        const ul = sugBox.createEl("ul", { cls: "mse-notice-ul" });
        for (const qc of review.questionCorrections) {
          const li = ul.createEl("li");
          li.createEl("code", { text: qc.questionId });
          li.createSpan({ text: `: ${qc.note}` });
        }
      }

      if (review.newErrorTypes.length > 0) {
        sugBox.createEl("h4", { cls: "mse-sublabel", text: "Suggested error types" });
        const ul = sugBox.createEl("ul", { cls: "mse-notice-ul" });
        for (const net of review.newErrorTypes) {
          const li = ul.createEl("li");
          li.createEl("code", { text: net.slug });
          li.createSpan({ text: `: ${net.description}` });
        }
      }
    }
  }

  /**
   * A handwritten answer in the results: the link to the PDF and, once graded, what the agent
   * read from it (`### Transcription` in the review), with a way to correct it and regrade.
   */
  private async renderHandwrittenAnswer(
    card: HTMLElement,
    answer: Answer,
    reviewEntry: ReviewEntry | null,
    sourcePath: string,
    reviewSourcePath: string,
    hasReviewFile: boolean,
    callbacks: SummaryCallbacks,
    renderComp: Component,
  ): Promise<void> {
    card.createEl("h4", { cls: "mse-sublabel", text: "Your answer (handwritten)" });
    const linkEl = card.createDiv({
      cls: "mse-md-body markdown-rendered mse-handwritten-link mse-muted",
    });
    await MarkdownRenderer.render(this.app, answer.answerText ?? "", linkEl, sourcePath, renderComp);

    const transcription = reviewEntry?.transcriptionMd ?? null;
    if (!transcription) {
      card.createDiv({
        cls: "mse-answer-box mse-muted",
        text: reviewEntry
          ? "No transcription in the review."
          : "When grading, your agent writes down what it read here, so you can check it.",
      });
      return;
    }

    const box = card.createDiv({ cls: "mse-answer-box mse-transcription" });
    box.createDiv({ cls: "mse-transcription-label mse-muted", text: "Read from your handwriting" });
    const body = box.createDiv({ cls: "mse-md-body markdown-rendered" });
    await MarkdownRenderer.render(this.app, transcription, body, reviewSourcePath, renderComp);

    if (!hasReviewFile) return;
    const row = card.createDiv({ cls: "mse-btn-row mse-transcription-actions" });
    const fixBtn = row.createEl("button", {
      cls: "mse-btn-sm",
      text: "Correct transcription",
      attr: {
        type: "button",
        title: "Open the review note at this answer and edit its Transcription",
      },
    });
    fixBtn.addEventListener("click", () => {
      callbacks.onOpenReviewAtLine(Math.max(0, (reviewEntry?.line ?? 1) - 1));
    });
    const regradeBtn = row.createEl("button", {
      cls: "mse-btn-sm",
      text: "Copy regrade prompt",
      attr: {
        type: "button",
        title: "After correcting: let your agent regrade from the corrected text",
      },
    });
    regradeBtn.addEventListener("click", () => {
      callbacks.onCopyRegradePrompt(answer.answerId);
    });
  }

  /** "Push mistakes to Anki (N)": missed, partial or guessed questions, each into its source deck. */
  private renderAnkiMistakesButton(
    container: HTMLElement,
    params: SummaryRenderParams,
    callbacks: SummaryCallbacks,
  ): void {
    if (!params.isAnkiAvailable) return;
    const count = weakQuestionIdsOfSession(params.session, params.review).length;
    if (count === 0) return;
    const row = container.createDiv({ cls: "mse-btn-row" });
    const btn = row.createEl("button", {
      text: `Push mistakes to Anki (${count})`,
      cls: "mse-btn-sm",
      attr: {
        title:
          "Push missed, partial and unsure questions to Anki and make them due today (tag mse-mistake)",
      },
    });
    btn.addEventListener("click", () => {
      btn.disabled = true;
      void callbacks.onPushMistakesToAnki().finally(() => {
        btn.disabled = false;
      });
    });
  }
}
