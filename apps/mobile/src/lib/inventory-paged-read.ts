/**
 * THE PHONE'S ITEMS AND BOOKS LISTS PAST THE 1,000-ROW READ (F11-7, step (c) of the keyset ruling).
 *
 * Both lists read their whole filtered set in ONE request, capped by the server at 1,000 rows, and group and page
 * it on the phone (lib/inventory-paging.ts). At or under 1,000 rows that stays exactly as it is. Past it the list
 * is read in PAGES by the database function public.inventory_list_page (migration 0631), as the member: ids in
 * order, each row's unit key, the exact row total and an opaque cursor; the full rows of a page are then read by
 * id. Up to the function's ceiling (10,000 rows of the filtered set) a display group, a same-SKU family or a
 * size run is never split between two pages ("units" mode); above it the answer is "plain" (rows in sort
 * order), and the phone says groups are drawn only from the rows loaded so far.
 *
 * WHAT THE PHONE KEEPS OF ITS OWN (ruling item 5, no change to what "Low" or search mean on the phone): Items
 * search is a list of words that must ALL match name, sku or barcode (at most 8 words, each cut at 120
 * characters); the Books search is the whole phrase, as the screen reads it today (a single word is the same
 * thing as a one-word list); "Low" is reorder point above 0 with stock above 0 and at or under it (the
 * function's low_stock_phone key); "Out" is stock at or under 0.
 *
 * NOT A SNAPSHOT: a row edited between two pages can move across the cursor. The screen drops a row it already
 * shows (appendDroppingSeen); a new sort, filter or search, a pull to refresh, or "Start again from the top"
 * starts the walk again.
 *
 * Pure and platform-free: no React Native import, no Supabase client (the screens pass a structural client), so
 * it is unit-testable under vitest.
 */

import { fetchAllRowsByIds, idReadSelect, type IdReadClient, type PageResult } from './id-batches';

/** Units a page asks for: the phone's 50 (ruling item 14, as GROUPS_PER_PAGE). */
export const PAGED_PAGE_UNITS = 50;
/** The function's row budget of a page (ruling item 7). */
export const PAGED_PAGE_ROWS = 300;

/** The most words of an Items search the function takes, and the longest word or phrase it takes. */
export const PAGED_WORDS_MAX = 8;
export const PAGED_TEXT_MAX_CHARS = 120;
/** The most ids of one filter list the function takes. */
const ID_LIST_MAX = 1000;

/** The sorts the phone offers, all of which the function offers too. */
export type PagedSort = 'updated_desc' | 'name_asc' | 'name_desc' | 'qty_desc' | 'qty_asc';
export type PagedView = 'items' | 'books';
export type PagedMode = 'units' | 'plain';

/** Every sentence the person can read from a paged list. */
export const PAGED_SENTENCES = {
  loadMore: 'Load more',
  retry: 'Try again',
  failed: 'That did not load. Try again.',
  changed: 'This list changed while you were reading it. Start again from the top.',
  startAgain: 'Start again from the top',
  plainNote:
    'This list is long, so it is shown in sort order. Groups are drawn only from the rows loaded so far, and a group may gain more rows as you load more.',
  /** The first page of a long list did not come: the list in hand is the first 1,000 rows (the note above it says so). */
  firstPageFailed: 'The rest of this list did not load. Pull down to try again.',
  searchCut: 'Only the first 8 words of your search are used on a list this long.',
} as const;

/** "Showing 60 of 3,100". */
export function pagedShowingLine(shown: number, total: number): string {
  return `Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;
}

// ── The function's keys ─────────────────────────────────────────────────────────────────────────────────────

export interface PagedFilterInput {
  view: PagedView;
  /** The lifecycle the stock choice maps to (listStatusPredicate): 'active', 'archived' or null (Expected). */
  lifecycle: string | null;
  awaitingFirstReceipt: boolean;
  /** The drawer's warehouse choice, or null for every warehouse the member may read. */
  warehouseId: string | null;
  /** The search box, as typed. */
  query: string;
  categoryIds: readonly string[];
  locationIds: readonly string[];
  /** The charter chips; the "no charter" chip carries `genericCharterId`. */
  charterIds: readonly string[];
  genericCharterId: string;
  out: boolean;
  low: boolean;
}

/**
 * The filter object of one list, in the function's keys. Every key is one the function checks against its type;
 * a list that is empty is left out (the function refuses an empty one). `searchCut` is true when an Items search
 * had more words than the function takes: the first 8 are used and the screen says so.
 */
export function buildPagedFilters(input: PagedFilterInput): {
  filters: Record<string, unknown>;
  searchCut: boolean;
} {
  const filters: Record<string, unknown> = {};
  if (input.lifecycle) filters.status = input.lifecycle;
  filters.awaiting_first_receipt = input.awaitingFirstReceipt;
  if (input.warehouseId) filters.warehouse_ids = [input.warehouseId];
  if (input.categoryIds.length > 0) filters.category_ids = input.categoryIds.slice(0, ID_LIST_MAX);
  if (input.locationIds.length > 0) filters.location_ids = input.locationIds.slice(0, ID_LIST_MAX);
  if (input.charterIds.length > 0) {
    const real = input.charterIds.filter((x) => x !== input.genericCharterId);
    if (input.charterIds.some((x) => x === input.genericCharterId)) filters.charter_generic = true;
    if (real.length > 0) filters.charter_ids = real.slice(0, ID_LIST_MAX);
  }
  if (input.out) filters.out_of_stock = true;
  else if (input.low) filters.low_stock_phone = true;

  let searchCut = false;
  const trimmed = input.query.trim();
  if (trimmed) {
    const words = trimmed.split(/\s+/).filter(Boolean);
    if (input.view === 'books' && words.length > 1) {
      // The Books screen matches the whole phrase against name, sku or barcode; a phrase has a space in it, which
      // a word of the list cannot hold, so it travels as the function's "search" text. The asterisk is
      // PostgREST's percent sign in a like pattern, as the screen sends it today.
      filters.search = trimmed.slice(0, PAGED_TEXT_MAX_CHARS).replace(/\*/g, '%');
    } else {
      searchCut = words.length > PAGED_WORDS_MAX;
      filters.search_words = words
        .slice(0, PAGED_WORDS_MAX)
        .map((w) => w.slice(0, PAGED_TEXT_MAX_CHARS));
    }
  }
  return { filters, searchCut };
}

// ── The answer ──────────────────────────────────────────────────────────────────────────────────────────────

export interface PagedRowRef {
  id: string;
  unit: string | null;
}

export interface PagedAnswer {
  mode: PagedMode;
  ceiling: number;
  total: number;
  next: string | null;
  rows: PagedRowRef[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_MAX_CHARS = 1024;

/**
 * The function's answer, checked before anything is read with it; null when it is not the documented shape. An
 * answer without a mode or a ceiling (an older shape) reads as unit mode; fields it does not know are ignored.
 */
export function parsePagedAnswer(raw: unknown): PagedAnswer | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  let mode: PagedMode = 'units';
  if (o.mode !== undefined && o.mode !== null) {
    if (o.mode !== 'units' && o.mode !== 'plain') return null;
    mode = o.mode;
  }
  if (typeof o.total !== 'number' || !Number.isInteger(o.total) || o.total < 0) return null;
  if (o.next !== null && o.next !== undefined && typeof o.next !== 'string') return null;
  if (typeof o.next === 'string' && (o.next.length === 0 || o.next.length > CURSOR_MAX_CHARS))
    return null;
  if (!Array.isArray(o.rows)) return null;
  const rows: PagedRowRef[] = [];
  for (const r of o.rows) {
    if (!r || typeof r !== 'object') return null;
    const id = (r as Record<string, unknown>).id;
    const unit = (r as Record<string, unknown>).unit;
    if (typeof id !== 'string' || !UUID_RE.test(id)) return null;
    if (unit !== null && unit !== undefined && typeof unit !== 'string') return null;
    rows.push({ id, unit: typeof unit === 'string' ? unit : null });
  }
  const ceiling = typeof o.ceiling === 'number' && Number.isInteger(o.ceiling) ? o.ceiling : 10_000;
  return { mode, ceiling, total: o.total, next: typeof o.next === 'string' ? o.next : null, rows };
}

// ── Errors ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The function is not in the database: the list keeps today's first 1,000 rows and says so. */
export class PagedReadUnavailableError extends Error {
  constructor(message = 'inventory_list_page is not available') {
    super(message);
    this.name = 'PagedReadUnavailableError';
  }
}

/** The function refused the cursor (22023): the list changed too much to continue; start again from the top. */
export class PagedCursorRefusedError extends Error {
  constructor(message = 'the cursor was refused') {
    super(message);
    this.name = 'PagedCursorRefusedError';
  }
}

/** Anything else: a failed request, a timeout, an answer that is not the documented shape, a failed row read. */
export class PagedReadFailedError extends Error {
  constructor(message = 'the page did not load') {
    super(message);
    this.name = 'PagedReadFailedError';
  }
}

interface RpcError {
  code?: string | null;
  message?: string | null;
  hint?: string | null;
}

/** The two ways a missing function answers: PostgREST PGRST202 ("could not find the function") or Postgres 42883. */
export function isMissingFunctionError(err: RpcError | null | undefined): boolean {
  if (!err) return false;
  if (err.code === 'PGRST202' || err.code === '42883') return true;
  const m = (err.message ?? '').toLowerCase();
  return (
    m.includes('could not find the function') ||
    (m.includes('function public.inventory_list_page') && m.includes('does not exist'))
  );
}

// ── One page ────────────────────────────────────────────────────────────────────────────────────────────────

/** The slice of the Supabase client one page needs: the screens pass `supabase as never`, the tests a fake. */
export interface PagedClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: RpcError | null }>;
}

export interface PagedPage<Row> {
  answer: PagedAnswer;
  /** The full rows of the page, in the order of the answer. A row that is gone by the second read is left out. */
  rows: Row[];
}

/**
 * One page of a long list: the ids from the function, then their rows from `readRows` (the screen's own read by
 * id, which is batched and throws when any batch fails), in the order of the answer.
 * Throws PagedReadUnavailableError, PagedCursorRefusedError or PagedReadFailedError.
 */
export async function readPagedPage<Row extends { id: string }>(args: {
  client: PagedClient;
  organizationId: string;
  view: PagedView;
  sort: PagedSort;
  filters: Record<string, unknown>;
  cursor: string | null;
  readRows: (ids: readonly string[]) => Promise<Row[]>;
}): Promise<PagedPage<Row>> {
  let res: { data: unknown; error: RpcError | null };
  try {
    res = await args.client.rpc('inventory_list_page', {
      p_organization_id: args.organizationId,
      p_view: args.view,
      p_filters: args.filters,
      p_sort: args.sort,
      p_cursor: args.cursor,
      p_units: PAGED_PAGE_UNITS,
      p_rows: PAGED_PAGE_ROWS,
    });
  } catch (e) {
    throw new PagedReadFailedError(
      e instanceof Error && e.message ? e.message : 'The request failed.',
    );
  }
  if (res.error) {
    if (isMissingFunctionError(res.error)) throw new PagedReadUnavailableError();
    if (res.error.code === '22023') throw new PagedCursorRefusedError();
    throw new PagedReadFailedError(res.error.message || 'The request failed.');
  }
  const answer = parsePagedAnswer(res.data);
  if (!answer) throw new PagedReadFailedError('The answer was not in the shape expected.');
  let read: Row[];
  try {
    read = await args.readRows(answer.rows.map((r) => r.id));
  } catch (e) {
    throw new PagedReadFailedError(
      e instanceof Error && e.message ? e.message : 'The rows did not load.',
    );
  }
  const byId = new Map(read.map((r) => [r.id, r] as const));
  const rows: Row[] = [];
  for (const ref of answer.rows) {
    const row = byId.get(ref.id);
    if (row) rows.push(row);
  }
  return { answer, rows };
}

/** What the first page of a long list came to: a page, a database without the function (the list keeps the first
 *  1,000 rows and its note), or a failure (the same, and the person is told the rest did not load). */
export type PagedFirstPage<Row> =
  | { kind: 'page'; page: PagedPage<Row> }
  | { kind: 'unavailable' }
  | { kind: 'failed'; message: string };

/** The first page (no cursor) of a long list. Never throws: the screen already holds today's first 1,000 rows. */
export async function readPagedFirstPage<Row extends { id: string }>(
  args: Omit<Parameters<typeof readPagedPage<Row>>[0], 'cursor'>,
): Promise<PagedFirstPage<Row>> {
  try {
    return { kind: 'page', page: await readPagedPage<Row>({ ...args, cursor: null }) };
  } catch (e) {
    if (e instanceof PagedReadUnavailableError) return { kind: 'unavailable' };
    return { kind: 'failed', message: e instanceof Error ? e.message : 'The page did not load.' };
  }
}

/** The rows shown plus the arriving page, dropping any arriving row the list already shows (an edit between two
 *  pages can move a row across the cursor, so it can come again). Order is kept. */
export function appendDroppingSeen<T extends { id: string }>(
  shown: readonly T[],
  arriving: readonly T[],
): T[] {
  const seen = new Set(shown.map((r) => r.id));
  const out = [...shown];
  for (const r of arriving) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out;
}

// ── The walk ────────────────────────────────────────────────────────────────────────────────────────────────

/** Where a walk of a long list stands. `more` is the state of the "Load more" control. */
export interface PagedWalk {
  mode: PagedMode;
  /** The exact row total of the filtered list. */
  total: number;
  /** The cursor for the next page, or null at the end. */
  next: string | null;
  more: 'idle' | 'loading' | 'failed' | 'again';
}

export function walkFromFirstPage(answer: Pick<PagedAnswer, 'mode' | 'total' | 'next'>): PagedWalk {
  return { mode: answer.mode, total: answer.total, next: answer.next, more: 'idle' };
}

/**
 * The walk as the person should see it, given the rows the list shows. ONE rule: a walk that has reached its end
 * (no next page) while the list shows fewer rows than the answer's total asks to start again, never ends
 * silently. How it happens: rows edited while the person read can move across the cursor (the answer then ends
 * early). The rule is deliberately not narrower: a row the phone dropped as already shown, or one deleted between
 * the function's answer and the read by id, also leaves shown a little under total with nothing wrong, and the
 * person cannot tell the difference; a restart is cheap, and it is a button the person presses (nothing here, or
 * anywhere, starts a walk by itself), so a list that is edited without pause costs a press, never a loop.
 */
export function walkShownState(w: PagedWalk, shown: number): PagedWalk {
  if (w.next === null && w.more === 'idle' && shown < w.total) return { ...w, more: 'again' };
  return w;
}

/** A press of "Load more": the cursor to read and the walk while it loads, or null when there is nothing to
 *  start (the end, a page already loading, or a walk that has to start again). */
export function walkMoreStarted(w: PagedWalk): { walk: PagedWalk; cursor: string } | null {
  if (w.next === null || w.more === 'loading' || w.more === 'again') return null;
  return { walk: { ...w, more: 'loading' }, cursor: w.next };
}

export function walkMoreArrived(
  w: PagedWalk,
  answer: Pick<PagedAnswer, 'mode' | 'total' | 'next'>,
): PagedWalk {
  // A walk keeps one mode; a page in another mode means the list changed under it.
  if (answer.mode !== w.mode) return { ...w, more: 'again' };
  return { mode: w.mode, total: answer.total, next: answer.next, more: 'idle' };
}

/** A failed page keeps its cursor (the same press tries again); a refused cursor asks to start again. */
export function walkMoreFailed(w: PagedWalk, err: unknown): PagedWalk {
  return { ...w, more: err instanceof PagedCursorRefusedError ? 'again' : 'failed' };
}

// ── The rows of a page, by id ───────────────────────────────────────────────────────────────────────────────

/**
 * The full rows of one page's ids, read as the member (row security applies), batched so no request line grows
 * with the page (a page holds at most 300 rows) and in a stable order. Throws when any batch fails; never a
 * short set. `columns` is the list's own select (the same columns its one-request read uses).
 */
export function readItemRowsByIds<Row extends { id: string }>(
  client: IdReadClient,
  organizationId: string,
  columns: string,
  ids: readonly string[],
): Promise<Row[]> {
  return fetchAllRowsByIds<Row>(
    ids,
    (batch) => (from, to) =>
      idReadSelect(client, 'inventory_items', columns)
        .eq('organization_id', organizationId)
        .in('id', batch)
        .order('id', { ascending: true })
        .range(from, to) as PromiseLike<PageResult<Row>>,
  );
}

// ── The walk, as one object (the hook of the screens is a thin wrapper of this) ─────────────────────────────

/**
 * The walk of one long list and its presses of "Load more". A screen `begin`s a walk with the reader of the next
 * pages (it holds the filters, the sort and the organization the walk started with) and `clear`s it when a new
 * answer replaces the list; a page that arrives after either is dropped, whatever it holds. One page loads at a
 * time. A failed page keeps the cursor (the same press tries it again); a refused cursor asks to start again.
 */
export class PagedWalkController<Row extends { id: string }> {
  private generation = 0;
  private current: PagedWalk | null = null;
  private reader: ((cursor: string) => Promise<PagedPage<Row>>) | null = null;

  constructor(
    private sink: {
      /** The walk changed (null: there is none). */
      onWalk: (walk: PagedWalk | null) => void;
      /** The rows of an arriving page, in order. */
      onRows: (rows: Row[]) => void;
    } = { onWalk: () => {}, onRows: () => {} },
  ) {}

  /** Where the walk and the rows go (a screen sets its latest handlers after each render). */
  setSink(sink: { onWalk: (walk: PagedWalk | null) => void; onRows: (rows: Row[]) => void }): void {
    this.sink = sink;
  }

  get walk(): PagedWalk | null {
    return this.current;
  }

  begin(walk: PagedWalk, readPage: (cursor: string) => Promise<PagedPage<Row>>): void {
    this.generation += 1;
    this.reader = readPage;
    this.set(walk);
  }

  clear(): void {
    this.generation += 1;
    this.reader = null;
    this.set(null);
  }

  /** One press of Load more (or Try again). Resolves when the page has been taken or dropped. */
  async loadMore(): Promise<void> {
    const readPage = this.reader;
    if (!this.current || !readPage) return;
    const started = walkMoreStarted(this.current);
    if (!started) return;
    const gen = this.generation;
    this.set(started.walk);
    try {
      const page = await readPage(started.cursor);
      if (gen !== this.generation) return;
      const arrived = walkMoreArrived(started.walk, page.answer);
      // a page in another mode than the walk began in is not added: the list changed under the walk
      if (arrived.more !== 'again') this.sink.onRows(page.rows);
      this.set(arrived);
    } catch (err) {
      if (gen !== this.generation) return;
      this.set(walkMoreFailed(started.walk, err));
    }
  }

  private set(walk: PagedWalk | null): void {
    this.current = walk;
    this.sink.onWalk(walk);
  }
}
