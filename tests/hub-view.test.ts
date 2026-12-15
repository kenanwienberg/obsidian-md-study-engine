// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { HubView } from "../src/views/HubView";

function makePlugin(opts: { hasFormatMd: boolean; hasAgentsMd: boolean; quizCount: number }) {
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
    settings: { studyFolder: "study", sessionStorageMode: "central" },
    vaultService: {
      discoverAllQuizzes: async () => quizzes,
      discoverInProgressSessions: async () => [],
      discoverRecentSubmittedSessions: async () => [],
      collectPracticedQuestionIds: async () => new Set<string>(),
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

async function renderHub(opts: Parameters<typeof makePlugin>[0]) {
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
    expect(root.textContent).not.toContain("MD Study Engine");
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
