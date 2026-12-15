'use client';

import type { ExportPreviewResponse } from '@/lib/download-export';
import {
  fieldHeading,
  getExportField,
  type InventoryExportField,
} from '@/lib/exports/field-registry';
import { exportLimitNote } from '@/lib/exports/export-limits';
import { cn } from '@/lib/utils';

import type { ExportBuilderState } from './export-builder-state';

/**
 * Live preview (Brief section 19) and export readiness (section 20).
 *
 * The sample rows come from ONE preview request per scope/filter change; every
 * field toggle and every reorder re-renders from that same sample through the
 * registry, so configuring an export costs no further round trips.
 *
 * The image cell shows a neutral labelled placeholder rather than a picture:
 * the preview endpoint deliberately signs nothing, so there is no URL to draw
 * and none can leak into the DOM.
 */

const EM_DASH = '—';

/**
 * The preview's alignment must come from the SAME registry field the PDF layout
 * reads (`pdf-layout.ts` passes `f.align` straight through). Before this, every
 * preview cell rendered flush-left while the PDF right-aligned the numeric
 * columns — so the preview could never match the generated file for any numeric
 * column, and a user tuning column order had no way to see what they would get.
 *
 * Deriving both from `field.align` means a future alignment change lands in one
 * place and cannot silently desync the two again.
 */
function alignClass(align: InventoryExportField['align']): string {
  return align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left';
}

export interface ExportBuilderPreviewProps {
  state: ExportBuilderState;
  itemTypeKind: 'book' | 'other';
  /** null while the sample loads, and when it failed (see `failed`). */
  preview: ExportPreviewResponse | null;
  /** The preview request failed. Without this a failure read as loading for
   *  ever. It never blocks the export. */
  failed?: boolean;
  /** The sample was refused for good (B68: no permission to export, or the
   *  session ended): the sentence to show in its place. Try again cannot
   *  help, so none is offered. It never blocks the export either. */
  refusal?: string | null;
  /** Asks for the sample again after a failure. */
  onRetry?: () => void;
  rowCount: number | null;
  /** What the export covers; the limit sentence for a selection differs. */
  scope?: 'selected' | 'filtered' | 'all';
}

export function ExportBuilderPreview({
  state,
  itemTypeKind,
  preview,
  failed = false,
  refusal = null,
  onRetry,
  rowCount,
  scope = 'filtered',
}: ExportBuilderPreviewProps) {
  const fields = state.fieldKeys
    .map((key) => getExportField(key))
    .filter((f): f is InventoryExportField => Boolean(f));
  const headingFor = (field: InventoryExportField) =>
    fieldHeading(field, { format: state.format, itemType: itemTypeKind });

  const noun = itemTypeKind === 'book' ? 'books' : 'items';
  const limitNote = preview
    ? exportLimitNote({ format: state.format, scope, total: preview.total, noun })
    : null;
  const showCoverReadiness = state.fieldKeys.includes('image');

  return (
    <div className="flex flex-col gap-3">
      <div className="border-border overflow-x-auto rounded-lg border">
        {preview === null && refusal ? (
          <p role="status" className="p-3 text-[13px] text-[var(--ed-ink-2)]">
            {refusal}
          </p>
        ) : preview === null && failed ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
            <p role="status" className="text-[13px] text-[var(--ed-ink-2)]">
              Could not load a sample of this export. You can still export the file.
            </p>
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="text-muted-foreground hover:text-foreground focus-visible:ring-ring text-[13px] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2"
              >
                Try again
              </button>
            ) : null}
          </div>
        ) : preview === null ? (
          <p className="text-muted-foreground p-3 text-[13px]">Loading a sample of this export…</p>
        ) : (
          <table aria-label="Export preview" className="w-full text-[12.5px]">
            <thead>
              <tr className="bg-sunk">
                {fields.map((field) => (
                  <th
                    key={field.key}
                    scope="col"
                    className={cn(
                      'text-muted-foreground whitespace-nowrap px-2 py-1.5 text-[11px] font-medium uppercase tracking-[0.06em]',
                      alignClass(field.align),
                    )}
                  >
                    {headingFor(field)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {preview.sampleRows.slice(0, 5).map((row) => (
                <tr key={row.id} className="border-border border-t">
                  {fields.map((field) => {
                    if (field.key === 'image') {
                      return (
                        <td
                          key={field.key}
                          className={cn('text-muted-foreground px-2 py-1', alignClass(field.align))}
                        >
                          {headingFor(field) === 'Image URL' ? 'Image URL' : 'Image'}
                        </td>
                      );
                    }
                    const value = field.value(row);
                    return (
                      <td key={field.key} className={cn('px-2 py-1', alignClass(field.align))}>
                        {value === null || value === undefined || value === ''
                          ? EM_DASH
                          : String(value)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {preview ? (
        <div
          role="group"
          aria-label="Export readiness"
          className="border-border text-muted-foreground rounded-lg border p-2.5 text-[13px]"
        >
          <p>
            {preview.readiness.withIsbn} of {preview.readiness.rows} {noun} have an ISBN
            {preview.readiness.missingIsbn > 0
              ? ` · ${preview.readiness.missingIsbn} missing ISBN`
              : ''}
          </p>
          {showCoverReadiness ? (
            preview.readiness.withImage === null ? (
              // The count failed. Saying "0 have a cover" would be a wrong
              // answer; the export itself still resolves images on its own.
              <p>Image check unavailable. Covers are still looked up when the file is built.</p>
            ) : (
              <p>
                {preview.readiness.withImage} of {preview.readiness.rows} have a cover
                {(preview.readiness.missingImage ?? 0) > 0
                  ? ` · ${preview.readiness.missingImage} missing cover`
                  : ''}
              </p>
            )
          ) : null}
          {/* Never a blocker: a missing cover or ISBN is a data gap, not an
              export error, and the file prints a placeholder either way. */}
          <p className="text-muted-foreground mt-1 text-[12px]">
            Missing values are left blank in the file. They never stop an export.
          </p>
          {preview.readiness.rows < preview.total ? (
            <p className="text-muted-foreground mt-1 text-[12px]">
              The counts above are for the first {preview.readiness.rows.toLocaleString('en-US')} of{' '}
              {preview.total.toLocaleString('en-US')} {noun}.
            </p>
          ) : null}
          {limitNote ? <p className="mt-1">{limitNote}</p> : null}
        </div>
      ) : null}

      {rowCount !== null && preview === null ? (
        <p className="text-muted-foreground text-[12.5px]">
          {rowCount} {noun} on screen.
        </p>
      ) : null}
    </div>
  );
}
