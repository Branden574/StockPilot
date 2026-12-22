import { describe, expect, it } from 'vitest';

import { itemCostHistoryCutCopy } from './read-cut-copy';

describe('itemCostHistoryCutCopy on the item page (no date picker)', () => {
  const cut = { orderLines: { counted: 10000, total: 12345 }, receiptLines: null };
  it('keeps the default sentence, with the date clause, byte for byte', () => {
    expect(itemCostHistoryCutCopy(cut)).toBe(
      'Only 10,000 of 12,345 purchase order lines for this item are counted. The observations, last cost and average cost do not cover every line, and choosing dates does not bring the rest in.',
    );
    expect(itemCostHistoryCutCopy(cut, {})).toBe(itemCostHistoryCutCopy(cut));
  });
  it('drops only the date clause when the surface has no date picker', () => {
    expect(itemCostHistoryCutCopy(cut, { datePicker: false })).toBe(
      'Only 10,000 of 12,345 purchase order lines for this item are counted. The observations, last cost and average cost do not cover every line.',
    );
  });
  it('is still null when nothing was cut', () => {
    expect(itemCostHistoryCutCopy(null, { datePicker: false })).toBeNull();
    expect(itemCostHistoryCutCopy({ orderLines: null, receiptLines: null }, { datePicker: false })).toBeNull();
  });
});
