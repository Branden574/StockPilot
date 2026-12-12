import * as React from 'react';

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
 * Subscribes to the permission-override tables (web mig 0207, published for
 * realtime by 0209) so the drawer updates the instant an admin changes this
 * user's access — no app restart or manual sync. Mirrors the web
 * PermissionsRealtime component.
 *
 * On a relevant change (a role_permission_overrides row for THIS user's role,
 * or a user_permission_overrides row for THIS user) it does a light
 * fetchEffectivePermissions() → persists the new set → notifies
 * useEffectivePermissions() subscribers → the drawer re-renders with links
 * added/removed. (No visible toast: mobile has no toast lib; the live nav
 * update is the feedback. RLS already scopes which events this client receives,
 * so the org/user filters are just to avoid refreshing on an unrelated change.)
 *
 * Pacing: the refresh is paced to one request per
 * PERMISSIONS_REFRESH_WINDOW_MS. The first matching message of a quiet period
 * refreshes at once; matching messages inside the window make exactly one
 * more refresh when the window ends, so a change is on the screen at once or
 * within one window, and a run of messages is never more than two requests
 * per window. Cleanup (sign-out, workspace or role change) clears the window
 * timer and drops any pending refresh.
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
    const paced = pacedRefresh(
      () => void fetchEffectivePermissions().catch(() => undefined),
      PERMISSIONS_REFRESH_WINDOW_MS,
    );
    try {
      // Broadcast (not postgres_changes): the server pings `perms:{org}` on every
      // override write — reliable pub/sub, no RLS/replica-identity/token issues.
      channel = supabase.channel(`perms:${organizationId}`);
      channel.on('broadcast', { event: 'changed' }, ({ payload }) => {
        const p = (payload ?? {}) as { role?: string; userId?: string };
        if (p.userId === userId || (!!p.role && p.role === role)) paced.request();
      });
      channel.subscribe();
    } catch {
      /* realtime unavailable — snapshot sync still refreshes permissions */
    }

    return () => {
      paced.cancel();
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
