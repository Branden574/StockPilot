import { LineChart } from 'lucide-react';

import { CostTrendIsland } from '@/components/dashboard/charts/cost-trend-island';
import { DetailSection } from '@/components/patterns/detail-section';
import { itemCostHistoryCutCopy } from '@/lib/reports/read-cut-copy';
import type { ItemCostHistory } from '@/server/services/reports';
import { formatCurrency } from '@/lib/utils';

/**
 * The item page's "Cost trend" card: what we have paid for the item over
 * time, one line per supplier, built from our own PO and receipt unit costs.
 * The page renders it only when there is history. When a source reached its
 * line ceiling the card says so, because Last paid and Average are then
 * worked out from part of the lines.
 */
export function ItemCostTrendCard({ costHistory }: { costHistory: ItemCostHistory }) {
  const cutCopy = itemCostHistoryCutCopy(costHistory.readCut, { datePicker: false });
  return (
    <DetailSection
      className="@min-[856px]:col-start-1"
      title={
        <span className="inline-flex items-center gap-2">
          <LineChart className="text-muted-foreground h-4 w-4" aria-hidden /> Cost trend
        </span>
      }
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <p className="text-muted-foreground text-[12.5px]">
          Unit cost paid over time, by supplier · from purchase orders &amp; receipts
        </p>
        <div className="flex gap-6 text-right">
          {costHistory.lastUnitCost != null && (
            <div>
              <p className="text-muted-foreground text-[12px]">Last paid</p>
              <p className="font-mono text-[13.5px] font-medium tabular-nums">
                {formatCurrency(costHistory.lastUnitCost)}
              </p>
            </div>
          )}
          {costHistory.avgUnitCost != null && (
            <div>
              <p className="text-muted-foreground text-[12px]">Average</p>
              <p className="font-mono text-[13.5px] font-medium tabular-nums">
                {formatCurrency(costHistory.avgUnitCost)}
              </p>
            </div>
          )}
        </div>
      </div>
      {cutCopy ? (
        <p role="status" className="text-muted-foreground mb-3 text-[12.5px]">
          {cutCopy}
        </p>
      ) : null}
      <CostTrendIsland series={costHistory.series} />
    </DetailSection>
  );
}
