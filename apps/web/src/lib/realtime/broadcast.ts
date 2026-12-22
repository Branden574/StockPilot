import 'server-only';

import type { SessionRevokedReason } from '@stockpilot/core';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { keepAlive } from '@/server/services/lib/defer';

/**
 * Realtime Broadcast sends (best-effort; nothing here ever rejects).
 *
 * THE PER-PERSON CHANNELS ARE PRIVATE. `user:<id>:sessions` and
 * `user:<id>:perms` are joined as private channels, so only the person whose
 * id is in the name can receive on them (the two read rules of migration
 * 0570), and only the server can send on them: the send below uses the service
 * role key, which no browser or phone holds. This file is the one place on the
 * server that builds these topics (broadcast.guard.test.ts pins that).
 *
 * THE SECOND COPY. Until every phone listens on the private channels, each
 * message is also sent on the channel names the earlier app versions join. That
 * copy carries only what such a version needs to match the message: no
 * `reason`, no permission label, no live session id. It sits behind
 * SEND_PUBLIC_COPIES, the one constant its retirement deletes.
 *
 * KEPT ALIVE PAST THE RESPONSE. The sends start here and are handed to after()
 * (lib/defer.ts keepAlive), so the platform keeps the invocation running until
 * they answer (at most the 4 s timeout each). Without it, Vercel could suspend
 * the instance with a POST in flight, and the other open screens never heard of
 * the change. The returned promise is the same work, so a caller that awaits it
 * sees no change.
 *
 * A SEND IS CHECKED. The endpoint answers 202 on acceptance; any other answer,
 * or a send that could not be made, is reported once per copy (level warning)
 * and never rejects.
 */

/** Whether the copy on the earlier channel names is still sent. Deleted by the retirement. */
export const SEND_PUBLIC_COPIES = true;

/** Most private messages in one send, and most recipients of one role-wide change. */
const MESSAGES_PER_SEND = 100;
const MOST_ROLE_RECIPIENTS = 1000;
const SEND_TIMEOUT_MS = 4000;

type Copy = 'private' | 'public';

interface Message {
  topic: string;
  event: string;
  payload: Record<string, unknown>;
  private: boolean;
}

/** What may travel on a sessions message: no live session id, a reason only on the private copy. */
export type SessionsRevokedPayload =
  | { keepId: null; reason?: SessionRevokedReason }
  | { sessionIds: string[] };

/** What a permission-change message names. Routing labels only; none is sensitive. */
export interface PermissionsTarget {
  role?: string;
  userId?: string;
  permission?: string;
  granted?: boolean | null;
}

/**
 * One POST of messages to the broadcast endpoint with the key that fits the
 * copy. Never rejects: a missing key, a refused or failed send is reported once.
 */
async function send(
  messages: Message[],
  copy: Copy,
  tag: string,
  extra: Record<string, string | number> = {},
): Promise<void> {
  if (messages.length === 0) return;
  const key = copy === 'private' ? env.SUPABASE_SERVICE_ROLE_KEY : env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) {
    void reportError(new Error('realtime broadcast has no key for the private copy'), {
      tag,
      level: 'warning',
      extra: { copy, ...extra },
    });
    return;
  }
  try {
    const res = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: key,
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ messages }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (res.status !== 202) {
      void reportError(new Error(`realtime broadcast answered ${res.status}`), {
        tag,
        level: 'warning',
        extra: { copy, status: res.status, ...extra },
      });
    }
  } catch (e) {
    void reportError(e, { tag, level: 'warning', extra: { copy, ...extra } });
  }
}

/**
 * The sessions of `userId` ended. The private copy carries the payload as it is
 * (a `reason` included); the copy on the earlier channel name carries it
 * without the reason.
 */
export function broadcastSessionsRevoked(
  userId: string,
  payload: SessionsRevokedPayload,
): Promise<void> {
  const topic = `user:${userId}:sessions`;
  const tag = 'realtime.sessions-broadcast';
  const sends = [
    send([{ topic, event: 'revoked', payload: { ...payload }, private: true }], 'private', tag),
  ];
  if (SEND_PUBLIC_COPIES) {
    const reduced = 'sessionIds' in payload ? { sessionIds: payload.sessionIds } : { keepId: null };
    sends.push(send([{ topic, event: 'revoked', payload: reduced, private: false }], 'public', tag));
  }
  // Together, handed to the platform, answered when all have.
  const all = Promise.all(sends).then(() => undefined);
  keepAlive(all);
  return all;
}

/** The accepted members of a role in an organization, or null when they cannot be read. */
async function membersOfRole(organizationId: string, role: string): Promise<string[] | null> {
  try {
    const { data, error } = await createAdminClient()
      .from('organization_members')
      .select('user_id')
      .eq('organization_id', organizationId)
      .eq('role', role as never)
      .not('accepted_at', 'is', null)
      .limit(MOST_ROLE_RECIPIENTS + 1);
    if (error || !Array.isArray(data)) {
      void reportError(new Error('realtime perms recipients could not be read'), {
        tag: 'realtime.perms-broadcast',
        level: 'warning',
        extra: { copy: 'private', organizationId },
      });
      return null;
    }
    return data
      .map((r) => (r as { user_id?: unknown }).user_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch (e) {
    void reportError(e, {
      tag: 'realtime.perms-broadcast',
      level: 'warning',
      extra: { copy: 'private', organizationId },
    });
    return null;
  }
}

async function sendPermissionsChanged(
  organizationId: string,
  target: PermissionsTarget,
): Promise<void> {
  const tag = 'realtime.perms-broadcast';
  const sends: Array<Promise<void>> = [];

  // Private copies: one message per affected member, on that member's own channel.
  let recipients: string[] | null = null;
  if (target.userId) recipients = [target.userId];
  else if (target.role) recipients = await membersOfRole(organizationId, target.role);
  if (recipients && recipients.length > MOST_ROLE_RECIPIENTS) {
    void reportError(new Error('realtime perms change has more recipients than one send covers'), {
      tag,
      level: 'warning',
      extra: { copy: 'private', organizationId, recipients: recipients.length },
    });
    recipients = recipients.slice(0, MOST_ROLE_RECIPIENTS);
  }
  const payload = { ...target, organizationId };
  // Without the key no private copy can go: say so once, not once per batch.
  if (!env.SUPABASE_SERVICE_ROLE_KEY) {
    void reportError(new Error('realtime broadcast has no key for the private copy'), {
      tag,
      level: 'warning',
      extra: { copy: 'private', organizationId },
    });
    recipients = null;
  }
  const messages: Message[] = (recipients ?? []).map((id) => ({
    topic: `user:${id}:perms`,
    event: 'changed',
    payload,
    private: true,
  }));
  for (let i = 0; i < messages.length; i += MESSAGES_PER_SEND) {
    sends.push(send(messages.slice(i, i + MESSAGES_PER_SEND), 'private', tag, { organizationId }));
  }

  // The copy on the earlier channel name: only the match, never the permission.
  if (SEND_PUBLIC_COPIES) {
    const reduced: Record<string, string> = {};
    if (target.userId) reduced.userId = target.userId;
    if (target.role) reduced.role = target.role;
    sends.push(
      send(
        [{ topic: `perms:${organizationId}`, event: 'changed', payload: reduced, private: false }],
        'public',
        tag,
        { organizationId },
      ),
    );
  }
  await Promise.all(sends);
}

/**
 * Permission-change ping (mig 0207+). `permission` + `granted` are OPTIONAL
 * routing labels so the affected member's toast can name the exact permission
 * ("You were granted ..."); a permission KEY is a static app concept, not
 * sensitive data. Omitting them degrades cleanly to the generic toast. The
 * message names the organization so a person in several of them reacts only to
 * the one it is about.
 */
export function broadcastPermissionsChanged(
  organizationId: string,
  target: PermissionsTarget,
): Promise<void> {
  const work = sendPermissionsChanged(organizationId, target).catch((e) => {
    void reportError(e, {
      tag: 'realtime.perms-broadcast',
      level: 'warning',
      extra: { organizationId },
    });
  });
  keepAlive(work);
  return work;
}
