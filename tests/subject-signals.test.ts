import type { CachedMetadata, TAbstractFile, TFile } from "obsidian";
import { describe, expect, it } from "vitest";
import {
  type SubjectSignalSource,
  ankiSnapshotFromFrontmatter,
  ankiStatsPathsFor,
  collectExamDateCandidates,
  collectExamDateCandidatesBySubject,
  collectSubjectContentSubfolders,
  discoverExamDateSubjectFolders,
  readAnkiSnapshot,
  readExamNoteParts,
} from "../src/hub/subjectSignals";

type Frontmatter = Record<string, unknown>;

function fakeApp(notes: Record<string, Frontmatter | null>): SubjectSignalSource {
  const files = Object.keys(notes).map(
    (path) => ({ path, name: path.slice(path.lastIndexOf("/") + 1) }) as unknown as TFile,
  );
  const cacheFor = (path: string): CachedMetadata | null => {
    if (!Object.prototype.hasOwnProperty.call(notes, path)) return null;
    const fm = notes[path];
    return fm ? { frontmatter: fm } : {};
  };
  return {
    vault: { getMarkdownFiles: () => files },
    metadataCache: {
      getFileCache: (file: TFile) => cacheFor(file.path),
      getCache: (path: string) => cacheFor(path),
    },
  };
}

const ANKI_FM: Frontmatter = {
  generated_by: "mockdown-exams",
  kind: "anki-stats",
  updated_at: "2026-12-15T10:00:00.000Z",
  subject: "Algorithms",
  cards_total: 85,
  cards_struggling: 12,
  cards_learning: 20,
  cards_strong: 45,
  cards_unseen: 8,
  struggling_ids: [],
  unseen_ids: [],
};

describe("collectExamDateCandidatesBySubject", () => {
  const app = fakeApp({
    "Wirtschaftsrecht/Klausur Wirtschaftsrecht.md": {
      exam_date: "2027-06-17",
      exam_time: "9:00",
      modul: "WR",
    },
    "Wirtschaftsrecht/Notizen/Altklausur.md": { exam_date: "2026-02-01" },
    "Wirtschaftsrecht/quizzes/Set 1.md": { exam_date: "2027-01-01" },
    "Wirtschaftsrecht/sessions/s1.md": { exam_date: "2027-01-01" },
    "Wirtschaftsrecht/Kaputt.md": { exam_date: "2027-02-30" },
    "Wirtschaftsrecht/anki-stats.md": { exam_date: "2027-01-01" },
    "Fall 2026/Info.md": { exam_date: "2027-03-01" },
    "Fall 2026/Algorithms/Exam.md": { exam_date: "2027-02-10" },
    "Root exam.md": { exam_date: "2027-04-01" },
    "Other/Deep.md": { exam_date: "2027-05-01" },
    "Wirtschaftsrecht/Plain.md": null,
  });

  it("collects valid dates with depth and skips plugin folders", () => {
    expect(collectExamDateCandidates(app, "Wirtschaftsrecht")).toEqual([
      {
        date: "2027-06-17",
        time: "09:00",
        path: "Wirtschaftsrecht/Klausur Wirtschaftsrecht.md",
        depth: 0,
      },
      { date: "2026-02-01", time: null, path: "Wirtschaftsrecht/Notizen/Altklausur.md", depth: 1 },
    ]);
  });

  it("assigns notes to the deepest subject folder and keeps the root to direct children", () => {
    const map = collectExamDateCandidatesBySubject(app, ["Fall 2026", "Fall 2026/Algorithms/", ""]);
    expect(map.get("Fall 2026")?.map((c) => c.path)).toEqual(["Fall 2026/Info.md"]);
    expect(map.get("Fall 2026/Algorithms")?.map((c) => c.path)).toEqual([
      "Fall 2026/Algorithms/Exam.md",
    ]);
    expect(map.get("")?.map((c) => c.path)).toEqual(["Root exam.md"]);
  });

  it("returns empty lists for subjects without dates", () => {
    expect(collectExamDateCandidates(app, "Nowhere")).toEqual([]);
    expect(collectExamDateCandidatesBySubject(app, []).size).toBe(0);
  });

  it("discovers exam-date-only subject folders while skipping already-covered and plugin folders", () => {
    const discovered = discoverExamDateSubjectFolders(app, ["Wirtschaftsrecht", "Fall 2026"]);
    expect(discovered).toEqual(["", "Other"]);
  });
});

describe("ankiSnapshotFromFrontmatter", () => {
  it("reads the counts of a plugin-written report", () => {
    expect(ankiSnapshotFromFrontmatter(ANKI_FM, "Algorithms/anki-stats.md")).toEqual({
      total: 85,
      strong: 45,
      learning: 20,
      struggling: 12,
      unseen: 8,
      updatedAt: "2026-12-15T10:00:00.000Z",
      path: "Algorithms/anki-stats.md",
      strugglingIds: [],
    });
  });

  it("reads struggling_ids from the frontmatter, deduplicated and trimmed", () => {
    const snap = ankiSnapshotFromFrontmatter({
      ...ANKI_FM,
      struggling_ids: ["wr-01", " wr-02 ", "", 7, null, "wr-01"],
    });
    expect(snap?.strugglingIds).toEqual(["wr-01", "wr-02"]);
  });

  it("leaves strugglingIds out when the report has no list", () => {
    const rest: Frontmatter = { ...ANKI_FM };
    delete rest["struggling_ids"];
    expect(ankiSnapshotFromFrontmatter(rest)).not.toHaveProperty("strugglingIds");
    expect(ankiSnapshotFromFrontmatter({ ...ANKI_FM, struggling_ids: "wr-01" })).not.toHaveProperty(
      "strugglingIds",
    );
  });

  it("accepts numeric strings and Date timestamps", () => {
    const snap = ankiSnapshotFromFrontmatter({
      ...ANKI_FM,
      cards_total: "10",
      cards_strong: "10",
      cards_learning: 0,
      cards_struggling: 0,
      cards_unseen: 0,
      updated_at: new Date("2026-12-01T00:00:00Z"),
    });
    expect(snap).toMatchObject({ total: 10, strong: 10, updatedAt: "2026-12-01T00:00:00.000Z" });
  });

  it("rejects foreign notes and empty reports", () => {
    expect(ankiSnapshotFromFrontmatter(null)).toBeNull();
    expect(ankiSnapshotFromFrontmatter({ ...ANKI_FM, generated_by: "someone" })).toBeNull();
    expect(ankiSnapshotFromFrontmatter({ ...ANKI_FM, kind: "quiz" })).toBeNull();
    expect(
      ankiSnapshotFromFrontmatter({
        ...ANKI_FM,
        cards_total: 0,
        cards_strong: 0,
        cards_learning: 0,
        cards_struggling: 0,
        cards_unseen: 0,
      }),
    ).toBeNull();
  });
});

describe("readAnkiSnapshot", () => {
  it("reads <folder>/anki-stats.md for normal subjects", () => {
    const app = fakeApp({ "Algorithms/anki-stats.md": ANKI_FM });
    expect(readAnkiSnapshot(app, "Algorithms")?.path).toBe("Algorithms/anki-stats.md");
    expect(readAnkiSnapshot(app, "/Algorithms/", "md-study-engine")?.total).toBe(85);
    expect(readAnkiSnapshot(app, "Other")).toBeNull();
  });

  it("checks the study folder, then the vault root, for the vault root subject", () => {
    expect(ankiStatsPathsFor("", "md-study-engine/")).toEqual([
      "md-study-engine/anki-stats.md",
      "anki-stats.md",
    ]);
    expect(ankiStatsPathsFor("", "")).toEqual(["anki-stats.md"]);
    expect(ankiStatsPathsFor("")).toEqual(["anki-stats.md"]);

    const both = fakeApp({
      "md-study-engine/anki-stats.md": {
        ...ANKI_FM,
        cards_total: 5,
        cards_strong: 5,
        cards_learning: 0,
        cards_struggling: 0,
        cards_unseen: 0,
      },
      "anki-stats.md": ANKI_FM,
    });
    expect(readAnkiSnapshot(both, "", "md-study-engine")?.path).toBe("md-study-engine/anki-stats.md");

    const rootOnly = fakeApp({ "anki-stats.md": ANKI_FM });
    expect(readAnkiSnapshot(rootOnly, "", "md-study-engine")?.path).toBe("anki-stats.md");
  });

  it("skips a report that is not indexed or not ours", () => {
    const app = fakeApp({ "Algorithms/anki-stats.md": null });
    expect(readAnkiSnapshot(app, "Algorithms")).toBeNull();
  });
});

describe("readExamNoteParts", () => {
  it("reads plain names and objects with tags, folder and weight", () => {
    const app = fakeApp({
      "Wirtschaftsrecht/Klausur Wirtschaftsrecht.md": {
        exam_date: "2027-06-17",
        parts: [
          { name: "Handels und Gesellschaftsrecht", tag: "#Handelsrecht", tags: ["gesellschaftsrecht"], weight: 60 },
          { name: "Arbeits und Insolvenzrecht", folder: "Arbeits und Insolvenzrecht", weight: 40 },
          "Grundlagen",
          { tags: ["no-name"] },
          { name: "  " },
          { name: "Bad weight", weight: -1 },
          42,
        ],
      },
    });
    expect(readExamNoteParts(app, "Wirtschaftsrecht/Klausur Wirtschaftsrecht.md")).toEqual([
      { name: "Handels und Gesellschaftsrecht", tags: ["handelsrecht", "gesellschaftsrecht"], weight: 60 },
      { name: "Arbeits und Insolvenzrecht", folder: "Arbeits und Insolvenzrecht", weight: 40 },
      { name: "Grundlagen" },
      { name: "Bad weight" },
    ]);
  });

  it("returns [] without parts or for unknown notes", () => {
    const app = fakeApp({ "M/Exam.md": { exam_date: "2027-01-01" }, "M/Odd.md": { parts: "A, B" } });
    expect(readExamNoteParts(app, "M/Exam.md")).toEqual([]);
    expect(readExamNoteParts(app, "M/Odd.md")).toEqual([]);
    expect(readExamNoteParts(app, "Missing.md")).toEqual([]);
  });
});

describe("collectSubjectContentSubfolders", () => {
  const notes: Record<string, Frontmatter | null> = {
    "Wirtschaftsrecht/Klausur Wirtschaftsrecht.md": null,
    "Wirtschaftsrecht/Handels und Gesellschaftsrecht/HGB.md": null,
    "Wirtschaftsrecht/Handels und Gesellschaftsrecht/Deep/Prokura.md": null,
    "Wirtschaftsrecht/Arbeits und Insolvenzrecht/InsO.md": null,
    "Wirtschaftsrecht/quizzes/Set 1.md": null,
    "Wirtschaftsrecht/Sessions/s1.md": null,
    "Wirtschaftsrecht/reviews/r1.md": null,
    "Wirtschaftsrecht/exports/anki.md": null,
    "Wirtschaftsrecht/.trash/old.md": null,
    "WirtschaftsrechtAlt/Other/x.md": null,
    "Root/x.md": null,
  };

  it("infers direct content folders from note paths when no folder tree is available", () => {
    const app = fakeApp(notes);
    expect(collectSubjectContentSubfolders(app, "Wirtschaftsrecht/")).toEqual([
      "Arbeits und Insolvenzrecht",
      "Handels und Gesellschaftsrecht",
    ]);
    expect(collectSubjectContentSubfolders(app, "Nowhere")).toEqual([]);
    expect(collectSubjectContentSubfolders(app, "")).toEqual(["Root", "Wirtschaftsrecht", "WirtschaftsrechtAlt"]);
  });

  it("uses the vault folder tree when available (including folders without notes)", () => {
    const folder = (name: string, children: unknown[] = []) => ({ name, path: name, children });
    const file = (name: string) => ({ name, path: name, extension: "md" });
    const tree = folder("VWL 2", [
      folder("Grundlagen Makro"),
      folder("Geld und Währung", [file("Notes.md")]),
      folder("quizzes"),
      folder("exports"),
      folder(".obsidian"),
      file("Klausur VWL 2.md"),
    ]);
    const base = fakeApp({});
    const app: SubjectSignalSource = {
      ...base,
      vault: {
        ...base.vault,
        getAbstractFileByPath: (path: string) =>
          (path === "VWL 2" ? tree : null) as unknown as TAbstractFile | null,
      },
    };
    expect(collectSubjectContentSubfolders(app, "VWL 2")).toEqual(["Geld und Währung", "Grundlagen Makro"]);
    // Unknown folder in the tree: falls back to note paths (none here).
    expect(collectSubjectContentSubfolders(app, "Missing")).toEqual([]);
  });
});
