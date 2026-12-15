/** Pure helpers for allocating vault-unique session IDs and resolving ID lookups. */

/**
 * Return `baseId` if it is free, otherwise the first free `baseId-2`, `baseId-3`, ...
 * `isTaken` must answer for the whole vault (sessions and reviews), not only the target folder,
 * so that a session never shares its ID with an unrelated session or an orphaned review.
 */
export function allocateSessionId(baseId: string, isTaken: (id: string) => boolean): string {
  let candidate = baseId;
  let counter = 2;
  while (isTaken(candidate)) {
    candidate = `${baseId}-${counter}`;
    counter++;
  }
  return candidate;
}

function dirSegments(vaultPath: string): string[] {
  const parts = vaultPath.split("/").filter((part) => part.length > 0);
  parts.pop();
  return parts;
}

/** Number of leading directory segments two vault file paths share. */
export function sharedDirDepth(pathA: string, pathB: string): number {
  const a = dirSegments(pathA);
  const b = dirSegments(pathB);
  let depth = 0;
  while (depth < a.length && depth < b.length && a[depth] === b[depth]) {
    depth++;
  }
  return depth;
}

/**
 * From several candidate paths, pick the one whose folder is closest to `nearPath`
 * (most shared leading folders). Ties keep the earliest candidate. Returns null when empty.
 */
export function pickClosestPath(candidates: readonly string[], nearPath: string | null): string | null {
  let best: string | null = null;
  let bestDepth = -1;
  for (const candidate of candidates) {
    const depth = nearPath === null ? 0 : sharedDirDepth(candidate, nearPath);
    if (depth > bestDepth) {
      best = candidate;
      bestDepth = depth;
    }
  }
  return best;
}
