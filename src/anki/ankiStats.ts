/**
 * Pull review statistics of pushed cards from Anki (via AnkiConnect) and turn them into a
 * Markdown report (`<subject>/anki-stats.md`) that people, agents and the exam mixer can read
 * without Anki running. The classification and report code is pure.
 */

import type { AnkiConnectClient } from "./ankiConnect";
import { ANKI_BASE_TAG, ANKI_ID_TAG_PREFIX } from "./ankiFormat";

const CHUNK = 50;

export interface AnkiQuestionStats {
  readonly questionId: string;
  /** Tags on the note without the plugin's own `md-study-engine` and `mse-id:*` tags. */
  readonly tags: readonly string[];
  readonly cardIds: readonly number[];
  readonly deckName: string;
  readonly reps: number;
  readonly lapses: number;
  /** Shortest interval (days) across the note's cards, i.e. the least settled one. */
  readonly interval: number;
  /** Lowest ease factor (permille) above zero across cards, or 0 when none has one. */
  readonly factor: number;
  readonly type: number;
  readonly queue: number;
  readonly againCount: number;
  readonly hardCount: number;
  readonly goodCount: number;
  readonly easyCount: number;
  readonly totalReviews: number;
  readonly avgTimeMs: number;
  /** Epoch ms of the latest review, or null if never reviewed. */
  readonly lastReviewAt: number | null;
}

export interface AnkiStatsFetchResult {
  readonly statsByQuestionId: Map<string, AnkiQuestionStats>;
  /** `null` when sync was not requested. */
  readonly synced: boolean | null;
  readonly syncError: string | null;
}

interface NoteInfoLite {
  readonly noteId?: number;
  readonly tags?: readonly string[];
  readonly cards?: readonly number[];
}

interface CardInfoLite {
  readonly cardId?: number;
  readonly deckName?: string;
  readonly reps?: number;
  readonly lapses?: number;
  readonly interval?: number;
  readonly factor?: number;
  readonly type?: number;
  readonly queue?: number;
}

interface ReviewLite {
  readonly id?: number;
  readonly ease?: number;
  readonly time?: number;
}

interface CardStats {
  readonly cardId: number;
  readonly deckName: string;
  readonly reps: number;
  readonly lapses: number;
  readonly interval: number;
  readonly factor: number;
  readonly type: number;
  readonly queue: number;
  again: number;
  hard: number;
  good: number;
  easy: number;
  reviews: number;
  timeMs: number;
  lastReviewAt: number | null;
}

function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isObject<T extends object>(value: unknown): value is T {
  return typeof value === "object" && value !== null;
}

export async function fetchAnkiCardStats(
  client: AnkiConnectClient,
  options: { syncFirst: boolean },
): Promise<AnkiStatsFetchResult> {
  let synced: boolean | null = null;
  let syncError: string | null = null;
  if (options.syncFirst) {
    try {
      await client.invoke("sync");
      synced = true;
    } catch (err: unknown) {
      synced = false;
      syncError = errorMessage(err);
    }
  }

  const noteIds = await client.invoke<number[]>("findNotes", { query: `tag:${ANKI_BASE_TAG}` });

  // Notes → question ID, user tags, card IDs.
  const notes: Array<{ questionId: string; tags: string[]; cardIds: number[] }> = [];
  for (const chunk of chunked(noteIds, CHUNK)) {
    const infos = await client.invoke<unknown[]>("notesInfo", { notes: chunk });
    for (const info of infos) {
      if (!isObject<NoteInfoLite>(info) || !Array.isArray(info.tags)) continue;
      const tags: string[] = info.tags.map(String);
      const idTag = tags.find((t) => t.toLowerCase().startsWith(ANKI_ID_TAG_PREFIX));
      if (!idTag) continue;
      notes.push({
        questionId: idTag.slice(ANKI_ID_TAG_PREFIX.length),
        tags: tags.filter(
          (t) =>
            t.toLowerCase() !== ANKI_BASE_TAG && !t.toLowerCase().startsWith(ANKI_ID_TAG_PREFIX),
        ),
        cardIds: Array.isArray(info.cards) ? info.cards.map(Number) : [],
      });
    }
  }

  // Cards → scheduling state.
  const allCardIds = [...new Set(notes.flatMap((n) => n.cardIds))];
  const cards = new Map<number, CardStats>();
  for (const chunk of chunked(allCardIds, CHUNK)) {
    const infos = await client.invoke<unknown[]>("cardsInfo", { cards: chunk });
    for (const info of infos) {
      if (!isObject<CardInfoLite>(info) || typeof info.cardId !== "number") continue;
      cards.set(info.cardId, {
        cardId: info.cardId,
        deckName: info.deckName ?? "",
        reps: info.reps ?? 0,
        lapses: info.lapses ?? 0,
        interval: info.interval ?? 0,
        factor: info.factor ?? 0,
        type: info.type ?? 0,
        queue: info.queue ?? 0,
        again: 0,
        hard: 0,
        good: 0,
        easy: 0,
        reviews: 0,
        timeMs: 0,
        lastReviewAt: null,
      });
    }
  }

  // Review log (optional: older AnkiConnect versions lack it).
  for (const chunk of chunked([...cards.keys()], CHUNK)) {
    let log: unknown;
    try {
      log = await client.invoke<unknown>("getReviewsOfCards", { cards: chunk });
    } catch {
      continue;
    }
    if (!isObject<Record<string, unknown>>(log)) continue;
    for (const [cardId, reviews] of Object.entries(log)) {
      const card = cards.get(Number(cardId));
      if (!card || !Array.isArray(reviews)) continue;
      for (const review of reviews as unknown[]) {
        if (!isObject<ReviewLite>(review)) continue;
        card.reviews++;
        card.timeMs += review.time ?? 0;
        if (review.ease === 1) card.again++;
        else if (review.ease === 2) card.hard++;
        else if (review.ease === 3) card.good++;
        else if (review.ease === 4) card.easy++;
        if (typeof review.id === "number" && (card.lastReviewAt ?? 0) < review.id) {
          card.lastReviewAt = review.id;
        }
      }
    }
  }

  // Per question: sum counts, keep the worst scheduling values.
  const statsByQuestionId = new Map<string, AnkiQuestionStats>();
  for (const note of notes) {
    const own = note.cardIds.flatMap((id) => cards.get(id) ?? []);
    if (own.length === 0) continue;
    const reviews = own.reduce((n, c) => n + c.reviews, 0);
    const factors = own.map((c) => c.factor).filter((f) => f > 0);
    const previous = statsByQuestionId.get(note.questionId);
    if (previous) continue; // first note wins if a question was duplicated by hand
    const last = own.reduce<number | null>(
      (m, c) => (c.lastReviewAt !== null && (m === null || c.lastReviewAt > m) ? c.lastReviewAt : m),
      null,
    );
    statsByQuestionId.set(note.questionId, {
      questionId: note.questionId,
      tags: note.tags,
      cardIds: own.map((c) => c.cardId),
      deckName: own[0]!.deckName,
      reps: own.reduce((n, c) => n + c.reps, 0),
      lapses: own.reduce((n, c) => n + c.lapses, 0),
      interval: Math.min(...own.map((c) => c.interval)),
      factor: factors.length > 0 ? Math.min(...factors) : 0,
      type: Math.min(...own.map((c) => c.type)),
      queue: Math.min(...own.map((c) => c.queue)),
      againCount: own.reduce((n, c) => n + c.again, 0),
      hardCount: own.reduce((n, c) => n + c.hard, 0),
      goodCount: own.reduce((n, c) => n + c.good, 0),
      easyCount: own.reduce((n, c) => n + c.easy, 0),
      totalReviews: reviews,
      avgTimeMs: reviews > 0 ? own.reduce((n, c) => n + c.timeMs, 0) / reviews : 0,
      lastReviewAt: last,
    });
  }

  return { statsByQuestionId, synced, syncError };
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

export type AnkiCardClass = "unseen" | "struggling" | "learning" | "strong";

type StatsLike = Pick<
  AnkiQuestionStats,
  "reps" | "lapses" | "interval" | "factor" | "againCount" | "hardCount" | "totalReviews"
>;

function hardRatio(s: StatsLike): number {
  return s.totalReviews > 0 ? (s.againCount + s.hardCount) / s.totalReviews : 0;
}

function isStruggling(s: StatsLike): boolean {
  return (
    s.lapses >= 1 ||
    s.againCount >= 1 ||
    (s.reps >= 2 && s.totalReviews > 0 && hardRatio(s) >= 0.4) ||
    (s.reps >= 2 && s.interval <= 3) ||
    (s.factor > 0 && s.factor < 2100)
  );
}

export function classifyAnkiStats(s: StatsLike): AnkiCardClass {
  if (s.reps === 0) return "unseen";
  if (isStruggling(s)) return "struggling";
  return s.interval >= 14 ? "strong" : "learning";
}

/** Higher means worse; used to sort struggling cards worst-first. */
export function struggleScore(s: StatsLike): number {
  const lowInterval = s.reps >= 2 ? Math.max(0, 14 - s.interval) : 0;
  const lowFactor = s.factor > 0 ? Math.max(0, 2500 - s.factor) / 50 : 0;
  return s.lapses * 10 + s.againCount * 3 + hardRatio(s) * 20 + lowInterval + lowFactor;
}

export interface AnkiTagSummary {
  readonly tag: string;
  readonly total: number;
  readonly struggling: number;
  readonly unseen: number;
  readonly totalLapses: number;
  /** Share (0–1) of reviews answered Again or Hard. */
  readonly againHardRate: number;
  readonly avgTimeMs: number;
}

export function summarizeTags(stats: Iterable<AnkiQuestionStats>): AnkiTagSummary[] {
  const acc = new Map<
    string,
    { total: number; struggling: number; unseen: number; lapses: number; ah: number; reviews: number; timeMs: number }
  >();
  for (const s of stats) {
    const cls = classifyAnkiStats(s);
    for (const tag of new Set(s.tags)) {
      const a = acc.get(tag) ?? { total: 0, struggling: 0, unseen: 0, lapses: 0, ah: 0, reviews: 0, timeMs: 0 };
      a.total++;
      if (cls === "struggling") a.struggling++;
      if (cls === "unseen") a.unseen++;
      a.lapses += s.lapses;
      a.ah += s.againCount + s.hardCount;
      a.reviews += s.totalReviews;
      a.timeMs += s.avgTimeMs * s.totalReviews;
      acc.set(tag, a);
    }
  }
  return [...acc.entries()]
    .map(([tag, a]) => ({
      tag,
      total: a.total,
      struggling: a.struggling,
      unseen: a.unseen,
      totalLapses: a.lapses,
      againHardRate: a.reviews > 0 ? a.ah / a.reviews : 0,
      avgTimeMs: a.reviews > 0 ? a.timeMs / a.reviews : 0,
    }))
    .sort(
      (a, b) =>
        b.struggling - a.struggling ||
        b.againHardRate - a.againHardRate ||
        a.tag.localeCompare(b.tag),
    );
}

/** Struggling questions, worst first (ties by question ID). */
export function rankStruggling(stats: Iterable<AnkiQuestionStats>): AnkiQuestionStats[] {
  return [...stats]
    .filter((s) => classifyAnkiStats(s) === "struggling")
    .sort((a, b) => struggleScore(b) - struggleScore(a) || a.questionId.localeCompare(b.questionId));
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export interface AnkiReportQuestionInfo {
  readonly quizTitle: string;
  readonly questionMd: string;
}

export interface AnkiStatsReportInput {
  readonly subjectLabel: string;
  readonly stats: ReadonlyMap<string, AnkiQuestionStats>;
  /** Source info per question ID; missing entries are shown as "Unknown set". */
  readonly questions?: ReadonlyMap<string, AnkiReportQuestionInfo>;
  readonly now: Date;
  readonly synced?: boolean | null;
  readonly syncError?: string | null;
}

export const ANKI_STATS_KIND = "anki-stats";
const UNKNOWN_SET = "Unknown set";

function yamlString(value: string): string {
  return JSON.stringify(value);
}

function idList(ids: readonly string[]): string {
  return `[${ids.map((id) => JSON.stringify(id)).join(", ")}]`;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function snippet(markdown: string, max = 80): string {
  const line = markdown.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function percent(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

function seconds(ms: number): string {
  return ms > 0 ? `${(ms / 1000).toFixed(1)} s` : "–";
}

export function renderAnkiStatsReport(input: AnkiStatsReportInput): string {
  const all = [...input.stats.values()];
  const ranked = rankStruggling(all);
  const unseen = all
    .filter((s) => classifyAnkiStats(s) === "unseen")
    .sort((a, b) => a.questionId.localeCompare(b.questionId));
  const count = (cls: AnkiCardClass): number =>
    all.filter((s) => classifyAnkiStats(s) === cls).length;
  const quizOf = (id: string): string => input.questions?.get(id)?.quizTitle ?? UNKNOWN_SET;

  const lines: string[] = [
    "---",
    "generated_by: mockdown-exams",
    `kind: ${ANKI_STATS_KIND}`,
    `updated_at: ${input.now.toISOString()}`,
    `subject: ${yamlString(input.subjectLabel)}`,
    `cards_total: ${all.length}`,
    `cards_struggling: ${ranked.length}`,
    `cards_learning: ${count("learning")}`,
    `cards_strong: ${count("strong")}`,
    `cards_unseen: ${unseen.length}`,
    `struggling_ids: ${idList(ranked.map((s) => s.questionId))}`,
    `unseen_ids: ${idList(unseen.map((s) => s.questionId))}`,
    "---",
    "",
    `# Anki stats: ${input.subjectLabel}`,
    "",
    `${all.length} cards tracked: ${ranked.length} struggling, ${count("learning")} learning, ${count("strong")} strong, ${unseen.length} unseen.`,
    "Generated by Mockdown Exams from Anki review data; it is overwritten on every pull.",
  ];
  if (input.synced === true) lines.push("", "Anki was synced before reading these numbers.");
  if (input.syncError) {
    lines.push("", `> Sync failed (${input.syncError}); the numbers come from the local Anki collection.`);
  }

  lines.push("", "## Weakest topics", "");
  const tags = summarizeTags(all).filter((t) => t.struggling > 0 || t.totalLapses > 0);
  if (tags.length === 0) {
    lines.push("No weak topics yet.");
  } else {
    lines.push("| Tag | Cards | Struggling | Lapses | Again/Hard | Avg time |", "|---|---|---|---|---|---|");
    for (const t of tags) {
      lines.push(
        `| ${cell(t.tag)} | ${t.total} | ${t.struggling} | ${t.totalLapses} | ${percent(t.againHardRate)} | ${seconds(t.avgTimeMs)} |`,
      );
    }
  }

  lines.push("", "## Struggling questions", "");
  if (ranked.length === 0) {
    lines.push("None.");
  } else {
    lines.push(
      "| question_id | Quiz | Lapses | Again/Hard | Interval | Avg time | Tags | Question |",
      "|---|---|---|---|---|---|---|---|",
    );
    for (const s of ranked) {
      const q = input.questions?.get(s.questionId);
      lines.push(
        `| ${cell(s.questionId)} | ${cell(quizOf(s.questionId))} | ${s.lapses} | ${percent(hardRatio(s))} | ${s.interval} d | ${seconds(s.avgTimeMs)} | ${cell(s.tags.join(", "))} | ${q ? cell(snippet(q.questionMd)) : ""} |`,
      );
    }
  }

  lines.push("", "## Unseen questions", "");
  if (unseen.length === 0) {
    lines.push("None.");
  } else {
    const byQuiz = new Map<string, string[]>();
    for (const s of unseen) {
      const title = quizOf(s.questionId);
      byQuiz.set(title, [...(byQuiz.get(title) ?? []), s.questionId]);
    }
    for (const [title, ids] of [...byQuiz.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`- **${title}** (${ids.length}): ${ids.join(", ")}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function frontmatterOf(markdown: string): string[] | null {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") return null;
  const end = lines.indexOf("---", 1);
  return end === -1 ? null : lines.slice(1, end);
}

/** Question IDs from `struggling_ids` of an `anki-stats` note, worst first; empty otherwise. */
export function parseAnkiStatsStrugglingIds(markdown: string): Set<string> {
  const fm = frontmatterOf(markdown);
  if (!fm) return new Set();
  if (!fm.some((l) => /^kind:\s*["']?anki-stats["']?\s*$/.test(l.trim()))) return new Set();
  const line = fm.find((l) => l.startsWith("struggling_ids:"));
  if (!line) return new Set();
  const raw = line.slice("struggling_ids:".length).trim();
  if (!raw.startsWith("[") || !raw.endsWith("]")) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
  } catch {
    const inner = raw.slice(1, -1);
    return new Set(
      inner
        .split(",")
        .map((v) => v.trim().replace(/^["']|["']$/g, ""))
        .filter((v) => v !== ""),
    );
  }
}
