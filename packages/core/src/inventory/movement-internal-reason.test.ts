import { describe, expect, it } from 'vitest';

import { isInternalMovementReason } from './movement-history';

describe('isInternalMovementReason', () => {
  it('is true for the codes the ledger writers use', () => {
    for (const r of ['bundle_distribution', 'bundle_assembly', 'no_stock', 'order_delivered', 'receipt_line']) {
      expect(isInternalMovementReason(r)).toBe(true);
    }
  });
  it('is true for any single snake_case code', () => {
    expect(isInternalMovementReason('some_new_code')).toBe(true);
  });
  it('is false for words a person wrote and for empty', () => {
    expect(isInternalMovementReason('Cracked in transit')).toBe(false);
    expect(isInternalMovementReason('Order pick (SO-000060)')).toBe(false);
    expect(isInternalMovementReason(null)).toBe(false);
  });
});
