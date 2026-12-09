/**
 * True when a service answered "your own warehouse access could not be read"
 * (B96): the retryable conflict InventoryService.get and adjustStock throw, with
 * details { reason: 'failed', retryable: true }. A page that reads the record
 * shows the access-check sentence for it, never "Page not found": the member
 * may well have access.
 */
export function isAccessCheckFailed(e: unknown): boolean {
  if (e === null || typeof e !== 'object') return false;
  const { code, details } = e as { code?: unknown; details?: unknown };
  if (code !== 'conflict' || details === null || typeof details !== 'object') return false;
  const d = details as { reason?: unknown; retryable?: unknown };
  return d.reason === 'failed' && d.retryable === true;
}
