import 'server-only';

import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import { can, type Permission } from '@stockpilot/core';

import type { ServiceContext } from '@/server/services/context';

/**
 * Connector export events (outbox_events, drained to QuickBooks, Sage Intacct
 * and Zendesk) are recorded here and nowhere else in the app.
 *
 * Every event is written through the service client, with the topic and
 * payload each caller has always sent and the dedupe key `<topic>:<aggregate
 * id>` (the key uses the id in lower case), after the action that causes it
 * has succeeded. The organization is never taken from
 * a request:
 *
 *   - publishOutboxEvent(ctx, ...) is for a signed-in member's action. The
 *     organization is the checked service context's, and the context must
 *     hold the permission the topic's action requires (EVENT_TOPICS), which
 *     the calling service has already asserted before the action ran. A
 *     context without it records nothing and the refusal is reported.
 *   - publishOutboxEventForResolvedOrganization(...) is for the two paths
 *     with no signed-in member (a requester's return, a confirmed public
 *     order request). The organization is the one the server resolved from
 *     the return token, the portal or member order, or the confirm step's
 *     answer for the request it confirmed. Only those two topics are
 *     accepted, and
 *     src/test/outbox-publish-sites.guard.test.ts pins its callers.
 *
 * Best effort, as each caller always was: neither function throws, so a
 * failed write never undoes the action that already succeeded. A failed
 * write (an error answer, a thrown call, a missing service key) is reported
 * under the tag `outbox.publish` instead of being dropped. A repeated key is
 * not an error: the function answers no id and the first event stands.
 *
 * publishOutboxEvent answers which of those happened: true when this call
 * recorded the event, false when the event was already recorded (the key
 * was there), undefined when it is not known (refused, failed or thrown).
 * A caller whose other effects must happen once per document can follow
 * that answer: the unique key makes exactly one call the first.
 *
 * A MISSED EVENT IS REMEMBERED (docket B85, migration 0528). When a member
 * action's write fails (an error answer or a thrown call), the helper asks
 * the database, with the member's own session and never the service client,
 * to note which event was missed: the checked context's organization, the
 * topic and the record's id, never a payload. The database function decides
 * whether that member may note it (their own action, on a record of that
 * organization they could act on, less than 24 hours old) and records no
 * export itself. The export drain's cron
 * later records each noted event once through queueMissedExportEvent (the
 * service client), with a payload rebuilt from the stored record
 * (server/services/missed-export-events.ts). Four topics are noted (the ones
 * the database function knows); order.problem and the two paths with no
 * signed-in member are reported only, as before. When the function is not
 * there (this web deployed before the migration) nothing is noted and
 * nothing more is reported.
 */

/** Each topic the app records: the aggregate it names, and the permission of
 *  the member action that records it (null: no member action records it). */
const EVENT_TOPICS = {
  'purchase_order.ordered': {
    aggregateType: 'purchase_order',
    permission: 'purchase_orders:manage',
  },
  'receipt.posted': { aggregateType: 'receipt', permission: 'stock:adjust' },
  'return.created': { aggregateType: 'return', permission: 'returns:manage' },
  'return.closed': { aggregateType: 'return', permission: 'returns:manage' },
  'order.problem': { aggregateType: 'order_request', permission: 'orders:approve' },
  'public_request.created': { aggregateType: 'order_request', permission: null },
} as const satisfies Record<string, { aggregateType: string; permission: Permission | null }>;

export type OutboxTopic = keyof typeof EVENT_TOPICS;

/** Topics a signed-in member's action records. */
export type MemberOutboxTopic = {
  [T in OutboxTopic]: (typeof EVENT_TOPICS)[T]['permission'] extends null ? never : T;
}[OutboxTopic];

/** Topics recorded with no signed-in member: a requester's return and a confirmed public order request. */
export type ResolvedOutboxTopic = 'return.created' | 'public_request.created';

const RESOLVED_TOPICS: ReadonlySet<string> = new Set<ResolvedOutboxTopic>([
  'return.created',
  'public_request.created',
]);

/** How the server resolved the organization of an event with no signed-in member. */
export type ResolvedOrganization = {
  organizationId: string;
  /** requester_return: the order behind a return token, a portal order or a
   *  member's own order (returns.ts createRequesterRpc);
   *  public_request_confirmation: the organization the confirm step answered
   *  for the public order request it confirmed (the public confirm route). */
  resolvedBy: 'requester_return' | 'public_request_confirmation';
};

export interface OutboxEventInput<T extends OutboxTopic> {
  topic: T;
  /** The purchase order, receipt, return or order the event is about. */
  aggregateId: string;
  payload: Record<string, unknown>;
}

const TAG = 'outbox.publish';

/** The topics the database notes when their write fails (migration 0528). */
const NOTED_TOPICS: ReadonlySet<string> = new Set<MemberOutboxTopic>([
  'purchase_order.ordered',
  'receipt.posted',
  'return.created',
  'return.closed',
]);

/** One noted event, as the export drain's cron reads it. */
export interface MissedExportEvent {
  id: string;
  organizationId: string;
  topic: string;
  aggregateId: string;
}

/** What the database did with a noted event (queue_missed_export_event). */
export type MissedExportOutcome =
  | 'queued'
  | 'already_recorded'
  | 'expired'
  | 'not_publishable'
  | 'payload_required'
  | 'settled'
  | 'not_found';

const MISSED_OUTCOMES: ReadonlySet<string> = new Set<MissedExportOutcome>([
  'queued',
  'already_recorded',
  'expired',
  'not_publishable',
  'payload_required',
  'settled',
  'not_found',
]);

/**
 * Records one export event for a signed-in member's action, through the
 * service client, in the organization of `ctx`. Call it only after the
 * action it reports has succeeded. Never throws.
 */
export async function publishOutboxEvent<T extends MemberOutboxTopic>(
  ctx: ServiceContext,
  event: OutboxEventInput<T>,
): Promise<boolean | undefined> {
  const permission = EVENT_TOPICS[event.topic]?.permission;
  if (!permission || !can(ctx, permission)) {
    void reportError(
      new Error(
        `export event not recorded: the context does not hold ${permission ?? 'a member permission'}`,
      ),
      {
        tag: TAG,
        organizationId: ctx.organizationId,
        extra: { topic: event.topic, aggregateId: event.aggregateId, reason: 'permission' },
      },
    );
    return undefined;
  }
  const result = await write(ctx.organizationId, event);
  if (result.failed) await noteMissed(ctx, event);
  return result.recorded;
}

/**
 * Asks the database to remember an event whose write just failed, with the
 * member's own session. Never throws. A database without the function
 * (PGRST202) is today's behaviour: nothing noted, nothing more reported.
 */
async function noteMissed(
  ctx: ServiceContext,
  event: OutboxEventInput<MemberOutboxTopic>,
): Promise<void> {
  if (!NOTED_TOPICS.has(event.topic)) return;
  const extra = { topic: event.topic, aggregateId: event.aggregateId };
  try {
    const { data, error } = await ctx.supabase.rpc('note_missed_export_event', {
      p_org_id: ctx.organizationId,
      p_topic: event.topic,
      p_aggregate_id: event.aggregateId,
    });
    if (error) {
      if ((error as { code?: string }).code === 'PGRST202') return;
      void reportError(error, {
        tag: TAG,
        organizationId: ctx.organizationId,
        extra: { ...extra, reason: 'note_failed' },
      });
      return;
    }
    if (data !== 'noted' && data !== 'already_noted') {
      void reportError(new Error('missed export event not noted'), {
        tag: TAG,
        organizationId: ctx.organizationId,
        extra: { ...extra, reason: 'note_not_accepted' },
      });
    }
  } catch (err) {
    void reportError(err, {
      tag: TAG,
      organizationId: ctx.organizationId,
      extra: { ...extra, reason: 'note_threw' },
    });
  }
}

/**
 * Records one export event with no signed-in member (a requester's return,
 * a confirmed public order request), through the service client, in the
 * organization the server resolved. Never throws.
 */
export async function publishOutboxEventForResolvedOrganization<T extends ResolvedOutboxTopic>(
  resolved: ResolvedOrganization,
  event: OutboxEventInput<T>,
): Promise<void> {
  if (!RESOLVED_TOPICS.has(event.topic)) {
    void reportError(new Error('export event not recorded: topic not recorded without a member'), {
      tag: TAG,
      organizationId: resolved.organizationId,
      extra: {
        topic: event.topic,
        aggregateId: event.aggregateId,
        reason: 'topic',
        resolvedBy: resolved.resolvedBy,
      },
    });
    return;
  }
  await write(resolved.organizationId, event);
}

/** recorded: true when this call recorded the event; false when it was
 *  already recorded (no id back, no error); undefined when not known.
 *  failed: the write did not happen (an error answer or a thrown call). */
async function write(
  organizationId: string,
  event: OutboxEventInput<OutboxTopic>,
): Promise<{ recorded: boolean | undefined; failed: boolean }> {
  const extra = { topic: event.topic, aggregateId: event.aggregateId };
  try {
    const { data, error } = await createAdminClient().rpc('publish_outbox', {
      p_org_id: organizationId,
      p_topic: event.topic,
      p_aggregate_type: EVENT_TOPICS[event.topic].aggregateType,
      p_aggregate_id: event.aggregateId,
      p_payload: event.payload,
      p_dedupe_key: `${event.topic}:${event.aggregateId.toLowerCase()}`,
    });
    if (error) {
      void reportError(error, {
        tag: TAG,
        organizationId,
        extra: { ...extra, reason: 'write_failed' },
      });
      return { recorded: undefined, failed: true };
    }
    // publish_outbox returns the new row's id, or null when the key was
    // already there (on conflict do nothing). Any other answer is not known.
    if (typeof data === 'string' && data !== '') return { recorded: true, failed: false };
    if (data === null) return { recorded: false, failed: false };
    return { recorded: undefined, failed: false };
  } catch (err) {
    void reportError(err, { tag: TAG, organizationId, extra: { ...extra, reason: 'threw' } });
    return { recorded: undefined, failed: true };
  }
}

/**
 * Records one noted event, once, through the service client (the export
 * drain's cron only; src/test/outbox-publish-sites.guard.test.ts pins its
 * caller). The database function decides: it records the event in the same
 * transaction as it settles the noted row, never one that is 24 hours old or
 * more, never one whose record is gone, cancelled or reversed, and never one
 * already recorded. `payload` is rebuilt from the stored record, or null
 * when the record could not be found (the database then settles the row
 * without recording anything). An expired event is reported under
 * `outbox.publish`, as a failed write is. Never throws; undefined when the
 * answer is not known.
 */
export async function queueMissedExportEvent(
  missed: MissedExportEvent,
  payload: Record<string, unknown> | null,
): Promise<MissedExportOutcome | undefined> {
  const extra = { topic: missed.topic, aggregateId: missed.aggregateId };
  try {
    const { data, error } = await createAdminClient().rpc('queue_missed_export_event', {
      p_id: missed.id,
      p_payload: payload,
    });
    if (error) {
      void reportError(error, {
        tag: TAG,
        organizationId: missed.organizationId,
        extra: { ...extra, reason: 'missed_write_failed' },
      });
      return undefined;
    }
    if (typeof data !== 'string' || !MISSED_OUTCOMES.has(data)) return undefined;
    if (data === 'expired') {
      void reportError(new Error('export event not recorded: missed more than 24 hours ago'), {
        tag: TAG,
        organizationId: missed.organizationId,
        extra: { ...extra, reason: 'missed_expired' },
      });
    }
    return data as MissedExportOutcome;
  } catch (err) {
    void reportError(err, {
      tag: TAG,
      organizationId: missed.organizationId,
      extra: { ...extra, reason: 'missed_threw' },
    });
    return undefined;
  }
}
