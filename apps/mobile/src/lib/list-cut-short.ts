/**
 * Lists that stop at a fixed number of rows say so, only when the list was
 * cut (the Locations list's "Showing the first 5,000 locations by name." is
 * the model, src/lib/locations-list.ts).
 *
 * HOW A CUT IS KNOWN. Each screen reads ONE ROW MORE than it shows (`limit +
 * 1`) and draws the first `limit` rows. A read that answers with more than
 * `limit` rows proves there are more; a list of exactly `limit` rows is not
 * cut and says nothing. Never "rows.length equals the limit".
 *
 * Pure and platform-free, so it is unit-testable under vitest.
 */

export interface CutShortList {
  /** Rows the screen shows (the limit it always had). It reads `limit + 1`. */
  readonly limit: number;
  /** The owner-approved line (decision A5, 2026-12-08). */
  readonly line: string;
}

export const CUT_SHORT_LISTS = {
  audit: { limit: 200, line: 'Showing the first 200 audit entries.' },
  racks: { limit: 200, line: 'Showing the first 200 racks.' },
  unitsOfMeasure: { limit: 200, line: 'Showing the first 200 units of measure.' },
  customers: { limit: 200, line: 'Showing the first 200 customers.' },
  notifications: { limit: 100, line: 'Showing the first 100 notifications.' },
  events: { limit: 100, line: 'Showing the first 100 events.' },
  movements: { limit: 100, line: 'Showing the first 100 movements.' },
  procedures: { limit: 100, line: 'Showing the first 100 procedures.' },
  // Newest first, so the rentals left out are the older ones.
  rentals: { limit: 100, line: 'Showing the 100 most recent rentals.' },
} as const satisfies Record<string, CutShortList>;

export type CutShortKey = keyof typeof CUT_SHORT_LISTS;

/** The rows to show (the first `limit`, in the order read) and whether the read held more. */
export function firstRows<T>(
  data: readonly T[] | null | undefined,
  list: { readonly limit: number },
): { rows: T[]; cut: boolean } {
  const all = data ?? [];
  return { rows: all.slice(0, list.limit), cut: all.length > list.limit };
}
