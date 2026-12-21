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
