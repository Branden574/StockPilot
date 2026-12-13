import * as React from 'react';

import { noteJoinStatus } from './private-channel-join';
import { startRealtimeAuthSync } from './realtime-auth';
import { supabase } from './supabase';
import { fetchEffectivePermissions } from './use-effective-permissions';

/** One permission refresh per this many milliseconds, with one trailing run. */
export const PERMISSIONS_REFRESH_WINDOW_MS = 3000;

/**
 * Leading and trailing pacing: request() runs now when no window is open and
 * opens one; requests inside an open window are folded into one run when it
 * ends, which opens the next window. cancel() clears the timer and drops the
 * pending run for good.
 */
function pacedRefresh(run: () => void, windowMs: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;
  let stopped = false;
  const endWindow = () => {
    timer = null;
    if (!pending || stopped) return;
    pending = false;
    run();
    timer = setTimeout(endWindow, windowMs);
  };
  return {
    request() {
      if (stopped) return;
      if (timer) {
        pending = true;
        return;
      }
      run();
      timer = setTimeout(endWindow, windowMs);
    },
    cancel() {
      stopped = true;
      pending = false;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/**
 * What a permission message says. The server sends `organizationId` with every
 * message on the private channel; `permission` and `granted` name the change
 * (the web names them in a toast; the phone has no toast, so it only refetches).
 */
interface PermissionsMessage {
  role?: string;
  userId?: string;
  organizationId?: string;
}

/**
 * Whether a message is about this person's access in this workspace: it names
 * this person or this person's role, and not another organization (a person in
 * several of them receives the messages of all of them on one channel).
 */
function isForMe(
  payload: unknown,
  me: { organizationId: string; userId: string; role: string | null },
): boolean {
  const p = (payload ?? {}) as PermissionsMessage;
  if (p.organizationId && p.organizationId !== me.organizationId) return false;
  return p.userId === me.userId || (!!p.role && p.role === me.role);
}

/**
 * Listens on this person's own PRIVATE channel `user:{id}:perms` so the drawer
 * updates the instant an admin changes this user's access (the server sends on
 * that channel for every override write that concerns them; mirrors the web
 * PermissionsRealtime component).
 *
 * The channel is joined only after the person's token is on the socket, which
 * is kept in step when it refreshes, and only that person can receive on it:
 * there is no fallback to a channel anyone can join. A join that fails is said
 * once per launch (private-channel-join.ts).
 *
 * On a relevant message (it names THIS user or THIS user's role, and this
 * organization) it does a light fetchEffectivePermissions() -> persists the
 * new set -> notifies useEffectivePermissions() subscribers -> the drawer
 * re-renders with links added/removed. (No visible toast: mobile has no toast
 * lib; the live nav update is the feedback.)
 *
 * Pacing: the refresh is paced to one request per
 * PERMISSIONS_REFRESH_WINDOW_MS. The first matching message of a quiet period
 * refreshes at once; matching messages inside the window make exactly one
 * more refresh when the window ends, so a change is on the screen at once or
 * within one window, and a run of messages is never more than two requests
 * per window. Cleanup (sign-out, workspace or role change) clears the window
 * timer, drops any pending refresh, leaves the channel and stops following the
 * token.
 *
 * Fail-silent: if the socket can't open, the user falls back to the next
 * snapshot sync (60s/foreground). Never throws.
 */
export function usePermissionsRealtime(params: {
  organizationId: string | null;
  userId: string | null;
  role: string | null;
}): void {
  const { organizationId, userId, role } = params;

  React.useEffect(() => {
    if (!organizationId || !userId) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;
    let stopAuthSync: () => void = () => undefined;
    const paced = pacedRefresh(
      () => void fetchEffectivePermissions().catch(() => undefined),
      PERMISSIONS_REFRESH_WINDOW_MS,
    );
    const me = { organizationId, userId, role };

    async function start() {
      // Broadcast (not postgres_changes): the server pings this person's own
      // private channel on every override write that concerns them. Joined with
      // the token already on the socket; only the server can send on it.
      const stop = await startRealtimeAuthSync();
      if (cancelled) {
        stop();
        return;
      }
      stopAuthSync = stop;
      channel = supabase.channel(`user:${userId}:perms`, { config: { private: true } });
      channel.on('broadcast', { event: 'changed' }, ({ payload }) => {
        if (isForMe(payload, me)) paced.request();
      });
      channel.subscribe((status) => noteJoinStatus('perms', status));
    }
    // Fail-silent: realtime unavailable, the snapshot sync still refreshes.
    void start().catch(() => undefined);

    return () => {
      cancelled = true;
      paced.cancel();
      stopAuthSync();
      if (channel) {
        try {
          void supabase.removeChannel(channel);
        } catch {
          /* noop */
        }
      }
    };
  }, [organizationId, userId, role]);
}
