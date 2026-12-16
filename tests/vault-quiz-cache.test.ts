import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { TFile } from "obsidian";
import { CUSTOM_QUIZ_ID, type Session } from "../src/formats";
import { VaultService } from "../src/vaultService";

const QUIZ_MD = readFileSync(new URL("./examples/quiz_valid.md", import.meta.url), "utf8");
const QUIZ_PATH = "quizzes/web-sec-01.md";

interface FakeNote {
  content: string;
  /** `undefined`: not indexed by the metadata cache yet. */
  frontmatter: Record<string, unknown> | undefined;
  mtime: number;
}

/** In-memory vault with read counters; only what VaultService touches here. */
function makeVault(notes: Record<string, FakeNote>) {
  const reads = { cached: 0, read: 0 };
  const created: Record<string, string> = {};
  const fileFor = (path: string) => {
    const note = notes[path];
    if (!note) return null;
    const basename = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
    return Object.assign(new TFile(), {
      path,
      basename,
      extension: "md",
      stat: { mtime: note.mtime, size: note.content.length },
      parent: { path: path.slice(0, path.lastIndexOf("/")) || "/" },
    });
  };
  const app = {
    vault: {
      getMarkdownFiles: () => Object.keys(notes).map((p) => fileFor(p)!),
      getAbstractFileByPath: (p: string) => fileFor(p) ?? (p === "sessions" ? {} : null),
      cachedRead: async (f: { path: string }) => {
        reads.cached += 1;
        return notes[f.path]!.content;
      },
      read: async (f: { path: string }) => {
        reads.read += 1;
        return notes[f.path]!.content;
      },
      createFolder: async () => {},
      create: async (path: string, content: string) => {
        created[path] = content;
        return Object.assign(new TFile(), { path });
      },
    },
    metadataCache: {
      getFileCache: (f: { path: string }) => {
        const note = notes[f.path];
        if (!note || note.frontmatter === undefined) return null;
        return { frontmatter: note.frontmatter };
      },
    },
  };
  const service = new VaultService(app as never, () => "", () => "central", "test");
  return { service, reads, notes, created };
}

function quizNotes(): Record<string, FakeNote> {
  return {
    [QUIZ_PATH]: { content: QUIZ_MD, frontmatter: { exam: "quiz" }, mtime: 1 },
    "quizzes/other.md": {
      content: QUIZ_MD.replace(/web-sec-01/g, "other-01"),
      frontmatter: { exam: "quiz" },
      mtime: 1,
    },
    "notes/lecture.md": { content: "# Lecture", frontmatter: {}, mtime: 1 },
  };
}

function sessionFor(quizId: string, questionIds: string[]): Session {
  return {
    sessionId: "s1",
    quizId,
    quizTitle: "T",
    mode: "exam",
    status: "in_progress",
    startedAt: "2026-12-16T20:00:00+01:00",
    submittedAt: null,
    timeMin: null,
    overtimeS: null,
    durationS: null,
    appVersion: "test",
    formatVersion: 1,
    reported: [],
    path: null,
    answers: questionIds.map((questionId, i) => ({
      answerId: `s1#00${i + 1}`,
      questionId,
      type: "mc",
      questionCopyMd: "",
      tags: [],
      maxPoints: 1,
      reference: null,
      durationS: null,
      answerText: null,
      selected: [],
      correct: [],
      result: null,
      selfRating: null,
      guessed: false,
      solutionMd: null,
      rubricMd: null,
    })),
  };
}

describe("VaultService quiz cache", () => {
  it("parses unchanged quiz notes only once across discoveries", async () => {
    const { service, reads } = makeVault(quizNotes());
    const first = await service.discoverAllQuizzes();
    expect(first.map((e) => e.quiz?.quizId)).toEqual(["other-01", "web-sec-01"]);
    expect(reads.cached).toBe(2);

    await service.discoverAllQuizzes();
    await service.discoverAllQuizzes();
    expect(reads.cached).toBe(2);
  });

  it("re-parses a quiz after it changed on disk", async () => {
    const { service, reads, notes } = makeVault(quizNotes());
    await service.discoverAllQuizzes();
    const note = notes[QUIZ_PATH]!;
    note.content = note.content.replace("Web Security Basics (Practice 1)", "Renamed Set");
    note.mtime = 2;
    const entries = await service.discoverAllQuizzes();
    expect(reads.cached).toBe(3);
    expect(entries.find((e) => e.file.path === QUIZ_PATH)?.quiz?.title).toBe("Renamed Set");
  });

  it("forgets deleted quizzes", async () => {
    const { service, notes } = makeVault(quizNotes());
    await service.discoverAllQuizzes();
    expect(service.isKnownStudyPath(QUIZ_PATH)).toBe(true);
    delete notes[QUIZ_PATH];
    expect(await service.discoverAllQuizzes()).toHaveLength(1);
    expect(service.isKnownStudyPath(QUIZ_PATH)).toBe(false);
  });

  it("caches parse errors of a broken quiz too", async () => {
    const { service, reads } = makeVault({
      "quizzes/broken.md": { content: "---\nexam: quiz\n---\n", frontmatter: { exam: "quiz" }, mtime: 1 },
    });
    const [entry] = await service.discoverAllQuizzes();
    expect(entry?.quiz).toBeNull();
    expect(entry?.errors.length).toBeGreaterThan(0);
    await service.discoverAllQuizzes();
    expect(reads.cached).toBe(1);
  });
});

describe("VaultService.findSessionSources", () => {
  it("returns the session's quiz and all its questions", async () => {
    const { service } = makeVault(quizNotes());
    const sources = await service.findSessionSources(sessionFor("web-sec-01", ["web-sec-01-001"]));
    expect(sources.quizFile?.path).toBe(QUIZ_PATH);
    expect(sources.quiz?.quizId).toBe("web-sec-01");
    expect([...sources.questionsById.keys()]).toEqual([
      "web-sec-01-001",
      "web-sec-01-002",
      "web-sec-01-003",
    ]);
  });

  it("collects a custom exam's questions from several quizzes in a single pass", async () => {
    const { service, reads } = makeVault(quizNotes());
    const sources = await service.findSessionSources(
      sessionFor(CUSTOM_QUIZ_ID, ["web-sec-01-002", "other-01-001", "gone-001"]),
    );
    expect(sources.quiz).toBeNull();
    expect([...sources.questionsById.keys()].sort()).toEqual(["other-01-001", "web-sec-01-002"]);
    // One read per quiz note: no second vault scan for the question lookup.
    expect(reads.cached).toBe(2);
  });

  it("falls back to question lookup when the session's quiz no longer exists", async () => {
    const { service } = makeVault(quizNotes());
    const sources = await service.findSessionSources(sessionFor("deleted-quiz", ["other-01-001"]));
    expect(sources.quiz).toBeNull();
    expect([...sources.questionsById.keys()]).toEqual(["other-01-001"]);
  });
});

describe("VaultService document type and new sessions", () => {
  it("reads the type from disk when the metadata cache has not indexed the note yet", async () => {
    const { service, notes } = makeVault({
      "new.md": { content: "---\nlernapp: sitzung\n---\n", frontmatter: undefined, mtime: 1 },
      "plain.md": { content: "# hi", frontmatter: undefined, mtime: 1 },
    });
    const file = (p: string) =>
      Object.assign(new TFile(), { path: p, stat: { mtime: 1, size: notes[p]!.content.length } });
    expect(service.getCachedDocumentType(file("new.md"))).toBeUndefined();
    expect(await service.readDocumentType(file("new.md"))).toBe("session");
    expect(await service.readDocumentType(file("plain.md"))).toBeNull();
  });

  it("creates new session notes without the answer key", async () => {
    const { service, created } = makeVault(quizNotes());
    const quizFile = (await service.discoverAllQuizzes()).find((e) => e.file.path === QUIZ_PATH)!;
    const { file } = await service.createNewSessionFile(quizFile.quiz!, QUIZ_PATH, "sessions");
    const md = created[file.path]!;
    expect(md).toContain("status: in_progress");
    expect(md).not.toMatch(/^- correct:/m);
    expect(md).not.toContain("### Reference Solution");
    expect(md).not.toContain("### Grading Rubric");
  });
});
