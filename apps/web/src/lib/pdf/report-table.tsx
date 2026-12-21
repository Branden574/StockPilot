import { Document, Image, Page, Text, View, StyleSheet } from '@react-pdf/renderer';

import { BrandedHeader } from './branding';
import {
  fitColumnWidths,
  LETTER_LANDSCAPE_CONTENT_WIDTH_PT,
  REPORT_CELL_PADDING_PT,
  REPORT_IMAGE_COL_GAP_PT,
  REPORT_IMAGE_COL_WIDTH_PT,
} from './column-fit';
import { pdfStyles, PDF_COLORS } from './styles';

/**
 * Reusable report-table PDF renderer. All `/api/reports/[slug]/pdf`
 * routes feed their slug-specific data into this single component so
 * every report ends up with a consistent header, table style, and
 * pagination behavior.
 *
 * For per-item reports (inventory-valuation, reorder-forecast,
 * dead-stock, velocity-class, bundle-shortages, stock-movements'
 * top-movers section), each row can include a small thumbnail —
 * primary item image signed URL from ItemImagesService. Rows without
 * an image render an empty placeholder cell so column widths stay
 * consistent.
 *
 * Aggregate reports without item-level rows (supplier-scorecard,
 * shrinkage totals, bundle-activity) just omit the image column.
 */

export type ReportColumnAlign = 'left' | 'right' | 'center';

export interface ReportColumn {
  /** Key used to look up the cell value in each row. */
  key: string;
  /** Header label shown at the top of the column. */
  label: string;
  /** Default 'left'. Number columns should use 'right'. */
  align?: ReportColumnAlign;
  /** Relative weight. Decides how SURPLUS width is shared once every
   *  column's minWidth is satisfied. Default 1 for every unset column. */
  width?: number;
  /** Hard floor in POINTS. Without one, a low-weight column can be squeezed
   *  until its header overlaps its neighbour — which is exactly how the Books
   *  export shipped "ON HANDCATEGORY". Optional so the seven existing report
   *  sections keep their current behaviour untouched. */
  minWidth?: number;
  /** Ceiling in POINTS. A 3-digit quantity gains nothing from a 120pt box. */
  maxWidth?: number;
  /** Default true. False documents that the column carries an identifier
   *  (SKU, ISBN, barcode) that must never be broken across lines — enforced by
   *  giving it a minWidth wide enough for its worst case, since @react-pdf has
   *  no no-wrap flag. */
  wrap?: boolean;
}

export interface ReportRow {
  /** Map column.key → cell value. Numbers + strings render as text. */
  cells: Record<string, string | number | null | undefined>;
  /** Optional signed URL of the item's primary thumbnail. When set
   *  AND the section has imageColumn enabled, renders a 22pt-wide
   *  image cell on the LEFT of the row. */
  imageUrl?: string | null;
}

export interface ReportSection {
  /** Optional section title shown above the table. */
  title?: string;
  /** Optional one-line caption below the title. */
  caption?: string;
  /** Column definitions in left-to-right order. */
  columns: ReportColumn[];
  /** Data rows. */
  rows: ReportRow[];
  /** Show the image column? Default false. When true the renderer
   *  reserves a 22pt-wide cell at the LEFT for each row.imageUrl. */
  imageColumn?: boolean;
}

export interface ReportTablePdfProps {
  orgName: string;
  orgLogoUrl: string | null;
  /** Document title — e.g. "Inventory valuation". */
  title: string;
  /** Optional subtitle — e.g. "Last 30 days" / "as of 2026-05-18". */
  subtitle?: string;
  /** One or more sections. Most reports have one; stock-movements has two. */
  sections: ReportSection[];
  /** Footer note printed below the last section (e.g. row totals). */
  footerNote?: string;
  /** Inner row width in points. Defaults to the landscape-LETTER page this
   *  component renders (792 - 80 page padding - 8 row padding = 704). Exposed
   *  so a caller on a different page size can hand the allocator the truth. */
  contentWidthPt?: number;
  /** The organization's time zone, resolved (resolveOrgTimezone): the header
   *  date is printed in it (N73). */
  timeZone: string;
}

// ── Styles ───────────────────────────────────────────────────────────

const IMAGE_COL_WIDTH = REPORT_IMAGE_COL_WIDTH_PT;

/** reportStyles.headerCell font size, exported so the fit test measures the
 *  same number the renderer uses instead of a copy that can drift. */
export const REPORT_HEADER_FONT_SIZE_PT = 8;
/** reportStyles.headerCell letterSpacing, same reason. */
export const REPORT_HEADER_LETTER_SPACING_PT = 0.4;
/** reportStyles.cell font size (body/value text) — the definition moved to
 *  column-fit.ts (the browser-safe geometry seam) so pdf-layout.ts can
 *  measure identifier values at the exact renderer size without importing
 *  @react-pdf. Re-exported here so existing imports keep working. */
import { REPORT_BODY_FONT_SIZE_PT } from './column-fit';
export { REPORT_BODY_FONT_SIZE_PT };

const reportStyles = StyleSheet.create({
  // The gap above a section, on the section's first element (see SectionView).
  sectionLead: {
    marginTop: 12,
  },
  // The table's top rule, on the header row.
  tableTopRule: {
    borderTopWidth: 1,
    borderTopColor: PDF_COLORS.lineStrong,
    borderTopStyle: 'solid',
  },
  sectionTitle: {
    fontSize: 11,
    fontFamily: 'Helvetica-Bold',
    color: PDF_COLORS.ink,
    marginBottom: 2,
  },
  sectionCaption: {
    fontSize: 8.5,
    color: PDF_COLORS.ink3,
    marginBottom: 6,
  },
  headerRow: {
    flexDirection: 'row',
    backgroundColor: PDF_COLORS.bgSunk,
    borderBottomWidth: 1,
    borderBottomColor: PDF_COLORS.lineStrong,
    borderBottomStyle: 'solid',
    paddingVertical: 5,
    paddingHorizontal: 4,
  },
  headerCell: {
    fontSize: REPORT_HEADER_FONT_SIZE_PT,
    fontFamily: 'Helvetica-Bold',
    color: PDF_COLORS.ink3,
    textTransform: 'uppercase',
    letterSpacing: REPORT_HEADER_LETTER_SPACING_PT,
    // THE HEADER COLLISION FIX. The body `cell` style has carried
    // paddingHorizontal: 3 since day one; the header cell had none, so two
    // adjacent header labels rendered edge to edge and "ON HAND" + "CATEGORY"
    // printed as "ON HANDCATEGORY". Matching the body padding gives every
    // header a 6pt gutter from its neighbour AND keeps header text aligned
    // with the body text underneath it.
    paddingHorizontal: REPORT_CELL_PADDING_PT,
  },
  row: {
    flexDirection: 'row',
    borderBottomWidth: 0.5,
    borderBottomColor: PDF_COLORS.line,
    borderBottomStyle: 'solid',
    paddingVertical: 4,
    paddingHorizontal: 4,
    alignItems: 'center',
  },
  cell: {
    fontSize: REPORT_BODY_FONT_SIZE_PT,
    color: PDF_COLORS.ink,
    paddingHorizontal: REPORT_CELL_PADDING_PT,
  },
  cellRight: { textAlign: 'right' },
  cellCenter: { textAlign: 'center' },
  imageCell: {
    width: IMAGE_COL_WIDTH,
    marginRight: REPORT_IMAGE_COL_GAP_PT,
    flexShrink: 0,
  },
  thumb: {
    width: IMAGE_COL_WIDTH,
    height: IMAGE_COL_WIDTH,
    objectFit: 'cover',
    borderRadius: 2,
  },
  thumbPlaceholder: {
    width: IMAGE_COL_WIDTH,
    height: IMAGE_COL_WIDTH,
    backgroundColor: PDF_COLORS.bgSunk,
    borderRadius: 2,
    borderWidth: 0.5,
    borderColor: PDF_COLORS.line,
    borderStyle: 'solid',
  },
  footerNote: {
    marginTop: 8,
    fontSize: 8,
    color: PDF_COLORS.ink3,
    fontStyle: 'italic',
  },
});

// ── Helpers ──────────────────────────────────────────────────────────

function alignStyle(align: ReportColumnAlign | undefined) {
  // Return an empty object rather than null so the consumer can spread
  // / pass to the Style array without tripping @react-pdf/renderer's
  // typed style schema (which doesn't accept null).
  if (align === 'right') return reportStyles.cellRight;
  if (align === 'center') return reportStyles.cellCenter;
  return {};
}

function renderCellValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

/**
 * How many rows go in one chunk View, and why no View wraps the section.
 *
 * Under the page layout's pagination, react-pdf's paginator turns a column
 * into one unbreakable block when a child starts more than 0.001 pt above
 * where the one before it ends, and yoga's 32-bit positions drift by that much
 * once a parent is taller than 2^16 pt (65,536): the same trap as the cycle
 * count sheet's CC_ROWS_PER_CHUNK (N84). Measured here with the layout and the
 * section still wrapped in one View (the old structure, a table of 4,000 rows
 * with photos, 122,000 pt tall): the whole table landed on 3 pages, off the
 * paper, with only a console warning. The section's title, header and rows are
 * therefore direct children of the page (whose own tops are never checked),
 * and the rows are cut into chunks of 20 so that no View of rows is anywhere
 * near that height whatever the rows' heights (20 rows of 31 pt are about 620
 * pt; a chunk would need rows over 800 pt each to reach 16,384 pt, where a
 * float step is still under 0.001 pt). Rows keep their order and their page
 * breaks (a row is never split; a page may end between two rows of one chunk).
 */
export const REPORT_ROWS_PER_CHUNK = 20;

/** `rows` cut into runs of REPORT_ROWS_PER_CHUNK, each with its offset in `rows`. */
export function reportRowChunks<T>(
  rows: readonly T[],
  size: number = REPORT_ROWS_PER_CHUNK,
): { start: number; rows: readonly T[] }[] {
  const chunks: { start: number; rows: readonly T[] }[] = [];
  for (let start = 0; start < rows.length; start += size) {
    chunks.push({ start, rows: rows.slice(start, start + size) });
  }
  return chunks;
}

// ── Section ─────────────────────────────────────────────────────────

function SectionView({
  section,
  contentWidthPt,
}: {
  section: ReportSection;
  contentWidthPt: number;
}) {
  const showImages = !!section.imageColumn;
  // Explicit point widths, not flex ratios: yoga's ratio split has no floor, so
  // a low-weight column could be squeezed until its header overlapped the next
  // one. fitColumnWidths honours each column's minWidth and only shares the
  // surplus by weight. Columns with no minWidth (every existing report) get
  // exactly the proportional split they had before.
  const available =
    contentWidthPt - (showImages ? IMAGE_COL_WIDTH + REPORT_IMAGE_COL_GAP_PT : 0);
  const widths = fitColumnWidths(section.columns, available);

  // The section's first element carries the gap above the section (it used to
  // be the margin of a wrapper View; no View may wrap the rows, see
  // REPORT_ROWS_PER_CHUNK). The table's top rule rides on the header row.
  const lead = reportStyles.sectionLead;

  return (
    <>
      {section.title ? (
        <Text style={[reportStyles.sectionTitle, lead]}>{section.title}</Text>
      ) : null}
      {section.caption ? (
        <Text style={[reportStyles.sectionCaption, section.title ? {} : lead]}>
          {section.caption}
        </Text>
      ) : null}

      {/* Header row */}
      <View
        style={[
          reportStyles.headerRow,
          reportStyles.tableTopRule,
          section.title || section.caption ? {} : lead,
        ]}
      >
        {showImages ? <View style={reportStyles.imageCell} /> : null}
        {section.columns.map((col, i) => (
          <Text
            key={col.key}
            style={[
              reportStyles.headerCell,
              { width: widths[i] ?? 0, flexGrow: 0, flexShrink: 0 },
              alignStyle(col.align),
            ]}
          >
            {col.label}
          </Text>
        ))}
      </View>

      {/* Body rows */}
      {section.rows.length === 0 ? (
        <View style={reportStyles.row}>
          <Text style={[reportStyles.cell, { flex: 1, color: PDF_COLORS.ink4 }]}>
            No data for this period.
          </Text>
        </View>
      ) : (
        reportRowChunks(section.rows).map((chunk) => (
          <View key={chunk.start}>
            {chunk.rows.map((row, i) => (
              <View key={chunk.start + i} style={reportStyles.row} wrap={false}>
                {showImages ? (
                  <View style={reportStyles.imageCell}>
                    {row.imageUrl ? (
                      // eslint-disable-next-line jsx-a11y/alt-text
                      <Image src={row.imageUrl} style={reportStyles.thumb} />
                    ) : (
                      <View style={reportStyles.thumbPlaceholder} />
                    )}
                  </View>
                ) : null}
                {section.columns.map((col, c) => (
                  <Text
                    key={col.key}
                    style={[
                      reportStyles.cell,
                      { width: widths[c] ?? 0, flexGrow: 0, flexShrink: 0 },
                      alignStyle(col.align),
                    ]}
                  >
                    {renderCellValue(row.cells[col.key])}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        ))
      )}
    </>
  );
}

// ── Document ────────────────────────────────────────────────────────

export function ReportTablePdf({
  orgName,
  orgLogoUrl,
  title,
  subtitle,
  sections,
  footerNote,
  contentWidthPt = LETTER_LANDSCAPE_CONTENT_WIDTH_PT,
  timeZone,
}: ReportTablePdfProps) {
  return (
    <Document>
      <Page
        size="LETTER"
        style={pdfStyles.page}
        orientation="landscape"
        // A page layout puts the report on react-pdf's newer pagination, which
        // measures each row once. The default pagination lays every remaining
        // row out again for each new page, so its time grew with the square of
        // the rows (4,000 rows: about 100 s; with this, about 6 s). The layout
        // draws only the children: the report has no page footer.
        layout={({ children }) => <>{children}</>}
      >
        <BrandedHeader
          orgName={orgName}
          orgLogoUrl={orgLogoUrl}
          title={title}
          subtitle={subtitle}
          timeZone={timeZone}
        />
        {sections.map((section, idx) => (
          <SectionView key={idx} section={section} contentWidthPt={contentWidthPt} />
        ))}
        {footerNote ? <Text style={reportStyles.footerNote}>{footerNote}</Text> : null}
      </Page>
    </Document>
  );
}
