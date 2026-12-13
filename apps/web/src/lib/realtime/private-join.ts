'use client';

import { reportError } from '@/lib/error-reporter-core';

/**
 * A private channel that cannot be joined says so once per page load: one
 * console.warn and one warning-level report per kind of channel, however often
 * the socket retries. The listener never falls back to a channel anyone can
 * join; its other safeguards (the Auth check on a sign-out message, a refresh on
 * navigation, token expiry) stand.
 */
const noted = new Set<string>();

export type PrivateChannelKind = 'sessions' | 'perms';

export function noteJoinStatus(kind: PrivateChannelKind, status: string): void {
  if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT') return;
  if (noted.has(kind)) return;
  noted.add(kind);
  console.warn(`[realtime] the private ${kind} channel could not be joined (${status})`);
  void reportError(new Error(`private ${kind} channel not joined: ${status}`), {
    tag: 'realtime.private-join',
    level: 'warning',
    extra: { channel: kind, status },
  });
}

/** For tests: forget what has been noted. */
export function forgetNotedJoins(): void {
  noted.clear();
}
