import { Document, Page, Text, View } from '@react-pdf/renderer';
import { Fragment } from 'react';

import { BrandedHeader } from './branding';
import { COUNT_SHEET_ROW_MIN_HEIGHT_PT } from './count-sheet-pages';
import { capCountSheetLines, countSheetLinesSpan, countSheetPartsBanner } from './count-sheet-cap';
import {
  compareCountSheetGroups,
  countSheetPart,
  orderCountSheetLines,
  UNGROUPED_BLOCK_KEY,
  type CountSheetPartInfo,
} from './count-sheet-parts';
import { breakIdentifierLines, breakOverwideWords } from './identifier-lines';
import {
  ORG_TIMEZONE_DEFAULT,
  countSheetPartLabel,
  cycleCountScopeLabel,
  formatCycleCountNumber,
} from '@stockpilot/core';

import { PDF_COLORS, formatDateForPdf, pdfStyles } from './styles';

export interface CycleCountPdfLine {
  /** The cycle_count_lines id: the last tie-break of the sheet's total order
   *  (count-sheet-parts.ts), so duplicate or empty SKUs print in the same
   *  order every time. The route always sets it. */
  lineId?: string;
  sku: string;
  name: string;
  unitOfMeasure: string;
  /** Optional bin / location label. Free-form. */
  location: string | null;
  expectedQuantity: number;
  /** Set on completed sheets so the PDF can render variance directly. */
  countedQuantity?: number | null;
  /** The product group this line's variant belongs to, when it has one.
   *  Null for every item in a non-sports org — those sheets render exactly
   *  as they did before, with no group headers at all. */
  groupId?: string | null;
  /** Display name of that group ("Nike Pegasus 41"). */
  groupName?: string | null;
  /** The variant this line is: "Size 10", "#12 · Size XL". */
  variantLabel?: string | null;
}

/** One printed block: a product group's variants, or the ungrouped remainder. */
interface CountSheetGroup {
  key: string;
  /** Null = the ungrouped block, which prints with no header. */
  name: string | null;
  lines: CycleCountPdfLine[];
  expectedSubtotal: number;
  countedSubtotal: number | null;
  /** The unit the subtotal is IN. Never converted — 'pair' means pairs. */
  unit: string;
}

/**
 * Bucket a sorted line list into printed blocks, one per product group, with
 * the ungrouped remainder LAST.
 *
 * Why grouping is a print concern: a size run is six rows whose only visible
 * difference is a hex SKU. Printed flat, a counter tallies 41 pairs across six
 * lines and has no way to check that against "the Pegasus shelf". A per-group
 * subtotal is the check.
 *
 * The subtotal is DERIVED here from the lines on this sheet and is not a group
 * total — product groups own no quantity, ever. A count that only covers three
 * of a group's six sizes subtotals those three, which is exactly right for a
 * count sheet.
 *
 * Returns a SINGLE unnamed block when nothing on the sheet has a group, so a
 * non-sports count sheet is byte-for-byte the sheet it has always been.
 *
 * Exported for unit testing — this is the part that has to be right.
 */
export function groupCountSheetLines(
  lines: readonly CycleCountPdfLine[],
  opts: { grouped?: boolean } = {},
): CountSheetGroup[] {
  // A part of a grouped count prints in blocks even when its own lines are
  // all ungrouped, so every part of one count looks the same.
  const hasAnyGroup = opts.grouped ?? lines.some((l) => l.groupId);
  if (!hasAnyGroup) {
    return [
      {
        key: '__ungrouped',
        name: null,
        lines: [...lines],
        expectedSubtotal: lines.reduce((a, l) => a + l.expectedQuantity, 0),
        countedSubtotal: subtotalCounted(lines),
        unit: dominantUnit(lines),
      },
    ];
  }

  const byKey = new Map<string, CycleCountPdfLine[]>();
  for (const l of lines) {
    // Bucket on the group ID, never the name: two groups can legitimately
    // share a display name (different seasons, different colourways), and
    // merging them would print one subtotal for two products.
    const key = l.groupId ?? UNGROUPED_BLOCK_KEY;
    const bucket = byKey.get(key);
    if (bucket) bucket.push(l);
    else byKey.set(key, [l]);
  }

  const blocks: CountSheetGroup[] = [];
  for (const [key, groupLines] of byKey) {
    if (key === UNGROUPED_BLOCK_KEY) continue; // appended last, below
    blocks.push({
      key,
      name: groupLines.find((l) => l.groupName)?.groupName ?? 'Product group',
      lines: groupLines,
      expectedSubtotal: groupLines.reduce((a, l) => a + l.expectedQuantity, 0),
      countedSubtotal: subtotalCounted(groupLines),
      unit: dominantUnit(groupLines),
    });
  }
  // The same block order as the sheet's total order (name, then group id),
  // so the row numbers, which follow that order, run down the printed blocks.
  blocks.sort((a, b) => compareCountSheetGroups(a.lines[0]!, b.lines[0]!));

  const ungrouped = byKey.get(UNGROUPED_BLOCK_KEY);
  if (ungrouped && ungrouped.length > 0) {
    blocks.push({
      key: UNGROUPED_BLOCK_KEY,
      name: 'Ungrouped items',
      lines: ungrouped,
      expectedSubtotal: ungrouped.reduce((a, l) => a + l.expectedQuantity, 0),
      countedSubtotal: subtotalCounted(ungrouped),
      unit: dominantUnit(ungrouped),
    });
  }
  return blocks;
}

/** Σ counted over the lines that HAVE a count; null when none do (an
 *  uncounted block must print a blank, never a misleading 0). */
function subtotalCounted(lines: readonly CycleCountPdfLine[]): number | null {
  let sum = 0;
  let any = false;
  for (const l of lines) {
    if (l.countedQuantity == null) continue;
    any = true;
    sum += l.countedQuantity;
  }
  return any ? sum : null;
}

/**
 * The unit a subtotal is printed in: the most common unit_of_measure on the
 * block's lines. PAIR is a display convention with NO conversion behind it, so
 * a block is never re-expressed in another unit — and a mixed block says so
 * rather than picking a winner silently.
 */
function dominantUnit(lines: readonly CycleCountPdfLine[]): string {
  const counts = new Map<string, number>();
  for (const l of lines) {
    const u = (l.unitOfMeasure || '').trim();
    if (!u) continue;
    counts.set(u, (counts.get(u) ?? 0) + 1);
  }
  if (counts.size === 0) return '';
  if (counts.size > 1) return 'units (mixed)';
  return [...counts.keys()][0] as string;
}

export interface CycleCountPdfHeader {
  id: string;
  /** Permanent reference number (0358), printed as CC-000042. */
  countNumber?: number | null;
  /** The header warehouse id and the count's scope decide the scope label
   *  ("All warehouses" only for a real org-wide count). */
  warehouseId?: string | null;
  scope?: string | null;
  warehouseName: string | null;
  notes: string | null;
  startedAt: string | null;
  status: string;
  /** Workspace timezone for the printed start date. */
  timeZone?: string;
  /** F14: "Warehouse A · Books only · Under 10 units at start" for a count started
   *  from a filter (warehouse named by the filter's own warehouse id); null
   *  for every other count, which prints no Filters line. */
  filterLabel?: string | null;
  /** Whether the count has an assignee. Undefined prints no Assigned line. */
  assigned?: boolean;
  /** The assignee's name, when it could be read. */
  assigneeName?: string | null;
  /** When this sheet was made. Printed on every page: two parts printed at
   *  different times can differ if names or SKUs were edited in between. */
  generatedAt?: Date | string;
}

export interface CycleCountPdfOrg {
  name: string;
  logoUrl: string | null;
}

/** Where the lines handed to the sheet sit in the whole count. */
export type CycleCountSheetPart = CountSheetPartInfo;

interface CycleCountSheetPdfProps {
  cycle: CycleCountPdfHeader;
  /** The lines to print: the whole count, or (with `part`) that part's lines. */
  lines: CycleCountPdfLine[];
  org: CycleCountPdfOrg;
  /** Set when `lines` are one part of the count (countSheetPart). Without it
   *  the lines are the whole count, and over PDF_MAX_LINES the sheet is part 1. */
  part?: CycleCountSheetPart | null;
}

/** "Dec 9, 2026, 2:15 PM PST" in the workspace's timezone. Helvetica has no
 *  narrow no-break space, so the one Intl puts before AM/PM becomes a space. */
export function formatDateTimeForPdf(
  input: Date | string,
  timeZone: string = 'America/Los_Angeles',
): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(d.getTime())) return '—';
  return d
    .toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone,
      timeZoneName: 'short',
    })
    .replace(/[\u202f\u00a0]/g, ' ');
}

const COUNT_FMT = new Intl.NumberFormat('en-US');

/** One of the Filters / Assigned to / Lines lines under the title. */
const CC_HEADER_LINE = { fontSize: 9, marginBottom: 2, color: PDF_COLORS.ink };

const CC_COLS = {
  num: 5,
  sku: 18,
  name: 31,
  loc: 14,
  sysQty: 9,
  countQty: 11,
  notes: 12,
} as const;
const CC_SHARE_TOTAL = Object.values(CC_COLS).reduce((a, b) => a + b, 0);

/**
 * White space between one column's text and the next, in points per CC_COLS
 * share: SKU 4.5pt, Description 7.75pt, Location 3.5pt (plus the room the
 * centred System number leaves). The row cells were bare flex <Text>s and
 * tCell has no side padding, so a long title filled each line up to the exact
 * x where the Location text starts and printed as "...five Bright-door".
 *
 * Why per share: Yoga sizes a flex cell as its padding plus its share of the
 * space left after every cell's padding. When EVERY cell in the row is padded
 * in proportion to its share, that works out to the same width each column
 * always had, so no column moves on any sheet; only the text inside each cell
 * stops short of the next column. (A flat 6pt on three cells shifted every
 * column by up to 5pt; wrapping each cell's text in its own View cost 30% more
 * render time on a 1,000-line sheet.) So every cell in an item row takes
 * ccCell().
 */
const CC_GUTTER_PER_SHARE = 0.25;
export function ccCell(share: number, textAlign: 'left' | 'center' = 'left') {
  const gutter = share * CC_GUTTER_PER_SHARE;
  // A centred cell splits its gutter across both sides so its centre stays.
  return textAlign === 'center'
    ? { flex: share, textAlign, paddingHorizontal: gutter / 2 }
    : { flex: share, paddingRight: gutter };
}

/** pdfStyles.tCell and pdfStyles.tCellMono (styles.ts). */
export const CC_BODY_FONT_PT = 9;
export const CC_SKU_FONT_PT = 8.5;

/**
 * The width a column's text wraps in, in points, so a word too wide for it can
 * be broken before react-pdf paints it over the next column. A LETTER row is
 * 612pt, less the page's 40pt and the row's 4pt padding a side: 524pt. On the
 * count sheet the Counted and Notes write-in lines take 2pt margins a side
 * (8pt) before the CC_COLS shares are split; the variance report's columns are
 * a little wider, so this budgets both on the narrower count sheet.
 */
const CC_ROW_INNER_PT = 612 - 2 * 40 - 2 * 4;
export function ccTextWidthPt(share: number): number {
  return ((CC_ROW_INNER_PT - 2 * 2 * 2) * share) / CC_SHARE_TOTAL - share * CC_GUTTER_PER_SHARE;
}

/**
 * A row moves to the next page whole rather than splitting, which left its
 * write-in lines as a blank strip at the top of the next page, away from the
 * item. Under the page layout's pagination (N63) a table row is never split
 * at all, whatever this flag says: a row taller than a page would print past
 * the page bottom and lose its text. So the cells' text is capped instead
 * (CC_DESCRIPTION_MAX_CHARS and the two below), which keeps the tallest
 * possible row well under a page. The app's own limits (names 200
 * characters, SKUs and bins 64) never reach the caps; they only stop text
 * written around those limits from running off the paper.
 */
const CC_KEEP_ROW_TOGETHER_MAX_CHARS = 400;

/** The most characters a row prints in each cell; longer text ends in "…".
 *  At these lengths the tallest row (the Location column wraps at about 13
 *  characters a line) is about a third of a page. */
export const CC_DESCRIPTION_MAX_CHARS = 500;
export const CC_LOCATION_MAX_CHARS = 300;
export const CC_SKU_MAX_CHARS = 100;

/** `text` cut to at most `max` characters (whole code points), ending in "…" when cut. */
export function clampCellText(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`;
}

/**
 * How many rows go in one chunk View. WHY the sheet is chunked (N84).
 *
 * react-pdf's page layout paginates with @react-pdf/paginate, whose
 * columnOf() asks isWrapped(): does any child start more than 0.001 pt above
 * where the one before it ends? If so it decides the column "wrapped into
 * visual columns" and turns the WHOLE column into one unbreakable leaf, which
 * then lands on one page, off the paper ("Item VIEW of height 74218 exceeds
 * available height 696; placing on its own page" is the only trace). Yoga
 * keeps positions as 32-bit floats, and a child's top is its distance from the
 * start of ITS PARENT. Once a parent is taller than 2^16 pt (65,536) a float
 * step is 0.0078 pt, so rounding alone makes a top come out 0.003 pt short of
 * the sum of the heights above it, and the check fires. Measured on
 * react-pdf 4.9 (layout 5.2, paginate 1.0.1): a flat table collapsed at row
 * 2,925 of 3,300 (top 65,786 pt, gap -0.0031 pt); a table whose rows each
 * wrap to many lines collapses at far fewer rows because the rows are taller
 * (about 350 rows with every cell at its cap).
 *
 * So no View may be taller than a few thousand points. The rows are cut into
 * chunks that are direct children of the page, whose own tops are never
 * checked. The tallest row the cell caps allow is about 400 pt (300 capital
 * Ws in the Location column, 8 to a line), so a chunk of 20 rows is at most
 * about 8,000 pt: under 16,384, where a float step is still just under
 * 0.001 pt, with a factor of two to spare. Rows in a chunk keep the same
 * sequence and page breaks as before; a chunk is a plain column.
 */
export const CC_ROWS_PER_CHUNK = 20;

/** `lines` cut into runs of CC_ROWS_PER_CHUNK, each with its offset in `lines`. */
export function countSheetRowChunks<T>(
  lines: readonly T[],
  size: number = CC_ROWS_PER_CHUNK,
): { start: number; lines: readonly T[] }[] {
  const chunks: { start: number; lines: readonly T[] }[] = [];
  for (let start = 0; start < lines.length; start += size) {
    chunks.push({ start, lines: lines.slice(start, start + size) });
  }
  return chunks;
}

export function CycleCountSheetPdf({ cycle, lines, org, part = null }: CycleCountSheetPdfProps) {
  const reference = formatCycleCountNumber(cycle.countNumber);
  // Status pivots PDF behavior: 'in_progress' renders a printable count
  // sheet with blank Counted/Notes columns; everything else (completed,
  // canceled) renders a variance report so the printed artifact matches
  // the on-screen state. This kills hunter finding #22: closed counts
  // used to dump a blank sheet that didn't match reality.
  const isVarianceReport = cycle.status !== 'in_progress';
  const subtitle = [
    // Before 0358's warehouseId/scope were passed, a null warehouse always
    // printed "All warehouses", which misdescribed a mixed selection.
    cycle.warehouseId === undefined && cycle.scope === undefined
      ? (cycle.warehouseName ?? 'All warehouses')
      : cycleCountScopeLabel({
          warehouseId: cycle.warehouseId ?? null,
          warehouseName: cycle.warehouseName,
          scope: cycle.scope ?? null,
        }),
    formatDateForPdf(cycle.startedAt, cycle.timeZone),
    isVarianceReport ? 'Variance report' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  // The count's permanent reference. Without one (a database before 0358)
  // the title says so plainly rather than printing a uuid fragment that
  // reads like a reference.
  const title = reference
    ? isVarianceReport
      ? `Cycle count variance ${reference}`
      : `Cycle count ${reference}`
    : isVarianceReport
      ? 'Cycle count variance report'
      : 'Cycle count sheet';

  // The sheet's ONE total order (count-sheet-parts.ts): group block, then SKU
  // for a count sheet so the printed list matches a shelf walk, or biggest
  // variance first for a variance report; the line id settles every tie. A
  // part's lines are a slice of that order, so ordering them again changes
  // nothing.
  const orderedLines = orderCountSheetLines(
    lines,
    isVarianceReport ? 'variance_report' : 'count_sheet',
  );

  // DISCLOSED render cap (PDF_MAX_LINES): react-pdf builds the whole document
  // in memory, so an unbounded line set is an OOM/timeout, not a big PDF. The
  // route hands one part at a time; for any other caller over the cap, what
  // renders is part 1 and the banner says so.
  const { lines: renderLines, banner: capBanner } = capCountSheetLines(orderedLines);
  const partInfo: CountSheetPartInfo = part ?? countSheetPart(orderedLines, 1)!;
  const partsBanner = part ? countSheetPartsBanner(part) : capBanner;
  const lineTotal = partInfo.lineTotal;
  const isParted = partInfo.parts > 1;
  const continuing = new Set(partInfo.continuingGroupKeys);
  const linesLine = isParted
    ? `Lines: ${COUNT_FMT.format(lineTotal)} · ${countSheetPartLabel(partInfo.part, partInfo.parts)} (${countSheetLinesSpan(partInfo.firstLine, partInfo.lastLine)})`
    : `Lines: ${COUNT_FMT.format(lineTotal)}`;
  const generatedAt = cycle.generatedAt ?? new Date();
  const madeLabel = `Made ${formatDateTimeForPdf(generatedAt, cycle.timeZone)}`;

  // Bucket into product-group blocks AFTER the cap, so the printed sheet's
  // subtotals always describe the rows actually on it.
  const blocks = groupCountSheetLines(renderLines, { grouped: partInfo.grouped });
  // A single unnamed block = nothing on this sheet is grouped. Render the flat
  // sheet exactly as before: no headers, no subtotals, no new ink.
  const showGroupBlocks = blocks.length > 1 || blocks[0]?.name != null;
  // Running row number, so "#" stays a single sequence across blocks and, on
  // a part, runs on from the part before it.
  let rowNumber = Math.max(partInfo.firstLine, 1) - 1;

  return (
    <Document title={title}>
      <Page
        size="LETTER"
        style={pdfStyles.page}
        // N63: a page layout puts the sheet on react-pdf's newer pagination,
        // which measures the rows once and packs them into pages. The default
        // pagination lays every remaining row out again for each new page, so
        // its time grew with the square of the row count (1,600 rows: about
        // 19 s; with this, about 1.4 s). The footer lives in the layout: it
        // is page chrome, drawn on every page, and only the layout can read
        // the page number there.
        layout={({ children, pageNumber, totalPages }) => (
          <>
            {children}
            <View style={pdfStyles.footer}>
              <Text>
                {org.name} ·{' '}
                {isVarianceReport
                  ? 'Cycle count variance report'
                  : 'Cycle count sheet · Print and count by hand'}{' '}
                · {madeLabel}
              </Text>
              <Text style={pdfStyles.pageNumber}>{`Page ${pageNumber} of ${totalPages}`}</Text>
            </View>
          </>
        )}
      >
        <BrandedHeader
          orgName={org.name}
          orgLogoUrl={org.logoUrl}
          title={title}
          subtitle={subtitle}
          documentDate={generatedAt}
          timeZone={cycle.timeZone ?? ORG_TIMEZONE_DEFAULT}
        />

        {/* What the count is (F14): its filter, who counts it, and how many
            lines it has. The total is the lines this reader read, never a
            stored figure. */}
        <View style={{ marginBottom: 12 }}>
          {cycle.filterLabel ? (
            <Text style={CC_HEADER_LINE}>
              {breakOverwideWords(
                `Filters: ${cycle.filterLabel}`,
                CC_ROW_INNER_PT,
                CC_BODY_FONT_PT,
              )}
            </Text>
          ) : null}
          {cycle.assigned !== undefined ? (
            <Text style={CC_HEADER_LINE}>
              {breakOverwideWords(
                `Assigned to: ${
                  cycle.assigned
                    ? (cycle.assigneeName ?? 'A member (name not available)')
                    : 'Unassigned'
                }`,
                CC_ROW_INNER_PT,
                CC_BODY_FONT_PT,
              )}
            </Text>
          ) : null}
          <Text style={CC_HEADER_LINE}>{linesLine}</Text>
        </View>

        {/* Parts disclosure — first page, above everything else, so a part
            can never pass as the whole count. */}
        {partsBanner ? (
          <View
            style={{
              marginBottom: 14,
              paddingVertical: 8,
              paddingHorizontal: 10,
              backgroundColor: PDF_COLORS.bgSunk,
              borderWidth: 1,
              borderColor: PDF_COLORS.lineStrong,
              borderStyle: 'solid',
            }}
            wrap={false}
          >
            <Text style={[pdfStyles.bold, { fontSize: 9, color: PDF_COLORS.ink }]}>
              {partsBanner}
            </Text>
          </View>
        ) : null}

        {cycle.notes ? (
          <View style={pdfStyles.section}>
            <Text style={pdfStyles.sectionTitle}>Notes</Text>
            <Text style={pdfStyles.muted}>{cycle.notes}</Text>
          </View>
        ) : null}

        <Text style={pdfStyles.sectionTitle}>
          {isVarianceReport ? 'Counted lines' : 'Items to count'}
          {isParted ? ' (this part)' : ''} · {renderLines.length}
        </Text>
        {/* No wrapper View around the table, and no View around a block: the
              rows are chunks that sit directly in the page flow. See
              CC_ROWS_PER_CHUNK for why. The table's top rule rides on the
              header row, which repeats on every page. */}
        <View
          style={[
            pdfStyles.tHeadRow,
            {
              borderTopWidth: 1,
              borderTopColor: PDF_COLORS.lineStrong,
              borderTopStyle: 'solid',
            },
          ]}
          fixed
        >
          <Text style={[pdfStyles.tHeadCell, { flex: CC_COLS.num }]}>#</Text>
          <Text style={[pdfStyles.tHeadCell, { flex: CC_COLS.sku }]}>SKU</Text>
          <Text style={[pdfStyles.tHeadCell, { flex: CC_COLS.name }]}>Description</Text>
          <Text style={[pdfStyles.tHeadCell, { flex: CC_COLS.loc }]}>Location</Text>
          <Text style={[pdfStyles.tHeadCell, { flex: CC_COLS.sysQty, textAlign: 'center' }]}>
            System
          </Text>
          <Text style={[pdfStyles.tHeadCell, { flex: CC_COLS.countQty, textAlign: 'center' }]}>
            Counted
          </Text>
          <Text
            style={[
              pdfStyles.tHeadCell,
              { flex: CC_COLS.notes, textAlign: isVarianceReport ? 'center' : 'left' },
            ]}
          >
            {isVarianceReport ? 'Variance' : 'Notes'}
          </Text>
        </View>
        {renderLines.length === 0 ? (
          <View style={pdfStyles.tRow}>
            <Text style={[pdfStyles.tCell, pdfStyles.muted, { flex: 1 }]}>
              No items in this cycle count.
            </Text>
          </View>
        ) : (
          blocks.map((block) => (
            <Fragment key={block.key}>
              {showGroupBlocks && block.name ? (
                <View
                  style={[pdfStyles.tRow, { backgroundColor: PDF_COLORS.bgSunk, minHeight: 20 }]}
                  wrap={false}
                >
                  <Text style={[pdfStyles.tCell, pdfStyles.bold, { flex: 1 }]}>
                    {breakOverwideWords(
                      block.name,
                      CC_ROW_INNER_PT,
                      CC_BODY_FONT_PT,
                      'Helvetica-Bold',
                    )}
                    {' · '}
                    {block.lines.length} {block.lines.length === 1 ? 'variant' : 'variants'}
                  </Text>
                </View>
              ) : null}

              {countSheetRowChunks(block.lines).map((chunk) => (
                <View key={chunk.start}>
                  {chunk.lines.map((l, j) => {
                    const i = chunk.start + j;
                    rowNumber += 1;
                    const counted = l.countedQuantity ?? null;
                    const variance = counted == null ? null : counted - l.expectedQuantity;
                    // The variant is WHAT THE COUNTER IS HOLDING. Printing the
                    // bare name for six sizes of one shoe is how the 10s end
                    // up in the 10.5 column.
                    const description = clampCellText(
                      l.variantLabel ? `${l.name} · ${l.variantLabel}` : l.name,
                      CC_DESCRIPTION_MAX_CHARS,
                    );
                    const sku = clampCellText(l.sku || '—', CC_SKU_MAX_CHARS);
                    const location = clampCellText(l.location ?? '—', CC_LOCATION_MAX_CHARS);
                    return (
                      <View
                        key={l.lineId ?? `${block.key}-${l.sku}-${i}`}
                        style={[pdfStyles.tRow, { minHeight: COUNT_SHEET_ROW_MIN_HEIGHT_PT }]}
                        // Kept whole across a page break (see
                        // CC_KEEP_ROW_TOGETHER_MAX_CHARS); a long description
                        // wraps inside the row, and only text past the cell
                        // caps above is cut.
                        wrap={
                          description.length + sku.length + location.length >
                          CC_KEEP_ROW_TOGETHER_MAX_CHARS
                        }
                      >
                        {/* Every cell takes ccCell(): its gutter keeps the
                            text short of the next column without moving any
                            column. A word too wide for its column is broken
                            onto lines that fit instead of running over the
                            next column; a SKU breaks after its own separators,
                            with no hyphen it does not have. */}
                        <Text style={[pdfStyles.tCell, pdfStyles.muted, ccCell(CC_COLS.num)]}>
                          {rowNumber}
                        </Text>
                        <Text style={[pdfStyles.tCell, pdfStyles.tCellMono, ccCell(CC_COLS.sku)]}>
                          {breakIdentifierLines(
                            sku,
                            ccTextWidthPt(CC_COLS.sku),
                            CC_SKU_FONT_PT,
                            'Courier',
                          )}
                        </Text>
                        <Text style={[pdfStyles.tCell, ccCell(CC_COLS.name)]}>
                          {breakOverwideWords(
                            description,
                            ccTextWidthPt(CC_COLS.name),
                            CC_BODY_FONT_PT,
                          )}
                        </Text>
                        <Text style={[pdfStyles.tCell, ccCell(CC_COLS.loc)]}>
                          {breakOverwideWords(
                            location,
                            ccTextWidthPt(CC_COLS.loc),
                            CC_BODY_FONT_PT,
                          )}
                        </Text>
                        <Text style={[pdfStyles.tCell, ccCell(CC_COLS.sysQty, 'center')]}>
                          {l.expectedQuantity}
                        </Text>
                        {isVarianceReport ? (
                          <Text style={[pdfStyles.tCell, ccCell(CC_COLS.countQty, 'center')]}>
                            {counted == null ? '—' : counted}
                          </Text>
                        ) : (
                          <View
                            style={{
                              ...ccCell(CC_COLS.countQty),
                              borderBottomWidth: 0.5,
                              borderBottomColor: PDF_COLORS.lineStrong,
                              borderBottomStyle: 'solid',
                              marginHorizontal: 2,
                            }}
                          />
                        )}
                        {isVarianceReport ? (
                          <Text style={[pdfStyles.tCell, ccCell(CC_COLS.notes, 'center')]}>
                            {variance == null
                              ? '—'
                              : variance === 0
                                ? '0'
                                : `${variance > 0 ? '+' : ''}${variance}`}
                          </Text>
                        ) : (
                          <View
                            style={{
                              ...ccCell(CC_COLS.notes),
                              borderBottomWidth: 0.5,
                              borderBottomColor: PDF_COLORS.lineStrong,
                              borderBottomStyle: 'solid',
                              marginHorizontal: 2,
                            }}
                          />
                        )}
                      </View>
                    );
                  })}
                </View>
              ))}

              {/* Per-group subtotal. DERIVED from the lines above it —
                      product groups own no quantity, so this number exists
                      only on this sheet. The unit is printed because a
                      subtotal of 41 means nothing until it says "pairs". */}
              {showGroupBlocks && block.name ? (
                <View style={[pdfStyles.tRow, { minHeight: 20 }]} wrap={false}>
                  <Text
                    style={[
                      pdfStyles.tCell,
                      pdfStyles.muted,
                      { flex: CC_COLS.num + CC_COLS.sku + CC_COLS.name + CC_COLS.loc },
                    ]}
                  >
                    Subtotal{continuing.has(block.key) ? ' (this part)' : ''}
                    {block.unit ? ` · ${block.unit}` : ''}
                  </Text>
                  <Text
                    style={[
                      pdfStyles.tCell,
                      pdfStyles.bold,
                      { flex: CC_COLS.sysQty, textAlign: 'center' },
                    ]}
                  >
                    {block.expectedSubtotal}
                  </Text>
                  <Text
                    style={[
                      pdfStyles.tCell,
                      pdfStyles.bold,
                      { flex: CC_COLS.countQty, textAlign: 'center' },
                    ]}
                  >
                    {block.countedSubtotal == null ? '' : block.countedSubtotal}
                  </Text>
                  <Text style={[pdfStyles.tCell, { flex: CC_COLS.notes }]}> </Text>
                </View>
              ) : null}
            </Fragment>
          ))
        )}

        {/* Sign-off block only on the printable count sheet — closed
            counts have already been signed off in-app. */}
        {!isVarianceReport && (
          <View
            style={{
              // 24 for the gap above the sign-off, plus the 14 the table's
              // section margin used to add (the section View is gone).
              marginTop: 38,
              flexDirection: 'row',
              gap: 24,
            }}
            wrap={false}
          >
            <Signature label="Counted by" />
            <Signature label="Date" />
            <Signature label="Approved by" />
          </View>
        )}
      </Page>
    </Document>
  );
}

function Signature({ label }: { label: string }) {
  return (
    <View style={{ flex: 1 }}>
      <View
        style={{
          height: 28,
          borderBottomWidth: 1,
          borderBottomColor: PDF_COLORS.ink2,
          borderBottomStyle: 'solid',
        }}
      />
      <Text style={[pdfStyles.small, pdfStyles.muted, { marginTop: 4 }]}>{label}</Text>
    </View>
  );
}
