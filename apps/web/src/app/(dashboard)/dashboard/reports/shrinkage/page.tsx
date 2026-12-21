import { Download } from 'lucide-react';

import { DetailSection } from '@/components/patterns/detail-section';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { SegmentedTabs } from '@/components/patterns/segmented-tabs';
import { StatStrip, StatStripItem } from '@/components/patterns/stat-strip';
import { PdfDownloadDropdown } from '@/components/reports/pdf-download-dropdown';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { reportPdfTooManyRowsReason } from '@/lib/pdf/report-row-limit';
import { clampReportPage, pageOfRows } from '@/lib/reports/row-pages';
import { ReportsService } from '@/server/services/reports';
import { formatCurrency, formatNumber, formatRelative } from '@/lib/utils';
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

/** A strict list: any other `?days=` value reads as the default, 30. */
const RANGE_OPTIONS = [7, 30, 90] as const;

export default async function ShrinkagePage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string; page?: string }>;
}) {
  const blocked = await reportPageGate('shrinkage');
  if (blocked) return blocked;
  // The downloads follow the permission their routes ask for (reports:export),
  // from the member's effective set. withContext is cached per request, so
  // this is the context the page gate just read.
  const canExport = can(await withContext(), 'reports:export');
  const params = await searchParams;
  const requested = Number(params.days);
  const days = (RANGE_OPTIONS as readonly number[]).includes(requested) ? requested : 30;

  const svc = await ReportsService.forCurrentUser();
  const data = await svc.shrinkage(days);
  // The figures above are over every event; the table draws one page.
  const paged = pageOfRows(data.rows, clampReportPage(params.page));

  return (
    <div
      className={REPORT_PAGE_CLASS}
      data-glass-page="insights"
      data-glass-view="report"
      data-glass-width="wide"
    >
      <PageHeader
        back={<PageHeaderBackLink href="/dashboard/reports">← Back to reports</PageHeaderBackLink>}
        title="Shrinkage & adjustments"
        subline={
          <>
            Negative inventory adjustments over the last {days} days. Cost impact uses the
            item&apos;s current unit cost.
          </>
        }
        actions={
          <>
            <SegmentedTabs
              size="sm"
              semantics="nav"
              aria-label="Date range"
              activeId={String(days)}
              items={RANGE_OPTIONS.map((d) => ({
                id: String(d),
                label: `${d}d`,
                href: `/dashboard/reports/shrinkage?days=${d}`,
              }))}
            />
            {canExport && (
              <>
                <Button asChild variant="outline">
                  <a href={`/api/reports/shrinkage/csv?days=${days}`}>
                    <Download className="h-4 w-4" /> CSV
                  </a>
                </Button>
                <PdfDownloadDropdown
                  baseUrl={`/api/reports/shrinkage/pdf?days=${days}`}
                  disabledReason={reportPdfTooManyRowsReason(data.rows.length, {
                    shorterPeriod: true,
                  })}
                />
              </>
            )}
          </>
        }
      />

      <StatStrip>
        <StatStripItem label="Adjustments" value={formatNumber(data.rows.length)} />
        <StatStripItem label="Units lost" value={formatNumber(data.totalUnits)} />
        <StatStripItem label="Cost impact" value={formatCurrency(data.totalCost)} />
      </StatStrip>

      <DetailSection headingId="shrinkage-adjustments-heading" title="Negative adjustments" flush>
        <Table scrollLabelledBy="shrinkage-adjustments-heading" className="min-w-[820px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>When</TableHead>
              <TableHead>Item</TableHead>
              <TableHead>SKU</TableHead>
              <TableHead className="text-right">Units</TableHead>
              <TableHead className="text-right">Cost</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Notes</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={7}
                  className="text-muted-foreground py-10 text-center text-[13px]"
                >
                  No negative adjustments in this range.
                </TableCell>
              </TableRow>
            )}
            {paged.rows.map((r) => (
              <TableRow key={r.movementId}>
                <TableCell className="text-muted-foreground whitespace-nowrap text-[12.5px]">
                  {formatRelative(r.createdAt)}
                </TableCell>
                <TableCell className="max-w-[240px] truncate font-medium">{r.itemName}</TableCell>
                <TableCell className="text-muted-foreground whitespace-nowrap font-mono text-[12px]">
                  {r.sku}
                </TableCell>
                <TableCell className="text-destructive text-right tabular-nums">
                  {formatNumber(r.quantityChange)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCurrency(r.costImpact)}
                </TableCell>
                <TableCell className="text-ink-2 text-[12.5px]">{r.reason ?? '—'}</TableCell>
                <TableCell className="text-muted-foreground max-w-[260px] truncate text-[12.5px]">
                  {r.notes ?? '—'}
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
            basePath="/dashboard/reports/shrinkage"
            baseParams={{ days: String(days) }}
          />
        )}
      </DetailSection>
    </div>
  );
}
