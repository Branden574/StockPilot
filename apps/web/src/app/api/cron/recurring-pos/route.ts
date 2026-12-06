import { timingSafeEqual } from 'node:crypto';

import { NextResponse } from 'next/server';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { internalErrorResponse } from '@/server/lib/api-error-response';
import { noticeAudience, PURCHASE_ORDER_NOTICE_AUDIENCE } from '@/server/lib/notice-audience';
import { createNotification } from '@/server/services/notifications';
import { DAILY_CLAIM_HOLD_MS, sweepOrganizations } from '@/server/services/lib/cron-sweep';
import { fetchAllRows } from '@/server/services/lib/paginate';
import { systemContextLoader } from '@/server/services/lib/system-context';
import {
  RecurringPoTemplatesService,
  recurringRunNotice,
  type RecurringRunSummary,
} from '@/server/services/recurring-pos';

import { planAllowsRecurringPos, type OrgBillingState } from '@stockpilot/core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/**
 * 300, up from 60: the job runs once a day, so an organization a run does not
 * reach waits a whole day for its purchase orders. 300 is what the other
 * daily per-organization jobs use (daily-briefing, restore-points), and the
 * soft deadline below leaves the organization in flight a minute to finish.
 */
export const maxDuration = 300;

/** Stop STARTING organizations after this long (see maxDuration). */
const RUN_DEADLINE_MS = 240_000;
/** The job's cadence: the slot of the fallback order (rotateByClock). */
const DAY_MS = 24 * 60 * 60_000;

function secretsEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Daily recurring-PO cron. For every org that (a) has the purchase_orders
 * module enabled, and (b) is on a Pro+ effective plan, create POs from all
 * templates whose next_run_at <= now, optionally auto-send within the
 * configured cap + approval threshold, advance the schedule, and notify admins.
 *
 * CRON_SECRET-gated. FAIL-OPEN per org: one org's error is reported and
 * skipped, never blocking the rest.
 *
 * Order: the organizations this job reached longest ago first
 * (cron_sweep_attempts, job 'recurring_pos'), so a run cut by its deadline
 * leaves different organizations each day, and those go first the next day.
 * A template of an organization left for the next day is still due then, and
 * runDueTemplates advances it past now: one purchase order, not one per day
 * missed. Each organization is claimed as it starts, so a second delivery of
 * the tick skips it; the per-template claim on next_run_at stands behind that.
 *
 * ONE RUN PER ORGANIZATION PER 20 HOURS (DAILY_CLAIM_HOLD_MS). A manual run
 * does nothing for an organization another run started in the last 20 hours,
 * including one whose attempt failed (it waits for the next day's run), and a
 * manual run late in the day makes the next scheduled run skip the
 * organizations it started (they are reached the day after).
 */
export async function GET(req: Request) {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!secretsEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const startedAt = Date.now();
  const admin = createAdminClient();

  try {
    // Paginate orgs with the purchase_orders module enabled — a plain select
    // is silently capped at PostgREST's 1000-row max once the platform scales.
    const modRows = await fetchAllRows<{ organization_id: string }>((from, to) =>
      admin
        .from('organization_modules')
        .select('organization_id')
        .eq('module_id', 'purchase_orders')
        .eq('enabled', true)
        .order('organization_id', { ascending: true })
        .range(from, to),
    );

    let orgsProcessed = 0;
    let posCreated = 0;
    let posSent = 0;
    let posHeld = 0;
    let linesLeftOff = 0;
    let failures = 0;
    let noActor = 0;
    let contextUnread = 0;
    const loadContext = systemContextLoader(admin, 'cron.recurring-pos.context');
    let templatesSkipped = 0;

    const sweep = await sweepOrganizations(
      admin,
      {
        job: 'recurring_pos',
        tag: 'cron.recurring-pos',
        orgIds: modRows.map((r) => r.organization_id),
        deadlineAt: startedAt + RUN_DEADLINE_MS,
        slotMs: DAY_MS,
        holdMs: DAILY_CLAIM_HOLD_MS,
      },
      async (orgId): Promise<{ result: 'success' | 'failure' | 'neither'; value: null }> => {
        try {
          // Tier gate (Pro+ on the EFFECTIVE plan) — filter here so a downgraded
          // org stops auto-creating POs immediately on the next cron run.
          const { data: orgRow } = await admin
            .from('organizations')
            .select(
              'plan, access_tier, billing_arrangement, stripe_subscription_id, trial_ends_at, trial_tier',
            )
            .eq('id', orgId)
            .maybeSingle();
          if (!orgRow || !planAllowsRecurringPos(orgRow as OrgBillingState)) {
            return { result: 'success', value: null };
          }

          const loaded = await loadContext(orgId);
          // A failed read of the owner/admin or the module set is a failure
          // (reported once per run), never "no owner" or "no modules". Only
          // an organization whose reads answered with no owner/admin to
          // attribute to is skipped, and that is not a failure: it would count
          // against the organization every day.
          if (!loaded.ok) {
            if (loaded.reason === 'read_failed') {
              contextUnread++;
              return { result: 'failure', value: null };
            }
            noActor++;
            return { result: 'neither', value: null };
          }
          const ctx = loaded.ctx;

          const summary = await new RecurringPoTemplatesService(ctx).runDueTemplates(new Date());
          orgsProcessed++;
          posCreated += summary.created;
          posSent += summary.sent;
          posHeld += summary.heldForReview;
          linesLeftOff += summary.linesLeftOff;
          failures += summary.failures;
          templatesSkipped += summary.templatesSkipped.length;

          // Admins hear about every run that created a PO, about every run
          // that left template lines off (a deleted item, a kit), including one
          // that created nothing because no line could be ordered, and about
          // every template whose purchase order the save refused or could not
          // make (its destination deleted after it was saved, ...), with why.
          // A skipped template's creator is told too, while they can still
          // manage and read purchase orders (purchase_orders:manage, which
          // editing a template needs, and purchase_orders:read): whoever set
          // the template up is the one who fixes it, and may be a manager.
          if (recurringRunNotice(summary)) {
            await notifyAdmins(admin, orgId, summary);
          }
          return { result: 'success', value: null };
        } catch (e) {
          void reportError(e, { tag: 'cron.recurring-pos.org', extra: { orgId } });
          return { result: 'failure', value: null };
        }
      },
    );

    // One line per run, counts only (no org ids).
    console.info(
      '[cron.recurring-pos]',
      JSON.stringify({
        candidates: modRows.length,
        orgsProcessed,
        posCreated,
        posSent,
        posHeld,
        failures,
        noActor,
        contextUnread,
        failed: sweep.failed,
        heldByAnotherRun: sweep.heldByAnotherRun,
        failingRepeatedly: sweep.failingRepeatedly,
        orderedBy: sweep.orderedBy,
        promoted: sweep.promoted,
        leftForNextRun: sweep.leftForNextRun,
        ms: Date.now() - startedAt,
      }),
    );

    return NextResponse.json({
      orgsProcessed,
      posCreated,
      posSent,
      posHeld,
      linesLeftOff,
      failures,
      templatesSkipped,
      candidates: modRows.length,
      heldByAnotherRun: sweep.heldByAnotherRun,
      leftForNextRun: sweep.leftForNextRun,
    });
  } catch (e) {
    return internalErrorResponse(e, 'cron.recurring-pos');
  }
}
/**
 * Notify the org's owners/admins about a recurring-PO run, and the creators
 * of the templates the run skipped who are still accepted members of the
 * org and can still manage and read purchase orders. Each person once, with
 * the notice for them (recurringRunNotice with `recipientId`: the templates
 * they created named first, every one). Best-effort.
 *
 * The owners and admins are the accepted ones (never an Act-as seat) who
 * still hold purchase_orders:manage and purchase_orders:read with the
 * organization's overrides applied (noticeAudience). A failed read of them or
 * of the overrides, or an answer that is not a list, is reported once and no
 * owner or admin is told this run (docket S27: it used to read as "no owners
 * or admins" with nothing said why). The creators who hold the same two
 * permissions are looked up on their own and told if that lookup answers.
 */
async function notifyAdmins(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  summary: RecurringRunSummary,
): Promise<void> {
  const creators = summary.templatesSkipped.map((s) => s.createdBy);
  const recipients = new Set(
    await noticeAudience(admin, {
      organizationId: orgId,
      ...PURCHASE_ORDER_NOTICE_AUDIENCE,
      tag: 'cron.recurring-pos.admins',
    }),
  );

  const creatorIds = [...new Set(creators.filter((id): id is string => Boolean(id)))].filter(
    (id) => !recipients.has(id),
  );
  if (creatorIds.length > 0) {
    for (const userId of await creatorsWhoManageAndReadPurchaseOrders(admin, orgId, creatorIds)) {
      recipients.add(userId);
    }
  }

  for (const userId of recipients) {
    const notice = recurringRunNotice(summary, { recipientId: userId });
    if (!notice) continue;
    await createNotification({
      organizationId: orgId,
      userId,
      type: 'purchase_order.auto_reorder',
      title: notice.title,
      body: notice.body,
      link: '/dashboard/purchase-orders',
    });
  }
}

/**
 * Of `creatorIds`, the accepted members (not impersonation sessions) who can
 * still edit recurring templates and read purchase orders: the effective
 * purchase_orders:manage (every recurring template action and the Recurring
 * page check it) and purchase_orders:read, the same two the owners and admins
 * need, as the gate resolves them (role defaults, then the organization's role
 * overrides, then the member's own; the owner always; core
 * effectivePermissions). A creator later moved to staff or viewer, or whose
 * permission was taken away, cannot open the template the notice tells them
 * to edit, and the notice names the organization's other skipped templates
 * too, so they are not told (slice 8 review). A creator who can no longer
 * read purchase orders is not told either.
 *
 * FAILS CLOSED (noticeAudience). When the read of the creators' memberships
 * or either override read fails, or answers with no list (an empty body,
 * docket S27), the failure is reported once and no creator is told this run
 * (an empty list). A creator's notice is optional, and without the overrides
 * the answer is unknown: the role's defaults would tell a manager whose
 * permission an override took away. The request gate
 * (loadEffectivePermissions) refuses on the same failure (docket S19); here
 * the notice is optional, so it is skipped rather than failing the run.
 */
function creatorsWhoManageAndReadPurchaseOrders(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  creatorIds: string[],
): Promise<string[]> {
  return noticeAudience(admin, {
    organizationId: orgId,
    // The distinct creators of this run's skipped templates (sent in batches of at most 100).
    userIds: creatorIds,
    permissions: PURCHASE_ORDER_NOTICE_AUDIENCE.permissions,
    tag: 'cron.recurring-pos.creator_permissions',
  });
}
