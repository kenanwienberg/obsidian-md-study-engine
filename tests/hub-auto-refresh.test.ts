// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// `obsidian` resolves to tests/mocks/obsidian.ts (see vitest.config.ts).
import { TFile } from "obsidian";
import { HUB_AUTO_REFRESH_DELAY_MS, HubView } from "../src/views/HubView";

type Handler = (...args: unknown[]) => void;

function makeHub(docTypes: Record<string, string | null> = {}, knownPaths: string[] = []) {
  const handlers = new Map<string, Handler[]>();
  const on = (source: string) => (name: string, cb: Handler) => {
    const key = `${source}:${name}`;
    handlers.set(key, [...(handlers.get(key) ?? []), cb]);
    return { key };
  };
  const app = {
    metadataCache: { on: on("metadataCache") },
    vault: { on: on("vault") },
    workspace: { on: on("workspace") },
  };
  const paths = {
    studyFolder: "study",
    formatFile: "study/FORMAT.md",
    agentsFile: "study/AGENTS.md",
    sessionsDir: "study/sessions",
  };
  const discoverAllQuizzes = vi.fn(async () => []);
  const plugin = {
    settings: { archivedSubjectFolders: [], archivedSessionIds: [] },
    isAnkiConnectAvailable: () => false,
    vaultService: {
      discoverAllQuizzes,
      discoverInProgressSessions: async () => [],
      discoverRecentSubmittedSessions: async () => [],
      collectPracticedQuestionIds: async () => new Set<string>(),
      detectSuggestedStudyFolder: () => null,
      getStudyPaths: () => paths,
      getAgentFilesStatus: () => ({ paths, hasFormatMd: true, hasAgentsMd: true, allReady: true }),
      getCachedDocumentType: (f: { path: string }) => docTypes[f.path] ?? null,
      isKnownStudyPath: (p: string) => knownPaths.includes(p),
    },
  };
  const view = new HubView({ app } as never, plugin as never);
  const emit = (key: string, ...args: unknown[]) => {
    for (const cb of handlers.get(key) ?? []) cb(...args);
  };
  const md = (path: string) => Object.assign(new TFile(), { path, extension: "md" });
  /** Number of renders so far (each render discovers quizzes once). */
  const renders = () => discoverAllQuizzes.mock.calls.length;
  return { view, emit, md, renders, handlers };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("HubView auto-refresh on vault changes", () => {
  it("re-renders once, debounced, when quizzes, sessions or reviews change", async () => {
    const hub = makeHub({ "q.md": "quiz", "s.md": "session", "r.md": "review" });
    await hub.view.onOpen();
    expect(hub.renders()).toBe(1);

    hub.emit("metadataCache:changed", hub.md("q.md"));
    hub.emit("metadataCache:changed", hub.md("s.md"));
    hub.emit("metadataCache:changed", hub.md("r.md"));
    await vi.advanceTimersByTimeAsync(HUB_AUTO_REFRESH_DELAY_MS - 1);
    expect(hub.renders()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(hub.renders()).toBe(2);
  });

  it("ignores changes to unrelated notes", async () => {
    const hub = makeHub({ "notes/lecture.md": null });
    await hub.view.onOpen();
    hub.emit("metadataCache:changed", hub.md("notes/lecture.md"));
    hub.emit("vault:delete", hub.md("notes/old.md"));
    hub.emit("vault:rename", hub.md("notes/new.md"), "notes/older.md");
    await vi.advanceTimersByTimeAsync(HUB_AUTO_REFRESH_DELAY_MS * 2);
    expect(hub.renders()).toBe(1);
  });

  it("re-renders when a note it showed is deleted, renamed, or stops being a quiz", async () => {
    const hub = makeHub({}, ["study/sessions/s1.md", "study/quizzes/q.md"]);
    await hub.view.onOpen();

    hub.emit("vault:delete", hub.md("study/sessions/s1.md"));
    await vi.advanceTimersByTimeAsync(HUB_AUTO_REFRESH_DELAY_MS);
    expect(hub.renders()).toBe(2);

    hub.emit("vault:rename", hub.md("elsewhere/s1.md"), "study/sessions/s1.md");
    await vi.advanceTimersByTimeAsync(HUB_AUTO_REFRESH_DELAY_MS);
    expect(hub.renders()).toBe(3);

    hub.emit("metadataCache:changed", hub.md("study/quizzes/q.md"));
    await vi.advanceTimersByTimeAsync(HUB_AUTO_REFRESH_DELAY_MS);
    expect(hub.renders()).toBe(4);
  });

  it("waits until a hidden hub is shown again", async () => {
    const hub = makeHub({ "q.md": "quiz" });
    await hub.view.onOpen();
    hub.view.containerEl.style.display = "none";

    hub.emit("metadataCache:changed", hub.md("q.md"));
    await vi.advanceTimersByTimeAsync(HUB_AUTO_REFRESH_DELAY_MS);
    expect(hub.renders()).toBe(1);

    hub.view.containerEl.style.display = "";
    hub.emit("workspace:active-leaf-change");
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.renders()).toBe(2);

    // The pending refresh was consumed.
    hub.emit("workspace:layout-change");
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.renders()).toBe(2);
  });

  it("cancels a scheduled refresh when the hub is closed", async () => {
    const hub = makeHub({ "q.md": "quiz" });
    await hub.view.onOpen();
    hub.emit("metadataCache:changed", hub.md("q.md"));
    await hub.view.onClose();
    await vi.advanceTimersByTimeAsync(HUB_AUTO_REFRESH_DELAY_MS * 2);
    expect(hub.renders()).toBe(1);
  });

  it("keeps the filter box focused across an auto-refresh", async () => {
    const hub = makeHub({ "q.md": "quiz" });
    document.body.appendChild(hub.view.containerEl);
    await hub.view.onOpen();
    const input = hub.view.contentEl.querySelector<HTMLInputElement>(".mse-hub-search");
    expect(input).not.toBeNull();
    input!.focus();
    hub.emit("metadataCache:changed", hub.md("q.md"));
    await vi.advanceTimersByTimeAsync(HUB_AUTO_REFRESH_DELAY_MS);
    expect(document.activeElement?.classList.contains("mse-hub-search")).toBe(true);
    hub.view.containerEl.remove();
  });
});
