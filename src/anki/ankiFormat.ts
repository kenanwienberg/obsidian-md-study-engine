/**
 * Pure conversion of quiz questions into Anki notes (no Obsidian or network access).
 *
 * Markdown becomes small, self-contained HTML that renders the same in light and dark Anki themes:
 * paragraphs and line breaks, bold/italic/strikethrough/highlight, inline and fenced code, nested
 * lists, tables, blockquotes/callouts and headings. Raw HTML in the notes is escaped, never passed
 * through. LaTeX becomes MathJax delimiters (`$…$` → `\(…\)`, `$$…$$` → `\[…\]`), and wikilinks
 * become their plain label (`[[Target|Alias]]` → `Alias`).
 */

import { type Question, type Quiz, MC_LETTERS, resolveQuizSubject } from "../formats";

/** Note type created in Anki; using our own avoids `Basic` vs localized names such as `Einfach`. */
export const ANKI_MODEL_NAME = "Mockdown Exams";
export const ANKI_MODEL_FIELDS = ["Front", "Back"] as const;
/** Tag on every pushed note; `mse-id:<question id>` identifies the note on later pushes. */
export const ANKI_BASE_TAG = "md-study-engine";
export const ANKI_ID_TAG_PREFIX = "mse-id:";
/** Middle deck level for sets at the vault root (no subject folder). */
export const ANKI_FALLBACK_DECK = "Mockdown Exams";

export const ANKI_CARD_FRONT_TEMPLATE = "{{Front}}";
export const ANKI_CARD_BACK_TEMPLATE = '{{FrontSide}}\n\n<hr id="answer">\n\n{{Back}}';

/** Neutral styling: inherits Anki's text colour and uses translucent tints that work on any theme. */
export const ANKI_MODEL_CSS = `.card {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 19px;
  line-height: 1.5;
  text-align: left;
  max-width: 760px;
  margin: 0 auto;
  padding: 12px 16px;
}
.mse-head, .mse-foot { font-size: 0.72em; opacity: 0.6; }
.mse-head { margin-bottom: 10px; }
.mse-foot { margin-top: 16px; padding-top: 8px; border-top: 1px solid rgba(128, 128, 128, 0.3); }
.mse-id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.mse-badge {
  display: inline-block;
  padding: 0 6px;
  margin-left: 6px;
  border: 1px solid rgba(128, 128, 128, 0.45);
  border-radius: 8px;
  font-size: 0.95em;
}
.mse-label {
  font-size: 0.72em;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  opacity: 0.65;
  margin: 14px 0 4px;
}
.mse-options { list-style: none; padding-left: 0; }
.mse-options li, .mse-correct { margin: 6px 0; padding: 6px 10px; border-radius: 6px; }
.mse-options li { border: 1px solid rgba(128, 128, 128, 0.3); }
.mse-correct { background: rgba(46, 160, 67, 0.16); border: 1px solid rgba(46, 160, 67, 0.55); }
.mse-letter { font-weight: 600; margin-right: 4px; }
.mse-explanation { opacity: 0.9; }
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.9em;
  background: rgba(128, 128, 128, 0.16);
  border-radius: 4px;
  padding: 0 4px;
}
pre {
  background: rgba(128, 128, 128, 0.12);
  border-radius: 6px;
  padding: 10px 12px;
  overflow-x: auto;
}
pre code { background: none; padding: 0; }
table { border-collapse: collapse; margin: 8px 0; }
th, td { border: 1px solid rgba(128, 128, 128, 0.4); padding: 4px 8px; }
th { background: rgba(128, 128, 128, 0.12); }
blockquote { margin: 8px 0; padding: 2px 12px; border-left: 3px solid rgba(128, 128, 128, 0.5); }
mark { background: rgba(255, 208, 0, 0.35); color: inherit; }
hr#answer { margin: 16px 0; opacity: 0.4; }
`;

export interface AnkiCard {
  readonly questionId: string;
  readonly frontHtml: string;
  readonly backHtml: string;
  readonly tags: readonly string[];
}

// ---------------------------------------------------------------------------
// Inline Markdown
// ---------------------------------------------------------------------------

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Placeholder for already-rendered HTML; NUL characters never occur in note text. */
const SLOT = "\u0000";
// eslint-disable-next-line no-control-regex -- NUL is the placeholder delimiter
const SLOT_PATTERN = /\u0000(\d+)\u0000/g;

/** `[[Target|Alias]]` → `Alias`, `[[Target]]` → `Target` (embeds `![[…]]` likewise). */
export function convertWikilinks(text: string): string {
  return text.replace(/!?\[\[([^\]\n]+?)\]\]/g, (_m, inner: string) => {
    const pipe = inner.indexOf("|");
    return (pipe === -1 ? inner : inner.slice(pipe + 1)).trim();
  });
}

/**
 * Find the closing delimiter of inline math starting after `start`, or -1.
 * Follows the Pandoc rules so prices like "$5 and $10" stay text: no space right inside the
 * delimiters, and a closing `$` must not be followed by a digit.
 */
function findInlineMathEnd(text: string, start: number): number {
  if (start >= text.length || /\s/.test(text[start]!)) return -1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "\n") return -1;
    if (ch === "$") {
      if (i === start || /\s/.test(text[i - 1]!)) return -1;
      if (/\d/.test(text[i + 1] ?? "")) return -1;
      return i;
    }
  }
  return -1;
}

/** Convert inline Markdown (one line or a soft-wrapped paragraph) to HTML. */
export function renderInlineMarkdown(text: string): string {
  const slots: string[] = [];
  const stash = (html: string): string => {
    slots.push(html);
    return `${SLOT}${slots.length - 1}${SLOT}`;
  };

  // 1. Code spans and math first, so nothing inside them is touched by the rules below.
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\" && (text[i + 1] === "$" || text[i + 1] === "`")) {
      out += stash(text[i + 1]!);
      i += 2;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (text[i + ticks] === "`") ticks++;
      const fence = "`".repeat(ticks);
      const end = text.indexOf(fence, i + ticks);
      if (end !== -1) {
        const code = text.slice(i + ticks, end).replace(/^ (.*) $/s, "$1");
        out += stash(`<code>${escapeHtml(code)}</code>`);
        i = end + ticks;
        continue;
      }
      out += text.slice(i, i + ticks);
      i += ticks;
      continue;
    }
    if (ch === "$" && text[i + 1] === "$") {
      const end = text.indexOf("$$", i + 2);
      if (end !== -1 && text.slice(i + 2, end).trim() !== "") {
        out += stash(`\\[${escapeHtml(text.slice(i + 2, end).trim())}\\]`);
        i = end + 2;
        continue;
      }
    } else if (ch === "$") {
      const end = findInlineMathEnd(text, i + 1);
      if (end !== -1) {
        out += stash(`\\(${escapeHtml(text.slice(i + 1, end))}\\)`);
        i = end + 1;
        continue;
      }
    }
    out += ch;
    i++;
  }

  // 2. Everything else is text: escape it, then apply the inline rules.
  out = escapeHtml(convertWikilinks(out));
  out = out.replace(/!\[([^\]\n]*)\]\(([^)\s]+)\)/g, (_m, alt: string) => alt);
  out = out.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) =>
    /^https?:\/\//i.test(url) ? stash(`<a href="${url}">${label}</a>`) : label,
  );
  out = out
    .replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^\w])__(?=\S)([^\n]*?\S)__(?![\w])/g, "$1<b>$2</b>")
    .replace(/\*(?=[^\s*])([^*\n]*?[^\s*])\*/g, "<i>$1</i>")
    .replace(/\*([^\s*])\*/g, "<i>$1</i>")
    .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_]|[^\s_])_(?![\w])/g, "$1<i>$2</i>")
    .replace(/~~(?=\S)([^\n]*?\S)~~/g, "<s>$1</s>")
    .replace(/==(?=\S)([^\n]*?\S)==/g, "<mark>$1</mark>");

  // 3. Put code and math back (slots can nest, e.g. a link label containing code).
  let previous: string;
  do {
    previous = out;
    out = out.replace(SLOT_PATTERN, (_m, idx: string) => slots[Number(idx)] ?? "");
  } while (out !== previous);
  return out;
}

// ---------------------------------------------------------------------------
// Block Markdown
// ---------------------------------------------------------------------------

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function indentWidth(ws: string): number {
  return ws.replace(/\t/g, "    ").length;
}

/** Split a table row on unescaped pipes; `\|` (used for wikilink aliases in tables) becomes `|`. */
function splitTableRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]!;
    if (ch === "\\" && row[i + 1] === "|") {
      current += "|";
      i++;
    } else if (ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function renderTable(header: string, separator: string, rows: readonly string[]): string {
  const aligns = splitTableRow(separator).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return left ? "left" : null;
  });
  const cellHtml = (tag: "th" | "td", text: string, col: number): string => {
    const align = aligns[col];
    const style = align ? ` style="text-align: ${align}"` : "";
    return `<${tag}${style}>${renderInlineMarkdown(text)}</${tag}>`;
  };
  const headCells = splitTableRow(header);
  const head = `<tr>${headCells.map((c, i) => cellHtml("th", c, i)).join("")}</tr>`;
  const body = rows
    .map((row) => {
      const cells = splitTableRow(row);
      while (cells.length < headCells.length) cells.push("");
      return `<tr>${cells
        .slice(0, headCells.length)
        .map((c, i) => cellHtml("td", c, i))
        .join("")}</tr>`;
    })
    .join("");
  return `<table><thead>${head}</thead>${body ? `<tbody>${body}</tbody>` : ""}</table>`;
}

interface ListLine {
  readonly indent: number;
  readonly ordered: boolean;
  readonly start: number;
  readonly text: string;
}

/** Render consecutive list lines (already parsed) as nested `<ul>`/`<ol>`. */
function renderList(items: readonly ListLine[]): string {
  let pos = 0;
  const renderLevel = (indent: number): string => {
    const first = items[pos]!;
    const tag = first.ordered ? "ol" : "ul";
    const startAttr = first.ordered && first.start !== 1 ? ` start="${first.start}"` : "";
    let html = `<${tag}${startAttr}>`;
    while (pos < items.length && items[pos]!.indent >= indent) {
      const item = items[pos]!;
      if (item.indent > indent) {
        // Deeper item without a parent at this level: nest it in the previous item.
        html += renderLevel(item.indent);
        continue;
      }
      if (item.ordered !== first.ordered) break;
      pos++;
      let li = renderListItemText(item.text);
      if (pos < items.length && items[pos]!.indent > indent) {
        li += renderLevel(items[pos]!.indent);
      }
      html += `<li>${li}</li>`;
    }
    return `${html}</${tag}>`;
  };
  let html = "";
  while (pos < items.length) {
    html += renderLevel(items[pos]!.indent);
  }
  return html;
}

function renderListItemText(text: string): string {
  const task = /^\[([ xX])\]\s+(.*)$/s.exec(text);
  const render = (t: string): string =>
    t.split("\n").map(renderInlineMarkdown).join("<br>");
  if (task) {
    const box = task[1] === " " ? "☐" : "☑";
    return `${box} ${render(task[2]!)}`;
  }
  return render(text);
}

/** Convert a Markdown block (question, solution, explanation, …) to Anki-ready HTML. */
export function markdownToAnkiHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let paragraph: string[] = [];

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    blocks.push(`<p>${paragraph.map((l) => renderInlineMarkdown(l.trim())).join("<br>")}</p>`);
    paragraph = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    if (line.trim() === "") {
      flushParagraph();
      i++;
      continue;
    }

    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      flushParagraph();
      const marker = fence[1]!;
      const lang = fence[2] ?? "";
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(marker)) {
        code.push(lines[i]!);
        i++;
      }
      i++; // closing fence (or end of text)
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
      blocks.push(`<pre><code${cls}>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }

    // Display math on its own lines: $$ … $$
    if (line.trim().startsWith("$$")) {
      const firstRest = line.trim().slice(2);
      const closesOnSameLine = firstRest.trim().endsWith("$$") && firstRest.trim().length >= 2;
      if (!closesOnSameLine) {
        const body: string[] = firstRest.trim() ? [firstRest] : [];
        let j = i + 1;
        while (j < lines.length && !lines[j]!.trim().endsWith("$$")) {
          body.push(lines[j]!);
          j++;
        }
        if (j < lines.length) {
          flushParagraph();
          const last = lines[j]!.trim().slice(0, -2);
          if (last.trim()) body.push(last);
          blocks.push(`<div>\\[${escapeHtml(body.join("\n").trim())}\\]</div>`);
          i = j + 1;
          continue;
        }
      }
    }

    const heading = HEADING.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push(`<p><b>${renderInlineMarkdown(heading[2]!)}</b></p>`);
      i++;
      continue;
    }

    if (RULE.test(line)) {
      flushParagraph();
      blocks.push("<hr>");
      i++;
      continue;
    }

    if (/^ {0,3}>/.test(line)) {
      flushParagraph();
      const quoted: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) {
        quoted.push(lines[i]!.replace(/^ {0,3}> ?/, ""));
        i++;
      }
      // Obsidian callouts: "[!note] Title" → bold title.
      const callout = /^\[!([^\]]+)\][+-]?\s*(.*)$/.exec(quoted[0] ?? "");
      if (callout) {
        quoted[0] = callout[2] ? `**${callout[2]}**` : "";
      }
      blocks.push(`<blockquote>${markdownToAnkiHtml(quoted.join("\n"))}</blockquote>`);
      continue;
    }

    const next = lines[i + 1];
    if (line.includes("|") && next?.includes("|") && TABLE_SEPARATOR.test(next)) {
      flushParagraph();
      const header = line;
      const separator = lines[i + 1]!;
      const rows: string[] = [];
      i += 2;
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim() !== "") {
        rows.push(lines[i]!);
        i++;
      }
      blocks.push(renderTable(header, separator, rows));
      continue;
    }

    if (LIST_ITEM.test(line)) {
      flushParagraph();
      const items: ListLine[] = [];
      while (i < lines.length) {
        const current = lines[i]!;
        const match = LIST_ITEM.exec(current);
        if (match) {
          const marker = match[2]!;
          const ordered = /\d/.test(marker);
          items.push({
            indent: indentWidth(match[1]!),
            ordered,
            start: ordered ? Number.parseInt(marker, 10) : 1,
            text: match[3]!,
          });
          i++;
        } else if (current.trim() !== "" && /^\s+/.test(current) && items.length > 0) {
          // Continuation line of the previous item.
          const prev = items[items.length - 1]!;
          items[items.length - 1] = { ...prev, text: `${prev.text}\n${current.trim()}` };
          i++;
        } else {
          break;
        }
      }
      blocks.push(renderList(items));
      continue;
    }

    paragraph.push(line);
    i++;
  }
  flushParagraph();
  return blocks.join("\n");
}

/** Like `markdownToAnkiHtml`, but a single paragraph is returned without its `<p>` wrapper. */
export function markdownToAnkiInlineHtml(markdown: string): string {
  const html = markdownToAnkiHtml(markdown);
  const single = /^<p>([^]*)<\/p>$/.exec(html);
  return single && !single[1]!.includes("<p>") ? single[1]! : html;
}

// ---------------------------------------------------------------------------
// Tags, decks and cards
// ---------------------------------------------------------------------------

/**
 * Anki tags cannot contain whitespace. Leading `#` is dropped and Obsidian's nested tags
 * (`topic/sub`) become Anki's hierarchical tags (`topic::sub`).
 */
export function sanitizeAnkiTag(tag: string): string {
  return tag
    .trim()
    .replace(/^#+/, "")
    .replace(/\s+/g, "_")
    .replace(/\//g, "::")
    .replace(/["]/g, "");
}

export function ankiIdTag(questionId: string): string {
  return `${ANKI_ID_TAG_PREFIX}${questionId}`;
}

export function buildAnkiTags(quiz: Pick<Quiz, "quizId" | "tags">, question: Question): string[] {
  const raw = [ANKI_BASE_TAG, ankiIdTag(question.questionId), quiz.quizId, ...quiz.tags, ...question.tags];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const tag of raw.map(sanitizeAnkiTag)) {
    const key = tag.toLowerCase();
    if (tag && !seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
  }
  return tags;
}

/** Anki deck names use `::` as separator, so it must not appear inside one level. */
function deckPart(part: string): string {
  return part.replace(/::/g, ":").replace(/\s+/g, " ").trim();
}

/**
 * Target deck: `[root deck, subject, set title]`, empty levels skipped. Sets at the vault root
 * (no subject folder) go under `Mockdown Exams` so they don't clutter Anki's top level.
 */
export function buildAnkiDeckName(
  rootDeck: string,
  subjectLabel: string | null | undefined,
  quizTitle: string,
): string {
  const root = rootDeck
    .split("::")
    .map(deckPart)
    .filter((p) => p !== "")
    .join("::");
  const subject = deckPart(subjectLabel ?? "") || ANKI_FALLBACK_DECK;
  return [root, subject, deckPart(quizTitle)].filter((p) => p !== "").join("::");
}

/** Subject label for a set, or null at the vault root (see `resolveQuizSubject`). */
export function ankiSubjectLabel(quiz: Pick<Quiz, "path">): string | null {
  const subject = resolveQuizSubject(quiz);
  return subject.folder ? subject.name : null;
}

export function deckNameForQuiz(rootDeck: string, quiz: Pick<Quiz, "path" | "title">): string {
  return buildAnkiDeckName(rootDeck, ankiSubjectLabel(quiz), quiz.title);
}

function section(label: string, bodyHtml: string, cls = ""): string {
  const extra = cls ? ` ${cls}` : "";
  return `<div class="mse-label">${escapeHtml(label)}</div>\n<div class="mse-section${extra}">${bodyHtml}</div>`;
}

function frontHeader(question: Question): string {
  const parts = [`<span class="mse-id">${escapeHtml(question.questionId)}</span>`];
  if (question.title) {
    parts.push(escapeHtml(question.title));
  }
  let html = parts.join(" · ");
  if (question.type === "free" && question.points > 0) {
    html += `<span class="mse-badge">${question.points} pt${question.points === 1 ? "" : "s"}</span>`;
  }
  return `<div class="mse-head">${html}</div>`;
}

function backFooter(quiz: Pick<Quiz, "title">, question: Question): string {
  const parts: string[] = [];
  if (question.reference) {
    parts.push(`Reference: ${markdownToAnkiInlineHtml(question.reference)}`);
  }
  parts.push(`Source: ${escapeHtml(quiz.title)}`);
  return `<div class="mse-foot">${parts.join(" · ")}</div>`;
}

/** Build the Anki note for one question of a set. */
export function buildAnkiCard(
  quiz: Pick<Quiz, "quizId" | "title" | "tags">,
  question: Question,
): AnkiCard {
  const front: string[] = [frontHeader(question)];
  front.push(`<div class="mse-question">${markdownToAnkiHtml(question.questionMd)}</div>`);

  const back: string[] = [];
  if (question.type === "mc") {
    const options = question.options.map((opt, i) => ({
      letter: MC_LETTERS[i] ?? String(i + 1),
      html: markdownToAnkiInlineHtml(opt.text),
      correct: opt.correct,
    }));
    front.push(
      `<ul class="mse-options">${options
        .map((o) => `<li><span class="mse-letter">${o.letter})</span> ${o.html}</li>`)
        .join("")}</ul>`,
    );
    const correct = options.filter((o) => o.correct);
    back.push(
      section(
        correct.length === 1 ? "Correct answer" : "Correct answers",
        correct
          .map(
            (o) =>
              `<div class="mse-correct">✓ <span class="mse-letter">${o.letter})</span> ${o.html}</div>`,
          )
          .join(""),
      ),
    );
  } else if (question.solutionMd) {
    back.push(section("Solution", markdownToAnkiHtml(question.solutionMd)));
  } else if (question.rubricMd) {
    back.push(section("Grading rubric", markdownToAnkiHtml(question.rubricMd)));
  }

  if (question.explanationMd) {
    back.push(section("Explanation", markdownToAnkiHtml(question.explanationMd), "mse-explanation"));
  }
  back.push(backFooter(quiz, question));

  return {
    questionId: question.questionId,
    frontHtml: front.join("\n"),
    backHtml: back.join("\n"),
    tags: buildAnkiTags(quiz, question),
  };
}
