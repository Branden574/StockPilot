/**
 * TABLE / GRID ON THE ITEMS AND BOOKS TABS (F13).
 *
 * The Grid is a second look at the same page of rows: the same 50 a page, the
 * same selection, the same group cards, the same stored thumbnails. Pure, so
 * the rules run in a test with a fake store.
 *
 *  - The words are the web's: "Table" and "Grid" (the web's Show as control).
 *  - The choice is kept per tab, on the device, under a device-level key (not
 *    the account-scoped 'workspace.' prefix), like the web's view cookie. A new
 *    device shows the list.
 *  - Columns: 2 on an iPhone, 3 on an iPad mini, 4 on larger iPads, from the
 *    window's shorter side, so a turn of the device keeps the same count.
 */

import { shouldStackRow } from './dynamic-type-layout';

export type ListViewMode = 'list' | 'grid';
export type ListViewTab = 'items' | 'books';

/** The two segments' words. The list is called Table, as on the web. */
export const LIST_VIEW_LABELS: Readonly<Record<ListViewMode, string>> = {
  list: 'Table',
  grid: 'Grid',
};

/** The group's spoken name, the web's own words for its control. */
export const LIST_VIEW_GROUP_LABEL = 'Show as';

export interface ListViewStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
}

export function listViewKey(tab: ListViewTab): string {
  return `stockpilot.list-view.${tab}.v1`;
}

/** Grid only for exactly "grid"; anything else is the list. */
export function parseListView(raw: string | null | undefined): ListViewMode {
  return raw === 'grid' ? 'grid' : 'list';
}

export async function loadListView(
  storage: ListViewStorage,
  tab: ListViewTab,
): Promise<ListViewMode> {
  try {
    return parseListView(await storage.getItem(listViewKey(tab)));
  } catch {
    return 'list';
  }
}

/** Best effort: a storage fault must not reach the screen. */
export async function saveListView(
  storage: ListViewStorage,
  tab: ListViewTab,
  mode: ListViewMode,
): Promise<void> {
  try {
    await storage.setItem(listViewKey(tab), mode);
  } catch {
    // The choice still holds for this visit.
  }
}

/** Shorter side (points) from which an iPad mini, then a larger iPad, is taken. */
const IPAD_MINI_SHORT_SIDE = 600;
const LARGER_IPAD_SHORT_SIDE = 800;

/**
 * The Grid's column count (F13.3), or ONE full-width column at the
 * accessibility text sizes (docket N93): a two-column card is too narrow for
 * its words there and iOS broke them mid-word ("Unplac/ed", "Wareho/use").
 * Same threshold as every other accessibility-only layout
 * (`shouldStackRow`); a missing or invalid scale is the default size.
 */
export function gridColumnsFor(
  windowWidth: number,
  windowHeight: number,
  fontScale?: number | null,
): 1 | 2 | 3 | 4 {
  if (shouldStackRow(fontScale)) return 1;
  const short = Math.min(windowWidth, windowHeight);
  if (short >= LARGER_IPAD_SHORT_SIDE) return 4;
  if (short >= IPAD_MINI_SHORT_SIDE) return 3;
  return 2;
}

/**
 * The photo's side inside a card (docket N93). At the accessibility text
 * sizes the Grid is one full-width column, and a photo as wide as the screen
 * would push the card's words a screen away; it stops at a fixed side there.
 * Every other size keeps the photo as wide as the card's room.
 */
export const STACKED_THUMB_MAX = 160;
export function gridThumbSize(args: { room: number; stacked: boolean }): number {
  return args.stacked ? Math.min(args.room, STACKED_THUMB_MAX) : args.room;
}

/** One cell's width: the row's room less the gaps, shared out, rounded down. */
export function gridCellWidth(args: {
  windowWidth: number;
  columns: number;
  sidePadding: number;
  gap: number;
}): number {
  const room = args.windowWidth - args.sidePadding * 2 - args.gap * (args.columns - 1);
  return Math.max(1, Math.floor(room / args.columns));
}

/** The list header's spoken name, for the same group as a card. */
export function groupCellAccessibilityLabel(args: {
  expanded: boolean;
  name: string;
  subtitle: string;
  /** Set when the figures cover the loaded rows only. */
  partialTotal?: number;
  /** N57: the racks its records sit on ("Racks A3, B1 +2"), when known. */
  places?: string | null;
}): string {
  const tail =
    args.partialTotal === undefined ? '' : ` shown, at least ${args.partialTotal} on hand`;
  const places = args.places ? `, ${args.places}` : '';
  return `${args.expanded ? 'Collapse' : 'Expand'} ${args.name}, ${args.subtitle}${tail}${places}`;
}

/**
 * A record card's spoken name (N57): the name, its secondary line, where the
 * stock sits and the site, then the count and the status. The place and the
 * site are separate phrases here; the card joins them with a dot.
 */
export function recordCellAccessibilityLabel(args: {
  name: string;
  sub: string | null;
  place: string | null;
  site: string | null;
  quantity: number;
  status: string;
}): string {
  return [args.name, args.sub, args.place, args.site, `${args.quantity} on hand`, args.status]
    .map((p) => (p ?? '').trim())
    .filter(Boolean)
    .join(', ');
}
