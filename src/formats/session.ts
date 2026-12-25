/** Parser and lossless round-trip writer for session Markdown files. */

import {
  type FormatError,
  FormatException,
  type NumberedLine,
  checkFormatVersion,
  createFormatError,
  formatNumber,
  formatYamlValue,
  normalizeDocumentType,
  parseFrontmatter,
  parseNumber,
  parseProperty,
  parseTagsList,
  scalarToString,
  splitSections,
  subsectionContent,
  valueAsIsoString,
} from "./common";
import type {
  Answer,
  McResult,
  Question,
  QuestionType,
  Quiz,
  ReportedQuestion,
  Session,
  SessionMode,
  SessionStatus,
} from "./models";

export const DEFAULT_APP_VERSION = "0.1.0";
export const NO_ANSWER_MARKER = "_(no answer)_";
export const LEGACY_NO_ANSWER_MARKER = "_(keine Antwort)_";
export const MC_LETTERS = "ABCDEFGHI";

const REPORTED_WITH_REASON_PATTERN = /^- ([a-z0-9-]+)\s+\(([^)]+)\):\s*(.*)$/;
const REPORTED_NO_REASON_PATTERN = /^- ([a-z0-9-]+):\s*(.*)$/;
const ISO_HEADING_PATTERN = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/;

const MODE_ALIAS_MAP: Readonly<Record<string, SessionMode>> = {
  exam: "exam",
  klausur: "exam",
  practice: "practice",
  uebung: "practice",
};

const STATUS_ALIAS_MAP: Readonly<Record<string, SessionStatus>> = {
  in_progress: "in_progress",
  in_bearbeitung: "in_progress",
  submitted: "submitted",
  abgegeben: "submitted",
};

const TYPE_ALIAS_MAP: Readonly<Record<string, QuestionType>> = {
  mc: "mc",
  free: "free",
  frei: "free",
  card: "card",
  karte: "card",
};

const RESULT_ALIAS_MAP: Readonly<Record<string, McResult>> = {
  correct: "correct",
  richtig: "correct",
  incorrect: "incorrect",
  falsch: "incorrect",
};

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** Canonical session status for a frontmatter `status` value (legacy German names included). */
export function normalizeSessionStatus(value: unknown): SessionStatus | null {
  if (typeof value !== "string") {
    return null;
  }
  const raw = value.trim();
  return hasOwn(STATUS_ALIAS_MAP, raw) ? STATUS_ALIAS_MAP[raw]! : null;
}

/** The parts of an answer that reveal the solution: MC answer letters, reference solution, rubric. */
export interface AnswerKey {
  readonly correct: string[];
  readonly solutionMd: string | null;
  readonly rubricMd: string | null;
}

/** Answer key of a source question, in the shape stored on a submitted session answer. */
export function answerKeyForQuestion(question: Question): AnswerKey {
  if (question.type === "mc") {
    return {
      correct: question.options
        .map((opt, optIdx) => (opt.correct ? MC_LETTERS[optIdx]! : null))
        .filter((letter): letter is string => letter !== null),
      solutionMd: null,
      rubricMd: null,
    };
  }
  return { correct: [], solutionMd: question.solutionMd, rubricMd: question.rubricMd };
}

function normalizeForHash(text: string | null): string | null {
  if (text === null) {
    return null;
  }
  return text.replace(/\r\n/g, "\n").trim();
}

function fnv1a32(input: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Lightweight deterministic fingerprint of a source question's grading-relevant content
 * (type, points, prompt, options + answer key, solution, rubric). Stored on in-progress
 * answers to detect mid-session edits without revealing the solution in the note.
 */
export function computeQuestionHash(question: Question): string {
  const payload = JSON.stringify({
    v: 1,
    type: question.type,
    points: formatNumber(question.points),
    prompt: normalizeForHash(question.questionMd),
    options:
      question.type === "mc"
        ? question.options.map((opt) => [opt.correct ? 1 : 0, normalizeForHash(opt.text)])
        : null,
    solution: question.type === "mc" ? null : normalizeForHash(question.solutionMd),
    rubric: question.type === "mc" ? null : normalizeForHash(question.rubricMd),
  });
  const hi = fnv1a32(payload, 0x811c9dc5).toString(16).padStart(8, "0");
  const lo = fnv1a32(`\u0000${payload}`, 0x050c5d1f).toString(16).padStart(8, "0");
  return `${hi}${lo}`;
}

export interface SourceQuestionDrift {
  readonly questionId: string;
  readonly answerId: string;
  readonly questionNumber: number;
}

/**
 * Detect source quiz questions whose grading-relevant content changed since the session started.
 * Backward-compatible: answers without a stored `sourceHash` are skipped.
 */
export function detectSourceQuestionDrift(
  session: Session,
  sourceQuestionsById: ReadonlyMap<string, Question>,
): SourceQuestionDrift[] {
  const drifted: SourceQuestionDrift[] = [];
  session.answers.forEach((answer, index) => {
    if (!answer.sourceHash) {
      return;
    }
    const source = sourceQuestionsById.get(answer.questionId);
    if (!source) {
      return;
    }
    if (computeQuestionHash(source) !== answer.sourceHash) {
      drifted.push({
        questionId: answer.questionId,
        answerId: answer.answerId,
        questionNumber: index + 1,
      });
    }
  });
  return drifted;
}

export function formatSourceDriftList(drifted: readonly SourceQuestionDrift[]): string {
  return drifted.map((d) => `Q${d.questionNumber} (${d.questionId})`).join(", ");
}

/**
 * Copy the answer key from the source questions onto every answer, right before grading.
 * In-progress session notes carry no answer key (so the note itself cannot spoil the exam);
 * sessions written by older versions do, and keep it when their source question is gone.
 * Returns the question IDs of MC answers that still have no key and so cannot be auto-graded.
 */
export function applyAnswerKey(
  session: Session,
  sourceQuestionsById: ReadonlyMap<string, Question>,
): string[] {
  const ungradable: string[] = [];
  for (const answer of session.answers) {
    const source = sourceQuestionsById.get(answer.questionId);
    if (source && source.type === answer.type) {
      const key = answerKeyForQuestion(source);
      answer.correct = [...key.correct];
      answer.solutionMd = key.solutionMd;
      answer.rubricMd = key.rubricMd;
    }
    if (answer.type === "mc" && answer.correct.length === 0) {
      ungradable.push(answer.questionId);
    }
  }
  return ungradable;
}

export function encodeAnswerQuote(text: string | null): string {
  if (text === null || text === "") {
    return `> ${NO_ANSWER_MARKER}`;
  }
  return text
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
}

export function decodeAnswerQuote(lines: readonly NumberedLine[]): string | null {
  const raw = lines.map(([, text]) => text);
  while (raw.length > 0 && raw[0]!.trim() === "") {
    raw.shift();
  }
  while (raw.length > 0 && raw[raw.length - 1]!.trim() === "") {
    raw.pop();
  }
  if (raw.length === 0) {
    return null;
  }
  if (
    raw.length === 1 &&
    (raw[0]!.trim() === `> ${NO_ANSWER_MARKER}` ||
      raw[0]!.trim() === `> ${LEGACY_NO_ANSWER_MARKER}`)
  ) {
    return null;
  }

  return raw
    .map((line) => {
      if (line === ">") {
        return "";
      }
      if (line.startsWith("> ")) {
        return line.slice(2);
      }
      if (line.startsWith(">")) {
        return line.slice(1);
      }
      return line;
    })
    .join("\n");
}

function formatStartedHeading(startedIso: string): string {
  const match = ISO_HEADING_PATTERN.exec(startedIso.trim());
  if (match) {
    return `${match[1]} ${match[2]}`;
  }
  return startedIso;
}

export function formatMcQuestionCopy(question: Question): string {
  const optLines = question.options.map((opt, idx) => `${MC_LETTERS[idx]}. ${opt.text}`);
  if (optLines.length === 0) {
    return question.questionMd;
  }
  return `${question.questionMd}\n\n${optLines.join("\n")}`;
}

const MC_COPY_OPTION_LINE = /^([A-I])\.\s+(.+)$/;

/**
 * Split a session MC `questionCopyMd` back into prompt markdown and canonical options.
 * Used as fallback when opening/resuming a session file whose source quiz was moved or edited.
 */
export function extractMcPromptAndOptions(
  questionCopyMd: string,
): { promptMd: string; options: Array<{ letter: string; text: string }> } {
  const lines = questionCopyMd.split("\n");
  const trailingOptions: Array<{ letter: string; text: string }> = [];

  let idx = lines.length - 1;
  while (idx >= 0 && lines[idx]!.trim() === "") {
    idx--;
  }

  while (idx >= 0) {
    const match = MC_COPY_OPTION_LINE.exec(lines[idx]!);
    if (!match) {
      break;
    }
    trailingOptions.unshift({ letter: match[1]!, text: match[2]!.trim() });
    idx--;
  }

  if (trailingOptions.length < 2) {
    return { promptMd: questionCopyMd, options: [] };
  }

  const promptLines = lines.slice(0, idx + 1);
  while (promptLines.length > 0 && promptLines[promptLines.length - 1]!.trim() === "") {
    promptLines.pop();
  }

  return {
    promptMd: promptLines.join("\n"),
    options: trailingOptions,
  };
}

/**
 * Build a new `in_progress` session from a quiz. By default the answers carry no answer key
 * (`correct`, reference solution, rubric): it is added from the source quiz on submit via
 * `applyAnswerKey`, so an in-progress session note never contains the solutions.
 */
export function createSessionFromQuiz(
  quiz: Quiz,
  sessionId: string,
  startedAt: string,
  mode: SessionMode = "exam",
  appVersion: string = DEFAULT_APP_VERSION,
  options: { readonly includeAnswerKey?: boolean } = {},
): Session {
  const answers: Answer[] = quiz.questions.map((question, idx) => {
    const key: AnswerKey = options.includeAnswerKey
      ? answerKeyForQuestion(question)
      : { correct: [], solutionMd: null, rubricMd: null };
    return {
      answerId: `${sessionId}#${String(idx + 1).padStart(3, "0")}`,
      questionId: question.questionId,
      type: question.type,
      questionCopyMd: question.type === "mc" ? formatMcQuestionCopy(question) : question.questionMd,
      tags: [...question.tags],
      maxPoints: question.points,
      reference: question.reference,
      durationS: null,
      answerText: null,
      selected: [],
      correct: [...key.correct],
      result: null,
      selfRating: null,
      guessed: false,
      solutionMd: key.solutionMd,
      rubricMd: key.rubricMd,
      sourceHash: computeQuestionHash(question),
    };
  });

  return {
    sessionId,
    quizId: quiz.quizId,
    quizTitle: quiz.title,
    mode,
    status: "in_progress",
    startedAt,
    submittedAt: null,
    timeMin: quiz.timeMin,
    overtimeS: null,
    durationS: null,
    appVersion,
    formatVersion: 1,
    answers,
    reported: [],
    path: null,
  };
}

/**
 * Auto-grade all MC answers deterministically (exact match required for multi-select).
 * An MC answer without an answer key (source question not found) stays ungraded (`result: null`).
 */
export function gradeMcAnswers(session: Session): void {
  for (const answer of session.answers) {
    if (answer.type !== "mc") {
      continue;
    }
    if (answer.correct.length === 0) {
      answer.result = null;
      continue;
    }
    const sel = [...answer.selected].sort();
    const cor = [...answer.correct].sort();
    const exactMatch = sel.length === cor.length && sel.every((val, i) => val === cor[i]);
    answer.result = exactMatch ? "correct" : "incorrect";
  }
}

/** Deterministic Fisher-Yates permutation of [0..count-1] derived from a string seed. */
export function deterministicShuffleOrder(count: number, seed: string): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  if (count <= 1) {
    return order;
  }

  // FNV-1a 32-bit hash -> Mulberry32 PRNG
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;

  const nextRandom = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(nextRandom() * (i + 1));
    const tmp = order[i]!;
    order[i] = order[j]!;
    order[j] = tmp;
  }

  return order;
}

/** Format a local-timezone ISO-8601 timestamp (YYYY-MM-DDTHH:MM:SS+HH:MM). */
export function formatLocalIsoTimestamp(date: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());

  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const absOffset = Math.abs(offsetMin);
  const offH = pad(Math.floor(absOffset / 60));
  const offM = pad(absOffset % 60);

  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}${sign}${offH}:${offM}`;
}

/** Build the base session ID: YYYY-MM-DD_HHMM_<quiz_id>. */
export function generateSessionIdBase(quizId: string, date: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  return `${year}-${month}-${day}_${hours}${minutes}_${quizId}`;
}

function parseLettersList(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim().toUpperCase())
    .filter((part) => part.length > 0);
}

export function parseSession(text: string, path: string | null = null): Session {
  const { data: fm, body } = parseFrontmatter(text, path);
  const errors: FormatError[] = [];

  const docType = hasOwn(fm, "exam") ? fm["exam"] : fm["lernapp"];
  if (normalizeDocumentType(docType) !== "session") {
    errors.push(
      createFormatError(
        `Frontmatter must contain 'exam: session' (found: ${JSON.stringify(docType)}).`,
        path,
        2,
      ),
    );
  }

  const { version: fmtVersion, errors: fmtErrors } = checkFormatVersion(fm, path);
  errors.push(...fmtErrors);

  const reqStr = (primary: string, legacy: string, isIso = false): string => {
    const val = hasOwn(fm, primary) ? fm[primary] : fm[legacy];
    const str = scalarToString(val).trim();
    if (val === null || val === undefined || str === "") {
      errors.push(createFormatError(`Required frontmatter field '${primary}' is missing.`, path, 2));
      return "";
    }
    return isIso ? valueAsIsoString(val) : str;
  };

  const sessionId = reqStr("session_id", "sitzung_id");
  const quizId = reqStr("quiz_id", "quiz_id");
  const quizTitle = reqStr("quiz_title", "quiz_titel");
  const startedAt = reqStr("started_at", "start", true);

  const modeRaw = scalarToString(hasOwn(fm, "mode") ? fm["mode"] : fm["modus"]).trim();
  let mode: SessionMode = "exam";
  if (MODE_ALIAS_MAP[modeRaw] === undefined) {
    errors.push(
      createFormatError(`Invalid mode '${modeRaw}' (allowed: exam, practice).`, path, 2),
    );
  } else {
    mode = MODE_ALIAS_MAP[modeRaw]!;
  }

  const statusRaw = scalarToString(fm["status"]).trim();
  let status: SessionStatus = "in_progress";
  const normalizedStatus = normalizeSessionStatus(statusRaw);
  if (normalizedStatus === null) {
    errors.push(
      createFormatError(
        `Invalid status '${statusRaw}' (allowed: in_progress, submitted).`,
        path,
        2,
      ),
    );
  } else {
    status = normalizedStatus;
  }

  const subRaw = hasOwn(fm, "submitted_at") ? fm["submitted_at"] : fm["abgabe"];
  const submittedAt =
    subRaw !== null && subRaw !== undefined ? valueAsIsoString(subRaw) : null;

  const optInt = (primary: string, legacy: string): number | null => {
    const key = hasOwn(fm, primary) ? primary : hasOwn(fm, legacy) ? legacy : null;
    if (key === null || fm[key] === null || fm[key] === undefined) {
      return null;
    }
    const val = fm[key];
    if (typeof val !== "number" || !Number.isInteger(val)) {
      errors.push(
        createFormatError(
          `Frontmatter field '${key}' must be an integer (found: ${JSON.stringify(val)}).`,
          path,
          2,
        ),
      );
      return null;
    }
    return val;
  };

  const timeMin = optInt("time_min", "zeit_min");
  const overtimeS = optInt("overtime_s", "zeit_ueberschritten_s");
  const durationS = optInt("duration_s", "dauer_s");
  const appVersion = scalarToString(fm["app_version"]).trim() || DEFAULT_APP_VERSION;

  const { sections } = splitSections(body);
  const answers: Answer[] = [];
  const reported: ReportedQuestion[] = [];

  for (const section of sections) {
    const headingNorm = section.heading.trim();
    if (headingNorm === "Summary" || headingNorm === "Statistik") {
      continue;
    }

    if (headingNorm === "Reported Questions" || headingNorm === "Gemeldete Fragen") {
      for (const [lineNo, line] of section.headerLines) {
        if (line.trim() === "") {
          continue;
        }
        const mReason = REPORTED_WITH_REASON_PATTERN.exec(line);
        if (mReason) {
          reported.push({
            questionId: mReason[1]!.trim(),
            reason: mReason[2]!.trim(),
            comment: (mReason[3] ?? "").trim(),
          });
          continue;
        }
        const mPlain = REPORTED_NO_REASON_PATTERN.exec(line);
        if (mPlain) {
          reported.push({
            questionId: mPlain[1]!.trim(),
            reason: null,
            comment: (mPlain[2] ?? "").trim(),
          });
          continue;
        }
        errors.push(
          createFormatError(
            `Invalid entry in '## ${headingNorm}': '${line.trim()}'.`,
            path,
            lineNo,
          ),
        );
      }
      continue;
    }

    const answerId = headingNorm;
    const props = new Map<string, [lineNo: number, value: string]>();
    for (const [lineNo, line] of section.headerLines) {
      if (line.trim() === "") {
        continue;
      }
      const parsed = parseProperty(line, false);
      if (parsed === null) {
        errors.push(
          createFormatError(`Invalid property line '${line.trim()}'.`, path, lineNo, answerId),
        );
        continue;
      }
      props.set(parsed[0], [lineNo, parsed[1]]);
    }

    const getProp = (primary: string, legacy: string): [number, string] | undefined =>
      props.get(primary) ?? props.get(legacy);

    const qIdEntry = getProp("question_id", "frage_id");
    const questionId = qIdEntry ? qIdEntry[1] : "";
    if (!questionId) {
      errors.push(
        createFormatError("Property 'question_id' is missing.", path, section.line, answerId),
      );
    }

    const typeEntry = getProp("type", "typ");
    const typeVal = typeEntry ? typeEntry[1] : "";
    const mappedType = TYPE_ALIAS_MAP[typeVal];
    let qTypeResolved: QuestionType = "free";
    if (mappedType === undefined) {
      errors.push(
        createFormatError(`Invalid question type '${typeVal}'.`, path, section.line, answerId),
      );
    } else {
      qTypeResolved = mappedType;
    }

    const tagsEntry = props.get("tags");
    const tags = tagsEntry ? parseTagsList(tagsEntry[1]) : [];

    let maxPoints = 1.0;
    const mpEntry = getProp("max_points", "max_punkte");
    if (mpEntry) {
      const [pLine, pText] = mpEntry;
      const pVal = parseNumber(pText);
      if (pVal === null || pVal <= 0) {
        errors.push(
          createFormatError(`Invalid value for 'max_points': '${pText}'.`, path, pLine, answerId),
        );
      } else {
        maxPoints = pVal;
      }
    }

    const refEntry = getProp("reference", "fundstelle");
    const reference = refEntry && refEntry[1].trim() !== "" ? refEntry[1].trim() : null;

    const selEntry = getProp("selected", "gewaehlt");
    const selected = selEntry ? parseLettersList(selEntry[1]) : [];

    const corEntry = getProp("correct", "richtig");
    const correct = corEntry ? parseLettersList(corEntry[1]) : [];

    let result: McResult | null = null;
    const resEntry = getProp("result", "ergebnis");
    if (resEntry) {
      const [resLine, resVal] = resEntry;
      const mappedRes = RESULT_ALIAS_MAP[resVal];
      if (mappedRes === undefined) {
        errors.push(
          createFormatError(
            `Invalid result '${resVal}' (expected: correct or incorrect).`,
            path,
            resLine,
            answerId,
          ),
        );
      } else {
        result = mappedRes;
      }
    }

    let guessed = false;
    const gEntry = getProp("guessed", "geraten");
    if (gEntry) {
      const gLower = gEntry[1].trim().toLowerCase();
      guessed = gLower === "yes" || gLower === "ja" || gLower === "true" || gLower === "1";
    }

    let selfRating: number | null = null;
    const srEntry = getProp("self_rating", "selbst");
    if (srEntry) {
      const [sLine, sVal] = srEntry;
      if (/^[1-4]$/.test(sVal.trim())) {
        selfRating = Number(sVal.trim());
      } else {
        errors.push(
          createFormatError(
            `Invalid self-rating 'self_rating: ${sVal}' (expected 1-4).`,
            path,
            sLine,
            answerId,
          ),
        );
      }
    }

    let answerDurationS: number | null = null;
    const durEntry = getProp("duration_s", "dauer_s");
    if (durEntry) {
      const [dLine, dVal] = durEntry;
      if (/^-?\d+$/.test(dVal.trim())) {
        answerDurationS = Number.parseInt(dVal.trim(), 10);
      } else {
        errors.push(
          createFormatError(`Invalid value for 'duration_s': '${dVal}'.`, path, dLine, answerId),
        );
      }
    }

    const hashEntry = props.get("source_hash");
    const sourceHash = hashEntry && hashEntry[1].trim() !== "" ? hashEntry[1].trim() : null;

    const subMap = new Map(section.subsections.map((sub) => [sub.heading, sub]));
    const qSub = subMap.get("Question") ?? subMap.get("Frage");
    const questionCopyMd = qSub ? subsectionContent(qSub) : "";

    const ansSub = subMap.get("Answer") ?? subMap.get("Antwort");
    const answerText = ansSub ? decodeAnswerQuote(ansSub.lines) : null;

    const solSub = subMap.get("Reference Solution") ?? subMap.get("Musterlösung");
    const solutionMd = solSub ? subsectionContent(solSub) : null;

    const rubSub = subMap.get("Grading Rubric") ?? subMap.get("Bewertungskriterien");
    const rubricMd = rubSub ? subsectionContent(rubSub) : null;

    answers.push({
      answerId,
      questionId,
      type: qTypeResolved,
      questionCopyMd,
      tags,
      maxPoints,
      reference,
      durationS: answerDurationS,
      answerText,
      selected,
      correct,
      result,
      selfRating,
      guessed,
      solutionMd,
      rubricMd,
      sourceHash,
    });
  }

  if (errors.length > 0) {
    throw new FormatException(errors);
  }

  return {
    sessionId,
    quizId,
    quizTitle,
    mode,
    status,
    startedAt,
    submittedAt,
    timeMin,
    overtimeS,
    durationS,
    appVersion,
    formatVersion: fmtVersion,
    answers,
    reported,
    path,
  };
}

export function writeSession(session: Session): string {
  const lines: string[] = ["---", "exam: session"];

  if (session.formatVersion !== null) {
    lines.push(`format: ${session.formatVersion}`);
  }
  lines.push(`session_id: ${formatYamlValue(session.sessionId)}`);
  lines.push(`quiz_id: ${formatYamlValue(session.quizId)}`);
  lines.push(`quiz_title: ${formatYamlValue(session.quizTitle)}`);
  lines.push(`mode: ${session.mode}`);
  lines.push(`status: ${session.status}`);
  lines.push(`started_at: ${session.startedAt}`);
  if (session.submittedAt !== null) {
    lines.push(`submitted_at: ${session.submittedAt}`);
  }
  if (session.timeMin !== null) {
    lines.push(`time_min: ${session.timeMin}`);
  }
  if (session.overtimeS !== null) {
    lines.push(`overtime_s: ${session.overtimeS}`);
  }
  if (session.durationS !== null) {
    lines.push(`duration_s: ${session.durationS}`);
  }
  lines.push(`app_version: ${formatYamlValue(session.appVersion)}`);
  lines.push("---");

  const startedDisplay = formatStartedHeading(session.startedAt);
  lines.push("");
  lines.push(`# Session: ${session.quizTitle}, ${startedDisplay}`);

  const hasGradableCards = session.answers.some(
    (a) => a.type === "card" && (session.mode === "exam" || a.answerText !== null),
  );
  const targetText = hasGradableCards
    ? "all answers with `type: free` and answered `type: card`"
    : "all answers with `type: free`";

  lines.push("");
  lines.push("> [!info] For your LLM");
  lines.push(
    `> Grade ${targetText} (MC is already auto-graded and included for context). ` +
      `Write the result in \`exam: review\` format to \`reviews/${session.sessionId}.md\`. ` +
      "Use only answer IDs from this session and error types from `error-types.md`.",
  );

  for (const answer of session.answers) {
    lines.push("");
    lines.push(`## ${answer.answerId}`);
    lines.push(`- question_id: ${answer.questionId}`);
    lines.push(`- type: ${answer.type}`);
    if (answer.tags.length > 0) {
      lines.push(`- tags: ${answer.tags.join(", ")}`);
    }
    lines.push(`- max_points: ${formatNumber(answer.maxPoints)}`);
    if (answer.reference !== null) {
      lines.push(`- reference: ${answer.reference}`);
    }
    if (answer.selected.length > 0) {
      lines.push(`- selected: ${answer.selected.join(", ")}`);
    }
    if (answer.correct.length > 0) {
      lines.push(`- correct: ${answer.correct.join(", ")}`);
    }
    if (answer.result !== null) {
      lines.push(`- result: ${answer.result}`);
    }
    if (answer.guessed) {
      lines.push("- guessed: yes");
    }
    if (answer.selfRating !== null) {
      lines.push(`- self_rating: ${answer.selfRating}`);
    }
    if (answer.durationS !== null) {
      lines.push(`- duration_s: ${answer.durationS}`);
    }
    if (answer.sourceHash) {
      lines.push(`- source_hash: ${answer.sourceHash}`);
    }

    lines.push("");
    lines.push("### Question");
    lines.push(answer.questionCopyMd);

    if (
      answer.type === "free" ||
      (answer.type === "card" && (session.mode === "exam" || answer.answerText !== null))
    ) {
      lines.push("");
      lines.push("### Answer");
      lines.push(encodeAnswerQuote(answer.answerText));
    }

    if (answer.solutionMd !== null) {
      lines.push("");
      lines.push("### Reference Solution");
      lines.push(answer.solutionMd);
    }

    if (answer.rubricMd !== null) {
      lines.push("");
      lines.push("### Grading Rubric");
      lines.push(answer.rubricMd);
    }
  }

  if (session.reported.length > 0) {
    lines.push("");
    lines.push("## Reported Questions");
    for (const report of session.reported) {
      if (report.reason) {
        lines.push(`- ${report.questionId} (${report.reason}): ${report.comment}`);
      } else {
        lines.push(`- ${report.questionId}: ${report.comment}`);
      }
    }
  }

  if (session.answers.length > 0) {
    const mcAnswers = session.answers.filter((a) => a.type === "mc");
    const freeAnswers = session.answers.filter((a) => a.type === "free");
    const cardAnswers = session.answers.filter((a) => a.type === "card");

    lines.push("");
    lines.push("## Summary");
    if (mcAnswers.length > 0) {
      const graded = mcAnswers.filter((a) => a.result !== null);
      const mcCorrect = graded.filter((a) => a.result === "correct").length;
      const unresolved = mcAnswers.length - graded.length;
      const parts = [];
      if (graded.length) parts.push(`${mcCorrect} / ${graded.length} correct`);
      if (unresolved) parts.push(`${unresolved} not graded`);
      lines.push(`- MC: ${parts.join(", ")}`);
    }
    if (freeAnswers.length > 0) {
      const unit = freeAnswers.length === 1 ? "answer" : "answers";
      lines.push(`- Free-text: ${freeAnswers.length} ${unit}, awaiting review`);
    }
    if (cardAnswers.length > 0) {
      lines.push(`- Flashcards: ${cardAnswers.length}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
