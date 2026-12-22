import { Sentry } from './sentry';

/**
 * A private channel that cannot be joined says so once per kind of channel per
 * launch: one console.warn and one warning-level report, however often the
 * socket retries. The listener never falls back to a channel anyone can join;
 * its other safeguards (the Auth server's answer to a sign-out message, the
 * next snapshot sync for permissions, token expiry) stand. The report carries
 * the kind and the status only: no id, topic or breadcrumbs.
 */
const noted = new Set<string>();

export type PrivateChannelKind = 'sessions' | 'perms';

export function noteJoinStatus(kind: PrivateChannelKind, status: string): void {
  if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT') return;
  if (noted.has(kind)) return;
  noted.add(kind);
  try {
    console.warn(`[realtime] the private ${kind} channel could not be joined (${status})`);
    Sentry.withScope((scope) => {
      scope.addEventProcessor((event) => ({ ...event, breadcrumbs: [] }));
      Sentry.captureMessage('private realtime channel not joined', {
        level: 'warning',
        tags: { feature: 'realtime.private-join', channel: kind, status },
        fingerprint: ['realtime.private-join', kind],
      });
    });
  } catch {
    // Reporting is best-effort; it must never break a screen.
  }
}

/** For tests: forget what has been noted. */
export function forgetNotedJoins(): void {
  noted.clear();
}
