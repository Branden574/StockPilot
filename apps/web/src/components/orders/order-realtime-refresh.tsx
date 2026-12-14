'use client';

import { useRouter } from 'next/navigation';
import * as React from 'react';

import { askIfCodeOwed } from '@/lib/auth/code-owed-browser';
import { createClient } from '@/lib/supabase/client';
import { ensureRealtimeAuth } from '@/lib/supabase/realtime-auth';

interface Props {
  orderId: string;
}

/**
 * Subscribes to postgres_changes on the single order_request row
 * driving the current detail page. Any UPDATE (status flip, picker
 * assignment, signature, etc.) triggers `router.refresh()` so the
 * server-rendered tree re-fetches with the new state.
 *
 * Why row-level filter instead of org-level: cheaper subscription
 * (one row touch instead of every org event) and avoids re-rendering
 * when an unrelated order changes. RLS applies on top, so even an
 * over-broad filter wouldn't leak — this is just an efficiency
 * choice.
 *
 * Failure mode: if the WebSocket can't open (network, browser block,
 * realtime publication missing), the component is silent — the page
 * stays at its initial render and the user falls back to manual
 * refresh. We never throw.
 */
export function OrderRealtimeRefresh({ orderId }: Props) {
  const router = useRouter();
  const supabaseRef = React.useRef<ReturnType<typeof createClient> | null>(null);
  if (supabaseRef.current === null) {
    try {
      supabaseRef.current = createClient();
    } catch {
      // eslint-disable-next-line react-hooks/refs -- ref init, not setState
      supabaseRef.current = null;
    }
  }

  // Throttle refresh: a single signature submit triggers multiple
  // column writes inside one transaction, which surfaces as one
  // UPDATE event from Postgres. But future flows (bulk reservations,
  // line picks) could fire many events in quick succession; keep a
  // 500ms leading-edge debounce so the RSC tree only re-fetches
  // once per burst.
  const lastRefreshRef = React.useRef(0);
  const pendingRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  // A hidden tab does no server work for a change nobody is looking at: it
  // remembers the change and refreshes once, when it is visible again (the
  // same rule as InventoryRealtime and the notification bell).
  const dirtyWhileHiddenRef = React.useRef(false);
  React.useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState === 'hidden' || !dirtyWhileHiddenRef.current) return;
      dirtyWhileHiddenRef.current = false;
      lastRefreshRef.current = Date.now();
      router.refresh();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [router]);
  const requestRefresh = React.useCallback(() => {
    if (document.visibilityState === 'hidden') {
      dirtyWhileHiddenRef.current = true;
      return;
    }
    const now = Date.now();
    const since = now - lastRefreshRef.current;
    if (since >= 500) {
      lastRefreshRef.current = now;
      router.refresh();
      return;
    }
    if (pendingRef.current) return;
    pendingRef.current = setTimeout(() => {
      pendingRef.current = null;
      if (document.visibilityState === 'hidden') {
        dirtyWhileHiddenRef.current = true;
        return;
      }
      lastRefreshRef.current = Date.now();
      router.refresh();
    }, 500 - since);
  }, [router]);

  React.useEffect(() => {
    const supabase = supabaseRef.current;
    if (!supabase) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;
    let stopAuthSync: (() => void) | null = null;
    void (async () => {
      try {
        // Join AFTER the auth token reaches the realtime socket — a join
        // that races session hydration registers as `anon` and RLS filters
        // every event server-side. See lib/supabase/realtime-auth.ts.
        stopAuthSync = await ensureRealtimeAuth(supabase);
        if (cancelled) return;
        channel = supabase.channel(`order:${orderId}`);
        channel.on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'order_requests',
            filter: `id=eq.${orderId}`,
          },
          () => requestRefresh(),
        );
        channel.subscribe((status, err) => {
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            askIfCodeOwed(err, () => router.refresh());
          }
        });
      } catch {
        /* realtime unavailable — manual refresh still works */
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
      if (pendingRef.current) {
        clearTimeout(pendingRef.current);
        pendingRef.current = null;
      }
    };
  }, [orderId, requestRefresh, router]);

  return null;
}
