import { describe, expect, it } from "vitest";
import {
  type Answer,
  type Review,
  type ReviewEntry,
  type Session,
  classifyAttempt,
  collectLatestOutcomes,
  collectWeakQuestionIds,
} from "../src/formats";

function answer(partial: Partial<Answer> & Pick<Answer, "answerId" | "questionId" | "type">): Answer {
  return {
    questionCopyMd: "Q?",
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
    solutionMd: null,
    rubricMd: null,
    ...partial,
  };
}

function session(id: string, submittedAt: string, answers: Answer[]): Session {
  return {
    sessionId: id,
    quizId: "q",
    quizTitle: "Q",
    mode: "exam",
    status: "submitted",
    startedAt: submittedAt,
    answers,
    submittedAt,
    timeMin: null,
    overtimeS: null,
    durationS: null,
    appVersion: "test",
    formatVersion: 1,
    reported: [],
    path: null,
  };
}

function review(sessionId: string, points: Record<string, number | null>): Review {
  const entries: Record<string, ReviewEntry> = {};
  for (const [answerId, p] of Object.entries(points)) {
    entries[answerId] = { answerId, points: p, errorTypes: [], feedbackMd: "", line: null };
  }
  return {
    sessionId,
    date: "2026-12-15",
    reviewedBy: null,
    formatVersion: 1,
    overallMd: null,
    overallPointsText: null,
    entries,
    recommendations: [],
    questionCorrections: [],
    newErrorTypes: [],
    notices: [],
    path: null,
  };
}

describe("classifyAttempt", () => {
  it("treats wrong or guessed MC answers as weak", () => {
    const base = { answerId: "s#1", questionId: "a", type: "mc" as const };
    expect(classifyAttempt(answer({ ...base, result: "correct" }), null)).toBe("ok");
    expect(classifyAttempt(answer({ ...base, result: "incorrect" }), null)).toBe("weak");
    expect(classifyAttempt(answer({ ...base, result: "correct", guessed: true }), null)).toBe(
      "weak",
    );
    expect(classifyAttempt(answer({ ...base, result: null }), null)).toBeNull();
  });

  it("counts blank exam cards as weak but ignores skipped practice cards", () => {
    const card = answer({ answerId: "s#1", questionId: "a", type: "card", answerText: " " });
    expect(classifyAttempt(card, null, "exam")).toBe("weak");
    expect(classifyAttempt(card, null, "practice")).toBeNull();
  });

  it("uses review points for free and card answers", () => {
    const a = answer({ answerId: "s#2", questionId: "b", type: "free", maxPoints: 3 });
    expect(classifyAttempt(a, null)).toBeNull();
    expect(classifyAttempt(a, review("s", { "s#2": null }))).toBeNull();
    expect(classifyAttempt(a, review("s", { "s#2": 2 }))).toBe("weak");
    expect(classifyAttempt(a, review("s", { "s#2": 3 }))).toBe("ok");
  });
});

describe("collectWeakQuestionIds", () => {
  it("lets the latest graded attempt decide", () => {
    const older = session("s1", "2026-12-01T10:00:00", [
      answer({ answerId: "s1#1", questionId: "a", type: "mc", result: "incorrect" }),
      answer({ answerId: "s1#2", questionId: "b", type: "mc", result: "correct" }),
      answer({ answerId: "s1#3", questionId: "c", type: "card", answerText: "Response" }),
    ]);
    const newer = session("s2", "2026-12-10T10:00:00", [
      answer({ answerId: "s2#1", questionId: "a", type: "mc", result: "correct" }),
      answer({ answerId: "s2#2", questionId: "b", type: "mc", result: "incorrect" }),
      // Ungraded open answer does not override the older graded one
      answer({ answerId: "s2#3", questionId: "c", type: "card", answerText: "Response" }),
    ]);
    const weak = collectWeakQuestionIds([
      { session: newer, review: null },
      { session: older, review: review("s1", { "s1#3": 0 }) },
    ]);
    expect([...weak].sort()).toEqual(["b", "c"]);
  });

  it("ignores in-progress sessions", () => {
    const running = {
      ...session("s3", "2026-12-12T10:00:00", [
        answer({ answerId: "s3#1", questionId: "x", type: "mc", result: "incorrect" }),
      ]),
      status: "in_progress" as const,
    };
    expect(collectWeakQuestionIds([{ session: running, review: null }]).size).toBe(0);
  });
});

describe("collectLatestOutcomes", () => {
  const older = session("s1", "2026-12-01T10:00:00", [
    answer({ answerId: "s1#1", questionId: "a", type: "mc", result: "incorrect" }),
    answer({ answerId: "s1#2", questionId: "b", type: "mc", result: "correct" }),
    answer({ answerId: "s1#3", questionId: "c", type: "free", maxPoints: 2 }),
    answer({ answerId: "s1#4", questionId: "d", type: "card", answerText: "Response" }),
  ]);
  const newer = session("s2", "2026-12-10T10:00:00", [
    answer({ answerId: "s2#1", questionId: "a", type: "mc", result: "correct" }),
    answer({ answerId: "s2#2", questionId: "b", type: "mc", result: "correct", guessed: true }),
    answer({ answerId: "s2#3", questionId: "c", type: "free", maxPoints: 2 }),
  ]);
  const history = [
    { session: newer, review: review("s2", { "s2#3": null }) },
    { session: older, review: review("s1", { "s1#3": 2 }) },
  ];

  it("keeps the latest graded outcome per question and skips ungraded ones", () => {
    const outcomes = collectLatestOutcomes(history);
    expect(Object.fromEntries(outcomes)).toEqual({ a: "ok", b: "weak", c: "ok" });
    expect(outcomes.has("d")).toBe(false);
  });

  it("agrees with collectWeakQuestionIds", () => {
    const weakFromOutcomes = [...collectLatestOutcomes(history)]
      .filter(([, outcome]) => outcome === "weak")
      .map(([id]) => id)
      .sort();
    expect([...collectWeakQuestionIds(history)].sort()).toEqual(weakFromOutcomes);
  });

  it("ignores in-progress sessions", () => {
    const running = { ...newer, status: "in_progress" as const };
    expect(collectLatestOutcomes([{ session: running, review: null }]).size).toBe(0);
  });
});
