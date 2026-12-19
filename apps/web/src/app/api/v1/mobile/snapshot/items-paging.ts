/**
 * The snapshot's item paging: the two query parameters a caller may add to ask
 * for the items a page at a time, and the sizes that go with them.
 *
 * Nothing here applies to a request that carries neither parameter: that
 * request is answered as it always was (route.golden.test.ts holds it).
 *
 *   ?itemsLimit=<n>        integer; below 500 is read as 500, above 5000 as 5000.
 *                          Page one: the whole answer, its items limited to the
 *                          first page (in id order) and `itemsNextCursor` set
 *                          when more remain.
 *   ?itemsLimit=<n>&itemsAfter=<item id>
 *                          A later page: only the items after that id, their
 *                          `itemsNextCursor`, and `serverTime`.
 *
 * A limit that is not a whole number, an `itemsAfter` that is not an id, and an
 * `itemsAfter` without an `itemsLimit` are refused with 400. The refusal never
 * says what was sent.
 */

/** The smallest and largest page a caller can get, whatever it asks. */
export const ITEMS_LIMIT_MIN = 500;
export const ITEMS_LIMIT_MAX = 5000;

/**
 * The most ids `removedItemIds` carries on a request that asks for pages. Past
 * it the list is cut and `removedCut` is set: the phone reads that as "not
 * every removal is listed" and pulls everything again next time.
 */
export const REMOVED_IDS_MAX = 20_000;

/**
 * The limit of the later pages' own bucket (key `mobile-snapshot-pages:user:<id>`,
 * written out at the call site in route.ts, where the limiter guard reads it), per signed-in user per minute.
 * A first sync of 50,000 items at the smallest page (500) is 100 requests: page
 * one on the snapshot's own bucket (30 a minute, unchanged) and 99 later pages
 * here, so 240 leaves more than twice what that needs, and room for a retry.
 * Each later page is one bounded read of its own items and nothing else.
 */
export const ITEMS_PAGES_RATE_LIMIT = 240;

const WHOLE_NUMBER = /^-?\d+$/;
const ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ItemsPaging =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'page'; limit: number; after: string | null };

export function parseItemsPaging(params: URLSearchParams): ItemsPaging {
  const limitRaw = params.get('itemsLimit');
  const afterRaw = params.get('itemsAfter');
  if (limitRaw === null && afterRaw === null) return { kind: 'none' };
  if (limitRaw === null) return { kind: 'invalid' };
  if (!WHOLE_NUMBER.test(limitRaw)) return { kind: 'invalid' };
  if (afterRaw !== null && !ITEM_ID.test(afterRaw)) return { kind: 'invalid' };
  const limit = Math.min(ITEMS_LIMIT_MAX, Math.max(ITEMS_LIMIT_MIN, Number(limitRaw)));
  return { kind: 'page', limit, after: afterRaw };
}
