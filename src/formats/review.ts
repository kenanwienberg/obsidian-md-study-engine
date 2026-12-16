/** Fault-tolerant parser, validator, and score calculator for LLM review Markdown files. */

import {
  type FormatError,
  FormatException,
  checkFormatVersion,
  createFormatError,
  formatNumber,
  normalizeDocumentType,
  parseFrontmatter,
  parsePointsValue,
  parseProperty,
  parseTagsList,
  scalarToString,
  splitSections,
  stripInlineDecoration,
  subsectionContent,
  valueAsIsoString,
} from "./common";
import type {
  NewErrorTypeSuggestion,
  QuestionCorrection,
  Recommendation,
  Review,
  ReviewEntry,
  ReviewNotice,
  Session,
} from "./models";

const RECOMMENDATION_PATTERN = /^(?:\d+[.)]|-|\*)\s+(.*)$/;
const TRAILING_BACKTICK_TAGS_PATTERN = /(?:\s+`([^`]+)`)+$/;
const SINGLE_BACKTICK_PATTERN = /`([^`]+)`/g;
const LIST_COLON_PATTERN = /^- ([^:]+?):\s*(.*)$/;

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function formatReviewNotice(notice: ReviewNotice): string {
  const parts: string[] = [];
  if (notice.path !== null) {
    parts.push(notice.line !== null ? `${notice.path}:${notice.line}` : notice.path);
  } else if (notice.line !== null) {
    parts.push(`Line ${notice.line}`);
  }
  if (notice.answerId) {
    parts.push(`[${notice.answerId}]`);
  }
  const prefix = parts.join(" ");
  return prefix ? `${prefix}: ${notice.message}` : notice.message;
}

function extractRecommendation(line: string): Recommendation | null {
  const match = RECOMMENDATION_PATTERN.exec(line.trim());
  if (!match) {
    return null;
  }
  const rawText = (match[1] ?? "").trim();
  if (!rawText) {
    return null;
  }

  const tagBlock = TRAILING_BACKTICK_TAGS_PATTERN.exec(rawText);
  if (tagBlock) {
    const tags: string[] = [];
    for (const m of tagBlock[0].matchAll(SINGLE_BACKTICK_PATTERN)) {
      const cleaned = (m[1] ?? "").trim();
      if (cleaned) {
        tags.push(cleaned);
      }
    }
    const text = rawText.slice(0, tagBlock.index).trim();
    return { text, tags };
  }

  return { text: rawText, tags: [] };
}

/**
 * Parse a review Markdown file (`reviews/<session_id>.md`) with fault tolerance for individual entries.
 * Structural frontmatter errors throw `FormatException`; invalid per-answer entries are skipped
 * and recorded as `notices`.
 */
export function parseReview(
  text: string,
  path: string | null = null,
  session: Session | null = null,
): Review {
  const { data: fm, body } = parseFrontmatter(text, path);
  const errors: FormatError[] = [];

  const docType = hasOwn(fm, "exam") ? fm["exam"] : fm["lernapp"];
  if (normalizeDocumentType(docType) !== "review") {
    errors.push(
      createFormatError(
        `Frontmatter must contain 'exam: review' (found: ${JSON.stringify(docType)}).`,
        path,
        2,
      ),
    );
  }

  const { version: fmtVersion, errors: fmtErrors } = checkFormatVersion(fm, path);
  errors.push(...fmtErrors);

  const sessionIdRaw = hasOwn(fm, "session_id") ? fm["session_id"] : fm["sitzung_id"];
  const sessionId = scalarToString(sessionIdRaw).trim();
  if (!sessionId) {
    errors.push(createFormatError("Required frontmatter field 'session_id' is missing.", path, 2));
  }

  const dateRaw = hasOwn(fm, "date") ? fm["date"] : fm["datum"];
  const date = dateRaw !== null && dateRaw !== undefined ? valueAsIsoString(dateRaw) : "";
  if (!date) {
    errors.push(createFormatError("Required frontmatter field 'date' is missing.", path, 2));
  }

  if (errors.length > 0) {
    throw new FormatException(errors);
  }

  const revRaw = hasOwn(fm, "reviewed_by") ? fm["reviewed_by"] : fm["bewertet_von"];
  const revStr = scalarToString(revRaw).trim();
  const reviewedBy = revStr !== "" ? revStr : null;

  const { sections } = splitSections(body);

  let overallMd: string | null = null;
  let overallPointsText: string | null = null;
  const entries: Record<string, ReviewEntry> = {};
  const recommendations: Recommendation[] = [];
  const questionCorrections: QuestionCorrection[] = [];
  const newErrorTypes: NewErrorTypeSuggestion[] = [];
  const notices: ReviewNotice[] = [];

  for (const section of sections) {
    const headingClean = stripInlineDecoration(section.heading.trim());
    const keyLower = headingClean.toLowerCase();

    if (keyLower === "overall" || keyLower === "gesamt" || keyLower === "gesamtbewertung") {
      const prose: string[] = [];
      for (const [, line] of section.headerLines) {
        const prop = parseProperty(line, true);
        if (prop && (prop[0] === "points" || prop[0] === "punkte")) {
          overallPointsText = prop[1];
        } else {
          prose.push(line);
        }
      }
      while (prose.length > 0 && prose[0]!.trim() === "") {
        prose.shift();
      }
      while (prose.length > 0 && prose[prose.length - 1]!.trim() === "") {
        prose.pop();
      }
      overallMd = prose.length > 0 ? prose.join("\n") : null;
      continue;
    }

    if (keyLower === "recommendations" || keyLower === "empfehlungen") {
      for (const [, line] of section.headerLines) {
        if (line.trim() === "") {
          continue;
        }
        const rec = extractRecommendation(line);
        if (rec !== null) {
          recommendations.push(rec);
        }
      }
      continue;
    }

    if (keyLower === "question corrections" || keyLower === "fragenkorrekturen") {
      for (const [, line] of section.headerLines) {
        const match = LIST_COLON_PATTERN.exec(line.trim());
        if (match) {
          const questionId = stripInlineDecoration(match[1]!);
          const note = (match[2] ?? "").trim();
          if (questionId && note) {
            questionCorrections.push({ questionId, note });
          }
        }
      }
      continue;
    }

    if (
      keyLower === "suggested error types" ||
      keyLower === "new error types" ||
      keyLower === "neue fehlertypen"
    ) {
      for (const [, line] of section.headerLines) {
        const match = LIST_COLON_PATTERN.exec(line.trim());
        if (match) {
          const slug = stripInlineDecoration(match[1]!);
          const description = (match[2] ?? "").trim();
          if (slug && description) {
            newErrorTypes.push({ slug, description });
          }
        }
      }
      continue;
    }

    const answerId = headingClean;
    let points: number | null = null;
    let pointsInvalid = false;
    let errorTypes: string[] = [];

    for (const [lineNo, line] of section.headerLines) {
      if (line.trim() === "") {
        continue;
      }
      const prop = parseProperty(line, true);
      if (prop === null) {
        continue;
      }
      const [key, val] = prop;
      if (key === "points" || key === "punkte") {
        const parsedP = parsePointsValue(val);
        if (parsedP === null || parsedP < 0) {
          pointsInvalid = true;
          notices.push({
            kind: "invalid_points",
            message: `Invalid points value '${val}' – entry skipped.`,
            line: lineNo,
            answerId,
            path,
          });
        } else {
          points = parsedP;
        }
      } else if (key === "error_types" || key === "fehlertypen") {
        errorTypes = parseTagsList(val);
      }
    }

    if (pointsInvalid) {
      continue;
    }

    let feedbackMd = "";
    for (const sub of section.subsections) {
      if (stripInlineDecoration(sub.heading).toLowerCase() === "feedback") {
        feedbackMd = subsectionContent(sub);
        break;
      }
    }

    entries[answerId] = {
      answerId,
      points,
      errorTypes,
      feedbackMd,
      line: section.line,
    };
  }

  const review: Review = {
    sessionId,
    date,
    reviewedBy,
    formatVersion: fmtVersion,
    overallMd,
    overallPointsText,
    entries,
    recommendations,
    questionCorrections,
    newErrorTypes,
    notices,
    path,
  };

  if (session !== null) {
    return validateReview(review, session);
  }
  return review;
}

/** Validate a parsed review against its session, skipping invalid entries with notices. */
export function validateReview(review: Review, session: Session): Review {
  const newNotices: ReviewNotice[] = [...review.notices];
  const validEntries: Record<string, ReviewEntry> = {};

  const answersMap = new Map(session.answers.map((a) => [a.answerId, a]));

  if (review.sessionId !== session.sessionId) {
    newNotices.push({
      kind: "session_id_mismatch",
      message: `session_id '${review.sessionId}' does not match session '${session.sessionId}'.`,
      line: 2,
      answerId: null,
      path: review.path,
    });
  }

  for (const [answerId, entry] of Object.entries(review.entries)) {
    const answer = answersMap.get(answerId);
    if (!answer) {
      newNotices.push({
        kind: "unknown_answer_id",
        message: `Unknown answer ID '${answerId}' – entry skipped.`,
        line: entry.line,
        answerId,
        path: review.path,
      });
      continue;
    }

    let points = entry.points;
    if (answer.type === "mc") {
      // MC scores are determined deterministically by the plugin; LLM value ignored.
      points = null;
    } else {
      if (points === null) {
        newNotices.push({
          kind: "missing_points",
          message: `Missing points for answer '${answerId}' (type: ${answer.type}) – entry skipped.`,
          line: entry.line,
          answerId,
          path: review.path,
        });
        continue;
      }
      if (points < 0 || points > answer.maxPoints) {
        newNotices.push({
          kind: "invalid_points",
          message: `Invalid points ${formatNumber(points)} (allowed: 0 to ${formatNumber(answer.maxPoints)}) – entry skipped.`,
          line: entry.line,
          answerId,
          path: review.path,
        });
        continue;
      }
    }

    validEntries[answerId] = {
      answerId,
      points,
      errorTypes: [...entry.errorTypes],
      feedbackMd: entry.feedbackMd,
      line: entry.line,
    };
  }

  return {
    ...review,
    entries: validEntries,
    notices: newNotices,
  };
}

export interface SessionScoreSummary {
  readonly earnedPoints: number;
  readonly maxPoints: number;
  readonly gradedMaxPoints: number;
  readonly percent: number | null;
  readonly mcCorrect: number;
  readonly mcTotal: number;
  readonly openGradedCount: number;
  readonly openTotalCount: number;
  readonly isFullyGraded: boolean;
}

/** Combine deterministic MC results with optional LLM review points for a session. */
export function computeSessionScore(
  session: Session,
  review: Review | null = null,
): SessionScoreSummary {
  let earnedPoints = 0;
  let maxPoints = 0;
  let gradedMaxPoints = 0;
  let mcCorrect = 0;
  let mcTotal = 0;
  let openGradedCount = 0;
  let openTotalCount = 0;

  for (const answer of session.answers) {
    maxPoints += answer.maxPoints;
    if (answer.type === "mc") {
      mcTotal += 1;
      gradedMaxPoints += answer.maxPoints;
      if (answer.result === "correct") {
        mcCorrect += 1;
        earnedPoints += answer.maxPoints;
      }
    } else {
      openTotalCount += 1;
      const entry = review?.entries[answer.answerId];
      if (entry && entry.points !== null) {
        openGradedCount += 1;
        gradedMaxPoints += answer.maxPoints;
        earnedPoints += entry.points;
      }
    }
  }

  const isFullyGraded = openTotalCount === 0 || openGradedCount === openTotalCount;
  const percent =
    gradedMaxPoints > 0 ? Math.round((earnedPoints / gradedMaxPoints) * 100) : null;

  return {
    earnedPoints,
    maxPoints,
    gradedMaxPoints,
    percent,
    mcCorrect,
    mcTotal,
    openGradedCount,
    openTotalCount,
    isFullyGraded,
  };
}
