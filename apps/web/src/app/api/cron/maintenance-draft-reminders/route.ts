import { timingSafeEqual } from 'node:crypto';

import { NextResponse } from 'next/server';

import { formatMaintenanceRequestNumber } from '@stockpilot/core';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { mapIdBatches } from '@/server/services/lib/fetch-by-ids';
import { fetchAllRows } from '@/server/services/lib/paginate';
import { createNotification } from '@/server/services/notifications';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function secretsEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Unsent-draft reminder cron (Task 22; daily 16:00 UTC, vercel.json). A
 * maintenance request (0314) enters `status = 'saved'` the instant the
 * requester submits the form and only leaves it when they open the
 * generated email draft (-> 'draft_opened') or a manager archives/cancels
 * it. A request that sits in 'saved' for 24h means the requester never
 * opened the draft — this cron pings them once.
 *
 * Cloned from the schedule-reminders skeleton
 * (api/cron/schedule-reminders/route.ts:17-227): timingSafeEqual auth,
 * stamp-FIRST guarded-update dedupe, per-row try/catch, same response
 * shape ({ ok, remindersSent }).
 *
 * Eligibility: status = 'saved', created_at older than 24h,
 * draft_reminder_sent_at is null, not archived/cancelled/resolved, AND the
 * owning org still has the maintenance_requests module enabled. The `status`
 * enum and the `archived_at`/`cancelled_at`/`resolved_at` timestamps are
 * always written TOGETHER in the same update (archive()/cancel()/resolve()
 * in server/services/maintenance-requests.ts), so `status = 'saved'` already
 * implies all three timestamps are null — the extra `.is(...)` trio below is
 * belt-and-suspenders, matching the same double-guard 0314's own RLS
 * policies apply everywhere else on this table, not a distinct case the
 * status filter misses.
 *
 * Module gate (fast-follow, final-review finding): this is the one emit
 * point in the feature with no `assertModuleEnabled`-equivalent check — the
 * per-request service layer gates every write behind
 * `assertModuleEnabled(ctx, 'maintenance_requests')`
 * (server/services/maintenance-requests.ts), but a cron has no per-org
 * ServiceContext to run that against; it queries every org's table rows
 * directly. So the org allowlist is fetched FIRST (organization_modules,
 * mirroring the auto-reorder cron's own module-enabled prefetch:
 * api/cron/auto-reorder/route.ts) and applied as an `.in('organization_id',
 * ...)` filter (100 orgs per request) on the eligibility SELECT itself — a module-OFF org's rows
 * never enter `data`, so they are never stamped and never notified. That
 * also means re-enabling the module later revives the reminder for a saved
 * draft that would otherwise have gone quiet, which is the intended
 * behavior (a disabled module should pause the nag, not permanently silence
 * a real unsent draft).
 *
 * Dedupe: stamp draft_reminder_sent_at FIRST (guarded on IS NULL), and
 * only notify when the stamp actually won the row — the 2026-07-11
 * duplicate-reminder bug guard from schedule-reminders, cloned here
 * (crash-safe direction: losing one reminder beats spamming on a retry).
 * The stamp always wins regardless of the pref gate below, so a muted
 * request is never re-evaluated on the next run either.
 *
 * Recipient: requester_user_id ONLY, gated by
 * push_maintenance_draft_reminder — fail-OPEN (0265 pattern): a missing
 * notification_preferences row or a null column still notifies; only an
 * explicit `false` mutes.
 *
 * Push rides the 0028 AFTER-INSERT trigger on public.notifications —
 * createNotification is the ONE insert path; this route never calls a
 * push/expo API directly.
 */
export async function GET(req: Request) {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!secretsEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const cutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  type EligibleRow = {
    id: string;
    organization_id: string;
    requester_user_id: string | null;
    request_number: number | null;
    created_at: string;
  };

  // Module allowlist FIRST — the ONE emit point that had no module-enabled
  // check (final-review finding). PAGINATED: a plain select silently caps at
  // PostgREST's 1000-row `max_rows`, which would drop orgs once the platform
  // has >1000 with this module enabled. Ordered by organization_id (stable,
  // non-duplicating — module_id is fixed by the .eq filter so each row is
  // already unique per org), same pagination shape as the auto-reorder cron.
  let enabledOrgIds: string[];
  try {
    const enabledOrgRows = await fetchAllRows<{ organization_id: string }>((from, to) =>
      admin
        .from('organization_modules')
        .select('organization_id')
        .eq('module_id', 'maintenance_requests')
        .eq('enabled', true)
        .order('organization_id', { ascending: true })
        .range(from, to),
    );
    enabledOrgIds = enabledOrgRows.map((r) => r.organization_id);
  } catch (e) {
    void reportError(e, { tag: 'cron.maintenance-draft-reminders' });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }
  if (enabledOrgIds.length === 0) {
    return NextResponse.json({ ok: true, remindersSent: 0 });
  }

  // The allowlist is every org with the module on, which no cap bounds: one
  // `.in()` of it fails past ~215 ids locally and ~395 in production (after
  // ~7 s of retries), which failed every run. So the eligibility read runs
  // per batch of 100 orgs, each keeping its OLDEST 200 drafts, and the merge
  // keeps the oldest 200 of those: every row of the overall oldest 200 is
  // among the oldest 200 of its own batch, so this is the same set one query
  // ordered the same way would return. (The single query had no order at all;
  // oldest first is the fair order for a nag that runs until each is sent.)
  const REMINDER_BATCH_LIMIT = 200;
  let eligible: EligibleRow[];
  try {
    const perBatch = await mapIdBatches(enabledOrgIds, async (batch) => {
      const { data, error } = await admin
        .from('maintenance_requests')
        .select('id, organization_id, requester_user_id, request_number, created_at')
        .eq('status', 'saved')
        .lt('created_at', cutoffIso)
        .is('draft_reminder_sent_at', null)
        .is('archived_at', null)
        .is('cancelled_at', null)
        // Defensive hedge (Maintenance Resolved): resolve() already moves status
        // off 'saved' on every resolution, so the `status = 'saved'` filter above
        // already excludes a resolved row in practice — this is belt-and-
        // suspenders against a future write path that touches resolved_at
        // without also flipping status, matching the same double-guard posture
        // the archived_at/cancelled_at pair above already applies.
        .is('resolved_at', null)
        .in('organization_id', batch)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(REMINDER_BATCH_LIMIT);
      if (error) throw new Error(error.message);
      return (data ?? []) as EligibleRow[];
    });
    eligible = perBatch
      .flat()
      .sort(
        (a, b) =>
          Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      .slice(0, REMINDER_BATCH_LIMIT);
  } catch (e) {
    void reportError(e instanceof Error ? e : new Error(String(e)), {
      tag: 'cron.maintenance-draft-reminders',
    });
    return NextResponse.json({ error: 'internal_error' }, { status: 500 });
  }

  let sent = 0;
  for (const row of eligible) {
    try {
      // Stamp FIRST (crash-safe dedupe), and only proceed if we won the write.
      const { data: stamped } = await admin
        .from('maintenance_requests')
        .update({ draft_reminder_sent_at: nowIso })
        .eq('id', row.id)
        .is('draft_reminder_sent_at', null)
        .select('id')
        .maybeSingle();
      if (!stamped) continue; // another run beat us

      if (!row.requester_user_id) continue; // requester account is gone; nobody to notify

      // Pref gate (fail-open, 0265 pattern): missing row or null column
      // still notifies; only an explicit `false` mutes.
      const { data: prefRow } = await admin
        .from('notification_preferences')
        .select('push_maintenance_draft_reminder')
        .eq('user_id', row.requester_user_id)
        .maybeSingle();
      const wantsPush =
        (prefRow as { push_maintenance_draft_reminder: boolean | null } | null)
          ?.push_maintenance_draft_reminder !== false;
      if (!wantsPush) continue;

      const handle =
        formatMaintenanceRequestNumber(row.request_number, row.created_at) ??
        `MR-${row.id.slice(0, 8)}`;

      await createNotification({
        organizationId: row.organization_id,
        userId: row.requester_user_id,
        type: 'maintenance_request',
        title: `Reminder: finish your ${handle} draft`,
        // TENANT-NEUTRAL COPY (2026-09, fix of a 0337 leftover). This
        // sentence used to end "...to finish sending it to Warehouse A." — Warehouse A is
        // L4L's Fresno warehouse, and this loop runs for EVERY org with the
        // maintenance_requests module enabled. Migration 0337 made the
        // maintenance recipients per-org data
        // (`organizations.email_routing`), and
        // packages/core/src/email/cc-notice.ts purged the same hardcoded
        // name from the compose notices for exactly this reason — this emit
        // point was missed, so a second tenant's requester was told to mail
        // another tenant's warehouse. Naming the mailbox here would mean a
        // per-row read of the org's routing (which fails CLOSED when the
        // value is absent or invalid, so the neutral sentence would be the
        // fallback anyway); the destination is already shown on the page the
        // link opens, so the reminder just points there and names nobody.
        body: `Your maintenance request ${handle} was saved, but no email draft has been opened yet. Open it in StockPilot to finish sending it.`,
        link: `/dashboard/maintenance/${row.id}`,
        metadata: { request_id: row.id, event: 'draft_reminder' },
      });
      sent++;
    } catch (e) {
      void reportError(e, {
        tag: 'cron.maintenance-draft-reminders',
        extra: { requestId: row.id },
      });
    }
  }

  return NextResponse.json({ ok: true, remindersSent: sent });
}
