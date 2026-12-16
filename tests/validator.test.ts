import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VaultService } from "../src/vaultService";
import { buildFirstQuizPrompt, buildFixQuizPrompt, buildGradingPrompt, resolveStudyLayout } from "../src/templates/agentFiles";

vi.mock("../src/templates/validatorBundle", () => ({ validatorBundle: "standalone CLI" }));

const cli = buildSync({
  entryPoints: ["src/cli/validate.ts"], bundle: true, platform: "node", format: "cjs", write: false,
}).outputFiles[0]!.text;
const fixture = (name: string) => readFileSync(new URL("./examples/" + name + "_valid.md", import.meta.url), "utf8");
const id = "2026-12-16_1803_web-sec-01";
const review = "reviews/" + id + ".md";
const session = "sessions/" + id + ".md";
let root: string;
function save(name: string, text: string) {
  writeFileSync(join(root, name), text);
}
function run(status: number, ...args: string[]) {
  const result = spawnSync(process.execPath, ["validate.cjs", "--json", ...args], { cwd: root, encoding: "utf8" });
  expect(result.status, result.stderr + result.stdout).toBe(status);
  return JSON.parse(result.stdout) as { errors: number; warnings: number; issues: { message: string }[] };
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mockdown cli "));
  for (const dir of ["sessions", "reviews"]) mkdirSync(join(root, dir));
  save("validate.cjs", cli);
  save(session, fixture("session"));
  save(review, fixture("review"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("standalone validator", () => {
  it("uses the plugin parsers in a vault without dependencies and ignores unrelated notes", () => {
    save("quiz.md", fixture("quiz"));
    save("notes.md", "# Notes\n\n```\n---\nexam: quiz\n---\n```");
    save("error-types.md", fixture("error_types"));
    expect(run(0, "--vault", ".", "--strict")).toMatchObject({
      quizzes: 1, questions: 3, sessions: 1, reviews: 1, errors: 0, warnings: 0,
    });
  });
  it("reports duplicate IDs across files and malformed quiz headings", () => {
    save("a.md", fixture("quiz"));
    save("b.md", fixture("quiz"));
    const issues = run(1, "--vault", ".").issues;
    expect(issues.some(i => i.message.includes("Duplicate quiz_id"))).toBe(true);
    expect(issues.some(i => i.message.includes("Duplicate question ID"))).toBe(true);
    save("a.md", fixture("quiz").replace("### Solution", "### Soluton"));
    expect(run(1, "a.md").issues[0]).toMatchObject({ line: 38 });
  });
  it("requires rubrics only in strict mode and avoids per-item false positives", () => {
    const quiz = fixture("quiz").split("### Rubric")[0]!;
    save("q.md", quiz);
    run(0, "q.md");
    expect(run(1, "--strict", "q.md").issues[0]?.message).toContain("Rubric");
    save("q.md", quiz + "### Rubric\n- 1 Pkt. je Beispiel");
    expect(run(0, "--strict", "q.md").warnings).toBe(0);
    save("q.md", quiz + "### Rubric\n- 1,5 Pkt. Erklärung\n- 1 Pkt. Beispiel");
    expect(run(0, "--strict", "q.md").warnings).toBe(1);
  });
  it("escalates skipped entries and identifies missing grades", () => {
    save(review, fixture("review").replace("points: 2\n", "points: 9\n"));
    expect(run(0, review).warnings).toBe(1);
    const issues = run(1, "--strict", review).issues;
    expect(issues.some(i => i.message.includes("Invalid points"))).toBe(true);
    expect(issues.some(i => i.message.includes("Missing valid grade"))).toBe(true);
  });
  it("checks score, catalog, feedback and recommendation tags", () => {
    save("error-types.md", fixture("error_types"));
    save(review, fixture("review").replace("2 / 5", "4 / 5").replace("wrong-reference", "unknown")
      .replace("`cookies`", "`unlisted`").replace(/### Feedback[^]*?(?=\n## )/, ""));
    expect(run(1, "--strict", review).issues.map(i => i.message).join(" ")).toMatch(
      /(?=.*Overall)(?=.*Unknown error type)(?=.*Recommendation)(?=.*Feedback)/);
  });
  it("requires answered cards but exempts blank cards", () => {
    const card = fixture("session").replace("- type: free", "- type: card");
    save(session, card);
    save(review, fixture("review").replace("2 / 5", "0 / 5").replace(/## [^\n]+#002[^]*?(?=## Recommendations)/, ""));
    expect(run(1, "--strict", review).errors).toBe(1);
    save(session, card.replace(/### Answer[^]*?(?=### Reference)/, "### Answer\n> _(no answer)_\n\n"));
    run(0, "--strict", review);
  });
  it("fails for missing sessions, mismatched filenames and usage errors", () => {
    save("reviews/other.md", fixture("review"));
    expect(run(1, "--strict", "reviews/other.md").errors).toBe(2);
    run(2, "--invalid-flag");
  });
});

it("seeds the CLI once and skips existing unindexed files", async () => {
  const files = new Map<string,string>();
  const service = new VaultService({ vault: {
    getAbstractFileByPath: (p: string) => p === "Shared" ? {} : null,
    adapter: { exists: (p: string) => Promise.resolve(files.has(p)) },
    create: (p: string, content: string) => files.set(p, content),
  }} as never, () => "Shared", () => "module", "test");
  await service.initializeAgentFiles();
  expect(files.get("Shared/validate.cjs")).toBe("standalone CLI");
  expect(files.get("Shared/AGENTS.md")).toContain("--strict");
  files.set("Shared/validate.cjs", "existing");
  expect((await service.initializeAgentFiles()).created).toHaveLength(0);
  expect(files.get("Shared/validate.cjs")).toBe("existing");
});

it("points creation, fixing and grading prompts to the configured validator", () => {
  const paths = resolveStudyLayout("My Shared Folder", () => false);
  for (const prompt of [buildFirstQuizPrompt(paths), buildFixQuizPrompt("quiz.md", [], paths.formatFile),
    buildGradingPrompt(id, session, paths, "reviews")]) {
    expect(prompt).toContain("My Shared Folder/validate.cjs");
    expect(prompt).toContain("--strict");
    expect(prompt).toContain("--json");
  }
});

describe("validator updates on plugin load", () => {
  function setup(content?: string, initialized = true) {
    const files = new Map<string, string>();
    const path = "Shared/validate.cjs";
    if (content !== undefined) files.set(path, content);
    const service = new VaultService({ vault: {
      getAbstractFileByPath: (p: string) => initialized && p.endsWith(".md") ? {} : null,
      create: (p: string, value: string) => files.set(p, value),
      adapter: {
        exists: (p: string) => files.has(p),
        read: (p: string) => files.get(p),
        process: (p: string, fn: (s: string) => string) => {
          const value = fn(files.get(p)!);
          files.set(p, value);
          return value;
        },
      },
    }} as never, () => "Shared", () => "module", "test");
    return { service, content: () => files.get(path) };
  }

  it("leaves uninitialized vaults alone", async () => {
    const vault = setup(undefined, false);
    expect(await vault.service.syncValidator()).toBe(false);
    expect(vault.content()).toBeUndefined();
  });

  it("never creates a missing CLI on load", async () => {
    const vault = setup();
    expect((await vault.service.getAgentFilesStatus()).validator).toBe("missing");
    expect(await vault.service.syncValidator()).toBe(false);
    expect(vault.content()).toBeUndefined();
  });

  it("reports readiness for an unindexed current copy", async () => {
    const vault = setup("standalone CLI");
    expect(await vault.service.syncValidator()).toBe(false);
    expect((await vault.service.getAgentFilesStatus()).validator).toBe("ready");
  });

  const previous = "// Mockdown Exams validator sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\nabc";
  it("upgrades an intact managed copy", async () => {
    const vault = setup(previous);
    expect(await vault.service.syncValidator()).toBe(true);
    expect(vault.content()).toBe("standalone CLI");
  });

  it.each(["user code", previous + " edited"])("preserves custom file %#", async text => {
    const vault = setup(text);
    expect(await vault.service.syncValidator()).toBe(false);
    expect(vault.content()).toBe(text);
    expect((await vault.service.getAgentFilesStatus()).validator).toBe("different");
  });
});

describe("read-only agent queries", () => {
  it("uses the same practice denominator as strict validation and excludes running sessions", () => {
    const practice = fixture("session")
      .replace("mode: exam", "mode: practice").replace("- type: free", "- type: card")
      .replace(/### Answer[^]*?(?=### Reference)/, "### Answer\n> _(no answer)_\n\n");
    save(session, practice);
    save(review, fixture("review").replace("2 / 5", "0 / 1").replace(/## [^\n]+#002[^]*?(?=## Recommendations)/, ""));
    save("sessions/running.md", fixture("session").replaceAll(id, "running").replace("status: submitted", "status: in_progress"));
    run(0, "--strict", review);
    expect(run(0, "pending-reviews")).toMatchObject({ version: 1, pending: [] });
    expect(readFileSync(join(root, session), "utf8")).toBe(practice);
  });

  it("distinguishes unresolved MC results, invalid entries and missing points", () => {
    save(session, fixture("session").replace("- result: incorrect", "").replace("- correct: D", ""));
    save(review, fixture("review").replace("points: 2\n", "points: 9\n"));
    expect(run(0, "pending-reviews")).toMatchObject({
      pending: [{
        sessionPath: session, reviewPath: review, pendingAnswerIds: [id + "#002"],
        unresolvedMcIds: [id + "#001"], invalidEntries: [{ code: "invalid_points", answerId: id + "#002" }],
      }],
    });
    expect(run(1, "--strict", review).issues.some(i => i.message.includes("Omit Overall"))).toBe(true);
  });

  it("reports broken reviews without leaking parser input and handles legacy folders", () => {
    save(review, "---\nexam: review\nformat: [private-example\n---\n");
    mkdirSync(join(root, "sitzungen"));
    mkdirSync(join(root, "bewertungen"));
    save("sitzungen/old.md", fixture("session").replaceAll(id, "old").replace("exam: session", "lernapp: sitzung"));
    const result = run(1, "pending-reviews");
    expect(JSON.stringify(result)).not.toContain("private-example");
    expect(result).toMatchObject({
      ok: false,
      pending: [
        { sessionPath: session, pendingAnswerIds: [id + "#002"] },
        { sessionPath: "sitzungen/old.md", reviewPath: "reviews/old.md", pendingAnswerIds: ["old#002"] },
      ],
    });
  });

  it("scopes central mixed runs by question ID across same-named folders", () => {
    const a = "Fall 2026/Seminar";
    const b = "Spring 2026/Seminar";
    for (const dir of [a, b]) mkdirSync(join(root, dir, "quizzes"), { recursive: true });
    const [header, mc, free] = fixture("quiz").split(/\n(?=## web-sec-01-)/);
    save(a + "/quizzes/set.md", header + "\n" + mc);
    save(b + "/quizzes/set.md", header!.replace("quiz_id: web-sec-01", "quiz_id: other") + "\n" + free);
    save(session, fixture("session").replace("quiz_id: web-sec-01", "quiz_id: custom"));
    save(review, fixture("review").replace("points: 2\n", "points: 8\n"));
    expect(run(0, "pending-reviews", "--subject", a)).toMatchObject({ pending: [] });
    expect(run(0, "pending-reviews", "--subject", b)).toMatchObject({
      pending: [{ pendingAnswerIds: [id + "#002"], reviewPath: review }],
    });
    const data = run(0, "profile", "--subject", a);
    expect(data).toMatchObject({
      profiles: [{ subject: a, total: 1, practiced: 1, gradedQuestions: 1, weak: 1,
        weakQuestionIds: ["web-sec-01-001"], errorTypes: { "wrong-reference": 1 } }],
    });
    expect(JSON.stringify(data)).not.toContain("web-sec-01-002");
    expect(JSON.stringify(data)).not.toContain("csrf");
    expect(run(0, "profile")).toMatchObject({ profiles: [{ subject: a }, { subject: b }] });
    run(2, "profile", "--subject", "../");
    run(2, "profile", "--subject", "Seminar");
  });

  it("counts attempts separately from distinct questions and retains MC-only feedback", () => {
    save("set.md", fixture("quiz"));
    const mcOnly = fixture("session").split("## " + id + "#002")[0]!.replaceAll(id, "another");
    save("sessions/another.md", mcOnly);
    save("reviews/another.md", fixture("review").replace(/## [^\n]+#002[^]*?(?=## Recommendations)/, "")
      .replaceAll(id, "another"));
    save("anki-stats.md", "---\nkind: anki-stats\ngenerated_by: mockdown-exams\ncards_strong: 2\n---\n");
    const result = run(0, "profile", "--subject", ".");
    expect(result).toMatchObject({
      version: 1,
      profiles: [{
        subject: ".", sessions: 2, total: 3, practiced: 2, gradedQuestions: 2, attempts: 3,
        gradedAttempts: 3, repeatedWeak: { "web-sec-01-001": 2 },
        errorTypes: { "wrong-reference": 2 }, readiness: { score: 65 },
      }],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).toContain("reviews/another.md");
    for (const secret of [root, "unpredictable", "HttpOnly", "Core security intuition", "Write out"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(run(0, "profile", "--vault", root)).toEqual(result);
  });

  it("lists a missing review in an existing legacy folder, including in plain text", () => {
    mkdirSync(join(root, "History/sitzungen"), { recursive: true });
    mkdirSync(join(root, "History/bewertungen"));
    save("History/sitzungen/demo.md", fixture("session").replaceAll(id, "demo"));
    const output = spawnSync(process.execPath, ["validate.cjs", "pending-reviews"], { cwd: root, encoding: "utf8" });
    expect(output.status).toBe(0);
    expect(output.stdout).toContain("History/sitzungen/demo.md → History/bewertungen/demo.md");
    expect(output.stdout).toContain("Missing grades: demo#002");
  });

  it("does not attribute ambiguous answers", () => {
    save("one.md", fixture("quiz"));
    save("two.md", fixture("quiz"));
    const result = run(1, "profile");
    expect(result).toMatchObject({ unassignedAnswers: 2 });
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "duplicate_question_id" }));
  });
});
