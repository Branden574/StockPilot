/**
 * Archive on the phone's item screen: the web's archive, reached through
 * POST /api/v1/items/[id]/archive (InventoryService.bulkUpdate archive and its
 * stock guard; never a second archive path). The words are the web's
 * bulk-actions.tsx archive dialogs for one item, verbatim.
 */
export const ARCHIVE_COPY = {
  confirmTitle: 'Archive 1 item?',
  confirmMessage:
    'Archived items are hidden from the default view but keep their history. You can restore them later by switching the view to Archived.',
  confirmLabel: 'Archive',
  stockTitle: 'Archive with stock still on hand?',
  stockLabel: 'Archive anyway',
  busyLabel: 'Archiving…',
  failTitle: 'Could not archive',
} as const;

type Api = (path: string, opts?: { method?: 'POST'; body?: unknown }) => Promise<unknown>;

export function archiveItemRequest(api: Api, itemId: string, acknowledgeStock: boolean) {
  return api(
    `/api/v1/items/${itemId}/archive`,
    acknowledgeStock ? { method: 'POST', body: { acknowledgeStock: true } } : { method: 'POST' },
  );
}

/** The route answers the stock guard as 400 validation_error, with the service's sentence as the message. */
export function stockGuardRefused(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const { status, code } = e as { status?: unknown; code?: unknown };
  return status === 400 && code === 'validation_error';
}
