/**
 * Exam readiness per subject: a transparent 0–100 score and a traffic light ("Ampel").
 *
 * Mock exam signal (once something was practiced or graded):
 *   coverage c = practiced / total
 *   accuracy a = (ok + 1) / (graded + 2)        (Laplace-smoothed; 0.5 without graded answers)
 *   E = 100 · (0.4·c + 0.6·a)
 * Anki signal (once `anki-stats.md` tracks cards):
 *   A = 100 · (1.0·strong + 0.6·learning + 0.2·struggling + 0·unseen) / total
 * Combined: both → 0.6·E + 0.4·A; one → that one; neither → no score ("none").
 *
 * Light (on the rounded score):
 *   ≥ 75 → green, unless mock exams cover < 50 % of the questions (then capped at yellow).
 *          Anki-only scores need no extra gate: unseen cards weigh 0, so A ≥ 75 already implies
 *          at most 25 % unseen.
 *   < 45 → red, but only with enough evidence (≥ 5 graded questions or ≥ 10 seen Anki cards);
 *          otherwise yellow.
 *   else → yellow.
 *
 * The exam date never changes the light: closeness is shown by the countdown and the separate
 * `needsAttention` flag, so a well-prepared student is not shown red the day before the exam.
 */

import type { CountdownState } from "./examDates";
import type { AttemptOutcome } from "./mistakes";

export type ReadinessLight = "green" | "yellow" | "red" | "none";
export type ReadinessCapReason = "low-coverage" | "low-evidence";

export const READINESS_GREEN_MIN = 75;
export const READINESS_RED_BELOW = 45;
export const EXAM_SIGNAL_WEIGHTS = { coverage: 0.4, accuracy: 0.6 } as const;
export const ANKI_CLASS_WEIGHTS = { strong: 1, learning: 0.6, struggling: 0.2, unseen: 0 } as const;
export const COMBINED_WEIGHTS = { exam: 0.6, anki: 0.4 } as const;
/** Green needs at least this share of the subject's questions practiced. */
export const GREEN_MIN_COVERAGE = 0.5;
/** Red needs at least this many graded questions … */
export const RED_MIN_GRADED = 5;
/** … or at least this many seen Anki cards. */
export const RED_MIN_SEEN_CARDS = 10;
/** An Anki report older than this is flagged as stale (it does not change the score). */
export const ANKI_STALE_DAYS = 14;

const MS_PER_DAY = 86_400_000;

/** Mock exam counts for one subject. */
export interface ExamSignal {
  /** Questions of the subject answered in at least one submitted session. */
  readonly practiced: number;
  /** Questions in the subject's (non-archived) sets. */
  readonly total: number;
  /** Questions whose latest graded attempt was ok / weak. */
  readonly ok: number;
  readonly weak: number;
}

/** Card counts from a subject's `anki-stats.md` frontmatter. */
export interface AnkiSnapshot {
  readonly total: number;
  readonly strong: number;
  readonly learning: number;
  readonly struggling: number;
  readonly unseen: number;
  /** `updated_at` as written by the report (ISO timestamp), if any. */
  readonly updatedAt: string | null;
  /** Vault path of the report note. */
  readonly path?: string;
  /** Question IDs listed as struggling (`struggling_ids`), when the report has the list. */
  readonly strugglingIds?: readonly string[];
}

export interface ExamBreakdown {
  /** 0–100 (unrounded). */
  readonly score: number;
  /** practiced / total, 0–1. */
  readonly coverage: number;
  /** Raw share of ok among graded questions, 0–1 (null without graded answers). */
  readonly accuracy: number | null;
  /** Smoothed accuracy used in the score. */
  readonly smoothedAccuracy: number;
  readonly graded: number;
  readonly signal: ExamSignal;
}

export interface AnkiBreakdown {
  /** 0–100 (unrounded). */
  readonly score: number;
  /** Share of cards reviewed at least once, 0–1. */
  readonly seenShare: number;
  readonly strugglingShare: number;
  readonly unseenShare: number;
  readonly stale: boolean;
  readonly snapshot: AnkiSnapshot;
}

export interface ReadinessChip {
  readonly kind: "exam" | "anki";
  readonly text: string;
}

export interface Readiness {
  readonly light: ReadinessLight;
  /** Rounded 0–100, or null without any signal. */
  readonly score: number | null;
  readonly exam: ExamBreakdown | null;
  readonly anki: AnkiBreakdown | null;
  readonly weights: { readonly exam: number; readonly anki: number };
  /** Why the light is yellow although the score alone would say green/red. */
  readonly capReason: ReadinessCapReason | null;
  readonly chips: readonly ReadinessChip[];
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function count(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Exam signal for one subject from its question IDs, the practiced set
 * (`collectPracticedQuestionIds`) and the latest outcomes (`collectLatestOutcomes`).
 */
export function examSignalFor(
  questionIds: Iterable<string>,
  practiced: ReadonlySet<string>,
  outcomes: ReadonlyMap<string, AttemptOutcome>,
): ExamSignal {
  let total = 0;
  let done = 0;
  let ok = 0;
  let weak = 0;
  for (const id of new Set(questionIds)) {
    total += 1;
    if (practiced.has(id)) done += 1;
    const outcome = outcomes.get(id);
    if (outcome === "ok") ok += 1;
    else if (outcome === "weak") weak += 1;
  }
  return { practiced: done, total, ok, weak };
}

export function computeExamBreakdown(signal: ExamSignal | null): ExamBreakdown | null {
  if (!signal) return null;
  const ok = count(signal.ok);
  const weak = count(signal.weak);
  const practiced = count(signal.practiced);
  const total = count(signal.total);
  const graded = ok + weak;
  if (practiced === 0 && graded === 0) return null;
  const coverage = total > 0 ? clamp01(practiced / total) : 0;
  const smoothedAccuracy = (ok + 1) / (graded + 2);
  const score =
    100 *
    (EXAM_SIGNAL_WEIGHTS.coverage * coverage + EXAM_SIGNAL_WEIGHTS.accuracy * smoothedAccuracy);
  return {
    score,
    coverage,
    accuracy: graded > 0 ? ok / graded : null,
    smoothedAccuracy,
    graded,
    signal,
  };
}

export function isAnkiStale(updatedAt: string | null, now: Date): boolean {
  if (!updatedAt) return false;
  const at = Date.parse(updatedAt);
  if (Number.isNaN(at)) return false;
  return now.getTime() - at > ANKI_STALE_DAYS * MS_PER_DAY;
}

export function computeAnkiBreakdown(
  snapshot: AnkiSnapshot | null,
  now: Date,
): AnkiBreakdown | null {
  if (!snapshot) return null;
  const strong = count(snapshot.strong);
  const learning = count(snapshot.learning);
  const struggling = count(snapshot.struggling);
  const unseen = count(snapshot.unseen);
  const total = Math.max(count(snapshot.total), strong + learning + struggling + unseen);
  if (total === 0) return null;
  const mastery =
    (ANKI_CLASS_WEIGHTS.strong * strong +
      ANKI_CLASS_WEIGHTS.learning * learning +
      ANKI_CLASS_WEIGHTS.struggling * struggling +
      ANKI_CLASS_WEIGHTS.unseen * unseen) /
    total;
  return {
    score: 100 * clamp01(mastery),
    seenShare: clamp01((total - unseen) / total),
    strugglingShare: clamp01(struggling / total),
    unseenShare: clamp01(unseen / total),
    stale: isAnkiStale(snapshot.updatedAt, now),
    snapshot,
  };
}

function percent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** "Exam: 78% correct · 18/79 practiced · 4 weak". */
export function formatExamChip(exam: ExamBreakdown): string {
  const parts: string[] = [];
  if (exam.accuracy !== null) parts.push(`${percent(exam.accuracy)} correct`);
  parts.push(`${count(exam.signal.practiced)}/${count(exam.signal.total)} practiced`);
  const weak = count(exam.signal.weak);
  if (weak > 0) parts.push(`${weak} weak`);
  return `Exam: ${parts.join(" · ")}`;
}

/** "Anki: 45 strong · 20 learning · 12 struggling · 8 unseen" (zero counts are left out). */
export function formatAnkiChip(anki: AnkiBreakdown): string {
  const s = anki.snapshot;
  const parts: string[] = [];
  const add = (n: number, label: string): void => {
    if (count(n) > 0) parts.push(`${count(n)} ${label}`);
  };
  add(s.strong, "strong");
  add(s.learning, "learning");
  add(s.struggling, "struggling");
  add(s.unseen, "unseen");
  if (parts.length === 0) parts.push(`${count(s.total)} cards`);
  if (anki.stale) parts.push("stale");
  return `Anki: ${parts.join(" · ")}`;
}

export function computeReadiness(
  examSignal: ExamSignal | null,
  ankiSnapshot: AnkiSnapshot | null,
  now: Date,
): Readiness {
  const exam = computeExamBreakdown(examSignal);
  const anki = computeAnkiBreakdown(ankiSnapshot, now);
  const chips: ReadinessChip[] = [];
  if (exam) chips.push({ kind: "exam", text: formatExamChip(exam) });
  if (anki) chips.push({ kind: "anki", text: formatAnkiChip(anki) });

  const weights =
    exam && anki
      ? { exam: COMBINED_WEIGHTS.exam, anki: COMBINED_WEIGHTS.anki }
      : exam
        ? { exam: 1, anki: 0 }
        : anki
          ? { exam: 0, anki: 1 }
          : { exam: 0, anki: 0 };

  if (!exam && !anki) {
    return { light: "none", score: null, exam, anki, weights, capReason: null, chips };
  }

  const raw = weights.exam * (exam?.score ?? 0) + weights.anki * (anki?.score ?? 0);
  const score = Math.round(Math.min(100, Math.max(0, raw)));

  let light: ReadinessLight = "yellow";
  let capReason: ReadinessCapReason | null = null;
  if (score >= READINESS_GREEN_MIN) {
    if (exam && exam.coverage < GREEN_MIN_COVERAGE) {
      capReason = "low-coverage";
    } else {
      light = "green";
    }
  } else if (score < READINESS_RED_BELOW) {
    const seenCards = anki ? count(anki.snapshot.total) - count(anki.snapshot.unseen) : 0;
    const enoughEvidence =
      (exam !== null && exam.graded >= RED_MIN_GRADED) || seenCards >= RED_MIN_SEEN_CARDS;
    if (enoughEvidence) light = "red";
    else capReason = "low-evidence";
  }

  return { light, score, exam, anki, weights, capReason, chips };
}

/** An exam within two weeks while the subject is not green yet. Never changes the light itself. */
export function needsAttention(readiness: Pick<Readiness, "light">, countdown: CountdownState): boolean {
  if (readiness.light === "green") return false;
  return countdown === "soon" || countdown === "urgent" || countdown === "today";
}

export function readinessLabel(light: ReadinessLight): string {
  switch (light) {
    case "green":
      return "On track";
    case "yellow":
      return "Needs work";
    case "red":
      return "At risk";
    case "none":
      return "Not started";
  }
}

/** Text of the traffic-light pill: "78%" or "Not started". */
export function formatReadinessPill(readiness: Pick<Readiness, "light" | "score">): string {
  return readiness.score === null ? readinessLabel("none") : `${readiness.score}%`;
}

/** One-line explanation for the pill tooltip. */
export function describeReadiness(readiness: Readiness): string {
  const parts: string[] = [readinessLabel(readiness.light)];
  if (readiness.exam && readiness.anki) {
    parts.push(
      `exam ${Math.round(readiness.exam.score)} × 60% + Anki ${Math.round(readiness.anki.score)} × 40%`,
    );
  } else if (readiness.exam) {
    parts.push(`from mock exams (${Math.round(readiness.exam.score)})`);
  } else if (readiness.anki) {
    parts.push(`from Anki (${Math.round(readiness.anki.score)})`);
  }
  switch (readiness.capReason) {
    case "low-coverage":
      parts.push(`capped: under ${percent(GREEN_MIN_COVERAGE)} of questions practiced`);
      break;
    case "low-evidence":
      parts.push("too little practice yet to judge");
      break;
    case null:
      break;
  }
  return parts.join(" · ");
}
