import 'server-only';

import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

import { chatField, type ChatChannel } from '@/lib/chat-text';
import { reportError } from '@/lib/error-reporter';
import { isSsrfRefusal, safeFetch, SsrfBlockedError } from '@/lib/ssrf-guard';
import { createAdminClient } from '@/lib/supabase/admin';
import { mapWithConcurrency } from '@/lib/supabase/in-filter';

import {
  assertModuleEnabled,
  assertPermission,
  ServiceError,
  withContext,
  type ServiceContext,
} from './context';
import { keepAlive } from './lib/defer';
import { listRows } from './lib/list-rows';
import {
  isPermanentRefusal,
  postgrestErrorText,
  type PostgrestLikeError,
} from './lib/postgrest-error';

/**
 * Outbound event delivery — the engine behind generic webhooks + Slack/Teams
 * alerts (migration 0169). Domain code calls `dispatchEvent(org, type, payload)`
 * (best-effort, never throws); it persists one `integration_deliveries` row per
 * subscribed endpoint (durable outbox) and attempts immediate delivery. The
 * every-5-min drain-outbox cron calls `drainIntegrationDeliveries` to retry
 * failures with exponential backoff (→ 'dead' at max_attempts).
 *
 * Webhooks are HMAC-SHA256 signed (Stripe-style `t=…,v1=…`) and delivered via
 * the SSRF-hardened `safeFetch` (blocks localhost/RFC-1918/metadata IPs +
 * DNS-rebinding). Slack/Teams post a formatted message to their incoming-webhook
 * URL. Outbound only — nothing here ingests data into StockPilot.
 */

export const INTEGRATION_EVENT_TYPES = [
  'stock.low',
  'order.created',
  'order.approved',
  'order.denied',
  'order.in_transit',
  'order.cancelled',
  'order.status_changed',
  'order.completed',
  'po.created',
  'po.updated',
  'po.received',
  'po.cancelled',
  'return.created',
  'return.approved',
  'return.closed',
  'return.denied',
  // Returns RX-1 (0394).
  'return.received',
  'return.cancelled',
  // Returns RX-2 (0396): an exchange approved with its linked replacement order.
  'return.exchange_approved',
  'cycle_count.completed',
  // Security feed (cybersecurity monitoring Phase 1, 2026-06-12): forensic-
  // relevant account/credential events an org admin wants in a #security
  // channel in real time. Payloads carry NO secrets — names/prefixes/roles
  // only (the delivery body lands in third-party Slack/Teams/webhook infra).
  'security.new_device_login',
  'security.mfa_unenrolled',
  'security.mfa_policy_changed',
  'security.api_key_created',
  'security.api_key_revoked',
  'security.member_role_changed',
  'security.export_rate_limited',
] as const;

export type IntegrationEventType = (typeof INTEGRATION_EVENT_TYPES)[number];

/**
 * Event types a PUBLIC API key (scope `webhooks:manage`) may subscribe to.
 * Excludes the `security.*` forensic feed (member emails, IPs, MFA/role changes,
 * key lifecycle) — that stream is only wirable by an interactive admin in the
 * dashboard (e.g. a #security Slack channel), never by a long-lived automation
 * credential that could exfiltrate it to an arbitrary endpoint.
 */
export const PUBLIC_HOOK_EVENT_TYPES = INTEGRATION_EVENT_TYPES.filter(
  (t) => !t.startsWith('security.'),
) as readonly string[];

export type EndpointType = 'webhook' | 'slack' | 'teams';

const MAX_ATTEMPTS = 6;
const DELIVERY_TIMEOUT_MS = 8000;
/**
 * How long a claimed delivery is reserved for (SP-067). Long enough to cover
 * the whole outbound attempt (8s timeout) plus the finalize round trip, so a
 * cron tick that lands mid-flight sees the row as not-yet-due and leaves it
 * alone. Short enough that a worker killed mid-send (a frozen serverless
 * invocation) frees the row within seconds instead of stranding it.
 */
const CLAIM_LEASE_MS = DELIVERY_TIMEOUT_MS + 5_000;

/**
 * Deliveries the drain keeps in flight at once. Each one is a claim UPDATE,
 * an outbound POST and one or two finalize UPDATEs; starting a whole tick's
 * 100 together put 100 PostgREST writes on the gateway in the same moment.
 * The per-delivery 8 s timeout keeps one slow endpoint from holding the rest.
 */
export const DRAIN_DELIVERY_CONCURRENCY = 10;

/**
 * The drain starts no new delivery after this long. With the cap above, 100
 * deliveries to an endpoint that hangs for the full 8 s would take 80 s, and
 * the drain-outbox cron has maxDuration 60 (and runs other work first). A row
 * that is not started is not claimed, so it stays pending for the next tick.
 */
export const DRAIN_TIME_BUDGET_MS = 30_000;

/**
 * This drain's share of a drain-outbox cron run (docket B81). The cron runs
 * it first, with a deadline this long after the run starts: it starts
 * deliveries for the first 7 s, and the last one it starts (with at least
 * CLAIM_LEASE_MS left) ends inside the share, so the exports that follow get
 * the rest of the run. Run last, it was left no time when the exports used
 * the run, and due retries waited tick after tick. When the share leaves due
 * rows unstarted, the cron drains again after the other stages, to the run's
 * deadline, with the time they left (drain-outbox route).
 */
export const WEBHOOK_DRAIN_SHARE_MS = CLAIM_LEASE_MS + 7_000;

/**
 * How long dispatch waits before it tries the endpoint read, or the delivery
 * insert, again after a failure: three tries in all (docket B82). A brief
 * failure lost the event, because the cron retries only deliveries that
 * exist. A read changes nothing, and the delivery ids are chosen before the
 * first try, so either step is safe to repeat. Each wait is its delay times
 * 0.5 to 1.5 (withDispatchRetries).
 */
export const DISPATCH_RETRY_DELAYS_MS = [1_000, 3_000];
/** Backoff: ~1m, 2m, 4m, 8m, 16m, capped at 30m. */
function backoffMs(attempt: number): number {
  return Math.min(30 * 60_000, 60_000 * 2 ** Math.max(0, attempt - 1));
}

interface EndpointRow {
  id: string;
  organization_id: string;
  type: EndpointType;
  url: string;
  secret: string | null;
}

interface DeliveryRow {
  id: string;
  endpoint_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

type Admin = ReturnType<typeof createAdminClient>;

// ── Event → human-readable copy (for Slack/Teams cards) ─────────────────────
/**
 * The card's words. Titles are fixed. Every text field of the event's data is
 * read through `s`, which hands it to chatField (lib/chat-text.ts): on one
 * line, at most 300 characters, and escaped for `channel`, so Slack and Teams
 * show it as text. A field with nothing left to show reads as missing, so the
 * card's fallback words apply. Every present and future field is covered: a
 * template can only reach the data's text through `s`.
 */
export function describeEvent(
  eventType: string,
  data: Record<string, unknown>,
  channel: ChatChannel = 'plain',
): { title: string; summary: string } {
  const s = (k: string) => {
    const value = data[k];
    return typeof value === 'string' ? chatField(value, channel) || undefined : undefined;
  };
  const n = (k: string) => (typeof data[k] === 'number' ? (data[k] as number) : undefined);
  switch (eventType) {
    case 'stock.low':
      return {
        title: '⚠️ Low stock',
        summary: `${s('name') ?? 'An item'}${s('sku') ? ` (${s('sku')})` : ''} is at ${n('quantity') ?? '?'} — at/under its reorder point${n('reorderPoint') != null ? ` of ${n('reorderPoint')}` : ''}.`,
      };
    case 'order.created':
      return { title: '🧾 New order', summary: `Order ${s('orderNumber') ?? s('id') ?? ''} was created${s('requester') ? ` by ${s('requester')}` : ''}.` };
    case 'order.approved':
      return { title: '✅ Order Approved', summary: `Order ${s('orderNumber') ?? s('id') ?? ''} was approved.` };
    case 'order.denied':
      return {
        title: '❌ Order Denied',
        summary: `Order ${s('orderNumber') ?? s('id') ?? ''} was denied${s('reason') ? ': ' + s('reason') : ''}.`,
      };
    case 'order.in_transit':
      return { title: '🚚 Order In Transit', summary: `Order ${s('orderNumber') ?? s('id') ?? ''} is now in transit.` };
    case 'order.cancelled':
      return { title: '🚫 Order Cancelled', summary: `Order ${s('orderNumber') ?? s('id') ?? ''} was cancelled.` };
    case 'order.status_changed':
      return { title: '🔄 Order updated', summary: `Order ${s('orderNumber') ?? s('id') ?? ''} → ${s('status') ?? 'updated'}.` };
    case 'order.completed':
      return {
        title: '✅ Order Completed',
        summary: `Order ${s('orderNumber') ?? s('id') ?? ''} was completed${s('signerName') ? ` by ${s('signerName')}` : ''}.`,
      };
    case 'po.created':
      return { title: '📦 New purchase order', summary: `PO ${s('poNumber') ?? s('id') ?? ''} created${s('supplier') ? ` for ${s('supplier')}` : ''}.` };
    case 'po.updated':
      return { title: '✏️ Purchase order updated', summary: `PO ${s('poNumber') ?? s('id') ?? ''} was updated.` };
    case 'po.received':
      return { title: '📥 PO received', summary: `PO ${s('poNumber') ?? s('id') ?? ''} was received.` };
    case 'po.cancelled':
      return { title: '🚫 Purchase Order Cancelled', summary: `PO ${s('poNumber') ?? s('id') ?? ''} was cancelled.` };
    case 'return.created':
      return { title: '↩️ Return started', summary: `A return was started${s('orderNumber') ? ` for order ${s('orderNumber')}` : ''}.` };
    case 'return.approved':
      return { title: '✅ Return Approved', summary: `Return ${s('returnNumber') ?? s('id') ?? ''} was approved.` };
    case 'return.closed':
      return {
        title: '📦 Return Closed',
        summary: `Return ${s('returnNumber') ?? s('id') ?? ''} was closed${s('disposition') ? ' (' + s('disposition') + ')' : ''}.`,
      };
    case 'return.denied':
      return {
        title: '❌ Return Denied',
        summary: `Return ${s('returnNumber') ?? s('id') ?? ''} was denied${s('reason') ? ': ' + s('reason') : ''}.`,
      };
    case 'return.received':
      return { title: 'Return received', summary: `Return ${s('returnNumber') ?? s('id') ?? ''} was received.` };
    case 'return.cancelled':
      return { title: 'Return cancelled', summary: `Return ${s('returnNumber') ?? s('id') ?? ''} was cancelled.` };
    case 'return.exchange_approved':
      return {
        title: 'Exchange approved',
        summary: `Return ${s('returnNumber') ?? s('returnId') ?? ''} was approved with an exchange${s('replacementOrderNumber') ? `; replacement order ${s('replacementOrderNumber')}` : ''}.`,
      };
    case 'cycle_count.completed':
      return { title: '🔢 Cycle count complete', summary: `A cycle count finished${s('warehouse') ? ` at ${s('warehouse')}` : ''}.` };
    case 'security.new_device_login':
      return {
        title: '🔐 New device sign-in',
        summary: `${s('email') ?? 'A member'} signed in from a device we haven't seen before${s('device') ? ` (${s('device')})` : ''}${s('ip') ? ` — IP ${s('ip')}` : ''}.`,
      };
    case 'security.mfa_unenrolled':
      return {
        title: '🚨 MFA disabled',
        summary: `${s('email') ?? 'A member'} removed their two-factor authentication. If this wasn't expected, review their account now.`,
      };
    case 'security.mfa_policy_changed':
      return {
        title: '🛡️ MFA policy changed',
        summary: `The organization MFA policy changed${s('from') ? ` from "${s('from')}"` : ''}${s('to') ? ` to "${s('to')}"` : ''}${s('email') ? ` (by ${s('email')})` : ''}.`,
      };
    case 'security.api_key_created':
      return {
        title: '🔑 API key created',
        summary: `A new API key "${s('name') ?? ''}"${s('prefix') ? ` (${s('prefix')}…)` : ''} was created${s('scopes') ? ` with scopes: ${s('scopes')}` : ''}.`,
      };
    case 'security.api_key_revoked':
      return { title: '🔑 API key revoked', summary: `An API key was revoked${s('name') ? ` ("${s('name')}")` : ''}.` };
    case 'security.member_role_changed':
      return {
        title: '🛡️ Member role changed',
        summary: `A member's role changed${s('from') ? ` from ${s('from')}` : ''}${s('to') ? ` to ${s('to')}` : ''}.`,
      };
    case 'security.export_rate_limited':
      return {
        title: '🚨 Export rate limit tripped',
        summary: `${s('email') ?? 'A member'} hit the bulk-export rate limit (40/hr) — possible scripted data exfiltration; review their recent activity.`,
      };
    case 'test.ping':
      return { title: '✅ StockPilot test', summary: 'Your alerts are connected — this is a test event.' };
    default:
      return { title: 'StockPilot event', summary: chatField(eventType, channel) };
  }
}

// ── Per-type request builders ───────────────────────────────────────────────
export function buildRequest(
  endpoint: EndpointRow,
  eventType: string,
  envelope: Record<string, unknown>,
): { body: string; headers: Record<string, string> } {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (endpoint.type === 'slack' || endpoint.type === 'teams') {
    const { title, summary } = describeEvent(
      eventType,
      (envelope.data as Record<string, unknown>) ?? {},
      endpoint.type,
    );
    // Slack: `text` renders mrkdwn. Teams: incoming webhook also accepts `{text}`
    // (markdown-ish). Keep it one shape that both accept. The event's text in
    // the summary is escaped for its channel (lib/chat-text.ts); the bold
    // asterisks around the fixed title are added here, after it.
    return { body: JSON.stringify({ text: `*${title}*\n${summary}` }), headers };
  }
  // Generic webhook: full signed JSON envelope, the data as it was sent.
  const body = JSON.stringify(envelope);
  if (endpoint.secret) {
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', endpoint.secret).update(`${ts}.${body}`).digest('hex');
    headers['X-StockPilot-Signature'] = `t=${ts},v1=${sig}`;
    headers['X-StockPilot-Event'] = eventType;
  }
  return { body, headers };
}

/** Exported for tests: deterministic signature over a known body. */
export function signWebhook(secret: string, body: string, ts: number): string {
  return `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
}

/**
 * Outbound delivery fetch.
 *
 * - `webhook` (arbitrary user-supplied URL) → `safeFetch` (full SSRF guard:
 *   resolves + pins the IP so a rebinder can't reach an internal service).
 * - `slack` / `teams` → the destination can ONLY be the provider's known
 *   public host, so we validate the host against a strict allowlist and use
 *   plain `fetch`. This is the same SSRF protection (a malicious URL can't
 *   target an internal host) WITHOUT safeFetch's IP-pinning undici Agent,
 *   which is unreliable on the serverless runtime — that Agent is exactly why
 *   Slack delivery was failing with a generic "fetch failed" while the plain
 *   `fetch` error-reporter path to the same Slack host worked.
 */
async function deliverFetch(
  endpoint: { type: EndpointType; url: string },
  init: RequestInit,
): Promise<Response> {
  if (endpoint.type === 'slack' || endpoint.type === 'teams') {
    let host: string;
    try {
      host = new URL(endpoint.url).hostname.toLowerCase();
    } catch {
      throw new SsrfBlockedError('not a valid URL');
    }
    const allowed =
      endpoint.type === 'slack'
        ? host === 'hooks.slack.com'
        : host === 'webhook.office.com' || host.endsWith('.webhook.office.com');
    if (!allowed) {
      throw new SsrfBlockedError(`host not allowed for ${endpoint.type}: ${host}`);
    }
    return fetch(endpoint.url, init);
  }
  return safeFetch(endpoint.url, init as Parameters<typeof safeFetch>[1]);
}

/**
 * Reserve one pending delivery for THIS worker before anything is sent.
 *
 * WHY (SP-067): there used to be no claim step at all. `dispatchEvent` fires an
 * immediate attempt on a row whose `next_attempt_at` defaults to `now()`
 * (0169), and the drain cron selects exactly that predicate — so a cron tick
 * landing during the 8s send window POSTed the same row a second time and the
 * org's Slack/Teams channel got the event twice. (Signed webhooks can dedupe on
 * `envelope.id`; a chat post cannot.) Two overlapping cron runs did the same.
 *
 * The compare-and-set is on `status` + `attempts`, NOT on a client-supplied
 * `next_attempt_at <= now` timestamp: the immediate path's row carries the
 * DB clock's `now()`, which can be a hair AHEAD of this process's clock, and a
 * timestamp CAS would then reject every immediate delivery and push all alerts
 * onto the 10-minute cron. `attempts` is read from the row we already hold, so
 * the check is clock-independent: under READ COMMITTED the loser re-evaluates
 * the predicate after the winner commits, sees the bumped counter and matches
 * zero rows.
 *
 * Returns the claimed attempt number, or null when another worker owns the row
 * (or the claim itself errored — we fail CLOSED and skip the send rather than
 * risk a duplicate).
 */
async function claimDelivery(admin: Admin, delivery: DeliveryRow): Promise<number | null> {
  const attempts = delivery.attempts + 1;
  const { data, error } = await admin
    .from('integration_deliveries')
    .update({
      attempts,
      // Hold the row for the length of the attempt so a concurrent drain's
      // `next_attempt_at <= now` window no longer selects it.
      next_attempt_at: new Date(Date.now() + CLAIM_LEASE_MS).toISOString(),
    })
    .eq('id', delivery.id)
    .eq('status', 'pending')
    .eq('attempts', delivery.attempts)
    .select('id')
    .maybeSingle(); // row-proof: a 0-row update is fail-OPEN otherwise (pattern #2)
  if (error || !data) return null;
  return attempts;
}

/**
 * When the delivery may be working until: `clock` is the clock the drain's
 * deadline is measured with, `deadlineAt` that deadline (none for the
 * immediate attempt dispatch makes).
 */
interface DeliveryTiming {
  clock: () => number;
  deadlineAt?: number;
}

// ── Send one delivery + update its row ──────────────────────────────────────
/** `claimed:false` = another worker owns this row; nothing was sent. */
async function attemptDelivery(
  admin: Admin,
  endpoint: EndpointRow,
  delivery: DeliveryRow,
  timing: DeliveryTiming = { clock: Date.now },
): Promise<{ claimed: boolean; ok: boolean }> {
  // The time this delivery has: its claim's lease, and never past the drain's
  // deadline. Taken before the claim, so it never runs later than the lease
  // the claim stamps.
  const claimedAt = timing.clock();
  const finishBy = Math.min(claimedAt + CLAIM_LEASE_MS, timing.deadlineAt ?? Infinity);
  const attempts = await claimDelivery(admin, delivery);
  if (attempts === null) return { claimed: false, ok: false };
  const writeTiming = { clock: timing.clock, finishBy };

  const envelope = {
    id: delivery.id,
    event: delivery.event_type,
    organization_id: endpoint.organization_id,
    created_at: new Date().toISOString(),
    data: delivery.payload,
  };
  const { body, headers } = buildRequest(endpoint, delivery.event_type, envelope);

  let ok = false;
  let code: number | null = null;
  let errorMsg: string | null = null;
  try {
    const res = await deliverFetch(endpoint, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    code = res.status;
    ok = res.status >= 200 && res.status < 300;
    if (!ok) errorMsg = `HTTP ${res.status}`;
  } catch (e) {
    // A refusal of the URL is final (a bad scheme, a private address, a host
    // off an allowlist, too many redirects, a Slack or Teams URL on another
    // host): don't retry a poisoned URL. A failed lookup of the host is a
    // network failure like any other and retries with backoff, up to
    // MAX_ATTEMPTS (docket B49).
    errorMsg = deliveryFailureText(e, endpoint.type);
    if (isSsrfRefusal(e)) {
      await finalize(
        admin,
        endpoint,
        delivery,
        { ok: false, code: null, error: errorMsg, dead: true },
        attempts,
        writeTiming,
      );
      return { claimed: true, ok: false };
    }
  }
  await finalize(admin, endpoint, delivery, { ok, code, error: errorMsg, dead: false }, attempts, writeTiming);
  return { claimed: true, ok };
}

/**
 * Write the outcome of ONE claimed attempt.
 *
 * `attempts` is the number `claimDelivery` actually stamped on the row — not
 * `delivery.attempts + 1` recomputed from the in-memory copy. Before SP-067 the
 * latter, combined with an unconditioned `.update().eq('id', …)`, let a late
 * finalize (e.g. an immediate attempt that timed out) overwrite another
 * worker's `success` with `pending`/`attempts=1`, re-queuing a THIRD delivery.
 */
async function finalize(
  admin: Admin,
  endpoint: EndpointRow,
  delivery: DeliveryRow,
  r: { ok: boolean; code: number | null; error: string | null; dead: boolean },
  attempts: number,
  timing: { clock: () => number; finishBy: number },
): Promise<void> {
  const nowIso = new Date().toISOString();
  const status = r.ok
    ? 'success'
    : r.dead || attempts >= (delivery.max_attempts || MAX_ATTEMPTS)
      ? 'dead'
      : 'failed'; // 'failed' is retryable; the drain re-queues by next_attempt_at
  const patch: Record<string, unknown> = {
    status: status === 'failed' ? 'pending' : status, // keep retryable rows 'pending' for the drain
    attempts,
    response_code: r.code,
    error: r.error,
    delivered_at: r.ok ? nowIso : null,
    next_attempt_at: r.ok || r.dead ? nowIso : new Date(Date.now() + backoffMs(attempts)).toISOString(),
  };
  // CAS on the state we claimed. If our lease expired and another worker has
  // already re-claimed (attempts moved) or settled (status moved) this row, we
  // match 0 rows and write NOTHING — a stale result must never win.
  //
  // A write that answers an error is tried again, FINALIZE_RETRY_DELAYS_MS
  // apart (docket B85). Trying again is safe: a first try that committed with
  // its answer lost has moved a settled row on (the next try matches 0 rows),
  // and a retryable outcome writes the same values again.
  //
  // Every write is stopped after FINALIZE_WRITE_TIMEOUT_MS, and a try (its
  // wait included) starts only when it can end by `finishBy`: the end of the
  // claim's lease, never past the drain's deadline. So the tries never run
  // into a later drain's claim of the row, and a delivery the drain started
  // late still ends inside the cron's run however slowly its writes fail.
  // When every try fails, or no time is left for another, the row is left as
  // the claim wrote it, and the failure is reported with what happens next:
  //
  // The row keeps status pending, `attempts` the claimed number, and
  // next_attempt_at the end of the claim's lease (CLAIM_LEASE_MS after the
  // claim). So the first drain after the lease ends claims it again and sends
  // it again: when the endpoint had accepted this attempt, that is a second
  // send. A signed webhook carries the same envelope id (the delivery id) both
  // times, so its receiver can tell; a Slack or Teams post cannot be told
  // apart. When this attempt was the row's last, the drain still makes that
  // one more attempt, then marks the row dead or delivered. Making the second
  // send impossible needs the outcome stored before the send can be retried
  // (a schema change); the retries make it rarer.
  let settled: unknown = null;
  let writeErr: PostgrestLikeError | null = null;
  let tries = 0;
  let outOfTime = false;
  for (;;) {
    tries++;
    const res = await admin
      .from('integration_deliveries')
      .update(patch)
      .eq('id', delivery.id)
      .eq('status', 'pending')
      .eq('attempts', attempts)
      .select('id')
      .abortSignal(AbortSignal.timeout(FINALIZE_WRITE_TIMEOUT_MS))
      .maybeSingle();
    settled = res.data;
    writeErr = res.error;
    const delay = FINALIZE_RETRY_DELAYS_MS[tries - 1];
    if (!writeErr || delay === undefined) break;
    if (timing.clock() + delay + FINALIZE_WRITE_TIMEOUT_MS > timing.finishBy) {
      outOfTime = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  if (writeErr) {
    const unrecorded = outOfTime
      ? `was not recorded in ${tries} ${tries === 1 ? 'try' : 'tries'}, with no time left in its claim lease for another`
      : `was not recorded in ${tries} tries`;
    const next = r.ok
      ? `Attempt ${attempts} was accepted by the endpoint but ${unrecorded}: unless a try was written without its answer, the row stays pending, and the first drain after its claim lease sends it again (a second send).`
      : `Attempt ${attempts} failed and ${unrecorded}: unless a try was written without its answer, the row stays pending, and the first drain after its claim lease tries it again.`;
    void reportError(
      new Error(`integration_deliveries finalize: ${postgrestErrorText(writeErr)}. ${next}`),
      {
        tag: 'integration-events.finalize',
        organizationId: endpoint.organization_id,
        extra: {
          deliveryId: delivery.id,
          endpointId: endpoint.id,
          attempt: attempts,
          sent: r.ok,
          outcome: status,
          tries,
          outOfTime,
        },
      },
    );
    return;
  }
  if (!settled) return;
  const { error: endpointErr } = await admin
    .from('integration_endpoints')
    .update({ last_delivery_at: nowIso, last_status: r.ok ? 'success' : (r.error ?? 'failed') })
    .eq('id', endpoint.id)
    .abortSignal(AbortSignal.timeout(FINALIZE_WRITE_TIMEOUT_MS));
  if (endpointErr) {
    // The delivery's own row is settled; only the endpoint's "last delivery"
    // on the Integrations page is behind until its next delivery.
    void reportError(
      new Error(`integration_endpoints last status update: ${postgrestErrorText(endpointErr)}`),
      { tag: 'integration-events.finalize', organizationId: endpoint.organization_id },
    );
  }
}

/**
 * How long finalize waits before it tries its write again: three tries at
 * most, about 1 s of waiting. A try starts only when it can end inside the
 * claim's lease and before the drain's deadline (finalize), so with the send
 * at its full 8 s timeout and a slow first write there is no second try.
 */
export const FINALIZE_RETRY_DELAYS_MS = [250, 750];

/**
 * How long one finalize write (the delivery's outcome, then the endpoint's
 * last status) may take before it is stopped. A stopped write is a failed
 * write: it may still have been applied, which the compare-and-set makes safe
 * to try again. The send (8 s) and a first write that is stopped end 2 s
 * inside the claim's lease, so a delivery the drain starts with
 * CLAIM_LEASE_MS left ends by its deadline, and its endpoint status write at
 * most this long after it, inside the cron's spare time.
 */
export const FINALIZE_WRITE_TIMEOUT_MS = 3_000;

/**
 * Fan a domain event out to every enabled endpoint subscribed to it. Best-effort
 * + never throws — the calling write path must not fail because delivery setup
 * hiccuped. Persists a pending delivery row per endpoint (durable), then fires
 * an immediate attempt; the cron retries anything still pending.
 *
 * KEPT ALIVE PAST THE RESPONSE. Nearly every caller writes `void
 * dispatchEvent(...)` (39 call sites on 2026-10-24) just before its action
 * returns. The work starts here, as it always did, and is handed to after()
 * (lib/defer.ts keepAlive), so the platform keeps the invocation running until
 * it settles, as #352 did for audit rows. Without it, Vercel could suspend the
 * instance once the response was sent, with the endpoint read or the delivery
 * INSERT in flight: an event whose rows were never inserted was lost for good
 * (the cron retries only rows that exist), and an inserted row's immediate
 * attempt waited for the cron. The returned promise is the same work, so a
 * caller that awaits sees no change; outside a request keepAlive does nothing.
 */
export function dispatchEvent(
  organizationId: string,
  eventType: IntegrationEventType,
  data: Record<string, unknown>,
  opts: DispatchOptions = {},
): Promise<void> {
  const work = dispatchEventNow(organizationId, eventType, data, opts);
  keepAlive(work);
  return work;
}

/** `deliveryKey`: one cause, queued at most once (see deliveryIdFor). */
export type DispatchOptions = { deliveryKey?: string };

/**
 * The id of the delivery a keyed dispatch queues for one endpoint: the same
 * key and endpoint always give the same id (a version 8 uuid, the version for
 * custom ids, made from a hash; randomUUID is always version 4, so
 * isKeyedDeliveryId tells the two apart by the id alone), and the insert skips an id that is there already, so a cause that is
 * dispatched twice, also by two runs at once, queues one delivery per endpoint.
 */
export function deliveryIdFor(deliveryKey: string, endpointId: string): string {
  const b = createHash('sha256').update(`${deliveryKey}|${endpointId}`).digest().subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x80;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Whether a delivery id was made by deliveryIdFor (version 8), not drawn at random (version 4). */
export function isKeyedDeliveryId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

/**
 * A dispatch step's failed database call, with the code it was refused with,
 * so withDispatchRetries can tell a refusal the same request meets again from
 * a brief failure.
 */
class DispatchStepError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'DispatchStepError';
  }
}

/**
 * Runs `step` until it resolves, at most three tries; the last try's failure
 * is thrown. Between tries it waits each DISPATCH_RETRY_DELAYS_MS delay times
 * 0.5 to 1.5, so the dispatches one brief failure stopped together do not all
 * try again in the same moment. A refusal the same request meets again
 * (isPermanentRefusal: bad data, a constraint, PostgREST refusing the request
 * itself) is thrown at once, as a retry cannot change it, unless
 * `retryRefusals`: a security.* event is always tried three times
 * (integrator R4, R4b).
 *
 * No deadline: every caller fires dispatchEvent around its response, kept
 * alive past it (keepAlive; order-requests through defer), and none has a
 * deadline of its own, so a step takes at most its three tries and 6 s of
 * waiting. A caller that has a deadline must pass it in, and this must then
 * stop at it.
 */
async function withDispatchRetries<T>(
  step: () => Promise<T>,
  opts: { retryRefusals: boolean },
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await step();
    } catch (e) {
      const delay = DISPATCH_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) throw e;
      if (!opts.retryRefusals && e instanceof DispatchStepError && isPermanentRefusal(e)) {
        throw e;
      }
      await new Promise((resolve) => setTimeout(resolve, delay * (0.5 + Math.random())));
    }
  }
}

/** The body of `dispatchEvent()`. Never rejects. */
async function dispatchEventNow(
  organizationId: string,
  eventType: IntegrationEventType,
  data: Record<string, unknown>,
  opts: DispatchOptions = {},
): Promise<void> {
  try {
    const admin = createAdminClient();
    // A security.* event (a role change, an MFA or API key change) is never
    // given up after one try (integrator R4b).
    const retry = { retryRefusals: eventType.startsWith('security.') };
    // A failed read, or an answer that is not a list (an empty body), is not
    // "no endpoints": the event's deliveries are never inserted, and the cron
    // retries only rows that exist. It is tried again (docket B82); the catch
    // below reports the last failure (docket S27).
    const eps = await withDispatchRetries(async () => {
      const endpointsRes = await admin
        .from('integration_endpoints')
        .select('id, organization_id, type, url, secret')
        .eq('organization_id', organizationId)
        .eq('enabled', true)
        .contains('event_types', [eventType]);
      if (endpointsRes.error) {
        throw new DispatchStepError(
          `integration_endpoints select: ${postgrestErrorText(endpointsRes.error, endpointsRes)}`,
          endpointsRes.error.code ?? null,
        );
      }
      return listRows<EndpointRow>('integration_endpoints', endpointsRes);
    }, retry);
    if (eps.length === 0) return;

    // Batch-insert one pending delivery per endpoint (single round trip), then
    // fire the immediate attempts in PARALLEL. Previously this was a per-endpoint
    // insert + sequential await — O(N) round trips that blocked each other on the
    // 8s delivery timeout (audit 2026-06-09). Failures stay 'pending' for the cron.
    //
    // The ids are chosen here, before the first try, and a row whose id is
    // already there is skipped (ON CONFLICT (id) DO NOTHING), so a failed insert
    // is tried again without queuing a delivery twice (docket B82): a try that
    // committed but whose answer was lost leaves its rows to the cron, because
    // the insert answers only the rows it inserted.
    const { deliveryKey } = opts;
    const deliveries = eps.map((ep) => ({
      id: deliveryKey === undefined ? randomUUID() : deliveryIdFor(deliveryKey, ep.id),
      organization_id: organizationId,
      endpoint_id: ep.id,
      event_type: eventType,
      payload: data,
      status: 'pending',
      max_attempts: MAX_ATTEMPTS,
    }));
    const rows = await withDispatchRetries(async () => {
      const insertRes = await admin
        .from('integration_deliveries')
        .upsert(deliveries, { onConflict: 'id', ignoreDuplicates: true })
        .select('id, endpoint_id, event_type, payload, attempts, max_attempts');
      // A failed insert lost the event's deliveries just the same: reported below.
      if (insertRes.error) {
        throw new DispatchStepError(
          `integration_deliveries insert: ${postgrestErrorText(insertRes.error, insertRes)}`,
          insertRes.error.code ?? null,
        );
      }
      return listRows<DeliveryRow>('integration_deliveries', insertRes);
    }, retry);
    if (rows.length === 0) return;
    const epById = new Map(eps.map((e) => [e.id, e]));
    await Promise.allSettled(
      rows.map((row) => {
        const ep = epById.get(row.endpoint_id);
        return ep ? attemptDelivery(admin, ep, row) : Promise.resolve({ claimed: false, ok: false });
      }),
    );
  } catch (e) {
    void reportError(e, {
      tag: 'integration-events.dispatch',
      organizationId,
      extra: { eventType },
    });
  }
}

/**
 * Cron entry: deliver due pending rows (oldest first), retrying with backoff.
 * Called from the drain-outbox cron. Returns a small summary; never throws.
 *
 * `opts.deadlineAt` is the cron run's deadline (docket B81): no delivery is
 * started with less than CLAIM_LEASE_MS left, so a delivery it starts ends
 * (8 s timeout) before the deadline, and with less than that left at the
 * start nothing is read at all. The rows stay pending for the next tick, and
 * the summary says `skipped: 'deadline'` whenever time (the deadline or
 * DRAIN_TIME_BUDGET_MS) left due rows unstarted, so it never reads as a tick
 * with nothing to do.
 */
export async function drainIntegrationDeliveries(
  admin: Admin,
  now: Date = new Date(),
  limit = 100,
  opts: {
    /** Test seam: the clock the time budget and the deadline are measured with. */
    clock?: () => number;
    deadlineAt?: number;
  } = {},
): Promise<{ attempted: number; delivered: number; skipped?: 'deadline' }> {
  const clock = opts.clock ?? Date.now;
  const startedAt = clock();
  const { deadlineAt } = opts;
  /** Whether a delivery started now could outlast the cron run's deadline. */
  const pastDeadline = () => deadlineAt !== undefined && deadlineAt - clock() < CLAIM_LEASE_MS;
  let attempted = 0;
  let delivered = 0;
  /** Set when time left a due row unstarted. */
  let skipped: 'deadline' | undefined;
  if (pastDeadline()) return { attempted, delivered, skipped: 'deadline' };
  try {
    const dueRes = await admin
      .from('integration_deliveries')
      .select('id, endpoint_id, event_type, payload, attempts, max_attempts')
      .eq('status', 'pending')
      .lte('next_attempt_at', now.toISOString())
      .order('next_attempt_at', { ascending: true })
      .limit(limit);
    // A failed read, or an answer that is not a list (an empty body), is not
    // "nothing due": the catch below reports it, and the rows stay pending for
    // the next tick (docket B82).
    if (dueRes.error) {
      throw new Error(`integration_deliveries select: ${postgrestErrorText(dueRes.error, dueRes)}`);
    }
    const due = listRows<DeliveryRow>('integration_deliveries', dueRes);
    if (due.length === 0) return { attempted, delivered };

    // Batch-load the endpoints for the due rows.
    const endpointIds = Array.from(new Set(due.map((d) => d.endpoint_id)));
    const epsRes = await admin
      .from('integration_endpoints')
      .select('id, organization_id, type, url, secret')
      // in-list-bound: endpoints of at most `limit` (100) due deliveries per tick
      .in('id', endpointIds);
    // A delivery whose endpoint is missing from this read is marked dead below,
    // so a FAILED read must not be read as "every endpoint was removed": that
    // permanently dropped every due webhook. Stop here; the rows stay pending
    // and the next tick retries them. The catch below reports it. An answer
    // that is not a list (an empty body) is a failed read too (docket S27).
    if (epsRes.error) {
      throw new Error(`integration_endpoints select: ${postgrestErrorText(epsRes.error, epsRes)}`);
    }
    const eps = listRows<EndpointRow>('integration_endpoints', epsRes);
    const epById = new Map(eps.map((e) => [e.id, e]));

    // Partition into deliverable rows vs orphans (endpoint deleted out-of-band).
    const live: DeliveryRow[] = [];
    const deadIds: string[] = [];
    for (const d of due) {
      if (epById.has(d.endpoint_id)) live.push(d);
      else deadIds.push(d.id);
    }
    // ONE batch update for all orphans (was a sequential per-row update).
    if (deadIds.length > 0) {
      const deadRes = await admin
        .from('integration_deliveries')
        .update({ status: 'dead', error: 'endpoint removed' })
        // in-list-bound: at most `limit` (100) due deliveries per tick
        .in('id', deadIds);
      if (deadRes.error) {
        // The rows stay pending and are read as due again next tick, where
        // they take places in the tick's batch until a write succeeds.
        void reportError(
          new Error(
            `integration_deliveries endpoint-removed update: ${postgrestErrorText(deadRes.error, deadRes)}`,
          ),
          { tag: 'integration-events.drain', extra: { deliveries: deadIds.length } },
        );
      }
    }
    // Attempt due deliveries CONCURRENTLY (was sequential — a single slow/hung
    // webhook blocked every later row for up to the 8s timeout), at most
    // DRAIN_DELIVERY_CONCURRENCY at once (it was all 100 at once), and none
    // started after DRAIN_TIME_BUDGET_MS or too close to the cron run's
    // deadline. `run` never throws (a failed attempt counts as not claimed, as
    // Promise.allSettled's rejection did), so mapWithConcurrency's
    // stop-on-first-error never applies.
    const results = await mapWithConcurrency(live, DRAIN_DELIVERY_CONCURRENCY, async (d) => {
      if (clock() - startedAt >= DRAIN_TIME_BUDGET_MS || pastDeadline()) {
        return { claimed: false, ok: false, leftForTime: true };
      }
      try {
        return await attemptDelivery(admin, epById.get(d.endpoint_id)!, d, { clock, deadlineAt });
      } catch {
        return { claimed: false, ok: false };
      }
    });
    // Count only rows we actually CLAIMED. A row another worker is mid-flight
    // on, or one left for the next tick, is skipped, not attempted — reporting
    // it would make the cron summary claim deliveries this tick never made
    // (SP-067).
    attempted = results.filter((r) => r.claimed).length;
    delivered = results.filter((r) => r.ok).length;
    if (results.some((r) => 'leftForTime' in r)) skipped = 'deadline';
  } catch (e) {
    void reportError(e, { tag: 'integration-events.drain' });
  }
  return skipped ? { attempted, delivered, skipped } : { attempted, delivered };
}

// ── One-off test delivery (sends a synthetic event; persists no row) ─────────
export async function sendTest(endpoint: {
  type: EndpointType;
  url: string;
  secret: string | null;
}): Promise<{ ok: boolean; status: number | null; error: string | null }> {
  const envelope = {
    id: 'test',
    event: 'test.ping',
    organization_id: 'test',
    created_at: new Date().toISOString(),
    data: { message: 'StockPilot test event' },
  };
  const { body, headers } = buildRequest(
    { id: 'test', organization_id: 'test', type: endpoint.type, url: endpoint.url, secret: endpoint.secret },
    'test.ping',
    envelope,
  );
  try {
    const res = await deliverFetch(endpoint, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    const ok = res.status >= 200 && res.status < 300;
    return { ok, status: res.status, error: ok ? null : `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, status: null, error: deliveryFailureText(e, endpoint.type) };
  }
}

/**
 * What a failed send says, on the Test button and in the stored outcome the
 * Integrations page shows (S31). Never the guard's or fetch's own words: the
 * guard's name the address a host resolved to ("<host> resolves to private
 * IPv4 <address>"), so an admin could map the private network one webhook URL
 * at a time. Not reported: it is the admin's own endpoint, and the outcome is
 * stored for them.
 */
function deliveryFailureText(e: unknown, type: EndpointType): string {
  if (isSsrfRefusal(e)) {
    const reason = (e as SsrfBlockedError).reason;
    if (/\bprivate\b/.test(reason)) {
      return 'That address is not allowed: it points to a private or local network.';
    }
    if (type === 'slack') {
      return 'That address is not a Slack webhook address. Use the one Slack gave you, on hooks.slack.com.';
    }
    if (type === 'teams') {
      return 'That address is not a Microsoft Teams webhook address. Use the one Teams gave you, on webhook.office.com.';
    }
    return 'That address is not allowed.';
  }
  // AbortSignal.timeout's reason, which fetch and the guard's lookup reject with.
  if ((e as { name?: unknown } | null)?.name === 'TimeoutError') {
    return 'The endpoint did not answer in time.';
  }
  return 'Could not reach the endpoint.';
}

// ── Admin-managed endpoint CRUD ──────────────────────────────────────────────

/**
 * What a member is told when the database refused their integration write
 * (docket S27). The services gate on the member's effective Manage
 * integrations or Manage shipping, and the integration tables' row rules ask
 * the same keys, so a refusal is the database applying a change to the
 * member's access that the request had not seen yet. Names no table, policy
 * or code.
 */
export const INTEGRATION_WRITE_REFUSED =
  'This change was not saved: your access does not allow it. Ask an owner or an admin.';

/**
 * The error for a failed integration insert or upsert: a row rule's refusal
 * (SQLSTATE 42501, insufficient_privilege) is a refusal, matched by its code
 * and never by its text (recurring bug pattern 28); anything else stays an
 * internal error, its text kept server-side.
 */
export function integrationWriteError(error: {
  code?: string | null;
  message: string;
}): ServiceError {
  if (error.code === '42501') return new ServiceError('forbidden', INTEGRATION_WRITE_REFUSED);
  return new ServiceError('internal_error', error.message);
}

export interface ManagedEndpoint {
  id: string;
  type: EndpointType;
  url: string;
  eventTypes: string[];
  enabled: boolean;
  description: string | null;
  createdAt: string;
  lastDeliveryAt: string | null;
  lastStatus: string | null;
  hasSecret: boolean;
}

export class IntegrationEndpointsService {
  constructor(private readonly ctx: ServiceContext) {}
  static async forCurrentUser() {
    return new IntegrationEndpointsService(await withContext());
  }

  /**
   * The integrations module + integrations:manage, the key the endpoint row
   * rule asks for (integration_endpoints_manage).
   */
  private gate() {
    assertModuleEnabled(this.ctx, 'integrations');
    assertPermission(this.ctx, 'integrations:manage');
  }

  async list(): Promise<ManagedEndpoint[]> {
    this.gate();
    const { data, error } = await this.ctx.supabase
      .from('integration_endpoints')
      .select(
        'id, type, url, event_types, enabled, description, created_at, last_delivery_at, last_status, secret',
      )
      .eq('organization_id', this.ctx.organizationId)
      .order('created_at', { ascending: false });
    if (error) throw new ServiceError('internal_error', error.message);
    return (data ?? []).map((r) => {
      const row = r as Record<string, unknown>;
      return {
        id: row.id as string,
        type: row.type as EndpointType,
        url: row.url as string,
        eventTypes: (row.event_types as string[] | null) ?? [],
        enabled: Boolean(row.enabled),
        description: (row.description as string | null) ?? null,
        createdAt: row.created_at as string,
        lastDeliveryAt: (row.last_delivery_at as string | null) ?? null,
        lastStatus: (row.last_status as string | null) ?? null,
        hasSecret: Boolean(row.secret),
      };
    });
  }

  async create(input: {
    type: EndpointType;
    url: string;
    eventTypes: string[];
    description?: string | null;
  }): Promise<{ id: string; secret: string | null }> {
    this.gate();
    if (!['webhook', 'slack', 'teams'].includes(input.type)) {
      throw new ServiceError('validation_error', 'Unknown endpoint type.');
    }
    let parsed: URL;
    try {
      parsed = new URL(input.url);
    } catch {
      throw new ServiceError('validation_error', 'Enter a valid URL.');
    }
    if (parsed.protocol !== 'https:') {
      throw new ServiceError('validation_error', 'The URL must use https://.');
    }
    const events = input.eventTypes.filter((e) =>
      (INTEGRATION_EVENT_TYPES as readonly string[]).includes(e),
    );
    if (events.length === 0) {
      throw new ServiceError('validation_error', 'Choose at least one event to send.');
    }
    // Webhooks get an HMAC signing secret (shown once); Slack/Teams authenticate
    // via their unguessable incoming-webhook URL.
    const secret = input.type === 'webhook' ? `whsec_${randomBytes(24).toString('hex')}` : null;
    const { data, error } = await this.ctx.supabase
      .from('integration_endpoints')
      .insert({
        organization_id: this.ctx.organizationId,
        type: input.type,
        url: input.url,
        secret,
        event_types: events,
        description: input.description?.trim() || null,
        created_by: this.ctx.userId,
      })
      .select('id')
      .single();
    if (error) throw integrationWriteError(error);
    return { id: (data as { id: string }).id, secret };
  }

  // The writes below ask for the row they changed (docket S27): a write the
  // row rule refused, or an id that is gone, changes 0 rows with no error,
  // and was reported as done. No row is "not found".

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    this.gate();
    const { data, error } = await this.ctx.supabase
      .from('integration_endpoints')
      .update({ enabled, updated_at: new Date().toISOString() })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Endpoint not found.');
  }

  async remove(id: string): Promise<void> {
    this.gate();
    const { data, error } = await this.ctx.supabase
      .from('integration_endpoints')
      .delete()
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Endpoint not found.');
  }

  /** The new secret, returned only once the database has stored it. */
  async rotateSecret(id: string): Promise<{ secret: string }> {
    this.gate();
    const secret = `whsec_${randomBytes(24).toString('hex')}`;
    const { data, error } = await this.ctx.supabase
      .from('integration_endpoints')
      .update({ secret, updated_at: new Date().toISOString() })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .eq('type', 'webhook')
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Endpoint not found.');
    return { secret };
  }

  async test(id: string): Promise<{ ok: boolean; status: number | null; error: string | null }> {
    this.gate();
    const { data, error } = await this.ctx.supabase
      .from('integration_endpoints')
      .select('type, url, secret')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Endpoint not found.');
    const row = data as { type: EndpointType; url: string; secret: string | null };
    return sendTest({ type: row.type, url: row.url, secret: row.secret ?? null });
  }
}
