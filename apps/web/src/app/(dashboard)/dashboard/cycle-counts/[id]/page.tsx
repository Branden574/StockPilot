import { notFound, redirect } from 'next/navigation';
import { Suspense } from 'react';

import { CountTitleStatus } from '@/components/cycle-counts/count-glass-summary';
import { CopyReferenceButton } from '@/components/cycle-counts/copy-reference-button';
import { CountSheetPrintButton } from '@/components/cycle-counts/count-sheet-print-button';
import { CycleCountDetail } from '@/components/cycle-counts/cycle-count-detail';
import { BackToCycleCounts } from '@/components/cycle-counts/cycle-count-list-memory';
import { LinkedExceptionsBlock } from '@/components/exceptions/linked-exceptions-block';
import { PageHeader } from '@/components/patterns/page-header';
import { StatePanel } from '@/components/patterns/state-panel';
import { WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE } from '@/lib/auth/page-warehouse';
import { requireOrgContext } from '@/lib/auth/session';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { getOrgRowForRequest } from '@/lib/dashboard/request-cache';
import { createClient } from '@/lib/supabase/server';
import { fetchCountAssignees, type CountAssignee } from '@/server/lib/count-assignees';
import { notFoundUnlessUuid } from '@/server/lib/path-id';
import { ServiceError } from '@/server/services/context';
import { CycleCountsService, type CycleCountPostPreview } from '@/server/services/cycle-counts';
import { WarehousesService } from '@/server/services/warehouses';
import { formatRelative } from '@/lib/utils';

import {
  can,
  countFilterLabel,
  CYCLE_COUNT_REFERENCE_UNAVAILABLE,
  cycleCountCloseGate,
  cycleCountScopeLabel,
  formatCycleCountNumber,
  formatOrgDateTime,
  resolveOrgTimezone,
} from '@stockpilot/core';

// The Liquid Glass operations composition (stage 4: pages/ops.css, the
// shared frame, and the board's own file where there is one): every rule is
// scoped to this page's [data-glass-page] root and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/ops.css';
import '@/styles/liquid-glass/pages/counts.css';

const LINE_PAGE_SIZE = 50;

/** The page area (DESIGN-SPEC 4 and 5.3), the same box the list page and the
 *  shell's loading skeleton draw. */
const PAGE = 'mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7';

type DetailSearchParams = {
  page?: string;
  q?: string;
  filter?: string;
};

/** The count's notes on one line under the title. A finished count's notes can
 *  hold many added notes, shown whole in the Notes card, so here only the start. */
function notesForSubline(notes: string, status: string): string {
  if (status === 'in_progress') return notes;
  const flat = notes.replace(/\s+/g, ' ').trim();
  return flat.length > 160 ? `${flat.slice(0, 160).trimEnd()}…` : flat;
}

/** The h1's id: the count's reference names the count table's scroll region. */
const TITLE_ID = 'cycle-count-title';

export default async function CycleCountDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<DetailSearchParams>;
}) {
  const { id } = await params;
  // A malformed id (a mistyped or cut-off link) is Page not found before
  // anything is read with it (B63).
  notFoundUnlessUuid(id);
  const sp = await searchParams;
  const requestedPage = Math.max(1, Number(sp.page) || 1);
  const search = (sp.q ?? '').trim();
  const filter: 'all' | 'uncounted' | 'variance' =
    sp.filter === 'uncounted' || sp.filter === 'variance' ? sp.filter : 'all';

  const [ccSvc, warehousesSvc, ctx, supabase] = await Promise.all([
    CycleCountsService.forCurrentUser(),
    WarehousesService.forCurrentUser(),
    requireOrgContext(),
    createClient(),
  ]);

  // Same visibility gate as the list page: cycle_counts:read (or the write
  // perm as a fallback for override edge cases). Without this the detail page
  // was reachable by ANY member via direct URL.
  if (!can(ctx, 'cycle_counts:read') && !can(ctx, 'stock:adjust')) {
    redirect('/dashboard');
  }
  // Entering counts, clearing lines, cancelling, and posting adjustments all
  // require stock:adjust — read-only visitors get a genuinely read-only view.
  // A view-only member gets it too, whatever they were granted: every save of
  // theirs is refused (assertWarehouseAccess; the line write rule), so boxes
  // to fill in would only lead to a refusal (B89).
  const canAdjust = ctx.role !== 'viewer' && can(ctx, 'stock:adjust');

  let header, lines, summary, total, pageSize, page;
  try {
    ({ header, lines, summary, total, pageSize, page } = await ccSvc.getDetailPage(id, {
      page: requestedPage,
      pageSize: LINE_PAGE_SIZE,
      search,
      filter,
    }));
  } catch (e) {
    if (e instanceof ServiceError && e.code === 'not_found') notFound();
    // The member's own warehouse access could not be read, so whether they
    // read this count is not known (the count read rule refuses,
    // services/lib/count-read-scope.ts). Neither "Page not found" nor the
    // dashboard error card is true of that: the page says the access could
    // not be checked, with the way back to the list. The sentence is the
    // page's one heading, since no count was read to name it.
    if (e instanceof ForbiddenError && e.accessUnreadable) {
      return (
        <div className={PAGE} data-glass-page="ops" data-glass-view="cycle-count">
          <nav
            aria-label="Cycle count path"
            className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[13px]"
          >
            <BackToCycleCounts className="hover:text-foreground shrink-0 transition-colors" />
          </nav>
          <StatePanel
            kind="failed"
            title={WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE}
            headingLevel={1}
            live="polite"
            data-testid="count-access-unreadable"
          />
        </div>
      );
    }
    throw e;
  }

  // Items-in-scope check is only meaningful while the count is open;
  // closed counts compare against a fixed snapshot. Best-effort: if
  // the head query fails we render without the warning rather than
  // breaking the page.
  let itemsInScopeCount: number | undefined = undefined;
  if (header.status === 'in_progress') {
    try {
      itemsInScopeCount = await ccSvc.itemsInScopeCount(id);
    } catch {
      itemsInScopeCount = undefined;
    }
  }

  const [warehouses, orgRow] = await Promise.all([
    warehousesSvc.listNames(),
    getOrgRowForRequest(ctx.organizationId),
  ]);
  const warehouseName = header.warehouse_id
    ? (warehouses.find((w) => w.id === header.warehouse_id)?.name ?? null)
    : null;
  const tz = resolveOrgTimezone(orgRow?.timezone);
  const reference = formatCycleCountNumber(header.count_number);
  // A filtered count (F14) says what it was started from, in place of the
  // warehouse alone: "Main DC · Books only · Under 10 units at start". The
  // warehouse is named by the filter's own warehouse id (else the name stored
  // at start), never by the header's.
  const scopeLabel = header.criteria
    ? countFilterLabel(
        header.criteria,
        (wid) => warehouses.find((w) => w.id === wid)?.name ?? null,
      )
    : cycleCountScopeLabel({
        warehouseId: header.warehouse_id,
        warehouseName,
        scope: header.scope ?? null,
      });

  // Manager+ can change the assignee — staff / viewers see it read-only.
  const canAssign = can(ctx, 'cycle_counts:assign');

  // Member list for the assignee picker. Only fetched when the current
  // user can actually assign (saves a round trip for staff/viewers).
  let members: CountAssignee[] = [];
  if (canAssign) {
    // One member source for every count assignee picker (count-assignees.ts).
    // A failed read shows no members here, as it always did.
    members = await fetchCountAssignees(supabase, ctx.organizationId).catch(() => []);
  }

  // Resolve the current assignee's display name for the read-only badge
  // shown to non-managers, since they don't get the member list.
  let assigneeName: string | null = null;
  if (header.assigned_to) {
    if (canAssign) {
      assigneeName = members.find((m) => m.id === header.assigned_to)?.name ?? null;
    } else {
      const { data: assignee } = await supabase
        .from('user_profiles')
        .select('full_name, email')
        .eq('id', header.assigned_to)
        .maybeSingle();
      const a = assignee as { full_name: string | null; email: string } | null;
      assigneeName = a?.full_name ?? a?.email ?? null;
    }
  }

  // The Post confirm lists where the adjustments land (F8-1). Read only for
  // someone who may post an open count that has a difference, and best-effort:
  // a failed read leaves the confirm as it always was.
  let postPreview: CycleCountPostPreview | null = null;
  if (
    header.status === 'in_progress' &&
    summary.varianceCount > 0 &&
    cycleCountCloseGate({ role: ctx.role, canAdjust, canAssign }).canPost
  ) {
    try {
      postPreview = await ccSvc.postPreview(id);
    } catch {
      postPreview = null;
    }
  }

  return (
    <div className={PAGE} data-glass-page="ops" data-glass-view="cycle-count">
      {/* The count's record header (DESIGN-SPEC 6.1, 7.7): the way back to the
          remembered list view, the reference as the page's one h1 with its
          copy button, what the count covers and when it started, and the
          printable sheet (or, once closed, the variance report). */}
      <PageHeader
        back={
          // Named apart from the top bar's "Breadcrumb" region (topbar.tsx):
          // two regions with one name read as one place to a screen reader (B7).
          <nav
            aria-label="Cycle count path"
            className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[13px]"
          >
            <BackToCycleCounts className="hover:text-foreground shrink-0 transition-colors" />
            <span aria-hidden className="text-ink-4">
              /
            </span>
            <span aria-current="page" className="text-foreground truncate font-mono tabular-nums">
              {reference ?? 'Cycle count'}
            </span>
          </nav>
        }
        title={
          reference ? (
            <>
              <span className="sr-only">Cycle count </span>
              <span className="font-mono tabular-nums tracking-normal">{reference}</span>
            </>
          ) : (
            'Cycle count'
          )
        }
        titleId={TITLE_ID}
        titleAside={
          reference ? (
            <>
              {/* Liquid Glass only: the count's status beside the title, as
                  the board draws it (count-glass-summary.tsx), between the h1
                  and the copy button. */}
              <CountTitleStatus status={header.status} />
              <CopyReferenceButton reference={reference} />
            </>
          ) : null
        }
        meta={reference ? null : <span>{CYCLE_COUNT_REFERENCE_UNAVAILABLE}</span>}
        subline={
          <>
            {scopeLabel}
            {header.notes ? ` · ${notesForSubline(header.notes, header.status)}` : ''}
          </>
        }
        actions={
          // One link, or (past one part) a menu of numbered parts of this
          // count. The number of parts comes from this reader's own line
          // total (cycle_count_summary), as the sheet's own figure does.
          <CountSheetPrintButton
            countId={id}
            lineCount={summary.total}
            kind={header.status === 'in_progress' ? 'count_sheet' : 'variance_report'}
          />
        }
      >
        <p className="text-muted-foreground mt-1 text-[12.5px]">
          Started {formatRelative(header.started_at)} ·{' '}
          <time dateTime={header.started_at}>
            {formatOrgDateTime(header.started_at, { dateStyle: 'medium', timeStyle: 'short' }, tz)}
          </time>
        </p>
      </PageHeader>

      <CycleCountDetail
        header={header}
        lines={lines}
        summary={summary}
        page={page}
        pageSize={pageSize}
        total={total}
        search={search}
        filter={filter}
        canAssign={canAssign}
        canAdjust={canAdjust}
        members={members}
        assigneeName={assigneeName}
        itemsInScopeCount={itemsInScopeCount}
        timeZone={tz}
        role={ctx.role}
        titleId={TITLE_ID}
        postPreview={postPreview}
        linkedExceptions={
          // The exceptions a recount linked to this count (F1-2): streamed, so
          // the count never waits for it; a failed read says unavailable.
          <Suspense fallback={null}>
            <LinkedExceptionsBlock cycleCountId={id} />
          </Suspense>
        }
      />
    </div>
  );
}
