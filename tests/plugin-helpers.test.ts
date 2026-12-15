import { describe, expect, it } from "vitest";
import { createFormatError, extractMcPromptAndOptions } from "../src/formats";
import {
  buildFixQuizPrompt,
  buildGradingPrompt,
  joinVaultPath,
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
    expect(paths.errorTypesFile).toBe("md-study-engine/error-types.md");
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
  it("builds a grading prompt referencing exact resolved vault paths", () => {
    const paths = resolveStudyLayout("Lern-App", (p) =>
      new Set(["Lern-App/sitzungen", "Lern-App/bewertungen", "Lern-App/fehlertypen.md"]).has(p),
    );
    const prompt = buildGradingPrompt(
      "2026-12-16_1803_web-sec-01",
      "Lern-App/sitzungen/2026-12-16_1803_web-sec-01.md",
      paths,
    );

    expect(prompt).toContain("Lern-App/sitzungen/2026-12-16_1803_web-sec-01.md");
    expect(prompt).toContain("Lern-App/fehlertypen.md");
    expect(prompt).toContain("Lern-App/FORMAT.md");
    expect(prompt).toContain("Lern-App/bewertungen/2026-12-16_1803_web-sec-01.md");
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
});
