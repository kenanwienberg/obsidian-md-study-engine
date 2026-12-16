import { describe, expect, it } from "vitest";
import {
  SubjectSelection,
  compareQuizDisplayOrder,
  leadingTitleNumber,
  groupBySubject,
  isInArchivedSubject,
  moduleFolderForQuizPath,
  resolveQuizSubject,
} from "../src/formats";

const q = (path: string, title = path) => ({ path, title });

describe("resolveQuizSubject", () => {
  it("uses the folder above quizzes/ as subject name", () => {
    const s = resolveQuizSubject(
      q("Fall 2026/CS 320 Software Engineering/quizzes/se-01.md"),
    );
    expect(s.name).toBe("CS 320 Software Engineering");
    expect(s.folder).toBe("Fall 2026/CS 320 Software Engineering");
  });

  it("accepts the legacy quizze/ folder and plain module folders", () => {
    expect(moduleFolderForQuizPath("Courses/Physics/quizze/a.md")).toBe("Courses/Physics");
    expect(moduleFolderForQuizPath("Courses/Physics/Quizzes/a.md")).toBe("Courses/Physics");
    expect(resolveQuizSubject(q("Courses/Physics/a.md")).name).toBe("Physics");
  });

  it("falls back to 'Vault root' for quizzes at the vault root", () => {
    expect(resolveQuizSubject(q("a.md")).name).toBe("Vault root");
    expect(resolveQuizSubject(q("quizzes/a.md")).name).toBe("Vault root");
  });
});

describe("groupBySubject", () => {
  it("groups by module folder, sorts subjects and quiz titles naturally", () => {
    const groups = groupBySubject(
      [
        q("Courses/Networks/quizzes/b.md", "Networks Lecture 10"),
        q("Courses/Algorithms/quizzes/a.md", "Algorithms 1"),
        q("Courses/Networks/quizzes/a.md", "Networks Lecture 2"),
      ],
      (x) => x,
    );
    expect(groups.map((g) => g.name)).toEqual(["Algorithms", "Networks"]);
    expect(groups[1]?.items.map((i) => i.title)).toEqual([
      "Networks Lecture 2",
      "Networks Lecture 10",
    ]);
  });

  it("keeps same-named folders apart and disambiguates their names", () => {
    const groups = groupBySubject(
      [q("Term 1/Algorithms/quizzes/a.md"), q("Term 2/Algorithms/quizzes/b.md")],
      (x) => x,
    );
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.name).sort()).toEqual([
      "Algorithms (Term 1)",
      "Algorithms (Term 2)",
    ]);
  });
});

describe("SubjectSelection", () => {
  const sel = () =>
    new SubjectSelection(
      new Map([
        ["algo", ["algo-1", "algo-2", "algo-3", "algo-4"]],
        ["db", ["db-1"]],
      ]),
    );

  it("starts with nothing selected", () => {
    const s = sel();
    expect(s.isEmpty).toBe(true);
    expect(s.subjectState("algo")).toBe("none");
    expect(s.subjectState("db")).toBe("none");
  });

  it("selecting a subject selects all its quizzes; excluding one gives a partial state", () => {
    const s = sel();
    s.setSubject("algo", true);
    expect(s.subjectState("algo")).toBe("all");
    expect([...s.selectedQuizIds].sort()).toEqual(["algo-1", "algo-2", "algo-3", "algo-4"]);
    s.setQuiz("algo-3", false);
    expect(s.subjectState("algo")).toBe("some");
    expect(s.selectedCountInSubject("algo")).toBe(3);
    expect(s.subjectState("db")).toBe("none");
    s.setSubject("algo", false);
    expect(s.isEmpty).toBe(true);
  });

  it("clear() removes everything", () => {
    const s = sel();
    s.setSubject("algo", true);
    s.setSubject("db", true);
    s.clear();
    expect(s.isEmpty).toBe(true);
  });
});

describe("compareQuizDisplayOrder", () => {
  it("orders lectures by their number, not alphabetically", () => {
    const dir = "Fall 2026/Algorithms/quizzes";
    const titles = [
      "Algorithms – Lecture 4 Questions (Graphs, Flows)",
      "Algorithms – Lecture 5 Questions (Dynamic Programming)",
      "Algorithms – Review Questions 1. Lecture (Sorting)",
      "Algorithms – Review Questions 2 and 3 (Trees & Heaps)",
      "Algorithms – Review Questions 10. Lecture",
      "Algorithms – Practice Exam",
    ];
    const sorted = titles
      .map((title, i) => ({ title, path: `${dir}/algo-${i}.md` }))
      .sort(compareQuizDisplayOrder)
      .map((q) => q.title);
    expect(sorted).toEqual([titles[2], titles[3], titles[0], titles[1], titles[4], titles[5]]);
  });

  it("keeps folders together and ignores digits glued to letters", () => {
    expect(leadingTitleNumber("Exam CS2026")).toBeNull();
    expect(leadingTitleNumber("Chapter 3")).toBe(3);
    const sorted = [
      { title: "Chapter 1", path: "B/quizzes/a.md" },
      { title: "Chapter 9", path: "A/quizzes/a.md" },
    ].sort(compareQuizDisplayOrder);
    expect(sorted.map((q) => q.path)).toEqual(["A/quizzes/a.md", "B/quizzes/a.md"]);
  });
});

describe("isInArchivedSubject", () => {
  const archived = ["Fall 2026/CS 341 Computer Security"];
  it("matches sets in the subject folder and its quizzes/ subfolder", () => {
    expect(
      isInArchivedSubject("Fall 2026/CS 341 Computer Security/quizzes/a.md", archived),
    ).toBe(true);
    expect(isInArchivedSubject("Fall 2026/CS 341 Computer Security/b.md", archived)).toBe(true);
  });
  it("does not match other subjects or nested folders", () => {
    expect(
      isInArchivedSubject("Fall 2026/CS 320 Software Engineering/quizzes/a.md", archived),
    ).toBe(false);
    expect(
      isInArchivedSubject("Fall 2026/CS 341 Computer Security/Part 2/quizzes/a.md", archived),
    ).toBe(false);
    expect(isInArchivedSubject("anything.md", [])).toBe(false);
  });
  it("tolerates stray slashes in the stored folder", () => {
    expect(isInArchivedSubject("X/quizzes/a.md", ["/X/"])).toBe(true);
  });
});
