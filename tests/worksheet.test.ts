import { describe, expect, it } from "vitest";
import {
  type Answer,
  type WorksheetQuestion,
  answerBoxHeightMm,
  buildWorksheetMarkdown,
  handwrittenAnswerText,
  handwrittenPdfOfAnswer,
  handwrittenPdfsOfSession,
  linkHandwrittenAnswers,
  parseSession,
  pickHandwrittenPdf,
  worksheetNotePath,
  writeSession,
} from "../src/formats";
import {
  buildGradeAllPendingPrompt,
  buildGradingPrompt,
  resolveStudyLayout,
} from "../src/templates/agentFiles";

const SESSION = { sessionId: "2026-12-16_1803_vwl-01", quizTitle: "VWL 2 – Märkte", timeMin: 30 };

const QUESTIONS: WorksheetQuestion[] = [
  {
    num: 1, type: "mc", maxPoints: 1, questionId: "vwl-01-001",
    promptMd: "Welche Aussagen gelten für $p = c'(x)$?", options: ["Polypol", "Monopol\nmit Zusatz"], isMulti: true,
  },
  { num: 2, type: "free", maxPoints: 6, questionId: "vwl-01-002", promptMd: "Leiten Sie das Gewinnmaximum her.", options: [], isMulti: false },
  { num: 3, type: "card", maxPoints: 2, questionId: "vwl-01-003", promptMd: "Was ist Elastizität?", options: [], isMulti: false },
  { num: 4, type: "free", maxPoints: 3, questionId: "vwl-01-004", promptMd: "Kurz begründen.", options: [], isMulti: false },
];

function answer(type: Answer["type"], answerText: string | null): Answer {
  return {
    answerId: `x#${type}`, questionId: "q", type, questionCopyMd: "Q", tags: [], maxPoints: 2,
    reference: null, durationS: null, answerText, selected: [], correct: [], result: null,
    selfRating: null, guessed: false, solutionMd: "S", rubricMd: null,
  };
}

describe("worksheet markdown", () => {
  const md = buildWorksheetMarkdown(SESSION, QUESTIONS);

  it("prints questions with numbering, points and LaTeX untouched, but no solutions", () => {
    expect(md).toContain("**VWL 2 – Märkte** · 4 questions · 12 pts · 30 min");
    expect(md).toContain("### Question 1 · Multiple choice · 1 pts");
    expect(md).toContain("### Question 2 · Free-text · 6 pts");
    expect(md).toContain("$p = c'(x)$");
    expect(md).not.toMatch(/Solution|Rubric/);
  });

  it("gives MC tick boxes on one line each and flags multi-select", () => {
    expect(md).toContain("- ☐ Polypol\n- ☐ Monopol mit Zusatz");
    expect(md).toContain("*Several answers are correct.*");
    expect(md).toContain("also tick your choices in the exam view");
  });

  it("gives free-text a page-sized box on a new page and flashcards a smaller one", () => {
    expect(md).toContain(`height: ${answerBoxHeightMm("free", 6)}mm`);
    expect(md).toContain(`height: ${answerBoxHeightMm("card", 2)}mm`);
    expect(answerBoxHeightMm("free", 6)).toBeGreaterThan(answerBoxHeightMm("free", 3));
    expect(answerBoxHeightMm("free", 3)).toBeGreaterThan(answerBoxHeightMm("card", 2));
    expect(md.match(/page-break-before: always/g)).toHaveLength(2);
    // HTML blocks need blank lines around them to render as HTML in Markdown.
    expect(md).toMatch(/\n\n<div class="mse-worksheet-box"[^\n]*><\/div>\n\n/);
  });

  it("is deterministic and omits the MC hint without MC questions", () => {
    expect(buildWorksheetMarkdown(SESSION, QUESTIONS)).toBe(md);
    const noMc = buildWorksheetMarkdown(SESSION, QUESTIONS.slice(1));
    expect(noMc).not.toContain("tick your choices");
    expect(noMc.indexOf("page-break")).toBeGreaterThan(noMc.indexOf("### Question 2"));
  });

  it("puts the worksheet note next to the session note", () => {
    expect(worksheetNotePath("VWL/sessions/abc.md", "abc")).toBe("VWL/sessions/abc worksheet.md");
    expect(worksheetNotePath("abc.md", "abc")).toBe("abc worksheet.md");
  });
});

describe("handwritten answers", () => {
  it("picks the newest PDF whose name starts with the session ID", () => {
    const picked = pickHandwrittenPdf("s1", [
      { path: "x/s1 worksheet.pdf", basename: "s1 worksheet", mtime: 10 },
      { path: "x/s1 filled.pdf", basename: "s1 filled", mtime: 20 },
      { path: "x/other.pdf", basename: "other", mtime: 99 },
    ]);
    expect(picked?.path).toBe("x/s1 filled.pdf");
    expect(pickHandwrittenPdf("s1", [{ path: "x/s2.pdf", basename: "s2", mtime: 1 }])).toBeNull();
  });

  it("links only empty free-text and flashcard answers and round-trips through the session file", () => {
    const answers = [answer("mc", null), answer("free", null), answer("card", "typed"), answer("card", "  ")];
    const session = { answers };
    expect(linkHandwrittenAnswers(session, "VWL/sessions/s1 worksheet.pdf")).toBe(2);
    expect(answers[0]!.answerText).toBeNull();
    expect(answers[1]!.answerText).toBe(handwrittenAnswerText("VWL/sessions/s1 worksheet.pdf", 2));
    expect(answers[1]!.answerText).toBe(
      "_(handwritten)_ [[VWL/sessions/s1 worksheet.pdf|s1 worksheet.pdf]] · Question 2",
    );
    expect(answers[2]!.answerText).toBe("typed");
    expect(handwrittenPdfOfAnswer(answers[3]!)).toBe("VWL/sessions/s1 worksheet.pdf");
    expect(handwrittenPdfOfAnswer(answers[2]!)).toBeNull();
    expect(handwrittenPdfsOfSession(session)).toEqual(["VWL/sessions/s1 worksheet.pdf"]);
  });

  it("keeps the session format valid with a handwritten answer", () => {
    const md = [
      "---",
      "exam: session",
      "format: 1",
      "session_id: s1",
      "quiz_id: vwl-01",
      "quiz_title: VWL",
      "mode: exam",
      "status: in_progress",
      "started_at: 2026-12-16T18:03",
      "---",
      "",
      "## s1#001",
      "- question_id: vwl-01-001",
      "- type: free",
      "- max_points: 4",
      "",
      "### Question",
      "Erklären Sie.",
      "",
      "### Answer",
      "> _(no answer)_",
      "",
    ].join("\n");
    const session = parseSession(md, "s1.md");
    linkHandwrittenAnswers(session, "sessions/s1.pdf");
    const reparsed = parseSession(writeSession(session), "s1.md");
    expect(handwrittenPdfsOfSession(reparsed)).toEqual(["sessions/s1.pdf"]);
  });
});

describe("grading prompts with handwritten answers", () => {
  const paths = resolveStudyLayout("study", () => false);

  it("tells the agent to read only the PDF and skip MC pages", () => {
    const prompt = buildGradingPrompt("s1", "VWL/sessions/s1.md", paths, "VWL/reviews", ["VWL/sessions/s1.pdf"]);
    expect(prompt).toContain("`VWL/sessions/s1.pdf`");
    expect(prompt).toContain("Skip multiple-choice pages");
    expect(prompt).toContain("illegible");
    const typed = buildGradingPrompt("s1", "VWL/sessions/s1.md", paths, "VWL/reviews");
    expect(typed).not.toContain("handwritten");
  });

  it("names each session's PDF in the grade-all prompt", () => {
    const prompt = buildGradeAllPendingPrompt(
      [
        { sessionFilePath: "a.md", reviewFilePath: "ra.md", reviewExists: false, handwrittenPdfPaths: ["a.pdf"] },
        { sessionFilePath: "b.md", reviewFilePath: "rb.md", reviewExists: false },
      ],
      paths,
    );
    expect(prompt).toContain("- `a.md` → `ra.md` (handwritten: `a.pdf`)");
    expect(prompt).toContain("- `b.md` → `rb.md`\n");
    expect(prompt).toContain("Read only that PDF");
  });
});

describe("transcriptions of handwritten answers", () => {
  const paths = resolveStudyLayout("study", () => false);

  it("parses an optional Transcription subsection and keeps it through validation", async () => {
    const { parseReview, validateReview } = await import("../src/formats");
    const session = parseSession(
      [
        "---", "exam: session", "format: 1", "session_id: s1", "quiz_id: q", "quiz_title: Q", "mode: exam",
        "status: submitted", "started_at: 2026-12-16T18:03", "submitted_at: 2026-12-16T18:30", "---", "",
        "## s1#001", "- question_id: q-001", "- type: free", "- max_points: 4", "",
        "### Question", "Erklären Sie.", "", "### Answer",
        "> _(handwritten)_ [[sessions/s1.pdf|s1.pdf]] · Question 1", "",
      ].join("\n"),
      "s1.md",
    );
    const review = parseReview(
      [
        "---", "exam: review", "format: 1", "session_id: s1", "date: 2026-12-17", "---", "",
        "## s1#001", "- points: 3", "", "### Transcription", "Der Preis $p$ steigt, weil [?] knapp ist.", "",
        "### Feedback", "Gut begründet.", "",
        "## s1#002", "- points: 1", "", "### Feedback", "x", "",
      ].join("\n"),
      "r.md",
    );
    expect(review.entries["s1#001"]!.transcriptionMd).toBe("Der Preis $p$ steigt, weil [?] knapp ist.");
    expect(review.entries["s1#001"]!.feedbackMd).toBe("Gut begründet.");
    expect(review.entries["s1#002"]!.transcriptionMd).toBeNull();
    const validated = validateReview(review, session);
    expect(validated.entries["s1#001"]!.transcriptionMd).toContain("[?]");
  });

  it("asks the agent to transcribe once and to grade from a corrected transcription", () => {
    const single = buildGradingPrompt("s1", "a.md", paths, "r", ["a.pdf"]);
    expect(single).toContain("`### Transcription`");
    expect(single).toContain("do not read the PDF again");
    const all = buildGradeAllPendingPrompt(
      [{ sessionFilePath: "a.md", reviewFilePath: "ra.md", reviewExists: false, handwrittenPdfPaths: ["a.pdf"] }],
      paths,
    );
    expect(all).toContain("`### Transcription`");
  });

  it("builds a regrade prompt that uses the corrected text, not the PDF", async () => {
    const { buildRegradeTranscriptionPrompt } = await import("../src/templates/agentFiles");
    const prompt = buildRegradeTranscriptionPrompt("VWL/reviews/s1.md", "VWL/sessions/s1.md", ["s1#001"], paths);
    expect(prompt).toContain("`VWL/reviews/s1.md` (entries `s1#001`)");
    expect(prompt).toContain("Do not read the PDF again");
    expect(prompt).toContain("study/validate.cjs");
  });
});
