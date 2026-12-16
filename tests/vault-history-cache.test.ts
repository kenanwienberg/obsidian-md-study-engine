import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { TFile } from "obsidian";
import { VaultService } from "../src/vaultService";

const SESSION_MD = readFileSync(new URL("./examples/session_valid.md", import.meta.url), "utf8");
const REVIEW_MD = readFileSync(new URL("./examples/review_valid.md", import.meta.url), "utf8");
const SID = "2026-12-16_1803_web-sec-01";

interface FakeNote {
  content: string;
  frontmatter: Record<string, unknown>;
  mtime: number;
}

/** Tiny in-memory vault: only what VaultService's history scan touches. */
function makeVault(notes: Record<string, FakeNote>) {
  const reads = { cached: 0, read: 0 };
  const fileFor = (path: string) => {
    const note = notes[path];
    if (!note) return null;
    const basename = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
    return Object.assign(new TFile(), {
      path,
      basename,
      stat: { mtime: note.mtime, size: note.content.length },
      parent: { path: path.slice(0, path.lastIndexOf("/")) || "/" },
    });
  };
  const trashed: string[] = [];
  const app = {
    fileManager: {
      trashFile: async (f: { path: string }) => {
        trashed.push(f.path);
        delete notes[f.path];
      },
    },
    vault: {
      getMarkdownFiles: () => Object.keys(notes).map((p) => fileFor(p)!),
      getAbstractFileByPath: (p: string) => fileFor(p),
      cachedRead: async (f: { path: string }) => {
        reads.cached += 1;
        return notes[f.path]!.content;
      },
      read: async (f: { path: string }) => {
        reads.read += 1;
        return notes[f.path]!.content;
      },
    },
    metadataCache: {
      getFileCache: (f: { path: string }) => {
        const note = notes[f.path];
        return note ? { frontmatter: note.frontmatter } : null;
      },
    },
  };
  const service = new VaultService(app as never, () => "", () => "central", "test");
  return { service, reads, notes, trashed };
}

function standardNotes(): Record<string, FakeNote> {
  return {
    [`sessions/${SID}.md`]: {
      content: SESSION_MD,
      frontmatter: { exam: "session", session_id: SID },
      mtime: 1,
    },
    [`reviews/${SID}.md`]: {
      content: REVIEW_MD,
      frontmatter: { exam: "review", session_id: SID },
      mtime: 1,
    },
    "notes/lecture.md": { content: "# Lecture", frontmatter: {}, mtime: 1 },
  };
}

describe("VaultService history cache", () => {
  it("parses unchanged session and review notes only once", async () => {
    const { service, reads } = makeVault(standardNotes());
    const first = await service.collectWeakQuestionIds();
    expect([...first].sort()).toEqual(["web-sec-01-001", "web-sec-01-002"]);
    expect(reads).toEqual({ cached: 1, read: 1 });

    await service.collectWeakQuestionIds();
    await service.collectPracticedQuestionIds();
    await service.discoverInProgressSessions();
    expect(reads).toEqual({ cached: 1, read: 1 });
  });

  it("re-parses a session after it changed on disk", async () => {
    const { service, reads, notes } = makeVault(standardNotes());
    await service.collectPracticedQuestionIds();
    const note = notes[`sessions/${SID}.md`]!;
    note.content = note.content.replace("- selected: A", "- selected:");
    note.mtime = 2;
    const practiced = await service.collectPracticedQuestionIds();
    expect(reads.cached).toBe(2);
    expect([...practiced]).toEqual(["web-sec-01-002"]);
  });

  it("forgets deleted sessions: their questions count as not practiced again", async () => {
    const { service, notes } = makeVault(standardNotes());
    expect((await service.collectPracticedQuestionIds()).size).toBe(2);
    delete notes[`sessions/${SID}.md`];
    expect((await service.collectPracticedQuestionIds()).size).toBe(0);
    expect((await service.collectWeakQuestionIds()).size).toBe(0);
  });

  it("finds a review outside the default folder by its session_id", async () => {
    const notes = standardNotes();
    const review = notes[`reviews/${SID}.md`]!;
    delete notes[`reviews/${SID}.md`];
    notes["elsewhere/graded.md"] = review;
    const { service } = makeVault(notes);
    const [recent] = await service.discoverRecentSubmittedSessions(1);
    expect(recent?.reviewFile?.path).toBe("elsewhere/graded.md");
    expect(recent?.score.earnedPoints).toBe(2);
  });

  it("filters recent results (used to hide archived ones)", async () => {
    const { service } = makeVault(standardNotes());
    expect(await service.discoverRecentSubmittedSessions(6, (s) => s.sessionId !== SID)).toEqual(
      [],
    );
    expect(await service.discoverRecentSubmittedSessions(6, (s) => s.sessionId === SID)).toHaveLength(1);
  });

  it("coalesces concurrent cold-cache session scans into a single vault pass", async () => {
    const { service, reads } = makeVault(standardNotes());
    const [inProgress, recent, practiced] = await Promise.all([
      service.discoverInProgressSessions(),
      service.discoverRecentSubmittedSessions(),
      service.collectPracticedQuestionIds(),
    ]);
    expect(reads.cached).toBe(1);
    expect(inProgress).toEqual([]);
    expect(recent).toHaveLength(1);
    expect([...practiced].sort()).toEqual(["web-sec-01-001", "web-sec-01-002"]);
  });

  it("deletes a result together with its review; it no longer counts as practiced", async () => {
    const { service, trashed } = makeVault(standardNotes());
    const [entry] = await service.discoverRecentSubmittedSessions(1);
    await service.trashSubmittedSession(entry!.file, entry!.reviewFile);
    expect(trashed.sort()).toEqual([`reviews/${SID}.md`, `sessions/${SID}.md`]);
    expect((await service.collectPracticedQuestionIds()).size).toBe(0);
    expect(await service.discoverRecentSubmittedSessions(6)).toEqual([]);
  });
});
