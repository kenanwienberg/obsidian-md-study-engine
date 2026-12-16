/**
 * Exam dates per subject (module folder) and the countdown shown on the Study Hub.
 *
 * A subject's date comes from a manual override in the settings (`subjectExamDates`, keyed by the
 * normalized module folder) or, failing that, from an `exam_date: YYYY-MM-DD` frontmatter property
 * on a note inside the module folder (e.g. `Wirtschaftsrecht/Klausur Wirtschaftsrecht.md`).
 * Everything here is pure; the vault scan lives in `src/hub/subjectSignals.ts`.
 *
 * Day differences use calendar days in the user's local time zone, computed on UTC midnights so
 * daylight-saving switches never shift the count.
 */

import { normalizeSubjectFolder } from "./subjects";

export type CountdownState = "calm" | "soon" | "urgent" | "today" | "past" | "unset";
export type ExamDateSource = "override" | "note";

/** At most this many days left: "soon". */
export const EXAM_SOON_DAYS = 14;
/** At most this many days left: "urgent". */
export const EXAM_URGENT_DAYS = 3;

const MS_PER_DAY = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
/** "09:00–11:00", "9:00 - 11:00" (hyphen, en dash or "bis"). */
const TIME_RANGE = /^(\d{1,2}:\d{2})\s*(?:-|–|—|bis)\s*(\d{1,2}:\d{2})(?:\s*(?:Uhr|h))?$/i;

/** An `exam_date` found in a note of the subject folder. */
export interface ExamDateCandidate {
  /** Valid "YYYY-MM-DD". */
  readonly date: string;
  /** Optional "HH:MM" from `exam_time`. */
  readonly time?: string | null;
  /** Vault path of the note. */
  readonly path: string;
  /** Folder depth below the subject folder (0 = direct child note). */
  readonly depth: number;
}

export interface ExamDateInfo {
  /** "YYYY-MM-DD", or null when no date is known. */
  readonly date: string | null;
  /** "HH:MM" from the note's `exam_time` (display only). */
  readonly time: string | null;
  readonly source: ExamDateSource | null;
  /** Note the date was read from (null for overrides). */
  readonly notePath: string | null;
  readonly daysLeft: number | null;
  readonly state: CountdownState;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Strict exam date parser: a "YYYY-MM-DD" string that names a real calendar day, or a `Date`
 * (read via its UTC year/month/day, which is how YAML parsers represent plain dates).
 */
export function parseExamDate(value: unknown): string | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return formatYmd(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }
  if (typeof value !== "string") return null;
  const match = ISO_DATE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return formatYmd(year, month, day);
}

/** Optional `exam_time` ("9:00", "09:00" or a range "09:00–11:00") as start "HH:MM"; anything else is ignored. */
export function parseExamTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const range = TIME_RANGE.exec(value.trim());
  const match = range ? CLOCK_TIME.exec(range[1]!) : CLOCK_TIME.exec(value.trim());
  return match ? `${pad2(Number(match[1]))}:${match[2]}` : null;
}

function minutesOfDay(clock: string): number | null {
  const match = CLOCK_TIME.exec(clock.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function positiveMinutes(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 24 * 60 ? Math.round(n) : null;
}

/**
 * Length of the real exam in minutes, from an exam note's frontmatter: `exam_minutes`, else
 * `dauer_min` (German), else the span of an `exam_time` range such as "09:00–11:00".
 * `null` when none is given.
 */
export function parseExamMinutes(fm: Record<string, unknown> | undefined | null): number | null {
  if (!fm) return null;
  const direct = positiveMinutes(fm["exam_minutes"]) ?? positiveMinutes(fm["dauer_min"]);
  if (direct !== null) return direct;
  const time = fm["exam_time"];
  if (typeof time !== "string") return null;
  const range = TIME_RANGE.exec(time.trim());
  if (!range) return null;
  const start = minutesOfDay(range[1]!);
  const end = minutesOfDay(range[2]!);
  return start !== null && end !== null && end > start ? end - start : null;
}

/** The local calendar day of `date` as "YYYY-MM-DD". */
export function localIsoDate(date: Date): string {
  return formatYmd(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/** Calendar days from today's local date until `date` ("YYYY-MM-DD"); negative once it passed. */
export function daysUntil(date: string, today: Date): number {
  const target = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
  );
  const base = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((target - base) / MS_PER_DAY);
}

export function countdownState(days: number | null): CountdownState {
  if (days === null) return "unset";
  if (days < 0) return "past";
  if (days === 0) return "today";
  if (days <= EXAM_URGENT_DAYS) return "urgent";
  if (days <= EXAM_SOON_DAYS) return "soon";
  return "calm";
}

/** Short countdown label: "42d left", "Tomorrow", "Today", "3d ago", "Set exam date". */
export function formatCountdown(info: Pick<ExamDateInfo, "daysLeft">): string {
  const days = info.daysLeft;
  if (days === null) return "Set exam date";
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days > 1) return `${days}d left`;
  return `${-days}d ago`;
}

/**
 * Choose one exam date from the notes of a subject: only the shallowest notes count (direct
 * children beat nested notes); among them the earliest date from today on wins, and if all dates
 * already passed, the most recent one (so the card can say "past" instead of "unset").
 */
export function pickExamDate(
  candidates: readonly ExamDateCandidate[],
  today: Date,
): ExamDateCandidate | null {
  if (candidates.length === 0) return null;
  const minDepth = Math.min(...candidates.map((c) => c.depth));
  const shallow = candidates
    .filter((c) => c.depth === minDepth)
    .sort((a, b) => a.date.localeCompare(b.date) || a.path.localeCompare(b.path));
  const upcoming = shallow.find((c) => daysUntil(c.date, today) >= 0);
  return upcoming ?? shallow[shallow.length - 1] ?? null;
}

function infoFor(
  date: string | null,
  time: string | null,
  source: ExamDateSource | null,
  notePath: string | null,
  today: Date,
): ExamDateInfo {
  const daysLeft = date === null ? null : daysUntil(date, today);
  return { date, time, source, notePath, daysLeft, state: countdownState(daysLeft) };
}

/** The exam date override for `folder`, if a valid one is set. */
export function examDateOverride(
  folder: string,
  overrides: Readonly<Record<string, string>>,
): string | null {
  const key = normalizeSubjectFolder(folder);
  if (!Object.prototype.hasOwnProperty.call(overrides, key)) return null;
  return parseExamDate(overrides[key]);
}

/** Resolve a subject's exam date: a valid override first, then the notes' `exam_date`. */
export function resolveExamDate(
  folder: string,
  overrides: Readonly<Record<string, string>>,
  candidates: readonly ExamDateCandidate[],
  today: Date,
): ExamDateInfo {
  const override = examDateOverride(folder, overrides);
  if (override !== null) return infoFor(override, null, "override", null, today);
  const picked = pickExamDate(candidates, today);
  if (picked) return infoFor(picked.date, picked.time ?? null, "note", picked.path, today);
  return infoFor(null, null, null, null, today);
}

/**
 * Clean `subjectExamDates` loaded from plugin data: keys become normalized folders, values must be
 * valid dates. Anything else is dropped. The vault root subject uses the key "".
 */
export function sanitizeExamDateOverrides(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return result;
  for (const [rawKey, rawDate] of Object.entries(value as Record<string, unknown>)) {
    const date = parseExamDate(rawDate);
    if (date !== null) result[normalizeSubjectFolder(rawKey)] = date;
  }
  return result;
}
