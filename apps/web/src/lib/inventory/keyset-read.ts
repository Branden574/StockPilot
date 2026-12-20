// THE PAGED READ OF A LIST PAST THE WEB CAP (F11-6 step b). Pure and directive-free: the server read
// (server/services/lib/keyset-page.ts), the route, the pages and the client table all take these names from here.
//
// What it is: past the web cap (INSTANT_MODE_MAX_ROWS, 2,000) the Items and Books lists used to show fixed
// 30-row slices with numbered pages. Past the cap the lists are read in pages by the database function
// public.inventory_list_page (migration 0631): ids in order, each row's unit key, the exact row total and an
// opaque cursor; the full rows are then read by id with the member's own client. Up to the ceiling the answer is
// in "units" mode (display groups, SKU families and size runs stay whole); above it, "plain" mode (rows in sort
// order, each its own unit, nothing cut).
//
// NOT A SNAPSHOT: a row edited between two pages can move across the cursor, so the client drops a row it
// already shows, and a changed sort, filter or search starts again from the top.
//
// At or under the cap none of this runs: those views read exactly as before.

/** The ceiling of unit mode, the value of v_ceiling in migration 0631 (a test reads the migration text and
 *  fails when the two differ). The answer carries its own `ceiling`, which the page reports; this copy only
 *  names the number for tests and comments. */
export const KEYSET_UNIT_CEILING = 10_000;

/** The size the page asks for: the web's 30 rows (RULING 14) and the function's row budget (RULING 7). */
export const KEYSET_PAGE_UNITS = 30;
export const KEYSET_PAGE_ROWS = 300;

/** A cursor is base64url of a short JSON object (about 150 characters); anything longer is refused before a
 *  request is made. */
export const KEYSET_CURSOR_MAX_CHARS = 1024;

/** The sorts the paged read offers: all eight met the budget in step (a) at the ceiling and in plain mode.
 *  created_* and cost_* are not offered: a view past the cap in one of those keeps today's fixed slices. */
export const KEYSET_SORTS = [
  'updated_desc',
  'updated_asc',
  'name_asc',
  'name_desc',
  'sku_asc',
  'sku_desc',
  'qty_desc',
  'qty_asc',
] as const;
export type KeysetSort = (typeof KEYSET_SORTS)[number];

export function isKeysetSort(value: unknown): value is KeysetSort {
  return typeof value === 'string' && (KEYSET_SORTS as readonly string[]).includes(value);
}

export type KeysetMode = 'units' | 'plain';
export type KeysetView = 'items' | 'books';

export interface KeysetRowRef {
  id: string;
  /** The unit key in units mode (null for a single row); always null in plain mode. */
  unit: string | null;
}

export interface KeysetAnswer {
  mode: KeysetMode;
  ceiling: number;
  total: number;
  next: string | null;
  rows: KeysetRowRef[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The function's answer, checked before anything is read with it. null when it is not the documented shape. */
export function parseKeysetAnswer(raw: unknown): KeysetAnswer | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.mode !== 'units' && o.mode !== 'plain') return null;
  if (typeof o.ceiling !== 'number' || !Number.isInteger(o.ceiling)) return null;
  if (typeof o.total !== 'number' || !Number.isInteger(o.total) || o.total < 0) return null;
  if (o.next !== null && typeof o.next !== 'string') return null;
  if (typeof o.next === 'string' && o.next.length > KEYSET_CURSOR_MAX_CHARS) return null;
  if (!Array.isArray(o.rows)) return null;
  const rows: KeysetRowRef[] = [];
  for (const r of o.rows) {
    if (!r || typeof r !== 'object') return null;
    const id = (r as Record<string, unknown>).id;
    const unit = (r as Record<string, unknown>).unit;
    if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
    if (unit !== null && unit !== undefined && typeof unit !== 'string') return null;
    rows.push({ id, unit: typeof unit === 'string' ? unit : null });
  }
  return { mode: o.mode, ceiling: o.ceiling, total: o.total, next: o.next as string | null, rows };
}

/** What the table needs to offer "load more" for a list read this way. */
export interface PagedReadInfo {
  view: KeysetView;
  sort: KeysetSort;
  /** Identifies the list (sort + filters + search + warehouse): when it changes the table starts again. */
  viewKey: string;
  mode: KeysetMode;
  ceiling: number;
  /** The row total of the filtered list, exact. */
  total: number;
  /** The cursor for the next page, or null when this is the end. */
  next: string | null;
  /** The filters the next pages are read with (validated again by the route). */
  filters: PagedReadFilters;
}

export interface PagedReadFilters {
  q?: string;
  status?: 'active' | 'archived' | 'discontinued' | 'all';
  stock?: 'low' | 'out' | null;
  autoArchived?: boolean;
  expected?: boolean;
  categoryIds?: string[];
  locationIds?: string[];
  charterIds?: string[];
  rack?: string;
}

/** Rows the table shows plus the arriving page, dropping any arriving row whose item the table already shows
 *  (a row edited between two pages can come again). An item may have several rows in ONE page (one line per
 *  rack), so only ids seen BEFORE this page are dropped. Order is kept. */
export function appendDroppingSeen<T extends { id: string }>(shown: readonly T[], arriving: readonly T[]): T[] {
  const seen = new Set(shown.map((r) => r.id));
  return [...shown, ...arriving.filter((r) => !seen.has(r.id))];
}

/** How many items (not rack lines) the rows hold. */
export function distinctItemCount(rows: readonly { id: string }[]): number {
  return new Set(rows.map((r) => r.id)).size;
}

/** "Showing N of M" for the pager past the cap. */
export function showingText(shown: number, total: number): string {
  return `Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;
}

/** The plain words the pager shows after a refused cursor. */
export const KEYSET_START_AGAIN_TEXT =
  'This list changed while you were reading it. Start again from the top.';

/** In plain mode the list is long: groups are only drawn from the rows loaded so far. */
export const KEYSET_PLAIN_NOTE =
  'This list is long, so it is shown in sort order. Groups are drawn only from the rows loaded so far, and a group may gain more rows as you load more.';

/** The function is not in the database (the web is ahead of the migration, or the migration was reverted):
 *  PostgREST PGRST202 ("could not find the function") or Postgres 42883 (undefined function). The caller keeps
 *  today's fixed slices and logs once; nothing is shown to the person. */
export class KeysetUnavailableError extends Error {
  constructor(message = 'inventory_list_page is not available') {
    super(message);
    this.name = 'KeysetUnavailableError';
  }
}

/** The function refused the cursor (22023): malformed, from another list, or a unit-mode cursor on a list that
 *  has grown past the bound. The person is told to start again from the top. */
export class KeysetCursorRefusedError extends Error {
  constructor(message = 'the cursor was refused') {
    super(message);
    this.name = 'KeysetCursorRefusedError';
  }
}

/** True for the two ways a missing function answers. */
export function isMissingFunctionError(err: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === 'PGRST202' || err.code === '42883') return true;
  const m = (err.message ?? '').toLowerCase();
  return m.includes('could not find the function') || m.includes('function public.inventory_list_page') && m.includes('does not exist');
}

/** What the table needs to offer "load more" after a first page read this way. `viewKey` changes with anything
 *  that makes it a different list (sort, filters, search, warehouse), so the table starts again then. */
export function makePagedReadInfo(args: {
  view: KeysetView;
  sort: KeysetSort;
  answer: Pick<KeysetAnswer, 'mode' | 'ceiling' | 'total' | 'next'>;
  filters: PagedReadFilters;
  warehouseId: string | null;
}): PagedReadInfo {
  const f = args.filters;
  const viewKey = JSON.stringify([
    args.view,
    args.sort,
    f.q ?? '',
    f.status ?? '',
    f.stock ?? '',
    f.autoArchived === true,
    f.expected === true,
    f.categoryIds ?? [],
    f.locationIds ?? [],
    f.charterIds ?? [],
    f.rack ?? '',
    args.warehouseId ?? '',
  ]);
  return {
    view: args.view,
    sort: args.sort,
    viewKey,
    mode: args.answer.mode,
    ceiling: args.answer.ceiling,
    total: args.answer.total,
    next: args.answer.next,
    filters: f,
  };
}
