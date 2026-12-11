'use client';

import { Search } from 'lucide-react';
import * as React from 'react';

import { Input } from '@/components/ui/input';
import {
  buildLocationGrid,
  crateOnRackDetail,
  filterLocationGrid,
  locationTileName,
  type LocationGridOption,
  type LocationGridSection,
} from '@/lib/locations/location-grid';
import { cn } from '@/lib/utils';

/**
 * THE RACK GRID PICKER (N64). Replaces the long "To location" dropdown in the
 * put-away and move dialogs (Place from staging, bulk Place, Move stock) with
 * large tiles: racks in rows by aisle in natural order, then crates (each with
 * the rack it sits on), then sites. A search box on top narrows it as you type.
 *
 * It only arranges what the dialog offers (`options`); it decides nothing
 * about which places may be offered. `onChange` receives an option id, or
 * `newAction.value` for the dialog's "+ New rack" entry, exactly what the old
 * Select's onValueChange received, so every dialog keeps its own pick logic
 * (the crate-on-rack switch included).
 *
 * Accessibility: one `grid` named by the dialog's label, one `row` per aisle
 * with its `rowheader`, one `gridcell` per place named "Rack 28-A", "Crate
 * Gray #4, on rack 28-A" or "Site North Building". One tab stop (the chosen
 * tile, else the first); arrow keys move, Home and End go to a row's ends,
 * Enter or Space chooses. Escape in the search clears it and leaves the
 * dialog open; a second Escape closes the dialog as before.
 *
 * Looks: Classic from the utilities here; Liquid Glass from the inert
 * `data-glass` hooks (styles/liquid-glass/primitives.css).
 */
export interface LocationGridPickerProps {
  /** The id of the visible label ("To location"), which names the grid. */
  labelledBy: string;
  options: readonly LocationGridOption[];
  /** The chosen option id, `newAction.value`, or '' for none. */
  value: string;
  onChange: (id: string) => void;
  /** Places shown but not choosable (the move's source). */
  disabledIds?: readonly string[];
  /** This item's quantity already at a place, by location id (already loaded;
   *  never read per tile). */
  quantities?: Readonly<Record<string, number>>;
  /** The dialog's "+ New rack" entry, kept in its existing words. */
  newAction?: { value: string; label: string };
  /** Warehouse id -> name. When the options span several warehouses (Transfer
   *  stock), each warehouse's places sit under a heading with its name. */
  warehouseNames?: Readonly<Record<string, string>>;
  /** The warehouse shown first (the move's source warehouse). */
  firstWarehouseId?: string | null;
}

/** The search box's name and placeholder. */
export const SEARCH_RACKS = 'Search racks';

/**
 * For a dialog holding the grid: `<DialogContent onOpenAutoFocus={...}>`.
 * Radix focuses the first focusable field on open, and in these dialogs that
 * is often the search box. On a touch device (coarse pointer) that opens the
 * on-screen keyboard over half the dialog every time, so there the dialog
 * focuses its own frame instead; a mouse or keyboard keeps the default.
 */
export function keepTouchKeyboardClosed(event: Event) {
  if (typeof window === 'undefined' || !window.matchMedia?.('(pointer: coarse)').matches) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement | null)?.focus?.();
}

interface Position {
  row: number;
  col: number;
}

export function LocationGridPicker({
  labelledBy,
  options,
  value,
  onChange,
  disabledIds,
  quantities,
  newAction,
  warehouseNames,
  firstWarehouseId,
}: LocationGridPickerProps) {
  const [query, setQuery] = React.useState('');
  const [focusId, setFocusId] = React.useState<string | null>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const tileRefs = React.useRef(new Map<string, HTMLDivElement>());

  const all = React.useMemo(
    () => buildLocationGrid(options, { warehouseNames, firstWarehouseId }),
    [options, warehouseNames, firstWarehouseId],
  );
  const sections = React.useMemo(() => filterLocationGrid(all, query), [all, query]);
  const disabled = React.useMemo(() => new Set(disabledIds ?? []), [disabledIds]);

  // Every visible row, flattened across sections, for the arrow keys.
  const rows = React.useMemo(
    () => sections.flatMap((s) => s.rows.map((r) => r.options.map((o) => o.id))),
    [sections],
  );
  const where = React.useMemo(() => {
    const map = new Map<string, Position>();
    rows.forEach((ids, row) => ids.forEach((id, col) => map.set(id, { row, col })));
    return map;
  }, [rows]);

  // The one tab stop: the tile last focused, else the chosen one, else the
  // first that can be chosen.
  const tabStop =
    (focusId && where.has(focusId) ? focusId : null) ??
    (where.has(value) ? value : null) ??
    rows.flat().find((id) => !disabled.has(id)) ??
    rows[0]?.[0] ??
    null;

  // Keep the chosen tile in view when it changes (a crate switch, a reopen).
  // The groups re-order when the first warehouse changes, so that counts too.
  React.useEffect(() => {
    tileRefs.current.get(value)?.scrollIntoView?.({ block: 'nearest' });
  }, [value, firstWarehouseId]);

  // Escape in a non-empty search clears it. Radix's dialog listens for Escape
  // on the document in the capture phase, before any React handler, and
  // closes unless the event was already default-prevented; a capture listener
  // on the window runs first, so it can claim this one Escape.
  React.useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const input = searchRef.current;
      if (event.key !== 'Escape' || !input || event.target !== input || input.value === '') {
        return;
      }
      event.preventDefault();
      setQuery('');
    }
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  const registerTile = React.useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) tileRefs.current.set(id, el);
    else tileRefs.current.delete(id);
  }, []);

  function focusTile(id: string | undefined) {
    if (!id) return;
    setFocusId(id);
    tileRefs.current.get(id)?.focus();
  }

  function choose(id: string) {
    if (disabled.has(id)) return;
    onChange(id);
  }

  function onTileKeyDown(event: React.KeyboardEvent, id: string) {
    const pos = where.get(id);
    if (!pos) return;
    const row = rows[pos.row]!;
    let next: string | undefined;
    switch (event.key) {
      case 'ArrowRight':
        next = row[pos.col + 1] ?? rows[pos.row + 1]?.[0];
        break;
      case 'ArrowLeft':
        next = row[pos.col - 1] ?? rows[pos.row - 1]?.at(-1);
        break;
      case 'ArrowDown': {
        const below = rows[pos.row + 1];
        next = below ? (below[pos.col] ?? below.at(-1)) : undefined;
        break;
      }
      case 'ArrowUp': {
        const above = rows[pos.row - 1];
        next = above ? (above[pos.col] ?? above.at(-1)) : undefined;
        break;
      }
      case 'Home':
        next = event.ctrlKey ? rows[0]?.[0] : row[0];
        break;
      case 'End':
        next = event.ctrlKey ? rows.at(-1)?.at(-1) : row.at(-1);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        choose(id);
        return;
      default:
        return;
    }
    event.preventDefault();
    focusTile(next);
  }

  // The tiles are drawn by memoized sections (below), so a keystroke in the
  // dialog's Quantity or Notes redraws none of them. They get these two
  // handlers through stable wrappers that call the latest render's versions.
  const latest = React.useRef({ choose, onTileKeyDown });
  React.useLayoutEffect(() => {
    latest.current = { choose, onTileKeyDown };
  });
  const chooseTile = React.useCallback((id: string) => latest.current.choose(id), []);
  const tileKeyDown = React.useCallback(
    (event: React.KeyboardEvent, id: string) => latest.current.onTileKeyDown(event, id),
    [],
  );

  const hasOptions = all.length > 0;
  // "racks" is wrong where a site can be picked (the books' "rack, crate or
  // site" shortcut, any list carrying the warehouse's Site).
  const noun = all.some((s) => s.key === 'sites') ? 'places' : 'racks';
  const trimmed = query.trim();

  return (
    <div className="space-y-2" data-glass="loc-grid">
      {hasOptions && (
        <div className="relative">
          <Search
            aria-hidden
            className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
          />
          <Input
            ref={searchRef}
            type="search"
            aria-label={SEARCH_RACKS}
            placeholder={SEARCH_RACKS}
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-8"
          />
        </div>
      )}

      {!hasOptions ? (
        <p className="text-muted-foreground text-[12px]">No racks to choose from.</p>
      ) : (
        <div
          role="grid"
          aria-labelledby={labelledBy}
          data-glass="loc-grid-scroll"
          className="border-border bg-sunk max-h-[min(40dvh,20rem)] space-y-3 overflow-y-auto overscroll-contain rounded-md border p-2"
        >
          {sections.length === 0 ? (
            // A grid needs a row; this one only carries the sentence.
            <div role="row">
              <p role="gridcell" className="text-muted-foreground px-1 py-2 text-[12px]">
                No {noun} match &quot;{trimmed}&quot;.
              </p>
            </div>
          ) : (
            sections.map((section, i) => (
              <GridSection
                key={`${section.warehouseKey ?? ''}:${section.key}`}
                warehouseHeading={
                  section.warehouseTitle !== undefined &&
                  sections[i - 1]?.warehouseKey !== section.warehouseKey
                    ? section.warehouseTitle
                    : null
                }
                section={section}
                value={value}
                tabStop={tabStop}
                disabled={disabled}
                quantities={quantities}
                registerTile={registerTile}
                onChoose={chooseTile}
                onFocusTile={setFocusId}
                onTileKeyDown={tileKeyDown}
              />
            ))
          )}
        </div>
      )}

      {newAction && (
        <button
          type="button"
          aria-pressed={value === newAction.value}
          data-glass="loc-tile-new"
          onClick={() => onChange(newAction.value)}
          className={cn(
            'border-border text-foreground hover:bg-muted focus-visible:ring-ring flex min-h-11 w-full items-center rounded-md border border-dashed px-3 text-left text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2',
            value === newAction.value &&
              'border-accent bg-success-wash ring-accent border-solid ring-1',
          )}
        >
          {newAction.label}
        </button>
      )}
    </div>
  );
}

/** One section's rows of tiles. Memoized: it redraws only when its own rows,
 *  the choice, the tab stop, the disabled set or the quantities change. */
const GridSection = React.memo(function GridSection({
  section,
  warehouseHeading,
  value,
  tabStop,
  disabled,
  quantities,
  registerTile,
  onChoose,
  onFocusTile,
  onTileKeyDown,
}: {
  section: LocationGridSection;
  /** The warehouse's name, on its first section only (N102). */
  warehouseHeading: string | null;
  value: string;
  tabStop: string | null;
  disabled: ReadonlySet<string>;
  quantities?: Readonly<Record<string, number>>;
  registerTile: (id: string, el: HTMLDivElement | null) => void;
  onChoose: (id: string) => void;
  onFocusTile: (id: string) => void;
  onTileKeyDown: (event: React.KeyboardEvent, id: string) => void;
}) {
  // N121: the "Other" row of a racks section holds names that fit no aisle
  // pattern (an area like "Receiving Dock"). When a name in it is longer than
  // 7 letters the row gets the wide tile and the two-line wrap of crates and
  // sites; a narrow tile at 1280 px fits about 7 ("Rack 12", "Cage 12",
  // "Freezer" fit; "Rack 123", "Overflow", "Receiving" do not). An Other row of
  // short names ("100", "Rack 5") keeps the narrow tile, five to a row. Rack
  // names in aisle rows stay short and single-line.
  const wide = (row: LocationGridSection['rows'][number]) =>
    section.key !== 'racks' ||
    (row.key === 'other' && row.options.some((o) => o.name.trim().length > 7));
  const groupLabel =
    [section.warehouseTitle, section.title].filter(Boolean).join(', ') || undefined;
  return (
    <>
      {warehouseHeading !== null && (
        <div
          aria-hidden
          data-testid="loc-grid-warehouse"
          data-glass="loc-grid-warehouse"
          className="text-foreground border-border mb-2 border-b px-0.5 pb-1 text-[12px] font-semibold"
        >
          {warehouseHeading}
        </div>
      )}
      <div role="rowgroup" aria-label={groupLabel} className="space-y-1.5">
        {section.title && (
          // Named on the rowgroup; the visible heading is decoration.
          <div
            aria-hidden
            className="text-muted-foreground px-0.5 text-[11px] font-semibold uppercase tracking-wide"
          >
            {section.title}
          </div>
        )}
        {section.rows.map((row) => (
          <div key={row.key} role="row" className="flex items-start gap-2">
            {row.header !== null && (
              <div
                role="rowheader"
                className="text-muted-foreground w-9 shrink-0 truncate pt-3 text-right text-[11px] font-semibold tabular-nums"
                title={row.header}
              >
                {row.header}
              </div>
            )}
            <div
              className={cn(
                'grid min-w-0 flex-1 gap-1.5',
                wide(row)
                  ? 'grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]'
                  : 'grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))]',
              )}
            >
              {row.options.map((option) => {
                const selected = option.id === value;
                const isDisabled = disabled.has(option.id);
                const qty = quantities?.[option.id];
                const detail =
                  option.kind === 'unplaced'
                    ? 'off the rack, stock kept'
                    : crateOnRackDetail(option) || null;
                return (
                  <div
                    key={option.id}
                    ref={(el) => registerTile(option.id, el)}
                    role="gridcell"
                    tabIndex={option.id === tabStop ? 0 : -1}
                    aria-selected={selected}
                    aria-disabled={isDisabled || undefined}
                    aria-label={locationTileName(option, qty, section.warehouseTitle)}
                    data-glass="loc-tile"
                    data-selected={selected || undefined}
                    onClick={() => onChoose(option.id)}
                    onFocus={() => onFocusTile(option.id)}
                    onKeyDown={(e) => onTileKeyDown(e, option.id)}
                    className={cn(
                      'border-border bg-card text-foreground flex min-h-11 min-w-0 cursor-pointer select-none flex-col justify-center rounded-md border px-2 py-1 text-left transition-colors',
                      'hover:bg-muted focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2',
                      selected &&
                        'border-accent bg-success-wash ring-accent hover:bg-success-wash ring-1',
                      isDisabled && 'hover:bg-card cursor-not-allowed opacity-45',
                    )}
                  >
                    <span
                      className={cn(
                        'text-[14px] font-medium leading-tight',
                        // A rack name is short; a crate or site name may wrap
                        // to two lines rather than lose its end.
                        wide(row) ? 'line-clamp-2 break-words' : 'truncate',
                        selected && 'font-semibold',
                      )}
                    >
                      {option.name}
                    </span>
                    {(detail || (qty !== undefined && qty > 0)) && (
                      <span className="text-muted-foreground truncate text-[11px] leading-tight">
                        {[detail, qty !== undefined && qty > 0 ? `${qty} here` : null]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </>
  );
});
