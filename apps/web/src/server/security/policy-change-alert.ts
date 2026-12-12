import 'server-only';

import { briefingPolicyDirection } from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { isKeyedDeliveryId, dispatchEvent } from '@/server/services/integration-events';

type Admin = ReturnType<typeof createAdminClient>;

/** Policy rows older than this are not looked at again (a missed run is covered by the width). */
const LOOK_BACK_MINUTES = 135;
/** A row is judged only once the app's own alert, sent seconds after its change, can be there. */
const SETTLE_MINUTES = 15;
/** The app's alert is sent right after its change: a little before the row's time to ten minutes after. */
const APP_ALERT_BEFORE_MS = 60_000;
const APP_ALERT_AFTER_MS = 10 * 60_000;
/** Deliveries of one dispatch are created within this of each other. */
const SAME_DISPATCH_MS = 60_000;
const ROW_LIMIT = 500;
const DELIVERY_LIMIT = 5_000;
const DELIVERY_ORG_BATCH = 100;

const EVENT = 'organization.mfa_policy.changed';
const ALERT = 'security.mfa_policy_changed';

type PolicyRow = {
  id: string;
  organizationId: string;
  at: number;
  from: string;
  to: string;
  madeAs: string | null;
  aal: string | null;
};
type DeliveryRow = { id: string; organizationId: string; endpointId: string; at: number; from: unknown; to: unknown };

/**
 * A row is reported to the platform feed only on its first sight: younger than
 * the settle time plus one run's width. A row is seen by about two runs; a late
 * run can make it two reports, which is accepted.
 */
const REPORT_WITHIN_MS = (SETTLE_MINUTES + 65) * 60_000;

/**
 * Whether an unmatched lowering is told to the platform feed. Not when the
 * row says the change was made as a signed-in account that had passed its
 * second step (made_as authenticated and aal aal2): such a session could make
 * the same change in the app, which reports nothing to the platform either.
 * Every other unmatched lowering is reported.
 */
export function reportsToPlatform(madeAs: string | null, aal: string | null): boolean {
  return !(madeAs === 'authenticated' && aal === 'aal2');
}

const keyOf = (auditRowId: string) => `mfa-policy-change:${auditRowId}`;

function text(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function metaText(meta: unknown, key: string): string | null {
  if (meta === null || typeof meta !== 'object') return null;
  return text((meta as Record<string, unknown>)[key]);
}

function policyIn(meta: unknown, side: 'before' | 'after'): string | null {
  if (meta === null || typeof meta !== 'object') return null;
  const part = (meta as Record<string, unknown>)[side];
  if (part === null || typeof part !== 'object') return null;
  return text((part as Record<string, unknown>).mfa_policy);
}

/**
 * Sends the sign-in policy alert (security.mfa_policy_changed, the event the
 * app's own action sends) for each organization's policy lowered by anything
 * but the app's action: the database records every change of the policy (the
 * audit row, source database), and the app drops its own copy of its change,
 * so the row alone cannot say who changed it. What says it is the event: the
 * app's action sends it right after its change, as delivery rows. A recorded
 * lowering with no such delivery of the same organization and direction near
 * its time (each dispatch is used for one row only) was made outside the app.
 *
 * Once per change: the alert is keyed by the audit row (deliveryIdFor makes
 * the delivery ids from the key and the endpoint), so a row seen by two runs,
 * or by two runs at once, queues one delivery per endpoint. Goes to the
 * endpoints subscribed to the event, as the app's own does, and no one else.
 * Rows 15 to 135 minutes old: the app's alert is there by then, and the width
 * covers a late run. Never throws; counts only.
 */
export async function alertOnPolicyLoweredOutsideTheApp(
  admin: Admin,
  now: Date = new Date(),
): Promise<{ scanned: number; alerted: number }> {
  const none = { scanned: 0, alerted: 0 };
  try {
    const newest = new Date(now.getTime() - SETTLE_MINUTES * 60_000).toISOString();
    const oldest = new Date(now.getTime() - LOOK_BACK_MINUTES * 60_000).toISOString();
    const rowsRes = await admin
      .from('audit_logs')
      .select('id, organization_id, created_at, metadata')
      .eq('event', EVENT)
      .eq('metadata->>source', 'database')
      .gte('created_at', oldest)
      .lt('created_at', newest)
      .order('created_at', { ascending: true })
      .limit(ROW_LIMIT);
    if (rowsRes.error) throw new Error(`policy-change-alert audit read: ${rowsRes.error.message}`);

    const rows: PolicyRow[] = [];
    for (const r of (rowsRes.data ?? []) as Array<Record<string, unknown>>) {
      const id = text(r.id);
      const organizationId = text(r.organization_id);
      const created = Date.parse(String(r.created_at));
      const from = policyIn(r.metadata, 'before');
      const to = policyIn(r.metadata, 'after');
      if (!id || !organizationId || !Number.isFinite(created) || !from || !to) continue;
      if (briefingPolicyDirection(from, to) !== 'loosened') continue;
      rows.push({
        id,
        organizationId,
        at: created,
        from,
        to,
        madeAs: metaText(r.metadata, 'made_as'),
        aal: metaText(r.metadata, 'aal'),
      });
    }
    if (rows.length === 0) return { scanned: (rowsRes.data ?? []).length, alerted: 0 };
    const scanned = (rowsRes.data ?? []).length;

    const orgs = [...new Set(rows.map((r) => r.organizationId))];
    const since = new Date(Date.parse(oldest) - APP_ALERT_BEFORE_MS).toISOString();
    // At most DELIVERY_ORG_BATCH organizations per read; DELIVERY_LIMIT is per read.
    // A failed read fails the whole scan: without the deliveries nothing can be
    // told from the app's own change.
    const delRows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < orgs.length; i += DELIVERY_ORG_BATCH) {
      const delRes = await admin
        .from('integration_deliveries')
        .select('id, organization_id, endpoint_id, created_at, payload')
        .eq('event_type', ALERT)
        // in-list-bound: at most 100 organizations per read
        .in('organization_id', orgs.slice(i, i + DELIVERY_ORG_BATCH))
        .gte('created_at', since)
        .order('created_at', { ascending: true })
        .limit(DELIVERY_LIMIT);
      if (delRes.error) throw new Error(`policy-change-alert delivery read: ${delRes.error.message}`);
      delRows.push(...((delRes.data ?? []) as Array<Record<string, unknown>>));
    }
    // One list in time order, as one read would give it (the first match below depends on it).
    delRows.sort((x, y) => Date.parse(String(x.created_at)) - Date.parse(String(y.created_at)));

    const all: DeliveryRow[] = [];
    for (const d of delRows) {
      const id = text(d.id);
      const organizationId = text(d.organization_id);
      const endpointId = text(d.endpoint_id);
      const created = Date.parse(String(d.created_at));
      const payload = (d.payload ?? {}) as Record<string, unknown>;
      if (!id || !organizationId || !endpointId || !Number.isFinite(created)) continue;
      all.push({ id, organizationId, endpointId, at: created, from: payload.from, to: payload.to });
    }
    // Our own earlier alerts carry a keyed (version 8) id: not the app's.
    const theApps = all.filter((d) => !isKeyedDeliveryId(d.id));
    const used = new Set<string>();

    let alerted = 0;
    for (const r of rows) {
      const first = theApps.find(
        (d) =>
          !used.has(d.id) &&
          d.organizationId === r.organizationId &&
          d.from === r.from &&
          d.to === r.to &&
          d.at >= r.at - APP_ALERT_BEFORE_MS &&
          d.at <= r.at + APP_ALERT_AFTER_MS,
      );
      if (first) {
        used.add(first.id);
        // The rest of that dispatch: one delivery per other endpoint.
        for (const d of theApps) {
          if (
            !used.has(d.id) &&
            d.organizationId === first.organizationId &&
            d.endpointId !== first.endpointId &&
            d.from === first.from &&
            d.to === first.to &&
            Math.abs(d.at - first.at) <= SAME_DISPATCH_MS
          ) {
            used.add(d.id);
          }
        }
        continue;
      }
      // The platform hears of it also when the organization has no endpoint
      // for the event (counts and ids only, no name or address).
      if (now.getTime() - r.at < REPORT_WITHIN_MS && reportsToPlatform(r.madeAs, r.aal)) {
        void reportError(new Error('Security anomaly: sign-in policy lowered with no app event'), {
          tag: 'cron.audit-anomaly',
          level: 'warning',
          extra: {
            kind: 'mfa_policy_lowered_no_app_event',
            organizationId: r.organizationId,
            from: r.from,
            to: r.to,
            madeAs: r.madeAs,
            aal: r.aal,
            auditRowId: r.id,
          },
        });
      }
      await dispatchEvent(
        r.organizationId,
        ALERT,
        { from: r.from, to: r.to },
        { deliveryKey: keyOf(r.id) },
      );
      alerted += 1;
    }
    return { scanned, alerted };
  } catch (e) {
    void reportError(e, { tag: 'cron.audit-anomaly.policy-change-alert' });
    return none;
  }
}
