import { type MarkdownView, Notice, type TFile } from "obsidian";
import {
  type FormatError,
  type Quiz,
  type Review,
  type Session,
  computeSessionScore,
  formatNumber,
  isAnswered,
  normalizeSessionStatus,
} from "../formats";
import type MdStudyEnginePlugin from "../main";
import { buildFixQuizPrompt } from "../templates/agentFiles";
import { ValidationModal } from "./ValidationModal";

const BANNER_CLASS = "mse-note-banner";
const COVER_CLASS = "mse-quiz-cover";
const COVER_HOST_CLASS = "mse-cover-host";

const bannerTokens = new WeakMap<MarkdownView, number>();
/** Tracks the single file path explicitly revealed for raw Markdown editing in a given leaf. */
const revealedPaths = new WeakMap<MarkdownView, string>();

export function clearNoteBanner(view: MarkdownView): void {
  view.contentEl.querySelectorAll(`.${BANNER_CLASS}`).forEach((el) => el.remove());
}

export function clearNoteCover(view: MarkdownView): void {
  view.contentEl.querySelectorAll(`.${COVER_CLASS}`).forEach((el) => el.remove());
  view.contentEl.removeClass(COVER_HOST_CLASS);
}

export function clearNoteChrome(view: MarkdownView): void {
  clearNoteBanner(view);
  clearNoteCover(view);
}

/** Temporarily lift the spoiler cover for a specific file in this MarkdownView so the user can edit raw Markdown. */
export function revealMarkdownInView(view: MarkdownView, filePath: string): void {
  revealedPaths.set(view, filePath);
  clearNoteCover(view);
}

/** Re-enable the spoiler cover for this MarkdownView. */
export function hideMarkdownInView(view: MarkdownView): void {
  revealedPaths.delete(view);
}

function isFileRevealed(view: MarkdownView, filePath: string): boolean {
  return revealedPaths.get(view) === filePath;
}

function mountImmediateShield(view: MarkdownView, label: string): HTMLElement {
  clearNoteCover(view);
  view.contentEl.addClass(COVER_HOST_CLASS);
  const overlay = createDiv({ cls: COVER_CLASS });
  const card = overlay.createDiv({ cls: "mse-cover-card mse-cover-loading" });
  card.createSpan({ cls: "mse-badge mse-badge-accent", text: label });
  card.createEl("p", { cls: "mse-muted", text: "Loading…" });
  view.contentEl.appendChild(overlay);
  return overlay;
}

/** Small "Push to Anki" button for quiz notes; only shown when AnkiConnect is enabled (desktop). */
function addAnkiButton(
  plugin: MdStudyEnginePlugin,
  actions: HTMLElement,
  quiz: Quiz,
  cls = "",
): void {
  if (!plugin.isAnkiConnectAvailable()) return;
  const btn = actions.createEl("button", {
    text: "Push to Anki",
    cls,
    attr: { title: "Push this set's questions to Anki as flashcards" },
  });
  btn.addEventListener("click", () => {
    btn.disabled = true;
    void plugin.pushQuizToAnki(quiz).finally(() => {
      btn.disabled = false;
    });
  });
}

export async function renderNoteBanner(
  plugin: MdStudyEnginePlugin,
  view: MarkdownView,
  file: TFile,
): Promise<void> {
  const token = (bannerTokens.get(view) ?? 0) + 1;
  bannerTokens.set(view, token);

  const isStale = (): boolean =>
    bannerTokens.get(view) !== token || view.file?.path !== file.path;

  const coverEnabled = plugin.settings.hideQuizSourceByDefault;
  const userRevealed = isFileRevealed(view, file.path);

  let docType = plugin.vaultService.getCachedDocumentType(file);
  if (docType === undefined) {
    // Not indexed by the metadata cache yet (just created, or opened right at startup). It may be
    // a quiz or session full of answers: cover first, then read the frontmatter from disk.
    if (coverEnabled && !userRevealed) {
      clearNoteBanner(view);
      mountImmediateShield(view, "Loading");
    }
    docType = await plugin.vaultService.readDocumentType(file);
    if (isStale()) {
      return;
    }
  }
  if (docType !== "quiz" && docType !== "session" && docType !== "review") {
    clearNoteChrome(view);
    return;
  }

  if (docType === "quiz") {
    // Mount opaque shield synchronously BEFORE reading disk so raw answers never flash on screen
    if (coverEnabled && !userRevealed) {
      clearNoteBanner(view);
      mountImmediateShield(view, "Mock Exam");
    } else {
      clearNoteCover(view);
    }

    const { quiz, errors } = await plugin.vaultService.loadQuizFile(file);
    if (isStale()) {
      return;
    }

    // Check if an in-progress session exists for this quiz (helpful "Resume" button on cover)
    let resumableSessionFile: TFile | null = null;
    let resumableProgressText: string | null = null;
    if (quiz) {
      const inProgress = await plugin.vaultService.discoverInProgressSessions();
      if (isStale()) {
        return;
      }
      const match = inProgress.find((s) => s.session?.quizId === quiz.quizId);
      if (match?.session) {
        resumableSessionFile = match.file;
        const answered = match.session.answers.filter(isAnswered).length;
        resumableProgressText = `${answered}/${match.session.answers.length} answered`;
      }
    }

    if (coverEnabled && !userRevealed) {
      clearNoteBanner(view);
      renderQuizCover(
        plugin,
        view,
        file,
        quiz,
        errors,
        resumableSessionFile,
        resumableProgressText,
      );
      return;
    }

    clearNoteCover(view);
    if (!plugin.settings.showNoteBanner) {
      clearNoteBanner(view);
      return;
    }

    renderRawQuizBanner(plugin, view, file, quiz, errors, coverEnabled);
    return;
  }

  if (docType === "review") {
    clearNoteCover(view);
    if (!plugin.settings.showNoteBanner) {
      clearNoteBanner(view);
      return;
    }

    const { review } = await plugin.vaultService.loadReviewFile(file);
    if (isStale()) {
      return;
    }
    if (!review) {
      clearNoteBanner(view);
      return;
    }

    const sessionFile = await plugin.vaultService.findSessionById(review.sessionId, file.path);
    if (isStale()) {
      return;
    }

    renderReviewNoteBanner(plugin, view, review, sessionFile);
    return;
  }

  // docType === "session"
  // Keep the cover up unless the cache already says the session was submitted: an unindexed or
  // unreadable status may still be an in-progress run (older session notes contain solutions).
  const cachedStatus = normalizeSessionStatus(
    plugin.app.metadataCache.getFileCache(file)?.frontmatter?.["status"],
  );

  if (coverEnabled && !userRevealed && cachedStatus !== "submitted") {
    clearNoteBanner(view);
    mountImmediateShield(view, "Exam in Progress");
  } else {
    clearNoteCover(view);
  }

  const { session } = await plugin.vaultService.loadSessionFile(file);
  if (isStale()) {
    return;
  }
  if (!session) {
    clearNoteChrome(view);
    return;
  }

  if (session.status === "in_progress" && coverEnabled && !userRevealed) {
    clearNoteBanner(view);
    renderInProgressSessionCover(plugin, view, file, session);
    return;
  }

  clearNoteCover(view);
  if (!plugin.settings.showNoteBanner) {
    clearNoteBanner(view);
    return;
  }

  const reviewLookup =
    session.status === "submitted"
      ? await plugin.vaultService.findReviewForSession(session, file.path)
      : null;
  if (isStale()) {
    return;
  }

  renderRawSessionBanner(plugin, view, file, session, coverEnabled, reviewLookup?.review ?? null);
}

// -----------------------------------------------------------------------------
// Spoiler-Free Covers
// -----------------------------------------------------------------------------

function renderQuizCover(
  plugin: MdStudyEnginePlugin,
  view: MarkdownView,
  file: TFile,
  quiz: Quiz | null,
  errors: readonly FormatError[],
  resumableFile: TFile | null,
  resumableProgress: string | null,
): void {
  clearNoteCover(view);
  view.contentEl.addClass(COVER_HOST_CLASS);

  const overlay = createDiv({ cls: COVER_CLASS });
  const card = overlay.createDiv({ cls: "mse-cover-card" });

  if (quiz) {
    const topRow = card.createDiv({ cls: "mse-cover-top" });
    topRow.createSpan({ cls: "mse-badge mse-badge-accent", text: "Mock Exam · Spoiler-Free" });
    topRow.createEl("code", { cls: "mse-muted", text: quiz.quizId });

    card.createEl("h1", { cls: "mse-cover-title", text: quiz.title });

    const mcCount = quiz.questions.filter((q) => q.type === "mc").length;
    const freeCount = quiz.questions.filter((q) => q.type === "free").length;
    const cardCount = quiz.questions.filter((q) => q.type === "card").length;
    const totalPts = quiz.questions.reduce((sum, q) => sum + q.points, 0);

    const breakdownParts: string[] = [];
    if (mcCount > 0) breakdownParts.push(`${mcCount} MC`);
    if (freeCount > 0) breakdownParts.push(`${freeCount} Free-text`);
    if (cardCount > 0) breakdownParts.push(`${cardCount} Flashcard${cardCount === 1 ? "" : "s"}`);

    const stats = card.createDiv({ cls: "mse-cover-stats" });

    const qStat = stats.createDiv({ cls: "mse-cover-stat" });
    qStat.createDiv({
      cls: "mse-cover-stat-value",
      text: `${quiz.questions.length} question${quiz.questions.length === 1 ? "" : "s"}`,
    });
    qStat.createDiv({
      cls: "mse-cover-stat-label",
      text: breakdownParts.join(" · ") || "Mixed",
    });

    const pStat = stats.createDiv({ cls: "mse-cover-stat" });
    pStat.createDiv({ cls: "mse-cover-stat-value", text: `${formatNumber(totalPts)} pts` });
    pStat.createDiv({ cls: "mse-cover-stat-label", text: "Total points" });

    const tStat = stats.createDiv({ cls: "mse-cover-stat" });
    tStat.createDiv({
      cls: "mse-cover-stat-value",
      text: quiz.timeMin !== null ? `${quiz.timeMin} min` : "Untimed",
    });
    tStat.createDiv({ cls: "mse-cover-stat-label", text: "Time limit" });

    if (quiz.tags.length > 0) {
      const tagsRow = card.createDiv({ cls: "mse-cover-tags" });
      for (const tag of quiz.tags) {
        tagsRow.createSpan({ cls: "mse-tag", text: `#${tag}` });
      }
    }

    const actions = card.createDiv({ cls: "mse-cover-actions" });

    const startBtn = actions.createEl("button", {
      text: "Start mock exam",
      cls: "mod-cta mse-cover-primary-btn",
    });
    startBtn.addEventListener("click", () => {
      void plugin.startNewExamFromQuizFile(file);
    });

    addAnkiButton(plugin, actions, quiz);

    if (resumableFile) {
      const resumeBtn = actions.createEl("button", {
        text: `Resume in-progress attempt (${resumableProgress ?? "draft"})`,
      });
      resumeBtn.addEventListener("click", () => {
        void plugin.openSessionFileInExamView(resumableFile);
      });
    }

    const footer = card.createDiv({ cls: "mse-cover-footer" });
    footer.createSpan({
      cls: "mse-muted",
      text: "Solutions and answer keys are hidden until you submit.",
    });
    const editBtn = footer.createEl("button", {
      text: "Edit raw Markdown (reveals solutions)",
      cls: "mse-btn-link",
    });
    editBtn.addEventListener("click", () => {
      revealMarkdownInView(view, file.path);
      void renderNoteBanner(plugin, view, file);
    });
  } else {
    card.addClass("mse-cover-card-error");

    const topRow = card.createDiv({ cls: "mse-cover-top" });
    topRow.createSpan({ cls: "mse-badge mse-badge-err", text: "Invalid Set" });
    topRow.createSpan({
      cls: "mse-muted",
      text: `${errors.length} syntax error${errors.length === 1 ? "" : "s"}`,
    });

    card.createEl("h1", { cls: "mse-cover-title", text: file.basename });
    card.createEl("p", {
      cls: "mse-muted",
      text: "This quiz note could not be parsed strictly. Fix the errors below or copy a fix prompt for your AI agent.",
    });

    const ul = card.createEl("ul", { cls: "mse-error-ul mse-cover-errors" });
    for (const err of errors.slice(0, 5)) {
      const li = ul.createEl("li", { cls: "mse-error-li" });
      if (err.line !== null) {
        li.createSpan({ cls: "mse-badge mse-badge-err", text: `Line ${err.line}` });
      }
      if (err.questionId) {
        li.createEl("code", { cls: "mse-error-qid", text: err.questionId });
      }
      li.createSpan({ cls: "mse-error-msg", text: err.message });
    }
    if (errors.length > 5) {
      card.createEl("p", {
        cls: "mse-muted",
        text: `… and ${errors.length - 5} more error${errors.length - 5 === 1 ? "" : "s"}.`,
      });
    }

    const actions = card.createDiv({ cls: "mse-cover-actions" });
    const copyBtn = actions.createEl("button", {
      text: "Copy fix prompt for agent",
      cls: "mod-cta",
    });
    copyBtn.addEventListener("click", () => {
      void (async () => {
        const paths = plugin.vaultService.getStudyPaths();
        const prompt = buildFixQuizPrompt(file.path, errors, paths.formatFile);
        await navigator.clipboard.writeText(prompt);
        new Notice("Fix prompt copied to clipboard.");
      })();
    });

    const inspectBtn = actions.createEl("button", { text: "Inspect all errors" });
    inspectBtn.addEventListener("click", () => {
      const paths = plugin.vaultService.getStudyPaths();
      new ValidationModal(
        plugin.app,
        "Quiz validation errors",
        [{ filePath: file.path, file, errors }],
        paths.formatFile,
        (targetFile, line) => plugin.openNoteForEditing(targetFile, line),
      ).open();
    });

    const editBtn = actions.createEl("button", { text: "Edit raw Markdown" });
    editBtn.addEventListener("click", () => {
      const firstLine = errors.find((e) => e.line !== null)?.line ?? 1;
      void plugin.openNoteForEditing(file, firstLine);
    });
  }

  view.contentEl.appendChild(overlay);
}

function renderInProgressSessionCover(
  plugin: MdStudyEnginePlugin,
  view: MarkdownView,
  file: TFile,
  session: Session,
): void {
  clearNoteCover(view);
  view.contentEl.addClass(COVER_HOST_CLASS);

  const overlay = createDiv({ cls: COVER_CLASS });
  const card = overlay.createDiv({ cls: "mse-cover-card" });

  const topRow = card.createDiv({ cls: "mse-cover-top" });
  topRow.createSpan({ cls: "mse-badge mse-badge-warn", text: "Exam in Progress · Spoiler-Free" });
  topRow.createEl("code", { cls: "mse-muted", text: session.sessionId });

  card.createEl("h1", { cls: "mse-cover-title", text: session.quizTitle });

  const answered = session.answers.filter(isAnswered).length;

  const stats = card.createDiv({ cls: "mse-cover-stats" });

  const pStat = stats.createDiv({ cls: "mse-cover-stat" });
  pStat.createDiv({
    cls: "mse-cover-stat-value",
    text: `${answered} / ${session.answers.length}`,
  });
  pStat.createDiv({ cls: "mse-cover-stat-label", text: "Answered" });

  const dStat = stats.createDiv({ cls: "mse-cover-stat" });
  const elapsedS = session.durationS ?? 0;
  dStat.createDiv({
    cls: "mse-cover-stat-value",
    text: `${Math.floor(elapsedS / 60)}m ${elapsedS % 60}s`,
  });
  dStat.createDiv({ cls: "mse-cover-stat-label", text: "Elapsed time" });

  const tStat = stats.createDiv({ cls: "mse-cover-stat" });
  tStat.createDiv({
    cls: "mse-cover-stat-value",
    text: session.timeMin !== null ? `${session.timeMin} min` : "Untimed",
  });
  tStat.createDiv({ cls: "mse-cover-stat-label", text: "Time limit" });

  const actions = card.createDiv({ cls: "mse-cover-actions" });
  const resumeBtn = actions.createEl("button", {
    text: "Resume mock exam",
    cls: "mod-cta mse-cover-primary-btn",
  });
  resumeBtn.addEventListener("click", () => {
    void plugin.openSessionFileInExamView(file);
  });

  const footer = card.createDiv({ cls: "mse-cover-footer" });
  footer.createSpan({
    cls: "mse-muted",
    text: "Raw session files contain reference solutions for AI grading — keep hidden while testing.",
  });
  const editBtn = footer.createEl("button", {
    text: "Inspect raw Markdown (reveals solutions)",
    cls: "mse-btn-link",
  });
  editBtn.addEventListener("click", () => {
    revealMarkdownInView(view, file.path);
    void renderNoteBanner(plugin, view, file);
  });

  view.contentEl.appendChild(overlay);
}

// -----------------------------------------------------------------------------
// Compact Top Banners (when raw Markdown is revealed or cover is disabled)
// -----------------------------------------------------------------------------

function renderRawQuizBanner(
  plugin: MdStudyEnginePlugin,
  view: MarkdownView,
  file: TFile,
  quiz: Quiz | null,
  errors: readonly FormatError[],
  coverEnabled: boolean,
): void {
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
    left.createSpan({ cls: "mse-badge mse-badge-accent", text: "Set" });
    left.createSpan({ cls: "mse-note-banner-title", text: quiz.title });
    left.createSpan({ cls: "mse-muted", text: meta });

    const actions = banner.createDiv({ cls: "mse-btn-row" });

    if (coverEnabled) {
      const hideBtn = actions.createEl("button", {
        text: "Hide solutions",
        cls: "mse-btn-sm",
      });
      hideBtn.addEventListener("click", () => {
        hideMarkdownInView(view);
        void renderNoteBanner(plugin, view, file);
      });
    }

    addAnkiButton(plugin, actions, quiz, "mse-btn-sm");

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
    left.createSpan({ cls: "mse-badge mse-badge-err", text: "Invalid set" });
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
        (targetFile, line) => plugin.openNoteForEditing(targetFile, line),
      ).open();
    });

    const copyBtn = actions.createEl("button", {
      text: "Copy fix prompt",
      cls: "mod-cta mse-btn-sm",
    });
    copyBtn.addEventListener("click", () => {
      void (async () => {
        const paths = plugin.vaultService.getStudyPaths();
        const prompt = buildFixQuizPrompt(file.path, errors, paths.formatFile);
        await navigator.clipboard.writeText(prompt);
        new Notice("Fix prompt copied to clipboard.");
      })();
    });
  }

  clearNoteBanner(view);
  view.contentEl.prepend(banner);
}

function renderReviewNoteBanner(
  plugin: MdStudyEnginePlugin,
  view: MarkdownView,
  review: Review,
  sessionFile: TFile | null,
): void {
  const banner = createDiv({ cls: BANNER_CLASS });
  const left = banner.createDiv({ cls: "mse-note-banner-info" });
  left.createSpan({ cls: "mse-badge mse-badge-ok", text: "AI Review" });
  left.createSpan({
    cls: "mse-note-banner-title",
    text: `${review.reviewedBy ?? "AI Agent"} · ${review.date}`,
  });
  left.createEl("code", { cls: "mse-muted", text: review.sessionId });

  const actions = banner.createDiv({ cls: "mse-btn-row" });
  if (sessionFile) {
    const openBtn = actions.createEl("button", {
      text: "Open Results & Review view",
      cls: "mod-cta mse-btn-sm",
    });
    openBtn.addEventListener("click", () => {
      void plugin.openSessionFileInExamView(sessionFile);
    });
  } else {
    actions.createSpan({ cls: "mse-muted", text: "Matching session file not found" });
  }

  clearNoteBanner(view);
  view.contentEl.prepend(banner);
}

function renderRawSessionBanner(
  plugin: MdStudyEnginePlugin,
  view: MarkdownView,
  file: TFile,
  session: Session,
  coverEnabled: boolean,
  review: Review | null,
): void {
  const banner = createDiv({ cls: BANNER_CLASS });
  const left = banner.createDiv({ cls: "mse-note-banner-info" });

  if (session.status === "in_progress") {
    left.createSpan({ cls: "mse-badge mse-badge-warn", text: "Exam in progress" });
    left.createSpan({ cls: "mse-note-banner-title", text: session.quizTitle });
    const answered = session.answers.filter(isAnswered).length;
    left.createSpan({
      cls: "mse-muted",
      text: `${answered} / ${session.answers.length} answered`,
    });

    const actions = banner.createDiv({ cls: "mse-btn-row" });
    if (coverEnabled) {
      const hideBtn = actions.createEl("button", {
        text: "Hide solutions",
        cls: "mse-btn-sm",
      });
      hideBtn.addEventListener("click", () => {
        hideMarkdownInView(view);
        void renderNoteBanner(plugin, view, file);
      });
    }

    const resumeBtn = actions.createEl("button", {
      text: "Resume mock exam",
      cls: "mod-cta mse-btn-sm",
    });
    resumeBtn.addEventListener("click", () => {
      void plugin.openSessionFileInExamView(file);
    });
  } else {
    if (review) {
      const score = computeSessionScore(session, review);
      const pctStr = score.percent !== null ? ` (${score.percent}%)` : "";
      left.createSpan({
        cls: "mse-badge mse-badge-ok",
        text: `Reviewed · ${formatNumber(score.earnedPoints)} / ${formatNumber(score.maxPoints)} pts${pctStr}`,
      });
    } else {
      left.createSpan({ cls: "mse-badge mse-badge-ok", text: "Submitted session" });
    }
    left.createSpan({ cls: "mse-note-banner-title", text: session.quizTitle });

    const actions = banner.createDiv({ cls: "mse-btn-row" });
    const viewBtn = actions.createEl("button", {
      text: review ? "Open Results & Review" : "Open results summary",
      cls: review ? "mod-cta mse-btn-sm" : "mse-btn-sm",
    });
    viewBtn.addEventListener("click", () => {
      void plugin.openSessionFileInExamView(file);
    });

    const copyBtn = actions.createEl("button", {
      text: "Copy agent grading prompt",
      cls: review ? "mse-btn-sm" : "mod-cta mse-btn-sm",
    });
    copyBtn.addEventListener("click", () => {
      void plugin.copyGradingPromptForSession(session.sessionId, file.path);
    });
  }

  clearNoteBanner(view);
  view.contentEl.prepend(banner);
}
