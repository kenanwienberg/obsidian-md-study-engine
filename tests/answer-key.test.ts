import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Question,
  applyAnswerKey,
  computeQuestionHash,
  createSessionFromQuiz,
  detectSourceQuestionDrift,
  documentTypeFromFrontmatter,
  gradeMcAnswers,
  normalizeDocumentType,
  normalizeSessionStatus,
  parseQuiz,
  parseSession,
  sessionIdFromFrontmatter,
  writeSession,
} from "../src/formats";

const QUIZ = parseQuiz(readFileSync(resolve(__dirname, "examples", "quiz_valid.md"), "utf-8"));
const SOURCES: ReadonlyMap<string, Question> = new Map(QUIZ.questions.map((q) => [q.questionId, q]));
const SID = "2026-12-16_2000_web-sec-01";

function newSession() {
  return createSessionFromQuiz(QUIZ, SID, "2026-12-16T20:00:00+01:00", "exam", "test");
}

describe("answer key is kept out of in-progress session notes", () => {
  it("writes no MC answer letters, reference solution or rubric while in progress", () => {
    const md = writeSession(newSession());
    expect(md).toContain("status: in_progress");
    expect(md).not.toMatch(/^- correct:/m);
    expect(md).not.toContain("### Reference Solution");
    expect(md).not.toContain("### Grading Rubric");
    // The solution texts themselves must not appear anywhere in the note.
    expect(md).not.toContain("Bound to user session");
    expect(md).not.toContain("ephemeral key via ECDHE");
    // Options stay visible (they are the question), only the key is withheld.
    expect(md).toContain("D. `HttpOnly` (blocks script access)");
  });

  it("round-trips a key-less in-progress session", () => {
    const md = writeSession(newSession());
    expect(writeSession(parseSession(md))).toBe(md);
  });

  it("fills in the key from the source quiz on submit and writes it to the submitted note", () => {
    const session = parseSession(writeSession(newSession()));
    session.answers[0]!.selected = ["D"];
    expect(applyAnswerKey(session, SOURCES)).toEqual([]);
    gradeMcAnswers(session);
    session.status = "submitted";

    const md = writeSession(session);
    expect(md).toMatch(/^- correct: D$/m);
    expect(md).toMatch(/^- result: correct$/m);
    expect(md).toContain("### Reference Solution\n1. **Unpredictable**");
    expect(md).toContain("### Grading Rubric\n- 1 pt: unpredictable");
    expect(writeSession(parseSession(md))).toBe(md);
  });

  it("matches what createSessionFromQuiz wrote before (includeAnswerKey)", () => {
    const withKey = createSessionFromQuiz(QUIZ, SID, "2026-12-16T20:00:00+01:00", "exam", "test", {
      includeAnswerKey: true,
    });
    const filled = newSession();
    applyAnswerKey(filled, SOURCES);
    expect(filled).toEqual(withKey);
  });

  it("keeps the key of an older in-progress session when its source question is gone", () => {
    const legacy = createSessionFromQuiz(QUIZ, SID, "2026-12-16T20:00:00+01:00", "exam", "test", {
      includeAnswerKey: true,
    });
    const parsed = parseSession(writeSession(legacy));
    expect(parsed.status).toBe("in_progress");
    expect(parsed.answers[0]!.correct).toEqual(["D"]);

    parsed.answers[0]!.selected = ["D"];
    expect(applyAnswerKey(parsed, new Map())).toEqual([]);
    gradeMcAnswers(parsed);
    expect(parsed.answers[0]!.result).toBe("correct");
    expect(parsed.answers[1]!.solutionMd).toContain("Unpredictable");
  });

  it("prefers the current source over an older stored key", () => {
    const parsed = parseSession(
      writeSession(
        createSessionFromQuiz(QUIZ, SID, "2026-12-16T20:00:00+01:00", "exam", "test", {
          includeAnswerKey: true,
        }),
      ),
    );
    parsed.answers[0]!.correct = ["A"];
    applyAnswerKey(parsed, SOURCES);
    expect(parsed.answers[0]!.correct).toEqual(["D"]);
  });

  it("leaves an MC answer ungraded when no key can be found", () => {
    const session = newSession();
    session.answers[0]!.selected = ["D"];
    expect(applyAnswerKey(session, new Map())).toEqual(["web-sec-01-001"]);
    gradeMcAnswers(session);
    expect(session.answers[0]!.result).toBeNull();

    session.status = "submitted";
    const md = writeSession(session);
    expect(md).not.toMatch(/^- result:/m);
    expect(parseSession(md).answers[0]!.result).toBeNull();
  });

  it("does not copy a key from a source question whose type changed", () => {
    const session = newSession();
    const changed = new Map(SOURCES);
    changed.set("web-sec-01-001", { ...SOURCES.get("web-sec-01-001")!, type: "free" });
    expect(applyAnswerKey(session, changed)).toEqual(["web-sec-01-001"]);
  });
});

describe("source question hash and mid-session drift detection", () => {
  it("stores a deterministic source_hash per answer and round-trips losslessly", () => {
    const session = newSession();
    for (const answer of session.answers) {
      expect(answer.sourceHash).toMatch(/^[0-9a-f]{16}$/);
      expect(answer.sourceHash).toBe(computeQuestionHash(SOURCES.get(answer.questionId)!));
    }

    const md = writeSession(session);
    expect(md).toMatch(/^- source_hash: [0-9a-f]{16}$/m);
    const reparsed = parseSession(md);
    expect(reparsed.answers.map((a) => a.sourceHash)).toEqual(
      session.answers.map((a) => a.sourceHash),
    );
    expect(detectSourceQuestionDrift(reparsed, SOURCES)).toEqual([]);
  });

  it("detects edits to prompt, MC options, answer key, points, solution, or rubric", () => {
    const session = newSession();
    const mc = SOURCES.get("web-sec-01-001")!;
    const free = SOURCES.get("web-sec-01-002")!;

    // Answer key flip on MC question
    const keyChanged = new Map(SOURCES);
    keyChanged.set(mc.questionId, {
      ...mc,
      options: mc.options.map((o, i) => ({ ...o, correct: i === 0 })),
    });
    expect(detectSourceQuestionDrift(session, keyChanged)).toEqual([
      { questionId: mc.questionId, answerId: `${SID}#001`, questionNumber: 1 },
    ]);

    // Prompt edit on MC + rubric edit on free question
    const bothEdited = new Map(SOURCES);
    bothEdited.set(mc.questionId, { ...mc, questionMd: "Updated prompt?" });
    bothEdited.set(free.questionId, { ...free, rubricMd: "- 4 pts: totally different rubric" });
    expect(detectSourceQuestionDrift(session, bothEdited)).toEqual([
      { questionId: mc.questionId, answerId: `${SID}#001`, questionNumber: 1 },
      { questionId: free.questionId, answerId: `${SID}#002`, questionNumber: 2 },
    ]);

    // Points edit on free question
    const pointsEdited = new Map(SOURCES);
    pointsEdited.set(free.questionId, { ...free, points: 6 });
    expect(detectSourceQuestionDrift(session, pointsEdited)).toEqual([
      { questionId: free.questionId, answerId: `${SID}#002`, questionNumber: 2 },
    ]);
  });

  it("ignores non-grading metadata edits (tags, title, reference, explanation, shuffle, CRLF)", () => {
    const session = newSession();
    const mc = SOURCES.get("web-sec-01-001")!;
    const free = SOURCES.get("web-sec-01-002")!;

    const harmless = new Map(SOURCES);
    harmless.set(mc.questionId, {
      ...mc,
      title: "Renamed title",
      tags: ["new-tag"],
      reference: "Slide 99",
      explanationMd: "Updated explanation text",
      shuffle: !mc.shuffle,
    });
    harmless.set(free.questionId, {
      ...free,
      solutionMd: free.solutionMd!.replace(/\n/g, "\r\n"),
    });
    expect(detectSourceQuestionDrift(session, harmless)).toEqual([]);
  });

  it("is backward-compatible with legacy session notes that lack source_hash", () => {
    const session = newSession();
    for (const answer of session.answers) {
      answer.sourceHash = null;
    }
    const md = writeSession(session);
    expect(md).not.toContain("source_hash:");

    const parsed = parseSession(md);
    expect(parsed.answers.every((a) => a.sourceHash === null)).toBe(true);

    const edited = new Map(SOURCES);
    const mc = SOURCES.get("web-sec-01-001")!;
    edited.set(mc.questionId, { ...mc, questionMd: "Changed after legacy session started" });
    expect(detectSourceQuestionDrift(parsed, edited)).toEqual([]);
  });
});

describe("shared legacy alias helpers", () => {
  it("normalizes document types, including legacy German names", () => {
    expect(normalizeDocumentType(" sitzung ")).toBe("session");
    expect(normalizeDocumentType("bewertung")).toBe("review");
    expect(normalizeDocumentType("quiz")).toBe("quiz");
    expect(normalizeDocumentType(42)).toBeNull();
    // Object prototype keys are plain values, not map hits.
    expect(normalizeDocumentType("toString")).toBe("toString");
  });

  it("reads the document type from `exam` or legacy `lernapp` frontmatter", () => {
    expect(documentTypeFromFrontmatter({ exam: "review" })).toBe("review");
    expect(documentTypeFromFrontmatter({ lernapp: "fehlertypen" })).toBe("error_types");
    expect(documentTypeFromFrontmatter({ title: "x" })).toBeNull();
    expect(documentTypeFromFrontmatter(undefined)).toBeNull();
  });

  it("normalizes session statuses and rejects unknown ones", () => {
    expect(normalizeSessionStatus("in_bearbeitung")).toBe("in_progress");
    expect(normalizeSessionStatus(" abgegeben ")).toBe("submitted");
    expect(normalizeSessionStatus("in_progress")).toBe("in_progress");
    expect(normalizeSessionStatus("constructor")).toBeNull();
    expect(normalizeSessionStatus(undefined)).toBeNull();
  });

  it("reads `session_id` or legacy `sitzung_id`", () => {
    expect(sessionIdFromFrontmatter({ session_id: " abc " })).toBe("abc");
    expect(sessionIdFromFrontmatter({ sitzung_id: "old" })).toBe("old");
    expect(sessionIdFromFrontmatter({ session_id: "  " })).toBeNull();
    expect(sessionIdFromFrontmatter(null)).toBeNull();
  });
});
