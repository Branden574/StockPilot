import Link from 'next/link';
import { redirect } from 'next/navigation';

import { checkModuleAccess } from '@/lib/modules/module-gate';
import { ModuleUnavailable } from '@/components/dashboard/module-unavailable';
import { PageHeader } from '@/components/patterns/page-header';
import { SegmentedTabs } from '@/components/patterns/segmented-tabs';
import { RentalsListTable } from '@/components/rentals/rentals-list-table';
import { RentalsTabs } from '@/components/rentals/rentals-tabs';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { AddressTidy } from './address-tidy';
import { requireOrgContext } from '@/lib/auth/session';
import { hasNoWarehouseToAddTo } from '@/lib/inventory/no-warehouse-to-add-to';
import { getOrgRowForRequest } from '@/lib/dashboard/request-cache';
import { reportError } from '@/lib/error-reporter';
import { InventoryService } from '@/server/services/inventory';
import { RentalsService, type RentalRow } from '@/server/services/rentals';
import {
  can,
  isRentalOverdue,
  overdueReminderListMark,
  overdueReminderState,
  resolveOrgTimezone,
} from '@stockpilot/core';

// The Liquid Glass operations composition (stage 4: pages/ops.css, the
// shared frame, and the board's own file where there is one): every rule is
// scoped to this page's [data-glass-page] root and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/ops.css';

type StatusParam = 'out' | 'overdue' | 'returned' | 'cancelled' | 'all';

const VALID_STATUSES: Set<StatusParam> = new Set([
  'out',
  'overdue',
  'returned',
  'cancelled',
  'all',
]);

const SUB_TABS: Array<{ id: StatusParam; label: string }> = [
  { id: 'out', label: 'Out' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'returned', label: 'Returned' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'all', label: 'All' },
];

/**
 * The small reminder mark on each OVERDUE row ("Reminder sent Sep 26", "No
 * email on file", ...), keyed by rental id. Decided here, on the server, with
 * the rule the daily sweep uses (@stockpilot/core rentals/emails.ts) and in the
 * organization's zone, and handed to the table as text: the table is a client
 * component, and a date formatted there would follow the browser's zone.
 */
function reminderMarksFor(
  rentals: RentalRow[],
  remindersOn: boolean | null,
  nowMs: number,
  timeZone: string,
): Record<string, string> {
  const marks: Record<string, string> = {};
  for (const rental of rentals) {
    if (!isRentalOverdue(rental, nowMs)) continue;
    const mark = overdueReminderListMark(
      overdueReminderState(rental, remindersOn, nowMs),
      timeZone,
    );
    if (mark) marks[rental.id] = mark;
  }
  return marks;
}

function parseStatus(value: string | undefined): StatusParam {
  return value && VALID_STATUSES.has(value as StatusParam) ? (value as StatusParam) : 'out';
}

export default async function RentalsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string }>;
}) {
  const moduleAccess = await checkModuleAccess('rentals');
  if (!moduleAccess.enabled) {
    return <ModuleUnavailable moduleId="rentals" access={moduleAccess} />;
  }
  const ctx = await requireOrgContext();
  // Visibility gates on rentals:read (staff+ by default, grantable to
  // viewers) — consistent with the sidebar placement, which requires the
  // same permission. rentals:create holders keep access even if an org
  // revokes the read perm from a role that can still rent out. Create /
  // return / cancel actions stay gated on rentals:create / rentals:manage.
  if (!can(ctx, 'rentals:read') && !can(ctx, 'rentals:create')) {
    redirect('/dashboard');
  }
  const params = await searchParams;
  const status = parseStatus(params.status);
  // The service clamps this: anything that is not a page number reads page 1,
  // and a page past the end reads the last one.
  const requestedPage = params.page ? Number(params.page) : undefined;
  const mayCreate = can(ctx, 'rentals:create');
  // A staff member with no warehouse cannot rent anything out either (B96), as
  // on the Items page: the page behind + New rental only says so. Asked beside
  // the reads below, and only of someone who could otherwise create.
  const noWarehousePromise = mayCreate ? hasNoWarehouseToAddTo() : Promise.resolve(false);
  noWarehousePromise.catch(() => {});

  const [rentalsSvc, inventorySvc] = await Promise.all([
    RentalsService.forCurrentUser(),
    InventoryService.forCurrentUser(),
  ]);

  // The rows, the organization's Rentals row as the overdue sweep reads it
  // (null when unreadable: overdue rows then show only the marks that do not
  // depend on it), and the zone for the marks' dates.
  const [{ rentals, total, page, pageSize }, remindersOn, timeZone, noWarehouse] = await Promise.all([
    rentalsSvc.list({ status, page: requestedPage }),
    rentalsSvc.overdueRemindersOn(),
    getOrgRowForRequest(ctx.organizationId)
      .then((org) => resolveOrgTimezone(org?.timezone))
      .catch((e: unknown) => {
        void reportError(e, { tag: 'rentals.list.org_timezone_failed', level: 'warning' });
        return resolveOrgTimezone(null);
      }),
    noWarehousePromise,
  ]);
  // The default view (Out) has no status in its address, page 1 has no page:
  // the pager's links and the address this page keeps follow the same rule.
  const viewParams: Record<string, string> = status === 'out' ? {} : { status };
  const canonicalQuery = new URLSearchParams(viewParams);
  if (page > 1) canonicalQuery.set('page', String(page));
  const canonicalHref = `/dashboard/rentals${canonicalQuery.size ? `?${canonicalQuery}` : ''}`;
  // Only an address that carries a page number is tidied, and only when the
  // page shown is not the one typed (past the end, not a number, page 1 typed).
  const typedPage = params.page;
  const tidyHref =
    typedPage !== undefined && typedPage !== (page > 1 ? String(page) : undefined)
      ? canonicalHref
      : null;
  const canCreate = mayCreate && !noWarehouse;
  const reminderMarks = reminderMarksFor(rentals, remindersOn, Date.now(), timeZone);

  // Build a name map for the first-line item summary in each row.
  const allItemIds = [...new Set(rentals.flatMap((r) => r.lines.map((l) => l.item_id)))];
  const itemRows = allItemIds.length > 0 ? await inventorySvc.byIds(allItemIds) : [];
  const itemNames = new Map(itemRows.map((i) => [i.id, i.name]));

  return (
    // The page box every redesigned dashboard page shares (max 1320, 16 px
    // gutters on a phone).
    <div
      className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7"
      data-glass-page="ops"
      data-glass-view="rentals"
    >
      <PageHeader
        title="Rentals"
        titleId="rentals-title"
        subline="Track items checked out to staff, vendors, and event coordinators."
        primaryAction={
          canCreate ? (
            <Button asChild variant="gradient">
              <Link href="/dashboard/rentals/new">+ New rental</Link>
            </Button>
          ) : undefined
        }
      />

      {/* Section tabs: Activity | Items */}
      <RentalsTabs activeTab="activity" />

      {/* Status views: Out | Overdue | Returned | Cancelled | All, the same
          links and default (Out). Overdue stays derived (out and past due).
          No counts: none is read for these views (CONFLICTS K6, O2). */}
      <SegmentedTabs
        semantics="nav"
        aria-label="Filter by status"
        activeId={status}
        items={SUB_TABS.map((tab) => ({
          id: tab.id,
          label: tab.label,
          href: `/dashboard/rentals?status=${tab.id}`,
        }))}
      />

      {/* Table */}
      <RentalsListTable
        rentals={rentals}
        viewerRole={ctx.role}
        itemNames={itemNames}
        reminderMarks={reminderMarks}
        timeZone={timeZone}
      />

      {tidyHref ? <AddressTidy href={tidyHref} /> : null}

      {total > pageSize ? (
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          basePath="/dashboard/rentals"
          baseParams={viewParams}
        />
      ) : null}
    </div>
  );
}
