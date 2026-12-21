'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';

import {
  appendDroppingSeen,
  distinctItemCount,
  KEYSET_PLAIN_NOTE,
  KEYSET_START_AGAIN_TEXT,
  showingText,
  type PagedReadInfo,
} from '@/lib/inventory/keyset-read';

type Trend = { qtySeries: number[]; moveSeries: number[] };

interface PageAnswer {
  mode: 'units' | 'plain';
  total: number;
  next: string | null;
  rows: Array<{ id: string }>;
  trends: Record<string, Trend>;
}

interface State<R> {
  source: PagedReadInfo | null;
  extra: R[];
  trends: Map<string, Trend>;
  next: string | null;
  mode: 'units' | 'plain';
  total: number;
  loading: boolean;
  /** A refused cursor or a read that is gone: the only way on is to start again from the top. */
  startAgain: boolean;
  /** A read that failed for another reason: the same cursor may be tried again. */
  failed: boolean;
}

function fresh<R>(source: PagedReadInfo | null): State<R> {
  return {
    source,
    extra: [],
    trends: new Map(),
    next: source?.next ?? null,
    mode: source?.mode ?? 'units',
    total: source?.total ?? 0,
    loading: false,
    startAgain: false,
    failed: false,
  };
}

/**
 * The pager of a list past the web cap (F11-6 step b): "load more" with "Showing N of M", no unit count, no
 * numbered jumps. The first page comes from the server (props); each press asks POST /api/inventory/list-page for
 * the next one with the opaque cursor, and appends it, dropping an item the table already shows (a row edited
 * between two pages can come again: NOT A SNAPSHOT). A new list (another sort, filter, search or warehouse, or a
 * refresh: the page hands in a new `source`) starts again from the top. A refused cursor becomes "start again
 * from the top" in plain words, never an error screen.
 *
 * With no `source` (every list at or under the cap) the hook returns the props untouched.
 */
export function usePagedRead<R extends { id: string }>(
  source: PagedReadInfo | null,
  baseRows: R[],
  baseTrends: Map<string, Trend> | undefined,
) {
  const router = useRouter();
  const [state, setState] = React.useState<State<R>>(() => fresh<R>(source));
  // Another list (or a refreshed first page): start again from the top. Adjusting state while rendering is the
  // pattern React documents for state that follows a prop.
  if (state.source !== source) {
    setState(fresh<R>(source));
  }
  const active = source !== null;
  const stateRef = React.useRef(state);
  React.useEffect(() => {
    stateRef.current = state;
  });

  const loadMore = React.useCallback(async () => {
    const cur = stateRef.current;
    if (!source || cur.loading || cur.next === null) return;
    setState((s) => ({ ...s, loading: true, failed: false }));
    try {
      const res = await fetch('/api/inventory/list-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          view: source.view,
          sort: source.sort,
          cursor: cur.next,
          filters: source.filters,
        }),
      });
      if (res.status === 400 || res.status === 503) {
        setState((s) => (s.source === source ? { ...s, loading: false, startAgain: true } : s));
        return;
      }
      if (!res.ok) throw new Error(`list-page ${res.status}`);
      const body = (await res.json()) as PageAnswer;
      setState((s) => {
        // The answer is for a list the table has since left: dropped.
        if (s.source !== source) return s;
        const trends = new Map(s.trends);
        for (const [id, t] of Object.entries(body.trends ?? {})) trends.set(id, t);
        return {
          ...s,
          extra: appendDroppingSeen([...baseRows, ...s.extra], body.rows as unknown as R[]).slice(baseRows.length),
          trends,
          next: body.next,
          mode: body.mode,
          total: body.total,
          loading: false,
        };
      });
    } catch {
      setState((s) => (s.source === source ? { ...s, loading: false, failed: true } : s));
    }
  }, [source, baseRows]);

  const startAgain = React.useCallback(() => {
    router.refresh();
  }, [router]);

  const rows = React.useMemo(() => (active ? [...baseRows, ...state.extra] : baseRows), [active, baseRows, state.extra]);
  const trends = React.useMemo(() => {
    if (!active || state.trends.size === 0) return baseTrends;
    const m = new Map(baseTrends ?? []);
    for (const [id, t] of state.trends) m.set(id, t);
    return m;
  }, [active, baseTrends, state.trends]);

  return {
    active,
    rows,
    trends,
    total: state.total,
    shown: distinctItemCount(rows),
    next: state.next,
    mode: state.mode,
    loading: state.loading,
    startAgainNeeded: state.startAgain,
    failed: state.failed,
    loadMore,
    startAgain,
  };
}

export type PagedReadState = ReturnType<typeof usePagedRead>;

/** The footer of a list read in pages: how many are shown of how many, the button, and the plain words. */
export function PagedReadFooter({ paged }: { paged: PagedReadState }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="paged-read-footer">
      <p className="text-muted-foreground text-[12.5px]" aria-live="polite">
        {showingText(paged.shown, paged.total)}
      </p>
      {paged.mode === 'plain' ? (
        <p className="text-muted-foreground max-w-prose text-[12px]" data-testid="paged-read-plain-note">
          {KEYSET_PLAIN_NOTE}
        </p>
      ) : null}
      {paged.startAgainNeeded ? (
        <p className="text-[12.5px]" role="status" data-testid="paged-read-start-again">
          {KEYSET_START_AGAIN_TEXT}{' '}
          <button type="button" className="underline" onClick={paged.startAgain}>
            Start again from the top
          </button>
        </p>
      ) : paged.next !== null ? (
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="border-border hover:bg-muted rounded-md border px-3 py-1.5 text-[13px] disabled:opacity-60"
            onClick={() => void paged.loadMore()}
            disabled={paged.loading}
          >
            {paged.loading ? 'Loading...' : 'Load more'}
          </button>
          {paged.failed ? (
            <span className="text-[12.5px]" role="status">
              That did not load. Try again.
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
