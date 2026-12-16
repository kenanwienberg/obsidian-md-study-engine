// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { localIsoDate } from "../src/formats";
import { compareDashboardModules, HubView } from "../src/views/HubView";

type HubOpts = {
  hasFormatMd: boolean;
  hasAgentsMd: boolean;
  quizCount: number;
  entries?: unknown[];
  /** Answered but not graded (open answers without review). */
  practiced?: string[];
  /** Latest graded attempt correct. */
  ok?: string[];
  /** Latest graded attempt wrong. */
  weak?: string[];
  /** Frontmatter per note path (exam_date notes, anki-stats.md reports). */
  frontmatter?: Record<string, Record<string, unknown>>;
  examDates?: Record<string, string>;
  archived?: string[];
  results?: Array<{ session: { sessionId: string } } & Record<string, unknown>>;
  archivedResults?: string[];
  ankiAvailable?: boolean;
};

const resultCalls: unknown[] = [];

const mixerCalls: unknown[] = [];

/** One submitted session answering the given questions (MC answers with or without a result). */
function historyFor(opts: Pick<HubOpts, "practiced" | "ok" | "weak">) {
  const answer = (questionId: string, result: "correct" | "incorrect" | null) => ({
    answerId: `s#${questionId}`,
    questionId,
    type: "mc",
    selected: ["A"],
    result,
    guessed: false,
    answerText: null,
    maxPoints: 1,
  });
  const answers = [
    ...(opts.practiced ?? []).map((id) => answer(id, null)),
    ...(opts.ok ?? []).map((id) => answer(id, "correct")),
    ...(opts.weak ?? []).map((id) => answer(id, "incorrect")),
  ];
  if (answers.length === 0) return [];
  return [
    {
      session: {
        sessionId: "s",
        status: "submitted",
        startedAt: "2026-12-01T10:00:00",
        submittedAt: "2026-12-01T11:00:00",
        answers,
      },
      review: null,
    },
  ];
}

/** Local calendar date `days` from today as "YYYY-MM-DD". */
function isoInDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localIsoDate(d);
}

function makeApp(frontmatter: Record<string, Record<string, unknown>> = {}) {
  const fileFor = (path: string) => ({ path, name: path.slice(path.lastIndexOf("/") + 1) });
  return {
    vault: { getMarkdownFiles: () => Object.keys(frontmatter).map(fileFor) },
    metadataCache: {
      getFileCache: (f: { path: string }) =>
        frontmatter[f.path] ? { frontmatter: frontmatter[f.path] } : null,
      getCache: (path: string) => (frontmatter[path] ? { frontmatter: frontmatter[path] } : null),
    },
  };
}

function makePlugin(opts: HubOpts) {
  const paths = {
    studyFolder: "study",
    formatFile: "study/FORMAT.md",
    agentsFile: "study/AGENTS.md",
    sessionsDir: "study/sessions",
  };
  const quizzes = Array.from({ length: opts.quizCount }, (_, i) => ({
    file: { path: `study/quizzes/set-${i}.md` },
    folder: "study/quizzes",
    quiz: null,
    errors: [],
  }));
  return {
    settings: {
      studyFolder: "study",
      sessionStorageMode: "central",
      archivedSubjectFolders: [...(opts.archived ?? [])],
      archivedSessionIds: [...(opts.archivedResults ?? [])],
      subjectExamDates: { ...(opts.examDates ?? {}) },
    },
    setResultArchived: async (id: string, on: boolean) => {
      resultCalls.push(["archive", id, on]);
    },
    confirmDeleteResult: (entry: { session: { sessionId: string } }) => {
      resultCalls.push(["delete", entry.session.sessionId]);
    },
    saveSettings: async () => {},
    isAnkiConnectAvailable: () => opts.ankiAvailable ?? false,
    pushQuizToAnki: async () => {},
    openCustomExamMixer: async (preset?: unknown) => {
      mixerCalls.push(preset);
    },
    vaultService: {
      discoverAllQuizzes: async () => opts.entries ?? quizzes,
      discoverInProgressSessions: async () => [],
      discoverRecentSubmittedSessions: async (
        limit: number,
        include: (s: { sessionId: string }) => boolean = () => true,
      ) => (opts.results ?? []).filter((r) => include(r.session)).slice(0, limit),
      collectGradedHistory: async () => historyFor(opts),
      detectSuggestedStudyFolder: () => null,
      getStudyPaths: () => paths,
      getAgentFilesStatus: () => ({
        paths,
        hasFormatMd: opts.hasFormatMd,
        hasAgentsMd: opts.hasAgentsMd,
        allReady: opts.hasFormatMd && opts.hasAgentsMd,
      }),
    },
  };
}

async function renderHub(opts: HubOpts) {
  const view = new HubView({ app: makeApp(opts.frontmatter) } as never, makePlugin(opts) as never);
  await view.render();
  const root = view.contentEl;
  const guide = root.querySelector<HTMLDetailsElement>("details.mse-hub-guide")!;
  const helpBtn = root.querySelector<HTMLButtonElement>(".mse-hub-help-btn");
  return { view, root, guide, helpBtn };
}

describe("HubView header", () => {
  it("makes the Custom exam mixer the primary (accent) button", async () => {
    const { root } = await renderHub({ hasFormatMd: true, hasAgentsMd: true, quizCount: 2 });
    const buttons = Array.from(root.querySelectorAll(".mse-hub-header button"));
    const mixer = buttons.find((b) => b.textContent?.includes("Custom exam mixer"));
    expect(mixer?.classList.contains("mod-cta")).toBe(true);
    const ctaCount = buttons.filter((b) => b.classList.contains("mod-cta")).length;
    expect(ctaCount).toBe(1);
  });

  it("does not repeat the plugin name as a heading (tab and view header show it)", async () => {
    const { root } = await renderHub({ hasFormatMd: true, hasAgentsMd: true, quizCount: 1 });
    expect(root.querySelector("h1")).toBeNull();
    expect(root.textContent).not.toContain("Mockdown Exams");
  });

  it("hides the guide behind a '?' button once agent files and sets exist", async () => {
    const { guide, helpBtn, root } = await renderHub({
      hasFormatMd: true,
      hasAgentsMd: true,
      quizCount: 2,
    });
    expect(guide.classList.contains("mse-hidden")).toBe(true);
    expect(root.textContent).not.toContain("Agent files ready");
    expect(helpBtn).not.toBeNull();
    // The "?" is the last button in the header row.
    const row = root.querySelector(".mse-hub-header .mse-btn-row")!;
    expect(row.lastElementChild).toBe(helpBtn);

    helpBtn!.click();
    expect(guide.classList.contains("mse-hidden")).toBe(false);
    expect(guide.open).toBe(true);
    expect(helpBtn!.getAttribute("aria-expanded")).toBe("true");

    helpBtn!.click();
    expect(guide.classList.contains("mse-hidden")).toBe(true);
  });

  it("keeps the guide open across re-renders after '?' was pressed", async () => {
    const { view, helpBtn } = await renderHub({ hasFormatMd: true, hasAgentsMd: true, quizCount: 1 });
    helpBtn!.click();
    await view.render();
    const guide = view.contentEl.querySelector<HTMLDetailsElement>("details.mse-hub-guide")!;
    expect(guide.classList.contains("mse-hidden")).toBe(false);
  });

  it("shows the guide open with a warning naming missing agent files", async () => {
    const { guide, helpBtn } = await renderHub({ hasFormatMd: true, hasAgentsMd: false, quizCount: 2 });
    expect(helpBtn).toBeNull();
    expect(guide.classList.contains("mse-hidden")).toBe(false);
    expect(guide.open).toBe(true);
    const badge = guide.querySelector("summary .mse-badge-warn");
    expect(badge?.textContent).toBe("AGENTS.md missing");
  });

  it("shows the guide for first-time setup with no sets, without a warning badge", async () => {
    const { guide, helpBtn } = await renderHub({ hasFormatMd: true, hasAgentsMd: true, quizCount: 0 });
    expect(helpBtn).toBeNull();
    expect(guide.classList.contains("mse-hidden")).toBe(false);
    expect(guide.querySelector("summary .mse-badge")).toBeNull();
  });
});

function setEntry(path: string, title: string, questionIds: string[], tags: string[] = []) {
  return {
    file: { path, basename: path.split("/").pop()!.replace(/\.md$/, "") },
    folder: path.slice(0, path.lastIndexOf("/")),
    errors: [],
    quiz: {
      quizId: path,
      title,
      path,
      tags,
      timeMin: null,
      source: null,
      formatVersion: 1,
      questions: questionIds.map((questionId) => ({ questionId, points: 1 })),
    },
  };
}

const SUBJECT_ENTRIES = [
  setEntry("Fall 2026/Algorithms/quizzes/a.md", "Algorithms – Pool 1", ["a1", "a2"], ["graphs"]),
  setEntry("Fall 2026/Algorithms/quizzes/b.md", "Algorithms – Pool 2", ["a3"]),
  setEntry("Fall 2026/Databases/quizzes/c.md", "Databases – Lecture 1", [
    "d1",
    "d2",
    "d3",
  ]),
];

function cards(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(".mse-dash-grid .mse-dash-card"));
}

const titleOf = (card: HTMLElement) => card.querySelector(".mse-dash-title")?.textContent;
const setsOf = (card: HTMLElement) => card.querySelector<HTMLElement>(".mse-dash-sets")!;
const toggleOf = (card: HTMLElement) =>
  card.querySelector<HTMLButtonElement>("button.mse-dash-sets-toggle")!;
const isOpen = (card: HTMLElement) => setsOf(card).classList.contains("is-open");
const actionButtons = (card: HTMLElement) =>
  Array.from(
    card.querySelectorAll<HTMLButtonElement>(".mse-dash-actions button:not(.mse-dash-sets-toggle)"),
  );

describe("HubView sets list", () => {
  const base = { hasFormatMd: true, hasAgentsMd: true, quizCount: 0, entries: SUBJECT_ENTRIES };

  it("shows a push-to-Anki button per set only when AnkiConnect is available", async () => {
    const anki = (root: HTMLElement) =>
      root.querySelectorAll('button[title="Push set to Anki"]').length;
    const off = await renderHub({ ...base });
    expect(anki(off.root)).toBe(0);
    const on = await renderHub({ ...base, ankiAvailable: true });
    expect(anki(on.root)).toBeGreaterThan(0);
  });

  it("renders one dashboard card per subject, sets collapsed, with signal chips", async () => {
    const { root } = await renderHub({ ...base, practiced: ["a1"] });
    const list = cards(root);
    expect(list.map(titleOf)).toEqual(["Algorithms", "Databases"]);
    expect(list.every((c) => !isOpen(c))).toBe(true);
    expect(list[0]!.querySelector(".mse-dash-subtitle")?.textContent).toBe("Fall 2026/Algorithms");
    expect(toggleOf(list[0]!).textContent).toBe("Sets (2)");
    expect(toggleOf(list[0]!).getAttribute("aria-expanded")).toBe("false");
    expect(setsOf(list[0]!).querySelectorAll(".mse-hub-card")).toHaveLength(2);
    expect(list[0]!.querySelector(".mse-chip")?.textContent).toBe("Exam: 1/3 practiced");
    expect(list[1]!.querySelector(".mse-chip")?.textContent).toBe("3 questions · not practiced yet");
    const bar = list[0]!.querySelector("progress.mse-ready-bar");
    expect(bar?.getAttribute("max")).toBe("100");
    expect(list[1]!.querySelector(".mse-ready-pill")?.textContent).toBe("Not started");
  });

  it("remembers expanded Sets across refreshes", async () => {
    const { view, root } = await renderHub(base);
    toggleOf(cards(root)[0]!).click();
    expect(isOpen(cards(root)[0]!)).toBe(true);
    expect(toggleOf(cards(root)[0]!).getAttribute("aria-expanded")).toBe("true");
    await view.render();
    const after = cards(view.contentEl);
    expect(isOpen(after[0]!)).toBe(true);
    expect(toggleOf(after[0]!).classList.contains("is-open")).toBe(true);
    expect(isOpen(after[1]!)).toBe(false);
  });

  it("expands Sets with matches while filtering, then restores the saved state", async () => {
    const { view, root } = await renderHub(base);
    const input = root.querySelector<HTMLInputElement>(".mse-hub-search")!;
    input.value = "graphs";
    input.dispatchEvent(new Event("input"));
    let list = cards(view.contentEl);
    expect(list).toHaveLength(1);
    expect(isOpen(list[0]!)).toBe(true);
    expect(toggleOf(list[0]!).textContent).toBe("Sets (1)");
    // Readiness still covers the whole module, not just the matching set.
    expect(list[0]!.querySelector(".mse-chip")?.textContent).toBe("3 questions · not practiced yet");
    // Collapsing while filtering is not remembered.
    toggleOf(list[0]!).click();

    input.value = "";
    input.dispatchEvent(new Event("input"));
    list = cards(view.contentEl);
    expect(list).toHaveLength(2);
    expect(list.every((c) => !isOpen(c))).toBe(true);
  });

  it("offers Repeat mistakes only with weak questions, and Not practiced until all are done", async () => {
    mixerCalls.length = 0;
    const { root } = await renderHub({ ...base, weak: ["a1"], ok: ["d1", "d2", "d3"] });
    const [algo, db] = cards(root);
    expect(actionButtons(algo!).map((b) => b.textContent)).toEqual([
      "Mixed exam",
      "Repeat mistakes (1)",
      "Not practiced",
    ]);
    expect(actionButtons(db!).map((b) => b.textContent)).toEqual(["Mixed exam", "Not practiced"]);
    expect(actionButtons(db!)[1]!.disabled).toBe(true);
    expect(actionButtons(algo!)[2]!.disabled).toBe(false);

    for (const btn of actionButtons(algo!)) btn.click();
    expect(mixerCalls).toEqual([
      { subjectKey: "folder:Fall 2026/Algorithms" },
      { subjectKey: "folder:Fall 2026/Algorithms", onlyMistakes: true },
      { subjectKey: "folder:Fall 2026/Algorithms", onlyUnpracticed: true },
    ]);
    // Practice buttons don't toggle the Sets list.
    expect(isOpen(algo!)).toBe(false);
  });

  it("archives a subject into a collapsed 'Archived' section and restores it", async () => {
    const { view, root } = await renderHub(base);
    cards(root)[0]!.querySelector<HTMLButtonElement>(".mse-hub-archive-btn")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await view.render();

    expect(cards(view.contentEl).map(titleOf)).toEqual(["Databases"]);
    const archive = view.contentEl.querySelector<HTMLDetailsElement>("details.mse-hub-archive")!;
    expect(archive.open).toBe(false);
    expect(archive.querySelector("summary")?.textContent).toBe("Archived (1)");
    expect(view.contentEl.querySelector(".mse-hub-section .mse-badge")?.textContent).toBe(
      "1 set · 3 questions",
    );

    archive.querySelector<HTMLButtonElement>("button")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await view.render();
    expect(cards(view.contentEl)).toHaveLength(2);
    expect(view.contentEl.querySelector("details.mse-hub-archive")).toBeNull();
  });

  it("says so when every subject is archived", async () => {
    const { root } = await renderHub({
      ...base,
      archived: ["Fall 2026/Algorithms", "Fall 2026/Databases"],
    });
    expect(cards(root)).toHaveLength(0);
    expect(root.textContent).toContain("All subjects are archived");
    expect(root.querySelector("details.mse-hub-archive summary")?.textContent).toBe("Archived (2)");
  });
});

describe("compareDashboardModules", () => {
  const mod = (name: string, daysLeft: number | null) => ({ name, examDate: { daysLeft } });

  it("orders upcoming soonest first, then unset alphabetically, then past most recent first", () => {
    const sorted = [
      mod("Zoology", null),
      mod("Past long ago", -40),
      mod("Law", 30),
      mod("Algebra 10", null),
      mod("Algebra 2", null),
      mod("Today", 0),
      mod("Past yesterday", -1),
      mod("Chemistry", 3),
      mod("Biology", 3),
    ].sort(compareDashboardModules);
    expect(sorted.map((m) => m.name)).toEqual([
      "Today",
      "Biology",
      "Chemistry",
      "Law",
      "Algebra 2",
      "Algebra 10",
      "Zoology",
      "Past yesterday",
      "Past long ago",
    ]);
  });

  it("breaks name ties by folder", () => {
    const a = { name: "Math", folder: "B/Math", examDate: { daysLeft: null } };
    const b = { name: "Math", folder: "A/Math", examDate: { daysLeft: null } };
    expect([a, b].sort(compareDashboardModules)).toEqual([b, a]);
  });
});

const PHYSICS_IDS = Array.from({ length: 20 }, (_, i) => `p${i + 1}`);
const DASH_ENTRIES = [
  ...SUBJECT_ENTRIES,
  setEntry("Physics/quizzes/p.md", "Physics – Mechanics", PHYSICS_IDS),
  setEntry("Chemistry/quizzes/c.md", "Chemistry – Basics", ["c1", "c2"]),
];

describe("HubView dashboard", () => {
  const base = { hasFormatMd: true, hasAgentsMd: true, quizCount: 0, entries: DASH_ENTRIES };
  const byTitle = (root: HTMLElement, title: string) =>
    cards(root).find((c) => titleOf(c) === title)!;

  it("colours each card by its readiness light", async () => {
    const { root } = await renderHub({
      ...base,
      ok: ["a1", "a2", "a3"], // all practiced, all correct → green (score 88)
      practiced: ["d1"], // one ungraded answer → yellow (too little evidence for red)
      weak: PHYSICS_IDS.slice(0, 6), // 6 wrong of 20 → red (score 20)
    });
    const light = (title: string) => {
      const card = byTitle(root, title);
      const pill = card.querySelector(".mse-ready-pill")!;
      const bar = card.querySelector(".mse-ready-bar")!;
      const cls = ["green", "yellow", "red", "none"].find((l) => card.classList.contains(`is-${l}`));
      expect(pill.classList.contains(`is-${cls}`)).toBe(true);
      expect(bar.classList.contains(`is-${cls}`)).toBe(true);
      return cls;
    };
    expect(light("Algorithms")).toBe("green");
    expect(byTitle(root, "Algorithms").querySelector(".mse-ready-pill")?.textContent).toBe("88%");
    expect(byTitle(root, "Algorithms").querySelector(".mse-ready-bar")?.getAttribute("value")).toBe(
      "88",
    );
    expect(light("Databases")).toBe("yellow");
    expect(light("Physics")).toBe("red");
    expect(light("Chemistry")).toBe("none");
    expect(byTitle(root, "Databases").querySelector(".mse-ready-pill")?.getAttribute("title")).toContain(
      "Not red yet",
    );
  });

  it("flags non-green cards with an exam within two weeks, never green ones", async () => {
    const { root } = await renderHub({
      ...base,
      ok: ["a1", "a2", "a3"],
      weak: PHYSICS_IDS.slice(0, 6),
      examDates: {
        "Fall 2026/Algorithms": isoInDays(1),
        Physics: isoInDays(5),
        Chemistry: isoInDays(30),
      },
    });
    const algo = byTitle(root, "Algorithms");
    const physics = byTitle(root, "Physics");
    expect(algo.classList.contains("is-green")).toBe(true);
    expect(algo.classList.contains("is-attention")).toBe(false);
    expect(physics.classList.contains("is-attention")).toBe(true);
    expect(physics.querySelector(".mse-attention-label")?.textContent).toBe("Exam soon");
    expect(byTitle(root, "Chemistry").classList.contains("is-attention")).toBe(false);
  });

  it("shows the countdown from note frontmatter, a manual override, or a prompt to set it", async () => {
    const { root } = await renderHub({
      ...base,
      frontmatter: {
        "Fall 2026/Algorithms/Klausur Algorithms.md": { exam_date: isoInDays(42), exam_time: "9:00" },
        "Physics/Exam.md": { exam_date: isoInDays(20) },
      },
      examDates: { "Fall 2026/Databases": isoInDays(1), Physics: isoInDays(3) },
    });
    const countdown = (title: string) =>
      byTitle(root, title).querySelector<HTMLButtonElement>("button.mse-countdown")!;

    expect(countdown("Algorithms").textContent).toBe("42d left");
    expect(countdown("Algorithms").classList.contains("is-calm")).toBe(true);
    expect(countdown("Algorithms").title).toContain('09:00 (from "Klausur Algorithms")');

    expect(countdown("Databases").textContent).toBe("Tomorrow");
    expect(countdown("Databases").classList.contains("is-urgent")).toBe(true);
    expect(countdown("Databases").title).toContain("set manually");

    // The override wins over the note's date.
    expect(countdown("Physics").textContent).toBe("3d left");

    expect(countdown("Chemistry").textContent).toBe("Set exam date");
    expect(countdown("Chemistry").classList.contains("is-unset")).toBe(true);

    // Upcoming exams sort soonest first, undated modules last.
    expect(cards(root).map(titleOf)).toEqual(["Databases", "Physics", "Algorithms", "Chemistry"]);
  });

  it("reads Anki stats into the score and a chip", async () => {
    const { root } = await renderHub({
      ...base,
      frontmatter: {
        "Chemistry/anki-stats.md": {
          generated_by: "mockdown-exams",
          kind: "anki-stats",
          updated_at: new Date().toISOString(),
          cards_total: 10,
          cards_strong: 8,
          cards_learning: 2,
          cards_struggling: 0,
          cards_unseen: 0,
        },
      },
    });
    const chem = byTitle(root, "Chemistry");
    expect(chem.classList.contains("is-green")).toBe(true);
    expect(chem.querySelector(".mse-chip.is-anki")?.textContent).toBe("Anki: 8 strong · 2 learning");
  });

  it("shows modules that only have an exam_date note even before any quiz sets exist", async () => {
    const { root } = await renderHub({
      hasFormatMd: true,
      hasAgentsMd: true,
      quizCount: 0,
      entries: [setEntry("Semester 4/Wirtschaftsrecht/quizzes/wr-1.md", "WR 1", ["wr-1"])],
      frontmatter: {
        "Semester 4/Wirtschaftsrecht/Klausur Wirtschaftsrecht.md": { exam_date: isoInDays(20) },
        "Semester 4/VWL 2/Klausur VWL 2.md": { exam_date: isoInDays(10), exam_time: "09:00–11:00" },
        "Semester 4/Kundenorientierung/Klausur Kundenorientierung.md": { exam_date: isoInDays(30) },
      },
    });

    const titles = Array.from(root.querySelectorAll<HTMLElement>(".mse-dash-title")).map(
      (el) => el.textContent,
    );
    expect(titles).toEqual(["VWL 2", "Wirtschaftsrecht", "Kundenorientierung"]);

    const vwl = byTitle(root, "VWL 2");
    expect(vwl.classList.contains("is-none")).toBe(true);
    expect(vwl.querySelector(".mse-countdown")?.textContent).toBe("10d left");
    expect(vwl.querySelector(".mse-chip")?.textContent).toBe("No sets yet");
    expect(vwl.querySelector(".mse-dash-sets-toggle")).toBeNull();
    expect(
      Array.from(vwl.querySelectorAll("button")).some((b) => b.textContent === "Open exam note"),
    ).toBe(true);
  });

  it("archives and filters exam-date-only modules cleanly", async () => {
    const { root } = await renderHub({
      hasFormatMd: true,
      hasAgentsMd: true,
      quizCount: 0,
      entries: [],
      archived: ["Semester 4/Kundenorientierung"],
      frontmatter: {
        "Semester 4/VWL 2/Klausur VWL 2.md": { exam_date: isoInDays(10) },
        "Semester 4/Kundenorientierung/Klausur Kundenorientierung.md": { exam_date: isoInDays(30) },
      },
    });

    const titles = Array.from(root.querySelectorAll<HTMLElement>(".mse-dash-title")).map(
      (el) => el.textContent,
    );
    expect(titles).toEqual(["VWL 2"]);
    const archiveSummary = root.querySelector("details.mse-hub-archive summary")?.textContent;
    expect(archiveSummary).toBe("Archived (1)");
  });
});

function result(sessionId: string, mcCorrect: number, mcTotal: number) {
  return {
    file: { path: `s/${sessionId}.md` },
    session: {
      sessionId,
      quizTitle: `Custom Exam ${sessionId}`,
      submittedAt: "2026-12-15T17:36:51+01:00",
      startedAt: "2026-12-15T17:35:17+01:00",
    },
    reviewFile: null,
    review: null,
    score: { mcCorrect, mcTotal, openTotalCount: 0, percent: null },
  };
}

describe("HubView recent results", () => {
  const base = { hasFormatMd: true, hasAgentsMd: true, quizCount: 1 };
  const cards = (root: HTMLElement) =>
    Array.from(root.querySelectorAll<HTMLElement>(".mse-hub-section .mse-hub-card")).filter((c) =>
      c.querySelector(".mse-hub-card-title")?.textContent?.startsWith("Custom Exam"),
    );

  it("colours MC-only scores by percentage (0/14 is not green)", async () => {
    const { root } = await renderHub({ ...base, results: [result("a", 0, 14), result("b", 12, 14)] });
    const badges = cards(root).map((c) => c.querySelector(".mse-badge")!);
    expect(badges[0]!.textContent).toBe("MC: 0 / 14 (0%)");
    expect(badges[0]!.classList.contains("mse-badge-warn")).toBe(true);
    expect(badges[1]!.classList.contains("mse-badge-ok")).toBe(true);
  });

  it("archives, restores and deletes results via the plugin", async () => {
    resultCalls.length = 0;
    const { root } = await renderHub({
      ...base,
      results: [result("a", 1, 2), result("old", 2, 2)],
      archivedResults: ["old"],
    });
    const all = cards(root);
    expect(all).toHaveLength(2);
    const archive = root.querySelector<HTMLDetailsElement>(".mse-hub-section details.mse-hub-archive")!;
    expect(archive.querySelector("summary")?.textContent).toBe("Archived results (1)");
    expect(archive.contains(all[1]!)).toBe(true);

    const btn = (card: HTMLElement, title: string) =>
      Array.from(card.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        b.title.startsWith(title),
      )!;
    btn(all[0]!, "Archive").click();
    btn(all[0]!, "Delete").click();
    btn(all[1]!, "Restore").click();
    expect(resultCalls).toEqual([
      ["archive", "a", true],
      ["delete", "a"],
      ["archive", "old", false],
    ]);
  });
});
