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
      q("01 - Studium (DHBW)/4. Semester/Wirtschaftsrecht/quizzes/wr-01.md"),
    );
    expect(s.name).toBe("Wirtschaftsrecht");
    expect(s.folder).toBe("01 - Studium (DHBW)/4. Semester/Wirtschaftsrecht");
  });

  it("accepts the legacy quizze/ folder and plain module folders", () => {
    expect(moduleFolderForQuizPath("Statistik/quizze/a.md")).toBe("Statistik");
    expect(moduleFolderForQuizPath("Statistik/Quizzes/a.md")).toBe("Statistik");
    expect(resolveQuizSubject(q("Statistik/a.md")).name).toBe("Statistik");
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
        q("S/WR/quizzes/b.md", "WR 10. Vorlesung"),
        q("S/BWL/quizzes/a.md", "BWL 1"),
        q("S/WR/quizzes/a.md", "WR 2. Vorlesung"),
      ],
      (x) => x,
    );
    expect(groups.map((g) => g.name)).toEqual(["BWL", "WR"]);
    expect(groups[1]?.items.map((i) => i.title)).toEqual(["WR 2. Vorlesung", "WR 10. Vorlesung"]);
  });

  it("keeps same-named folders apart and disambiguates their names", () => {
    const groups = groupBySubject(
      [q("Sem3/Statistik/quizzes/a.md"), q("Sem4/Statistik/quizzes/b.md")],
      (x) => x,
    );
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.name).sort()).toEqual(["Statistik (Sem3)", "Statistik (Sem4)"]);
  });
});

describe("SubjectSelection", () => {
  const sel = () =>
    new SubjectSelection(
      new Map([
        ["wr", ["wr-1", "wr-2", "wr-3", "wr-4"]],
        ["bwl", ["bwl-1"]],
      ]),
    );

  it("starts with nothing selected", () => {
    const s = sel();
    expect(s.isEmpty).toBe(true);
    expect(s.subjectState("wr")).toBe("none");
    expect(s.subjectState("bwl")).toBe("none");
  });

  it("selecting a subject selects all its quizzes; excluding one gives a partial state", () => {
    const s = sel();
    s.setSubject("wr", true);
    expect(s.subjectState("wr")).toBe("all");
    expect([...s.selectedQuizIds].sort()).toEqual(["wr-1", "wr-2", "wr-3", "wr-4"]);
    s.setQuiz("wr-3", false);
    expect(s.subjectState("wr")).toBe("some");
    expect(s.selectedCountInSubject("wr")).toBe(3);
    expect(s.subjectState("bwl")).toBe("none");
    s.setSubject("wr", false);
    expect(s.isEmpty).toBe(true);
  });

  it("clear() removes everything", () => {
    const s = sel();
    s.setSubject("wr", true);
    s.setSubject("bwl", true);
    s.clear();
    expect(s.isEmpty).toBe(true);
  });
});

describe("compareQuizDisplayOrder", () => {
  it("orders lectures by their number, not alphabetically", () => {
    const dir = "01 - Studium (DHBW)/4. Semester/Wirtschaftsrecht/quizzes";
    const titles = [
      "Wirtschaftsrecht – Fragen zur 4. Vorlesung (Makler, Fracht)",
      "Wirtschaftsrecht – Fragen zur 5. Vorlesung (Gutglaubensschutz)",
      "Wirtschaftsrecht – Wiederholungsfragen 1. Vorlesung (Handelsrecht)",
      "Wirtschaftsrecht – Wiederholungsfragen 2. und 3. Vorlesung (Handelsregister)",
      "Wirtschaftsrecht – Wiederholungsfragen 10. Vorlesung",
      "Wirtschaftsrecht – Probeklausur",
    ];
    const sorted = titles
      .map((title, i) => ({ title, path: `${dir}/wr-${i}.md` }))
      .sort(compareQuizDisplayOrder)
      .map((q) => q.title);
    expect(sorted).toEqual([titles[2], titles[3], titles[0], titles[1], titles[4], titles[5]]);
  });

  it("keeps folders together and ignores digits glued to letters", () => {
    expect(leadingTitleNumber("Klausur SS2024")).toBeNull();
    expect(leadingTitleNumber("Kapitel 3")).toBe(3);
    const sorted = [
      { title: "Kapitel 1", path: "B/quizzes/a.md" },
      { title: "Kapitel 9", path: "A/quizzes/a.md" },
    ].sort(compareQuizDisplayOrder);
    expect(sorted.map((q) => q.path)).toEqual(["A/quizzes/a.md", "B/quizzes/a.md"]);
  });
});

describe("isInArchivedSubject", () => {
  const archived = ["01 - Studium/3. Semester/IT-Recht"];
  it("matches sets in the subject folder and its quizzes/ subfolder", () => {
    expect(isInArchivedSubject("01 - Studium/3. Semester/IT-Recht/quizzes/a.md", archived)).toBe(true);
    expect(isInArchivedSubject("01 - Studium/3. Semester/IT-Recht/b.md", archived)).toBe(true);
  });
  it("does not match other subjects or nested folders", () => {
    expect(isInArchivedSubject("01 - Studium/4. Semester/WR/quizzes/a.md", archived)).toBe(false);
    expect(isInArchivedSubject("01 - Studium/3. Semester/IT-Recht/Teil 2/quizzes/a.md", archived)).toBe(
      false,
    );
    expect(isInArchivedSubject("anything.md", [])).toBe(false);
  });
  it("tolerates stray slashes in the stored folder", () => {
    expect(isInArchivedSubject("X/quizzes/a.md", ["/X/"])).toBe(true);
  });
});
