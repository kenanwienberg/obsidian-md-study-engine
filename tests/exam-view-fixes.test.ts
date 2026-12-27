// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeQuestionHash, parseReview, type Answer, type Question, type Session } from "../src/formats";

const notices: Array<string | DocumentFragment> = [];
const noticeInstances: Array<{ message: string | DocumentFragment; hidden: boolean }> = [];

vi.mock("obsidian", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mocks/obsidian")>();

  class Component {
    register(): void {}
    registerDomEvent(): void {}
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
    message: string | DocumentFragment;
    hidden = false;
    constructor(message: string | DocumentFragment) {
      this.message = message;
      notices.push(message);
      noticeInstances.push(this);
    }
    hide(): void {
      this.hidden = true;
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
import type { ReviewLookupResult, SubmittedSessionSummaryEntry } from "../src/vaultService";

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

function createExamViewHarness(
  session: Session,
  opts: {
    sources?: Map<string, Question>;
    saveResult?: (force: boolean) => { saved: boolean; content: string };
  } = {},
) {
  installCssPropsHelper();
  const sessionFile = Object.assign(new TFile(), {
    path: "sessions/mc-only.md",
    basename: "mc-only",
    extension: "md",
    stat: { mtime: 1, size: 100 },
  });

  const saveSessionFile = vi.fn(
    async (_file: TFile, _session: Session, saveOpts?: { expectedContent?: string | null; force?: boolean }) =>
      opts.saveResult?.(saveOpts?.force ?? false) ?? { saved: true, content: "saved-md" },
  );

  const vaultHandlers = new Map<string, (file: TFile) => void>();
  const app = {
    vault: {
      on: (event: string, handler: (file: TFile) => void) => vaultHandlers.set(event, handler),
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
      findSessionSources: vi.fn(async () => ({
        quizFile: null,
        quiz: null,
        questionsById: opts.sources ?? new Map<string, Question>(),
      })),
      findReviewForSession: vi.fn(async (): Promise<ReviewLookupResult | null> => null),
      findHandwrittenPdf: vi.fn((): TFile | null => null),
      saveSessionFile,
    },
    refreshActiveBanner: vi.fn(),
    refreshOpenHubViews: vi.fn(),
    isAnkiConnectAvailable: () => false,
  };

  const leaf = { app };
  const view = new ExamView(leaf as never, plugin as never);
  const emit = (event: string, file: TFile) => vaultHandlers.get(event)?.(file);
  return { view, sessionFile, saveSessionFile, plugin, app, emit };
}

function makeMcQuestion(questionId: string, correctIdx: number[]): Question {
  return {
    questionId,
    quizId: "mc-only",
    type: "mc",
    questionMd: `${questionId}?`,
    title: null,
    tags: [],
    points: 1,
    reference: null,
    options: ["Right", "Wrong", "Also"].map((text, i) => ({ text, correct: correctIdx.includes(i) })),
    solutionMd: null,
    rubricMd: null,
    explanationMd: null,
    shuffle: false,
    line: null,
  };
}

/** An in-progress MC session as written by this version: no answer key in the note. */
function makeKeylessSession(count: number): Session {
  const session = makeMcSession(0, count, "in_progress");
  for (const answer of session.answers) {
    answer.correct = [];
    answer.selected = [];
  }
  return session;
}

type ExamViewInternals = {
  submitExam: () => Promise<void>;
  scheduleAutosave: () => void;
  handleFileRename: (file: unknown, oldPath: string) => void;
};

beforeEach(() => {
  notices.length = 0;
  noticeInstances.length = 0;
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

describe("ExamView live review updates", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(["created", "edited in place", "replaced"] as const)(
    "updates the score and feedback in an open tab when a review is %s",
    async (change) => {
      const session = makeMcSession(1, 2);
      const card = session.answers[1]!;
      Object.assign(card, { type: "card", answerText: "3", result: null });
      const { view, sessionFile, plugin, emit } = createExamViewHarness(session);
      const lookup = plugin.vaultService.findReviewForSession;
      const path = `reviews/${session.sessionId}.md`;
      const makeFile = () => Object.assign(new TFile(), {
        path, basename: session.sessionId, extension: "md", stat: { ctime: 1, mtime: 1, size: 100 },
      });
      const file = makeFile();
      const header = `---\nexam: review\nformat: 1\nsession_id: ${session.sessionId}\ndate: 2026-12-16\n---\n`;
      if (change !== "created") {
        lookup.mockResolvedValueOnce({ file, review: parseReview(header, path, session), errors: [] });
      }
      await view.onOpen();
      await view.loadSessionByPath(sessionFile.path);
      const badge = () => view.contentEl.querySelector(".mse-summary-header .mse-badge-lg")?.textContent;
      expect(badge()).toContain("Awaiting AI review");

      // Obsidian mutates the original TFile before it emits a modify event.
      const updated = change === "edited in place" ? file : makeFile();
      updated.stat.mtime = 2;
      const review = parseReview(
        `${header}\n## ${card.answerId}\n- points: 1\n\n### Feedback\nCorrect sum.\n`, path, session,
      );
      lookup.mockResolvedValueOnce({ file: updated, review, errors: [] });
      if (change === "replaced") emit("delete", file);
      emit(change === "edited in place" ? "modify" : "create", updated);
      await vi.runOnlyPendingTimersAsync();

      expect(lookup).toHaveBeenCalledTimes(2);
      expect(badge()).toBe("Reviewed · 2 / 2 pts (100%)");
      expect(view.contentEl.textContent).toContain("Correct sum.");
      expect(view.contentEl.textContent).not.toContain("Awaiting review");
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

describe("ExamView answer key on submit", () => {
  it("fills in the answer key from the source questions and grades with it", async () => {
    const session = makeKeylessSession(2);
    session.answers[0]!.selected = ["A"];
    session.answers[1]!.selected = ["A"];
    const sources = new Map([
      ["mc-q-1", makeMcQuestion("mc-q-1", [0])],
      ["mc-q-2", makeMcQuestion("mc-q-2", [1])],
    ]);
    const { view, saveSessionFile } = createExamViewHarness(session, { sources });

    await view.loadSessionByPath("sessions/mc-only.md");
    await (view as unknown as ExamViewInternals).submitExam();

    const saved = saveSessionFile.mock.calls[0]![1];
    expect(saved.status).toBe("submitted");
    expect(saved.answers.map((a) => a.correct)).toEqual([["A"], ["B"]]);
    expect(saved.answers.map((a) => a.result)).toEqual(["correct", "incorrect"]);
    expect(notices).toEqual(["Exam submitted! Multiple-choice questions have been auto-graded."]);
  });

  it("leaves MC answers without any key ungraded and says so", async () => {
    const session = makeKeylessSession(1);
    session.answers[0]!.selected = ["A"];
    const { view } = createExamViewHarness(session);

    await view.loadSessionByPath("sessions/mc-only.md");
    await (view as unknown as ExamViewInternals).submitExam();

    expect(session.answers[0]!.result).toBeNull();
    expect(notices[1]).toContain("1 multiple-choice question was not auto-graded");
    expect(notices[1]).toContain("mc-q-1");
    expect(view.contentEl.textContent).toContain("Not auto-graded");
  });

  it("uses the source question to choose radio buttons or checkboxes while in progress", async () => {
    const session = makeKeylessSession(3);
    const sources = new Map([
      ["mc-q-1", makeMcQuestion("mc-q-1", [0])],
      ["mc-q-2", makeMcQuestion("mc-q-2", [0, 2])],
      // mc-q-3: no source and no key in the note -> unknown, so don't restrict to one choice.
    ]);
    const { view } = createExamViewHarness(session, { sources });

    await view.loadSessionByPath("sessions/mc-only.md");
    const typeOf = (i: number) =>
      view.contentEl.querySelector<HTMLInputElement>(`[data-question-index="${i}"] .mse-mc-option input`)
        ?.type;
    expect([typeOf(0), typeOf(1), typeOf(2)]).toEqual(["radio", "checkbox", "checkbox"]);
    const cards = view.contentEl.querySelectorAll(".mse-question-card");
    expect(cards[1]?.textContent).toContain("Multiple answers correct");
    expect(cards[2]?.textContent).not.toContain("Multiple answers correct");
    await view.discardWithoutSaving();
  });
});

describe("ExamView follows renamed session notes", () => {
  it("updates its path when the open session note is renamed or moved", async () => {
    const session = makeMcSession(0, 1, "in_progress");
    const { view, sessionFile, app } = createExamViewHarness(session);
    await view.loadSessionByPath("sessions/mc-only.md");

    sessionFile.path = "archive/2026/mc-only.md"; // Obsidian updates the TFile in place
    (view as unknown as ExamViewInternals).handleFileRename(sessionFile, "sessions/mc-only.md");

    expect(view.isShowingSession("archive/2026/mc-only.md")).toBe(true);
    expect(view.isShowingSession("sessions/mc-only.md")).toBe(false);
    expect(view.getState().sessionPath).toBe("archive/2026/mc-only.md");
    expect(app.workspace.requestSaveLayout).toHaveBeenCalled();
    await view.discardWithoutSaving();
  });

  it("matches by old path and ignores unrelated renames", async () => {
    const session = makeMcSession(0, 1, "submitted");
    const { view, app } = createExamViewHarness(session);
    await view.loadSessionByPath("sessions/mc-only.md");
    app.workspace.requestSaveLayout.mockClear();

    const other = Object.assign(new TFile(), { path: "notes/b.md" });
    (view as unknown as ExamViewInternals).handleFileRename(other, "notes/a.md");
    expect(app.workspace.requestSaveLayout).not.toHaveBeenCalled();
    expect(view.isShowingSession("sessions/mc-only.md")).toBe(true);

    const moved = Object.assign(new TFile(), { path: "moved/mc-only.md" });
    (view as unknown as ExamViewInternals).handleFileRename(moved, "sessions/mc-only.md");
    expect(view.getState().sessionPath).toBe("moved/mc-only.md");
  });

  it("lets the plugin abort a renamed session's open tab", async () => {
    const session = makeMcSession(0, 1, "in_progress");
    const { view, sessionFile } = createExamViewHarness(session);
    await view.loadSessionByPath("sessions/mc-only.md");
    sessionFile.path = "moved/mc-only.md";
    (view as unknown as ExamViewInternals).handleFileRename(sessionFile, "sessions/mc-only.md");

    const detach = vi.fn();
    const app = { workspace: { getLeavesOfType: () => [{ view, detach }] } };
    const plugin = new MdStudyEnginePlugin(app as never, { version: "test" } as never);
    plugin.vaultService = { trashInProgressSession: vi.fn(async () => {}) } as never;
    await plugin.abortSession(sessionFile);

    expect(detach).toHaveBeenCalledTimes(1);
  });
});

describe("ExamView unsaved answers on close", () => {
  it("keeps answers that autosave refused to write and offers to overwrite or copy", async () => {
    const session = makeMcSession(0, 1, "in_progress");
    const { view, saveSessionFile } = createExamViewHarness(session, {
      saveResult: (force) => (force ? { saved: true, content: "forced" } : { saved: false, content: "elsewhere" }),
    });
    await view.loadSessionByPath("sessions/mc-only.md");
    (view as unknown as ExamViewInternals).scheduleAutosave();

    await view.onClose();

    expect(saveSessionFile).toHaveBeenCalledTimes(1);
    expect(saveSessionFile.mock.calls[0]?.[2]?.force).toBe(false);
    const recovery = noticeInstances.find((n) => typeof n.message !== "string")!;
    expect(recovery).toBeDefined();
    const fragment = recovery.message as DocumentFragment;
    expect(fragment.textContent).toContain("Unsaved answers: MC Only Exam");
    const buttons = Array.from(fragment.querySelectorAll("button"));
    expect(buttons.map((b) => b.textContent)).toEqual(["Overwrite note with my answers", "Copy answers"]);

    buttons[0]!.click();
    await vi.waitFor(() => expect(recovery.hidden).toBe(true));
    expect(saveSessionFile).toHaveBeenCalledTimes(2);
    expect(saveSessionFile.mock.calls[1]?.[1]).toBe(session);
    expect(saveSessionFile.mock.calls[1]?.[2]?.force).toBe(true);
    expect(notices).toContain("Your answers were written to the session note.");
  });

  it("shows no recovery notice when there was nothing unsaved", async () => {
    const session = makeMcSession(0, 1, "in_progress");
    const { view } = createExamViewHarness(session, {
      saveResult: () => ({ saved: false, content: "elsewhere" }),
    });
    await view.loadSessionByPath("sessions/mc-only.md");
    await view.onClose();
    expect(noticeInstances.some((n) => typeof n.message !== "string")).toBe(false);
  });

  it("offers recovery when switching the tab to another session after a conflict", async () => {
    const session = makeMcSession(0, 1, "in_progress");
    const { view } = createExamViewHarness(session, {
      saveResult: () => ({ saved: false, content: "elsewhere" }),
    });
    await view.loadSessionByPath("sessions/mc-only.md");
    (view as unknown as ExamViewInternals).scheduleAutosave();

    await view.loadSessionByPath("sessions/mc-only.md");
    expect(noticeInstances.some((n) => typeof n.message !== "string")).toBe(true);
    await view.discardWithoutSaving();
  });
});

describe("summary grading states", () => {
  it.each([
    ["exam", "1 / 2 pts (50%)", "Unanswered (0 / 1 pts)"],
    ["practice", "1 / 1 pts (100%) · 1 skipped", "Skipped"],
  ] as const)("shows blank cards in %s without requesting agent points", async (mode, label, detail) => {
    const session = makeMcSession(1, 2, "submitted");
    session.mode = mode;
    Object.assign(session.answers[1]!, { type: "card", answerText: null, result: null });
    const { view } = createExamViewHarness(session);
    await view.loadSessionByPath("sessions/mc-only.md");
    expect(view.contentEl.querySelector(".mse-summary-header")?.textContent).toContain(label);
    expect(view.contentEl.textContent).toContain(detail);
    expect(view.contentEl.textContent).not.toContain("Awaiting review");
    expect(view.contentEl.textContent).not.toContain("Grade with your AI agent");
  });

  it("does not label the selected option wrong without a key", async () => {
    const session = makeMcSession(1, 1, "submitted");
    Object.assign(session.answers[0]!, { correct: [], result: null });
    const { view } = createExamViewHarness(session);
    await view.loadSessionByPath("sessions/mc-only.md");
    expect(view.contentEl.textContent).toContain("Unresolved MC (1)");
    expect(view.contentEl.textContent).not.toContain("Your choice · Wrong");
    expect(view.contentEl.querySelector(".mse-summary-header")?.textContent).not.toContain("%");
  });
});

describe("ExamView handwritten answers", () => {
  it("offers the worksheet, shows the found PDF and links untyped answers to it on submit", async () => {
    const session = makeMcSession(0, 3, "in_progress");
    Object.assign(session.answers[1]!, { type: "free", answerText: null, selected: [], correct: [] });
    Object.assign(session.answers[2]!, { type: "card", answerText: "typed", selected: [], correct: [] });
    const { view, plugin, saveSessionFile } = createExamViewHarness(session);
    const pdf = Object.assign(new TFile(), {
      path: `sessions/${session.sessionId} worksheet.pdf`,
      name: `${session.sessionId} worksheet.pdf`,
      extension: "pdf",
    });

    await view.loadSessionByPath("sessions/mc-only.md");
    const panel = view.contentEl.querySelector(".mse-handwriting");
    expect(panel?.textContent).toContain("Create worksheet PDF");
    expect(panel?.querySelector(".mse-handwriting-status")?.textContent).toContain("No filled-in PDF yet");

    plugin.vaultService.findHandwrittenPdf.mockReturnValue(pdf);
    await view.loadSessionByPath("sessions/mc-only.md");
    expect(view.contentEl.querySelector(".mse-handwriting-status")?.textContent).toContain(pdf.name);

    await (view as unknown as ExamViewInternals).submitExam();
    const saved = saveSessionFile.mock.calls.at(-1)![1];
    expect(saved.answers[0]!.answerText).toBeNull();
    expect(saved.answers[1]!.answerText).toBe(`_(handwritten)_ [[${pdf.path}|${pdf.name}]] · Question 2`);
    expect(saved.answers[2]!.answerText).toBe("typed");
    expect(notices).toContain(`1 answer linked to ${pdf.name}. The grading prompt tells your agent to read it.`);
  });
});

describe("ExamView transcription of handwritten answers", () => {
  it("shows what the agent read and offers correcting and regrading", async () => {
    const session = makeMcSession(1, 2, "submitted");
    const free = session.answers[1]!;
    Object.assign(free, {
      type: "free", selected: [], correct: [], result: null,
      answerText: "_(handwritten)_ [[sessions/x.pdf|x.pdf]] · Question 2",
    });
    const { view, plugin, sessionFile } = createExamViewHarness(session);
    const reviewFile = Object.assign(new TFile(), {
      path: `reviews/${session.sessionId}.md`, extension: "md", stat: { ctime: 1, mtime: 1, size: 1 },
    });
    const header = `---\nexam: review\nformat: 1\nsession_id: ${session.sessionId}\ndate: 2026-12-17\n---\n`;
    const review = parseReview(
      `${header}\n## ${free.answerId}\n- points: 1\n\n### Transcription\nAngebot sinkt [?]\n\n### Feedback\nOk.\n`,
      reviewFile.path,
      session,
    );
    plugin.vaultService.findReviewForSession.mockResolvedValue({ file: reviewFile, review, errors: [] });

    await view.loadSessionByPath(sessionFile.path);
    const text = view.contentEl.textContent ?? "";
    expect(text).toContain("Your answer (handwritten)");
    expect(text).toContain("Read from your handwriting");
    expect(text).toContain("Angebot sinkt [?]");
    const buttons = Array.from(view.contentEl.querySelectorAll("button"), (b) => b.textContent);
    expect(buttons).toContain("Correct transcription");
    expect(buttons).toContain("Copy regrade prompt");
  });
});

describe("ExamView mid-session source quiz edit warnings", () => {
  it("shows a drift warning banner on resume and on submit when a source question changed", async () => {
    const originalQ1 = makeMcQuestion("mc-q-1", [0]);
    const originalQ2 = makeMcQuestion("mc-q-2", [1]);
    const session = makeKeylessSession(2);
    session.answers[0]!.sourceHash = computeQuestionHash(originalQ1);
    session.answers[1]!.sourceHash = computeQuestionHash(originalQ2);
    session.answers[0]!.selected = ["A"];

    const editedQ1 = makeMcQuestion("mc-q-1", [1]);
    const sources = new Map<string, Question>([
      ["mc-q-1", editedQ1],
      ["mc-q-2", originalQ2],
    ]);
    const { view } = createExamViewHarness(session, { sources });

    await view.loadSessionByPath("sessions/mc-only.md");

    const activeBanner = view.contentEl.querySelector(".mse-drift-banner");
    expect(activeBanner?.textContent).toContain("Source quiz edited mid-session.");
    expect(activeBanner?.textContent).toContain("Q1 (mc-q-1)");
    const cards = view.contentEl.querySelectorAll(".mse-question-card");
    expect(cards[0]?.textContent).toContain("Source edited");
    expect(cards[1]?.textContent).not.toContain("Source edited");

    await (view as unknown as ExamViewInternals).submitExam();

    expect(notices.some((n) => typeof n === "string" && n.includes("1 source question was edited"))).toBe(true);
    const summaryBanner = view.contentEl.querySelector(".mse-drift-banner");
    expect(summaryBanner?.textContent).toContain("Source quiz edited during this session.");
    expect(summaryBanner?.textContent).toContain("Q1 (mc-q-1)");
  });
});
