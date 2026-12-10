/**
 * Filtered cycle counts (F14): the filter a count is started from, and every
 * sentence the web, the phone, the server and the count sheet say about it,
 * so no platform words it differently.
 *
 * A filtered count is one warehouse, a choice of types ("Items and books",
 * "Items only", "Books only") and either any quantity or "fewer than N on
 * hand", checked for each record on its own. The database stores the filter
 * on the count header (`cycle_counts.filter_criteria`, shape v1 below) when
 * the count starts, and never changes it afterwards.
 *
 * The stored shape holds NO totals. A total (records, books, items) is always
 * worked out from the lines the reader may see, so a reader who sees 15 of 18
 * lines is never told 18. Do not add totals to this type.
 */

/** The three type choices, in the order the forms show them. */
export const COUNT_FILTER_TYPES = ['both', 'items', 'books'] as const;
export type CountFilterTypes = (typeof COUNT_FILTER_TYPES)[number];

/** The filter a count was started from (`cycle_counts.filter_criteria`, v1). */
export interface CountFilterCriteria {
  v: 1;
  kind: 'filter';
  /** The warehouse the filter was applied to. Labels resolve names by THIS id. */
  warehouseId: string;
  /** The warehouse's name when the count started (at most 200 characters). */
  warehouseName: string | null;
  types: CountFilterTypes;
  /** "Fewer than this many on hand", or null for any quantity. */
  below: number | null;
}

/** Smallest and largest threshold the apps accept (the database allows more). */
export const COUNT_FILTER_THRESHOLD_MIN = 1;
export const COUNT_FILTER_THRESHOLD_MAX = 1_000_000;
/** The editable example the forms start with. */
export const COUNT_FILTER_THRESHOLD_DEFAULT = 10;

export const COUNT_FILTER_THRESHOLD_COPY = 'Enter a whole number from 1 to 1,000,000.';

/** Preview rows per page, on both apps. */
export const COUNT_FILTER_PREVIEW_PAGE_SIZE = 25;
/** The furthest the preview pages; the count itself still holds every match. */
export const COUNT_FILTER_PREVIEW_MAX_OFFSET = 100_000;

/** Said when a start ran into another start with the same key, or ran out of time. */
export const COUNT_FILTER_STILL_STARTING_COPY =
  'The count is still starting. Wait a moment, then select Start count again: it will not make a second count.';

const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

function isTypes(v: unknown): v is CountFilterTypes {
  return typeof v === 'string' && (COUNT_FILTER_TYPES as readonly string[]).includes(v);
}

/**
 * The stored criteria, or null for anything that is not a v1 filter (every
 * count started any other way, older rows, a shape from a newer build).
 * Tolerant: accepts the JSON value or its text; ignores unknown keys.
 */
export function parseCountFilterCriteria(json: unknown): CountFilterCriteria | null {
  let raw: unknown = json;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== 1 || o.kind !== 'filter') return null;
  if (typeof o.warehouseId !== 'string' || o.warehouseId.trim() === '') return null;
  if (!isTypes(o.types)) return null;

  let below: number | null = null;
  if (o.below !== null && o.below !== undefined) {
    const n = typeof o.below === 'number' ? o.below : typeof o.below === 'string' ? Number(o.below) : NaN;
    if (!Number.isFinite(n) || n <= 0) return null;
    below = n;
  }

  return {
    v: 1,
    kind: 'filter',
    warehouseId: o.warehouseId,
    warehouseName: typeof o.warehouseName === 'string' ? o.warehouseName : null,
    types: o.types,
    below,
  };
}

/**
 * A typed or numeric threshold as a whole number from 1 to 1,000,000, or null.
 * Typed text must be digits only (spaces around it are fine): "9.5", "1e3"
 * and "1,000" are refused rather than guessed at.
 */
export function parseCountFilterThreshold(raw: unknown): number | null {
  let n: number;
  if (typeof raw === 'number') {
    n = raw;
  } else if (typeof raw === 'string') {
    const t = raw.trim();
    if (!/^\d+$/.test(t)) return null;
    n = Number(t);
  } else {
    return null;
  }
  if (!Number.isInteger(n) || n < COUNT_FILTER_THRESHOLD_MIN || n > COUNT_FILTER_THRESHOLD_MAX) return null;
  return n;
}

/** The threshold field's error, or null when it is fine. */
export function countFilterThresholdError(raw: unknown): string | null {
  return parseCountFilterThreshold(raw) === null ? COUNT_FILTER_THRESHOLD_COPY : null;
}

/** "Items and books" / "Items only" / "Books only". */
export function countFilterTypesLabel(types: CountFilterTypes): string {
  if (types === 'books') return 'Books only';
  if (types === 'items') return 'Items only';
  return 'Items and books';
}

/** "Any quantity" / "Under 10 units" / "Under 1 unit", with " at start" for a saved count. */
export function countFilterQuantityLabel(below: number | null, opts: { atStart?: boolean } = {}): string {
  if (below === null) return 'Any quantity';
  const unit = below === 1 ? 'unit' : 'units';
  return `Under ${fmt.format(below)} ${unit}${opts.atStart ? ' at start' : ''}`;
}

/** "Books only · Under 10 units" (the count sheet's Filters line passes atStart). */
export function countFilterDescription(
  types: CountFilterTypes,
  below: number | null,
  opts: { atStart?: boolean } = {},
): string {
  return `${countFilterTypesLabel(types)} · ${countFilterQuantityLabel(below, opts)}`;
}

/**
 * The name of the warehouse the filter was applied to.
 *
 * Resolved by `criteria.warehouseId` (the current name, when the reader can
 * see it), else the name stored at start. Never by the count header's
 * warehouse: the label describes what was filtered, so it must not borrow a
 * name from anywhere else.
 */
export function countFilterWarehouseName(
  c: CountFilterCriteria,
  warehouseNameById?: (id: string) => string | null | undefined,
): string {
  const current = warehouseNameById?.(c.warehouseId)?.trim();
  if (current) return current;
  return c.warehouseName?.trim() || 'Warehouse unavailable';
}

/** "Warehouse A · Books only · Under 10 units at start", for the detail page and the phone. */
export function countFilterLabel(
  c: CountFilterCriteria,
  warehouseNameById?: (id: string) => string | null | undefined,
): string {
  return `${countFilterWarehouseName(c, warehouseNameById)} · ${countFilterDescription(c.types, c.below, { atStart: true })}`;
}

function plural(n: number, one: string, many: string): string {
  return `${fmt.format(n)} ${n === 1 ? one : many}`;
}

/**
 * The preview's headline: "18 records to count · 7 books and 11 items."
 * A part that is zero is left out; with books off, no types are named.
 */
export function countFilterMatchSentence(
  total: number,
  books: number,
  items: number,
  booksOffered: boolean,
): string {
  if (total <= 0) return 'No records to count.';
  const head = `${plural(total, 'record', 'records')} to count`;
  if (!booksOffered) return `${head}.`;
  const parts: string[] = [];
  if (books > 0) parts.push(plural(books, 'book', 'books'));
  if (items > 0) parts.push(plural(items, 'item', 'items'));
  return parts.length ? `${head} · ${parts.join(' and ')}.` : `${head}.`;
}

/** The preview's zero state body, naming the warehouse and filters applied. */
export function countFilterZeroPreview(
  warehouseName: string,
  types: CountFilterTypes,
  below: number | null,
): string {
  return `No records in ${warehouseName} match ${countFilterDescription(types, below)}. Change the filters above, or choose another warehouse.`;
}

/** Said when the start itself found nothing (stock moved after the preview). */
export function countFilterNothingMatchedAtStart(
  warehouseName: string,
  types: CountFilterTypes,
  below: number | null,
): string {
  return `Nothing matched when the count started: ${warehouseName} · ${countFilterDescription(types, below)}. Stock may have changed since the preview. Change the filters and try again.`;
}
