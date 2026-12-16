// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { HubView } from "../src/views/HubView";

type HubOpts = {
  hasFormatMd: boolean;
  hasAgentsMd: boolean;
  quizCount: number;
  entries?: unknown[];
  practiced?: string[];
  archived?: string[];
  results?: Array<{ session: { sessionId: string } } & Record<string, unknown>>;
  archivedResults?: string[];
  ankiAvailable?: boolean;
};

const resultCalls: unknown[] = [];

const mixerCalls: unknown[] = [];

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
      collectPracticedQuestionIds: async () => new Set<string>(opts.practiced ?? []),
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
  const view = new HubView({ app: {} } as never, makePlugin(opts) as never);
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

function groups(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLDetailsElement>("details.mse-hub-folder-group"));
}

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

  it("groups sets by subject name, collapsed by default, with a summary", async () => {
    const { root } = await renderHub({ ...base, practiced: ["a1"] });
    const list = groups(root);
    expect(list.map((g) => g.querySelector(".mse-hub-folder-name")?.textContent)).toEqual([
      "Algorithms",
      "Databases",
    ]);
    expect(list.every((g) => !g.open)).toBe(true);
    expect(list[0]!.querySelector(".mse-hub-folder-path")?.textContent).toBe(
      "Fall 2026/Algorithms",
    );
    expect(list[0]!.querySelector(".mse-hub-folder-stats")?.textContent).toBe(
      "2 sets · 3 q · 1/3 practiced",
    );
    expect(list[1]!.querySelector(".mse-hub-folder-stats")?.textContent).toBe(
      "1 set · 3 q · 0/3 practiced",
    );
  });

  it("remembers expanded groups across refreshes", async () => {
    const { view, root } = await renderHub(base);
    const first = groups(root)[0]!;
    first.open = true;
    first.dispatchEvent(new Event("toggle"));
    await view.render();
    const after = groups(view.contentEl);
    expect(after[0]!.open).toBe(true);
    expect(after[1]!.open).toBe(false);
  });

  it("expands groups with matches while filtering, then restores the saved state", async () => {
    const { view, root } = await renderHub(base);
    const input = root.querySelector<HTMLInputElement>(".mse-hub-search")!;
    input.value = "graphs";
    input.dispatchEvent(new Event("input"));
    let list = groups(view.contentEl);
    expect(list).toHaveLength(1);
    expect(list[0]!.open).toBe(true);
    // Collapsing while filtering is not remembered.
    list[0]!.open = false;
    list[0]!.dispatchEvent(new Event("toggle"));

    input.value = "";
    input.dispatchEvent(new Event("input"));
    list = groups(view.contentEl);
    expect(list).toHaveLength(2);
    expect(list.every((g) => !g.open)).toBe(true);
  });

  it("offers practice buttons per subject that open the mixer preselected", async () => {
    mixerCalls.length = 0;
    const { root } = await renderHub({ ...base, practiced: ["d1", "d2", "d3"] });
    const [algo, db] = groups(root);
    const buttons = (g: HTMLElement) =>
      Array.from(
        g.querySelectorAll<HTMLButtonElement>(".mse-hub-folder-actions button:not(.mse-hub-archive-btn)"),
      );
    expect(buttons(algo!).map((b) => b.textContent)).toEqual(["Not practiced yet", "Mixed exam"]);

    buttons(algo!)[1]!.click();
    buttons(algo!)[0]!.click();
    expect(mixerCalls).toEqual([
      { subjectKey: "folder:Fall 2026/Algorithms" },
      { subjectKey: "folder:Fall 2026/Algorithms", onlyUnpracticed: true },
    ]);
    // Clicking a button does not toggle the group.
    expect(algo!.open).toBe(false);
    // Everything practiced: "Not practiced yet" is disabled.
    expect(buttons(db!)[0]!.disabled).toBe(true);
  });

  it("archives a subject into a collapsed 'Archived' section and restores it", async () => {
    const { view, root } = await renderHub(base);
    const algo = groups(root)[0]!;
    algo.querySelector<HTMLButtonElement>(".mse-hub-archive-btn")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await view.render();

    let list = groups(view.contentEl);
    expect(list.map((g) => g.querySelector(".mse-hub-folder-name")?.textContent)).toEqual([
      "Databases",
    ]);
    const archive = view.contentEl.querySelector<HTMLDetailsElement>("details.mse-hub-archive")!;
    expect(archive.open).toBe(false);
    expect(archive.querySelector("summary")?.textContent).toBe("Archived (1)");
    expect(view.contentEl.querySelector(".mse-hub-section .mse-badge")?.textContent).toBe(
      "1 set · 3 questions",
    );

    archive.querySelector<HTMLButtonElement>("button")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await view.render();
    list = groups(view.contentEl);
    expect(list).toHaveLength(2);
    expect(view.contentEl.querySelector("details.mse-hub-archive")).toBeNull();
  });

  it("says so when every subject is archived", async () => {
    const { root } = await renderHub({
      ...base,
      archived: ["Fall 2026/Algorithms", "Fall 2026/Databases"],
    });
    expect(groups(root)).toHaveLength(0);
    expect(root.textContent).toContain("All subjects are archived");
    expect(root.querySelector("details.mse-hub-archive summary")?.textContent).toBe("Archived (2)");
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
