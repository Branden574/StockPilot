/**
 * Scan to add on the phone storefront (F6-5). A scanned code goes to the
 * existing lookup route (/api/v1/items/lookup, the one the scanners use), and
 * the answer is checked against the storefront's own catalog: an item that is
 * orderable here goes into the cart (one per scan), anything else is said, and
 * nothing is changed. Pure; the screen is app/order/new/scan.tsx.
 */
export const SCAN_ADD_COPY = 'Scan to add';
export const SCAN_NOT_ORDERABLE_COPY = 'That item cannot be ordered here.';
export const SCAN_NO_MATCH_COPY = 'No item has that code.';

/** The same code seen again inside this window is the camera re-reading one label, not a second scan. */
export const SCAN_REPEAT_MS = 2500;

export function scanLookupPath(code: string): string {
  return `/api/v1/items/lookup?code=${encodeURIComponent(code)}`;
}

export interface ScanLookupMatch {
  id: string;
  name: string;
  barcode: string | null;
}

export type ScanAddPlan =
  | { kind: 'add'; itemId: string; name: string }
  | { kind: 'refused'; message: string };

export function scanAddPlan(matches: readonly ScanLookupMatch[], isOrderable: (itemId: string) => boolean): ScanAddPlan {
  if (matches.length === 0) return { kind: 'refused', message: SCAN_NO_MATCH_COPY };
  const hit = matches.find((m) => isOrderable(m.id));
  return hit
    ? { kind: 'add', itemId: hit.id, name: hit.name }
    : { kind: 'refused', message: SCAN_NOT_ORDERABLE_COPY };
}

export function shouldIgnoreRepeat(last: { code: string; at: number } | null, code: string, now: number): boolean {
  return last !== null && last.code === code && now - last.at < SCAN_REPEAT_MS;
}

/** The lookup answer's matches, or [] for anything else. */
export function lookupMatches(answer: unknown): ScanLookupMatch[] {
  const raw = (answer as { matches?: unknown } | null)?.matches;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((m): ScanLookupMatch[] => {
    const r = m as { id?: unknown; name?: unknown; barcode?: unknown };
    return typeof r.id === 'string' && typeof r.name === 'string'
      ? [{ id: r.id, name: r.name, barcode: typeof r.barcode === 'string' ? r.barcode : null }]
      : [];
  });
}

/**
 * What a failed lookup says: the server's own sentence for a request it refused
 * (a 4xx with words), and the app's existing "Please try again." for a server
 * error, a missing message or a network failure, never a raw code such as
 * "internal_error".
 */
export function scanFailureMessage(e: unknown): string {
  const r = e as { status?: unknown; message?: unknown } | null;
  const status = typeof r?.status === 'number' ? r.status : null;
  const message = typeof r?.message === 'string' ? r.message.trim() : '';
  return status !== null && status >= 400 && status < 500 && message ? message : 'Please try again.';
}
