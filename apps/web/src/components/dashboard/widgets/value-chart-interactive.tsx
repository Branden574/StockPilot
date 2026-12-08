'use client';

import { Loader2, X } from 'lucide-react';
import * as React from 'react';

import { BigChart } from '@/components/dashboard/big-chart';
import { ChartCard } from '@/components/dashboard/charts/chart-card';
import { FilterTrigger } from '@/components/patterns/filter-bar';
import { SegmentedTabs } from '@/components/patterns/segmented-tabs';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn, formatCurrency } from '@/lib/utils';

import { percentDelta } from './deltas';
import { TrendDelta } from './shared';
import type { DeltaToken } from './types';

/**
 * Interactive island for the dashboard "Inventory value" card (Unit C).
 *
 * SSR-FIRST: the card is seeded with the server's default 30-day / cost /
 * all-locations `initialSeries` (already computed by the dashboard loader) and
 * renders it with ZERO fetches on mount — the default view is identical to the
 * old static card and does not touch the load-perf fan-out. Every deviation
 * (basis toggle, location filter, Compare menu) fetches ON DEMAND from
 * GET /api/dashboard/value-series (Unit A), and returning to the exact default
 * restores the SSR seed rather than re-fetching it. The route answers manager
 * and above only, so the three controls are drawn only with `canChangeView`
 * (the page's copy of that check); everyone else keeps the default view.
 *
 * The endpoint (Unit A) has no dedicated single-line mode, so the PRIMARY line
 * for a non-default (basis, location) is sourced from `mode=previous` and its
 * "Current period" line — exactly the current window for that basis + warehouse.
 * That same fetch backs the "Previous period" comparison, so the two share a
 * cache entry. Comparisons overlay via BigChart's multi-series `series` prop
 * (Unit B) with the primary line first so it keeps the accent colour + legend.
 *
 * THE FIGURE (the reference value card's 30 px number and its "vs. 30 days
 * ago" delta) always describes the primary line on screen: in the default
 * view the key stats' own value and delta; after a change of basis or
 * location, that line's last point and its first-to-last delta; with a
 * comparison, the primary line of the overlay (the current period, or the
 * chosen basis). "By location" has no single primary line and a failed view
 * draws a fallback line, so neither shows a figure.
 */

type Basis = 'cost' | 'retail';
type CompareMode = 'previous' | 'locations' | 'retail_vs_cost';

interface Warehouse {
  id: string;
  name: string;
}

interface SeedPoint {
  value: number;
  label: string;
}

/** One labelled line as returned by the Unit A endpoint (`data` = number[]). */
interface FetchedSeries {
  label: string;
  data: number[];
}

/** Response shape of GET /api/dashboard/value-series (Unit A `ValueComparison`). */
interface ValueSeriesResponse {
  mode: CompareMode;
  days: number;
  basis: Basis;
  series: FetchedSeries[];
}

interface ChartPoint {
  value: number;
  label?: string;
}

interface ValueChartInteractiveProps {
  /** Server-rendered default line (cost / 30d / the topbar's warehouse). */
  initialSeries: SeedPoint[];
  /** Org warehouses for the location filter — already fetched by the page. */
  warehouses: Warehouse[];
  /** Topbar warehouse filter the seed was computed for (null = all locations). */
  initialWarehouseId: string | null;
  /**
   * The key stats' inventory value and delta for the default view (the seed's
   * scope, cost basis), so the card's figure and the stat strip never
   * disagree. Absent: read off the seed line's last point.
   */
  initialValue?: number;
  initialDelta?: DeltaToken;
  /**
   * Whether this member may change the view. The location filter, the basis
   * toggle and the Compare menu each read GET /api/dashboard/value-series,
   * which answers manager and above only; the dashboard page passes that
   * route's own check here. False: the default chart, and none of the three.
   */
  canChangeView: boolean;
  /** Applied to the outer card (the renderer's cell makes it fill the row). */
  className?: string;
}

const DAYS = 30;

const COMPARE_OPTIONS: Array<{ mode: CompareMode; label: string }> = [
  { mode: 'previous', label: 'Previous period' },
  { mode: 'locations', label: 'By location' },
  { mode: 'retail_vs_cost', label: 'Cost vs retail' },
];

const COMPARE_LABEL: Record<CompareMode, string> = {
  previous: 'Previous period',
  locations: 'By location',
  retail_vs_cost: 'Cost vs retail',
};

function buildUrl(mode: CompareMode, basis: Basis, warehouseId: string | null): string {
  const sp = new URLSearchParams({ mode, basis, days: String(DAYS) });
  if (warehouseId) sp.set('warehouseId', warehouseId);
  return `/api/dashboard/value-series?${sp.toString()}`;
}

/** Label of the line that should render FIRST (accent) for a given mode/basis. */
function primaryLabelFor(mode: CompareMode, basis: Basis): string | null {
  if (mode === 'previous') return 'Current period';
  if (mode === 'retail_vs_cost') return basis === 'retail' ? 'Retail (approx.)' : 'Cost';
  return null; // 'locations' — no single primary, keep the loader's order
}

/** Move the primary line to index 0 so BigChart paints it in the accent hue. */
function orderForDisplay(
  mode: CompareMode,
  basis: Basis,
  series: FetchedSeries[],
): FetchedSeries[] {
  const label = primaryLabelFor(mode, basis);
  if (!label) return series;
  const i = series.findIndex((s) => s.label === label);
  if (i <= 0) return series;
  return [series[i]!, ...series.slice(0, i), ...series.slice(i + 1)];
}

/** number[] → BigChart ChartPoint[]. */
function toPoints(data: number[]): ChartPoint[] {
  return data.map((value) => ({ value }));
}

/** Pull the current-window line out of a `mode=previous` response. */
function currentPeriodPoints(res: ValueSeriesResponse): ChartPoint[] {
  const cur =
    res.series.find((s) => s.label === 'Current period') ?? res.series[res.series.length - 1];
  return toPoints(cur?.data ?? []);
}

export function ValueChartInteractive({
  initialSeries,
  warehouses,
  initialWarehouseId,
  initialValue,
  initialDelta,
  canChangeView,
  className,
}: ValueChartInteractiveProps) {
  const initialPoints = React.useMemo<ChartPoint[]>(
    () => initialSeries.map((p) => ({ value: p.value, label: p.label })),
    [initialSeries],
  );

  const [basis, setBasis] = React.useState<Basis>('cost');
  const [warehouseId, setWarehouseId] = React.useState<string | null>(initialWarehouseId);
  const [compareMode, setCompareMode] = React.useState<CompareMode | null>(null);

  // Fetched, on-demand results. `single` is the last fetched primary line tagged
  // with the request URL it came from; `compare` the last fetched overlay. The
  // DEFAULT (cost · seed warehouse · no comparison) view is NOT stored here — it
  // is derived straight from the SSR seed below, so mount writes no state and
  // fires no fetch.
  const [single, setSingle] = React.useState<{ key: string; points: ChartPoint[] } | null>(null);
  const [compare, setCompare] = React.useState<ValueSeriesResponse | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Session cache keyed by request URL — re-selecting a (mode,basis,days,wh)
  // combination is instant and issues no second fetch.
  const cacheRef = React.useRef<Map<string, ValueSeriesResponse>>(new Map());

  const isDefault = compareMode === null && basis === 'cost' && warehouseId === initialWarehouseId;

  React.useEffect(() => {
    // DEFAULT view renders from the SSR seed (derived below) — nothing to fetch
    // and no synchronous state writes, so dashboard mount stays fetch-free.
    if (isDefault) return;

    let cancelled = false;
    const controller = new AbortController();
    const mode: CompareMode = compareMode ?? 'previous';
    const url = buildUrl(mode, basis, warehouseId);
    const cache = cacheRef.current;

    void (async () => {
      // Kept inside the async body (not the effect body) so it is not a
      // synchronous setState-in-effect; still runs before the awaited fetch so
      // the spinner shows immediately.
      setLoading(true);
      setError(null);
      try {
        let res = cache.get(url);
        if (!res) {
          const r = await fetch(url, {
            signal: controller.signal,
            headers: { accept: 'application/json' },
          });
          if (!r.ok) throw new Error(`value-series ${r.status}`);
          res = (await r.json()) as ValueSeriesResponse;
          cache.set(url, res);
        }
        if (cancelled) return;
        if (compareMode === null) {
          setSingle({ key: url, points: currentPeriodPoints(res) });
        } else {
          setCompare(res);
        }
      } catch (err) {
        if (cancelled || (err as { name?: string })?.name === 'AbortError') return;
        setError('Couldn’t load this view. Please try again.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [basis, warehouseId, compareMode, initialWarehouseId, isDefault]);

  // Derived single line. At the default view we always show the SSR seed
  // (no re-fetch). Off-default we prefer the last fetched primary line and
  // KEEP it while the next selection loads — rather than snapping back to the
  // cost/all-locations seed under a now-mismatched subtitle (the brief flash
  // the review flagged). The chart dims (below) whenever a fetch is in flight,
  // so a retained line reads as "updating", not final.
  const singlePoints = isDefault ? initialPoints : (single?.points ?? initialPoints);

  // Show the overlay only once THIS mode's data has arrived (guards against a
  // stale response from a previously-selected mode flashing in).
  const showCompare = compareMode !== null && compare !== null && compare.mode === compareMode;
  const chartSeries = showCompare
    ? orderForDisplay(compareMode, basis, compare.series).map((s) => ({
        label: s.label,
        data: toPoints(s.data),
      }))
    : null;

  // Loading/error belong to the on-demand fetch lifecycle; the seed view (default)
  // never surfaces either.
  const displayLoading = !isDefault && loading;
  const displayError = isDefault ? null : error;

  // The figure: the primary line on screen (see the file comment).
  const primaryLabel = showCompare ? primaryLabelFor(compareMode, basis) : null;
  const primaryLine: ChartPoint[] | null = chartSeries
    ? (chartSeries.find((s) => primaryLabel !== null && s.label === primaryLabel)?.data ?? null)
    : singlePoints;
  let figure: { value: number; delta: DeltaToken } | null = null;
  if (!displayError && primaryLine && primaryLine.length > 0) {
    const values = primaryLine.map((p) => p.value);
    figure =
      isDefault && initialValue != null
        ? { value: initialValue, delta: initialDelta ?? percentDelta(values) }
        : { value: values[values.length - 1]!, delta: percentDelta(values) };
  }

  const locationName = warehouseId
    ? (warehouses.find((w) => w.id === warehouseId)?.name ?? 'Selected location')
    : 'All locations';
  const subtitleLocation = warehouseId ? locationName : 'all locations';
  const basisLabel = basis === 'retail' ? 'retail basis (approx.)' : 'cost basis';
  const subtitle = `USD · ${basisLabel} · ${subtitleLocation}`;

  // 32 px filter buttons and the 28 px basis toggle, 8 px apart: below sm and
  // on coarse pointers each button grows an invisible 44 px target, which this
  // gap keeps from overlapping. Offered only to a member the series route
  // answers: without them the view stays the default, which fetches nothing.
  const controls = !canChangeView ? undefined : (
    <>
      {/* Location filter */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <FilterTrigger label={locationName} active={warehouseId !== null} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
          <DropdownMenuItem
            onSelect={() => setWarehouseId(null)}
            className={cn(warehouseId === null && 'font-semibold')}
          >
            All locations
          </DropdownMenuItem>
          {warehouses.map((w) => (
            <DropdownMenuItem
              key={w.id}
              onSelect={() => setWarehouseId(w.id)}
              className={cn(warehouseId === w.id && 'font-semibold')}
            >
              {w.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Basis toggle (segmented, aria-pressed buttons in a named group),
          at the range toggle's size (xs: a 28 px track, 22 px chips; FX7,
          DESIGN-SPEC 4 and 6.5). Retail is flagged approximate. */}
      <SegmentedTabs
        semantics="nav"
        size="xs"
        aria-label="Value basis"
        activeId={basis}
        onSelect={(id) => setBasis(id as Basis)}
        items={[
          { id: 'cost', label: 'Cost' },
          {
            id: 'retail',
            label: 'Retail',
            title: 'Approximate — retail price held constant across past days',
          },
        ]}
      />

      {/* Compare menu */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <FilterTrigger
            label={compareMode ? COMPARE_LABEL[compareMode] : '+ Compare'}
            active={compareMode !== null}
            className={cn(!compareMode && 'text-muted-foreground border-dashed')}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {COMPARE_OPTIONS.map((o) => (
            <DropdownMenuItem
              key={o.mode}
              onSelect={() => setCompareMode(o.mode)}
              className={cn(compareMode === o.mode && 'font-semibold')}
            >
              {o.label}
            </DropdownMenuItem>
          ))}
          {compareMode && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setCompareMode(null)}>
                Clear comparison
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {compareMode && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Clear comparison"
          onClick={() => setCompareMode(null)}
          className="text-muted-foreground"
        >
          <X className="size-3.5" />
        </Button>
      )}

      {displayLoading && (
        <Loader2
          aria-label="Loading"
          role="status"
          className="text-muted-foreground size-3.5 animate-spin"
        />
      )}
    </>
  );

  return (
    <ChartCard
      title="Inventory value · 30 days"
      subtitle={subtitle}
      controls={controls}
      className={className}
    >
      <div
        className={cn(
          'flex min-w-0 flex-1 flex-col transition-opacity duration-200',
          displayLoading && 'opacity-50',
        )}
        aria-busy={displayLoading}
      >
        {figure ? (
          <div
            data-slot="value-figure"
            className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-[18px] pt-2"
          >
            <span className="text-foreground font-display text-[30px] font-medium tabular-nums leading-[45px] tracking-[-0.025em]">
              {formatCurrency(figure.value)}
            </span>
            <span className="inline-flex items-center gap-1.5 text-[12.5px]">
              <TrendDelta delta={figure.delta} className="text-[12.5px]" />
              <span className="text-muted-foreground">vs. 30 days ago</span>
            </span>
          </div>
        ) : null}
        <div className="mt-auto pt-2">
          {chartSeries ? (
            <BigChart series={chartSeries} height={200} />
          ) : (
            <BigChart data={singlePoints} height={200} />
          )}
        </div>
      </div>
      {displayError ? (
        <div className="text-destructive px-[18px] pb-3.5 pt-1 text-[12.5px]" role="alert">
          {displayError}
        </div>
      ) : (
        <div className="text-muted-foreground flex justify-between gap-x-1 px-[18px] pb-3.5 pt-1 font-mono text-[10px] sm:gap-x-3 sm:text-[11px]">
          <span>30 days ago</span>
          <span>3 weeks ago</span>
          <span>2 weeks ago</span>
          <span>1 week ago</span>
          <span>Today</span>
        </div>
      )}
    </ChartCard>
  );
}
