import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Answer,
  type FormatError,
  type Question,
  type Quiz,
  type Review,
  type Session,
  computeQuestionHash,
  parseReview,
} from "../src/formats";
import {
  ExamController,
  type ExamControllerStore,
  type ExamFileRef,
} from "../src/views/ExamController";
import { ExamClock } from "../src/views/examClock";

function makeFile(path: string, mtime = 1, size = 100): ExamFileRef {
  const name = path.split("/").pop() ?? path;
  const basename = name.endsWith(".md") ? name.slice(0, -3) : name;
  return { path, basename, stat: { mtime, size } };
}

function makeMcQuestion(questionId: string, correctIdx: number[] = [0]): Question {
  return {
    questionId,
    quizId: "demo",
    type: "mc",
    questionMd: `Prompt for ${questionId}`,
    title: null,
    tags: ["topic-a"],
    points: 2,
    reference: null,
    options: [
      { text: "Option A", correct: correctIdx.includes(0) },
      { text: "Option B", correct: correctIdx.includes(1) },
      { text: "Option C", correct: correctIdx.includes(2) },
    ],
    solutionMd: null,
    rubricMd: null,
    explanationMd: null,
    shuffle: false,
    line: null,
  };
}

function makeFreeQuestion(questionId: string): Question {
  return {
    questionId,
    quizId: "demo",
    type: "free",
    questionMd: `Explain ${questionId}`,
    title: null,
    tags: ["topic-b"],
    points: 4,
    reference: null,
    options: [],
    solutionMd: "Model solution",
    rubricMd: "- 2 pts: idea\n- 2 pts: detail",
    explanationMd: null,
    shuffle: false,
    line: null,
  };
}

function makeSession(status: Session["status"] = "in_progress"): Session {
  const answers: Answer[] = [
    {
      answerId: "2026-12-25_1800_demo#001",
      questionId: "demo-001",
      type: "mc",
      questionCopyMd: "Prompt for demo-001\n\nA. Option A\nB. Option B\nC. Option C",
      tags: ["topic-a"],
      maxPoints: 2,
      reference: null,
      durationS: null,
      answerText: null,
      selected: [],
      correct: status === "submitted" ? ["A"] : [],
      result: status === "submitted" ? "incorrect" : null,
      selfRating: null,
      guessed: false,
      solutionMd: null,
      rubricMd: null,
    },
    {
      answerId: "2026-12-25_1800_demo#002",
      questionId: "demo-002",
      type: "free",
      questionCopyMd: "Explain demo-002",
      tags: ["topic-b"],
      maxPoints: 4,
      reference: null,
      durationS: null,
      answerText: null,
      selected: [],
      correct: [],
      result: null,
      selfRating: null,
      guessed: false,
      solutionMd: status === "submitted" ? "Model solution" : null,
      rubricMd: status === "submitted" ? "- 2 pts: idea\n- 2 pts: detail" : null,
    },
  ];
  return {
    sessionId: "2026-12-25_1800_demo",
    quizId: "demo",
    quizTitle: "Demo Exam",
    mode: "exam",
    status,
    startedAt: "2026-12-25T18:00:00+01:00",
    submittedAt: status === "submitted" ? "2026-12-25T18:10:00+01:00" : null,
    timeMin: 10,
    overtimeS: null,
    durationS: 120,
    appVersion: "0.4.0",
    formatVersion: 1,
    answers,
    reported: [],
    path: "sessions/demo.md",
  };
}

function createHarness(opts: {
  session?: Session | null;
  sessionErrors?: FormatError[];
  quiz?: Quiz | null;
  sources?: Map<string, Question>;
  reviewLookup?: { file: ExamFileRef; review: Review | null; errors: FormatError[] } | null;
  saveImpl?: ExamControllerStore["saveSessionFile"];
  nowMs?: () => number;
} = {}) {
  const sessionFile = makeFile("sessions/demo.md");
  const quizFile = makeFile("quizzes/demo.md");
  const files = new Map<string, ExamFileRef>([[sessionFile.path, sessionFile]]);
  if (opts.quiz) {
    files.set(quizFile.path, quizFile);
  }

  const statuses: string[] = [];
  const notices: string[] = [];
  const recoveries: Array<{ file: ExamFileRef; session: Session }> = [];
  let layoutDirtyCount = 0;

  const defaultSources =
    opts.sources ??
    new Map<string, Question>([
      ["demo-001", makeMcQuestion("demo-001", [0])],
      ["demo-002", makeFreeQuestion("demo-002")],
    ]);

  const saveSessionFile = vi.fn<ExamControllerStore["saveSessionFile"]>(
    opts.saveImpl ?? (async (_file, _session) => ({ saved: true, content: "saved-v1" })),
  );
  const findReviewForSession = vi.fn<ExamControllerStore["findReviewForSession"]>(
    async () => opts.reviewLookup ?? null,
  );

  const store: ExamControllerStore<ExamFileRef> = {
    getFileByPath: (path) => files.get(path) ?? null,
    loadSessionFile: vi.fn(async () => ({
      session: opts.session === undefined ? makeSession() : opts.session,
      errors: opts.sessionErrors ?? [],
      content: "initial-content",
    })),
    loadQuizFile: vi.fn(async () => ({
      quiz: opts.quiz ?? null,
      errors: [],
    })),
    findSessionSources: vi.fn(async () => ({
      quizFile: opts.quiz ? quizFile : null,
      quiz: opts.quiz ?? null,
      questionsById: defaultSources,
    })),
    findReviewForSession,
    saveSessionFile,
  };

  let now = 1000;
  const clock = new ExamClock(0, opts.nowMs ?? (() => now));
  let nextTimerId = 1;
  const pendingTimers = new Map<number, { fn: () => void; ms: number }>();
  const controller = new ExamController(
    store,
    {
      getAutosaveDelayMs: () => 250,
      onSaveStatusChange: (s) => statuses.push(s),
      onNotice: (m) => notices.push(m),
      onUnsavedRecovery: (file, session) => recoveries.push({ file, session }),
      onLayoutDirty: () => {
        layoutDirtyCount++;
      },
    },
    {
      clock,
      timers: {
        setTimeout: (fn, ms) => {
          const id = nextTimerId++;
          pendingTimers.set(id, { fn, ms });
          return id;
        },
        clearTimeout: (id) => {
          pendingTimers.delete(id);
        },
      },
    },
  );

  return {
    controller,
    store,
    sessionFile,
    quizFile,
    statuses,
    notices,
    recoveries,
    saveSessionFile,
    findReviewForSession,
    pendingTimers,
    flushPendingTimers: async () => {
      const fns = Array.from(pendingTimers.values()).map((entry) => entry.fn);
      pendingTimers.clear();
      for (const fn of fns) {
        fn();
      }
      await Promise.resolve();
      await Promise.resolve();
    },
    getLayoutDirtyCount: () => layoutDirtyCount,
    advanceClockSeconds: (s: number) => {
      now += s * 1000;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ExamController (DOM-free state transitions)", () => {
  it("reports errors cleanly when session file is missing or unparseable", async () => {
    const h1 = createHarness();
    expect(await h1.controller.loadSessionByPath("sessions/missing.md")).toEqual({
      ok: false,
      error: "Session file not found: sessions/missing.md",
    });

    const h2 = createHarness({
      session: null,
      sessionErrors: [{ message: "Bad frontmatter", path: "sessions/demo.md", line: 2, questionId: null }],
    });
    expect(await h2.controller.loadSessionByPath("sessions/demo.md")).toEqual({
      ok: false,
      error: "Could not parse session file (sessions/demo.md): Bad frontmatter",
    });
  });

  it("tracks answer edits, progress, reports, and debounced autosave", async () => {
    const session = makeSession("in_progress");
    const h = createHarness({ session });
    expect(await h.controller.loadSessionByPath("sessions/demo.md")).toEqual({ ok: true });

    expect(h.controller.getDisplayText()).toBe("Exam: Demo Exam");
    expect(h.controller.getProgress().answered).toBe(0);
    expect(h.controller.isDirty).toBe(false);

    h.controller.setMcSelection(session.answers[0]!, ["C", "A"]);
    expect(session.answers[0]!.selected).toEqual(["A", "C"]);
    expect(h.controller.isDirty).toBe(true);
    expect(h.statuses.at(-1)).toBe("Unsaved…");

    h.controller.setMcGuessed(session.answers[0]!, true);
    expect(session.answers[0]!.guessed).toBe(true);

    h.controller.setTextAnswer(session.answers[1]!, "  ");
    expect(session.answers[1]!.answerText).toBeNull();
    h.controller.setTextAnswer(session.answers[1]!, "My answer");
    expect(session.answers[1]!.answerText).toBe("My answer");

    h.controller.upsertReport("demo-001", "unclear", "ambiguous option");
    expect(h.controller.findReport("demo-001")).toEqual({
      questionId: "demo-001",
      reason: "unclear",
      comment: "ambiguous option",
    });
    expect(h.controller.getProgress()).toEqual({
      answered: 2,
      total: 2,
      percent: 100,
      reportedIds: new Set(["demo-001"]),
    });

    // Clearing comment removes the report
    h.controller.upsertReport("demo-001", "unclear", "   ");
    expect(h.controller.findReport("demo-001")).toBeUndefined();

    // Debounced autosave coalesces to one pending timer and fires after 250ms
    expect(h.saveSessionFile).not.toHaveBeenCalled();
    expect(h.pendingTimers.size).toBe(1);
    expect(Array.from(h.pendingTimers.values())[0]?.ms).toBe(250);
    await h.flushPendingTimers();
    expect(h.saveSessionFile).toHaveBeenCalledTimes(1);
    expect(h.saveSessionFile.mock.calls[0]?.[2]).toEqual({
      expectedContent: "initial-content",
      force: false,
    });
    expect(h.controller.isDirty).toBe(false);
    expect(h.statuses.at(-1)).toBe("Saved");
  });

  it("handles external-edit conflicts without overwriting and recovers on manual force save", async () => {
    const session = makeSession("in_progress");
    const h = createHarness({
      session,
      saveImpl: async (_file, _s, opts) =>
        opts?.force ? { saved: true, content: "forced-v2" } : { saved: false, content: "external-v1" },
    });
    await h.controller.loadSessionByPath("sessions/demo.md");

    h.controller.setTextAnswer(session.answers[1]!, "Draft");
    expect(await h.controller.flushSave("auto")).toBe(false);
    expect(h.controller.isDirty).toBe(true);
    expect(h.statuses.at(-1)).toBe("Not saved: note changed elsewhere");
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain("not autosaved");

    // Second conflicted autosave does not spam the notice
    expect(await h.controller.flushSave("auto")).toBe(false);
    expect(h.notices).toHaveLength(1);

    // Explicit manual save forces overwrite and clears conflict state
    expect(await h.controller.flushSave("manual")).toBe(true);
    expect(h.controller.isDirty).toBe(false);
    expect(h.statuses.at(-1)).toBe("Saved");
    expect(h.notices).toContain("Exam progress saved to vault.");
  });

  it("serializes concurrent saves through writeChain", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    let callCount = 0;

    const session = makeSession("in_progress");
    const h = createHarness({
      session,
      saveImpl: async (_file, s) => {
        const idx = ++callCount;
        order.push(`start-${idx}:${s.answers[1]!.answerText}`);
        if (idx === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
        order.push(`end-${idx}`);
        return { saved: true, content: `v${idx}` };
      },
    });
    await h.controller.loadSessionByPath("sessions/demo.md");

    h.controller.setTextAnswer(session.answers[1]!, "first");
    const p1 = h.controller.flushSave("auto");
    h.controller.setTextAnswer(session.answers[1]!, "second");
    const p2 = h.controller.flushSave("auto");

    await Promise.resolve();
    expect(order).toEqual(["start-1:second"]);
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(order).toEqual(["start-1:second", "end-1", "start-2:second", "end-2"]);
  });

  it("rolls back submission state if saving the submitted note fails", async () => {
    const session = makeSession("in_progress");
    session.answers[0]!.selected = ["A"];
    const h = createHarness({
      session,
      saveImpl: async () => {
        throw new Error("Disk full");
      },
    });
    await h.controller.loadSessionByPath("sessions/demo.md");

    const res = await h.controller.submitExam();
    expect(res).toEqual({ submitted: false, ungradable: [], drifted: [] });
    expect(h.controller.session?.status).toBe("in_progress");
    expect(h.controller.session?.submittedAt).toBeNull();
    expect(h.controller.session?.answers[0]!.correct).toEqual([]);
    expect(h.controller.session?.answers[0]!.result).toBeNull();
    expect(h.controller.isDirty).toBe(true);
    expect(h.notices.some((n) => n.includes("could not be saved"))).toBe(true);
  });

  it("submits, applies answer key + grades MC, and records overtime", async () => {
    const session = makeSession("in_progress");
    session.answers[0]!.selected = ["A"];
    const h = createHarness({ session });
    await h.controller.loadSessionByPath("sessions/demo.md");

    // Starting duration is 120s, timeMin is 10 (600s); advance 500s -> 620s (20s overtime)
    h.controller.startClock();
    h.advanceClockSeconds(500);
    const summary = h.controller.getSubmitSummary();
    expect(summary).toEqual({
      totalCount: 2,
      answeredCount: 1,
      unansweredNumbers: [2],
      elapsedSeconds: 620,
      overtimeSeconds: 20,
      handwrittenPdfName: null,
    });

    const res = await h.controller.submitExam();
    expect(res).toEqual({ submitted: true, ungradable: [], drifted: [] });
    expect(h.controller.session?.status).toBe("submitted");
    expect(h.controller.session?.durationS).toBe(620);
    expect(h.controller.session?.overtimeS).toBe(20);
    expect(h.controller.session?.answers[0]!.correct).toEqual(["A"]);
    expect(h.controller.session?.answers[0]!.result).toBe("correct");
    expect(h.controller.session?.answers[1]!.solutionMd).toBe("Model solution");
    expect(h.controller.getDisplayText()).toBe("Results: Demo Exam");
  });

  it("follows renamed session files and preserves knownContent for conflict detection", async () => {
    const session = makeSession("in_progress");
    const h = createHarness({ session });
    await h.controller.loadSessionByPath("sessions/demo.md");

    const renamed = makeFile("archive/demo-renamed.md");
    expect(h.controller.handleFileRename(renamed, "sessions/demo.md")).toBe(true);
    expect(h.controller.isShowingSession("archive/demo-renamed.md")).toBe(true);
    expect(h.controller.getViewState().sessionPath).toBe("archive/demo-renamed.md");
    expect(h.getLayoutDirtyCount()).toBe(1);

    h.controller.setTextAnswer(session.answers[1]!, "after rename");
    await h.controller.flushSave("auto");
    expect(h.saveSessionFile.mock.calls[0]?.[0]).toBe(renamed);
    expect(h.saveSessionFile.mock.calls[0]?.[2]?.expectedContent).toBe("initial-content");
  });

  it("refreshes reviews only when version key changes or parse errors exist", async () => {
    const session = makeSession("submitted");
    const revFile = makeFile("reviews/2026-12-25_1800_demo.md", 10, 200);
    const md = `---\nexam: review\nformat: 1\nsession_id: ${session.sessionId}\ndate: 2026-12-25\n---\n`;
    const h = createHarness({
      session,
      reviewLookup: { file: revFile, review: parseReview(md, revFile.path, session), errors: [] },
    });
    await h.controller.loadSessionByPath("sessions/demo.md");

    // Unchanged stat -> returns false
    expect(await h.controller.refreshReview()).toBe(false);

    // In-place stat update -> returns true
    revFile.stat.mtime = 20;
    expect(await h.controller.refreshReview()).toBe(true);
  });

  it("triggers recovery on close when conflicted and discards cleanly when aborted", async () => {
    const session = makeSession("in_progress");
    const h = createHarness({
      session,
      saveImpl: async () => ({ saved: false, content: "changed" }),
    });
    await h.controller.loadSessionByPath("sessions/demo.md");
    h.controller.setTextAnswer(session.answers[1]!, "unsaved");

    await h.controller.flushOnClose();
    expect(h.recoveries).toHaveLength(1);
    expect(h.recoveries[0]?.file).toBe(h.sessionFile);

    await h.controller.discardWithoutSaving();
    expect(h.controller.session).toBeNull();
    expect(h.controller.isDirty).toBe(false);
  });

  it("detects mid-session source quiz edits on resume and on submit after live edits", async () => {
    const q1 = makeMcQuestion("demo-001", [0]);
    const q2 = makeFreeQuestion("demo-002");
    const session = makeSession("in_progress");
    session.answers[0]!.sourceHash = computeQuestionHash(q1);
    session.answers[1]!.sourceHash = computeQuestionHash(q2);
    session.answers[0]!.selected = ["A"];

    // Resume after q1's answer key was edited in the source quiz
    const editedQ1 = makeMcQuestion("demo-001", [1]);
    const liveSources = new Map<string, Question>([
      ["demo-001", editedQ1],
      ["demo-002", q2],
    ]);
    const h = createHarness({ session, sources: liveSources });
    await h.controller.loadSessionByPath("sessions/demo.md");

    expect(h.controller.driftedQuestions).toEqual([
      { questionId: "demo-001", answerId: session.answers[0]!.answerId, questionNumber: 1 },
    ]);

    // While the exam tab stays open, q2's rubric is ALSO edited before submit
    liveSources.set("demo-002", { ...q2, rubricMd: "- 4 pts: revised rubric" });
    const res = await h.controller.submitExam();
    expect(res.submitted).toBe(true);
    expect(res.drifted).toEqual([
      { questionId: "demo-001", answerId: session.answers[0]!.answerId, questionNumber: 1 },
      { questionId: "demo-002", answerId: session.answers[1]!.answerId, questionNumber: 2 },
    ]);
    expect(h.controller.driftedQuestions).toEqual(res.drifted);
    expect(
      h.notices.some(
        (n) =>
          n.includes("2 source questions were edited while this session was in progress") &&
          n.includes("Q1 (demo-001)") &&
          n.includes("Q2 (demo-002)"),
      ),
    ).toBe(true);
  });
});
