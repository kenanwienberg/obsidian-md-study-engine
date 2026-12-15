import { describe, expect, it } from "vitest";
import { createFormatError, extractMcPromptAndOptions, parseQuiz } from "../src/formats";
import {
  STARTER_DEMO_QUIZ_MD,
  buildFirstQuizPrompt,
  buildFixQuizPrompt,
  buildGradingPrompt,
  detectExistingStudyFolder,
  joinVaultPath,
  resolveReviewsDirForSession,
  resolveSessionDirsForQuiz,
  resolveStudyLayout,
} from "../src/templates/agentFiles";

describe("extractMcPromptAndOptions", () => {
  it("splits prompt markdown and canonical A..I options cleanly", () => {
    const copy = [
      "Which attribute blocks `document.cookie`?",
      "",
      "A. `Secure`",
      "B. `SameSite=Lax`",
      "C. `HttpOnly`",
    ].join("\n");

    const parsed = extractMcPromptAndOptions(copy);
    expect(parsed.promptMd).toBe("Which attribute blocks `document.cookie`?");
    expect(parsed.options).toEqual([
      { letter: "A", text: "`Secure`" },
      { letter: "B", text: "`SameSite=Lax`" },
      { letter: "C", text: "`HttpOnly`" },
    ]);
  });

  it("falls back gracefully when fewer than 2 trailing option lines exist", () => {
    const copy = "Just a plain prompt with no options.";
    const parsed = extractMcPromptAndOptions(copy);
    expect(parsed.promptMd).toBe(copy);
    expect(parsed.options).toEqual([]);
  });
});

describe("resolveStudyLayout", () => {
  it("defaults to canonical English layout inside study folder", () => {
    const paths = resolveStudyLayout("md-study-engine/", () => false);
    expect(paths.studyFolder).toBe("md-study-engine");
    expect(paths.quizzesDir).toBe("md-study-engine/quizzes");
    expect(paths.sessionsDir).toBe("md-study-engine/sessions");
    expect(paths.reviewsDir).toBe("md-study-engine/reviews");
    expect(paths.errorTypesFile).toBeNull();
    expect(paths.recommendedErrorTypesFile).toBe("md-study-engine/error-types.md");
    expect(paths.formatFile).toBe("md-study-engine/FORMAT.md");
    expect(paths.agentsFile).toBe("md-study-engine/AGENTS.md");
    expect(paths.isLegacy).toBe(false);
  });

  it("auto-detects legacy German study folders when present", () => {
    const existing = new Set([
      "Lern-App/quizze",
      "Lern-App/sitzungen",
      "Lern-App/bewertungen",
      "Lern-App/fehlertypen.md",
    ]);
    const paths = resolveStudyLayout("/Lern-App/", (p) => existing.has(p));

    expect(paths.isLegacy).toBe(true);
    expect(paths.quizzesDir).toBe("Lern-App/quizze");
    expect(paths.sessionsDir).toBe("Lern-App/sitzungen");
    expect(paths.reviewsDir).toBe("Lern-App/bewertungen");
    expect(paths.errorTypesFile).toBe("Lern-App/fehlertypen.md");
    expect(paths.formatFile).toBe("Lern-App/FORMAT.md");
  });

  it("supports empty study folder (vault root)", () => {
    const paths = resolveStudyLayout("", () => false);
    expect(paths.studyFolder).toBe("");
    expect(paths.sessionsDir).toBe("sessions");
    expect(paths.formatFile).toBe("FORMAT.md");
  });
});

describe("prompt builders", () => {
  it("builds a grading prompt referencing error-types only when present", () => {
    const pathsWithoutCatalog = resolveStudyLayout("md-study-engine", () => false);
    const promptWithout = buildGradingPrompt(
      "2026-12-16_1803_web-sec-01",
      "md-study-engine/sessions/2026-12-16_1803_web-sec-01.md",
      pathsWithoutCatalog,
    );
    expect(promptWithout).toContain("md-study-engine/sessions/2026-12-16_1803_web-sec-01.md");
    expect(promptWithout).toContain("md-study-engine/FORMAT.md");
    expect(promptWithout).toContain("md-study-engine/reviews/2026-12-16_1803_web-sec-01.md");
    expect(promptWithout).not.toContain("error-types.md");

    const pathsWithCatalog = resolveStudyLayout("Lern-App", (p) =>
      new Set(["Lern-App/sitzungen", "Lern-App/bewertungen", "Lern-App/fehlertypen.md"]).has(p),
    );
    const promptWith = buildGradingPrompt(
      "2026-12-16_1803_web-sec-01",
      "Lern-App/sitzungen/2026-12-16_1803_web-sec-01.md",
      pathsWithCatalog,
    );
    expect(promptWith).toContain("Lern-App/fehlertypen.md");
    expect(promptWith).toContain("Lern-App/bewertungen/2026-12-16_1803_web-sec-01.md");
  });

  it("builds a fix prompt containing file path, format path, and formatted errors", () => {
    const prompt = buildFixQuizPrompt(
      "quizzes/broken.md",
      [createFormatError("Unknown section '### Soluton'.", "quizzes/broken.md", 14, "broken-01-001")],
      "md-study-engine/FORMAT.md",
    );

    expect(prompt).toContain("quizzes/broken.md");
    expect(prompt).toContain("md-study-engine/FORMAT.md");
    expect(prompt).toContain("quizzes/broken.md:14 [broken-01-001]: Unknown section '### Soluton'.");
  });

  it("normalizes slashes cleanly in joinVaultPath", () => {
    expect(joinVaultPath("/a/", "/b\\c/", "d.md")).toBe("a/b/c/d.md");
  });

  it("builds a first-quiz agent prompt for module mode and central mode", () => {
    const paths = resolveStudyLayout("01 - Studium/md-study-engine", () => false);
    const modulePrompt = buildFirstQuizPrompt(paths, "module");
    expect(modulePrompt).toContain("01 - Studium/md-study-engine/AGENTS.md");
    expect(modulePrompt).toContain("01 - Studium/md-study-engine/FORMAT.md");
    expect(modulePrompt).toContain("<subject-folder>/quizzes/<quiz-id>.md");

    const centralPrompt = buildFirstQuizPrompt(paths, "central");
    expect(centralPrompt).toContain("01 - Studium/md-study-engine/quizzes/<subject>/<quiz-id>.md");
  });
});

describe("resolveSessionDirsForQuiz & resolveReviewsDirForSession", () => {
  it("places sessions/ and reviews/ as siblings when quiz is inside <module>/quizzes/", () => {
    const studyPaths = resolveStudyLayout("01 - Studium/md-study-engine", () => false);
    const dirs = resolveSessionDirsForQuiz(
      "01 - Studium/4. Semester/Wirtschaftsrecht/quizzes/hgb-01.md",
      studyPaths,
      "module",
      () => false,
    );
    expect(dirs.sessionsDir).toBe("01 - Studium/4. Semester/Wirtschaftsrecht/sessions");
    expect(dirs.reviewsDir).toBe("01 - Studium/4. Semester/Wirtschaftsrecht/reviews");
  });

  it("places sessions/ and reviews/ directly under folder when quiz has no quizzes/ subfolder", () => {
    const studyPaths = resolveStudyLayout("01 - Studium/md-study-engine", () => false);
    const dirs = resolveSessionDirsForQuiz(
      "01 - Studium/4. Semester/Wirtschaftsrecht/hgb-01.md",
      studyPaths,
      "module",
      () => false,
    );
    expect(dirs.sessionsDir).toBe("01 - Studium/4. Semester/Wirtschaftsrecht/sessions");
    expect(dirs.reviewsDir).toBe("01 - Studium/4. Semester/Wirtschaftsrecht/reviews");
  });

  it("uses central studyPaths in central mode", () => {
    const studyPaths = resolveStudyLayout("01 - Studium/md-study-engine", () => false);
    const dirs = resolveSessionDirsForQuiz(
      "01 - Studium/4. Semester/Wirtschaftsrecht/quizzes/hgb-01.md",
      studyPaths,
      "central",
      () => false,
    );
    expect(dirs.sessionsDir).toBe("01 - Studium/md-study-engine/sessions");
    expect(dirs.reviewsDir).toBe("01 - Studium/md-study-engine/reviews");
  });

  it("resolves matching module reviews/ directory from a session file path", () => {
    const studyPaths = resolveStudyLayout("01 - Studium/md-study-engine", () => false);
    const reviewsDir = resolveReviewsDirForSession(
      "01 - Studium/3. Semester/IT-Recht/sessions/2026-12-15_1323_dsgvo.md",
      studyPaths,
      "module",
      () => false,
    );
    expect(reviewsDir).toBe("01 - Studium/3. Semester/IT-Recht/reviews");
  });
});

describe("detectExistingStudyFolder & starter demo quiz", () => {
  it("prioritizes folder containing FORMAT.md & AGENTS.md over individual module quizzes/ folders", () => {
    const folders = [
      "01 - Studium (DHBW)",
      "01 - Studium (DHBW)/md-study-engine",
      "01 - Studium (DHBW)/3. Semester/IT-Recht/quizzes",
      "01 - Studium (DHBW)/3. Semester/IT-Recht/sessions",
    ];
    const files = [
      "01 - Studium (DHBW)/md-study-engine/FORMAT.md",
      "01 - Studium (DHBW)/md-study-engine/AGENTS.md",
    ];
    expect(detectExistingStudyFolder(folders, "md-study-engine", files)).toBe(
      "01 - Studium (DHBW)/md-study-engine",
    );
    expect(
      detectExistingStudyFolder(folders, "01 - Studium (DHBW)/md-study-engine", files),
    ).toBeNull();
  });

  it("detects a nested legacy German central study folder when present", () => {
    const folders = [
      "01 - Studium (DHBW)",
      "01 - Studium (DHBW)/Lern-App",
      "01 - Studium (DHBW)/Lern-App/quizze",
      "01 - Studium (DHBW)/Lern-App/sitzungen",
      "01 - Studium (DHBW)/Lern-App/bewertungen",
      "02 - Arbeit",
    ];
    expect(detectExistingStudyFolder(folders, "md-study-engine")).toBe(
      "01 - Studium (DHBW)/Lern-App",
    );
  });

  it("embeds a starter demo quiz that strictly passes parseQuiz()", () => {
    const quiz = parseQuiz(STARTER_DEMO_QUIZ_MD, "quizzes/md-study-engine-starter.md");
    expect(quiz.quizId).toBe("md-study-engine-starter");
    expect(quiz.questions).toHaveLength(3);
    expect(quiz.questions.map((q) => q.type)).toEqual(["mc", "free", "card"]);
    expect(quiz.questions[0]!.options.filter((o) => o.correct)).toHaveLength(3);
  });
});
