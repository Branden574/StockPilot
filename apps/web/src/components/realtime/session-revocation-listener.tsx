'use client';

import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { purgeInterruptedRuns } from '@/lib/interrupted-run';
import { forgetAppearanceAccount } from '@/components/theme/appearance-cookie';
import { forgetTourState } from '@/lib/onboarding/tour-state-cache';
import { noteJoinStatus } from '@/lib/realtime/private-join';
import { createClient } from '@/lib/supabase/client';
import { ensureRealtimeAuth } from '@/lib/supabase/realtime-auth';

import { sessionIdFromAccessToken } from './session-id-from-token';

/**
 * Listens for a "you've been signed out" broadcast targeting THIS device and, if
 * matched, signs out + redirects to /signin live. Mirrors PermissionsRealtime.
 * Fail-silent: if the socket can't open, the refresh-token revocation + token
 * expiry still lock the device out within the hour.
 */
export function SessionRevocationListener({ userId }: { userId: string }) {
  const router = useRouter();
  const supabaseRef = React.useRef<ReturnType<typeof createClient> | null>(null);
  if (supabaseRef.current === null) {
    try {
      supabaseRef.current = createClient();
    } catch {
      supabaseRef.current = null;
    }
  }
  const mySessionIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    const supabase = supabaseRef.current;
    if (!supabase) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;
    let stopAuthSync: () => void = () => {};

    async function start() {
      const {
        data: { session },
      } = await supabase!.auth.getSession();
      // session_id claim identifies our own auth.sessions row. Used ONLY to
      // match a broadcast to this tab, never to authorize anything.
      mySessionIdRef.current = sessionIdFromAccessToken(session?.access_token);
      if (cancelled) return;
      // The channel is private: it is joined with this person's token already
      // on the socket, and only the server can send on it.
      const stop = await ensureRealtimeAuth(supabase!);
      if (cancelled) {
        stop();
        return;
      }
      stopAuthSync = stop;
      channel = supabase!.channel(`user:${userId}:sessions`, { config: { private: true } });
      channel.on('broadcast', { event: 'revoked' }, ({ payload }) => {
        const p = (payload ?? {}) as { sessionIds?: string[]; keepId?: string | null };
        const mine = mySessionIdRef.current;
        const targeted =
          (Array.isArray(p.sessionIds) && !!mine && p.sessionIds.includes(mine)) ||
          ('keepId' in p && !!mine && p.keepId !== mine);
        if (!targeted) return;
        // Only the server sends on this channel, and it still checks: every
        // server path revokes BEFORE it broadcasts (sessions.ts), so a real
        // message means GoTrue no longer knows this session. Ask it: a session
        // it still accepts means the message is stale, and nothing happens; a
        // request that could not be made proves nothing either way, and token
        // expiry still ends a revoked session. Only an answer that the session
        // is gone signs this tab out. (The phone's
        // listener is use-session-revocation.ts, which states its own rule.)
        void (async () => {
          const { error } = await supabase!.auth.getUser();
          if (!error) return;
          if (isAuthRetryableFetchError(error)) return;
          // Per-person state kept for the browser session goes with the session.
          forgetTourState();
          // And the appearance's account sync record (Liquid Glass plan 3.3);
          // the device keeps its appearance.
          forgetAppearanceAccount();
          // So does what an interrupted run kept in this tab
          // (lib/interrupted-run): a revoke ends the session on purpose (the
          // account did it, on another device or tab, or an admin did), so
          // nothing is kept for after signing in again.
          purgeInterruptedRuns();
          // scope:'local' clears ONLY this browser. The authoritative server-side
          // revoke already happened (the broadcaster deleted our auth.sessions
          // row); a default global signOut here would cascade and revoke the
          // user's OTHER devices too — defeating "sign out just this one".
          await supabase!.auth.signOut({ scope: 'local' }).catch(() => {});
          toast.message('You were signed out from another device.');
          router.replace('/signin');
        })();
      });
      channel.subscribe((status, err) =>
        noteJoinStatus('sessions', status, err, () => router.refresh()),
      );
    }
    void start();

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
    };
  }, [userId, router]);

  return null;
}
