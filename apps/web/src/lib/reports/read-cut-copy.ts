/**
 * A report that reads a very long period stops at a stated ceiling of rows.
 * When it does, the page and every download say how many of how many it
 * counted, never a quiet short total (docket F11, bundle shortages).
 */

/** What a report counted, and how many exist, when its read reached the ceiling. */
export interface ReportReadCut {
  /** Events the totals are built from. */
  counted: number;
  /** Events the period holds, or null when that count could not be read. */
  total: number | null;
}

function n(value: number): string {
  return value.toLocaleString('en-US');
}

/** The full sentence for the page, the CSV's last line and the PDF's footer. Null when nothing was cut. */
export function bundleShortagesCutCopy(cut: ReportReadCut | null): string | null {
  if (!cut) return null;
  const how =
    cut.total === null
      ? `Only the most recent ${n(cut.counted)} shortage events in this period are counted, and there are more`
      : `Only the most recent ${n(cut.counted)} of ${n(cut.total)} shortage events in this period are counted`;
  return `${how}, so the events and units short are lower than the real figures. Choose a shorter period to count every event.`;
}

/** A few words for the PDF's subtitle line. Null when nothing was cut. */
export function bundleShortagesCutSubtitle(cut: ReportReadCut | null): string | null {
  if (!cut) return null;
  return cut.total === null
    ? `Incomplete: ${n(cut.counted)} shortage events counted, and there are more`
    : `Incomplete: ${n(cut.counted)} of ${n(cut.total)} shortage events counted`;
}

/** The sentence for the supplier scorecard (page, CSV last line, PDF footer). Null when nothing was cut. */
export function supplierScorecardCutCopy(cut: ReportReadCut | null): string | null {
  if (!cut) return null;
  const how =
    cut.total === null
      ? `Only the most recent ${n(cut.counted)} purchase orders in this period are counted, and there are more`
      : `Only the most recent ${n(cut.counted)} of ${n(cut.total)} purchase orders in this period are counted`;
  return `${how}, so the purchase orders, spend and rates leave out the older ones. Choose a shorter period to count every purchase order.`;
}

/** A few words for the scorecard PDF's subtitle line. Null when nothing was cut. */
export function supplierScorecardCutSubtitle(cut: ReportReadCut | null): string | null {
  if (!cut) return null;
  return cut.total === null
    ? `Incomplete: ${n(cut.counted)} purchase orders counted, and there are more`
    : `Incomplete: ${n(cut.counted)} of ${n(cut.total)} purchase orders counted`;
}

/**
 * What the item cost history counted of each of its two sources when a read
 * reached its ceiling; null for a source that was read whole.
 */
export interface CostHistoryReadCut {
  orderLines: ReportReadCut | null;
  receiptLines: ReportReadCut | null;
}

const COST_HISTORY_SOURCES = [
  ['orderLines', 'purchase order lines'],
  ['receiptLines', 'receipt lines'],
] as const;

/** The sentences for the cost history (page, CSV last line, workbook note, PDF footer). Null when nothing was cut. */
export function itemCostHistoryCutCopy(
  cut: CostHistoryReadCut | null | undefined,
  /** `datePicker: false` for a surface with no date control (the item page): leaves out the clause about choosing dates. */
  options: { datePicker?: boolean } = {},
): string | null {
  if (!cut) return null;
  const parts = COST_HISTORY_SOURCES.flatMap(([key, noun]) => {
    const c = cut[key];
    if (!c) return [];
    return [
      c.total === null
        ? `Only ${n(c.counted)} ${noun} for this item are counted, and there are more.`
        : `Only ${n(c.counted)} of ${n(c.total)} ${noun} for this item are counted.`,
    ];
  });
  if (parts.length === 0) return null;
  const tail = options.datePicker === false ? '.' : ', and choosing dates does not bring the rest in.';
  return `${parts.join(' ')} The observations, last cost and average cost do not cover every line${tail}`;
}

/** A few words for the cost history PDF's subtitle line. Null when nothing was cut. */
export function itemCostHistoryCutSubtitle(cut: CostHistoryReadCut | null | undefined): string | null {
  if (!cut) return null;
  const parts = COST_HISTORY_SOURCES.flatMap(([key, noun]) => {
    const c = cut[key];
    if (!c) return [];
    return [
      c.total === null
        ? `${n(c.counted)} ${noun} counted, and there are more`
        : `${n(c.counted)} of ${n(c.total)} ${noun} counted`,
    ];
  });
  return parts.length === 0 ? null : `Incomplete: ${parts.join('; ')}`;
}
