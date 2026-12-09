import { Suspense } from 'react';
import { Download } from 'lucide-react';

import { DetailSection } from '@/components/patterns/detail-section';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { SegmentedTabs } from '@/components/patterns/segmented-tabs';
import { StatStrip, StatStripItem } from '@/components/patterns/stat-strip';
import { ReportBodySkeleton } from '@/components/reports/report-body-skeleton';
import { PdfDownloadDropdown } from '@/components/reports/pdf-download-dropdown';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { IntentLink } from '@/components/ui/intent-link';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ReportsService } from '@/server/services/reports';
import { formatCurrency, formatNumber } from '@/lib/utils';
import { clampReportPage, pageOfRows } from '@/lib/reports/row-pages';
import { reportPageGate } from '@/lib/reports/report-page-gate';
import { withContext } from '@/server/services/context';

import { can } from '@stockpilot/core';

// The Liquid Glass insights composition (stage 4: pages/insights.css, the
// lane's shared frame): every rule is scoped to this page's
// [data-glass-page] root and to glass, so Classic never matches it
// (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/insights.css';

/** The report pages' frame: the redesign's list-page gutters and width. */
const REPORT_PAGE_CLASS =
  'mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7';

/** The picker's options; the URL itself accepts any whole number of days from 30 to 365. */
const DAY_OPTIONS = [30, 60, 90, 180, 365] as const;

export default async function DeadStockPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string; page?: string }>;
}) {
  const blocked = await reportPageGate('dead-stock');
  if (blocked) return blocked;
  // The downloads follow the permission their routes ask for (reports:export),
  // from the member's effective set. withContext is cached per request, so
  // this is the context the page gate just read.
  const canExport = can(await withContext(), 'reports:export');
  const daysPromise = searchParams.then((params) => clampDays(params.days));
  const pagePromise = searchParams.then((params) => clampReportPage(params.page));

  return <DaysShell daysPromise={daysPromise} pagePromise={pagePromise} canExport={canExport} />;
}

async function DaysShell({
  daysPromise,
  pagePromise,
  canExport,
}: {
  daysPromise: Promise<number>;
  pagePromise: Promise<number>;
  canExport: boolean;
}) {
  const days = await daysPromise;
  const page = await pagePromise;

  return (
    <div
      className={REPORT_PAGE_CLASS}
      data-glass-page="insights"
      data-glass-view="report"
      data-glass-width="wide"
    >
      <PageHeader
        back={<PageHeaderBackLink href="/dashboard/reports">← Back to reports</PageHeaderBackLink>}
        title="Dead stock"
        titleId="dead-stock-title"
        subline={
          <>
            On-hand items with no out-movement in the last {days} days, ranked by carrying cost. The
            biggest dollar targets to clear, donate, or write down.
          </>
        }
        actions={
          <>
            <DaysPicker current={days} />
            {canExport && (
              <>
                <Button asChild variant="outline">
                  <a href={`/api/reports/dead-stock/csv?days=${days}`}>
                    <Download className="h-4 w-4" /> CSV
                  </a>
                </Button>
                <PdfDownloadDropdown baseUrl={`/api/reports/dead-stock/pdf?days=${days}`} />
              </>
            )}
          </>
        }
      />

      <Suspense fallback={<ReportBodySkeleton />}>
        <DeadStockBody days={days} page={page} />
      </Suspense>
    </div>
  );
}

async function DeadStockBody({ days, page }: { days: number; page: number }) {
  const svc = await ReportsService.forCurrentUser();
  const data = await svc.deadStock(days);
  // The figures above are over every row; the table draws one page.
  const paged = pageOfRows(data.rows, page);

  return (
    <>
      <StatStrip>
        <StatStripItem label="Stagnant items" value={formatNumber(data.itemCount)} />
        <StatStripItem
          label="Carrying value at risk"
          value={formatCurrency(data.totalCarryingValue)}
          valueTone="warning"
        />
      </StatStrip>

      <DetailSection flush>
        <Table scrollLabelledBy="dead-stock-title" className="min-w-[780px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Item</TableHead>
              <TableHead>Warehouse</TableHead>
              <TableHead>Category</TableHead>
              <TableHead className="text-right">On hand</TableHead>
              <TableHead className="text-right">Unit cost</TableHead>
              <TableHead className="text-right">Carrying value</TableHead>
              <TableHead className="text-right">Age (days)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={7}
                  className="text-muted-foreground py-10 text-center text-[13px]"
                >
                  No dead stock — every item has moved out in the last {days} days. Nice.
                </TableCell>
              </TableRow>
            )}
            {paged.rows.map((r) => (
              <TableRow key={r.itemId}>
                <TableCell>
                  {/* The one real drill-down: the item's own page. */}
                  <IntentLink
                    href={`/dashboard/inventory/${r.itemId}`}
                    className="group/item block min-w-0"
                  >
                    <div className="text-foreground font-medium group-hover/item:underline">
                      {r.name}
                    </div>
                    <div className="text-muted-foreground font-mono text-[11.5px]">{r.sku}</div>
                  </IntentLink>
                </TableCell>
                <TableCell className="text-ink-2 text-[12.5px]">{r.warehouseName ?? '—'}</TableCell>
                <TableCell className="text-ink-2 text-[12.5px]">
                  {r.categoryName ?? 'Uncategorized'}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatNumber(r.quantityOnHand)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCurrency(r.unitCost)}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {formatCurrency(r.carryingValue)}
                </TableCell>
                <TableCell className="text-muted-foreground text-right tabular-nums">
                  {r.ageDays}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {paged.total > paged.pageSize && (
          <Pagination
            className="border-border border-t px-4 py-3"
            page={paged.page}
            pageSize={paged.pageSize}
            total={paged.total}
            basePath="/dashboard/reports/dead-stock"
            baseParams={{ days: String(days) }}
          />
        )}
      </DetailSection>
    </>
  );
}

function clampDays(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 90;
  return Math.min(Math.max(Math.floor(n), 30), 365);
}

function DaysPicker({ current }: { current: number }) {
  return (
    <SegmentedTabs
      size="sm"
      semantics="nav"
      aria-label="Date range"
      activeId={String(current)}
      items={DAY_OPTIONS.map((d) => ({
        id: String(d),
        label: `${d}d`,
        href: `/dashboard/reports/dead-stock?days=${d}`,
        scroll: false,
      }))}
    />
  );
}
