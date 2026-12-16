/**
 * Subject detection and subject-first selection state for the custom mixed exam dialog.
 *
 * Subjects are plain folders (no extra frontmatter): a quiz belongs to its module folder, i.e.
 * the folder above a `quizzes/` (or `quizze/`) subfolder, otherwise the folder the note sits in.
 * The folder's last path segment is the display name
 * (`Fall 2026/Algorithms/quizzes/x.md` → "Algorithms").
 * Quizzes at the vault root are shown as "Vault root". Grouping is per module folder, so two
 * different folders with the same name stay separate (their names get the parent folder appended).
 */

import type { Quiz } from "./models";

export const ROOT_SUBJECT_NAME = "Vault root";

export interface SubjectInfo {
  /** Stable grouping key ("folder:<module path>"). */
  readonly key: string;
  /** Short name shown in the UI. */
  readonly name: string;
  /** Module folder path used as secondary hint/tooltip ("" for vault root). */
  readonly folder: string;
}

/**
 * Canonical form of a subject (module) folder path: forward slashes, no leading/trailing or
 * doubled slashes. Used as key for per-subject settings (archive, exam date overrides).
 */
export function normalizeSubjectFolder(p: string): string {
  return p
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
}

const normalizePath = normalizeSubjectFolder;

function parentDir(p: string): string {
  const norm = normalizePath(p);
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? "" : norm.slice(0, idx);
}

function lastSegment(p: string): string {
  const norm = normalizePath(p);
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? norm : norm.slice(idx + 1);
}

/** Module folder of a quiz note: strips a trailing `quizzes/` or `quizze/` folder. */
export function moduleFolderForQuizPath(quizPath: string): string {
  const dir = parentDir(quizPath);
  const leaf = lastSegment(dir).toLowerCase();
  return leaf === "quizzes" || leaf === "quizze" ? parentDir(dir) : dir;
}

/** Resolve the subject of a single quiz (see module docs for the rules). */
export function resolveQuizSubject(quiz: Pick<Quiz, "path">): SubjectInfo {
  const folder = quiz.path ? moduleFolderForQuizPath(quiz.path) : "";
  return {
    key: `folder:${folder}`,
    name: folder ? lastSegment(folder) : ROOT_SUBJECT_NAME,
    folder,
  };
}

/** True if the quiz note at `quizPath` belongs to one of the archived subject (module) folders. */
export function isInArchivedSubject(quizPath: string, archivedFolders: readonly string[]): boolean {
  if (archivedFolders.length === 0) return false;
  const folder = moduleFolderForQuizPath(quizPath);
  return archivedFolders.some((f) => normalizePath(f) === folder);
}

const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * First standalone number in a quiz title, e.g. 4 for "Algorithms – Lecture 4 Questions"
 * or 2 for "Algorithms – Review Questions 2 and 3". Digits glued to letters ("CS2026") are ignored.
 */
export function leadingTitleNumber(title: string): number | null {
  const match = /(?:^|[^\p{L}\d])(\d+)/u.exec(title);
  return match?.[1] ? Number.parseInt(match[1], 10) : null;
}

/**
 * Display order for quizzes (Hub and mixed-exam picker): by module folder, then by the first
 * number in the title (lecture order: 1, 2–3, 4, 5), then naturally by title and path.
 * Titles without a number come after numbered ones in the same folder.
 */
export function compareQuizDisplayOrder(
  a: { readonly path: string; readonly title: string },
  b: { readonly path: string; readonly title: string },
): number {
  const byFolder = naturalCollator.compare(
    moduleFolderForQuizPath(a.path),
    moduleFolderForQuizPath(b.path),
  );
  if (byFolder !== 0) return byFolder;
  const na = leadingTitleNumber(a.title);
  const nb = leadingTitleNumber(b.title);
  if (na !== null && nb !== null && na !== nb) return na - nb;
  if (na === null && nb !== null) return 1;
  if (na !== null && nb === null) return -1;
  return naturalCollator.compare(a.title, b.title) || naturalCollator.compare(a.path, b.path);
}

export interface SubjectGroup<T> {
  readonly key: string;
  /** Display name; disambiguated with the parent folder when two groups share a name. */
  readonly name: string;
  /** Module folder of the group ("" for vault root). */
  readonly folder: string;
  readonly items: readonly T[];
}

/**
 * Group items (anything that carries a quiz) by subject, groups sorted by name.
 * Items inside a group follow `compareQuizDisplayOrder` (lecture number first).
 * Optional `extraFolders` are included as empty subject groups when not already present,
 * using the same name and duplicate-disambiguation rules.
 */
export function groupBySubject<T>(
  items: readonly T[],
  getQuiz: (item: T) => Pick<Quiz, "path" | "title">,
  extraFolders: readonly string[] = [],
): SubjectGroup<T>[] {
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base",
  });
  const groups = new Map<string, { info: SubjectInfo; items: T[] }>();

  for (const item of items) {
    const info = resolveQuizSubject(getQuiz(item));
    const existing = groups.get(info.key);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(info.key, { info, items: [item] });
    }
  }

  for (const rawFolder of extraFolders) {
    const folder = normalizeSubjectFolder(rawFolder);
    const key = `folder:${folder}`;
    if (groups.has(key)) continue;
    groups.set(key, {
      info: {
        key,
        name: folder ? lastSegment(folder) : ROOT_SUBJECT_NAME,
        folder,
      },
      items: [],
    });
  }

  const nameCounts = new Map<string, number>();
  for (const g of groups.values()) {
    const lower = g.info.name.toLowerCase();
    nameCounts.set(lower, (nameCounts.get(lower) ?? 0) + 1);
  }

  const result: SubjectGroup<T>[] = [...groups.values()].map((g) => {
    const duplicate = (nameCounts.get(g.info.name.toLowerCase()) ?? 0) > 1;
    const parent = parentDir(g.info.folder);
    const name = duplicate && parent ? `${g.info.name} (${lastSegment(parent)})` : g.info.name;
    const sortedItems = [...g.items].sort((a, b) => {
      const qa = getQuiz(a);
      const qb = getQuiz(b);
      return compareQuizDisplayOrder(
        { path: qa.path ?? "", title: qa.title },
        { path: qb.path ?? "", title: qb.title },
      );
    });
    return {
      key: g.info.key,
      name,
      folder: g.info.folder,
      items: sortedItems,
    };
  });

  return result.sort((a, b) => collator.compare(a.name, b.name));
}

export type SubjectCheckState = "none" | "some" | "all";

/**
 * Selection state for the subject-first picker. Starts **empty**: nothing is selected
 * until the user ticks a subject (which selects all of its quizzes) or a single quiz.
 */
export class SubjectSelection {
  private readonly quizIdsBySubject: ReadonlyMap<string, readonly string[]>;
  private readonly selected = new Set<string>();

  constructor(subjects: ReadonlyMap<string, readonly string[]>) {
    this.quizIdsBySubject = subjects;
  }

  get selectedQuizIds(): ReadonlySet<string> {
    return this.selected;
  }

  get isEmpty(): boolean {
    return this.selected.size === 0;
  }

  isQuizSelected(quizId: string): boolean {
    return this.selected.has(quizId);
  }

  setQuiz(quizId: string, on: boolean): void {
    if (on) this.selected.add(quizId);
    else this.selected.delete(quizId);
  }

  /** Tick/untick a whole subject: selects or removes every quiz in it. */
  setSubject(subjectKey: string, on: boolean): void {
    for (const id of this.quizIdsBySubject.get(subjectKey) ?? []) {
      this.setQuiz(id, on);
    }
  }

  subjectState(subjectKey: string): SubjectCheckState {
    const ids = this.quizIdsBySubject.get(subjectKey) ?? [];
    const count = ids.filter((id) => this.selected.has(id)).length;
    if (count === 0 || ids.length === 0) return "none";
    return count === ids.length ? "all" : "some";
  }

  selectedCountInSubject(subjectKey: string): number {
    return (this.quizIdsBySubject.get(subjectKey) ?? []).filter((id) => this.selected.has(id))
      .length;
  }

  clear(): void {
    this.selected.clear();
  }
}
