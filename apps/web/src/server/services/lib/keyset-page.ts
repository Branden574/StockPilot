import 'server-only';

import { toInventoryClientRows, type InventoryClientRow } from '@/lib/inventory/client-row';
import {
  KEYSET_PAGE_ROWS,
  KEYSET_PAGE_UNITS,
  KeysetCursorRefusedError,
  KeysetUnavailableError,
  type KeysetAnswer,
  type KeysetSort,
  type KeysetView,
} from '@/lib/inventory/keyset-read';
import { expandPlacementRows } from '@/lib/placements';

import type { ServiceContext } from '../context';
import type { InventoryService, ItemListFilters } from '../inventory';
import type { ItemImagesService } from '../item-images';
import { getItemTrends } from '../movements';

import { displayGroupFields, readDisplayGroupsByItemIds } from './display-groups';
import { readPlannedPage } from './planned-page';

/**
 * One page of a list past the web cap, read for the table (F11-6 step b). The ids and the unit keys come from
 * inventory_list_page through the caller's own client (InventoryService.listKeysetPage); the full rows are then
 * read BY ID with the same client, in the page's order, and given what the live page gives its rows: the
 * primary image, the placement lines (one table row per rack), the display group, the 14-day trend.
 *
 * The caller decides what a failure means:
 *   KeysetUnavailableError   the function is not in the database: keep today's fixed slices, log once.
 *   KeysetCursorRefusedError the cursor was refused: tell the person to start again from the top.
 * NOT A SNAPSHOT: a row edited between two pages can move across the cursor; the table drops an item it
 * already shows.
 */
export interface KeysetPageRows {
  mode: KeysetAnswer['mode'];
  ceiling: number;
  total: number;
  next: string | null;
  /** The table's rows: one per rack line of each item, in the page's order. */
  rows: Array<InventoryClientRow<Record<string, unknown>> & Record<string, unknown>>;
  /** Trend series of the page's items, keyed by item id (a flat, unmoved trend is simply absent). */
  trends: Record<string, { qtySeries: number[]; moveSeries: number[] }>;
  /** The stock in other warehouses could not be read (0371): the page says the figures are partial. */
  elsewhereUnavailable: boolean;
}

export async function readKeysetPageRows(args: {
  /** The member's own context: every read below goes through its client (never the admin client). */
  ctx: ServiceContext;
  inventorySvc: InventoryService;
  imagesSvc: ItemImagesService;
  viewFilters: ItemListFilters;
  view: KeysetView;
  sort: KeysetSort;
  cursor: string | null;
  units?: number;
  rows?: number;
}): Promise<KeysetPageRows> {
  const answer = await args.inventorySvc.listKeysetPage(args.viewFilters, {
    view: args.view,
    sort: args.sort,
    cursor: args.cursor,
    units: args.units ?? KEYSET_PAGE_UNITS,
    rows: args.rows ?? KEYSET_PAGE_ROWS,
  });
  const ids = answer.rows.map((r) => r.id);
  const read = await readPlannedPage(args.inventorySvc, args.viewFilters, ids, {
    total: answer.total,
    valueOnHand: 0,
  });
  const itemIds = read.items.map((i) => i.id);
  const [trends, imagesById, placementMap, displayGroups] = await Promise.all([
    getItemTrends(
      read.items.map((i) => ({ id: i.id, quantityOnHand: i.quantity_on_hand })),
      { ctx: args.ctx },
    ),
    args.imagesSvc.primaryImagesWithThumbsForItems(itemIds),
    // The Items list draws one line per rack; the Books list has no placement lines (its rack cell reads
    // the book's own fields), as the Books page itself.
    args.view === 'items' ? args.inventorySvc.placementBreakdown(itemIds) : Promise.resolve(new Map()),
    readDisplayGroupsByItemIds(args.ctx.supabase, args.ctx.organizationId, itemIds),
  ]);
  const withImages = read.items.map((i) => {
    const cf = (i as { custom_fields?: Record<string, unknown> | null }).custom_fields;
    const cfThumb =
      cf && typeof cf === 'object' && typeof cf.thumbnail_url === 'string' ? (cf.thumbnail_url as string) : null;
    const img = imagesById.get(i.id);
    return {
      ...i,
      image_url: img?.url ?? cfThumb ?? null,
      image_thumb_url: img?.thumbUrl ?? null,
      image_lqip: img?.lqip ?? null,
      ...displayGroupFields(displayGroups.get(i.id)),
    };
  });
  const clientRows = toInventoryClientRows(withImages);
  const rows = (
    args.view === 'items' ? expandPlacementRows(clientRows, placementMap) : clientRows
  ) as KeysetPageRows['rows'];
  const trendsOut: KeysetPageRows['trends'] = {};
  for (const [id, t] of trends) trendsOut[id] = t;
  return {
    mode: answer.mode,
    ceiling: answer.ceiling,
    total: answer.total,
    next: answer.next,
    rows,
    trends: trendsOut,
    elsewhereUnavailable: read.elsewhereUnavailable,
  };
}

/**
 * The first page of a list past the cap for a page render, or null when the page must keep today's fixed slices:
 * the function is missing (one log line, nothing shown to the person) or the read failed (one log line). The list
 * never depends on the function being live. A refused cursor cannot happen on a first page (there is none).
 */
export async function tryKeysetFirstPage(
  args: Omit<Parameters<typeof readKeysetPageRows>[0], 'cursor' | 'ctx'> & {
    /** The member's own context, asked for only when the paged read is tried. */
    getCtx: () => Promise<ServiceContext>;
    logLabel: string;
  },
): Promise<KeysetPageRows | null> {
  try {
    const { getCtx, logLabel: _logLabel, ...rest } = args;
    return await readKeysetPageRows({ ...rest, ctx: await getCtx(), cursor: null });
  } catch (err) {
    if (err instanceof KeysetUnavailableError) {
      // One line, not one per render: a page is rendered again for each prefetch and refresh, and the cause (the
      // function is not in the database yet) does not change between them.
      const now = Date.now();
      const last = lastMissingFunctionWarnAt.get(args.logLabel) ?? 0;
      if (now - last >= MISSING_FUNCTION_WARN_EVERY_MS) {
        lastMissingFunctionWarnAt.set(args.logLabel, now);
        console.warn(`${args.logLabel} the paged list read is not in the database yet; keeping the fixed pages:`, err.message);
      }
    } else {
      console.warn(`${args.logLabel} the paged list read failed; keeping the fixed pages:`, err);
    }
    return null;
  }
}

const MISSING_FUNCTION_WARN_EVERY_MS = 60_000;
const lastMissingFunctionWarnAt = new Map<string, number>();
/** For tests: forget when the missing-function line was last written. */
export function resetKeysetWarnThrottleForTests(): void {
  lastMissingFunctionWarnAt.clear();
}

export { KeysetCursorRefusedError, KeysetUnavailableError };
