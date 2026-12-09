import { describe, expect, it, vi } from 'vitest';

import { ARCHIVE_COPY, archiveItemRequest, stockGuardRefused } from './item-archive-action';

describe('the phone item Archive', () => {
  it('reads the web archive words', () => {
    expect(ARCHIVE_COPY.confirmTitle).toBe('Archive 1 item?');
    expect(ARCHIVE_COPY.confirmMessage).toBe(
      'Archived items are hidden from the default view but keep their history. You can restore them later by switching the view to Archived.',
    );
    expect(ARCHIVE_COPY.confirmLabel).toBe('Archive');
    expect(ARCHIVE_COPY.stockTitle).toBe('Archive with stock still on hand?');
    expect(ARCHIVE_COPY.stockLabel).toBe('Archive anyway');
  });

  it('posts to the archive route, with the acknowledgement only when asked', async () => {
    const api = vi.fn(async () => ({ ok: true }));
    await archiveItemRequest(api as never, 'item-1', false);
    expect(api).toHaveBeenCalledWith('/api/v1/items/item-1/archive', { method: 'POST' });
    await archiveItemRequest(api as never, 'item-1', true);
    expect(api).toHaveBeenLastCalledWith('/api/v1/items/item-1/archive', {
      method: 'POST',
      body: { acknowledgeStock: true },
    });
  });

  it('knows the stock guard answer (a 400 validation_error), and nothing else', () => {
    expect(stockGuardRefused({ status: 400, code: 'validation_error' })).toBe(true);
    expect(stockGuardRefused({ status: 403, code: 'forbidden' })).toBe(false);
    expect(stockGuardRefused(new Error('x'))).toBe(false);
    expect(stockGuardRefused(null)).toBe(false);
  });
});
