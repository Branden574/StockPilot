'use client';

import { Bell } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import * as React from 'react';

import { useWarmRoute } from '@/lib/hooks/use-warm-route';
import { queueLiveNotification } from '@/lib/notifications/live-toast';
import { askIfCodeOwed } from '@/lib/auth/code-owed-browser';
import { createClient } from '@/lib/supabase/client';
import { ensureRealtimeAuth } from '@/lib/supabase/realtime-auth';

interface Props {
  userId: string;
  /** Active workspace — the bell only counts/toasts THIS org's rows. A user
      in multiple orgs otherwise sees other workspaces' notifications bleed
      into the badge + toasts (and their links navigate into the wrong org). */
  organizationId: string;
}

/**
 * Notification bell with live unread badge.
 *
 * Surface strategy is BELT-AND-SUSPENDERS:
 *   1. postgres_changes channel — fastest path; pops the toast within
 *      ~100ms of the row landing in Postgres.
 *   2. Refetch-driven catch-up — every refetch (route change, focus,
 *      visibility flip back to visible, channel subscribed/reconnect)
 *      pulls the latest unread rows and queues any we haven't seen
 *      before. This is the safety net: even if the realtime channel
 *      is silent (RLS-filtered, ICE/firewall, throttled mobile WS),
 *      the toast still fires the next time the bell refetches.
 *
 * `seenIds` dedupes across both paths so a row that arrives via
 * realtime AND refetch only pops once. It's a per-mount Set; closing
 * and reopening the dashboard tab resets it, which is fine — the user
 * has already seen those toasts.
 */
/** The one page that renders notifications on the server. */
const NOTIFICATIONS_PAGE = '/dashboard/notifications';

export function NotificationBell({ userId, organizationId }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  // No badge until the first read below lands (on mount). The count used to be
  // seeded by a head count in (dashboard)/layout.tsx, which held every hard
  // load and every router.refresh() of the dashboard until it returned, and
  // 3-5% of our server's Supabase calls stall 1-8 s on weekday daytimes (logs,
  // 2026-09-22). That seed was only ever shown until this same mount read
  // replaced it, and the read carries the exact total, so the badge it settles
  // on is unchanged.
  const [count, setCount] = React.useState(0);
  const supabaseRef = React.useRef<ReturnType<typeof createClient> | null>(null);
  if (supabaseRef.current === null) {
    try {
      supabaseRef.current = createClient();
    } catch {
      // eslint-disable-next-line react-hooks/refs -- ref init, not setState
      supabaseRef.current = null;
    }
  }

  // IDs we've already toasted this session. Survives across realtime
  // and refetch paths so the same row never pops twice.
  const seenIdsRef = React.useRef<Set<string>>(new Set());
  // Track the initial unread so the first session-mount refetch doesn't
  // re-pop everything that was already unread when the tab opened —
  // those are already "old news" the user opens the bell to see.
  const initializedRef = React.useRef(false);

  const navigate = React.useCallback(
    (link: string) => {
      router.push(link);
    },
    [router],
  );

  // Fetch the latest unread rows and pop a toast for each row id we
  // haven't seen yet this mount. Cheap when there's nothing new (the
  // ORDER + LIMIT 20 puts the active set in one page). The badge total
  // is counted separately from that page — see setCount below.
  const surfaceUnread = React.useCallback(async () => {
    const supabase = supabaseRef.current;
    if (!supabase) return;
    try {
      const {
        data,
        error,
        count: unreadTotal,
        status,
      } = await supabase
        .from('notifications')
        // `count: 'exact'` rides along on the SAME request (PostgREST puts the
        // total in the Content-Range header), so the badge gets the true
        // unread total while the rows stay capped at the 20 we toast from.
        .select('id, type, title, body, link, created_at', { count: 'exact' })
        .eq('user_id', userId)
        // Scope to the ACTIVE workspace. Without this, a user in several
        // orgs gets other workspaces' rows in the badge/toasts (and their
        // links navigate into the wrong org).
        .eq('organization_id', organizationId)
        .is('read_at', null)
        .order('created_at', { ascending: false })
        .limit(20);
      if (error || !data) {
        // The session owes its authenticator code: ask the server, which
        // answers with the code page. Any other failure stays quiet.
        if (error) askIfCodeOwed(error, () => router.refresh(), status);
        return;
      }
      // Badge = the EXACT unread total, not the size of this page.
      //
      // SP-117: this used to be `setCount(data.length)` off a LIMIT 20 query.
      // The server-rendered seed (then in (dashboard)/layout.tsx) was a real
      // `count: 'exact', head: true` head count, so a user with 35 unread
      // watched the badge drop 35 -> 20 the moment the first client refetch
      // landed (the pathname effect runs it on mount), and the `99+` label
      // below was unreachable forever. The count now comes from the same
      // round trip as the rows, so page size and badge stay independent.
      // `data.length` remains the fallback for the (shouldn't-happen) case
      // where PostgREST omits the count header.
      setCount(unreadTotal ?? data.length);

      // On the first mount, just seed seenIds with everything that's
      // already unread. The user came to the dashboard expecting the
      // badge to mean "old work waiting" — popping a stack of toasts
      // for rows that landed hours ago is noise, not signal.
      if (!initializedRef.current) {
        initializedRef.current = true;
        for (const row of data) {
          seenIdsRef.current.add(row.id as string);
        }
        return;
      }

      // Toast newest-first so the most recent surfaces last (sonner
      // stacks bottom-up, so the latest event ends up on top of the
      // stack).
      const fresh = (
        data as Array<{
          id: string;
          type: string | null;
          title: string | null;
          body: string | null;
          link: string | null;
        }>
      ).filter((row) => !seenIdsRef.current.has(row.id) && row.title);
      // newest in data[0], so iterate oldest→newest for stack order
      for (const row of fresh.slice().reverse()) {
        seenIdsRef.current.add(row.id);
        queueLiveNotification(
          {
            id: row.id,
            type: row.type ?? 'unknown',
            title: row.title ?? 'New notification',
            body: row.body ?? null,
            link: row.link ?? null,
          },
          navigate,
        );
      }
    } catch {
      /* ignore — realtime path may still cover it */
    }
  }, [userId, organizationId, navigate, router]);

  // Throttle to at most once every 500ms so a burst of postgres_changes
  // events doesn't run surfaceUnread 50 times. Leading-edge + trailing
  // call: the first event fires immediately, follow-ups within 500ms
  // schedule a single trailing run.
  //
  // THE PAGE IS RE-RENDERED ONLY WHERE IT SHOWS NOTIFICATIONS. Every event used
  // to router.refresh() whatever page was open, hidden tabs included: a full
  // server render (and a purge of the tab's router cache) per notification,
  // although since the layout stopped reading notifications (7c3c05ed) the
  // only server-rendered reader is /dashboard/notifications. The bell's own
  // badge and toasts come from surfaceUnread (a browser read), and every other
  // live surface has its own refresher (InventoryRealtime, OrderRealtimeRefresh,
  // PermissionsRealtime). A hidden Notifications tab refreshes once when it is
  // visible again.
  const pathnameRef = React.useRef(pathname);
  React.useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);
  const pageDirtyRef = React.useRef(false);
  const refreshNotificationsPage = React.useCallback(() => {
    if (!pathnameRef.current?.startsWith(NOTIFICATIONS_PAGE)) return;
    if (document.visibilityState === 'hidden') {
      pageDirtyRef.current = true;
      return;
    }
    router.refresh();
  }, [router]);
  React.useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState === 'hidden' || !pageDirtyRef.current) return;
      pageDirtyRef.current = false;
      if (pathnameRef.current?.startsWith(NOTIFICATIONS_PAGE)) router.refresh();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [router]);

  const lastRefreshAtRef = React.useRef(0);
  const refreshPendingRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  // A hidden tab reads nothing for an event: the read it owes is the one the
  // visibility handler below runs when the tab is visible again.
  const runRefresh = React.useCallback(() => {
    if (document.visibilityState !== 'hidden') void surfaceUnread();
    refreshNotificationsPage();
  }, [surfaceUnread, refreshNotificationsPage]);
  const requestRefresh = React.useCallback(() => {
    const now = Date.now();
    const since = now - lastRefreshAtRef.current;
    if (since >= 500) {
      lastRefreshAtRef.current = now;
      runRefresh();
      return;
    }
    if (refreshPendingRef.current) return;
    refreshPendingRef.current = setTimeout(() => {
      refreshPendingRef.current = null;
      lastRefreshAtRef.current = Date.now();
      runRefresh();
    }, 500 - since);
  }, [runRefresh]);

  // Realtime path. Each event triggers a surfaceUnread() — the function
  // dedups via seenIds so it's safe to call on every event without
  // double-toasting.
  React.useEffect(() => {
    const supabase = supabaseRef.current;
    if (!supabase) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;
    let stopAuthSync: (() => void) | null = null;
    void (async () => {
      try {
        // The channel must join AFTER the auth token reaches the realtime
        // socket — subscribing straight from the mount effect races session
        // hydration, and a lost race registers the subscription as `anon`
        // (RLS then filters every event server-side, silently). See
        // lib/supabase/realtime-auth.ts.
        stopAuthSync = await ensureRealtimeAuth(supabase);
        if (cancelled) return;
        channel = supabase.channel(`user:${userId}:notifications`);
        channel.on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'notifications',
            // postgres_changes accepts a single filter, so the channel stays
            // user-scoped. An event from ANOTHER org only triggers the
            // refetch below, which IS org-scoped — so cross-org rows never
            // reach the badge or toasts.
            filter: `user_id=eq.${userId}`,
          },
          () => {
            requestRefresh();
          },
        );
        // Capture subscribe status. On CHANNEL_ERROR or TIMED_OUT, the
        // refetch path still works — we deliberately don't surface the
        // failure to the user because a working bell is more important
        // than a "realtime broken" message.
        channel.subscribe((status, err) => {
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            askIfCodeOwed(err, () => router.refresh());
          }
          if (status === 'SUBSCRIBED') {
            // Initial seed: this also marks already-unread rows as seen
            // so we don't pop stale toasts on page load.
            void surfaceUnread();
          }
        });
      } catch {
        // realtime client construction failed — fall back to refetch on
        // path change / focus, both wired below.
      }
    })();

    return () => {
      cancelled = true;
      stopAuthSync?.();
      if (channel && supabase) {
        try {
          supabase.removeChannel(channel);
        } catch {
          /* noop */
        }
      }
      if (refreshPendingRef.current) {
        clearTimeout(refreshPendingRef.current);
        refreshPendingRef.current = null;
      }
    };
  }, [userId, requestRefresh, surfaceUnread, router]);

  // Path change → catch up. Visiting /dashboard/notifications marks
  // rows read; surfaceUnread() will return an empty set, count drops
  // to 0, no toasts. Visiting any other page after the bell has been
  // open: surfaces anything that landed while we weren't looking.
  React.useEffect(() => {
    void surfaceUnread();
  }, [pathname, surfaceUnread]);

  // Visibility / focus → catch up when the tab comes back. Mobile
  // Safari aggressively throttles WebSockets in backgrounded tabs;
  // this is the path that picks up rows missed during throttle.
  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void surfaceUnread();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [surfaceUnread]);

  const showBadge = count > 0;
  const label = count > 99 ? '99+' : String(count);

  // The bell is in the top bar of every dashboard page, so it never prefetches
  // the Notifications page on sight (two requests, each a full dynamic render,
  // on every page view). It warms that page when a person comes to it, as the
  // sidebar's links do (PLAN 0.6; lib/hooks/use-warm-route.ts).
  const warmRoute = useWarmRoute();

  // The EXACT unread count (99+ past 99) on the danger tone, where the
  // reference design draws only a dot: the number is real data the bell has.
  return (
    <Link
      href={NOTIFICATIONS_PAGE}
      prefetch={false}
      data-glass="tb-btn"
      data-glass-variant="bell"
      onFocus={() => warmRoute(NOTIFICATIONS_PAGE)}
      onPointerEnter={() => warmRoute(NOTIFICATIONS_PAGE)}
      onPointerDown={() => warmRoute(NOTIFICATIONS_PAGE)}
      className="hover:bg-muted hover:text-foreground relative grid size-8 shrink-0 place-items-center rounded-md text-[var(--ed-ink-2)] transition-colors [@media(pointer:coarse)]:size-11"
      aria-label={showBadge ? `Notifications (${count} unread)` : 'Notifications'}
    >
      <Bell aria-hidden strokeWidth={1.6} className="size-4" />
      {showBadge && (
        <span
          aria-hidden
          data-glass="badge-dot"
          className="bg-destructive text-destructive-foreground ring-background absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full px-1 font-mono text-[10px] font-medium tabular-nums leading-none ring-2"
        >
          {label}
        </span>
      )}
    </Link>
  );
}
