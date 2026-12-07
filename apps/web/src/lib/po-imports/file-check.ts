import type { UploadKind } from '@/lib/upload-inspect';

/** The kinds a PO scan frame may be (PO_IMPORT_SCAN_MIME_TYPES; HEIF sniffs as HEIC). */
export const PO_SCAN_KINDS: readonly UploadKind[] = ['jpeg', 'png', 'webp', 'heic', 'pdf'];

/** Where an import's PDF header may sit: anywhere in its first kilobyte (MED-22's rule; the file is parsed, never served). */
export const PO_IMPORT_PDF_HEADER = 'in_first_kilobyte' as const;

/**
 * The kinds an import's stored file is checked as, by the import's source
 * type: what the parse reads it as (a scan's picture or PDF, a PDF, or CSV
 * text). One place, used by the parse (server/services/po-imports.ts) and by
 * the console's Release of a held import file (stage 6b), so a file is put
 * back only if it passes exactly the check the parse would run on it. Kept
 * apart from the import service so the console and the retention job do not
 * load that service to read three constants.
 */
export function poImportFileCheck(sourceType: string): {
  accept: readonly UploadKind[];
  pdfHeader: typeof PO_IMPORT_PDF_HEADER;
} {
  const accept =
    sourceType === 'scan'
      ? PO_SCAN_KINDS
      : sourceType === 'pdf'
        ? (['pdf'] as const)
        : (['text'] as const);
  return { accept, pdfHeader: PO_IMPORT_PDF_HEADER };
}
