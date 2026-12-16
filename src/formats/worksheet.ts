/**
 * Handwritten exams: a printable worksheet note built from an in-progress session, and the link
 * that points a free-text or flashcard answer at the filled-in PDF.
 *
 * Everything here is deterministic Markdown. Obsidian's own "Export to PDF" turns the worksheet
 * note into a PDF, so the plugin needs no PDF library and no agent has to generate the sheet.
 */

import { formatNumber } from "./common";
import type { Answer, QuestionType, Session } from "./models";

/** One question as printed on the worksheet, in the order and numbering of the exam view. */
export interface WorksheetQuestion {
  readonly num: number;
  readonly type: QuestionType;
  readonly maxPoints: number;
  readonly questionId: string;
  readonly promptMd: string;
  /** MC option texts in the order the exam view shows them (empty for free and card). */
  readonly options: readonly string[];
  /** More than one MC option is correct. */
  readonly isMulti: boolean;
}

/** Basename suffix of the worksheet note (and, after Obsidian's export, of the blank PDF). */
export const WORKSHEET_SUFFIX = " worksheet";

/** Vault path of the worksheet note that belongs to a session note. */
export function worksheetNotePath(sessionFilePath: string, sessionId: string): string {
  const slash = sessionFilePath.lastIndexOf("/");
  const dir = slash >= 0 ? sessionFilePath.slice(0, slash + 1) : "";
  return `${dir}${sessionId}${WORKSHEET_SUFFIX}.md`;
}

/** Answer box height in millimetres: a full page for free-text, a third of a page for flashcards. */
export function answerBoxHeightMm(type: QuestionType, maxPoints: number): number {
  if (type === "card") return 70;
  if (type === "free") return maxPoints <= 4 ? 140 : 185;
  return 0;
}

const BOX_STYLE =
  "border: 1.5px solid #888; border-radius: 6px; margin: 10px 0 18px; break-inside: avoid; page-break-inside: avoid;";
const PAGE_BREAK = '<div style="page-break-before: always; break-before: page;"></div>';

function typeLabel(type: QuestionType): string {
  if (type === "mc") return "Multiple choice";
  if (type === "free") return "Free-text";
  return "Flashcard";
}

/** Markdown of the printable worksheet: questions only, never solutions, with room to write. */
export function buildWorksheetMarkdown(
  session: Pick<Session, "sessionId" | "quizTitle" | "timeMin">,
  questions: readonly WorksheetQuestion[],
): string {
  const totalPoints = questions.reduce((sum, q) => sum + q.maxPoints, 0);
  const meta = [
    `${questions.length} question${questions.length === 1 ? "" : "s"}`,
    `${formatNumber(totalPoints)} pts`,
    session.timeMin !== null ? `${session.timeMin} min` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");

  const hasMc = questions.some((q) => q.type === "mc");
  const lines: string[] = [
    "---",
    "cssclasses: mse-worksheet",
    "---",
    "",
    `**${session.quizTitle}** · ${meta}`,
    "",
    `Session \`${session.sessionId}\``,
    "",
    "> Write each answer into its box. Need more room? Insert a blank page right after the question.",
  ];
  if (hasMc) {
    lines.push(
      "> Multiple choice: also tick your choices in the exam view before you submit. The plugin grades them, so your agent can skip those pages.",
    );
  }
  lines.push(
    "> When you are done, export the PDF into the session folder with a file name that starts with the session ID.",
    "",
  );

  questions.forEach((q, index) => {
    // Free-text questions start on a fresh page so their box can fill it.
    if (q.type === "free" && index > 0) {
      lines.push(PAGE_BREAK, "");
    }
    lines.push(
      `### Question ${q.num} · ${typeLabel(q.type)} · ${formatNumber(q.maxPoints)} pts`,
      "",
      q.promptMd.trim(),
      "",
    );
    if (q.type === "mc") {
      if (q.isMulti) lines.push("*Several answers are correct.*", "");
      for (const option of q.options) {
        // Keep each option on one list line, so multi-line option text cannot break the list.
        lines.push(`- ☐ ${option.replace(/\s*\n\s*/g, " ").trim()}`);
      }
      lines.push("");
    } else {
      const height = answerBoxHeightMm(q.type, q.maxPoints);
      lines.push(`<div class="mse-worksheet-box" style="height: ${height}mm; ${BOX_STYLE}"></div>`, "");
    }
  });
  return lines.join("\n").trimEnd() + "\n";
}

const HANDWRITTEN_PATTERN = /^_\(handwritten\)_ \[\[([^\]|]+)(?:\|[^\]]*)?\]\]/;

/** Answer text that marks a free-text or flashcard answer as written by hand in the given PDF. */
export function handwrittenAnswerText(pdfPath: string, num: number): string {
  const name = pdfPath.slice(pdfPath.lastIndexOf("/") + 1);
  return `_(handwritten)_ [[${pdfPath}|${name}]] · Question ${num}`;
}

/** The PDF path of a handwritten answer, or null for a typed or blank answer. */
export function handwrittenPdfOfAnswer(answer: Pick<Answer, "answerText">): string | null {
  const match = answer.answerText ? HANDWRITTEN_PATTERN.exec(answer.answerText.trim()) : null;
  return match ? match[1]! : null;
}

/** Distinct handwritten PDFs that a session's answers point at, in order of first use. */
export function handwrittenPdfsOfSession(session: Pick<Session, "answers">): string[] {
  const seen: string[] = [];
  for (const answer of session.answers) {
    const pdf = handwrittenPdfOfAnswer(answer);
    if (pdf && !seen.includes(pdf)) seen.push(pdf);
  }
  return seen;
}

/** A PDF file next to the session note, as the vault lists it. */
export interface PdfCandidate {
  readonly path: string;
  readonly basename: string;
  readonly mtime: number;
}

/** The filled-in PDF for a session: the newest PDF whose name starts with the session ID. */
export function pickHandwrittenPdf(
  sessionId: string,
  candidates: readonly PdfCandidate[],
): PdfCandidate | null {
  let best: PdfCandidate | null = null;
  for (const c of candidates) {
    if (!c.basename.startsWith(sessionId)) continue;
    if (!best || c.mtime > best.mtime) best = c;
  }
  return best;
}

/**
 * Point every free-text and flashcard answer without typed text at the handwritten PDF.
 * Typed answers and MC answers stay as they are. Returns how many answers were linked.
 */
export function linkHandwrittenAnswers(session: Pick<Session, "answers">, pdfPath: string): number {
  let linked = 0;
  session.answers.forEach((answer, index) => {
    if (answer.type === "mc") return;
    if (answer.answerText !== null && answer.answerText.trim() !== "") return;
    answer.answerText = handwrittenAnswerText(pdfPath, index + 1);
    linked++;
  });
  return linked;
}
