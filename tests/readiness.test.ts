import { describe, expect, it } from "vitest";
import {
  type AnkiSnapshot,
  type AttemptOutcome,
  type ExamSignal,
  computeReadiness,
  describeReadiness,
  examSignalFor,
  formatReadinessPill,
  isAnkiStale,
  needsAttention,
  readinessLabel,
} from "../src/formats";

const NOW = new Date("2026-12-16T12:00:00Z");

function exam(partial: Partial<ExamSignal>): ExamSignal {
  return { practiced: 0, total: 0, ok: 0, weak: 0, ...partial };
}

function anki(partial: Partial<AnkiSnapshot>): AnkiSnapshot {
  return {
    total: 0,
    strong: 0,
    learning: 0,
    struggling: 0,
    unseen: 0,
    updatedAt: "2026-12-15T10:00:00.000Z",
    ...partial,
  };
}

describe("examSignalFor", () => {
  it("counts coverage and latest outcomes within the subject only", () => {
    const outcomes = new Map<string, AttemptOutcome>([
      ["a", "ok"],
      ["b", "weak"],
      ["other", "weak"],
    ]);
    expect(examSignalFor(["a", "b", "c", "c"], new Set(["a", "b", "other"]), outcomes)).toEqual({
      practiced: 2,
      total: 3,
      ok: 1,
      weak: 1,
    });
  });
});

describe("computeReadiness", () => {
  it("is 'none' without any signal", () => {
    const r = computeReadiness(null, null, NOW);
    expect(r).toMatchObject({ light: "none", score: null, exam: null, anki: null, chips: [] });
    expect(r.weights).toEqual({ exam: 0, anki: 0 });
    expect(computeReadiness(exam({ total: 40 }), anki({ total: 0 }), NOW).light).toBe("none");
  });

  it("matches the worked example: 18/79 practiced, 78 % correct → yellow", () => {
    // 14 ok / 4 weak → raw 77.8 %, smoothed 15/20 = 0.75; E = 100·(0.4·18/79 + 0.6·0.75) ≈ 54.1
    const r = computeReadiness(exam({ practiced: 18, total: 79, ok: 14, weak: 4 }), null, NOW);
    expect(r.score).toBe(54);
    expect(r.light).toBe("yellow");
    expect(r.capReason).toBeNull();
    expect(r.weights).toEqual({ exam: 1, anki: 0 });
    expect(r.exam?.accuracy).toBeCloseTo(14 / 18);
    expect(r.exam?.smoothedAccuracy).toBeCloseTo(0.75);
    expect(r.chips).toEqual([{ kind: "exam", text: "Exam: 78% correct · 18/79 practiced · 4 weak" }]);
  });

  it("smooths tiny samples instead of trusting 1/1", () => {
    const r = computeReadiness(exam({ practiced: 1, total: 1, ok: 1 }), null, NOW);
    // a = 2/3; E = 100·(0.4 + 0.4) = 80, coverage 100 %
    expect(r.exam?.smoothedAccuracy).toBeCloseTo(2 / 3);
    expect(r.score).toBe(80);
    expect(r.light).toBe("green");
  });

  it("uses a neutral accuracy while nothing is graded yet", () => {
    const r = computeReadiness(exam({ practiced: 10, total: 20 }), null, NOW);
    // a = 0.5; E = 100·(0.4·0.5 + 0.6·0.5) = 50
    expect(r.score).toBe(50);
    expect(r.exam?.accuracy).toBeNull();
    expect(r.chips[0]?.text).toBe("Exam: 10/20 practiced");
  });

  it("goes green with high accuracy and enough coverage", () => {
    const r = computeReadiness(exam({ practiced: 60, total: 79, ok: 55, weak: 5 }), null, NOW);
    expect(r.light).toBe("green");
    expect(r.score).toBeGreaterThanOrEqual(75);
  });

  it("caps a high score at yellow when coverage is under 50 %", () => {
    // 35/79 practiced, all correct: E = 100·(0.4·35/79 + 0.6·36/37) ≈ 76.1
    const r = computeReadiness(exam({ practiced: 35, total: 79, ok: 35 }), null, NOW);
    expect(r.score).toBeGreaterThanOrEqual(75);
    expect(r.light).toBe("yellow");
    expect(r.capReason).toBe("low-coverage");
    expect(describeReadiness(r)).toContain("capped: under 50% of questions practiced");
  });

  it("goes red only with enough evidence", () => {
    const strong = computeReadiness(exam({ practiced: 10, total: 80, ok: 1, weak: 9 }), null, NOW);
    expect(strong.score).toBeLessThan(45);
    expect(strong.light).toBe("red");

    const thin = computeReadiness(exam({ practiced: 1, total: 80, weak: 1 }), null, NOW);
    expect(thin.score).toBeLessThan(45);
    expect(thin.light).toBe("yellow");
    expect(thin.capReason).toBe("low-evidence");
  });

  it("scores Anki-only subjects from card classes", () => {
    // (45 + 0.6·20 + 0.2·12 + 0) / 85 = 59.4 / 85 ≈ 69.9
    const r = computeReadiness(null, anki({ total: 85, strong: 45, learning: 20, struggling: 12, unseen: 8 }), NOW);
    expect(r.score).toBe(70);
    expect(r.light).toBe("yellow");
    expect(r.weights).toEqual({ exam: 0, anki: 1 });
    expect(r.chips).toEqual([
      { kind: "anki", text: "Anki: 45 strong · 20 learning · 12 struggling · 8 unseen" },
    ]);
  });

  it("needs no unseen gate for Anki-only green: A ≥ 75 implies ≤ 25 % unseen", () => {
    const green = computeReadiness(null, anki({ total: 100, strong: 76, unseen: 24 }), NOW);
    expect(green.score).toBe(76);
    expect(green.light).toBe("green");
    expect(green.capReason).toBeNull();

    const yellow = computeReadiness(null, anki({ total: 100, strong: 74, unseen: 26 }), NOW);
    expect(yellow.score).toBe(74);
    expect(yellow.light).toBe("yellow");
    expect(yellow.capReason).toBeNull();
  });

  it("requires seen Anki cards for red", () => {
    const thin = computeReadiness(null, anki({ total: 50, struggling: 4, unseen: 46 }), NOW);
    expect(thin.score).toBeLessThan(45);
    expect(thin.light).toBe("yellow");
    expect(thin.capReason).toBe("low-evidence");

    const real = computeReadiness(null, anki({ total: 50, struggling: 15, unseen: 35 }), NOW);
    expect(real.light).toBe("red");
  });

  it("weights both signals 60/40", () => {
    const e = exam({ practiced: 60, total: 80, ok: 50, weak: 10 });
    const a = anki({ total: 100, strong: 50, learning: 50 });
    const both = computeReadiness(e, a, NOW);
    const onlyExam = computeReadiness(e, null, NOW);
    const onlyAnki = computeReadiness(null, a, NOW);
    expect(both.weights).toEqual({ exam: 0.6, anki: 0.4 });
    expect(both.score).toBe(
      Math.round(0.6 * (onlyExam.exam?.score ?? 0) + 0.4 * (onlyAnki.anki?.score ?? 0)),
    );
    expect(both.chips.map((c) => c.kind)).toEqual(["exam", "anki"]);
    expect(describeReadiness(both)).toMatch(/exam \d+ × 60% \+ Anki \d+ × 40%/);
  });

  it("applies the coverage gate when both signals exist", () => {
    const r = computeReadiness(
      exam({ practiced: 10, total: 80, ok: 10 }),
      anki({ total: 100, strong: 100 }),
      NOW,
    );
    expect(r.score).toBeGreaterThanOrEqual(75);
    expect(r.light).toBe("yellow");
    expect(r.capReason).toBe("low-coverage");
  });

  it("flags stale Anki reports without changing the score", () => {
    const fresh = computeReadiness(null, anki({ total: 10, strong: 5, learning: 5 }), NOW);
    const stale = computeReadiness(
      null,
      anki({ total: 10, strong: 5, learning: 5, updatedAt: "2026-11-01T10:00:00.000Z" }),
      NOW,
    );
    expect(stale.score).toBe(fresh.score);
    expect(stale.anki?.stale).toBe(true);
    expect(stale.chips[0]?.text).toBe("Anki: 5 strong · 5 learning · stale");
  });

  it("never lets the exam date change the light", () => {
    const r = computeReadiness(exam({ practiced: 75, total: 79, ok: 70, weak: 2 }), null, NOW);
    expect(r.light).toBe("green");
    expect(needsAttention(r, "today")).toBe(false);
    expect(needsAttention(r, "urgent")).toBe(false);
  });
});

describe("needsAttention", () => {
  it("flags non-green subjects with an exam within two weeks", () => {
    for (const light of ["yellow", "red", "none"] as const) {
      expect(needsAttention({ light }, "soon")).toBe(true);
      expect(needsAttention({ light }, "urgent")).toBe(true);
      expect(needsAttention({ light }, "today")).toBe(true);
      expect(needsAttention({ light }, "calm")).toBe(false);
      expect(needsAttention({ light }, "past")).toBe(false);
      expect(needsAttention({ light }, "unset")).toBe(false);
    }
  });
});

describe("labels", () => {
  it("formats the pill and light labels", () => {
    expect(formatReadinessPill({ light: "none", score: null })).toBe("Not started");
    expect(formatReadinessPill({ light: "yellow", score: 54 })).toBe("54%");
    expect(readinessLabel("green")).toBe("On track");
    expect(readinessLabel("red")).toBe("At risk");
  });
});

describe("isAnkiStale", () => {
  it("is stale after 14 days and tolerant of missing or bad timestamps", () => {
    expect(isAnkiStale("2026-12-03T12:00:00Z", NOW)).toBe(false);
    expect(isAnkiStale("2026-12-01T11:00:00Z", NOW)).toBe(true);
    expect(isAnkiStale(null, NOW)).toBe(false);
    expect(isAnkiStale("soon", NOW)).toBe(false);
  });
});
