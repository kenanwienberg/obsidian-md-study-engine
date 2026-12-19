// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Answer, Session } from "../src/formats";

vi.mock("obsidian", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mocks/obsidian")>();
  class Component {
    register(): void {}
    addChild<T>(child: T): T {
      return child;
    }
    removeChild<T>(child: T): T {
      return child;
    }
  }
  class MockItemView extends actual.ItemView {
    addChild<T>(child: T): T {
      return child;
    }
    removeChild<T>(child: T): T {
      return child;
    }
    registerDomEvent(): void {}
  }
  const MarkdownRenderer = {
    render: async (_app: unknown, md: string, el: HTMLElement) => {
      el.textContent = md;
    },
  };
  return { ...actual, Component, ItemView: MockItemView, MarkdownRenderer };
});

import { TFile } from "obsidian";
import { Menu } from "./mocks/obsidian";
import { ExamView } from "../src/views/ExamView";


function makeSession(): Session {
  const answers: Answer[] = [0, 1, 2].map((i) => ({
    answerId: `s#00${i + 1}`,
    questionId: `starter-00${i + 1}`,
    type: "free",
    tags: [],
    maxPoints: 1,
    reference: null,
    durationS: null,
    answerText: null,
    selected: [],
    correct: [],
    result: null,
    selfRating: null,
    guessed: false,
    questionCopyMd: `Explain question ${i + 1}.`,
    solutionMd: null,
    rubricMd: null,
  }));
  return {
    sessionId: "s",
    quizId: "q",
    quizTitle: "Custom Exam – 3 questions (4 pts)",
    mode: "exam",
    status: "in_progress",
    startedAt: "2026-12-16T18:00:00+01:00",
    submittedAt: null,
    timeMin: 4,
    overtimeS: null,
    durationS: null,
    appVersion: "0.4.0",
    formatVersion: 1,
    path: "sessions/s.md",
    answers,
    reported: [],
  };
}

async function openView() {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  proto["setCssProps"] ??= function (this: HTMLElement, props: Record<string, string>) {
    for (const [k, v] of Object.entries(props)) this.style.setProperty(k, v);
  };
  const file = Object.assign(new TFile(), {
    path: "sessions/s.md",
    basename: "s",
    extension: "md",
    stat: { mtime: 1, size: 1 },
  });
  const app = {
    vault: { on: () => undefined, getAbstractFileByPath: () => file },
    workspace: { requestSaveLayout: vi.fn(), getLeaf: vi.fn() },
  };
  const plugin = {
    settings: { autosaveDelayMs: 500, enableMcNumberShortcuts: true },
    vaultService: {
      loadSessionFile: vi.fn(async () => ({ session: makeSession(), errors: [], content: "md" })),
      findSessionSources: vi.fn(async () => ({ quizFile: null, quiz: null, questionsById: new Map() })),
      findReviewForSession: vi.fn(async () => null),
      findHandwrittenPdf: vi.fn(() => null),
      saveSessionFile: vi.fn(async () => ({ saved: true, content: "md" })),
    },
    confirmAbortSession: vi.fn(),
    refreshActiveBanner: vi.fn(),
    refreshOpenHubViews: vi.fn(),
    isAnkiConnectAvailable: () => false,
  };
  const view = new ExamView({ app } as never, plugin as never);
  await view.loadSessionByPath(file.path);
  return { view, plugin, file };
}

afterEach(() => {
  document.body.classList.remove("is-phone");
});

describe("exam view phone layout", () => {
  it("leaves the desktop layout and view menu unchanged", async () => {
    const { view } = await openView();
    expect(view.contentEl.querySelector(".mse-exam-root")?.classList.contains("mse-is-phone")).toBe(false);
    const meta = view.contentEl.querySelector(".mse-question-meta-right")?.textContent;
    expect(meta).toBe("1 pts · starter-001");
    const menu = new Menu();
    view.onPaneMenu(menu as never, "more-options");
    expect(menu.items).toHaveLength(0);
  });

  it("marks the root as phone and offers save and abort in the view menu", async () => {
    document.body.classList.add("is-phone");
    const { view, plugin, file } = await openView();
    expect(view.contentEl.querySelector(".mse-exam-root")?.classList.contains("mse-is-phone")).toBe(true);
    expect(view.contentEl.querySelector(".mse-question-id")?.textContent).toBe("starter-001");

    const menu = new Menu();
    view.onPaneMenu(menu as never, "more-options");
    expect(menu.items.map((i) => i.title)).toEqual([
      "Save answers now",
      "Abort exam (deletes this session)",
    ]);
    menu.items[1]?.onClickCallback?.();
    expect(plugin.confirmAbortSession).toHaveBeenCalledWith(file, "Custom Exam – 3 questions (4 pts)");

    if (process.env["MSE_DUMP_PHONE_HTML"]) {
      const fs = await import("node:fs");
      fs.writeFileSync(process.env["MSE_DUMP_PHONE_HTML"], view.contentEl.innerHTML);
    }
  });

  it("marks the root while a text answer field has focus", async () => {
    document.body.classList.add("is-phone");
    const { view } = await openView();
    const root = view.contentEl.querySelector(".mse-exam-root") as HTMLElement;
    view.contentEl.ownerDocument.body.appendChild(view.contentEl);
    const fields = root.querySelectorAll<HTMLTextAreaElement>(".mse-exam-container textarea");
    expect(fields.length).toBeGreaterThan(1);
    const first = fields[0]!;
    const second = fields[1]!;

    first.focus();
    expect(root.classList.contains("mse-is-typing")).toBe(true);
    second.focus();
    expect(root.classList.contains("mse-is-typing")).toBe(true);
    second.blur();
    expect(root.classList.contains("mse-is-typing")).toBe(false);
    view.contentEl.remove();
  });
});
