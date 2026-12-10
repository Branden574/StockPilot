import { Document, Image, Page, StyleSheet, Text, View } from '@react-pdf/renderer';

import type { EmbeddedImage } from '@/lib/exports/export-images';
import { fieldHeading, type InventoryExportField } from '@/lib/exports/field-registry';
import type { ExportPdfLayout } from '@/lib/exports/pdf-layout';
import type { InventoryExportSourceRow } from '@/lib/exports/source-row';

import { BrandedHeader } from './branding';
import {
  REPORT_BODY_FONT_SIZE_PT,
  REPORT_CELL_PADDING_PT,
  REPORT_IMAGE_COL_GAP_PT,
  REPORT_PAGE_PADDING_PT,
} from './column-fit';
import { breakIdentifierLines } from './identifier-lines';
import { pdfStyles, PDF_COLORS } from './styles';

/**
 * The inventory / books EXPORT document.
 *
 * Why this is not report-table.tsx: that component is shared by seven live
 * report sections (/api/reports/[slug]/pdf), and everything this document needs
 * — variable page size and orientation, rows that grow with an image, repeated
 * headers, page numbers, a catalog card layout — would be a behaviour change
 * for all of them. This is a second DOCUMENT, not a second export pipeline: the
 * route, the row builder, the field registry and the column-fitting primitive
 * are all shared.
 */

export const EXPORT_PDF_EM_DASH = '—';

/**
 * Points kept free when an identifier is broken to its box. A catalog card's
 * width is a rounded percentage (a third of the row is 33.3333%), so a line
 * measured to the exact box could come out a hair too wide, and textkit would
 * break it again, with the hyphen it inserts.
 */
const FIT_SLACK_PT = 0.5;

/**
 * What react-pdf's `<Image>` receives: BYTES, never a URL. The route fetches
 * every thumbnail itself (fetchExportImageBytes: retry, backoff, shared rate
 * gate, deadline, WebP decode) so react-pdf never issues its own un-retried
 * fetch against the rate-limited transform endpoint — the 2026-08-18 blank
 * cell defect. `format` follows @react-pdf/types SourceDataBuffer: 'jpg', not
 * 'jpeg'.
 */
export type InventoryExportPdfImageSrc = { data: Buffer; format: 'png' | 'jpg' };

export interface InventoryExportPdfRow {
  /** Column key to already-formatted string. Never null, never undefined. */
  cells: Record<string, string>;
  imageSrc: InventoryExportPdfImageSrc | null;
}

export interface InventoryExportCatalogOptions {
  columns: 1 | 2 | 3;
  /** Fields rendered as label/value lines inside each card, in order. */
  fields: readonly InventoryExportField[];
  itemTypeKind: 'book' | 'other';
}

export interface InventoryExportPdfProps {
  orgName: string;
  orgLogoUrl: string | null;
  title: string;
  subtitle: string;
  layout: ExportPdfLayout;
  rows: InventoryExportPdfRow[];
  repeatHeaders: boolean;
  pageNumbers: boolean;
  footerNote?: string;
  /** Set for the book catalog layout; null for the table layout. */
  catalog?: InventoryExportCatalogOptions | null;
  /** The organization's time zone, resolved (resolveOrgTimezone): the header
   *  date is printed in it (N73). */
  timeZone: string;
}

const styles = StyleSheet.create({
  table: {
    borderTopWidth: 1,
    borderTopColor: PDF_COLORS.lineStrong,
    borderTopStyle: 'solid',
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
    fontSize: 8,
    fontFamily: 'Helvetica-Bold',
    color: PDF_COLORS.ink3,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    // The gutter. Without it two header labels render edge to edge — the
    // "ON HANDCATEGORY" defect.
    paddingHorizontal: REPORT_CELL_PADDING_PT,
  },
  row: {
    flexDirection: 'row',
    borderBottomWidth: 0.5,
    borderBottomColor: PDF_COLORS.line,
    borderBottomStyle: 'solid',
    paddingHorizontal: 4,
    alignItems: 'center',
  },
  cell: {
    fontSize: 8.5,
    color: PDF_COLORS.ink,
    paddingHorizontal: REPORT_CELL_PADDING_PT,
  },
  /** Identifier cells: their width is value-derived (pdf-layout sizes the
   *  column to the widest real value, capped). A value past the cap is broken
   *  onto lines that fit (breakIdentifierLines), and this clip is the
   *  last-resort net behind that — @react-pdf never clips Text overflow on
   *  its own, which is how a long SKU used to paint across the neighbouring
   *  column's em dash. */
  cellClip: {
    overflow: 'hidden',
  },
  cellRight: { textAlign: 'right' },
  cellCenter: { textAlign: 'center' },
  imageCell: {
    marginRight: REPORT_IMAGE_COL_GAP_PT,
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumb: {
    // contain, NOT cover: a book cover is portrait and cropping it to a square
    // cuts the title off. Aspect ratio is preserved inside the box.
    objectFit: 'contain',
    borderRadius: 2,
  },
  thumbPlaceholder: {
    backgroundColor: PDF_COLORS.bgSunk,
    borderRadius: 2,
    borderWidth: 0.5,
    borderColor: PDF_COLORS.line,
    borderStyle: 'solid',
  },
  emptyState: {
    fontSize: 9,
    color: PDF_COLORS.ink4,
    paddingVertical: 12,
  },
  footerNote: {
    marginTop: 8,
    fontSize: 8,
    color: PDF_COLORS.ink3,
    fontStyle: 'italic',
  },
  pageNumber: {
    position: 'absolute',
    bottom: 24,
    left: 40,
    right: 40,
    textAlign: 'center',
    fontSize: 8,
    color: PDF_COLORS.ink4,
  },
});

function alignStyle(align: 'left' | 'right' | 'center') {
  if (align === 'right') return styles.cellRight;
  if (align === 'center') return styles.cellCenter;
  return {};
}

/**
 * Format one source row into the strings the document prints.
 *
 * Blank -> em dash. A real 0 or false prints as itself: the export must not
 * turn "zero on hand" into "unknown".
 */
export function buildExportPdfRows(
  rows: readonly InventoryExportSourceRow[],
  // Unused today — cell formatting doesn't yet consult column width/wrap —
  // but part of the interface contract Task 10/13 build against (a future
  // per-column wrap decision would read it). Prefixed per this repo's
  // no-unused-vars convention (packages/config/eslint-preset.js) rather than
  // dropped from the signature.
  _layout: ExportPdfLayout,
  fields: readonly InventoryExportField[],
  opts: {
    showImages: boolean;
    /** itemId to fetched bytes. A row with no entry renders the placeholder. */
    images?: ReadonlyMap<string, EmbeddedImage>;
  },
): InventoryExportPdfRow[] {
  const columnFields = fields.filter((f) => f.key !== 'image');
  return rows.map((row) => {
    const cells: Record<string, string> = {};
    for (const field of columnFields) {
      const value = field.value(row);
      cells[field.key] =
        value === null || value === undefined || value === '' ? EXPORT_PDF_EM_DASH : String(value);
    }
    return {
      cells,
      imageSrc: opts.showImages ? toPdfImageSrc(opts.images?.get(row.id)) : null,
    };
  });
}

/** Fetched bytes -> react-pdf buffer source. Never a URL. */
export function toPdfImageSrc(image: EmbeddedImage | undefined): InventoryExportPdfImageSrc | null {
  if (!image || image.data.byteLength === 0) return null;
  return {
    data: Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength),
    format: image.extension === 'jpeg' ? 'jpg' : 'png',
  };
}

function TableHeader({ layout, fixed }: { layout: ExportPdfLayout; fixed: boolean }) {
  return (
    <View style={styles.headerRow} fixed={fixed}>
      {layout.imageColumnWidthPt > 0 ? (
        <View style={[styles.imageCell, { width: layout.imageColumnWidthPt }]} />
      ) : null}
      {layout.columns.map((col) => (
        <Text
          key={col.key}
          style={[
            styles.headerCell,
            { width: col.widthPt, flexGrow: 0, flexShrink: 0 },
            alignStyle(col.align),
          ]}
        >
          {col.label}
        </Text>
      ))}
    </View>
  );
}

function TableBody({ layout, rows }: { layout: ExportPdfLayout; rows: InventoryExportPdfRow[] }) {
  if (rows.length === 0) {
    return <Text style={styles.emptyState}>No items matched this export.</Text>;
  }
  return (
    <>
      {rows.map((row, idx) => (
        <View
          key={idx}
          // wrap={false} keeps a row whole: a cover image split across a page
          // break renders as two half-images.
          wrap={false}
          data-row
          style={[
            styles.row,
            { minHeight: layout.rowHeightPt, paddingVertical: layout.rowPaddingPt },
          ]}
        >
          {layout.imageColumnWidthPt > 0 ? (
            <View
              style={[
                styles.imageCell,
                { width: layout.imageColumnWidthPt, height: layout.imageBoxPt.heightPt },
              ]}
            >
              {row.imageSrc ? (
                // eslint-disable-next-line jsx-a11y/alt-text
                <Image
                  src={row.imageSrc}
                  style={[
                    styles.thumb,
                    { width: layout.imageBoxPt.widthPt, height: layout.imageBoxPt.heightPt },
                  ]}
                />
              ) : (
                <View
                  data-placeholder
                  style={[
                    styles.thumbPlaceholder,
                    { width: layout.imageBoxPt.widthPt, height: layout.imageBoxPt.heightPt },
                  ]}
                />
              )}
            </View>
          ) : null}
          {layout.columns.map((col) =>
            col.clip ? (
              <View
                key={col.key}
                data-clip
                style={[styles.cellClip, { width: col.widthPt, flexGrow: 0, flexShrink: 0 }]}
              >
                <Text style={[styles.cell, { width: col.widthPt }, alignStyle(col.align)]}>
                  {breakIdentifierLines(
                    row.cells[col.key] ?? EXPORT_PDF_EM_DASH,
                    col.widthPt - REPORT_CELL_PADDING_PT * 2 - FIT_SLACK_PT,
                    REPORT_BODY_FONT_SIZE_PT,
                  )}
                </Text>
              </View>
            ) : (
              <Text
                key={col.key}
                style={[
                  styles.cell,
                  { width: col.widthPt, flexGrow: 0, flexShrink: 0 },
                  alignStyle(col.align),
                ]}
              >
                {row.cells[col.key] ?? EXPORT_PDF_EM_DASH}
              </Text>
            ),
          )}
        </View>
      ))}
    </>
  );
}

/** Card geometry per catalog column count. */
export const CATALOG_CARD_MIN_HEIGHT_PT: Record<1 | 2 | 3, number> = {
  1: 132,
  2: 116,
  3: 96,
};

/**
 * Cover box per catalog column count. Portrait proportions (3:4) because a book
 * cover is taller than it is wide; objectFit contain keeps a square or
 * landscape cover undistorted inside the same box.
 */
export const CATALOG_COVER_PT: Record<1 | 2 | 3, { widthPt: number; heightPt: number }> = {
  1: { widthPt: 84, heightPt: 112 },
  2: { widthPt: 66, heightPt: 88 },
  3: { widthPt: 50, heightPt: 68 },
};

/**
 * The card's horizontal geometry in points. catalogStyles and
 * catalogValueWidthPt read the same numbers, so the width a SKU is broken to
 * is the width react-pdf gives its value.
 */
const CATALOG_CARD_GAP_PT = 4;
const CATALOG_CARD_BORDER_PT = 0.5;
const CATALOG_CARD_PADDING_PT = 6;
const CATALOG_COVER_GAP_PT = 6;
const CATALOG_LABEL_WIDTH_PT = 54;
const CATALOG_VALUE_FONT_SIZE_PT = 8.5;

/**
 * The width of a card's value column, for `columns` cards across a page
 * `pageWidthPt` wide: the card's share of the row, less its gap, border and
 * padding, the cover, the gap after it, and the label.
 */
export function catalogValueWidthPt(pageWidthPt: number, columns: 1 | 2 | 3): number {
  const cardShare = (pageWidthPt - REPORT_PAGE_PADDING_PT * 2) / columns;
  return (
    cardShare -
    2 * (CATALOG_CARD_GAP_PT + CATALOG_CARD_BORDER_PT + CATALOG_CARD_PADDING_PT) -
    CATALOG_COVER_PT[columns].widthPt -
    CATALOG_COVER_GAP_PT -
    CATALOG_LABEL_WIDTH_PT
  );
}

/*
 * Every width in a card comes from the page, never from the text in it. Two
 * @react-pdf/layout 5.2 behaviours make that necessary:
 *
 * - A Text keeps the lines from its first measure (`measureText`: `if
 *   (!node.lines)`). A box sized from its content is first measured at the
 *   full width on offer, before the row shrinks it, so a long title or value
 *   kept lines that wide and ran past the card, into the next one. With
 *   flexBasis 0 the body and the value take their width from the space left,
 *   and their first measure is at the width they print at.
 * - flexShrink: 0 is read as 1 (`setFlexShrink`: `value || 1`), so that
 *   oversized body squeezed the cover's box by about 11pt and the text printed
 *   over the cover, and the label column narrowed with it. Nothing pushes on
 *   them now; minWidth, which react-pdf does honour, keeps them whole if
 *   anything ever does.
 */
const catalogStyles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 8,
  },
  cardOuter: {
    padding: CATALOG_CARD_GAP_PT,
  },
  card: {
    flexDirection: 'row',
    borderWidth: CATALOG_CARD_BORDER_PT,
    borderColor: PDF_COLORS.line,
    borderStyle: 'solid',
    borderRadius: 3,
    padding: CATALOG_CARD_PADDING_PT,
  },
  cardBody: {
    flexGrow: 1,
    flexBasis: 0,
    paddingLeft: CATALOG_COVER_GAP_PT,
  },
  cardTitle: {
    fontSize: 9.5,
    fontFamily: 'Helvetica-Bold',
    color: PDF_COLORS.ink,
    marginBottom: 3,
  },
  cardLine: {
    flexDirection: 'row',
    marginTop: 1.5,
  },
  cardLabel: {
    fontSize: 7,
    fontFamily: 'Helvetica-Bold',
    color: PDF_COLORS.ink4,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
    width: CATALOG_LABEL_WIDTH_PT,
    minWidth: CATALOG_LABEL_WIDTH_PT,
  },
  cardValue: {
    fontSize: CATALOG_VALUE_FONT_SIZE_PT,
    color: PDF_COLORS.ink2,
    flexGrow: 1,
    flexBasis: 0,
  },
});

/**
 * Book catalog layout (Brief section 12): a card per book with a large cover
 * and the identity fields beside it. Cards never split across a page.
 *
 * The card's first line is the title (the `name` field), rendered large; every
 * other selected field prints as a labelled line, so the same field selection
 * drives the table AND the catalog with no second configuration.
 */
function CatalogBody({
  layout,
  rows,
  catalog,
}: {
  layout: ExportPdfLayout;
  rows: InventoryExportPdfRow[];
  catalog: InventoryExportCatalogOptions;
}) {
  if (rows.length === 0) {
    return <Text style={styles.emptyState}>No items matched this export.</Text>;
  }
  const cover = CATALOG_COVER_PT[catalog.columns];
  const cardWidth = `${(100 / catalog.columns).toFixed(4)}%`;
  const detailFields = catalog.fields.filter((f) => f.key !== 'image' && f.key !== 'name');
  const identifierWidthPt = catalogValueWidthPt(layout.pageWidthPt, catalog.columns) - FIT_SLACK_PT;

  return (
    <View style={catalogStyles.grid}>
      {rows.map((row, idx) => (
        <View
          key={idx}
          wrap={false}
          data-card
          style={[catalogStyles.cardOuter, { width: cardWidth }]}
        >
          <View
            style={[catalogStyles.card, { minHeight: CATALOG_CARD_MIN_HEIGHT_PT[catalog.columns] }]}
          >
            <View style={{ width: cover.widthPt, minWidth: cover.widthPt }}>
              {row.imageSrc ? (
                // eslint-disable-next-line jsx-a11y/alt-text
                <Image
                  src={row.imageSrc}
                  style={[styles.thumb, { width: cover.widthPt, height: cover.heightPt }]}
                />
              ) : (
                <View
                  data-placeholder
                  style={[
                    styles.thumbPlaceholder,
                    { width: cover.widthPt, height: cover.heightPt },
                  ]}
                />
              )}
            </View>
            <View style={catalogStyles.cardBody}>
              <Text style={catalogStyles.cardTitle}>{row.cells.name ?? EXPORT_PDF_EM_DASH}</Text>
              {detailFields.map((field) => (
                <View key={field.key} style={catalogStyles.cardLine}>
                  <Text style={catalogStyles.cardLabel}>
                    {fieldHeading(field, { format: 'pdf', itemType: catalog.itemTypeKind })}
                  </Text>
                  <Text style={catalogStyles.cardValue}>
                    {field.identifier
                      ? breakIdentifierLines(
                          row.cells[field.key] ?? EXPORT_PDF_EM_DASH,
                          identifierWidthPt,
                          CATALOG_VALUE_FONT_SIZE_PT,
                        )
                      : (row.cells[field.key] ?? EXPORT_PDF_EM_DASH)}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

export function InventoryExportPdf({
  orgName,
  orgLogoUrl,
  title,
  subtitle,
  layout,
  rows,
  repeatHeaders,
  pageNumbers,
  footerNote,
  catalog,
  timeZone,
}: InventoryExportPdfProps) {
  return (
    <Document>
      <Page
        // An explicit {width, height} rather than size="LETTER" + orientation:
        // the layout engine already resolved both, and passing the resolved
        // numbers means the geometry the fit test asserted is the geometry
        // react-pdf lays out.
        size={{ width: layout.pageWidthPt, height: layout.pageHeightPt }}
        style={pdfStyles.page}
      >
        <BrandedHeader
          orgName={orgName}
          orgLogoUrl={orgLogoUrl}
          title={title}
          subtitle={subtitle}
          timeZone={timeZone}
        />
        {catalog ? (
          // Called directly rather than used as `<CatalogBody .../>` JSX: no
          // actual React renderer runs in this repo's element-tree unit
          // tests (inventory-export-pdf.test.tsx walks the plain object
          // graph react-pdf would otherwise reconcile), so a JSX-tag usage
          // would leave CatalogBody's own View/Text output behind an opaque,
          // un-walked component reference. Calling it produces the identical
          // tree react-pdf renders either way — these are plain presentational
          // functions with no hooks or component identity to preserve.
          CatalogBody({ layout, rows, catalog })
        ) : (
          <View style={styles.table}>
            {TableHeader({ layout, fixed: repeatHeaders })}
            {TableBody({ layout, rows })}
          </View>
        )}
        {footerNote ? <Text style={styles.footerNote}>{footerNote}</Text> : null}
        {pageNumbers ? (
          <Text
            style={styles.pageNumber}
            fixed
            render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
          />
        ) : null}
      </Page>
    </Document>
  );
}
