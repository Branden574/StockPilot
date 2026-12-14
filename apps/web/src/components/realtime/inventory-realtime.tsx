'use client';

import { usePathname, useRouter } from 'next/navigation';
import * as React from 'react';

import { askIfCodeOwed } from '@/lib/auth/code-owed-browser';
import { isControlFlow } from '@/lib/control-flow';
import { isOwnVisibilityWrite, orderingTabWarehouse } from '@/lib/orders/ordering-tab-signal';
import { createClient } from '@/lib/supabase/client';
import { ensureRealtimeAuth } from '@/lib/supabase/realtime-auth';
import { revalidateInventoryViewAction } from '@/server/actions/revalidate-inventory-view';

type InventoryRealtimeTable =
  | 'inventory_items'
  | 'stock_movements'
  | 'purchase_orders'
  | 'rentals'
  | 'po_imports';

/**
 * Module-scope so the default is ONE stable array identity for the whole
 * app lifetime. It used to be an inline default parameter
 * (`tables = [...]`), which JS re-evaluates to a brand new array on every
 * render — and that array was in the subscribe effect's dependency list,
 * so the effect tore the channel down and re-joined on every re-render
 * (every client navigation, and every RSC refresh this component itself
 * triggered). See the effect's dependency comment below.
 *
 * po_imports joined 2026-07-18 (mig 0276 published it): a MOBILE
 * approve/cancel/re-parse via /api/v1/po-imports/[id]/* must live-refresh
 * an open web imports/POs page, same as every other cross-surface write.
 */
const DEFAULT_TABLES: readonly InventoryRealtimeTable[] = [
  'inventory_items',
  'stock_movements',
  'purchase_orders',
  'rentals',
  'po_imports',
];

interface InventoryRealtimeProps {
  organizationId: string;
  /**
   * Which tables to listen to. The default is the dashboard-relevant set;
   * pages that only care about a subset can pass a narrower list to keep
   * subscriptions cheap. Safe to pass inline — the effect keys off the
   * joined VALUE, not the array identity.
   */
  tables?: readonly InventoryRealtimeTable[];
}

/**
 * Routes that have nothing to do with live inventory/orders/POs/rentals.
 * On these paths the realtime WebSocket is skipped entirely — no
 * subscription opens, no router.refresh() ever fires. Sole purpose:
 * stop paying for a WebSocket on routes whose RSC payload doesn't
 * change from inventory mutations (settings, reports, admin config,
 * schedule, procedures, etc).
 *
 * If you add a new dashboard section that needs live updates, omit it
 * from this list. New admin/config sections SHOULD be added here so
 * they don't open a useless socket.
 */
const REALTIME_SKIP_PREFIXES = [
  '/dashboard/admin',
  '/dashboard/settings',
  '/dashboard/reports',
  '/dashboard/schedule',
  '/dashboard/procedures',
  '/dashboard/team',
  '/dashboard/locations',
  '/dashboard/categories',
  '/dashboard/tags',
  '/dashboard/suppliers',
  '/dashboard/ai',
];

/**
 * Subscribes to org-scoped postgres_changes on the requested tables and
 * re-renders the current page (throttled) so RSC pages re-fetch with fresh
 * data. The actual data fetching remains in server components — this just
 * nudges Next.js to re-run them.
 *
 * ONE render per refresh. The nudge is revalidateInventoryViewAction, which
 * re-renders the page into the action's response (an Items list expiry for a
 * manager's Items or Books tab, a plain refresh() for every other tab; see the
 * comment on that action). Place an Order is the exception: a delayed
 * router.refresh(), never the action (ORDINARY EVENTS ON PLACE AN ORDER).
 * This used to follow every
 * action with router.refresh() as well, so each event rendered the page
 * twice. Measured 2026-09-22 18:46:24Z: one rpc/adjust_stock by another user
 * re-rendered the owner's Inventory tab 5 times in ~1.3 s, each render a
 * fresh set of serial Supabase calls, and each one wiping the client router
 * cache (the slow Back). router.refresh() is now only the fallback for when
 * the action did not invalidate (it failed, or resolved false).
 *
 * RLS applies to realtime subscriptions, so events for rows the user
 * can't read are filtered out by Postgres before they reach the client.
 */
const THROTTLE_MS = 250;

// ═══ VISIBILITY-ONLY EVENTS (ordering visibility, migration 0413; design 7.2 item 8) ═══
//
// Show or Hide (set_order_catalog_visibility) writes only order_catalog_visible
// and its stamp, as a derived write that keeps updated_at, and stamps
// order_catalog_visibility_changed_at with clock_timestamp(). Every ordinary
// write moves updated_at to its transaction's now(). So an UPDATE whose stamp
// is LATER than its updated_at is one whose last write was the visibility
// write. Unfiltered, each toggle sent an event to every open Items, Books and
// Orders tab, and each tab ran revalidateInventoryViewAction (expiring the
// org's Items list cache and re-rendering the page) for a change none of
// those pages shows.
//
// Such an event is dropped everywhere except the two ordering pages, which
// re-render with router.refresh() (the writer already expired the catalog
// tag, and the catalog's own overlay covers the rest), never the list-busting
// action, and only for an event that concerns the tab (see below). Every other event is unchanged. Accepted edge: an ordinary item edit
// that waited on a hide's row lock commits with updated_at earlier than the
// stamp and is dropped too; a stock write still refreshes through its
// stock_movements event, and the list's 60 s TTL bounds the rest.

/** The pages that show what appears in Orders: they re-read on a
 *  visibility-only event. */
const VISIBILITY_REFRESH_PATHS = ['/dashboard/orders/new', '/dashboard/orders/manage-items'];

function withinPath(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

/** What this page does with a visibility-only event. */
export function visibilityEventRule(pathname: string | null | undefined): 'refresh' | 'drop' {
  if (!pathname) return 'drop';
  return VISIBILITY_REFRESH_PATHS.some((base) => withinPath(pathname, base)) ? 'refresh' : 'drop';
}

// ═══ WHICH ORDERING TAB, AND WHEN (0413 review fix round, F1 and F2) ═══
//
// A Show or Hide expires the catalog entry of each warehouse it touched, and
// unstable_cache recomputes a miss inside the request that finds it, one per
// request (simultaneous misses are not combined). Every open Place an Order
// tab used to refresh on the first event at once, so N tabs meant N full
// catalog rebuilds within a few hundred ms, tabs of other warehouses included.
// Now Place an Order refreshes only for an event of the warehouse it shows
// (ordering-tab-signal; unknown either way still refreshes), after a random
// 1 to 4 s, so the first tab's render stores the entry and the others read it.
// Events that arrive while it waits share that refresh, and any refresh that
// starts first (a hidden tab's return, say) takes its place. Ordinary events
// there wait the same way (ORDINARY EVENTS ON PLACE AN ORDER, below).
//
// Manage order items refreshes another manager's write at once, but not this
// tab's own: its save's Server Action response already carried the page.

const STOREFRONT_PATH = '/dashboard/orders/new';
/** The storefront's delayed refresh, ms: min + random() * spread. */
export const VISIBILITY_REFRESH_DELAY_MIN_MS = 1_000;
export const VISIBILITY_REFRESH_DELAY_SPREAD_MS = 3_000;

/**
 * Whether a visibility-only event, on a page whose rule is 'refresh', is one
 * this tab should re-render for: not this tab's own write, and on Place an
 * Order, not a record of another warehouse than the one it shows.
 */
export function visibilityEventConcernsTab(
  pathname: string | null | undefined,
  payload: unknown,
  now: number = Date.now(),
): boolean {
  const row =
    payload && typeof payload === 'object'
      ? ((payload as { new?: unknown }).new as Record<string, unknown> | undefined)
      : undefined;
  if (!row || typeof row !== 'object') return true;
  if (isOwnVisibilityWrite(row.id, now)) return false;
  if (pathname && withinPath(pathname, STOREFRONT_PATH)) {
    const shown = orderingTabWarehouse();
    const rowWarehouse = typeof row.warehouse_id === 'string' ? row.warehouse_id.toLowerCase() : null;
    if (shown && rowWarehouse && rowWarehouse !== shown) return false;
  }
  return true;
}

/** Whether this page waits before a visibility-only refresh (the storefront). */
function visibilityRefreshWaits(pathname: string | null | undefined): boolean {
  return !!pathname && withinPath(pathname, STOREFRONT_PATH);
}

// ═══ ORDINARY EVENTS ON PLACE AN ORDER ═══
//
// Place an Order shows the ordering catalog, not the Items list, so an
// ordinary event there gets what a visibility-only one gets: a router.refresh()
// after the same random 1 to 4 s, shared by every event that lands while it
// waits, never the action. The action expired the Items list cache, which this
// page never reads, and its response re-sent the whole catalog at once from
// every open storefront tab. The wait spreads the tabs out, so when a write
// expired the catalog one tab rebuilds it and the others read that entry. If
// the tab has left Place an Order by the time the refresh starts, the waiting
// ordinary event takes the new page's own path (the action), never dropped; if
// the listener unmounts first (a page where realtime is off), it refreshes
// once on the way out.

/** Whether an ordinary event on this page is a delayed router.refresh()
 *  instead of the action (the storefront). */
export function ordinaryEventWaits(pathname: string | null | undefined): boolean {
  return visibilityRefreshWaits(pathname);
}

// ═══ WHICH LIST THE TAB SHOWS ═══
//
// The action expires the organization's shared Items/Books list caches only
// for a tab on one of those two lists, and only for a caller who reads them
// (manager and above; the server decides that from the session). Every other
// tab's action only re-renders it.

/** The list page this tab shows, as the action's `view`; null for any other
 *  page (an item's own page, a form, another section). */
export function inventoryListViewFor(pathname: string | null | undefined): 'items' | 'books' | null {
  if (!pathname) return null;
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (path === '/dashboard/inventory') return 'items';
  if (path === '/dashboard/books') return 'books';
  return null;
}

const PG_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\s*(Z|[+-]\d{2}(?::?\d{2})?)$/i;

/**
 * A timestamptz as realtime sends it ("2026-10-26T15:00:05.123456+00:00", or
 * the database's "2026-10-26 15:00:05.1+00"), in whole milliseconds (the
 * fraction is cut, never rounded). Null for anything else, a value without a
 * zone included: an unreadable stamp never makes an event visibility-only.
 */
function timestampMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = PG_TIMESTAMP.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss, frac, zone] = m;
  const ms = (frac ?? '').padEnd(3, '0').slice(0, 3);
  let offset = 'Z';
  if (zone && zone.toUpperCase() !== 'Z') {
    const digits = zone.slice(1).replace(':', '');
    offset = `${zone[0]}${digits.slice(0, 2)}:${(digits.slice(2) || '00').padEnd(2, '0')}`;
  }
  const t = Date.parse(`${y}-${mo}-${d}T${hh}:${mi}:${ss}.${ms}${offset}`);
  return Number.isNaN(t) ? null : t;
}

/**
 * True for an inventory_items UPDATE whose last write was the ordering
 * visibility write: its stamp is later than its updated_at, compared in whole
 * milliseconds. A tie, a missing field or an unreadable value is an ordinary
 * event (the safe direction: it refreshes as before).
 */
export function isVisibilityOnlyEvent(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as { table?: unknown; eventType?: unknown; new?: unknown };
  if (p.table !== 'inventory_items' || p.eventType !== 'UPDATE') return false;
  if (!p.new || typeof p.new !== 'object') return false;
  const row = p.new as Record<string, unknown>;
  const changedAt = timestampMs(row.order_catalog_visibility_changed_at);
  const updatedAt = timestampMs(row.updated_at);
  if (changedAt === null || updatedAt === null) return false;
  return changedAt > updatedAt;
}

/**
 * How long a refresh may hold the one-at-a-time lock before we stop waiting.
 *
 * The lock is our own flag, released when the Server Action's promise
 * settles, and that promise settles only when its fetch does. A navigation
 * DISCARDS the pending router action (app-router-instance.js dispatchAction:
 * "Mark the pending action as discarded ... and start the navigation action
 * immediately") but does not settle our promise, and a fetch can hang for the
 * function's maxDuration, or indefinitely on a half-open connection after a
 * laptop wakes. Without a limit, every later event would only set `rerun` and
 * live updates would stop on every page until that fetch gave up; the old
 * one-action-per-event code recovered on its own. After this long we release
 * the lock and fall back to router.refresh(). If the stalled action is still
 * queued, that refresh waits behind it (only navigations jump the queue), so
 * this is never worse than before; if a navigation discarded it, the refresh
 * runs at once. A late answer from the abandoned action is ignored.
 */
const ACTION_WATCHDOG_MS = 15_000;

export function InventoryRealtime({
  organizationId,
  tables = DEFAULT_TABLES,
}: InventoryRealtimeProps) {
  const router = useRouter();
  const pathname = usePathname();
  // Read by the subscription at event time (the effect does not re-run on a
  // navigation that keeps `skip`), for the visibility-only rule.
  const pathnameRef = React.useRef(pathname);
  React.useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);
  // Key the effect on the joined VALUE, not the array reference. A caller
  // that builds its list inline (`tables={['inventory_items']}`) hands us a
  // fresh identity every render; keying on the string means an unchanged
  // list keeps the existing channel, while a genuinely different list still
  // re-subscribes.
  const tablesKey = tables.join(',');
  // Short-circuit on routes that don't need realtime — no WebSocket opens.
  const skip = React.useMemo(
    () => REALTIME_SKIP_PREFIXES.some((p) => pathname?.startsWith(p)),
    [pathname],
  );
  // Leading-edge throttle: the FIRST event refreshes immediately so single
  // inserts (e.g. mobile → web) feel instant; subsequent events within the
  // throttle window collapse into one trailing refresh so bulk imports don't
  // trigger N refreshes.
  //
  // Previously this was a 750ms trailing debounce, which meant every
  // single insert paid the full 750ms before the UI updated — the
  // dominant latency in the "phone → computer feels slow" complaint.
  const lastRefreshRef = React.useRef(0);
  const pendingRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    if (skip) return;
    // Wrap the entire realtime setup in try/catch. If a browser blocks
    // WebSockets (some Chrome enterprise policies, certain extensions,
    // restrictive networks), an exception thrown here would unmount the
    // dashboard shell and surface as a black screen — the live-update
    // feature isn't worth that. Worst case: stale-until-refresh, which
    // is exactly what we had before realtime existed.
    const cleanup: Array<() => void> = [];
    let cancelled = false;
    void (async () => {
    try {
      const supabase = createClient();
      // Join AFTER the auth token reaches the realtime socket. Subscribing
      // straight from the mount effect races session hydration; a lost race
      // registers the subscription as `anon`, auth.uid() is NULL, and RLS
      // filters EVERY event server-side while the channel still reports
      // SUBSCRIBED. See lib/supabase/realtime-auth.ts (diagnosed live
      // 2026-07-02 via realtime.subscription.claims_role).
      cleanup.push(await ensureRealtimeAuth(supabase));
      if (cancelled) return;
      const channel = supabase.channel(`org:${organizationId}:inventory`);

      // Per-subscription refresh state.
      //   inFlight / rerun: ONE refresh at a time. Calls from our servers to
      //     Supabase stall 1-8 s at its entry point on 3-5% of weekday-daytime
      //     calls (logs, 2026-09-22), and the Next router runs Server Actions
      //     and refreshes strictly one after another (app-router-instance.js
      //     dispatchAction: "add the action to the end of the queue"). So
      //     during a stall a burst of events queued one full page render per
      //     throttle window, and the person's own saves waited behind all of
      //     them. An event that lands while a refresh is running earns exactly
      //     one more refresh after it (that render may have read the database
      //     before the change the event reports).
      //   dirtyWhileHidden: a hidden tab does no server work. Nobody is
      //     looking at it, and each render is a full set of serial Supabase
      //     calls. It remembers that something changed and refreshes exactly
      //     once, the moment it is visible again (the same leading-edge
      //     refresh a visible tab gets for a new event).
      let inFlight = false;
      let rerun = false;
      let dirtyWhileHidden = false;
      //   needsAction: an ordinary event is waiting, so the next refresh is
      //     the action. While only visibility-only events (on an ordering
      //     page), or ordinary events on Place an Order, are waiting it is a
      //     plain router.refresh(): no Items list cache expiry for a change
      //     that page does not show.
      let needsAction = false;
      //   ordinaryWaiting: an ordinary event on Place an Order is waiting for
      //     the delayed refresh (ordinaryEventWaits). Kept apart from the
      //     visibility-only events because every page shows stock: if the tab
      //     has left Place an Order when the refresh starts, the event is not
      //     dropped (visibilityEventRule would drop it) but takes the current
      //     page's own path, the action. Otherwise a page restored from the
      //     client router cache (staleTimes.dynamic, next.config.ts) would
      //     keep showing the stock from before the change.
      let ordinaryWaiting = false;
      //   waitTimer: the storefront's delayed visibility refresh (see
      //     visibilityEventConcernsTab). One at a time; a refresh that starts
      //     before it fires reads everything it was waiting for, so it is
      //     dropped then.
      let waitTimer: ReturnType<typeof setTimeout> | null = null;
      const isHidden = () => document.visibilityState === 'hidden';
      //   seenSinceStart / covered: ONE refresh per database transaction. One
      //     adjust_stock sends two events, the inventory_items UPDATE and the
      //     stock_movements INSERT, with the SAME commit_timestamp in the same
      //     millisecond (lab check, 2026-09-22). The first starts a refresh; the
      //     second used to schedule a trailing one that found the first still
      //     running and earned a rerun: a second full page render that read
      //     nothing new. Events arrive only after their transaction commits, so
      //     a refresh that STARTS after an event reads that whole transaction.
      //     When a refresh starts, every commit seen so far is `covered`, and a
      //     later event of a covered commit is dropped. An event of a commit not
      //     yet covered (it landed while a refresh was already running) still
      //     earns its rerun, and an event without a timestamp is never dropped.
      const seenSinceStart = new Set<string>();
      const covered = new Set<string>();
      const COVERED_MAX = 256;

      // Re-render this page through the action (its response carries the new
      // render). On Items or Books, for a manager, the action also busts the
      // org's cached list views: web and phone writes already invalidate
      // them server-side; this covers writes that bypass this server
      // entirely (SQL, platform tooling), and the watching manager
      // invalidates on the writer's behalf. If the action fails or answers
      // that nothing was done, no render is coming, so refresh ourselves:
      // the TTL still bounds the cached list's staleness at 60s.
      async function refreshNow() {
        if (cancelled) return;
        if (isHidden()) {
          dirtyWhileHidden = true;
          return;
        }
        if (inFlight) {
          rerun = true;
          return;
        }
        if (waitTimer) {
          clearTimeout(waitTimer);
          waitTimer = null;
        }
        const path = pathnameRef.current;
        const ordinary = ordinaryWaiting;
        ordinaryWaiting = false;
        const useAction = needsAction || (ordinary && !ordinaryEventWaits(path));
        needsAction = false;
        lastRefreshRef.current = Date.now();
        for (const commit of seenSinceStart) {
          covered.add(commit);
          // Oldest first (a Set keeps insertion order): bounded, and a
          // transaction's events arrive together, so old entries are dead.
          if (covered.size > COVERED_MAX) covered.delete(covered.values().next().value as string);
        }
        seenSinceStart.clear();
        if (!useAction) {
          // Only visibility-only events, or ordinary events on a tab still on
          // Place an Order, are waiting: re-render an ordering page. A page
          // navigated away from in the meantime drops visibility-only events
          // (no other page shows them); an ordinary one took the action above.
          if (ordinary || visibilityEventRule(path) === 'refresh') router.refresh();
          return;
        }
        inFlight = true;
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        // false on failure, on "did not invalidate" and on the watchdog: in
        // all three no re-render is coming from the action, so we refresh.
        // The race continues exactly once, so an abandoned action's late
        // answer resolves a promise nobody awaits and cannot touch the lock.
        const revalidated = await Promise.race([
          revalidateInventoryViewAction(inventoryListViewFor(path)).then(
            (r) => r === true,
            // A redirect (the session ended) counts as handled: the router is
            // already navigating, so no refresh is started under it.
            (e: unknown) => {
              if (isControlFlow(e)) return true;
              return false;
            },
          ),
          new Promise<false>((resolve) => {
            watchdog = setTimeout(() => resolve(false), ACTION_WATCHDOG_MS);
          }),
        ]);
        if (watchdog) clearTimeout(watchdog);
        inFlight = false;
        if (cancelled) return;
        if (!revalidated) {
          if (isHidden()) dirtyWhileHidden = true;
          else router.refresh();
        }
        if (rerun) {
          rerun = false;
          nudge();
        }
      }

      function startRefresh() {
        refreshNow().catch((err: unknown) => {
          console.warn('[realtime] refresh failed', err);
        });
      }

      function nudge() {
        if (isHidden()) {
          dirtyWhileHidden = true;
          return;
        }
        const since = Date.now() - lastRefreshRef.current;
        if (since >= THROTTLE_MS) {
          startRefresh();
          return;
        }
        if (pendingRef.current) return;
        pendingRef.current = setTimeout(() => {
          pendingRef.current = null;
          startRefresh();
        }, THROTTLE_MS - since);
      }

      function nudgeLater() {
        if (isHidden()) {
          dirtyWhileHidden = true;
          return;
        }
        if (waitTimer) return;
        const delay =
          VISIBILITY_REFRESH_DELAY_MIN_MS + Math.random() * VISIBILITY_REFRESH_DELAY_SPREAD_MS;
        waitTimer = setTimeout(() => {
          waitTimer = null;
          nudge();
        }, delay);
      }
      cleanup.push(() => {
        if (waitTimer) clearTimeout(waitTimer);
        waitTimer = null;
        // The listener is going away (the tab moved to a page where realtime
        // is off: Settings, Reports, Team...; or the organization changed)
        // while an ordinary event from Place an Order still waited. Refresh
        // once now, or the event is lost: the page being shown, and any page
        // later restored from the client router cache, would keep the stock
        // from before the change. A hidden tab still does no work.
        if (ordinaryWaiting) {
          ordinaryWaiting = false;
          if (!isHidden()) router.refresh();
        }
      });

      function onChange(payload?: { commit_timestamp?: unknown }) {
        const visibilityOnly = isVisibilityOnlyEvent(payload);
        const path = pathnameRef.current;
        if (visibilityOnly) {
          if (visibilityEventRule(path) === 'drop') return;
          if (!visibilityEventConcernsTab(path, payload)) return;
        }
        const commit = typeof payload?.commit_timestamp === 'string' ? payload.commit_timestamp : null;
        if (commit !== null) {
          if (covered.has(commit)) return;
          seenSinceStart.add(commit);
        }
        if (!visibilityOnly) {
          if (ordinaryEventWaits(path)) {
            // Place an Order: the delayed router.refresh(), never the action
            // (see ORDINARY EVENTS ON PLACE AN ORDER), unless the tab has left
            // the page when it fires (see ordinaryWaiting).
            ordinaryWaiting = true;
            nudgeLater();
            return;
          }
          needsAction = true;
          nudge();
          return;
        }
        if (visibilityRefreshWaits(path)) nudgeLater();
        else nudge();
      }

      function onVisibilityChange() {
        if (isHidden() || !dirtyWhileHidden) return;
        dirtyWhileHidden = false;
        startRefresh();
      }
      document.addEventListener('visibilitychange', onVisibilityChange);
      cleanup.push(() => document.removeEventListener('visibilitychange', onVisibilityChange));

      // Rebuilt from the key so the effect closes over nothing whose
      // identity churns per render.
      const watched = (tablesKey ? tablesKey.split(',') : []) as InventoryRealtimeTable[];
      for (const table of watched) {
        channel.on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table,
            filter: `organization_id=eq.${organizationId}`,
          },
          onChange,
        );
      }

      // A channel the database will not let this session join because the
      // authenticator code is owed asks the server, which answers with the
      // code page; any other join failure stays as it was (quiet).
      channel.subscribe((status, err) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          askIfCodeOwed(err, () => router.refresh());
        }
      });
      cleanup.push(() => {
        try {
          supabase.removeChannel(channel);
        } catch {
          /* noop */
        }
      });
    } catch (err) {
      if (isControlFlow(err)) return;
      console.warn('[realtime] subscription failed; falling back to manual refresh', err);
    }
    })();

    return () => {
      cancelled = true;
      if (pendingRef.current) {
        clearTimeout(pendingRef.current);
        pendingRef.current = null;
      }
      for (const fn of cleanup) fn();
    };
    // DEPENDENCIES ARE LOAD-BEARING: everything here must be identity-stable
    // across renders. `tables` (the array) used to be listed, and because it
    // was an inline default parameter it changed identity on every render —
    // so this cleanup (removeChannel + auth-listener unsubscribe +
    // clearTimeout of the pending throttled refresh) ran on every
    // navigation and on every RSC refresh. The dropped trailing refresh
    // left the page showing stale stock until an unrelated event arrived.
    // Use `tablesKey` (a string), never the array.
  }, [organizationId, router, tablesKey, skip]);

  return null;
}
