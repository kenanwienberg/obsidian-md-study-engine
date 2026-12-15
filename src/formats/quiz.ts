/** Parser and strict validator for quiz Markdown files. */

import {
  ID_PATTERN,
  type FormatError,
  FormatException,
  type NumberedLine,
  checkFormatVersion,
  createFormatError,
  mergeTags,
  parseFrontmatter,
  parseNumber,
  parseProperty,
  parseTagsList,
  scalarToString,
  splitSections,
  subsectionContent,
} from "./common";
import type { Option, Question, QuestionType, Quiz } from "./models";

const ALLOWED_FM_FIELDS = new Set([
  "exam",
  "format",
  "quiz_id",
  "title",
  "tags",
  "time_min",
  "source",
  // Legacy aliases
  "lernapp",
  "titel",
  "zeit_min",
  "quelle",
]);

const PROPERTY_ALIAS_MAP: Readonly<Record<string, string>> = {
  type: "type",
  typ: "type",
  points: "points",
  punkte: "points",
  tags: "tags",
  reference: "reference",
  fundstelle: "reference",
  shuffle: "shuffle",
  mischen: "shuffle",
};

const TYPE_ALIAS_MAP: Readonly<Record<string, QuestionType>> = {
  mc: "mc",
  free: "free",
  frei: "free",
  card: "card",
  karte: "card",
};

const SUBSECTION_ALIAS_MAP: Readonly<Record<string, string>> = {
  Question: "Question",
  Options: "Options",
  Solution: "Solution",
  Rubric: "Rubric",
  Explanation: "Explanation",
  // Legacy aliases
  Frage: "Question",
  Optionen: "Options",
  Lösung: "Solution",
  Bewertung: "Rubric",
  Erklärung: "Explanation",
};

const ALLOWED_SUBSECTIONS_ALL = new Set([
  "Question",
  "Options",
  "Solution",
  "Rubric",
  "Explanation",
]);

const REQUIRED_SECTIONS: Readonly<Record<QuestionType, readonly string[]>> = {
  mc: ["Options", "Question"],
  free: ["Question", "Solution"],
  card: ["Question", "Solution"],
};

const ALLOWED_SECTIONS: Readonly<Record<QuestionType, ReadonlySet<string>>> = {
  mc: new Set(["Question", "Options", "Explanation"]),
  free: new Set(["Question", "Solution", "Rubric", "Explanation"]),
  card: new Set(["Question", "Solution", "Explanation"]),
};

const QUESTION_HEADING_SEP = /\s+[–—-]\s+/;
const OPTION_PATTERN = /^- \[([ xX])\] (.*)$/;

function splitOnce(text: string, pattern: RegExp): [string, string | null] {
  const match = pattern.exec(text);
  if (!match) {
    return [text, null];
  }
  return [text.slice(0, match.index), text.slice(match.index + match[0].length)];
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function parseQuiz(text: string, path: string | null = null): Quiz {
  const { data: fm, body } = parseFrontmatter(text, path);
  const errors: FormatError[] = [];

  for (const key of Object.keys(fm)) {
    if (!ALLOWED_FM_FIELDS.has(key)) {
      errors.push(createFormatError(`Unknown frontmatter field '${key}'.`, path, 2));
    }
  }

  const docType = hasOwn(fm, "exam") ? fm["exam"] : fm["lernapp"];
  if (docType !== "quiz") {
    errors.push(
      createFormatError(
        `Frontmatter must contain 'exam: quiz' (found: ${JSON.stringify(docType)}).`,
        path,
        2,
      ),
    );
  }

  const { version: fmtVersion, errors: fmtErrors } = checkFormatVersion(fm, path);
  errors.push(...fmtErrors);

  const quizIdRaw = fm["quiz_id"];
  let quizId = "";
  if (typeof quizIdRaw !== "string" || quizIdRaw.trim() === "") {
    errors.push(createFormatError("Required frontmatter field 'quiz_id' is missing.", path, 2));
  } else {
    quizId = quizIdRaw.trim();
    if (!ID_PATTERN.test(quizId)) {
      errors.push(
        createFormatError(
          `Invalid quiz_id '${quizId}' (allowed: lowercase a-z, digits 0-9, and '-').`,
          path,
          2,
        ),
      );
    }
  }

  const titleRaw = hasOwn(fm, "title") ? fm["title"] : fm["titel"];
  let title = "";
  if (typeof titleRaw !== "string" || titleRaw.trim() === "") {
    errors.push(createFormatError("Required frontmatter field 'title' is missing.", path, 2));
  } else {
    title = titleRaw.trim();
  }

  let quizTags: string[] = [];
  if (hasOwn(fm, "tags") && fm["tags"] !== null && fm["tags"] !== undefined) {
    if (!Array.isArray(fm["tags"])) {
      errors.push(
        createFormatError("Frontmatter field 'tags' must be a list (e.g. [a, b]).", path, 2),
      );
    } else {
      quizTags = parseTagsList(fm["tags"]);
    }
  }

  let timeMin: number | null = null;
  const timeKey = hasOwn(fm, "time_min")
    ? "time_min"
    : hasOwn(fm, "zeit_min")
      ? "zeit_min"
      : null;
  if (timeKey !== null && fm[timeKey] !== null && fm[timeKey] !== undefined) {
    const tm = fm[timeKey];
    if (typeof tm !== "number" || !Number.isInteger(tm) || tm <= 0) {
      errors.push(
        createFormatError(
          `Frontmatter field '${timeKey}' must be a positive integer (found: ${JSON.stringify(tm)}).`,
          path,
          2,
        ),
      );
    } else {
      timeMin = tm;
    }
  }

  let source: string | null = null;
  const sourceRaw = hasOwn(fm, "source") ? fm["source"] : fm["quelle"];
  if (sourceRaw !== null && sourceRaw !== undefined) {
    const trimmed = scalarToString(sourceRaw).trim();
    source = trimmed !== "" ? trimmed : null;
  }

  const { preamble, sections } = splitSections(body);

  for (const [lineNo, line] of preamble) {
    if (line.startsWith("### ") && !line.startsWith("#### ")) {
      errors.push(
        createFormatError(
          `Unexpected section '${line.trim()}' before the first question.`,
          path,
          lineNo,
        ),
      );
    }
  }

  if (sections.length === 0) {
    errors.push(createFormatError("Quiz contains no questions ('## <question_id>').", path, 1));
  }

  const questions: Question[] = [];
  const seenQuestionIds = new Map<string, number>();

  for (const section of sections) {
    const [rawId, rawTitle] = splitOnce(section.heading, QUESTION_HEADING_SEP);
    const questionId = rawId.trim();
    const questionTitle = rawTitle !== null && rawTitle.trim() !== "" ? rawTitle.trim() : null;

    if (!ID_PATTERN.test(questionId)) {
      errors.push(
        createFormatError(
          `Invalid question ID '${questionId}' (allowed: a-z, 0-9, '-').`,
          path,
          section.line,
          questionId,
        ),
      );
    } else if (seenQuestionIds.has(questionId)) {
      errors.push(
        createFormatError(
          `Duplicate question ID '${questionId}' (already defined on line ${seenQuestionIds.get(questionId)}).`,
          path,
          section.line,
          questionId,
        ),
      );
    } else {
      seenQuestionIds.set(questionId, section.line);
    }

    const props = new Map<string, [lineNo: number, value: string]>();
    for (const [lineNo, line] of section.headerLines) {
      if (line.trim() === "") {
        continue;
      }
      const parsed = parseProperty(line, false);
      if (parsed === null) {
        errors.push(
          createFormatError(
            `Invalid property line '${line.trim()}' (expected: '- key: value').`,
            path,
            lineNo,
            questionId,
          ),
        );
        continue;
      }
      const [rawKey, value] = parsed;
      const canonicalKey = PROPERTY_ALIAS_MAP[rawKey];
      if (canonicalKey === undefined) {
        errors.push(createFormatError(`Unknown property '${rawKey}'.`, path, lineNo, questionId));
        continue;
      }
      if (props.has(canonicalKey)) {
        errors.push(createFormatError(`Duplicate property '${rawKey}'.`, path, lineNo, questionId));
        continue;
      }
      props.set(canonicalKey, [lineNo, value]);
    }

    let qType: QuestionType | null = null;
    const typeEntry = props.get("type");
    if (!typeEntry) {
      errors.push(
        createFormatError("Required property 'type' is missing.", path, section.line, questionId),
      );
    } else {
      const [typeLine, typeVal] = typeEntry;
      const mappedType = TYPE_ALIAS_MAP[typeVal];
      if (mappedType === undefined) {
        errors.push(
          createFormatError(
            `Invalid question type '${typeVal}' (allowed: mc, free, card).`,
            path,
            typeLine,
            questionId,
          ),
        );
      } else {
        qType = mappedType;
      }
    }

    let points = 1.0;
    const pointsEntry = props.get("points");
    if (pointsEntry) {
      const [pLine, pVal] = pointsEntry;
      const parsedP = parseNumber(pVal);
      if (parsedP === null || parsedP <= 0) {
        errors.push(
          createFormatError(
            `Invalid points value '${pVal}' (expected a positive number).`,
            path,
            pLine,
            questionId,
          ),
        );
      } else {
        points = parsedP;
      }
    } else if (qType === "free") {
      errors.push(
        createFormatError(
          "Required property 'points' is missing for free-text question (type: free).",
          path,
          section.line,
          questionId,
        ),
      );
    }

    let shuffle = true;
    const shuffleEntry = props.get("shuffle");
    if (shuffleEntry) {
      const [sLine, sVal] = shuffleEntry;
      const lower = sVal.toLowerCase();
      if (qType !== null && qType !== "mc") {
        errors.push(
          createFormatError(
            "Property 'shuffle' is only allowed for 'type: mc'.",
            path,
            sLine,
            questionId,
          ),
        );
      } else if (lower === "no" || lower === "nein" || lower === "false") {
        shuffle = false;
      } else if (lower === "yes" || lower === "ja" || lower === "true") {
        shuffle = true;
      } else {
        errors.push(
          createFormatError(
            `Invalid value for 'shuffle': '${sVal}' (expected: yes or no).`,
            path,
            sLine,
            questionId,
          ),
        );
      }
    }

    const tagsEntry = props.get("tags");
    const ownTags = tagsEntry ? parseTagsList(tagsEntry[1]) : [];
    const mergedTags = mergeTags(quizTags, ownTags);
    const refEntry = props.get("reference");
    const reference = refEntry && refEntry[1].trim() !== "" ? refEntry[1].trim() : null;

    const subMap = new Map<
      string,
      { line: number; content: string; lines: readonly NumberedLine[] }
    >();
    for (const sub of section.subsections) {
      const rawName = sub.heading;
      const canonicalName = SUBSECTION_ALIAS_MAP[rawName];
      if (canonicalName === undefined || !ALLOWED_SUBSECTIONS_ALL.has(canonicalName)) {
        errors.push(
          createFormatError(`Unknown section '### ${rawName}'.`, path, sub.line, questionId),
        );
        continue;
      }
      if (subMap.has(canonicalName)) {
        errors.push(
          createFormatError(`Duplicate section '### ${rawName}'.`, path, sub.line, questionId),
        );
        continue;
      }
      subMap.set(canonicalName, {
        line: sub.line,
        content: subsectionContent(sub),
        lines: sub.lines,
      });
    }

    if (qType !== null) {
      for (const req of REQUIRED_SECTIONS[qType]) {
        if (!subMap.has(req)) {
          errors.push(
            createFormatError(
              `Required section '### ${req}' is missing for type '${qType}'.`,
              path,
              section.line,
              questionId,
            ),
          );
        }
      }
      const allowed = ALLOWED_SECTIONS[qType];
      for (const [name, info] of subMap.entries()) {
        if (!allowed.has(name)) {
          errors.push(
            createFormatError(
              `Section '### ${name}' is not allowed for type '${qType}'.`,
              path,
              info.line,
              questionId,
            ),
          );
        }
      }
    }

    const questionSub = subMap.get("Question");
    const questionMd = questionSub ? questionSub.content : "";
    if (questionSub && questionMd.trim() === "") {
      errors.push(
        createFormatError(
          "Section '### Question' cannot be empty.",
          path,
          questionSub.line,
          questionId,
        ),
      );
    }

    const solutionSub = subMap.get("Solution");
    const solutionMd = solutionSub ? solutionSub.content : null;
    if (solutionSub && solutionMd !== null && solutionMd.trim() === "") {
      errors.push(
        createFormatError(
          "Section '### Solution' cannot be empty.",
          path,
          solutionSub.line,
          questionId,
        ),
      );
    }

    const rubricMd = subMap.get("Rubric")?.content ?? null;
    const explanationMd = subMap.get("Explanation")?.content ?? null;

    const options: Option[] = [];
    const optionsSub = subMap.get("Options");
    if (qType === "mc" && optionsSub) {
      for (const [lNo, lText] of optionsSub.lines) {
        if (lText.trim() === "") {
          continue;
        }
        const match = OPTION_PATTERN.exec(lText);
        if (!match) {
          errors.push(
            createFormatError(
              `Invalid option '${lText.trim()}' (expected '- [ ] Text' or '- [x] Text').`,
              path,
              lNo,
              questionId,
            ),
          );
          continue;
        }
        const optText = (match[2] ?? "").trim();
        if (optText === "") {
          errors.push(createFormatError("Option text cannot be empty.", path, lNo, questionId));
          continue;
        }
        options.push({
          text: optText,
          correct: match[1]!.toLowerCase() === "x",
        });
      }

      if (options.length < 2 || options.length > 9) {
        errors.push(
          createFormatError(
            `MC question requires 2 to 9 options (found: ${options.length}).`,
            path,
            optionsSub.line,
            questionId,
          ),
        );
      }
      if (!options.some((opt) => opt.correct)) {
        errors.push(
          createFormatError(
            "MC question must have at least one correct option ('- [x]').",
            path,
            optionsSub.line,
            questionId,
          ),
        );
      }
    }

    if (qType !== null) {
      questions.push({
        questionId,
        quizId,
        type: qType,
        title: questionTitle,
        tags: mergedTags,
        points,
        reference,
        questionMd,
        options,
        solutionMd,
        rubricMd,
        explanationMd,
        shuffle,
        line: section.line,
      });
    }
  }

  if (errors.length > 0) {
    throw new FormatException(errors);
  }

  return {
    quizId,
    title,
    questions,
    tags: quizTags,
    timeMin,
    source,
    formatVersion: fmtVersion ?? 1,
    path,
  };
}

export function checkQuizzesUniqueness(quizzes: readonly Quiz[]): Map<string, FormatError[]> {
  const result = new Map<string, FormatError[]>();
  const addError = (key: string, err: FormatError): void => {
    const list = result.get(key);
    if (list) {
      list.push(err);
    } else {
      result.set(key, [err]);
    }
  };

  const byQuizId = new Map<string, Quiz[]>();
  const byQuestionId = new Map<string, Array<{ quiz: Quiz; question: Question }>>();

  for (const quiz of quizzes) {
    const qGroup = byQuizId.get(quiz.quizId);
    if (qGroup) {
      qGroup.push(quiz);
    } else {
      byQuizId.set(quiz.quizId, [quiz]);
    }

    for (const question of quiz.questions) {
      const fGroup = byQuestionId.get(question.questionId);
      if (fGroup) {
        fGroup.push({ quiz, question });
      } else {
        byQuestionId.set(question.questionId, [{ quiz, question }]);
      }
    }
  }

  for (const [qid, group] of byQuizId.entries()) {
    if (group.length > 1) {
      const locations = group.map((q) => q.path ?? q.quizId).join(", ");
      for (const quiz of group) {
        const key = quiz.path ?? quiz.quizId;
        addError(
          key,
          createFormatError(
            `Duplicate quiz_id '${qid}' across multiple files (${locations}).`,
            quiz.path,
            2,
          ),
        );
      }
    }
  }

  for (const [fid, group] of byQuestionId.entries()) {
    const involvedQuizzes = new Set(group.map((item) => item.quiz));
    if (involvedQuizzes.size > 1) {
      const locations = group.map((item) => item.quiz.path ?? item.quiz.quizId).join(", ");
      for (const { quiz, question } of group) {
        const key = quiz.path ?? quiz.quizId;
        addError(
          key,
          createFormatError(
            `Duplicate question ID '${fid}' across multiple files (${locations}).`,
            quiz.path,
            question.line,
            fid,
          ),
        );
      }
    }
  }

  return result;
}
