// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import type { Question, Quiz } from "../src/formats";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { CustomExamModal } from "../src/views/CustomExamModal";

function makeQuiz(quizId: string, path: string, title: string, points: number[]): Quiz {
  const questions: Question[] = points.map((p, i) => ({
    questionId: `${quizId}-${i + 1}`,
    quizId,
    type: "free",
    questionMd: "Q?",
    title: null,
    tags: [`${quizId}-tag`],
    points: p,
    reference: null,
    options: [],
    solutionMd: "A",
    rubricMd: null,
    explanationMd: null,
    shuffle: false,
    line: null,
  }));
  return {
    quizId,
    title,
    questions,
    tags: [],
    timeMin: null,
    source: null,
    formatVersion: 1,
    path,
  };
}

function entry(quiz: Quiz) {
  const path = quiz.path ?? "";
  return {
    file: { path } as never,
    folder: path.slice(0, path.lastIndexOf("/")),
    quiz,
    errors: [],
  };
}

const NET = "Fall 2026/Networks";
const ALGO = "Fall 2026/Algorithms";

const started: Quiz[] = [];

function openModal(
  weakQuestionIds: ReadonlySet<string> = new Set(),
  practicedQuestionIds: ReadonlySet<string> = new Set(),
  preset: ConstructorParameters<typeof CustomExamModal>[5] = {},
  ankiStrugglingIds: ReadonlySet<string> = new Set(),
) {
  const plugin = {
    vaultService: { getCustomExamSessionsDir: () => "sessions" },
    startCustomExam: async (quiz: Quiz) => {
      started.push(quiz);
    },
  };
  const entries = [
    entry(makeQuiz("net-1", `${NET}/quizzes/net-1.md`, "Networks Lecture 1", [2, 3])),
    entry(makeQuiz("net-2", `${NET}/quizzes/net-2.md`, "Networks Lecture 2", [5])),
    entry(makeQuiz("algo-1", `${ALGO}/quizzes/algo-1.md`, "Algorithms 1", [4])),
  ];
  const modal = new CustomExamModal(
    {} as never,
    plugin as never,
    entries,
    weakQuestionIds,
    practicedQuestionIds,
    preset,
    ankiStrugglingIds,
  );
  modal.open();
  const root = modal.contentEl;
  const subjectBoxes = () =>
    Array.from(
      root.querySelectorAll<HTMLInputElement>(".mse-mixer-folder-row input[type=checkbox]"),
    );
  const quizBoxes = () =>
    Array.from(root.querySelectorAll<HTMLInputElement>(".mse-mixer-quiz-row input[type=checkbox]"));
  const startBtn = () =>
    Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Start custom exam",
    );
  const badge = () => root.querySelector(".mse-mixer-status .mse-badge")?.textContent ?? "";
  return { root, subjectBoxes, quizBoxes, startBtn, badge };
}

function click(input: HTMLInputElement) {
  input.checked = !input.checked;
  input.dispatchEvent(new Event("change"));
}

describe("CustomExamModal subject picker", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  it("can open with one subject and 'not practiced yet' preselected (Study Hub buttons)", () => {
    const { root, subjectBoxes, quizBoxes, badge, startBtn } = openModal(
      new Set(),
      new Set(["net-1-1"]),
      { subjectKey: `folder:${NET}`, onlyUnpracticed: true },
    );
    // Subjects are sorted by name: Algorithms, Networks.
    expect(subjectBoxes().map((b) => b.checked)).toEqual([false, true]);
    expect(quizBoxes().map((b) => b.checked)).toEqual([false, true, true]);
    const unpracticed = Array.from(root.querySelectorAll("label")).find((l) =>
      l.textContent?.includes("haven't practiced yet"),
    );
    expect(unpracticed?.querySelector("input")?.checked).toBe(true);
    expect(badge()).toMatch(/^2 matching questions/);
    expect(startBtn()?.disabled).toBe(false);
  });

  it("offers 'Struggled in Anki' only when a report lists struggling questions", () => {
    const hasToggle = (root: HTMLElement) =>
      Array.from(root.querySelectorAll("label")).some((l) => l.textContent === "Struggled in Anki");
    expect(hasToggle(openModal().root)).toBe(false);
    document.body.replaceChildren();
    const { root, badge } = openModal(new Set(), new Set(), { subjectKey: `folder:${NET}` }, new Set(["net-1-1"]));
    expect(hasToggle(root)).toBe(true);
    const label = Array.from(root.querySelectorAll("label")).find(
      (l) => l.textContent === "Struggled in Anki",
    )!;
    click(label.querySelector("input")!);
    expect(badge()).toMatch(/^1 matching question/);
  });

  it("preselects topic tags case-insensitively (weak-topic pills on the dashboard)", () => {
    const { root, badge } = openModal(new Set(), new Set(), {
      subjectKey: `folder:${NET}`,
      tags: ["#NET-1-TAG", "unknown"],
    });
    const selected = Array.from(root.querySelectorAll(".mse-tag-pill.is-selected")).map(
      (p) => p.textContent,
    );
    expect(selected).toEqual(["#net-1-tag"]);
    expect(badge()).toMatch(/^2 matching questions/);
  });

  it("preselects 'Struggled in Anki' only when the report lists struggling questions", () => {
    const preset = { subjectKey: `folder:${NET}`, onlyAnkiStruggling: true };
    const { root, badge } = openModal(new Set(), new Set(), preset, new Set(["net-1-1"]));
    const label = Array.from(root.querySelectorAll("label")).find(
      (l) => l.textContent === "Struggled in Anki",
    )!;
    expect(label.querySelector("input")?.checked).toBe(true);
    expect(badge()).toMatch(/^1 matching question/);

    document.body.replaceChildren();
    // Without struggling IDs the toggle is hidden, so the preset must not filter invisibly.
    expect(openModal(new Set(), new Set(), preset).badge()).toMatch(/^3 matching questions/);
  });

  it("opens with nothing selected", () => {
    const { subjectBoxes, quizBoxes, startBtn, badge } = openModal();
    expect(subjectBoxes()).toHaveLength(2);
    expect(quizBoxes()).toHaveLength(3);
    for (const box of [...subjectBoxes(), ...quizBoxes()]) {
      expect(box.checked).toBe(false);
      expect(box.indeterminate).toBe(false);
    }
    expect(badge()).toMatch(/^0 matching questions/);
    expect(startBtn()?.disabled).toBe(true);
  });

  it("fills the status bar and tag hint on open", () => {
    const { root, badge } = openModal();
    expect(badge()).toBe("0 matching questions · 0 pts available");
    expect(root.querySelector(".mse-mixer-tags-wrap")?.textContent).toBe("Select a subject first.");
    expect(root.querySelector(".mse-mixer-status")?.textContent).toContain("Saves session to:");
  });

  it("shows only question counts in the list and offers 10/20/40 pt presets", () => {
    const { root } = openModal();
    const counts = Array.from(root.querySelectorAll(".mse-mixer-quiz-row .mse-mixer-count")).map(
      (e) => e.textContent,
    );
    expect(counts).toEqual(["1 q", "2 q", "1 q"]);
    const summaries = Array.from(root.querySelectorAll(".mse-mixer-subject-summary")).map(
      (e) => e.textContent,
    );
    expect(summaries).toEqual(["1 q · 0/1 practiced", "3 q · 0/3 practiced"]);
    const labels = Array.from(root.querySelectorAll("button")).map((b) => b.textContent);
    expect(labels).toContain("10 pts");
    expect(labels).toContain("20 pts");
    expect(labels).toContain("40 pts");
    expect(labels.some((l) => l?.includes("120"))).toBe(false);
  });

  it("keeps every quiz row to three grid cells (checkbox, title, count + coverage)", () => {
    const { root } = openModal();
    const rows = Array.from(root.querySelectorAll(".mse-mixer-quiz-row"));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.children).toHaveLength(3);
      expect(row.lastElementChild?.querySelector(".mse-mixer-coverage")).not.toBeNull();
    }
  });

  it("shows the subject folder name instead of the full path", () => {
    const { root } = openModal();
    const names = Array.from(root.querySelectorAll(".mse-mixer-folder-name")).map(
      (e) => e.textContent,
    );
    expect(names).toEqual(["Algorithms", "Networks"]);
    const paths = Array.from(root.querySelectorAll(".mse-mixer-subject-path")).map(
      (e) => e.textContent,
    );
    expect(paths).toContain(NET);
  });

  it("has no 'Select all' button", () => {
    const { root } = openModal();
    const labels = Array.from(root.querySelectorAll("button")).map((b) => b.textContent);
    expect(labels).not.toContain("Select all");
    expect(labels).toContain("Clear");
  });

  it("ticking a subject selects its quizzes; unticking one shows a partial state", () => {
    const { root, subjectBoxes, quizBoxes, startBtn, badge } = openModal();
    const netBox = subjectBoxes()[1]!; // sorted: Algorithms, Networks
    click(netBox);
    expect(quizBoxes().map((b) => b.checked)).toEqual([false, true, true]);
    expect(badge()).toMatch(/^3 matching questions · 10 pts/);
    expect(startBtn()?.disabled).toBe(false);

    click(quizBoxes()[2]!); // exclude "Networks Lecture 2"
    expect(netBox.checked).toBe(false);
    expect(netBox.indeterminate).toBe(true);
    const summaries = Array.from(root.querySelectorAll(".mse-mixer-subject-summary")).map(
      (e) => e.textContent,
    );
    expect(summaries[1]).toBe("2 of 3 q · 0/3 practiced");

    const clearBtn = Array.from(root.querySelectorAll("button")).find(
      (b) => b.textContent === "Clear",
    )!;
    clearBtn.click();
    expect([...subjectBoxes(), ...quizBoxes()].some((b) => b.checked || b.indeterminate)).toBe(
      false,
    );
  });
});

describe("CustomExamModal repeat mistakes", () => {
  it("restricts the pool to questions to repeat when the toggle is on", () => {
    const { root, subjectBoxes, badge } = openModal(new Set(["net-1-2", "algo-1-1"]));
    click(subjectBoxes()[1]!); // sorted: Algorithms, Networks
    expect(badge()).toContain("3 matching questions");

    const toggle = Array.from(root.querySelectorAll<HTMLLabelElement>("label.mse-chip-toggle"))
      .find((l) => l.textContent?.includes("got wrong"))
      ?.querySelector("input");
    expect(toggle).toBeTruthy();
    click(toggle!);
    expect(badge()).toContain("1 matching question ");
    expect(root.textContent).toContain("In the selected sets: 1 question to repeat");
  });

  it("explains when there is nothing to repeat yet", () => {
    const { root } = openModal();
    expect(root.textContent).toContain("Nothing to repeat yet");
  });
});

describe("CustomExamModal material covered", () => {
  it("shows practiced/total per set and per subject", () => {
    const { root } = openModal(new Set(), new Set(["net-1-1", "net-1-2", "algo-1-1"]));
    const coverage = Array.from(root.querySelectorAll(".mse-mixer-coverage")).map(
      (el) => el.textContent,
    );
    expect(coverage).toEqual(["all practiced", "all practiced", "0/1 practiced"]);
    const summaries = Array.from(root.querySelectorAll(".mse-mixer-subject-summary")).map(
      (el) => el.textContent,
    );
    expect(summaries).toEqual(["1 q · all practiced", "3 q · 2/3 practiced"]);
  });

  it("restricts the pool to material not practiced yet", () => {
    const { root, subjectBoxes, badge } = openModal(new Set(), new Set(["net-1-1", "net-1-2"]));
    click(subjectBoxes()[1]!); // Networks
    const toggle = Array.from(root.querySelectorAll<HTMLLabelElement>("label.mse-chip-toggle"))
      .find((l) => l.textContent?.includes("haven't practiced"))
      ?.querySelector("input");
    click(toggle!);
    expect(badge()).toContain("1 matching question ");
    expect(root.textContent).toContain("0 questions to repeat, 1 not practiced yet");
  });
});

describe("CustomExamModal full-length mock exam", () => {
  beforeEach(() => {
    started.length = 0;
  });

  const fullLength = {
    minutes: 10,
    subjectName: "Networks",
    partByQuizId: new Map([
      ["net-1", "Basics"],
      ["net-2", "Routing"],
    ]),
    parts: [
      { name: "Basics", weight: 1 },
      { name: "Routing", weight: 1 },
    ],
  };

  it("presets the real length, explains the split and titles the exam", async () => {
    const { root, startBtn } = openModal(new Set(), new Set(), { subjectKey: `folder:${NET}`, fullLength });
    expect(root.querySelector(".mse-mixer-full-length")?.textContent).toBe(
      "Full-length mock exam for Networks: 10 min = 10 pts (1 pt = 1 min). Split by part: Basics 50 % · Routing 50 %.",
    );
    expect(root.querySelector<HTMLInputElement>("#mse-mixer-mode")?.value).toBe("points");
    startBtn()!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toHaveLength(1);
    expect(started[0]!.title).toBe("Mock exam Networks");
    expect(started[0]!.timeMin).toBe(10);
    const pts = (quizId: string) =>
      started[0]!.questions.filter((q) => q.quizId === quizId).reduce((a, q) => a + q.points, 0);
    expect(pts("net-1")).toBe(5);
    expect(pts("net-2")).toBe(5);
  });

  it("falls back to a normal mixed exam when another subject is added", async () => {
    const { subjectBoxes, startBtn } = openModal(new Set(), new Set(), { subjectKey: `folder:${NET}`, fullLength });
    click(subjectBoxes().find((b) => !b.checked)!);
    startBtn()!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(started[0]!.title).not.toContain("Mock exam");
  });

  it("shortens the time limit when the sets have fewer points than the real exam", async () => {
    const { startBtn } = openModal(new Set(), new Set(), {
      subjectKey: `folder:${NET}`,
      fullLength: { ...fullLength, minutes: 60 },
    });
    startBtn()!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(started[0]!.timeMin).toBe(10);
    expect(started[0]!.title).toBe("Mock exam Networks");
  });
});
