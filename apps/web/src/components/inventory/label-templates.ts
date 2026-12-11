// Plain (NON-'use client') module: label sizes + the ?template= validator.
// Lives outside label-sheet.tsx ('use client') on purpose — the labels page is
// a Server Component and calls parseTemplate() during render. Every export of a
// 'use client' module becomes a client REFERENCE, so a function exported from
// there cannot be invoked on the server (it throws "An error occurred in the
// Server Components render"). Keeping this data + validator here lets both the
// server page and the client sheet import it.

export type Template =
  | 'small'
  | 'medium'
  | 'large'
  | 'thermal-40x30'
  | 'thermal-50x30'
  | 'thermal-50x80';

export type LabelFormat = 'barcode' | 'qr';

export interface TemplateDef {
  label: string;
  /** 'sheet' = grid of labels on US-Letter (Avery). 'thermal' = roll printer
   *  (Phomemo M110/M120/M200-class): ONE label per page, @page size = the
   *  label size, zero margins, page-break after every label. */
  kind: 'sheet' | 'thermal';
  widthIn: number;
  heightIn: number;
  perRow: number;
  /** Rows on one sheet (sheets only; a roll is one label per page). */
  rowsPerPage: number;
  /** Space between two labels across the sheet and down it (Avery's pitch minus the label size). */
  columnGapIn: number;
  rowGapIn: number;
  /** Where the first label starts: from the top of the sheet (the page margin) and from its left edge. */
  topIn: number;
  sideIn: number;
  /** CSS @page size. Sheets print on letter; thermal pages ARE the label. */
  pageSize: string;
}

const MM_PER_IN = 25.4;

export const TEMPLATES: Record<Template, TemplateDef> = {
  // The three sheets below are Avery's published templates (avery.com/templates/5160, /5163, /5164): top margin 0.5 in,
  // side margin and pitch as listed. Pinned in label-templates.avery.test.ts. Not checked on real stock.
  // Avery 5160 / Avery J8160 — 30 labels per US Letter sheet (3 x 10); across 2.75 in, down 1 in.
  small: { label: 'Small (Avery 5160 · 1" × 2 ⅝")', kind: 'sheet', widthIn: 2.625, heightIn: 1, perRow: 3, rowsPerPage: 10, columnGapIn: 0.125, rowGapIn: 0, topIn: 0.5, sideIn: 0.1875, pageSize: 'letter' },
  // Avery 5163 — 10 labels per US Letter sheet (2 x 5); across 4.188 in, down 2 in.
  medium: { label: 'Medium (Avery 5163 · 2" × 4")', kind: 'sheet', widthIn: 4, heightIn: 2, perRow: 2, rowsPerPage: 5, columnGapIn: 0.188, rowGapIn: 0, topIn: 0.5, sideIn: 0.156, pageSize: 'letter' },
  // Avery 5164 — 6 labels per US Letter sheet (2 x 3); across 4.188 in, down 3.333 in.
  large: { label: 'Large (Avery 5164 · 3 ⅓" × 4")', kind: 'sheet', widthIn: 4, heightIn: 3.333, perRow: 2, rowsPerPage: 3, columnGapIn: 0.188, rowGapIn: 0, topIn: 0.5, sideIn: 0.156, pageSize: 'letter' },
  // Thermal roll stocks (Phomemo M110/M120/M200/M220 and similar). Sizes are
  // the common die-cut label stocks; pick the one matching the loaded roll.
  'thermal-40x30': { label: 'Thermal roll · 40 × 30 mm (Phomemo)', kind: 'thermal', widthIn: 40 / MM_PER_IN, heightIn: 30 / MM_PER_IN, perRow: 1, rowsPerPage: 1, columnGapIn: 0, rowGapIn: 0, topIn: 0, sideIn: 0, pageSize: '40mm 30mm' },
  'thermal-50x30': { label: 'Thermal roll · 50 × 30 mm (Phomemo)', kind: 'thermal', widthIn: 50 / MM_PER_IN, heightIn: 30 / MM_PER_IN, perRow: 1, rowsPerPage: 1, columnGapIn: 0, rowGapIn: 0, topIn: 0, sideIn: 0, pageSize: '50mm 30mm' },
  'thermal-50x80': { label: 'Thermal roll · 50 × 80 mm (Phomemo large)', kind: 'thermal', widthIn: 50 / MM_PER_IN, heightIn: 80 / MM_PER_IN, perRow: 1, rowsPerPage: 1, columnGapIn: 0, rowGapIn: 0, topIn: 0, sideIn: 0, pageSize: '50mm 80mm' },
};

/** Server-safe template validation for the ?template= URL param. */
export function parseTemplate(raw: string | undefined): Template {
  return raw && raw in TEMPLATES ? (raw as Template) : 'medium';
}
