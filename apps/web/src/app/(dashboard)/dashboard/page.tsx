import { Suspense } from 'react';

import {
  toBreakdownSlices,
  toMovementBars,
  toValueSeries,
} from '@/components/dashboard/charts/widget-data';
import {
  OVERVIEW_PAGE_CLASS,
  OverviewBodySkeleton,
} from '@/components/dashboard/overview-skeleton';
import {
  renderDashboardWidgets,
  type AttentionItem,
  type DashboardWidgetProps,
} from '@/components/dashboard/widgets';
import { percentDelta, worseWhenUpDelta } from '@/components/dashboard/widgets/deltas';
import { PageHeader } from '@/components/patterns/page-header';
import { ReadFailedPanel } from '@/components/patterns/read-failed-panel';
import { Button } from '@/components/ui/button';
import {
  can,
  DASHBOARD_WIDGETS,
  isManagerOrAbove,
  resolveDashboardWidgets,
  type DashboardLayout,
} from '@stockpilot/core';
import {
  getDashboardActions,
  getDashboardHistory,
  getDashboardSummary,
  getItemTrends,
  getLowStockItems,
  getThirtyDayMetrics,
  MovementsService,
  type DashboardHistory,
} from '@/server/services/movements';
import { CycleCountsService } from '@/server/services/cycle-counts';
import { OrderRequestsService } from '@/server/services/order-requests';
import { PurchaseOrdersService } from '@/server/services/purchase-orders';
import { ReportsService } from '@/server/services/reports';
import { requireOrgContext } from '@/lib/auth/session';
import { checkModuleAccess } from '@/lib/modules/module-gate';
import { pageAccessForRequest } from '@/lib/navigation/request-page-access';
import { moduleAnswer } from '@/lib/modules/module-state';
import { movementTypeLabel } from '@/lib/movements/movement-type';
import { ORDERS_AWAITING_SIGNATURE_HREF } from '@/lib/orders/export';
import { OVERDUE_PO_ATTENTION_DETAIL } from '@/lib/purchase-orders/tabs';
import { orSessionEnded } from '@/lib/auth/session-ended';
import { settlePart } from '@/lib/dashboard/settle-part';
import { readInPage } from '@/lib/dashboard/in-page-read';
import type { OverviewPart } from '@/components/dashboard/widgets/parts';
import {
  getMfaFactorsForRequest,
  getOrgRowForRequest,
  getWarehousesForRequest,
} from '@/lib/dashboard/request-cache';
import { factorsOf } from '@/lib/auth/mfa-factors';
import { getActiveWarehouseFilter } from '@/lib/warehouse-filter';
import { ScopedWarehouseNotice } from '@/components/dashboard/scoped-warehouse-notice';
import { createClient } from '@/lib/supabase/server';
import { PageTour } from '@/components/onboarding/page-tour';
import { PerfUseful } from '@/components/perf/perf-useful';
import { DASHBOARD_TOUR } from '@/lib/onboarding/tours';
import { DEMO_ORG_ID, DemoScenarios } from '@/components/onboarding/demo-scenarios';
import { IntentLink } from '@/components/ui/intent-link';

/**
 * Returns the morning/afternoon/evening greeting word + the long-form
 * date string ("Sunday, May 10") in the org's timezone. Falls back to
 * the runtime's tz only if Intl rejects the supplied zone (typo / unset).
 *
 * Hours: morning 5–11, afternoon 12–17, evening 18–4. Computed from a
 * single `hour` formatter so DST handoffs do the right thing.
 */
function buildGreeting(timezone: string | null): { word: string; dateLabel: string } {
  const tz = timezone || 'UTC';
  const safeFormat = (opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
    try {
      return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: tz });
    } catch {
      return new Intl.DateTimeFormat('en-US', opts);
    }
  };
  const now = new Date();
  const hour = Number(safeFormat({ hour: 'numeric', hour12: false }).format(now));
  const word =
    hour >= 5 && hour <= 11 ? 'morning' : hour >= 12 && hour <= 17 ? 'afternoon' : 'evening';
  const dateLabel = safeFormat({
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(now);
  return { word, dateLabel };
}

// Note: the long-form date is now built per-request inside buildGreeting()
// so it can use the org's saved timezone. There's no longer a module-level
// formatter — every dashboard render needs the tz before formatting.
//
// AttentionItem now lives in components/dashboard/widgets/shared.tsx (moved
// with the NeedsAttentionHero it feeds) and is imported above.

/** What a part that did not load stands in as; the card that needs it says so instead of drawing it. */
function emptyHistory(rangeDays: number): DashboardHistory {
  const zeros = () => Array<number>(rangeDays).fill(0);
  return { rangeDays, itemCountSeries: zeros(), inventoryValueSeries: zeros(), lowOutSeries: zeros() };
}
const EMPTY_VALUATION = { byCategory: [], byWarehouse: [] } as unknown as Awaited<
  ReturnType<ReportsService['inventoryValuationSummary']>
>;

export default async function DashboardHome() {
  // SECURITY-CRITICAL: org/auth context stays BLOCKING in the shell (never
  // behind Suspense) so an unauthenticated/unauthorized request is rejected
  // before any chrome paints. requireOrgContext + orgRow + the active
  // warehouse name are all request-cached/cheap, so the header (greeting,
  // action buttons) paints immediately while the heavy data sections stream.
  // FIRST, before anything else is awaited: the page asks for the member's
  // context itself (no session, no organization, an authenticator code still
  // owed), whatever the layout above it did for this request.
  const ctx = await requireOrgContext();

  // The demo organization's scenario card offers only the pages this member
  // can open. Asked in the demo organization alone; the module set it reads
  // is the request-cached one the layout already resolved.
  const demoCanOpen = ctx.organizationId === DEMO_ORG_ID ? await pageAccessForRequest(ctx) : null;

  // Resolve the topbar warehouse filter once and pass it into every
  // summary call so the dashboard tiles, low-stock list, and shift-
  // command counts all narrow to the same scope.
  const warehouseFilter = await getActiveWarehouseFilter();

  const supabaseShell = await createClient();
  const [orgRow, activeWhNameRes] = await Promise.all([
    getOrgRowForRequest(ctx.organizationId),
    warehouseFilter
      ? supabaseShell.from('warehouses').select('name').eq('id', warehouseFilter).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const activeWarehouseName = (activeWhNameRes.data?.name as string | undefined) ?? null;

  // Greeting + journalistic date header. Time-of-day greeting respects the
  // org's saved timezone (see organizations.timezone, default 'UTC') so a
  // late-night warehouse in Tokyo doesn't say "good morning" because the
  // Vercel pod woke up in Virginia at 9am ET.
  const orgTimezone = orgRow?.timezone ?? null;
  const { word: greetingWord, dateLabel: today } = buildGreeting(orgTimezone);
  const firstName = ctx.fullName?.split(' ')[0]?.trim() || 'there';
  // Export opens Reports, where every download asks for reports:export and
  // every page for reports:read: the link is offered only to a member who
  // holds both (their effective set, so an override counts either way).
  const canExportReports = can(ctx, 'reports:read') && can(ctx, 'reports:export');
  const canCreateItems = can(ctx, 'items:create');

  return (
    <div className={OVERVIEW_PAGE_CLASS}>
      {/* ──────────────── Morning briefing — greeting + actions ─────────────
       *
       * The greeting answers "who is at the keyboard"; the attention card
       * below answers "where should they click right now". Everything else
       * (stat strips, charts, activity feed) is context.
       *
       * The header paints immediately from the request-cached auth context;
       * the data-driven body (checklist, attention card, stats, charts,
       * activity feed) streams in via <Suspense> below. It is the reference's
       * greeting header (DESIGN-SPEC 6.1): the date eyebrow, the 32 px
       * greeting, then Tour, Export and New item as secondary buttons and
       * Receive stock as the page's one ink button, each behind its own gate.
       */}
      <PageHeader
        variant="greeting"
        eyebrow={
          <>
            {today}
            {activeWarehouseName && (
              <>
                {' · '}
                <span className="text-foreground">filtered to {activeWarehouseName}</span>
              </>
            )}
          </>
        }
        title={`Good ${greetingWord}, ${firstName}.`}
        tour={<PageTour tour={DASHBOARD_TOUR} />}
        actions={
          canExportReports || canCreateItems ? (
            <>
              {canExportReports && (
                <Button variant="outline" asChild>
                  <IntentLink href="/dashboard/reports">Export</IntentLink>
                </Button>
              )}
              {canCreateItems && (
                <Button variant="outline" asChild>
                  <IntentLink href="/dashboard/inventory/new">New item</IntentLink>
                </Button>
              )}
            </>
          ) : undefined
        }
        commitAction={
          can(ctx, 'purchase_orders:manage') ? (
            <Button asChild>
              <IntentLink href="/dashboard/purchase-orders/new">Receive stock</IntentLink>
            </Button>
          ) : null
        }
      >
        {/* Warehouse-scoped users (staff/viewer): name the scope so the
            narrowed dashboard reads as intentional. Null for managers+.
            Request-cached from the layout render — no extra queries. */}
        <ScopedWarehouseNotice className="text-muted-foreground mt-1.5 text-[12.5px]" />
      </PageHeader>

      {demoCanOpen && <DemoScenarios canOpen={demoCanOpen} />}

      <Suspense fallback={<OverviewBodySkeleton />}>
        <DashboardBody ctx={ctx} warehouseFilter={warehouseFilter} />
      </Suspense>
    </div>
  );
}

/**
 * The streamed body, answering a failed read in place (N152): when the data
 * fan-out cannot be read (an access check that could not be made, the data
 * source down) the page keeps its greeting and header and shows "We couldn't
 * load the overview" with Try again, as Orders does, instead of the dashboard's
 * crash card. One failed card-read still draws the page with that card marked
 * (settlePart); a refusal, an ended session, a redirect and the shell's
 * fail-closed read are thrown again (readInPage).
 */
async function DashboardBody(props: {
  ctx: Awaited<ReturnType<typeof requireOrgContext>>;
  warehouseFilter: string | null;
}) {
  const body = await readInPage('dashboard.overview.body', dashboardBodyReads(props));
  return body.ok ? body.value : <ReadFailedPanel what="the overview" />;
}

/**
 * Inner async Server Component holding ALL data-dependent dashboard content
 * (the parallel data fan-out + every derived stat/chart/feed). Streamed
 * behind <Suspense> so the page header paints before this resolves. The
 * security-critical org/auth gate already ran in the shell — `ctx` is passed
 * in so this never re-gates and the request-cached helpers reuse the layout's
 * loads.
 */
async function dashboardBodyReads({
  ctx,
  warehouseFilter,
}: {
  ctx: Awaited<ReturnType<typeof requireOrgContext>>;
  warehouseFilter: string | null;
}) {
  // The "awaiting your approval" and "waiting for signature" cards link to the
  // orders list filtered to those orders, a list only someone who approves
  // orders gets (orders/page.tsx canApprove); anyone else lands on their own
  // requests, unfiltered, under an org-wide count (desk check F10). Since 0390
  // approving follows orders:approve alone, an override winning either way, so
  // the role is no guide: a manager may have it revoked, and a staff member may
  // be granted it (B11). So only an approver sees either card, and only for
  // them are the counts read.
  const canApproveOrders = can(ctx, 'orders:approve');
  // Approving or denying also asks write access to the request's warehouse,
  // which the app never gives a viewer (assertWarehouseAccess), so neither app
  // offers a viewer Approve or Deny, even with the grant (the web panel's
  // `approves`, the phone's orderManagerActions). The approvals card would lead
  // them nowhere, so it follows this, not canApproveOrders (B11 review). The
  // signature card is unchanged and keeps canApproveOrders (a viewer who is an
  // order's assigned driver still hands that order over).
  const approvesOrders = canApproveOrders && ctx.role !== 'viewer';
  // Both order cards open an Orders page, and with the Orders module off that
  // page is the module-unavailable panel (can() reads no module; approve()
  // refuses through assertModuleEnabled), so neither card shows, and neither
  // count is read, while the module is off (B72). Request-cached: the module
  // set came with the membership, so this adds no round trip, and it starts
  // with the fan-out below rather than ahead of it.
  // A state that could not be read is not "off" (moduleAnswer throws
  // ModulesUnavailableError): the page reaches its error state with Try again
  // rather than leaving both cards out as if Orders were switched off.
  const ordersModuleOn = checkModuleAccess('orders').then(moduleAnswer);

  // Single parallel fan-out — was two serial Promise.all blocks (15
  // queries total, the second waiting on the first to complete). With
  // both blocks merged, the page now blocks only on the slowest query
  // in the union instead of slowest-of-block-1 + slowest-of-block-2.
  // Measured: cut /dashboard FCP from ~3.7s to ~1.5s on warm cache.
  //
  // The two reads that used to run AFTER it, one after the other, live in it
  // now: the onboarding dismissal (user_profiles), and the low-stock
  // sparklines, which start the moment the low-stock rows land instead of
  // after everything else has returned. Three serial levels became one plus a
  // short chain. Each level was one more chance to wait: 3-5% of our server's
  // Supabase calls stall 1-8 s on weekday daytimes (logs, 2026-09-22).
  const supabase = await createClient();
  // The reads that can fail one at a time without failing the page. A failed
  // one gives its stand-in and is named here, and the cards that need it say
  // so (widgets/parts.ts); a refusal, an ended session or an access check
  // that could not be read is still thrown (lib/dashboard/settle-part.ts).
  const failedParts = new Set<OverviewPart>();
  const settle = <T,>(part: OverviewPart, read: Promise<T>, standIn: T) =>
    settlePart(failedParts, part, read, standIn);
  const lowStockRows = getLowStockItems(5, { warehouseId: warehouseFilter ?? undefined });
  const [
    summary,
    lowStock,
    // Real 14-day qty trends for the low-stock table sparklines. Replaces the
    // synthetic Math.sin curve every row used to show. One small query
    // bucketed in TS, run only when there are low-stock rows to chart.
    lowStockTrends,
    recentMovements,
    metrics,
    actions,
    history,
    poOverdueCount,
    cycleInProgress,
    pendingApprovals,
    awaitingSignature,
    teamCountRes,
    // Analytics-section inputs. history90 powers the value widget's 90d
    // range toggle (history above is the 30d series the StatCards reuse);
    // valuation feeds the category/warehouse breakdown donut. Both join the
    // single fan-out so they don't add a serial round trip.
    history90,
    valuation,
    // Request-cached: warehousesList + mfaFactors + orgRow are already fetched
    // by the dashboard layout (and the shell, for orgRow) in the same render.
    // React.cache() guarantees we get those results without a second Supabase
    // round-trip per page render. orgRow carries the per-org dashboard_layout
    // jsonb that drives the widget order/visibility below.
    warehousesList,
    mfaFactors,
    orgRow,
    // Cross-device dismissal of the Getting-started panel (mig 0257).
    profileRes,
  ] = await Promise.all([
    settle('summary', getDashboardSummary({ warehouseId: warehouseFilter ?? undefined }), {
      itemCount: 0,
      lowStockCount: 0,
      outOfStockCount: 0,
      inventoryValue: 0,
    }),
    settle('low-stock', lowStockRows, []),
    settle(
      'low-stock',
      lowStockRows.then((rows) =>
        rows.length > 0
          ? getItemTrends(rows.map((r) => ({ id: r.id, quantityOnHand: r.quantity_on_hand })))
          : new Map<string, { qtySeries: number[]; moveSeries: number[] }>(),
      ),
      new Map<string, { qtySeries: number[]; moveSeries: number[] }>(),
    ),
    settle(
      'recent-movements',
      MovementsService.forCurrentUser().then((svc) =>
        svc.list({ limit: 6, warehouseId: warehouseFilter ?? undefined }),
      ),
      [],
    ),
    settle('metrics', getThirtyDayMetrics({ warehouseId: warehouseFilter ?? undefined }), {
      dailyCounts: Array<number>(30).fill(0),
      byType: [],
    }),
    settle('actions', getDashboardActions({ warehouseId: warehouseFilter ?? undefined }), {
      openPoCount: 0,
      openCycleCount: 0,
      pendingReceipts: 0,
    }),
    settle(
      'history',
      getDashboardHistory({ warehouseId: warehouseFilter ?? undefined }),
      emptyHistory(30),
    ),
    settle(
      'overdue-pos',
      PurchaseOrdersService.forCurrentUser().then((svc) =>
        svc.overdueCount({ warehouseId: warehouseFilter ?? undefined }),
      ),
      0,
    ),
    settle(
      'cycle-counts',
      CycleCountsService.forCurrentUser().then((svc) =>
        svc.inProgressCount({ warehouseId: warehouseFilter ?? undefined }),
      ),
      0,
    ),
    // Only someone who can approve orders moves a pending request forward
    // (approvesOrders above); for everyone else this hero row would point
    // at a page they can't act on, so we skip the query entirely instead of
    // rendering a dead link. And only the requests they could approve are
    // counted: a staff approver assigned to some warehouses is refused in the
    // others (approve() and deny() ask write access to the request's
    // warehouse), so theirs are counted, not the organization's (B11 review).
    settle(
      'approvals',
      ordersModuleOn.then((on) =>
        on && approvesOrders
          ? OrderRequestsService.forCurrentUser().then((svc) => svc.approvablePendingCount())
          : 0,
      ),
      0,
    ),
    // The signature card keeps orders:approve, the gate of the list it opens
    // (a viewer granted it who drives an order still hands that order over);
    // the count is the waiting orders this reader could hand over (B72).
    settle(
      'signatures',
      ordersModuleOn.then((on) =>
        on && canApproveOrders
          ? OrderRequestsService.forCurrentUser().then((svc) => svc.awaitingSignatureCount())
          : 0,
      ),
      0,
    ),
    supabase
      .from('organization_members')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', ctx.organizationId)
      .not('accepted_at', 'is', null),
    settle(
      'history-90',
      getDashboardHistory({ warehouseId: warehouseFilter ?? undefined, rangeDays: 90 }),
      emptyHistory(90),
    ),
    // Valuation is org-wide (not warehouse-scoped) by design — the breakdown
    // donut shows the whole org's value split by category/warehouse, which is
    // most useful unfiltered. The byWarehouse rollup already answers the
    // per-warehouse question inside the widget.
    // Summary-only (rollups, not per-item rows) so the dashboard's DB cost
    // stays flat regardless of item count — the donut only needs byCategory/
    // byWarehouse. The full inventoryValuation() still backs the report page.
    settle(
      'valuation',
      ReportsService.forCurrentUser().then((svc) => svc.inventoryValuationSummary()),
      EMPTY_VALUATION,
    ),
    getWarehousesForRequest(ctx.organizationId),
    orSessionEnded(getMfaFactorsForRequest()),
    getOrgRowForRequest(ctx.organizationId),
    supabase
      .from('user_profiles')
      .select('onboarding_dismissed_at, full_name')
      .eq('id', ctx.userId)
      .maybeSingle(),
  ]);
  const warehouseCount = warehousesList.length;
  const teamCount = teamCountRes.count ?? 0;
  // The checklist's 'Secure your account' step, from this member's own list
  // only: a list of another account (lib/auth/mfa-factors) marks nothing done.
  const hasVerifiedFactor = (factorsOf(mfaFactors, ctx.userId) ?? []).some(
    (f) => f.status === 'verified',
  );

  const checklistSteps = [
    {
      id: 'warehouse',
      done: warehouseCount > 0,
      title: 'Confirm your warehouse',
      description: 'A "Main Warehouse" was created automatically — rename it or add more in Admin.',
      href: '/dashboard/admin/warehouses',
      cta: 'Open',
    },
    {
      id: 'team',
      done: teamCount > 1,
      title: 'Invite your team',
      description: 'Send invites so staff can scan and receive alongside you.',
      href: '/dashboard/team',
      cta: 'Invite',
    },
    {
      id: 'item',
      done: summary.itemCount > 0,
      title: 'Add your first item',
      description: 'Create a product or scan a book by ISBN to populate the catalog.',
      href: '/dashboard/inventory/new',
      cta: 'Add',
    },
    {
      id: 'mfa',
      done: hasVerifiedFactor,
      title: 'Secure your account',
      description: 'Enroll an authenticator app and grab recovery codes.',
      href: '/dashboard/settings/security',
      cta: 'Set up',
    },
  ];
  // Cross-device dismissal (mig 0257): treat dismissed exactly like complete
  // — the animated Getting-started panel never returns once waved away.
  const profileRow = profileRes.data;
  const checklistDismissed = Boolean(
    (profileRow as { onboarding_dismissed_at?: string | null } | null)?.onboarding_dismissed_at,
  );
  const checklistComplete = checklistDismissed || checklistSteps.every((s) => s.done);

  // Real 30-day series for the StatCards. Replaces the synthetic sin-wave
  // valueSeries and the hardcoded sparkline arrays that used to live here.
  // Today (index 29) reconciles with `summary` so the tile value and the
  // sparkline tip always agree.
  const valueSeries = history.inventoryValueSeries.map((value, i) => ({
    value,
    label: `D-${30 - i}`,
  }));
  const itemCountSeries = history.itemCountSeries;
  const inventoryValueSeries = history.inventoryValueSeries;
  const lowOutSeries = history.lowOutSeries;

  // Real 30-day movement metrics — replaces the synthetic barValues +
  // breakdownRows that lived here. Both are bounded by stock_movements
  // count over 30d, so query cost is small.
  const barValues = metrics.dailyCounts;
  // Each type in the Movements page's words ("Receive PO", "Bundle assembly"),
  // never the raw code with a capital ("Receive_po") (FX5, DESIGN-SPEC 6.10).
  const breakdownRows = metrics.byType.slice(0, 5).map((b) => ({
    label: movementTypeLabel(b.type),
    share: b.share,
    val: b.count,
  }));

  // ── Analytics-section widget data ──────────────────────────────────────
  // Map the already-fetched server data into JSON-serializable chart series
  // for the lazy Recharts island. `history` is the 30d series; `history90`
  // the 90d one — both feed the value widget's range toggle. The breakdown
  // donut + movement bars map from the valuation report and 30-day metrics.
  const analyticsValueSeries = {
    30: toValueSeries(history),
    90: toValueSeries(history90),
  };
  const analyticsByCategory = toBreakdownSlices(valuation, 'category');
  const analyticsByWarehouse = toBreakdownSlices(valuation, 'warehouse');
  const analyticsMovementBars = toMovementBars(metrics);

  // dailyCounts[29] is the rolling 24h ending at request time; [28] is the
  // 24h before that. Use the difference for a real delta on the
  // "Movements today" card so it stops flat-lining at 6.
  const movementsToday = metrics.dailyCounts.at(-1) ?? 0;
  const movementsYesterday = metrics.dailyCounts.at(-2) ?? 0;
  const movementsDelta = movementsToday - movementsYesterday;
  const movementsDeltaLabel =
    movementsDelta === 0 ? '—' : `${movementsDelta > 0 ? '+' : ''}${movementsDelta}`;
  const movementsDeltaDirection: 'up' | 'down' | 'flat' =
    movementsDelta > 0 ? 'up' : movementsDelta < 0 ? 'down' : 'flat';

  // Rolling 7-day movement total — used for the "Activity (7d)" status
  // metric in the top strip. Replaces the old "Recent moves" tile that was
  // hardwired to recentMovements.length and capped at 6.
  const movements7d = metrics.dailyCounts.slice(-7).reduce((a, b) => a + b, 0);

  // Delta + direction for a tile: today (index 29) against 30 days ago
  // (index 0). A percentage for value-y series (currency, big counts) and a
  // raw, inverted delta for low/out, where more is worse. The rules (near-zero
  // starts read "new", the 999%+ cap) live in widgets/deltas.ts, shared with
  // the value card's island so both say the same thing for the same line.
  const inventoryValueDelta = percentDelta(inventoryValueSeries);
  const itemCountDelta = percentDelta(itemCountSeries);
  const lowOutDelta = worseWhenUpDelta(lowOutSeries);

  const attentionStockCount = summary.lowStockCount + summary.outOfStockCount;
  const healthyCount = Math.max(summary.itemCount - attentionStockCount, 0);
  const healthRate =
    summary.itemCount > 0 ? Math.round((healthyCount / summary.itemCount) * 100) : 100;
  const valuePerSku = summary.itemCount > 0 ? summary.inventoryValue / summary.itemCount : 0;

  // "Needs attention" list — five categories, fixed priority order.
  // Each surfaced only when its count is > 0. Rank ascending = most urgent
  // first (stock runs out before paperwork goes stale). When ALL categories
  // are zero we render the "all clear" card instead of a misleading list.
  const attentionItems: AttentionItem[] = [];
  if (attentionStockCount > 0) {
    attentionItems.push({
      id: 'low-stock',
      title: `${attentionStockCount} item${attentionStockCount === 1 ? '' : 's'} at or below reorder point`,
      detail:
        summary.outOfStockCount > 0
          ? `${summary.outOfStockCount} critical · ${summary.lowStockCount} below par. Draft POs before they hit zero.`
          : 'Inventory below the reorder line. Draft POs before it hits zero.',
      href: '/dashboard/inventory?stock=low&type=all',
      rank: 1,
      tone: summary.outOfStockCount > 0 ? 'danger' : 'warn',
    });
  }
  if (poOverdueCount > 0) {
    attentionItems.push({
      id: 'po-overdue',
      title: `${poOverdueCount} overdue purchase order${poOverdueCount === 1 ? '' : 's'}`,
      detail: OVERDUE_PO_ATTENTION_DETAIL,
      href: '/dashboard/purchase-orders?status=overdue',
      rank: 2,
      tone: 'warn',
    });
  }
  if (approvesOrders && pendingApprovals > 0) {
    attentionItems.push({
      id: 'order-approvals',
      title: `${pendingApprovals} order request${pendingApprovals === 1 ? '' : 's'} awaiting your approval`,
      detail: 'Requests are blocked until someone who can approve orders moves them forward.',
      href: '/dashboard/orders?status=pending_approval',
      rank: 3,
      tone: 'warn',
    });
  }
  if (cycleInProgress > 0) {
    attentionItems.push({
      id: 'cycle-counts',
      title: `${cycleInProgress} cycle count${cycleInProgress === 1 ? '' : 's'} in progress`,
      detail: 'Lines are still open. Post counts to reconcile, or cancel if abandoned.',
      href: '/dashboard/cycle-counts',
      rank: 4,
      tone: 'neutral',
    });
  }
  if (awaitingSignature > 0) {
    attentionItems.push({
      id: 'orders-awaiting-signature',
      title: `${awaitingSignature} order${awaitingSignature === 1 ? '' : 's'} waiting for signature`,
      detail:
        'Staged for pickup or out for delivery. Confirm the QR-scan signature on arrival or hand-off.',
      href: ORDERS_AWAITING_SIGNATURE_HREF,
      rank: 5,
      tone: 'neutral',
    });
  }
  attentionItems.sort((a, b) => a.rank - b.rank);
  const attentionItemCount = attentionItems.length;
  const briefingSentence =
    attentionItemCount === 0
      ? 'Everything looks healthy.'
      : `${attentionItemCount} thing${attentionItemCount === 1 ? '' : 's'} need${attentionItemCount === 1 ? 's' : ''} attention today.`;

  // ── Compose the single, already-computed widget props bag ──────────────
  // Every widget reads its slice from this; none of them fetch data, so the
  // parallel fan-out above is unchanged and the load-perf work is preserved.
  const widgetProps: DashboardWidgetProps = {
    checklistSteps,
    checklistComplete,
    attentionItems,
    briefingSentence,
    healthRate,
    attentionStockCount,
    outOfStockCount: summary.outOfStockCount,
    valuePerSku,
    movements7d,
    itemCount: summary.itemCount,
    lowStockCount: summary.lowStockCount,
    openPoCount: actions.openPoCount,
    openCycleCount: actions.openCycleCount,
    inventoryValue: summary.inventoryValue,
    inventoryValueSeries,
    inventoryValueDelta,
    itemCountSeries,
    itemCountDelta,
    lowOutSeries,
    lowOutDelta,
    dailyCounts: metrics.dailyCounts,
    movementsToday,
    movementsDelta: {
      label: movementsDeltaLabel,
      direction: movementsDeltaDirection,
    },
    warehouseFilter,
    valueSeries,
    // Already-fetched (request-cached) warehouse list — feeds the value card's
    // interactive location filter without any extra round-trip.
    warehouses: warehousesList,
    // The value card's location filter, basis toggle and Compare menu read
    // /api/dashboard/value-series, which refuses below manager. The same
    // check as that route, so the card offers them only to who it answers.
    canChangeValueView: isManagerOrAbove(ctx.role),
    barValues,
    breakdownRows,
    analytics: {
      valueSeries: analyticsValueSeries,
      byCategory: analyticsByCategory,
      byWarehouse: analyticsByWarehouse,
      movementBars: analyticsMovementBars,
    },
    lowStock,
    lowStockTrends,
    recentMovements: recentMovements as DashboardWidgetProps['recentMovements'],
  };

  // Resolve the ordered, visible widget id list from the per-org layout (read
  // off the request-cached org row; the editor that writes it ships in T3b).
  // FAIL-CLOSED: a null / empty / malformed layout yields the catalog default
  // order — pixel-identical to the pre-refactor dashboard. Never blanks.
  const layout = (orgRow?.dashboard_layout ?? null) as DashboardLayout | null;
  const widgetIds = resolveDashboardWidgets(
    layout,
    DASHBOARD_WIDGETS.map((w) => w.id),
  );

  return (
    <>
      {renderDashboardWidgets(widgetIds, widgetProps, failedParts)}
      {/* Performance marker: mounts WITH the widgets, inside the Suspense
          boundary, once the data fan-out above has resolved. The greeting
          shell and OverviewBodySkeleton never render it. */}
      <PerfUseful />
    </>
  );
}
