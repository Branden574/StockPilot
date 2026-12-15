import { timingSafeEqual } from 'node:crypto';

import { NextResponse } from 'next/server';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { internalErrorResponse } from '@/server/lib/api-error-response';
import { newSignTally, runWithSignTally } from '@/server/services/lib/item-image-signing';
import {
  cronAttemptRecorder,
  readCronAttempts,
  sweepUntilDeadline,
} from '@/server/services/lib/cron-sweep';
import {
  prewarmInventoryList,
  type InventoryListPrewarmResult,
} from '@/server/loaders/inventory-list';
import {
  prewarmOrdersNewCatalog,
  type PrewarmPairResult,
} from '@/server/loaders/orders-new-catalog';
import {
  prewarmPhoneThumbMap,
  type PhoneThumbMapPrewarmResult,
} from '@/server/loaders/orders-phone-catalog';

import { ACTIVITY_READ_CAP, KNOWN_HOT_ORG_IDS, ORG_SWEEP_CONCURRENCY, planOrgSweep } from './org-sweep';
import { readRecentlyActiveOrgIds } from './recent-activity';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// A fully cold prewarm signs a whole catalog's thumbnails; give it
// room (matches cron/drain-outbox).
export const maxDuration = 60;

/**
 * Soft deadline for STARTING new per-org work — same headroom pattern
 * as cron/price-pull. Vercel's maxDuration=60 kill is uncatchable, so
 * without this a long cold run would silently truncate the sweep AND
 * lose the response body; instead we truncate ourselves at ~50s and
 * disclose the skips in the response + a log line.
 */
const SWEEP_DEADLINE_MS = 50_000;

/** Organizations listed per page (PostgREST's max_rows). */
const ORG_PAGE_SIZE = 1000;

/**
 * Prewarms the /dashboard/orders/new caches (catalog items + thumb map
 * + charters), the phone storefront's photo map (phone ordering PO-3,
 * orders-phone-catalog.ts) AND the Items/Books default-view caches so the first
 * human after a deploy lands on warm caches instead of the cold
 * sign-storm path — perf plan P3. Hit by the Vercel cron (every 30
 * min) and the GH Action deploy hook.
 *
 * SCOPE (two tiers):
 *   • KNOWN-HOT orgs (org-sweep.ts) keep the full treatment: orders-new
 *     catalog per warehouse pair + Items/Books 'all' AND per-warehouse
 *     variants.
 *   • EVERY OTHER ACTIVE ORG — any org with ≥1 accepted member, as many a
 *     run as the time budget allows (no count cap), recently active ones
 *     first (three for each idle one), each group least recently warmed
 *     first, so the ones a run does not reach go first next run (see
 *     org-sweep.ts) — gets the Items/Books 'all'
 *     variant, the one nearly every manager request resolves to. The
 *     cold-visit killer: before this sweep a first visit to any
 *     non-hot org paid ~4.8s of cold loaders at 50k-item scale.
 *
 * CALLER TIERING (`?scope=hot`): both callers today are SINGLETONS — the
 * every-30-min Vercel cron and the post-deploy GH Action — and send no
 * query param (full sweep). `?scope=hot` warms ONLY the known-hot tier
 * and never enumerates orgs. It was the boot self-warm's tier
 * (src/instrumentation.ts), REMOVED 2026-09-21: every new server instance
 * fired it: 1,300 runs in 24 hours against 48 scheduled ones, and after
 * a quiet spell each re-ran the hot tier (70 service-role queries for the
 * OTHER hot org alone, measured) AT THE MOMENT the visitor who caused the
 * instance was waiting on the same 15-connection database API.
 * The Data Cache is shared by every instance, so a NEW instance does not
 * have colder caches than an old one; only a deploy (new keys) and time
 * (TTL) make them cold, and the two singleton callers cover both. Kept
 * as a parameter for manual use. Do NOT call this route from a request
 * path or from instance start-up again.
 *
 * Per-org/per-pair failures are isolated: one bad org logs and the
 * sweep continues (prewarmInventoryList additionally captures per-view
 * errors internally).
 */

/**
 * Constant-time string compare (copied from cron/drain-outbox — a
 * naive `a !== b` leaks the matching-prefix length through timing).
 */
function secretsEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Accepts EITHER bearer: CRON_SECRET (Vercel Cron) or
 * BACKFILL_ADMIN_SECRET (operator-invocable — CRON_SECRET is marked
 * Sensitive in Vercel so the owner can't pull it to curl this route).
 * Fail-closed: unset/empty secrets are never compared against, so an
 * unauthenticated GET can't drive admin-client work when neither is
 * configured.
 */
function isAuthorized(req: Request): boolean {
  const auth = req.headers.get('authorization') ?? '';
  const secrets = [env.CRON_SECRET, env.BACKFILL_ADMIN_SECRET].filter(Boolean);
  return secrets.some((secret) => secretsEqual(auth, `Bearer ${secret}`));
}

/**
 * One line per run for the item photo signer: how many paths it was asked
 * for, how many were answered from cache (this instance's memo or the shared
 * cache), how many the batch signed, how many were signed one by one, how many
 * failed. Counts only. Written only when the signer did work in this run.
 * Refreshes that finish after the response are not in it.
 */
export async function GET(req: Request) {
  const tally = newSignTally();
  try {
    return await runWithSignTally(tally, () => handlePrewarm(req));
  } finally {
    if (tally.calls > 0) {
      const fromCache = Math.max(
        0,
        tally.asked - tally.signedByBatch - tally.signedSingly - tally.failed,
      );
      console.info(
        `[prewarm] image signing: calls=${tally.calls} asked=${tally.asked} ` +
          `from_cache=${fromCache} signed_by_batch=${tally.signedByBatch} ` +
          `signed_singly=${tally.signedSingly} failed=${tally.failed}`,
      );
    }
  }
}

async function handlePrewarm(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  // `?scope=hot` (boot self-warm) = known-hot tier only, no org
  // enumeration. Anything else — including no param, the cron and the
  // deploy hook — keeps the full sweep. See CALLER TIERING above.
  const hotOnly = new URL(req.url).searchParams.get('scope') === 'hot';

  const startedAt = Date.now();
  const deadlineAt = startedAt + SWEEP_DEADLINE_MS;
  try {
    const admin = createAdminClient();

    // 1) Enumerate every org worth warming — FULL SWEEP ONLY: ≥1
    //    ACCEPTED member (the empty !inner() embed is a pure join
    //    filter — no member rows ship back), ALL of them, in id order, a
    //    page at a time. planOrgSweep then orders ALL of them (the known-hot
    //    orgs first): recently active before idle, each by the time this
    //    cron last started each (cron_sweep_attempts, job 'prewarm'); the
    //    time budget, not a count, decides how many start, and an org the
    //    deadline leaves keeps its old time and goes first next run. The hot
    //    tier skips the query entirely — its org list is the
    //    KNOWN_HOT_ORG_IDS constant.
    let sweepOrgIds: string[] = [...KNOWN_HOT_ORG_IDS];
    let activeOrgTotal: number | null = null;
    let recentlyActiveTotal: number | null = null;
    let activityReadCapped: boolean | null = null;
    let restOrgIds = new Set<string>();
    if (!hotOnly) {
      const activeOrgIds: string[] = [];
      for (let from = 0; ; from += ORG_PAGE_SIZE) {
        const { data: orgRows, error: orgError } = await admin
          .from('organizations')
          .select('id, organization_members!inner()')
          .not('organization_members.accepted_at', 'is', null)
          .order('id', { ascending: true })
          .range(from, from + ORG_PAGE_SIZE - 1);
        if (orgError) {
          return internalErrorResponse(new Error(orgError.message), 'cron.prewarm-orders-catalog', {
            extra: { step: 'org_enumeration' },
          });
        }
        const page = (orgRows ?? []) as Array<{ id: string }>;
        for (const r of page) activeOrgIds.push(r.id);
        if (page.length < ORG_PAGE_SIZE) break;
      }
      // Ordering only: if this read fails (reported), the order moves with
      // the clock instead (planOrgSweep), never the same first ones by id.
      let lastWarmed: Map<string, number> | null = null;
      try {
        lastWarmed = (await readCronAttempts(admin, 'prewarm')).lastAttempt;
      } catch (err) {
        void reportError(err, { tag: 'cron.prewarm-orders-catalog.attempts', level: 'warning' });
      }
      // Ordering only, too: if this read fails (reported), everyone counts
      // as recently active and the order is least recently warmed alone.
      let recentOrgIds: Set<string> | null = null;
      try {
        const activity = await readRecentlyActiveOrgIds(admin, Date.now());
        recentOrgIds = activity.orgIds;
        activityReadCapped = activity.capped;
        if (activity.capped) {
          // NO SILENT CAPS: the read stops in organization id order, so the
          // organizations past it count as idle (still reached, one slot in four).
          console.warn(
            `[prewarm] activity read reached its cap: rows=${ACTIVITY_READ_CAP} ` +
              `recentlyActiveOrgs=${activity.orgIds.size}`,
          );
        }
      } catch (err) {
        void reportError(err, { tag: 'cron.prewarm-orders-catalog.activity', level: 'warning' });
      }
      const plan = planOrgSweep({
        knownHotOrgIds: KNOWN_HOT_ORG_IDS,
        activeOrgIds,
        recentOrgIds,
        lastWarmed,
        now: Date.now(),
      });
      sweepOrgIds = plan.orgIds;
      restOrgIds = new Set(plan.restOrgIds);
      activeOrgTotal = activeOrgIds.length;
      recentlyActiveTotal = plan.recent;
    }

    // 2) Warehouse pairs — KNOWN-HOT orgs only. The orders-new picker
    //    prewarm (catalog + thumb-map sign storm) and the per-warehouse
    //    Items/Books cookie variants stay scoped to the known-hot tier:
    //    org-count × warehouse-count × sign-storm for every org would
    //    blow the budget for surfaces almost nobody cold-hits.
    const { data: warehouseRows, error } = await admin
      .from('warehouses')
      .select('id, organization_id')
      // in-list-bound: KNOWN_HOT_ORG_IDS, a hardcoded list of two orgs (org-sweep.ts)
      .in('organization_id', [...KNOWN_HOT_ORG_IDS])
      .neq('status', 'archived');
    if (error) {
      return internalErrorResponse(new Error(error.message), 'cron.prewarm-orders-catalog', {
        extra: { step: 'warehouses' },
      });
    }

    const pairs = (warehouseRows ?? []) as Array<{
      id: string;
      organization_id: string;
    }>;

    // Sequential on purpose (the sweep's stagger): each org/pair's cold
    // path can itself fan out (catalog queries + a batch sign);
    // overlapping them would just contend for the same lambda/network
    // budget. One failure logs and the loop continues — a bad org must
    // not abort the sweep.
    let skippedForBudget = 0;
    const results: PrewarmPairResult[] = [];
    const phoneThumbMaps: PhoneThumbMapPrewarmResult[] = [];
    for (const pair of pairs) {
      if (Date.now() > deadlineAt) {
        skippedForBudget += 1;
        continue;
      }
      try {
        results.push(await prewarmOrdersNewCatalog(pair.organization_id, pair.id));
      } catch (err) {
        console.warn(
          `[prewarm] orders catalog failed for org ${pair.organization_id} wh ${pair.id}:`,
          err,
        );
      }
      // The phone storefront's photo map for the same pair (phone ordering
      // PO-3): its own cached loader and key (orders-phone-catalog.ts). The
      // catalog rows the phone reads are the 'ALL' entries just warmed above.
      // Never rejects; a failure is reported in its result.
      if (Date.now() > deadlineAt) {
        skippedForBudget += 1;
        continue;
      }
      const phone = await prewarmPhoneThumbMap(pair.organization_id, pair.id);
      if (phone.error) {
        console.warn(
          `[prewarm] phone photo map failed for org ${pair.organization_id} wh ${pair.id}: ${phone.error}`,
        );
      }
      phoneThumbMaps.push(phone);
    }

    // 3) Items/Books 'all'-variant sweep across EVERY org in
    //    sweepOrgIds (hot tier: just the known-hot ids) — the
    //    no-warehouse-cookie key nearly every manager request resolves
    //    to. Each pass also warms the shared lookup/trend/value caches
    //    the FILTERED views reuse, plus the instant-mode dataset for
    //    ≤2000-item orgs. Known-hot ids are seeded first in
    //    sweepOrgIds, so a deadline can only ever shed the cold tail.
    //    Per-view errors are captured inside prewarmInventoryList; the
    //    try/catch is belt-and-braces isolation.
    //    Each non-hot org's attempt is recorded as it starts (the stamp is
    //    sent before its warm and awaited after it); a failed write never
    //    stops the sweep and is reported once. One org at a time
    //    (ORG_SWEEP_CONCURRENCY), none started after the deadline
    //    (sweepUntilDeadline), a throwing org never stops the others.
    const recorder = cronAttemptRecorder(admin, 'prewarm', {
      failuresBefore: new Map(),
      reportTag: 'cron.prewarm-orders-catalog.attempts',
      countFailures: false,
    });
    const inventory: InventoryListPrewarmResult[] = [];
    const sweep = await sweepUntilDeadline(
      sweepOrgIds,
      { concurrency: ORG_SWEEP_CONCURRENCY, deadlineAt },
      async (orgId) => {
        const finish = restOrgIds.has(orgId) ? recorder.start(orgId) : null;
        try {
          return await prewarmInventoryList(orgId);
        } finally {
          if (finish) await finish('neither');
        }
      },
    );
    for (const entry of sweep.entries) {
      if (!entry.started) continue;
      if (entry.ok) inventory.push(entry.value);
      else console.warn(`[prewarm] inventory sweep failed for org ${entry.item}:`, entry.error);
    }
    skippedForBudget += sweep.leftForNextRun;
    const orgsStarted = sweep.started;

    // 4) Per-warehouse cookie variants — known-hot pairs only (see the
    //    tier note above). Last on purpose: least-hit surface, first to
    //    shed under the deadline.
    for (const pair of pairs) {
      if (Date.now() > deadlineAt) {
        skippedForBudget += 1;
        continue;
      }
      try {
        inventory.push(await prewarmInventoryList(pair.organization_id, pair.id));
      } catch (err) {
        console.warn(
          `[prewarm] inventory warehouse variant failed for org ${pair.organization_id} wh ${pair.id}:`,
          err,
        );
      }
    }

    // NO SILENT CAPS: any shed work gets a log line, not just a
    // response field nobody reads.
    // NO SILENT CAPS: work shed for time gets a warning line; the orgs
    //    not reached by this run (they go first in the next) are in the
    //    response and an info line, every run.
    if (skippedForBudget > 0) {
      console.warn(
        `[prewarm] sweep shed work for time: skippedForBudget=${skippedForBudget} ` +
          `activeOrgTotal=${activeOrgTotal ?? 'n/a'} elapsedMs=${Date.now() - startedAt}`,
      );
    }
    if (!hotOnly) {
      console.info(
        `[prewarm] sweep: activeOrgTotal=${activeOrgTotal ?? 'n/a'} ` +
          `recentlyActiveTotal=${recentlyActiveTotal ?? 'n/a'} ` +
          `swept=${orgsStarted} leftForNextRun=${sweep.leftForNextRun} ` +
          `skippedForBudget=${skippedForBudget}`,
      );
    }

    return NextResponse.json({
      // 'hot' = known-hot tier only (boot self-warm); 'full' = the
      // all-active-orgs sweep, as far as the time budget gets (cron / deploy hook).
      scope: hotOnly ? 'hot' : 'full',
      prewarmed: results.length,
      totalMs: Date.now() - startedAt,
      results,
      phoneThumbMaps,
      inventoryPrewarmed: inventory.length,
      inventory,
      orgSweep: {
        // null on the hot tier — no enumeration ran.
        activeOrgTotal,
        // null when the activity could not be read (everyone counted recent).
        recentlyActiveTotal,
        // true when the activity read stopped at its row cap (organizations past
        // it count as idle); null when it failed or on the hot tier.
        activityReadCapped,
        // Organizations started this run (known-hot ones included).
        swept: orgsStarted,
        // Organizations the time budget did not reach; they go first in the
        // next run (an org's warehouse variants are in skippedForBudget too).
        leftForNextRun: sweep.leftForNextRun,
        skippedForBudget,
      },
    });
  } catch (err) {
    // Reported now (it never was), never answered (S16).
    return internalErrorResponse(err, 'cron.prewarm-orders-catalog');
  }
}
