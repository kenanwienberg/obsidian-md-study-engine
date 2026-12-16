import { describe, expect, it } from "vitest";
import { createFormatError, extractMcPromptAndOptions, parseQuiz } from "../src/formats";
import {
  STARTER_DEMO_QUIZ_MD,
  buildAnkiExportPrompt,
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
    expect(paths.formatFile).toBe("md-study-engine/FORMAT.md");
    expect(paths.agentsFile).toBe("md-study-engine/AGENTS.md");
    expect(paths.isLegacy).toBe(false);
  });

  it("auto-detects legacy German study folders when present", () => {
    const existing = new Set([
      "Study/legacy-app/quizze",
      "Study/legacy-app/sitzungen",
      "Study/legacy-app/bewertungen",
    ]);
    const paths = resolveStudyLayout("/Study/legacy-app/", (p) => existing.has(p));

    expect(paths.isLegacy).toBe(true);
    expect(paths.quizzesDir).toBe("Study/legacy-app/quizze");
    expect(paths.sessionsDir).toBe("Study/legacy-app/sitzungen");
    expect(paths.reviewsDir).toBe("Study/legacy-app/bewertungen");
    expect(paths.formatFile).toBe("Study/legacy-app/FORMAT.md");
  });

  it("supports empty study folder (vault root)", () => {
    const paths = resolveStudyLayout("", () => false);
    expect(paths.studyFolder).toBe("");
    expect(paths.sessionsDir).toBe("sessions");
    expect(paths.formatFile).toBe("FORMAT.md");
  });
});

describe("prompt builders", () => {
  it("builds a grading prompt referencing exact session, FORMAT.md, and resolved review paths", () => {
    const paths = resolveStudyLayout("Courses/md-study-engine", () => false);
    const prompt = buildGradingPrompt(
      "2026-12-16_1803_algo-01",
      "Courses/Algorithms/sessions/2026-12-16_1803_algo-01.md",
      paths,
      "Courses/Algorithms/reviews",
    );
    expect(prompt).toContain("Courses/Algorithms/sessions/2026-12-16_1803_algo-01.md");
    expect(prompt).toContain("Courses/md-study-engine/FORMAT.md");
    expect(prompt).toContain("Courses/Algorithms/reviews/2026-12-16_1803_algo-01.md");
    expect(prompt).not.toContain("error-types.md");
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
    const paths = resolveStudyLayout("Courses/md-study-engine", () => false);
    const modulePrompt = buildFirstQuizPrompt(paths, "module");
    expect(modulePrompt).toContain("Courses/md-study-engine/AGENTS.md");
    expect(modulePrompt).toContain("Courses/md-study-engine/FORMAT.md");
    expect(modulePrompt).toContain("<subject-folder>/quizzes/<quiz-id>.md");

    const centralPrompt = buildFirstQuizPrompt(paths, "central");
    expect(centralPrompt).toContain("Courses/md-study-engine/quizzes/<subject>/<quiz-id>.md");
  });
});

describe("resolveSessionDirsForQuiz & resolveReviewsDirForSession", () => {
  it("places sessions/ and reviews/ as siblings when quiz is inside <module>/quizzes/", () => {
    const studyPaths = resolveStudyLayout("Courses/md-study-engine", () => false);
    const dirs = resolveSessionDirsForQuiz(
      "Courses/Algorithms/quizzes/algo-01.md",
      studyPaths,
      "module",
      () => false,
    );
    expect(dirs.sessionsDir).toBe("Courses/Algorithms/sessions");
    expect(dirs.reviewsDir).toBe("Courses/Algorithms/reviews");
  });

  it("places sessions/ and reviews/ directly under folder when quiz has no quizzes/ subfolder", () => {
    const studyPaths = resolveStudyLayout("Courses/md-study-engine", () => false);
    const dirs = resolveSessionDirsForQuiz(
      "Courses/Algorithms/algo-01.md",
      studyPaths,
      "module",
      () => false,
    );
    expect(dirs.sessionsDir).toBe("Courses/Algorithms/sessions");
    expect(dirs.reviewsDir).toBe("Courses/Algorithms/reviews");
  });

  it("uses central studyPaths in central mode", () => {
    const studyPaths = resolveStudyLayout("Courses/md-study-engine", () => false);
    const dirs = resolveSessionDirsForQuiz(
      "Courses/Algorithms/quizzes/algo-01.md",
      studyPaths,
      "central",
      () => false,
    );
    expect(dirs.sessionsDir).toBe("Courses/md-study-engine/sessions");
    expect(dirs.reviewsDir).toBe("Courses/md-study-engine/reviews");
  });

  it("resolves matching module reviews/ directory from a session file path", () => {
    const studyPaths = resolveStudyLayout("Courses/md-study-engine", () => false);
    const reviewsDir = resolveReviewsDirForSession(
      "Courses/Databases/sessions/2026-12-15_1323_sql-01.md",
      studyPaths,
      "module",
      () => false,
    );
    expect(reviewsDir).toBe("Courses/Databases/reviews");
  });
});

describe("detectExistingStudyFolder & starter demo quiz", () => {
  it("prioritizes folder containing FORMAT.md & AGENTS.md over individual module quizzes/ folders", () => {
    const folders = [
      "Courses",
      "Courses/md-study-engine",
      "Courses/CS 341 Computer Security/quizzes",
      "Courses/CS 341 Computer Security/sessions",
    ];
    const files = [
      "Courses/md-study-engine/FORMAT.md",
      "Courses/md-study-engine/AGENTS.md",
    ];
    expect(detectExistingStudyFolder(folders, "md-study-engine", files)).toBe(
      "Courses/md-study-engine",
    );
    expect(
      detectExistingStudyFolder(folders, "Courses/md-study-engine", files),
    ).toBeNull();
  });

  it("detects a nested legacy German central study folder when present", () => {
    const folders = [
      "Study",
      "Study/legacy-app",
      "Study/legacy-app/quizze",
      "Study/legacy-app/sitzungen",
      "Study/legacy-app/bewertungen",
      "Notes",
    ];
    expect(detectExistingStudyFolder(folders, "md-study-engine")).toBe(
      "Study/legacy-app",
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

describe("buildAnkiExportPrompt", () => {
  it("asks for an Anki text-import file with GUID and tag columns", () => {
    const prompt = buildAnkiExportPrompt(resolveStudyLayout("md-study-engine/", () => false));
    expect(prompt).toContain("#separator:tab");
    expect(prompt).toContain("#guid column:1");
    expect(prompt).toContain("#tags column:4");
    expect(prompt).toContain("mse-id:<question_id>");
    expect(prompt).toContain("\\(…\\)");
    expect(prompt).toContain("md-study-engine/FORMAT.md");
  });
});

describe("buildGradeAllPendingPrompt", () => {
  it("lists every session with its review path and keeps the grading rules", async () => {
    const { buildGradeAllPendingPrompt, buildGradingPrompt } = await import("../src/templates/agentFiles");
    const paths = {
      studyFolder: "study", quizzesDir: "study/quizzes", sessionsDir: "study/sessions",
      reviewsDir: "study/reviews", formatFile: "study/FORMAT.md", agentsFile: "study/AGENTS.md",
      isLegacy: false,
    };
    const all = buildGradeAllPendingPrompt(
      [
        { sessionFilePath: "VWL/sessions/a.md", reviewFilePath: "VWL/reviews/a.md", reviewExists: false },
        { sessionFilePath: "Recht/sessions/b.md", reviewFilePath: "Recht/reviews/b.md", reviewExists: true },
      ],
      paths,
    );
    expect(all).toContain("- `VWL/sessions/a.md` → `VWL/reviews/a.md`\n");
    expect(all).toContain("- `Recht/sessions/b.md` → `Recht/reviews/b.md` (review exists");
    expect(all).toContain("## Recommendations");
    expect(all).toContain("study/validate.cjs");
    const single = buildGradingPrompt("a", "VWL/sessions/a.md", paths, "VWL/reviews");
    expect(single).toContain("## Recommendations");
    expect(single).toContain("`VWL/reviews/a.md`");
  });
});
