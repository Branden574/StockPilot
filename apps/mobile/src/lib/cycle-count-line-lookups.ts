/**
 * The count screen's per-line lookups, built once per list instead of searched
 * once per line (docket F11 count-open). A count of 5,000 lines searched the
 * stored copy for every fetched line (about 26 million comparisons) and
 * filtered the linked exceptions for every row on every render.
 */

/**
 * The fetched lines whose stored copy has a pending local edit that the
 * server's count disagrees with: the screen's "updated on the server while you
 * were offline" check. A fetched line with no stored copy, with a stored copy
 * that has no pending edit, or with no server count, is never one. Where the
 * stored copy lists an id twice the FIRST is the one compared, as `find` did.
 */
export function findConflicts<
  S extends { id: string; counted: number | null },
  C extends { id: string; counted: number | null; localDirty: boolean },
>(fetched: readonly S[], cachedLines: readonly C[]): S[] {
  const cachedById = new Map<string, C>();
  for (const c of cachedLines) if (!cachedById.has(c.id)) cachedById.set(c.id, c);
  return fetched.filter((s) => {
    const local = cachedById.get(s.id);
    if (!local || !local.localDirty) return false;
    if (s.counted === null) return false;
    if (s.counted === local.counted) return false;
    return true;
  });
}

/** What a line with no linked exception gets: one shared empty list, so a row's props do not change. */
export const LINKS_NONE: readonly never[] = Object.freeze([]);

/**
 * The linked exceptions grouped by the item they were raised for, each group in
 * the order the list had them (what filtering the list per line gave).
 */
export function exceptionsByItem<E extends { occurrence: { itemId: string } }>(
  exceptions: readonly E[],
): ReadonlyMap<string, readonly E[]> {
  const by = new Map<string, E[]>();
  for (const x of exceptions) {
    const group = by.get(x.occurrence.itemId);
    if (group) group.push(x);
    else by.set(x.occurrence.itemId, [x]);
  }
  return by;
}
