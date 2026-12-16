/**
 * Vault readers for the Study Hub dashboard: exam dates (`exam_date` frontmatter on notes inside a
 * subject folder) and the Anki report (`anki-stats.md`). Both only read Obsidian's metadata cache,
 * never file contents, so rendering the hub stays cheap.
 */

import type { CachedMetadata, TFile } from "obsidian";
import { ANKI_STATS_KIND } from "../anki/ankiStats";
import {
  type AnkiSnapshot,
  type ExamDateCandidate,
  normalizeSubjectFolder,
  parseExamDate,
  parseExamTime,
} from "../formats";

const ANKI_STATS_FILE = "anki-stats.md";
const ANKI_STATS_GENERATOR = "mockdown-exams";
/** Plugin-managed subfolders whose notes never carry the subject's exam date. */
const SKIPPED_DIRS = new Set([
  "quizzes",
  "quizze",
  "sessions",
  "sitzungen",
  "reviews",
  "bewertungen",
]);

/** The part of `App` these readers need (kept small so tests can pass plain objects). */
export interface SubjectSignalSource {
  readonly vault: { getMarkdownFiles(): TFile[] };
  readonly metadataCache: {
    getFileCache(file: TFile): CachedMetadata | null;
    getCache(path: string): CachedMetadata | null;
  };
}

function isInside(path: string, folder: string): boolean {
  return folder === "" ? !path.includes("/") : path.startsWith(`${folder}/`);
}

/**
 * Exam date candidates for several subject folders in one pass over the vault. A note belongs to
 * the deepest subject folder containing it, so a nested subject's exam date never leaks into its
 * parent. The vault root subject ("") only looks at notes directly in the vault root.
 * Result keys are normalized folders.
 */
export function collectExamDateCandidatesBySubject(
  app: SubjectSignalSource,
  folders: readonly string[],
): Map<string, ExamDateCandidate[]> {
  const subjects = [...new Set(folders.map(normalizeSubjectFolder))].sort(
    (a, b) => b.length - a.length,
  );
  const result = new Map<string, ExamDateCandidate[]>(subjects.map((f) => [f, []]));
  if (subjects.length === 0) return result;

  for (const file of app.vault.getMarkdownFiles()) {
    if (file.name === ANKI_STATS_FILE) continue;
    const folder = subjects.find((f) => isInside(file.path, f));
    if (folder === undefined) continue;
    const dirs = (folder === "" ? file.path : file.path.slice(folder.length + 1)).split("/");
    dirs.pop();
    if (dirs.some((d) => SKIPPED_DIRS.has(d.toLowerCase()))) continue;

    const fm: Record<string, unknown> | undefined = app.metadataCache.getFileCache(file)?.frontmatter;
    const date = parseExamDate(fm?.["exam_date"]);
    if (date === null) continue;
    result.get(folder)?.push({
      date,
      time: parseExamTime(fm?.["exam_time"]),
      path: file.path,
      depth: dirs.length,
    });
  }
  return result;
}

/** Exam date candidates of a single subject folder (see `collectExamDateCandidatesBySubject`). */
export function collectExamDateCandidates(
  app: SubjectSignalSource,
  folder: string,
): ExamDateCandidate[] {
  return collectExamDateCandidatesBySubject(app, [folder]).get(normalizeSubjectFolder(folder)) ?? [];
}

/**
 * Discover subject folders that have a note with a valid `exam_date` frontmatter field, even when
 * they do not contain any quiz sets yet. Notes already covered by one of `existingFolders` (exact
 * folder or nested inside a non-root existing folder) are skipped so no duplicate subfolder cards
 * are created.
 */
export function discoverExamDateSubjectFolders(
  app: SubjectSignalSource,
  existingFolders: readonly string[] = [],
): string[] {
  const covered = [...new Set(existingFolders.map(normalizeSubjectFolder))];
  const discovered = new Set<string>();

  for (const file of app.vault.getMarkdownFiles()) {
    if (file.name === ANKI_STATS_FILE) continue;
    const normPath = normalizeSubjectFolder(file.path);
    const slashIdx = normPath.lastIndexOf("/");
    const dir = slashIdx === -1 ? "" : normPath.slice(0, slashIdx);
    if (dir && dir.split("/").some((segment) => SKIPPED_DIRS.has(segment.toLowerCase()))) {
      continue;
    }
    if (covered.some((f) => isInside(normPath, f))) {
      continue;
    }

    const fm: Record<string, unknown> | undefined = app.metadataCache.getFileCache(file)?.frontmatter;
    if (parseExamDate(fm?.["exam_date"]) === null) continue;
    discovered.add(dir);
  }

  return [...discovered].sort();
}

function toCount(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * Card counts from the frontmatter of an `anki-stats.md` report written by this plugin, or null
 * when it is not such a report or tracks no cards.
 */
export function ankiSnapshotFromFrontmatter(
  fm: Record<string, unknown> | null | undefined,
  path?: string,
): AnkiSnapshot | null {
  if (!fm) return null;
  if (fm["kind"] !== ANKI_STATS_KIND || fm["generated_by"] !== ANKI_STATS_GENERATOR) return null;
  const strong = toCount(fm["cards_strong"]) ?? 0;
  const learning = toCount(fm["cards_learning"]) ?? 0;
  const struggling = toCount(fm["cards_struggling"]) ?? 0;
  const unseen = toCount(fm["cards_unseen"]) ?? 0;
  const total = Math.max(toCount(fm["cards_total"]) ?? 0, strong + learning + struggling + unseen);
  if (total === 0) return null;
  const rawUpdated = fm["updated_at"];
  const updatedAt =
    rawUpdated instanceof Date
      ? Number.isNaN(rawUpdated.getTime())
        ? null
        : rawUpdated.toISOString()
      : typeof rawUpdated === "string" && rawUpdated.trim()
        ? rawUpdated.trim()
        : null;
  return {
    total,
    strong,
    learning,
    struggling,
    unseen,
    updatedAt,
    ...(path === undefined ? {} : { path }),
  };
}

/** Where a subject's report may live, in lookup order (mirrors `VaultService.getAnkiStatsPath`). */
export function ankiStatsPathsFor(folder: string, studyFolder?: string): string[] {
  const subject = normalizeSubjectFolder(folder);
  if (subject) return [`${subject}/${ANKI_STATS_FILE}`];
  const study = normalizeSubjectFolder(studyFolder ?? "");
  return study ? [`${study}/${ANKI_STATS_FILE}`, ANKI_STATS_FILE] : [ANKI_STATS_FILE];
}

/**
 * The Anki snapshot of a subject: `<folder>/anki-stats.md`, or for the vault root subject the
 * report in the study folder, then `anki-stats.md` at the vault root.
 */
export function readAnkiSnapshot(
  app: SubjectSignalSource,
  folder: string,
  studyFolder?: string,
): AnkiSnapshot | null {
  for (const path of ankiStatsPathsFor(folder, studyFolder)) {
    const fm: Record<string, unknown> | undefined = app.metadataCache.getCache(path)?.frontmatter;
    const snapshot = ankiSnapshotFromFrontmatter(fm, path);
    if (snapshot) return snapshot;
  }
  return null;
}
