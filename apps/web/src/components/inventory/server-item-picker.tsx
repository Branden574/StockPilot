'use client';

import { Command } from 'cmdk';
import { Check, ChevronsUpDown, Loader2, Search } from 'lucide-react';
import * as React from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  ITEM_PICKER_MIN_QUERY,
  itemPickerSearchUrl,
  type ItemPickerSet,
} from '@/lib/item-picker-sets';
import { itemPickerCutCopy } from '@/lib/list-limit-copy';
import { cn } from '@/lib/utils';

/**
 * The shared item picker (docket F11 piece 1). Five screens used to read the
 * first 500 or 1,000 items into the browser and let the person choose only
 * among those, so past that number an item could not be chosen by any means.
 * They now share this one piece: type 2 or more characters and the SERVER
 * answers (/api/items/search, the member's own rows, scoped as every item list
 * is); fewer and the rows the page loaded answer; a failed request falls back
 * to the loaded rows and says so. The model is the purchase order form's
 * ItemPicker (components/po/po-form.tsx), and the popover, rows and fonts are
 * drawn the same way, so Classic and the glass appearance treat it alike.
 *
 * The picker is not a gate: every write that takes the chosen item checks it
 * again on the server.
 */

/** What a picker row needs of an item. */
export interface PickerItem {
  id: string;
  sku: string | null;
  name: string;
  unit_cost?: number;
  /** `inventory_items.item_type`, to mark a book row. */
  itemType?: string | null;
  barcode?: string | null;
}

/** The `?slim=1` row /api/items/search returns. */
interface SlimSearchRow {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  item_type: string;
  unit_cost: number;
}

function toPickerItem(r: SlimSearchRow): PickerItem {
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    unit_cost: Number(r.unit_cost) || 0,
    itemType: r.item_type,
    barcode: r.barcode,
  };
}

/** Trailing debounce: a burst of keystrokes is one request. */
const SEARCH_DEBOUNCE_MS = 250;

export interface ServerItemSearch {
  query: string;
  setQuery: (q: string) => void;
  /** The rows to draw for what is typed. */
  rows: PickerItem[];
  /** The server has been asked and has not answered yet. */
  pending: boolean;
  /** The request failed; `rows` are the loaded rows, filtered. */
  failed: boolean;
  /** The typed text is long enough that the server is the one answering. */
  usingServer: boolean;
  /** The sentence that says the loaded rows are the first of more, or null. */
  cutCopy: string | null;
}

/**
 * The picker's whole behaviour, apart from how it is drawn: the purchase order
 * form's rules (server for 2+ characters, loaded rows below that and when a
 * request fails, a late answer never replaces a newer one) in one place, for
 * the popover below and for the Accounts page's inline box.
 *
 * `emptyList`: what an empty box shows - the loaded rows (a popover that opens
 * on a list) or nothing (an inline box that lists once something is typed).
 */
export function useServerItemSearch({
  set,
  active,
  items,
  itemsTotal,
  excludeIds,
  emptyList = 'loaded',
}: {
  set: ItemPickerSet;
  /** False while the picker is closed: no request, no stale rows. */
  active: boolean;
  items: PickerItem[];
  /** How many items the screen's set holds; the loaded rows may be fewer. */
  itemsTotal?: number;
  excludeIds?: ReadonlySet<string>;
  emptyList?: 'loaded' | 'none';
}): ServerItemSearch {
  const [query, setQuery] = React.useState('');
  const [results, setResults] = React.useState<PickerItem[] | null>(null);
  const [searching, setSearching] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  /** Monotonic request id: an answer that is not the latest is dropped. */
  const seqRef = React.useRef(0);

  const trimmed = query.trim();
  const usingServer = trimmed.length >= ITEM_PICKER_MIN_QUERY;

  React.useEffect(() => {
    if (!active || !usingServer) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- async fetch lifecycle: drop stale rows the instant the query stops being a server query
      setResults(null);
      setSearching(false);
      setFailed(false);
      return;
    }
    // Mark the rows stale the instant the query changes.
    setSearching(true);
    setFailed(false);
    const seq = ++seqRef.current;
    const ac = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(itemPickerSearchUrl(set, trimmed), { signal: ac.signal });
        if (!res.ok) throw new Error(`item search failed (${res.status})`);
        const body = (await res.json()) as { items?: SlimSearchRow[] };
        if (seq !== seqRef.current) return;
        setResults((body.items ?? []).map(toPickerItem));
        setSearching(false);
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        if (seq !== seqRef.current) return;
        // Degrade, never blank the picker out: the loaded rows, and say so.
        setResults(null);
        setSearching(false);
        setFailed(true);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [active, usingServer, trimmed, set]);

  const localFiltered = React.useMemo(() => {
    const q = trimmed.toLowerCase();
    if (!q) return emptyList === 'loaded' ? items : [];
    return items.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        (i.sku ?? '').toLowerCase().includes(q) ||
        (i.barcode ?? '').toLowerCase().includes(q),
    );
  }, [items, trimmed, emptyList]);

  const rows = React.useMemo(() => {
    const base = usingServer && !failed ? (results ?? []) : localFiltered;
    return excludeIds && excludeIds.size > 0 ? base.filter((i) => !excludeIds.has(i.id)) : base;
  }, [usingServer, failed, results, localFiltered, excludeIds]);

  return {
    query,
    setQuery,
    rows,
    pending: usingServer && searching && !failed,
    failed: usingServer && failed,
    usingServer,
    cutCopy: usingServer ? null : itemPickerCutCopy(items.length, itemsTotal ?? items.length),
  };
}

/** The words shown when a search request failed. */
export const ITEM_SEARCH_UNAVAILABLE_COPY =
  'Search is unavailable — showing items from this page only.';

// Menu rows at the redesign's 13 px with the neutral highlight, at least 32 px
// tall and 44 px on a phone (the purchase order form's picker rows).
const ROW = cn(
  'flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-[13px] outline-none max-sm:min-h-11',
  'data-[selected=true]:bg-muted data-[selected=true]:text-foreground',
);

export interface ServerItemPickerProps {
  /** Which screen's set of items this offers (lib/item-picker-sets.ts). */
  set: ItemPickerSet;
  /** The trigger's id, for the field's <Label htmlFor>. */
  id?: string;
  /** The rows the page loaded: the empty-box list and the fallback. */
  items: PickerItem[];
  /** How many items the set holds, when the loaded rows may be fewer. */
  itemsTotal?: number;
  /** The chosen item's id, or null. */
  value: string | null;
  /** What the trigger says for the chosen item (the parent knows it). */
  valueLabel?: string | null;
  onPick: (item: PickerItem) => void;
  placeholder?: string;
  disabled?: boolean;
  excludeIds?: ReadonlySet<string>;
}

/** `SKU — name`, the label every picker trigger and row of the screens shows. */
export function itemPickerLabel(i: PickerItem): string {
  return i.sku ? `${i.sku} — ${i.name}` : i.name;
}

export function ServerItemPicker({
  set,
  id,
  items,
  itemsTotal,
  value,
  valueLabel,
  onPick,
  placeholder = 'Pick an item…',
  disabled,
  excludeIds,
}: ServerItemPickerProps) {
  const [open, setOpen] = React.useState(false);
  const search = useServerItemSearch({ set, active: open, items, itemsTotal, excludeIds });
  const { query, setQuery, rows, pending, failed, cutCopy } = search;

  const chosen = value ? (items.find((i) => i.id === value) ?? null) : null;
  const label = valueLabel ?? (chosen ? itemPickerLabel(chosen) : null);

  function pick(item: PickerItem) {
    onPick(item);
    setQuery('');
    setOpen(false);
  }

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) setQuery('');
      }}
    >
      {/* Drawn as the form's own fields (the shared Input's box): 32 px on a
          desktop, 44 px on a phone, the stronger hairline and the app's focus
          ring. */}
      <PopoverTrigger
        type="button"
        id={id}
        disabled={disabled}
        className={cn(
          'bg-card border-line-strong flex h-8 w-full min-w-0 items-center gap-2 rounded-md border px-2.5 text-left text-[13px] outline-none transition-colors max-sm:h-11',
          'hover:bg-muted focus-visible:ring-ring focus-visible:ring-offset-background focus-visible:ring-2 focus-visible:ring-offset-2',
          'data-[state=open]:border-foreground/40 disabled:cursor-not-allowed disabled:opacity-50',
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          {label ? (
            <span className="text-foreground">{label}</span>
          ) : (
            <span className="text-muted-foreground">{placeholder}</span>
          )}
        </span>
        <ChevronsUpDown aria-hidden className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
      </PopoverTrigger>

      <PopoverContent className="w-[min(480px,calc(100vw-1rem))] p-0" align="start" sideOffset={4}>
        <Command label="Search items" shouldFilter={false} className="bg-popover overflow-hidden rounded-lg">
          <div className="border-border flex items-center gap-2 border-b px-3 py-2">
            <Search aria-hidden className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
            <Command.Input
              autoFocus
              value={query}
              onValueChange={setQuery}
              placeholder="Search by name or SKU…"
              // 16 px below sm so iOS does not zoom into the field.
              className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[13px] outline-none max-sm:text-base"
            />
            {pending && (
              <Loader2
                aria-label="Searching"
                className="text-muted-foreground h-3.5 w-3.5 shrink-0 animate-spin"
              />
            )}
          </div>
          <Command.List className="max-h-[280px] overflow-y-auto p-1.5">
            {failed && (
              <p role="status" className="text-warning px-2 py-1.5 text-[12px]">
                {ITEM_SEARCH_UNAVAILABLE_COPY}
              </p>
            )}
            {cutCopy && (
              <p className="text-muted-foreground px-2 py-1.5 text-[12px]">{cutCopy}</p>
            )}
            {pending && rows.length === 0 && (
              <p role="status" className="text-muted-foreground py-6 text-center text-[13px]">
                Searching…
              </p>
            )}
            {!pending && rows.length === 0 && (
              <Command.Empty className="text-muted-foreground py-6 text-center text-[13px]">
                No matches.
              </Command.Empty>
            )}
            {rows.map((i) => (
              <Command.Item
                key={i.id}
                value={i.id}
                keywords={[i.sku ?? '', i.name]}
                onSelect={() => pick(i)}
                className={ROW}
              >
                {i.id === value ? (
                  <Check aria-hidden className="mr-2 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <span className="mr-2 inline-block h-3.5 w-3.5 shrink-0" />
                )}
                {i.sku && (
                  <span className="text-muted-foreground mr-2 shrink-0 font-mono text-[11.5px]">
                    {i.sku}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate">{i.name}</span>
                {i.itemType === 'book' && (
                  <span className="border-line-strong text-muted-foreground ml-2 shrink-0 rounded-full border px-1.5 text-[11px] leading-4">
                    Book
                  </span>
                )}
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
