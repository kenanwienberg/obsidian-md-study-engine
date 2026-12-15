/**
 * Subject detection and subject-first selection state for the custom mixed exam dialog.
 *
 * Subjects are plain folders (no extra frontmatter): a quiz belongs to its module folder, i.e.
 * the folder above a `quizzes/` (or `quizze/`) subfolder, otherwise the folder the note sits in.
 * The folder's last path segment is the display name
 * (`01 - Studium/4. Semester/Wirtschaftsrecht/quizzes/x.md` → "Wirtschaftsrecht").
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

function normalizePath(p: string): string {
  return p
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
}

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
 * Items inside a group are sorted by quiz title with numeric collation ("2. Vorlesung" < "10. Vorlesung").
 */
export function groupBySubject<T>(
  items: readonly T[],
  getQuiz: (item: T) => Pick<Quiz, "path" | "title">,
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

  const nameCounts = new Map<string, number>();
  for (const g of groups.values()) {
    const lower = g.info.name.toLowerCase();
    nameCounts.set(lower, (nameCounts.get(lower) ?? 0) + 1);
  }

  const result: SubjectGroup<T>[] = [...groups.values()].map((g) => {
    const duplicate = (nameCounts.get(g.info.name.toLowerCase()) ?? 0) > 1;
    const parent = parentDir(g.info.folder);
    const name = duplicate && parent ? `${g.info.name} (${lastSegment(parent)})` : g.info.name;
    const sortedItems = [...g.items].sort((a, b) =>
      collator.compare(getQuiz(a).title, getQuiz(b).title),
    );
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
