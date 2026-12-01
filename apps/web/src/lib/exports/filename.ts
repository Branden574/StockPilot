/**
 * ONE descriptive, safe export filename (Brief section 22).
 *
 * Two other builders already exist and stay where they are: csvFilename() in
 * lib/csv.ts serves the legacy GET .csv routes, and the export route used to
 * inline its own `${slug}-${scope}-${date}.${ext}`. This replaces the inlined
 * one for the builder's downloads and is the only place preset names — the one
 * user-controlled component of the name — are sanitized.
 *
 * SECURITY: the result is interpolated into a Content-Disposition header. A
 * newline or a double quote there is a header-injection primitive, and a slash
 * is a path traversal in some download managers, so the sanitizer is an
 * allow-list of [a-z0-9-] rather than a deny-list.
 */

export function sanitizeFilenameSegment(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

export interface ExportFilenameInput {
  /** 'orders' joined for the order-history PDF export (2026-08-11); the
   *  legacy orders CSV keeps csvFilename() like the other GET .csv routes. */
  slug: 'books' | 'inventory' | 'orders';
  scope: 'selected' | 'filtered' | 'all';
  format: 'csv' | 'xlsx' | 'pdf';
  /** The chosen preset's name, when it is not the ad-hoc "Custom" one. */
  presetName?: string | null;
  /** Row count, used for the selected-scope name. */
  count?: number;
  now?: Date;
}

export function buildExportFilename(input: ExportFilenameInput): string {
  const date = (input.now ?? new Date()).toISOString().slice(0, 10);
  const preset = input.presetName ? sanitizeFilenameSegment(input.presetName) : '';

  if (preset) {
    // "Books with covers" -> books-with-covers-2026-08-03.xlsx. The preset
    // names already begin with Books / Inventory, so the slug is not repeated.
    return `${preset}-${date}.${input.format}`;
  }

  if (input.scope === 'selected' && typeof input.count === 'number' && input.count > 0) {
    const noun = input.count === 1 ? 'item' : 'items';
    return `${input.slug}-selected-${input.count}-${noun}-${date}.${input.format}`;
  }

  return `${input.slug}-${input.scope}-${date}.${input.format}`;
}

/**
 * Filesystem-safe fragment for person-entered text (a purchase order number, an
 * attachment's file name): only [a-zA-Z0-9._-] survive, any other run becomes
 * one underscore, and the result is capped at 120 characters. Never empty.
 */
export function safeFilenameFragment(name: string): string {
  return (name || 'file').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120) || 'file';
}

/** Longest real (UTF-8) name text, in characters, that a header may carry. */
const MAX_UTF8_NAME_CHARS = 100;

/**
 * A Content-Disposition value whose file name is built from person-entered
 * text. The header never receives that text raw: `filename` is an ASCII
 * fallback that went through the whitelist above (the fallback text stands in
 * when nothing alphanumeric is left), and `filename*` (RFC 5987 / 6266) carries
 * the real text percent-encoded, with control characters, quotes, backslashes,
 * semicolons and slashes removed, so every browser reads exactly one name.
 *
 * Result: `inline; filename="po-AB_1.pdf"; filename*=UTF-8''po-AB%201.pdf`.
 */
export function contentDispositionHeader(
  kind: 'inline' | 'attachment',
  prefix: string,
  text: string,
  suffix: string,
  fallback: string,
): string {
  let fragment = safeFilenameFragment(text);
  if (!/[A-Za-z0-9]/.test(fragment)) fragment = safeFilenameFragment(fallback);
  const ascii = `${prefix}${fragment}${suffix}`;

  // Drop lone surrogates (encodeURIComponent throws on them), control and
  // line-separator characters, and the characters that delimit a header value
  // or a path.
  const real = Array.from(
    text
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029"\\;/]+/g, '_'),
  )
    .slice(0, MAX_UTF8_NAME_CHARS)
    .join('')
    .trim();
  if (!/[\p{L}\p{N}]/u.test(real)) return `${kind}; filename="${ascii}"`;

  const encoded = encodeURIComponent(`${prefix}${real}${suffix}`).replace(
    /['()*!]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
