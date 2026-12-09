/**
 * The reads behind the Overview, as "parts", and which card needs which.
 *
 * Overview used to run its reads in one Promise.all, so one failed read failed
 * the whole page (seen once, 2026-10-31). A part that fails to load is now
 * marked (lib/dashboard/settle-part.ts), and each card that needs it says so
 * in its own place while the rest of the page shows what loaded. Pure data:
 * it loads in the server page and in tests alike.
 */

export const OVERVIEW_PARTS = [
  'summary',
  'low-stock',
  'recent-movements',
  'metrics',
  'actions',
  'history',
  'history-90',
  'overdue-pos',
  'cycle-counts',
  'approvals',
  'signatures',
  'valuation',
] as const;

export type OverviewPart = (typeof OVERVIEW_PARTS)[number];

/** What a card shows in place of itself when a part it needs did not load. */
export const OVERVIEW_PART_FAILED_COPY =
  'This part of the overview could not be loaded. Reload the page to try again.';

/**
 * The parts each card reads, by widget id (the ids of DASHBOARD_WIDGETS in
 * packages/core). A card that reads a figure derived from a part lists it:
 * showing zero for a count that was never read would say "all clear" falsely.
 */
export const WIDGET_PARTS: Readonly<Record<string, readonly OverviewPart[]>> = {
  'get-started': ['summary'],
  'needs-attention': ['summary', 'overdue-pos', 'cycle-counts', 'approvals', 'signatures'],
  'trends-header': ['summary', 'metrics'],
  'shift-command': ['summary', 'actions'],
  'stat-row': ['summary', 'history', 'metrics'],
  'value-chart': ['summary', 'history'],
  'movements-breakdown': ['metrics'],
  analytics: ['history', 'history-90', 'valuation', 'metrics'],
  'recent-activity': ['summary', 'low-stock', 'recent-movements'],
};

/** The widget ids that need at least one of the parts that failed. */
export function failedWidgetIds(failed: ReadonlySet<OverviewPart>): Set<string> {
  const out = new Set<string>();
  if (failed.size === 0) return out;
  for (const [id, parts] of Object.entries(WIDGET_PARTS)) {
    if (parts.some((p) => failed.has(p))) out.add(id);
  }
  return out;
}
