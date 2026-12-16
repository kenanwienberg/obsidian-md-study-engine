// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { installObsidianDomHelpers } from "./mocks/obsidian";
import type { Session } from "../src/formats";
import { renderNoteBanner } from "../src/views/NoteBanner";

installObsidianDomHelpers();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeHarness(opts: {
  cachedType: string | null | undefined;
  cachedFrontmatter?: Record<string, unknown>;
  coverEnabled?: boolean;
}) {
  const file = { path: "sessions/new.md", basename: "new" };
  const view = { contentEl: document.createElement("div"), file };
  const readType = deferred<string | null>();
  const loadSession = deferred<{ session: Session | null; errors: []; content: string }>();
  const loadQuiz = deferred<{ quiz: null; errors: [] }>();
  const vaultService = {
    getCachedDocumentType: vi.fn(() => opts.cachedType),
    readDocumentType: vi.fn(() => readType.promise),
    loadSessionFile: vi.fn(() => loadSession.promise),
    loadQuizFile: vi.fn(() => loadQuiz.promise),
    discoverInProgressSessions: vi.fn(async () => []),
  };
  const plugin = {
    settings: { hideQuizSourceByDefault: opts.coverEnabled ?? true, showNoteBanner: true },
    vaultService,
    app: {
      metadataCache: {
        getFileCache: () =>
          opts.cachedType === undefined ? null : { frontmatter: opts.cachedFrontmatter ?? {} },
      },
    },
  };
  const hasCover = () => view.contentEl.querySelector(".mse-quiz-cover") !== null;
  const render = () => renderNoteBanner(plugin as never, view as never, file as never);
  return { view, vaultService, readType, loadSession, loadQuiz, hasCover, render };
}

describe("note cover while the metadata cache has not indexed the note", () => {
  it("covers the note before its type is known, then lifts it for a plain note", async () => {
    const h = makeHarness({ cachedType: undefined });
    const done = h.render();
    // Covered synchronously, before anything was read from disk.
    expect(h.hasCover()).toBe(true);
    expect(h.vaultService.readDocumentType).toHaveBeenCalledTimes(1);

    h.readType.resolve(null);
    await done;
    expect(h.hasCover()).toBe(false);
  });

  it("keeps the cover up while an unindexed quiz is loaded", async () => {
    const h = makeHarness({ cachedType: undefined });
    const done = h.render();
    h.readType.resolve("quiz");
    await vi.waitFor(() => expect(h.vaultService.loadQuizFile).toHaveBeenCalled());
    expect(h.hasCover()).toBe(true);
    h.loadQuiz.resolve({ quiz: null, errors: [] });
    await done;
  });

  it("does not cover unindexed notes when the cover setting is off", async () => {
    const h = makeHarness({ cachedType: undefined, coverEnabled: false });
    const done = h.render();
    expect(h.hasCover()).toBe(false);
    h.readType.resolve(null);
    await done;
  });
});

describe("session cover before the session is parsed", () => {
  it("covers a session whose cached status is missing until it is parsed", async () => {
    const h = makeHarness({ cachedType: "session", cachedFrontmatter: { exam: "session" } });
    const done = h.render();
    expect(h.hasCover()).toBe(true);
    h.loadSession.resolve({ session: null, errors: [], content: "" });
    await done;
  });

  it("covers a legacy in-progress session (status: in_bearbeitung)", async () => {
    const h = makeHarness({
      cachedType: "session",
      cachedFrontmatter: { lernapp: "sitzung", status: "in_bearbeitung" },
    });
    const done = h.render();
    expect(h.hasCover()).toBe(true);
    h.loadSession.resolve({ session: null, errors: [], content: "" });
    await done;
  });

  it("does not cover a session the cache already knows was submitted", async () => {
    const h = makeHarness({
      cachedType: "session",
      cachedFrontmatter: { exam: "session", status: "submitted" },
    });
    const done = h.render();
    expect(h.hasCover()).toBe(false);
    h.loadSession.resolve({ session: null, errors: [], content: "" });
    await done;
  });
});
