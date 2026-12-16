// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { Menu as MockMenu } from "./mocks/obsidian";
import { computeSessionScore, localIsoDate, parseSession, type Session } from "../src/formats";
import { compareDashboardModules, HubView } from "../src/views/HubView";

type HubOpts = {
  validator?: "ready" | "missing" | "different";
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
  /** Submission time of the history session(s) (default: 2026-12-01). */
  submittedAt?: string;
  /** How many identical history sessions to return (default 1). */
  sessionCount?: number;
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

const ankiCalls: unknown[] = [];

/** One submitted session answering the given questions (MC answers with or without a result). */
function historyFor(opts: Pick<HubOpts, "practiced" | "ok" | "weak" | "submittedAt" | "sessionCount">) {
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
  const submittedAt = opts.submittedAt ?? "2026-12-01T11:00:00";
  return Array.from({ length: opts.sessionCount ?? 1 }, (_, i) => ({
    session: {
      sessionId: `s${i}`,
      status: "submitted",
      startedAt: submittedAt,
      submittedAt,
      answers,
    },
    review: null,
  }));
}

/** ISO timestamp `hours` before now. */
function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 3_600_000).toISOString();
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
    pushSubjectToAnki: async (name: string, quizzes: Array<{ title: string }>) => {
      ankiCalls.push(["pushSubject", name, quizzes.map((q) => q.title)]);
    },
    pullAnkiStats: async () => {
      ankiCalls.push(["pull"]);
    },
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
      getReviewsDirForSession: () => "study/reviews",
      getAgentFilesStatus: () => ({
        paths,
        hasFormatMd: opts.hasFormatMd,
        hasAgentsMd: opts.hasAgentsMd,
        validator: opts.validator ?? "ready",
        validatorPath: "study/validate.cjs",
        allReady: opts.hasFormatMd && opts.hasAgentsMd && opts.validator !== "missing",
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
    // The "?" is the last button in the utility toolbar row.
    const utilityRow = root.querySelector(".mse-hub-header .mse-hub-toolbar-utility")!;
    expect(utilityRow.lastElementChild).toBe(helpBtn);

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

  it("flags a missing CLI and distinguishes a modified copy from the bundled one", async () => {
    const base = { hasFormatMd: true, hasAgentsMd: true, quizCount: 1 };
    const missing = await renderHub({ ...base, validator: "missing" });
    expect(missing.guide.querySelector("summary .mse-badge-warn")?.textContent).toBe("validate.cjs missing");
    const custom = await renderHub({ ...base, validator: "different" });
    expect(custom.guide.textContent).toContain("validate.cjs (different)");
    const ready = await renderHub(base);
    expect(ready.guide.querySelector('button[title="Copy path: study/validate.cjs"]')?.textContent)
      .toContain("✓validate.cjs");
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
      questions: questionIds.map((questionId) => ({ questionId, points: 1, tags: [] })),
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
    const ring = list[0]!.querySelector(".mse-ready-ring");
    expect(ring?.getAttribute("role")).toBe("progressbar");
    expect(ring?.getAttribute("aria-valuemax")).toBe("100");
    expect(list[1]!.querySelector(".mse-ready-ring-value")?.textContent).toBe("—");
    // Single-CTA discipline: Focus banner owns the only visible mod-cta, not header mixer or module cards.
    const visibleCtas = Array.from(root.querySelectorAll("button.mod-cta")).filter(
      (b) => !b.closest(".mse-hidden"),
    );
    expect(visibleCtas).toHaveLength(1);
    expect(visibleCtas[0]!.closest(".mse-focus-banner")).not.toBeNull();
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
    cards(root)[0]!.querySelector<HTMLButtonElement>(".mse-dash-more-btn")!.click();
    const archiveItem = MockMenu.lastOpened?.items.find((i) => i.title === "Archive subject");
    expect(archiveItem).toBeDefined();
    archiveItem!.onClickCallback?.();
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
      const ring = card.querySelector(".mse-ready-ring")!;
      const cls = ["green", "yellow", "red", "none"].find((l) => card.classList.contains(`is-${l}`));
      expect(ring.classList.contains(`is-${cls}`)).toBe(true);
      return cls;
    };
    expect(light("Algorithms")).toBe("green");
    expect(byTitle(root, "Algorithms").querySelector(".mse-ready-ring-value")?.textContent).toBe(
      "88%",
    );
    expect(byTitle(root, "Algorithms").querySelector(".mse-ready-ring")?.getAttribute("aria-valuenow")).toBe(
      "88",
    );
    expect(light("Databases")).toBe("yellow");
    expect(light("Physics")).toBe("red");
    expect(light("Chemistry")).toBe("none");
    expect(byTitle(root, "Databases").querySelector(".mse-ready-ring")?.getAttribute("title")).toContain(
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

function taggedEntry(
  path: string,
  title: string,
  questions: Array<[string, string[]]>,
  quizTags: string[] = [],
) {
  const entry = setEntry(path, title, [], quizTags);
  return {
    ...entry,
    quiz: {
      ...entry.quiz,
      questions: questions.map(([questionId, tags]) => ({ questionId, points: 1, tags })),
    },
  };
}

function ankiReport(updatedAt: string, extra: Record<string, unknown> = {}) {
  return {
    generated_by: "mockdown-exams",
    kind: "anki-stats",
    updated_at: updatedAt,
    cards_total: 4,
    cards_strong: 2,
    cards_learning: 0,
    cards_struggling: 2,
    cards_unseen: 0,
    ...extra,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("HubView focus banner and activity strip", () => {
  const base = { hasFormatMd: true, hasAgentsMd: true, quizCount: 0, entries: DASH_ENTRIES };
  const banner = (root: HTMLElement) => root.querySelector<HTMLElement>(".mse-focus-banner");
  const strip = (root: HTMLElement) =>
    Array.from(root.querySelectorAll<HTMLElement>(".mse-activity-strip .mse-activity-item"));

  it("highlights the urgent module above Subjects and opens the mixer with its preset", async () => {
    mixerCalls.length = 0;
    const { root } = await renderHub({
      ...base,
      weak: PHYSICS_IDS.slice(0, 6),
      examDates: { Physics: isoInDays(5) },
    });
    const el = banner(root)!;
    expect(el.classList.contains("is-attention")).toBe(true);
    expect(root.querySelector(".mse-focus-banner + .mse-hub-section")).not.toBeNull();
    expect(el.querySelector(".mse-focus-label")?.textContent).toBe("Focus today");
    expect(el.querySelector(".mse-focus-title")?.textContent).toBe("Physics");
    expect(el.querySelector(".mse-focus-reason")?.textContent).toBe(
      "Exam in 5d · 20% ready · 6 weak questions",
    );
    const cta = el.querySelector<HTMLButtonElement>(".mse-focus-actions button")!;
    expect(cta.textContent).toBe("Repeat mistakes (6)");
    cta.click();
    expect(mixerCalls).toEqual([{ subjectKey: "folder:Physics", onlyMistakes: true }]);
  });

  it("recommends practicing new questions for a calm module, without the attention style", async () => {
    mixerCalls.length = 0;
    const { root } = await renderHub({ ...base, entries: SUBJECT_ENTRIES, practiced: ["a1"] });
    const el = banner(root)!;
    expect(el.classList.contains("is-attention")).toBe(false);
    const cta = el.querySelector<HTMLButtonElement>(".mse-focus-actions button")!;
    expect(cta.textContent).toBe("Practice new questions");
    cta.click();
    expect(mixerCalls).toEqual([{ subjectKey: "folder:Fall 2026/Databases", onlyUnpracticed: true }]);
  });

  it("says 'On track' without a button when every module is green", async () => {
    const { root } = await renderHub({
      ...base,
      entries: SUBJECT_ENTRIES,
      ok: ["a1", "a2", "a3", "d1", "d2", "d3"],
    });
    const el = banner(root)!;
    expect(el.classList.contains("is-on-track")).toBe(true);
    expect(el.querySelector(".mse-focus-label")?.textContent).toBe("On track");
    expect(el.querySelector(".mse-focus-title")?.textContent).toBe("All 2 modules are on track");
    expect(el.querySelector(".mse-focus-actions")).toBeNull();
  });

  it("counts sessions and answered questions of the last 7 days", async () => {
    const recent = await renderHub({
      ...base,
      ok: ["a1", "a2"],
      submittedAt: hoursAgo(24),
      sessionCount: 2,
    });
    expect(strip(recent.root).map((i) => i.textContent)).toEqual(["Last 7d: 2 sessions · 4 questions"]);

    const old = await renderHub({ ...base, ok: ["a1"], submittedAt: hoursAgo(20 * 24) });
    const idle = strip(old.root)[0]!;
    expect(idle.textContent).toBe("Last 7d: no sessions (last 20d ago)");
    expect(idle.classList.contains("is-idle")).toBe(true);

    const none = await renderHub(base);
    expect(strip(none.root)[0]?.textContent).toBe("Last 7d: no sessions yet");
  });

  it("shows Anki freshness, flags stale reports, and offers Pull when AnkiConnect is on", async () => {
    ankiCalls.length = 0;
    const fresh = await renderHub({
      ...base,
      ankiAvailable: true,
      frontmatter: { "Fall 2026/Algorithms/anki-stats.md": ankiReport(hoursAgo(2)) },
    });
    const freshItem = strip(fresh.root)[1]!;
    expect(freshItem.textContent).toBe("Anki stats: 2h ago");
    expect(freshItem.classList.contains("is-stale")).toBe(false);
    const pull = fresh.root.querySelector<HTMLButtonElement>(".mse-activity-strip button")!;
    expect(pull.textContent).toBe("Pull");
    pull.click();
    expect(pull.disabled).toBe(true);
    await flush();
    expect(pull.disabled).toBe(false);
    expect(ankiCalls).toEqual([["pull"]]);

    // A stale report is still shown without AnkiConnect, just without the Pull button.
    const stale = await renderHub({
      ...base,
      frontmatter: { "Physics/anki-stats.md": ankiReport(hoursAgo(20 * 24)) },
    });
    const staleItem = strip(stale.root)[1]!;
    expect(staleItem.textContent).toBe("Anki stats: 20d ago");
    expect(staleItem.classList.contains("is-stale")).toBe(true);
    expect(stale.root.querySelector(".mse-activity-strip button")).toBeNull();

    const notPulled = await renderHub({ ...base, ankiAvailable: true });
    expect(strip(notPulled.root)[1]?.textContent).toBe("Anki stats: not pulled yet");

    const off = await renderHub(base);
    expect(strip(off.root)).toHaveLength(1);
  });
});

describe("HubView weak-topic pills", () => {
  const WR = taggedEntry(
    "Wirtschaftsrecht/quizzes/hgb.md",
    "HGB",
    [
      ["w1", ["handelsregister"]],
      ["w2", ["prokura"]],
      ["w3", ["Prokura"]],
      ["w4", ["insolvenz"]],
    ],
    ["Wirtschaftsrecht"],
  );
  const base = { hasFormatMd: true, hasAgentsMd: true, quizCount: 0, entries: [WR] };

  it("combines exam mistakes and Anki struggles, hides the module-wide tag, and opens the mixer", async () => {
    mixerCalls.length = 0;
    const { root } = await renderHub({
      ...base,
      weak: ["w1", "w2"],
      ok: ["w4"],
      frontmatter: {
        "Wirtschaftsrecht/anki-stats.md": ankiReport(hoursAgo(1), { struggling_ids: ["w2", "w3"] }),
      },
    });
    const wrap = root.querySelector(".mse-dash-card .mse-weak-tags")!;
    expect(wrap.querySelector(".mse-weak-tags-label")?.textContent).toBe("Weak topics:");
    const pills = Array.from(wrap.querySelectorAll<HTMLButtonElement>("button.mse-weak-tag"));
    expect(pills.map((p) => p.textContent)).toEqual(["#prokura(2)", "#handelsregister(1)"]);
    expect(pills[0]!.title).toBe("1 weak in mock exams · 2 struggling in Anki · click to practice #prokura");
    expect(wrap.textContent).not.toContain("wirtschaftsrecht");

    pills[0]!.click();
    expect(mixerCalls).toEqual([{ subjectKey: "folder:Wirtschaftsrecht", tags: ["prokura"] }]);
  });

  it("shows no pills without mistakes or struggles", async () => {
    const { root } = await renderHub({ ...base, ok: ["w1", "w2"] });
    expect(root.querySelector(".mse-weak-tags")).toBeNull();
  });
});

describe("HubView push all to Anki", () => {
  const base = {
    hasFormatMd: true,
    hasAgentsMd: true,
    quizCount: 0,
    entries: SUBJECT_ENTRIES,
    // A module with only an exam note (no sets) never gets the button.
    frontmatter: { "Law/Klausur.md": { exam_date: isoInDays(30) } },
  };
  const pushAllMenuItem = (card: HTMLElement) => {
    MockMenu.reset();
    card.querySelector<HTMLButtonElement>(".mse-dash-more-btn")!.click();
    return MockMenu.lastOpened?.items.find((i) => i.title === "Push all sets to Anki");
  };

  it("appears in the module overflow menu for cards with sets only when AnkiConnect is available", async () => {
    const off = await renderHub(base);
    expect(cards(off.root).some((c) => pushAllMenuItem(c))).toBe(false);

    const on = await renderHub({ ...base, ankiAvailable: true });
    const byName = new Map(cards(on.root).map((c) => [titleOf(c), c]));
    expect(byName.has("Law")).toBe(true);
    expect(pushAllMenuItem(byName.get("Law")!)).toBeUndefined();
    expect(pushAllMenuItem(byName.get("Algorithms")!)).toBeDefined();
  });

  it("pushes the module's valid sets in one call from the overflow menu", async () => {
    ankiCalls.length = 0;
    const { root } = await renderHub({ ...base, ankiAvailable: true });
    const algo = cards(root).find((c) => titleOf(c) === "Algorithms")!;
    const item = pushAllMenuItem(algo)!;
    item.onClickCallback?.();
    await flush();
    expect(ankiCalls).toEqual([
      ["pushSubject", "Algorithms", ["Algorithms – Pool 1", "Algorithms – Pool 2"]],
    ]);
  });
});

describe("HubView course-part rows", () => {
  const rows = (card: HTMLElement) =>
    Array.from(card.querySelectorAll<HTMLElement>(".mse-dash-parts .mse-part-row")).map((row) => ({
      name: row.querySelector(".mse-part-name")?.textContent,
      stats: row.querySelector(".mse-part-stats")?.textContent,
      value: row.querySelector("progress.mse-part-bar")?.getAttribute("value"),
      empty: row.classList.contains("mse-part-empty"),
    }));
  const card = (root: HTMLElement, title: string) => cards(root).find((c) => titleOf(c) === title)!;

  it("splits a module by its content folders and flags the part without sets", async () => {
    const { root } = await renderHub({
      hasFormatMd: true,
      hasAgentsMd: true,
      quizCount: 0,
      entries: [
        setEntry("Wirtschaftsrecht/quizzes/hgb.md", "Handelsrecht Grundlagen", ["h1", "h2"]),
        setEntry("Wirtschaftsrecht/quizzes/gmbh.md", "Gesellschaftsrecht GmbH", ["g1"]),
        setEntry("Databases/quizzes/db.md", "Databases 1", ["d1"]),
      ],
      practiced: ["h1"],
      frontmatter: {
        "Wirtschaftsrecht/Handels und Gesellschaftsrecht/HGB.md": {},
        "Wirtschaftsrecht/Arbeits und Insolvenzrecht/InsO.md": {},
      },
    });
    expect(rows(card(root, "Wirtschaftsrecht"))).toEqual([
      { name: "Arbeits und Insolvenzrecht", stats: "No sets yet", value: "0", empty: true },
      { name: "Handels und Gesellschaftsrecht", stats: "1/3 practiced", value: "33", empty: false },
    ]);
    expect(card(root, "Databases").querySelector(".mse-dash-parts")).toBeNull();
  });

  it("uses parts from the exam note with weights as shares", async () => {
    const { root } = await renderHub({
      hasFormatMd: true,
      hasAgentsMd: true,
      quizCount: 0,
      entries: [setEntry("VWL 2/quizzes/makro.md", "Makroökonomik", ["v1", "v2"])],
      weak: ["v1"],
      frontmatter: {
        "VWL 2/Klausur VWL 2.md": {
          exam_date: isoInDays(60),
          parts: [
            { name: "Grundlagen Makro", weight: 3 },
            { name: "Geld und Währung", weight: 2 },
          ],
        },
      },
    });
    expect(rows(card(root, "VWL 2"))).toEqual([
      { name: "Grundlagen Makro (60%)", stats: "1/2 practiced · 1 weak", value: "50", empty: false },
      { name: "Geld und Währung (40%)", stats: "No sets yet", value: "0", empty: true },
    ]);
  });

  it("omits the redundant top 'No sets yet' row when multi-part exam-only cards already show it per part", async () => {
    const { root } = await renderHub({
      hasFormatMd: true,
      hasAgentsMd: true,
      quizCount: 0,
      entries: [],
      frontmatter: {
        "VWL 2/Klausur VWL 2.md": {
          exam_date: isoInDays(60),
          parts: ["Grundlagen Makro", "Geld und Währung"],
        },
      },
    });
    const vwl = card(root, "VWL 2");
    expect(vwl.querySelector(".mse-dash-signals")).toBeNull();
    expect(rows(vwl)).toEqual([
      { name: "Grundlagen Makro", stats: "No sets yet", value: "0", empty: true },
      { name: "Geld und Währung", stats: "No sets yet", value: "0", empty: true },
    ]);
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
      answers: [],
    },
    reviewFile: null,
    review: null,
    score: computeSessionScore({
      answers: Array.from({ length: mcTotal }, (_, index) => ({
        type: "mc", result: index < mcCorrect ? "correct" : "incorrect", maxPoints: 1,
      })),
      mode: "exam",
    } as Session),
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

  it("keeps a partial review distinct from a graded exam with a blank card", async () => {
    const run = result("demo", 1, 1);
    const scored = (answerText: string | null) => computeSessionScore(parseSession(`---
exam: session
format: 1
session_id: demo
quiz_id: demo
quiz_title: Demo
mode: exam
status: submitted
started_at: 2026-12-16T12:00:00
submitted_at: 2026-12-16T12:01:00
---

## demo#001
- type: mc
- question_id: q1
- result: correct

## demo#002
- type: card
- question_id: q2

### Answer
> ${answerText ?? "_(no answer)_"}
`));
    const { root } = await renderHub({ ...base, results: [
      { ...run, review: {}, score: scored(null) },
      { ...result("partial", 1, 1), review: {}, score: scored("text") },
    ] });
    const badges = cards(root).map(c => c.querySelector(".mse-badge")?.textContent);
    expect(badges).toEqual(["Reviewed · 1 / 2 pts (50%)", "1 / 1 graded pts · Awaiting AI review (1)"]);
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

  it("counts ungraded exams beyond the six shown and copies one prompt for all of them", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (t: string) => void written.push(t) },
    });
    const ungraded = (id: string, withReview: boolean) => ({
      ...result(id, 1, 1),
      reviewFile: withReview ? { path: `study/reviews/${id}.md` } : null,
      score: { ...result(id, 1, 1).score, pendingAnswerIds: [`${id}#002`], isFullyGraded: false },
    });
    const graded = ["a", "b", "c", "d", "e"].map((id) => result(id, 1, 1));
    const { root } = await renderHub({
      ...base,
      results: [ungraded("new", true), ...graded, ungraded("old", false), ungraded("gone", false)],
      archivedResults: ["gone"],
    });
    expect(cards(root).filter((c) => !c.closest("details"))).toHaveLength(6);
    const btn = root.querySelector<HTMLButtonElement>(".mse-hub-pending-grading")!;
    expect(btn.textContent).toBe("Grade 2 pending");
    btn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(written).toHaveLength(1);
    expect(written[0]).toContain("- `s/new.md` → `study/reviews/new.md` (review exists");
    expect(written[0]).toContain("- `s/old.md` → `study/reviews/old.md`\n");
    expect(written[0]).not.toContain("gone");
  });

  it("shows no grading button when everything is graded", async () => {
    const { root } = await renderHub({ ...base, results: [result("a", 1, 1)] });
    expect(root.querySelector(".mse-hub-pending-grading")).toBeNull();
  });
});

describe("HubView full-length mock exam", () => {
  const base = { hasFormatMd: true, hasAgentsMd: true, quizCount: 0 };
  const entries = [
    setEntry("Wirtschaftsrecht/quizzes/hgr.md", "Handelsrecht Grundlagen", ["h1"]),
    setEntry("Wirtschaftsrecht/quizzes/air.md", "Arbeitsrecht Kündigung", ["a1"]),
  ];
  const mockBtn = (root: HTMLElement) =>
    Array.from(root.querySelectorAll<HTMLButtonElement>(".mse-dash-actions button")).find((b) =>
      b.textContent?.startsWith("Mock exam"),
    );

  it("offers a mock exam with the length and parts from the exam note", async () => {
    mixerCalls.length = 0;
    const { root } = await renderHub({
      ...base,
      entries,
      frontmatter: {
        "Wirtschaftsrecht/Klausur Wirtschaftsrecht.md": {
          exam_date: isoInDays(30),
          dauer_min: 120,
          parts: [
            { name: "Handels und Gesellschaftsrecht", weight: 60 },
            { name: "Arbeits und Insolvenzrecht", weight: 60 },
          ],
        },
      },
    });
    const btn = mockBtn(root)!;
    expect(btn.textContent).toBe("Mock exam (120 min)");
    btn.click();
    const preset = mixerCalls[0] as { subjectKey: string; fullLength: Record<string, unknown> };
    expect(preset.subjectKey).toBe("folder:Wirtschaftsrecht");
    expect(preset.fullLength["minutes"]).toBe(120);
    expect(preset.fullLength["parts"]).toEqual([
      { name: "Handels und Gesellschaftsrecht", weight: 60 },
      { name: "Arbeits und Insolvenzrecht", weight: 60 },
    ]);
    expect(Object.fromEntries(preset.fullLength["partByQuizId"] as Map<string, string>)).toEqual({
      "Wirtschaftsrecht/quizzes/hgr.md": "Handels und Gesellschaftsrecht",
      "Wirtschaftsrecht/quizzes/air.md": "Arbeits und Insolvenzrecht",
    });
  });

  it("derives the length from an exam_time range and hides the button without one", async () => {
    const withRange = await renderHub({
      ...base,
      entries,
      frontmatter: { "Wirtschaftsrecht/Klausur.md": { exam_date: isoInDays(30), exam_time: "09:00–10:30" } },
    });
    expect(mockBtn(withRange.root)?.textContent).toBe("Mock exam (90 min)");
    const without = await renderHub({
      ...base,
      entries,
      frontmatter: { "Wirtschaftsrecht/Klausur.md": { exam_date: isoInDays(30) } },
    });
    expect(mockBtn(without.root)).toBeUndefined();
  });
});
