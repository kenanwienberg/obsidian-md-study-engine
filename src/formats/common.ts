/** Shared helper functions for YAML frontmatter, sections, and properties. */

import { parse as parseYaml, YAMLParseError } from "yaml";

export const ID_PATTERN = /^[a-z0-9-]+$/;
export const FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
export const PROPERTY_STRICT_PATTERN = /^- ([a-zA-Z0-9_-]+):\s*(.*)$/;
export const PROPERTY_TOLERANT_PATTERN = /^- ([^:]+?):\s*(.*)$/;

const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

const LEGACY_DOC_TYPE_MAP: Readonly<Record<string, string>> = {
  sitzung: "session",
  bewertung: "review",
  fehlertypen: "error_types",
  auswertung: "analytics",
};

export interface FormatError {
  readonly message: string;
  readonly path: string | null;
  readonly line: number | null;
  readonly questionId: string | null;
}

export function createFormatError(
  message: string,
  path: string | null = null,
  line: number | null = null,
  questionId: string | null = null,
): FormatError {
  return { message, path, line, questionId };
}

export function formatErrorToString(error: FormatError): string {
  const parts: string[] = [];
  if (error.path !== null) {
    const loc = error.line !== null ? `${error.path}:${error.line}` : error.path;
    parts.push(loc);
  } else if (error.line !== null) {
    parts.push(`Line ${error.line}`);
  }
  if (error.questionId) {
    parts.push(`[${error.questionId}]`);
  }
  const prefix = parts.join(" ");
  return prefix ? `${prefix}: ${error.message}` : error.message;
}

export class FormatException extends Error {
  readonly errors: readonly FormatError[];

  constructor(errors: readonly FormatError[]) {
    super(errors.map(formatErrorToString).join("\n"));
    this.name = "FormatException";
    this.errors = errors;
  }
}

export type NumberedLine = readonly [lineNo: number, text: string];

export interface Subsection {
  heading: string;
  line: number;
  lines: NumberedLine[];
}

export interface Section {
  heading: string;
  line: number;
  headerLines: NumberedLine[];
  subsections: Subsection[];
}

export function subsectionContent(sub: Subsection): string {
  const raw = sub.lines.map(([, text]) => text);
  while (raw.length > 0 && raw[0]!.trim() === "") {
    raw.shift();
  }
  while (raw.length > 0 && raw[raw.length - 1]!.trim() === "") {
    raw.pop();
  }
  return raw.join("\n");
}

export function normalizeText(text: string): string {
  const withoutBom = text.startsWith("\ufeff") ? text.slice(1) : text;
  return withoutBom.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function parseFrontmatter(
  text: string,
  path: string | null = null,
): { data: Record<string, unknown>; body: NumberedLine[] } {
  const norm = normalizeText(text);
  const lines = norm.split("\n");
  if (lines.length === 0 || lines[0]!.trim() !== "---") {
    throw new FormatException([
      createFormatError("Missing frontmatter (file must start with '---').", path, 1),
    ]);
  }

  let endIdx: number | null = null;
  for (let idx = 1; idx < lines.length; idx++) {
    if (lines[idx]!.trim() === "---") {
      endIdx = idx;
      break;
    }
  }

  if (endIdx === null) {
    throw new FormatException([
      createFormatError("Unclosed frontmatter (missing closing '---').", path, 1),
    ]);
  }

  const yamlText = lines.slice(1, endIdx).join("\n");
  let data: unknown;
  try {
    data = parseYaml(yamlText);
  } catch (exc: unknown) {
    let line = 2;
    if (exc instanceof YAMLParseError && exc.linePos && exc.linePos[0]) {
      line = exc.linePos[0].line + 1;
    }
    const msg = exc instanceof Error ? exc.message : String(exc);
    throw new FormatException([
      createFormatError(`Invalid YAML in frontmatter: ${msg}`, path, line),
    ]);
  }

  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new FormatException([
      createFormatError("Frontmatter must be a YAML mapping (key: value).", path, 2),
    ]);
  }

  const body: NumberedLine[] = [];
  for (let i = endIdx + 1; i < lines.length; i++) {
    body.push([i + 1, lines[i]!]);
  }
  return { data: data as Record<string, unknown>, body };
}

/**
 * Canonical document type of an `exam:` (or legacy `lernapp:`) frontmatter value, with legacy
 * German names mapped (`sitzung` -> `session`, ...). `null` when it is not a string.
 */
export function normalizeDocumentType(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const raw = value.trim();
  return Object.prototype.hasOwnProperty.call(LEGACY_DOC_TYPE_MAP, raw)
    ? LEGACY_DOC_TYPE_MAP[raw]!
    : raw;
}

/** Document type declared in parsed frontmatter (`exam`, falling back to legacy `lernapp`). */
export function documentTypeFromFrontmatter(
  fm: Readonly<Record<string, unknown>> | null | undefined,
): string | null {
  if (!fm) {
    return null;
  }
  return normalizeDocumentType(fm["exam"] !== undefined ? fm["exam"] : fm["lernapp"]);
}

/** Non-empty `session_id` (or legacy `sitzung_id`) from parsed frontmatter, trimmed. */
export function sessionIdFromFrontmatter(
  fm: Readonly<Record<string, unknown>> | null | undefined,
): string | null {
  const sid: unknown = fm?.["session_id"] ?? fm?.["sitzung_id"];
  if (typeof sid === "string" && sid.trim().length > 0) {
    return sid.trim();
  }
  return null;
}

export function detectDocumentType(text: string): string | null {
  let fm: Record<string, unknown>;
  try {
    fm = parseFrontmatter(text).data;
  } catch (exc: unknown) {
    if (exc instanceof FormatException) {
      return null;
    }
    throw exc;
  }
  return documentTypeFromFrontmatter(fm);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function checkFenceToggle(
  line: string,
  activeChar: string | null,
  activeLen: number,
): [string | null, number] {
  if (activeChar === null) {
    const match = FENCE_PATTERN.exec(line);
    if (!match) {
      return [null, 0];
    }
    const marker = match[1]!;
    const info = match[2] ?? "";
    if (marker[0] === "`" && info.includes("`")) {
      return [null, 0];
    }
    return [marker[0]!, marker.length];
  }

  const closePattern = new RegExp(`^ {0,3}${escapeRegExp(activeChar)}{${activeLen},}[ \\t]*$`);
  if (closePattern.test(line)) {
    return [null, 0];
  }
  return [activeChar, activeLen];
}

export function splitSections(bodyLines: readonly NumberedLine[]): {
  preamble: NumberedLine[];
  sections: Section[];
} {
  const preamble: NumberedLine[] = [];
  const sections: Section[] = [];
  let currentH2: Section | null = null;
  let currentH3: Subsection | null = null;

  let fenceChar: string | null = null;
  let fenceLen = 0;

  for (const [lineNo, line] of bodyLines) {
    const inFenceBefore = fenceChar !== null;
    [fenceChar, fenceLen] = checkFenceToggle(line, fenceChar, fenceLen);
    const inFence = inFenceBefore || fenceChar !== null;

    if (!inFence && line.startsWith("### ") && !line.startsWith("#### ")) {
      if (currentH2 === null) {
        preamble.push([lineNo, line]);
      } else {
        currentH3 = {
          heading: line.slice(4).trim(),
          line: lineNo,
          lines: [],
        };
        currentH2.subsections.push(currentH3);
      }
      continue;
    }

    if (!inFence && line.startsWith("## ") && !line.startsWith("### ")) {
      currentH2 = {
        heading: line.slice(3).trim(),
        line: lineNo,
        headerLines: [],
        subsections: [],
      };
      currentH3 = null;
      sections.push(currentH2);
      continue;
    }

    if (currentH3 !== null) {
      currentH3.lines.push([lineNo, line]);
    } else if (currentH2 !== null) {
      currentH2.headerLines.push([lineNo, line]);
    } else {
      preamble.push([lineNo, line]);
    }
  }

  return { preamble, sections };
}

export function stripInlineDecoration(text: string): string {
  let result = text.trim();
  while (true) {
    const prev = result;
    if (result.length >= 4 && result.startsWith("**") && result.endsWith("**")) {
      result = result.slice(2, -2).trim();
    } else if (result.length >= 4 && result.startsWith("__") && result.endsWith("__")) {
      result = result.slice(2, -2).trim();
    } else if (result.length >= 2 && result.startsWith("`") && result.endsWith("`")) {
      result = result.slice(1, -1).trim();
    }
    if (result === prev) {
      break;
    }
  }
  return result;
}

export function parseProperty(
  line: string,
  tolerant = false,
): [key: string, value: string] | null {
  if (!tolerant) {
    const match = PROPERTY_STRICT_PATTERN.exec(line);
    if (!match) {
      return null;
    }
    return [match[1]!.trim(), (match[2] ?? "").trim()];
  }

  const match = PROPERTY_TOLERANT_PATTERN.exec(line);
  if (!match) {
    return null;
  }
  const key = stripInlineDecoration(match[1]!).toLowerCase();
  if (!/^[a-z0-9_-]+$/.test(key)) {
    return null;
  }
  return [key, (match[2] ?? "").trim()];
}

export function parseNumber(text: string): number | null {
  const cleaned = text.trim().replace(",", ".");
  if (!NUMBER_PATTERN.test(cleaned)) {
    return null;
  }
  const val = Number(cleaned);
  if (!Number.isFinite(val)) {
    return null;
  }
  return val;
}

export function parsePointsValue(text: string): number | null {
  const cleaned = stripInlineDecoration(text);
  const slashIdx = cleaned.indexOf("/");
  if (slashIdx !== -1) {
    const numerator = parseNumber(cleaned.slice(0, slashIdx));
    const denominator = parseNumber(cleaned.slice(slashIdx + 1));
    if (numerator === null || denominator === null) {
      return null;
    }
    return numerator;
  }
  return parseNumber(cleaned);
}

export function formatNumber(value: number): string {
  if (Number.isInteger(value)) {
    return String(value);
  }
  return String(Number(value.toPrecision(6)));
}

export function parseTagsList(value: unknown): string[] {
  if (value === null || value === undefined) {
    return [];
  }
  let raw: string[];
  if (typeof value === "string") {
    raw = value.split(",");
  } else if (Array.isArray(value)) {
    raw = value.map((item) => String(item));
  } else {
    throw new Error("Tags must be a list or string.");
  }

  const result: string[] = [];
  for (const tag of raw) {
    const cleaned = stripInlineDecoration(tag);
    if (cleaned && !result.includes(cleaned)) {
      result.push(cleaned);
    }
  }
  return result;
}

export function mergeTags(base: readonly string[], extra: readonly string[]): string[] {
  const result = [...base];
  for (const tag of extra) {
    if (tag && !result.includes(tag)) {
      result.push(tag);
    }
  }
  return result;
}

export function valueAsIsoString(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value).trim();
}

export function checkFormatVersion(
  fm: Record<string, unknown>,
  path: string | null = null,
): { version: number | null; errors: FormatError[] } {
  if (!Object.prototype.hasOwnProperty.call(fm, "format")) {
    return { version: null, errors: [] };
  }
  const value = fm["format"];
  if (typeof value !== "number" || !Number.isInteger(value) || value !== 1) {
    return {
      version: null,
      errors: [
        createFormatError(
          `Unsupported format version 'format: ${String(value)}' (expected: 1).`,
          path,
          2,
        ),
      ],
    };
  }
  return { version: value, errors: [] };
}

const YAML_SPECIAL_START = new Set([
  " ",
  "\t",
  "-",
  "?",
  ":",
  "[",
  "]",
  "{",
  "}",
  "#",
  "&",
  "*",
  "!",
  "|",
  ">",
  "'",
  '"',
  "%",
  "@",
  "`",
]);

const YAML_RESERVED_WORDS = new Set([
  "true",
  "false",
  "null",
  "yes",
  "no",
  "on",
  "off",
  "~",
]);

export function scalarToString(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return "";
}

export function formatYamlValue(value: unknown): string {
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return Number.isInteger(value) ? String(value) : formatNumber(value);
  }
  const text = scalarToString(value);
  if (text === "") {
    return '""';
  }
  const firstChar = text[0]!;
  const lastChar = text[text.length - 1]!;
  const needsQuotes =
    YAML_SPECIAL_START.has(firstChar) ||
    lastChar === " " ||
    lastChar === "\t" ||
    text.includes(": ") ||
    text.includes(" #") ||
    text.includes("\n") ||
    YAML_RESERVED_WORDS.has(text.toLowerCase());

  if (needsQuotes) {
    const escaped = text
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\n/g, "\\n");
    return `"${escaped}"`;
  }
  return text;
}
