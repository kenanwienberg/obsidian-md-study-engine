// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Answer, Session } from "../src/formats";

const notices: string[] = [];

vi.mock("obsidian", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mocks/obsidian")>();

  class Component {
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
    registerEvent(): void {}
  }

  class RecordingNotice {
    message: string;
    constructor(message: string) {
      this.message = message;
      notices.push(message);
    }
  }

  class Plugin {
    app: unknown;
    manifest: unknown;
    constructor(app: unknown, manifest: unknown) {
      this.app = app;
      this.manifest = manifest;
    }
  }

  class MarkdownView {}
  class PluginSettingTab {}
  class Setting {}
  class FuzzySuggestModal extends actual.Modal {}

  const MarkdownRenderer = {
    render: async (_app: unknown, md: string, el: HTMLElement) => {
      el.textContent = md;
    },
  };

  return {
    ...actual,
    Component,
    FuzzySuggestModal,
    ItemView: MockItemView,
    MarkdownRenderer,
    MarkdownView,
    Notice: RecordingNotice,
    Plugin,
    PluginSettingTab,
    Setting,
  };
});

import { TFile } from "obsidian";
import MdStudyEnginePlugin from "../src/main";
import { ExamView, VIEW_TYPE_EXAM } from "../src/views/ExamView";
import type { SubmittedSessionSummaryEntry } from "../src/vaultService";

function installCssPropsHelper(): void {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto["setCssProps"]) {
    proto["setCssProps"] = function (this: HTMLElement, props: Record<string, string>) {
      for (const [k, v] of Object.entries(props)) {
        this.style.setProperty(k, v);
      }
    };
  }
}

function makeMcAnswer(index: number, isCorrect: boolean, status: Session["status"]): Answer {
  return {
    answerId: `2026-12-16_1800_mc-only#00${index + 1}`,
    questionId: `mc-q-${index + 1}`,
    type: "mc",
    tags: [],
    maxPoints: 1,
    reference: null,
    durationS: null,
    answerText: null,
    selected: [isCorrect ? "A" : "B"],
    correct: ["A"],
    result: status === "submitted" ? (isCorrect ? "correct" : "incorrect") : null,
    selfRating: null,
    guessed: false,
    questionCopyMd: `Question ${index + 1}?\n\nA. Right\nB. Wrong`,
    solutionMd: null,
    rubricMd: null,
  };
}

function makeMcSession(correctCount: number, totalCount: number, status: Session["status"] = "submitted"): Session {
  const answers: Answer[] = [];
  for (let i = 0; i < totalCount; i++) {
    answers.push(makeMcAnswer(i, i < correctCount, status));
  }
  return {
    sessionId: "2026-12-16_1800_mc-only",
    quizId: "mc-only",
    quizTitle: "MC Only Exam",
    mode: "exam",
    status,
    startedAt: "2026-12-16T18:00:00+01:00",
    submittedAt: status === "submitted" ? "2026-12-16T18:10:00+01:00" : null,
    timeMin: 15,
    overtimeS: null,
    durationS: 600,
    appVersion: "0.3.2",
    formatVersion: 1,
    path: "sessions/mc-only.md",
    answers,
    reported: [],
  };
}

function createExamViewHarness(session: Session) {
  installCssPropsHelper();
  const sessionFile = Object.assign(new TFile(), {
    path: "sessions/mc-only.md",
    basename: "mc-only",
    extension: "md",
    stat: { mtime: 1, size: 100 },
  });

  const saveSessionFile = vi.fn(
    async (_file: TFile, _session: Session, _opts?: { expectedContent?: string | null; force?: boolean }) => ({
      saved: true,
      content: "saved-md",
    }),
  );

  const app = {
    vault: {
      getAbstractFileByPath: (p: string) => (p === sessionFile.path ? sessionFile : null),
    },
    workspace: {
      requestSaveLayout: vi.fn(),
      getLeaf: vi.fn(),
    },
  };

  const plugin = {
    settings: {
      autosaveDelayMs: 500,
      enableMcNumberShortcuts: true,
    },
    vaultService: {
      loadSessionFile: vi.fn(async () => ({
        session,
        errors: [],
        content: "initial-md",
      })),
      findQuizById: vi.fn(async () => null),
      findQuestionsByIds: vi.fn(async () => new Map()),
      findReviewForSession: vi.fn(async () => null),
      saveSessionFile,
    },
    refreshActiveBanner: vi.fn(),
    refreshOpenHubViews: vi.fn(),
  };

  const leaf = { app };
  const view = new ExamView(leaf as never, plugin as never);
  return { view, sessionFile, saveSessionFile, plugin };
}

beforeEach(() => {
  notices.length = 0;
});

describe("ExamView summary MC-only badge thresholds", () => {
  it.each([
    { correct: 0, total: 2, pct: 0, expectedClass: "mse-badge-err" },
    { correct: 1, total: 2, pct: 50, expectedClass: "mse-badge-accent" },
    { correct: 4, total: 5, pct: 80, expectedClass: "mse-badge-ok" },
  ])(
    "renders $expectedClass for MC-only score $pct%",
    async ({ correct, total, pct, expectedClass }) => {
      const session = makeMcSession(correct, total, "submitted");
      const { view } = createExamViewHarness(session);

      await view.loadSessionByPath("sessions/mc-only.md");

      const badge = view.contentEl.querySelector(".mse-summary-header .mse-badge-lg");
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toBe(`MC Score: ${correct} / ${total} (${pct}%)`);
      expect(badge?.classList.contains(expectedClass)).toBe(true);
      if (expectedClass !== "mse-badge-ok") {
        expect(badge?.classList.contains("mse-badge-ok")).toBe(false);
      }
    },
  );
});

describe("ExamView close and submit persistence", () => {
  it("does not write submitted sessions when closing the tab", async () => {
    const session = makeMcSession(2, 2, "submitted");
    const { view, saveSessionFile } = createExamViewHarness(session);

    await view.loadSessionByPath("sessions/mc-only.md");
    await view.onClose();

    expect(saveSessionFile).not.toHaveBeenCalled();
  });

  it("flushes in-progress sessions when closing the tab", async () => {
    const session = makeMcSession(1, 2, "in_progress");
    const { view, saveSessionFile } = createExamViewHarness(session);

    await view.loadSessionByPath("sessions/mc-only.md");
    await view.onClose();

    expect(saveSessionFile).toHaveBeenCalledTimes(1);
    expect(saveSessionFile.mock.calls[0]?.[2]?.force).toBe(false);
  });

  it("submits with force save and shows only the submission notice (no double notice)", async () => {
    const session = makeMcSession(2, 2, "in_progress");
    const { view, saveSessionFile } = createExamViewHarness(session);

    await view.loadSessionByPath("sessions/mc-only.md");
    await (view as unknown as { submitExam: () => Promise<void> }).submitExam();

    expect(saveSessionFile).toHaveBeenCalledTimes(1);
    expect(saveSessionFile.mock.calls[0]?.[2]?.force).toBe(true);
    expect(notices).toEqual(["Exam submitted! Multiple-choice questions have been auto-graded."]);
  });
});

describe("MdStudyEnginePlugin deleteResult and openQuizPicker", () => {
  it("calls discardWithoutSaving() before detach() and trashSubmittedSession() in deleteResult", async () => {
    const order: string[] = [];
    const sessionFile = Object.assign(new TFile(), { path: "sessions/res.md", basename: "res" });
    const reviewFile = Object.assign(new TFile(), { path: "reviews/res.md", basename: "res" });

    const leafObj: { view?: ExamView; detach: () => void } = {
      detach: () => {
        order.push("detach");
      },
    };
    const app = {
      workspace: {
        getLeavesOfType: (type: string) => (type === VIEW_TYPE_EXAM ? [leafObj] : []),
      },
    };
    const plugin = new MdStudyEnginePlugin(app as never, { version: "0.3.2" } as never);
    const examView = new ExamView({ app } as never, plugin);
    vi.spyOn(examView, "isShowingSession").mockImplementation((p) => p === sessionFile.path);
    vi.spyOn(examView, "discardWithoutSaving").mockImplementation(async () => {
      order.push("discardWithoutSaving");
    });
    leafObj.view = examView;

    plugin.vaultService = {
      trashSubmittedSession: vi.fn(async () => {
        order.push("trashSubmittedSession");
      }),
    } as never;
    vi.spyOn(plugin, "refreshOpenHubViews").mockImplementation(() => {});

    const entry = {
      file: sessionFile,
      session: makeMcSession(1, 2, "submitted"),
      reviewFile,
      review: null,
      score: {
        earnedPoints: 1,
        maxPoints: 2,
        gradedMaxPoints: 2,
        percent: 50,
        isFullyGraded: true,
        mcCorrect: 1,
        mcTotal: 2,
        openGradedCount: 0,
        openTotalCount: 0,
      },
    } as unknown as SubmittedSessionSummaryEntry;

    await plugin.deleteResult(entry);

    expect(order).toEqual(["discardWithoutSaving", "detach", "trashSubmittedSession"]);
  });

  it("filters archived subjects in openQuizPicker and notifies when all subjects are archived", async () => {
    const app = {
      workspace: {
        getLeavesOfType: () => [],
      },
    };
    const plugin = new MdStudyEnginePlugin(app as never, { version: "0.3.2" } as never);
    plugin.settings.archivedSubjectFolders = ["Biology"];
    plugin.vaultService = {
      discoverAllQuizzes: vi.fn(async () => [
        {
          file: Object.assign(new TFile(), { path: "Biology/quizzes/bio-1.md", basename: "bio-1" }),
          folder: "Biology/quizzes",
          quiz: null,
          errors: [],
        },
      ]),
    } as never;
    const openHubSpy = vi.spyOn(plugin, "openHubView").mockResolvedValue(undefined);

    await plugin.openQuizPicker();

    expect(openHubSpy).toHaveBeenCalledTimes(1);
    expect(notices).toEqual(["All subjects are archived — restore one in the Study Hub."]);
  });
});
