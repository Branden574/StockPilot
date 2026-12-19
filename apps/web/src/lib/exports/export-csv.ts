import { csvRow, toCsv } from '@/lib/csv';

import { fieldHeading, type InventoryExportField } from './field-registry';
import type { InventoryExportSourceRow } from './source-row';

/**
 * Field-driven CSV (Brief section 15).
 *
 * Quoting and formula-injection escaping are NOT reimplemented here: toCsv in
 * lib/csv.ts already applies escapeForSpreadsheet then RFC-4180 quoting, and
 * that is the one place those rules live. This module only decides WHICH
 * columns exist, in what order, and under what heading.
 *
 * No UTF-8 BOM. The brief allows one only after verifying current consumers,
 * and every CSV this product has ever emitted is BOM-less — adding one would
 * change what every existing importer reads.
 */
export interface InventoryCsvInput {
  fields: readonly InventoryExportField[];
  rows: readonly InventoryExportSourceRow[];
  itemTypeKind: 'book' | 'other';
  /** e.g. '# truncated at 10000 rows of 41230'. Appended as a final line. */
  truncatedNote?: string;
}

/** The column headings of a field-driven CSV, in field order. */
export function inventoryCsvHeadings(
  fields: readonly InventoryExportField[],
  itemTypeKind: 'book' | 'other',
): string[] {
  return fields.map((field) => fieldHeading(field, { format: 'csv', itemType: itemTypeKind }));
}

function inventoryCsvRecord(
  fields: readonly InventoryExportField[],
  headings: readonly string[],
  row: InventoryExportSourceRow,
): Record<string, string | number> {
  const record: Record<string, string | number> = {};
  fields.forEach((field, index) => {
    const value = field.value(row);
    // '' rather than null/undefined: toCsv would render either as an empty
    // cell anyway, but keeping the type narrow means no path can ever emit
    // the literal text "undefined".
    record[headings[index]!] = value === null || value === undefined ? '' : value;
  });
  return record;
}

/** One data line of a field-driven CSV: every cell through the formula guard
 *  and RFC 4180 quoting (csvRow), exactly as toInventoryCsv writes it. */
export function inventoryCsvRowLine(
  fields: readonly InventoryExportField[],
  headings: readonly string[],
  row: InventoryExportSourceRow,
): string {
  return csvRow([...headings], inventoryCsvRecord(fields, headings, row));
}

export function toInventoryCsv(input: InventoryCsvInput): string {
  const headings = inventoryCsvHeadings(input.fields, input.itemTypeKind);
  const rows = input.rows.map((row) => inventoryCsvRecord(input.fields, headings, row));

  const body = toCsv(headings, rows);
  return input.truncatedNote ? `${body}\n${input.truncatedNote}` : body;
}
