import { describe, expect, it } from "vitest";
import {
  type Answer,
  type AttemptOutcome,
  type NextActionModule,
  type Session,
  computePartCoverage,
  computeRecentActivity,
  computeWeakTopicTags,
  foldText,
  formatRelativeAge,
  parsePartDefinitions,
  partStems,
  pickNextBestAction,
} from "../src/formats";

function quiz(
  path: string,
  title: string,
  questions: Array<string | [string, string[]]>,
  opts: { tags?: string[]; source?: string | null; quizId?: string } = {},
) {
  return {
    quizId: opts.quizId ?? path.replace(/\.md$/, ""),
    title,
    path,
    tags: opts.tags ?? [],
    source: opts.source ?? null,
    questions: questions.map((q) =>
      typeof q === "string" ? { questionId: q, tags: [] } : { questionId: q[0], tags: q[1] },
    ),
  };
}

function outcomes(weak: string[], ok: string[] = []): Map<string, AttemptOutcome> {
  return new Map<string, AttemptOutcome>([
    ...weak.map((id) => [id, "weak"] as const),
    ...ok.map((id) => [id, "ok"] as const),
  ]);
}

describe("computeWeakTopicTags", () => {
  const sets = [
    quiz(
      "Wirtschaftsrecht/quizzes/hgb.md",
      "HGB",
      [
        ["q1", ["Handelsregister"]],
        ["q2", ["#prokura", "handelsregister"]],
        ["q3", ["prokura"]],
      ],
      { tags: ["Wirtschaftsrecht"] },
    ),
    quiz("Wirtschaftsrecht/quizzes/inso.md", "InsO", [["q4", ["insolvenz"]], "q5"], {
      tags: ["wirtschaftsrecht"],
    }),
  ];

  it("counts weak and struggling questions per tag and hides the module-wide tag", () => {
    const tags = computeWeakTopicTags(sets, outcomes(["q1", "q2", "q4"], ["q3"]), ["q2", "q3"]);
    expect(tags).toEqual([
      { tag: "handelsregister", total: 2, examWeak: 2, ankiStruggling: 1 },
      { tag: "prokura", total: 2, examWeak: 1, ankiStruggling: 2 },
      { tag: "insolvenz", total: 1, examWeak: 1, ankiStruggling: 0 },
    ]);
    expect(tags.map((t) => t.tag)).not.toContain("wirtschaftsrecht");
  });

  it("keeps a module-wide tag when it is the only one available", () => {
    const only = [quiz("M/quizzes/a.md", "A", ["a1", "a2"], { tags: ["Makro"] })];
    expect(computeWeakTopicTags(only, outcomes(["a1"]), [])).toEqual([
      { tag: "makro", total: 1, examWeak: 1, ankiStruggling: 0 },
    ]);
  });

  it("limits, breaks ties by exam weak count then name, and handles empty input", () => {
    const tags = computeWeakTopicTags(sets, outcomes(["q1", "q3", "q4"]), ["q2"], 2);
    // handelsregister: q1 (weak) + q2 (anki) = 2; prokura: q2 (anki) + q3 (weak) = 2 → tie on
    // total and exam weak (1 each) → alphabetical.
    expect(tags.map((t) => t.tag)).toEqual(["handelsregister", "prokura"]);
    expect(computeWeakTopicTags([], new Map(), [])).toEqual([]);
    expect(computeWeakTopicTags(sets, new Map(), [])).toEqual([]);
    expect(computeWeakTopicTags(sets, outcomes(["q1"]), [], 0)).toEqual([]);
  });

  it("counts a question shared by two sets once, with the union of its tags", () => {
    const shared = [
      quiz("M/quizzes/a.md", "A", [["x", ["alpha"]], ["y", ["gamma"]]]),
      quiz("M/quizzes/b.md", "B", [["x", ["beta"]]]),
    ];
    expect(computeWeakTopicTags(shared, outcomes(["x"]), ["x"], 5)).toEqual([
      { tag: "alpha", total: 1, examWeak: 1, ankiStruggling: 1 },
      { tag: "beta", total: 1, examWeak: 1, ankiStruggling: 1 },
    ]);
  });
});

function answer(answered: boolean): Answer {
  return {
    type: "mc",
    selected: answered ? ["A"] : [],
    answerText: null,
  } as unknown as Answer;
}

function session(
  at: string | null,
  answers: boolean[],
  status: Session["status"] = "submitted",
): Pick<Session, "status" | "submittedAt" | "startedAt" | "answers"> {
  return {
    status,
    submittedAt: at,
    startedAt: at ?? "2026-12-01T08:00:00Z",
    answers: answers.map(answer),
  };
}

describe("computeRecentActivity", () => {
  const now = new Date("2026-12-16T12:00:00Z");

  it("counts submitted sessions and answered questions in the window", () => {
    const activity = computeRecentActivity(
      [
        session("2026-12-16T09:00:00Z", [true, true, false]),
        session("2026-12-10T09:00:00Z", [true]),
        session("2026-12-09T11:00:00Z", [true, true]), // just outside 7 days
        session("2026-12-15T09:00:00Z", [true], "in_progress"),
        session("not a date", [true]),
      ],
      now,
    );
    expect(activity).toEqual({
      sessions: 2,
      answered: 3,
      windowDays: 7,
      lastAt: "2026-12-16T09:00:00Z",
    });
  });

  it("falls back to startedAt and reports the last session even outside the window", () => {
    const activity = computeRecentActivity([session(null, [true])], now, 3);
    expect(activity).toEqual({ sessions: 0, answered: 0, windowDays: 3, lastAt: "2026-12-01T08:00:00Z" });
    expect(computeRecentActivity([], now).lastAt).toBeNull();
  });
});

describe("formatRelativeAge", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  it("formats hours and days", () => {
    expect(formatRelativeAge("2026-12-16T11:30:00Z", now)).toBe("just now");
    expect(formatRelativeAge("2026-12-17T11:30:00Z", now)).toBe("just now");
    expect(formatRelativeAge("2026-12-16T10:00:00Z", now)).toBe("2h ago");
    expect(formatRelativeAge("2026-12-15T12:30:00Z", now)).toBe("23h ago");
    expect(formatRelativeAge("2026-12-15T12:00:00Z", now)).toBe("1d ago");
    expect(formatRelativeAge("2026-12-13T09:00:00Z", now)).toBe("3d ago");
    expect(formatRelativeAge(null, now)).toBeNull();
    expect(formatRelativeAge("soon", now)).toBeNull();
  });
});

function mod(
  name: string,
  opts: Partial<Omit<NextActionModule, "signal" | "readiness" | "examDate">> & {
    light?: NextActionModule["readiness"]["light"];
    score?: number | null;
    daysLeft?: number | null;
    notePath?: string | null;
    weak?: number;
    practiced?: number;
    total?: number;
    struggling?: number;
  } = {},
): NextActionModule {
  return {
    key: `folder:${name}`,
    name,
    examDate: { daysLeft: opts.daysLeft ?? null, notePath: opts.notePath ?? null },
    readiness: { light: opts.light ?? "yellow", score: opts.score === undefined ? 50 : opts.score },
    attention: opts.attention ?? false,
    signal: {
      practiced: opts.practiced ?? 5,
      total: opts.total ?? 10,
      ok: 0,
      weak: opts.weak ?? 0,
    },
    anki: opts.struggling === undefined ? null : { struggling: opts.struggling },
    setsCount: opts.setsCount ?? 2,
  };
}

describe("pickNextBestAction", () => {
  it("prefers attention modules, soonest exam first", () => {
    const action = pickNextBestAction([
      mod("Calm", { daysLeft: 40, score: 10 }),
      mod("Later", { daysLeft: 9, attention: true, weak: 2 }),
      mod("Sooner", { daysLeft: 3, attention: true, weak: 4, score: 54 }),
      mod("Undated", { weak: 20 }),
    ]);
    expect(action).toEqual({
      kind: "mistakes",
      moduleKey: "folder:Sooner",
      moduleName: "Sooner",
      cta: "Repeat mistakes (4)",
      reason: "Exam in 3d · 54% ready · 4 weak questions",
      count: 4,
      notePath: null,
    });
  });

  it("then non-green modules with an upcoming exam, then undated ones with issues", () => {
    expect(
      pickNextBestAction([
        mod("Undated", { weak: 20 }),
        mod("Far", { daysLeft: 60 }),
        mod("Nearer", { daysLeft: 30 }),
      ]),
    ).toMatchObject({ moduleName: "Nearer", reason: "Exam in 30d · 50% ready · 5 not practiced" });

    const undated = pickNextBestAction([
      mod("Few", { weak: 1, score: 20 }),
      mod("Many", { weak: 2, struggling: 3, score: 60 }),
      mod("Clean", { score: 5 }),
    ]);
    expect(undated).toMatchObject({ moduleName: "Many", kind: "mistakes" });

    const lowest = pickNextBestAction([mod("B", { score: 40 }), mod("A", { score: null, light: "none" })]);
    expect(lowest).toMatchObject({ moduleName: "A", kind: "unpracticed", reason: "not started · 5 not practiced" });
  });

  it("skips green modules and past exams", () => {
    const action = pickNextBestAction([
      mod("Done", { light: "green", score: 90, daysLeft: 2, weak: 3 }),
      mod("Over", { daysLeft: -5, weak: 9 }),
      mod("Todo", { practiced: 10, total: 10 }),
    ]);
    expect(action).toMatchObject({ moduleName: "Todo", kind: "mixed", cta: "Mixed exam", count: null });
  });

  it("chooses the action: exam note, mistakes, Anki struggles, new questions, mixed", () => {
    expect(
      pickNextBestAction([mod("New", { setsCount: 0, notePath: "New/Klausur.md", daysLeft: 0, attention: true, score: null, light: "none" })]),
    ).toEqual({
      kind: "open-exam-note",
      moduleKey: "folder:New",
      moduleName: "New",
      cta: "Open exam note",
      reason: "Exam today · not started · no sets yet",
      count: null,
      notePath: "New/Klausur.md",
    });
    expect(pickNextBestAction([mod("A", { struggling: 7, daysLeft: 1 })])).toMatchObject({
      kind: "anki-struggling",
      cta: "Drill Anki struggles (7)",
      reason: "Exam tomorrow · 50% ready · 7 struggling cards",
      count: 7,
    });
    expect(pickNextBestAction([mod("A", { practiced: 4, total: 10 })])).toMatchObject({
      kind: "unpracticed",
      cta: "Practice new questions",
      count: 6,
    });
  });

  it("ignores modules without sets or exam note", () => {
    expect(pickNextBestAction([mod("Empty", { setsCount: 0 })])).toBeNull();
  });

  it("reports on-track when every module with sets is green, null without modules", () => {
    expect(
      pickNextBestAction([
        mod("A", { light: "green", score: 90 }),
        mod("B", { light: "green", score: 80, daysLeft: 3 }),
      ]),
    ).toEqual({ kind: "on-track", reason: "All 2 modules are on track" });
    expect(pickNextBestAction([mod("Solo", { light: "green", score: 95 })])).toEqual({
      kind: "on-track",
      reason: "Solo is on track",
    });
    expect(pickNextBestAction([])).toBeNull();
  });
});

describe("parsePartDefinitions / partStems / foldText", () => {
  it("parses names and objects", () => {
    expect(parsePartDefinitions(["A", { name: "B", tags: ["#X"], weight: 2 }, null])).toEqual([
      { name: "A" },
      { name: "B", tags: ["x"], weight: 2 },
    ]);
    expect(parsePartDefinitions("A")).toEqual([]);
  });

  it("folds umlauts and drops short and stop words", () => {
    expect(foldText("Geld und Währung, Größe")).toBe("geld und waehrung, groesse");
    expect(partStems("Handels und Gesellschaftsrecht")).toEqual(["handels", "gesellschaftsrecht"]);
    expect(partStems("Geld und Währung")).toEqual(["waehrung"]);
    expect(partStems("Organisation und Projektmanagement")).toEqual(["organisation", "projektmanagement"]);
  });
});

describe("computePartCoverage", () => {
  const practiced = new Set(["h1", "h2", "g1"]);
  const latest = outcomes(["h2"], ["h1"]);

  it("uses content subfolders and leaves an uncovered part at 0 sets", () => {
    const parts = computePartCoverage({
      moduleFolder: "Wirtschaftsrecht",
      quizzes: [
        quiz("Wirtschaftsrecht/quizzes/hgb.md", "HGB Grundlagen", ["h1", "h2"], { tags: ["handelsrecht"] }),
        quiz("Wirtschaftsrecht/quizzes/gmbh.md", "GmbH und AG", ["g1", "g2"], {
          tags: ["Gesellschaftsrecht"],
        }),
        quiz("Wirtschaftsrecht/quizzes/misc.md", "Mixed bag", ["m1"]),
      ],
      practicedIds: practiced,
      latestOutcomes: latest,
      contentSubfolders: ["Handels und Gesellschaftsrecht", "Arbeits und Insolvenzrecht"],
    });
    expect(parts).toEqual([
      { name: "Handels und Gesellschaftsrecht", weight: null, setsCount: 2, total: 4, practiced: 3, weak: 1 },
      { name: "Arbeits und Insolvenzrecht", weight: null, setsCount: 0, total: 0, practiced: 0, weak: 0 },
    ]);
  });

  it("matches folded umlauts and title words (VWL 2)", () => {
    const parts = computePartCoverage({
      moduleFolder: "VWL 2",
      quizzes: [
        quiz("VWL 2/quizzes/makro.md", "Makroökonomik: IS-LM", ["v1"]),
        quiz("VWL 2/quizzes/geld.md", "Währungspolitik der EZB", ["v2"]),
        quiz("VWL 2/quizzes/inflation.md", "Inflation", ["v3"], { source: "Geld und Währung, Kapitel 3" }),
      ],
      practicedIds: new Set(),
      latestOutcomes: new Map(),
      contentSubfolders: ["Grundlagen Makro", "Geld und Währung"],
    });
    expect(parts.map((p) => [p.name, p.setsCount])).toEqual([
      ["Grundlagen Makro", 1],
      ["Geld und Währung", 2],
    ]);
  });

  it("prefers explicit exam note parts with weights, tags and folders", () => {
    const parts = computePartCoverage({
      moduleFolder: "Personal und Organisation",
      quizzes: [
        quiz("Personal und Organisation/quizzes/a.md", "Projektmanagement Basics", ["p1"], {
          tags: ["pw"],
        }),
        quiz("Personal und Organisation/Organisation/quizzes/b.md", "Strukturen", ["p2"]),
        quiz("Personal und Organisation/quizzes/c.md", "Organisation 1", ["p3"]),
      ],
      practicedIds: new Set(["p1"]),
      latestOutcomes: new Map(),
      examNoteParts: [
        { name: "Personalwirtschaft", tags: ["pw"], weight: 50 },
        { name: "Organisation und Projektmanagement", folder: "Organisation", weight: 50 },
      ],
      contentSubfolders: ["Ignored A", "Ignored B"],
    });
    // a.md: tag "pw" wins over the title word "Projektmanagement"; b.md: folder; c.md: title.
    expect(parts).toEqual([
      { name: "Personalwirtschaft", weight: 50, setsCount: 1, total: 1, practiced: 1, weak: 0 },
      { name: "Organisation und Projektmanagement", weight: 50, setsCount: 2, total: 2, practiced: 0, weak: 0 },
    ]);
  });

  it("uses subfolders of quizzes/ before content folders", () => {
    const parts = computePartCoverage({
      moduleFolder: "M",
      quizzes: [
        quiz("M/quizzes/Teil B/x.md", "X", ["x"]),
        quiz("M/quizzes/Teil A/y.md", "Y", ["y"]),
        quiz("M/quizzes/Teil A/z.md", "Z", ["z"]),
        quiz("M/quizzes/top.md", "Top", ["t"]),
      ],
      practicedIds: new Set(["y"]),
      latestOutcomes: new Map(),
      contentSubfolders: ["Other 1", "Other 2"],
    });
    expect(parts.map((p) => [p.name, p.setsCount, p.practiced])).toEqual([
      ["Teil A", 2, 1],
      ["Teil B", 1, 0],
    ]);
  });

  it("returns [] for single-part modules", () => {
    const base = {
      moduleFolder: "M",
      quizzes: [quiz("M/quizzes/a.md", "A", ["a"])],
      practicedIds: new Set<string>(),
      latestOutcomes: new Map<string, AttemptOutcome>(),
    };
    expect(computePartCoverage(base)).toEqual([]);
    expect(computePartCoverage({ ...base, contentSubfolders: ["Only"] })).toEqual([]);
    expect(computePartCoverage({ ...base, examNoteParts: [{ name: "Only" }] })).toEqual([]);
  });
});
