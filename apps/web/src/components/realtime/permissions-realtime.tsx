'use client';

import { isPlatformManagedPermission, PERMISSION_META, type Permission } from '@stockpilot/core';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { noteJoinStatus } from '@/lib/realtime/private-join';
import { createClient } from '@/lib/supabase/client';
import { ensureRealtimeAuth } from '@/lib/supabase/realtime-auth';

interface Props {
  organizationId: string;
  userId: string;
  /** The viewer's role token — used to ignore role-override events for OTHER roles. */
  role: string;
}

/**
 * A visible tab waits a random time between these before it refreshes for a
 * permission change, so a change to a whole role does not render every open tab
 * of the role in the same second. Short on purpose: the person whose access
 * just moved is waiting for their navigation to follow. The ordering pages use
 * 1-4 s (VISIBILITY_REFRESH_DELAY_* in inventory-realtime.tsx) for a stock
 * change nobody is waiting on.
 */
export const PERMISSION_REFRESH_DELAY_MIN_MS = 300;
export const PERMISSION_REFRESH_DELAY_SPREAD_MS = 1_700;

export interface PermissionToast {
  title: string;
  description: string;
}

/**
 * Builds the live toast for a permission-change ping. When the broadcast names
 * the exact permission (+ granted flag), the toast says which one and how it
 * moved; without them (older pings, or a payload we don't recognize) it falls
 * back to the generic message. `granted`: true = granted, false = revoked,
 * null = the override was cleared (reset to the role default). Exported for
 * unit tests.
 */
export function permissionChangeMessage(
  permission?: string,
  granted?: boolean | null,
): PermissionToast {
  const label = permission
    ? PERMISSION_META[permission as Permission]?.label
    : undefined;
  if (!label) {
    return { title: 'Your access was updated', description: 'Your permissions changed — refreshing.' };
  }
  if (granted === true) {
    return { title: 'Access granted', description: `You were granted "${label}" — refreshing.` };
  }
  if (granted === false) {
    return { title: 'Access updated', description: `"${label}" was revoked — refreshing.` };
  }
  // granted === null → the per-user/role override row was removed. For a
  // platform-managed key (Manage order items) StockPilot support reset the
  // member's exception: a manager gets it back, a staff member loses it.
  if (permission && isPlatformManagedPermission(permission)) {
    return {
      title: 'Access updated',
      description: `"${label}" returned to your role's default — refreshing.`,
    };
  }
  return { title: 'Access updated', description: `"${label}" was reset to your role default — refreshing.` };
}

/**
 * Subscribes to the permission-override tables (mig 0207, published for realtime
 * by 0209) and refreshes the dashboard the instant an admin changes this user's
 * access — so a revoked link disappears / a granted section appears without a
 * manual refresh. Mirrors OrderRealtimeRefresh.
 *
 * Relevance filter: a `role_permission_overrides` change matters only if it
 * targets THIS user's role; a `user_permission_overrides` change only if it
 * targets THIS user. RLS already scopes delivery to the user's org (and own
 * rows for the user table), so this client-side check is just to avoid
 * refreshing on an unrelated role's change.
 *
 * On a relevant change → debounced router.refresh() (re-runs requireOrgContext
 * → fresh ctx.permissions → nav re-gates + section layouts re-evaluate) + a
 * toast. Fail-silent: if the socket can't open, the user falls back to
 * refresh-on-navigate. Never throws.
 */
export function PermissionsRealtime({ organizationId, userId, role }: Props) {
  const router = useRouter();
  // The latest refresh, for the join note: the effect below does not re-run
  // when the router changes.
  const refreshRef = React.useRef<() => void>(() => {});
  React.useEffect(() => {
    refreshRef.current = () => router.refresh();
  }, [router]);
  const supabaseRef = React.useRef<ReturnType<typeof createClient> | null>(null);
  if (supabaseRef.current === null) {
    try {
      supabaseRef.current = createClient();
    } catch {
      // eslint-disable-next-line react-hooks/refs -- ref init, not setState
      supabaseRef.current = null;
    }
  }

  // Leading-edge debounce: one matrix toggle writes a single row but a burst
  // (e.g. several quick toggles, or an upsert that fans out) should refresh
  // once, not once per event.
  const lastRefreshRef = React.useRef(0);
  const pendingRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  // Latest-wins message across a debounced burst: several quick toggles collapse
  // to one refresh, and the toast names the most recent change.
  const pendingMsgRef = React.useRef<PermissionToast | null>(null);
  // A hidden tab does nothing for a change; it remembers that one arrived and
  // refreshes once, with one toast, when it is visible again (as the stock
  // refresh does).
  const dirtyWhileHiddenRef = React.useRef(false);
  const isHidden = () => document.visibilityState === 'hidden';
  // The 800 ms debounce, then the refresh and its toast. Runs only on a
  // visible tab.
  const settle = React.useCallback(() => {
    const fire = () => {
      lastRefreshRef.current = Date.now();
      const m = pendingMsgRef.current;
      pendingMsgRef.current = null;
      if (m) toast.message(m.title, { description: m.description });
      router.refresh();
    };
    const since = Date.now() - lastRefreshRef.current;
    if (since >= 800) {
      fire();
      return;
    }
    pendingRef.current = setTimeout(() => {
      pendingRef.current = null;
      // Hidden while the debounce ran: wait for the tab to come back.
      if (isHidden()) {
        dirtyWhileHiddenRef.current = true;
        return;
      }
      fire();
    }, 800 - since);
  }, [router]);
  const announce = React.useCallback(
    (msg: PermissionToast) => {
      pendingMsgRef.current = msg;
      if (isHidden()) {
        dirtyWhileHiddenRef.current = true;
        return;
      }
      if (pendingRef.current) return;
      // A small random wait first, so a role-wide change does not land in one second.
      const wait =
        PERMISSION_REFRESH_DELAY_MIN_MS + Math.random() * PERMISSION_REFRESH_DELAY_SPREAD_MS;
      pendingRef.current = setTimeout(() => {
        pendingRef.current = null;
        if (isHidden()) {
          dirtyWhileHiddenRef.current = true;
          return;
        }
        settle();
      }, wait);
    },
    [settle],
  );
  React.useEffect(() => {
    function onVisibilityChange() {
      if (isHidden() || !dirtyWhileHiddenRef.current) return;
      dirtyWhileHiddenRef.current = false;
      // A wait or debounce already running will do the refresh.
      if (pendingRef.current) return;
      settle();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (pendingRef.current) {
        clearTimeout(pendingRef.current);
        pendingRef.current = null;
      }
    };
  }, [settle]);

  React.useEffect(() => {
    const supabase = supabaseRef.current;
    if (!supabase) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;
    let stopAuthSync: () => void = () => {};

    async function start() {
      // Broadcast (not postgres_changes): the server pings this person's own
      // private channel `user:{id}:perms` on every override write that
      // concerns them. Reliable pub/sub — no RLS/replica-identity fragility.
      // The channel is joined with this person's token already on the socket,
      // and only the server can send on it.
      const stop = await ensureRealtimeAuth(supabase!);
      if (cancelled) {
        stop();
        return;
      }
      stopAuthSync = stop;
      channel = supabase!.channel(`user:${userId}:perms`, { config: { private: true } });
      channel.on('broadcast', { event: 'changed' }, ({ payload }) => {
        const p = (payload ?? {}) as {
          role?: string;
          userId?: string;
          permission?: string;
          granted?: boolean | null;
          organizationId?: string;
        };
        // The same person can belong to several organizations: a change in
        // another one is not about this screen.
        if (p.organizationId && p.organizationId !== organizationId) return;
        if (p.userId === userId || (!!p.role && p.role === role)) {
          announce(permissionChangeMessage(p.permission, p.granted));
        }
      });
      channel.subscribe((status, err) => noteJoinStatus('perms', status, err, refreshRef.current));
    }
    // Fail-silent: realtime unavailable, manual refresh still works.
    void start().catch(() => {});

    return () => {
      cancelled = true;
      stopAuthSync();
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
  }, [organizationId, userId, role, announce]);

  return null;
}
