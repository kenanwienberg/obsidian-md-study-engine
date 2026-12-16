import { describe, expect, it } from "vitest";
import { AnkiConnectClient } from "../src/anki/ankiConnect";
import {
  type AnkiQuestionStats,
  classifyAnkiStats,
  fetchAnkiCardStats,
  parseAnkiStatsStrugglingIds,
  rankStruggling,
  renderAnkiStatsReport,
  struggleScore,
  summarizeTags,
} from "../src/anki/ankiStats";

type Handler = (params: Record<string, unknown>) => unknown;

function client(handlers: Record<string, Handler>, calls: Array<{ action: string; params: Record<string, unknown> }> = []) {
  return new AnkiConnectClient("http://x", (_url, body) => {
    const { action, params } = JSON.parse(body) as { action: string; params: Record<string, unknown> };
    calls.push({ action, params });
    try {
      const handler = handlers[action];
      if (!handler) throw new Error(`no handler ${action}`);
      return Promise.resolve({ result: handler(params), error: null });
    } catch (e) {
      return Promise.resolve({ result: null, error: (e as Error).message });
    }
  });
}

const note = (noteId: number, qid: string, cards: number[], tags: string[] = []) => ({
  noteId,
  tags: ["md-study-engine", `mse-id:${qid}`, ...tags],
  cards,
});
const card = (cardId: number, extra: Record<string, unknown> = {}) => ({
  cardId,
  deckName: "D",
  reps: 3,
  lapses: 0,
  interval: 30,
  factor: 2500,
  type: 2,
  queue: 2,
  ...extra,
});

describe("fetchAnkiCardStats", () => {
  it("syncs first, breaks down reviews and aggregates cards per question", async () => {
    const calls: Array<{ action: string; params: Record<string, unknown> }> = [];
    const c = client(
      {
        sync: () => null,
        findNotes: (p) => {
          expect(p["query"]).toBe("tag:md-study-engine");
          return [1, 2];
        },
        notesInfo: () => [note(1, "Q1", [10, 11], ["topic::a"]), note(2, "Q2", [20])],
        cardsInfo: () => [
          card(10, { lapses: 1, interval: 5, factor: 2300, reps: 4 }),
          card(11, { lapses: 2, interval: 2, factor: 2000, reps: 2 }),
          card(20, { reps: 0, interval: 0, factor: 0, type: 0, queue: 0 }),
        ],
        getReviewsOfCards: () => ({
          "10": [
            { id: 1000, ease: 1, time: 4000 },
            { id: 3000, ease: 3, time: 2000 },
          ],
          "11": [{ id: 2000, ease: 2, time: 6000 }],
          "20": [],
        }),
      },
      calls,
    );
    const r = await fetchAnkiCardStats(c, { syncFirst: true });
    expect(calls[0]!.action).toBe("sync");
    expect(r).toMatchObject({ synced: true, syncError: null });
    const q1 = r.statsByQuestionId.get("Q1")!;
    expect(q1.tags).toEqual(["topic::a"]);
    expect(q1).toMatchObject({
      lapses: 3,
      reps: 6,
      interval: 2,
      factor: 2000,
      againCount: 1,
      hardCount: 1,
      goodCount: 1,
      easyCount: 0,
      totalReviews: 3,
      lastReviewAt: 3000,
    });
    expect(q1.avgTimeMs).toBeCloseTo(4000);
    expect(r.statsByQuestionId.get("Q2")).toMatchObject({ reps: 0, totalReviews: 0, lastReviewAt: null });
  });

  it("survives sync failure and does not sync when not requested", async () => {
    const handlers: Record<string, Handler> = {
      sync: () => {
        throw new Error("login");
      },
      findNotes: () => [],
    };
    const failed = await fetchAnkiCardStats(client(handlers), { syncFirst: true });
    expect(failed.synced).toBe(false);
    expect(failed.syncError).toContain("login");
    const calls: Array<{ action: string; params: Record<string, unknown> }> = [];
    const skipped = await fetchAnkiCardStats(client(handlers, calls), { syncFirst: false });
    expect(skipped).toMatchObject({ synced: null, syncError: null });
    expect(calls.map((x) => x.action)).not.toContain("sync");
  });

  it("looks notes and cards up in chunks of 50", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => i + 1);
    const calls: Array<{ action: string; params: Record<string, unknown> }> = [];
    const c = client(
      {
        findNotes: () => ids,
        notesInfo: (p) => (p["notes"] as number[]).map((id) => note(id, `Q${id}`, [id + 1000])),
        cardsInfo: (p) => (p["cards"] as number[]).map((id) => card(id)),
        getReviewsOfCards: () => ({}),
      },
      calls,
    );
    const r = await fetchAnkiCardStats(c, { syncFirst: false });
    expect(r.statsByQuestionId.size).toBe(120);
    expect(calls.filter((x) => x.action === "notesInfo")).toHaveLength(3);
    expect(calls.filter((x) => x.action === "cardsInfo")).toHaveLength(3);
  });

  it("falls back to card counters when getReviewsOfCards fails", async () => {
    const c = client({
      findNotes: () => [1],
      notesInfo: () => [note(1, "Q1", [10])],
      cardsInfo: () => [card(10, { lapses: 1 })],
      getReviewsOfCards: () => {
        throw new Error("unsupported action");
      },
    });
    const r = await fetchAnkiCardStats(c, { syncFirst: false });
    expect(r.statsByQuestionId.get("Q1")).toMatchObject({ lapses: 1, totalReviews: 0, againCount: 0, avgTimeMs: 0 });
  });
});

function s(extra: Partial<AnkiQuestionStats> = {}): AnkiQuestionStats {
  return {
    questionId: "Q",
    tags: [],
    cardIds: [1],
    deckName: "D",
    reps: 5,
    lapses: 0,
    interval: 30,
    factor: 2500,
    type: 2,
    queue: 2,
    againCount: 0,
    hardCount: 0,
    goodCount: 5,
    easyCount: 0,
    totalReviews: 5,
    avgTimeMs: 3000,
    lastReviewAt: 1,
    ...extra,
  };
}

describe("classification", () => {
  it("classifies cards", () => {
    expect(classifyAnkiStats(s({ reps: 0 }))).toBe("unseen");
    expect(classifyAnkiStats(s({ lapses: 1 }))).toBe("struggling");
    expect(classifyAnkiStats(s({ againCount: 1 }))).toBe("struggling");
    expect(classifyAnkiStats(s({ hardCount: 2, totalReviews: 5 }))).toBe("struggling");
    expect(classifyAnkiStats(s({ reps: 2, interval: 3 }))).toBe("struggling");
    expect(classifyAnkiStats(s({ factor: 2000 }))).toBe("struggling");
    expect(classifyAnkiStats(s({ reps: 1, interval: 1, factor: 0, totalReviews: 1 }))).toBe("learning");
    expect(classifyAnkiStats(s({ interval: 10 }))).toBe("learning");
    expect(classifyAnkiStats(s({ interval: 14 }))).toBe("strong");
  });

  it("orders struggling cards worst first", () => {
    const mild = s({ questionId: "mild", lapses: 1 });
    const bad = s({ questionId: "bad", lapses: 4, againCount: 6, interval: 1 });
    const mid = s({ questionId: "mid", lapses: 2, againCount: 2 });
    expect(struggleScore(bad)).toBeGreaterThan(struggleScore(mid));
    expect(struggleScore(mid)).toBeGreaterThan(struggleScore(mild));
    expect(rankStruggling([mild, bad, mid, s({ questionId: "ok" })]).map((x) => x.questionId)).toEqual([
      "bad",
      "mid",
      "mild",
    ]);
  });

  it("aggregates tags", () => {
    const tags = summarizeTags([
      s({ questionId: "1", tags: ["a", "b"], lapses: 2, againCount: 2, totalReviews: 4, avgTimeMs: 2000 }),
      s({ questionId: "2", tags: ["a"], reps: 0, totalReviews: 0, goodCount: 0 }),
      s({ questionId: "3", tags: ["b"] }),
    ]);
    expect(tags[0]).toMatchObject({ tag: "a", total: 2, struggling: 1, unseen: 1, totalLapses: 2 });
    expect(tags[0]!.againHardRate).toBeCloseTo(0.5);
    expect(tags[0]!.avgTimeMs).toBeCloseTo(2000);
    expect(tags[1]).toMatchObject({ tag: "b", total: 2, struggling: 1 });
  });
});

describe("report", () => {
  const stats = new Map(
    [
      s({ questionId: "web-1", tags: ["topic::xss"], lapses: 3, againCount: 3, totalReviews: 6 }),
      s({ questionId: "web-2", tags: ["topic::csrf"], lapses: 1 }),
      s({ questionId: "web-3", reps: 0 }),
      s({ questionId: "web-4" }),
    ].map((x) => [x.questionId, x]),
  );
  const questions = new Map([
    ["web-1", { quizTitle: "Web | Security", questionMd: "What does\nthe **flag** do?" }],
    ["web-3", { quizTitle: "Web | Security", questionMd: "Unseen" }],
  ]);

  it("renders frontmatter without exam key and round-trips struggling ids", () => {
    const md = renderAnkiStatsReport({
      subjectLabel: "Security",
      stats,
      questions,
      now: new Date("2026-12-16T10:00:00Z"),
      synced: false,
      syncError: "login",
    });
    const fm = md.split("---")[1]!;
    expect(fm).not.toMatch(/^exam:/m);
    expect(fm).toContain("generated_by: mockdown-exams");
    expect(fm).toContain("kind: anki-stats");
    expect(fm).toContain("updated_at: 2026-12-16T10:00:00.000Z");
    expect(fm).toContain("cards_total: 4");
    expect(fm).toContain("cards_struggling: 2");
    expect(fm).toContain("cards_unseen: 1");
    expect(fm).toContain('unseen_ids: ["web-3"]');
    expect(md).toContain("Sync failed (login)");
    expect(md).toContain("## Weakest topics");
    expect(md).toContain("## Struggling questions");
    expect(md).toContain("## Unseen questions");
    expect(md).toContain("What does the **flag** do?");
    expect(md).toContain("Web \\| Security");
    expect([...parseAnkiStatsStrugglingIds(md)]).toEqual(["web-1", "web-2"]);
  });

  it("returns an empty set for other notes", () => {
    expect(parseAnkiStatsStrugglingIds("# nothing").size).toBe(0);
    expect(parseAnkiStatsStrugglingIds('---\nexam: quiz\nstruggling_ids: ["a"]\n---\n').size).toBe(0);
    expect(parseAnkiStatsStrugglingIds("---\nkind: anki-stats\n---\n").size).toBe(0);
  });
});
