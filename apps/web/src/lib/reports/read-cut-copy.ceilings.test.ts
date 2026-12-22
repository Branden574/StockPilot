import { describe, expect, it } from 'vitest';

import {
  itemCostHistoryCutCopy,
  itemCostHistoryCutSubtitle,
  supplierScorecardCutCopy,
  supplierScorecardCutSubtitle,
} from './read-cut-copy';

/**
 * The sentences a report prints when its read stopped at a stated ceiling:
 * how many were counted, of how many (when that is known).
 */
describe('supplier scorecard cut sentences', () => {
  it('say nothing when nothing was cut', () => {
    expect(supplierScorecardCutCopy(null)).toBeNull();
    expect(supplierScorecardCutSubtitle(null)).toBeNull();
  });

  it('say how many of how many purchase orders were counted', () => {
    const cut = { counted: 50000, total: 61200 };
    expect(supplierScorecardCutCopy(cut)).toBe(
      'Only the most recent 50,000 of 61,200 purchase orders in this period are counted, so the purchase orders, spend and rates leave out the older ones. Choose a shorter period to count every purchase order.',
    );
    expect(supplierScorecardCutSubtitle(cut)).toBe('Incomplete: 50,000 of 61,200 purchase orders counted');
  });

  it('say there are more when the total is unknown', () => {
    const cut = { counted: 50000, total: null };
    expect(supplierScorecardCutCopy(cut)).toBe(
      'Only the most recent 50,000 purchase orders in this period are counted, and there are more, so the purchase orders, spend and rates leave out the older ones. Choose a shorter period to count every purchase order.',
    );
    expect(supplierScorecardCutSubtitle(cut)).toBe(
      'Incomplete: 50,000 purchase orders counted, and there are more',
    );
  });
});

describe('item cost history cut sentences', () => {
  it('say nothing when nothing was cut, or the read did not report a cut', () => {
    expect(itemCostHistoryCutCopy(null)).toBeNull();
    expect(itemCostHistoryCutCopy(undefined)).toBeNull();
    expect(itemCostHistoryCutCopy({ orderLines: null, receiptLines: null })).toBeNull();
    expect(itemCostHistoryCutSubtitle({ orderLines: null, receiptLines: null })).toBeNull();
  });

  it('name the purchase order lines that were cut', () => {
    const cut = { orderLines: { counted: 10000, total: 12345 }, receiptLines: null };
    expect(itemCostHistoryCutCopy(cut)).toBe(
      'Only 10,000 of 12,345 purchase order lines for this item are counted. The observations, last cost and average cost do not cover every line, and choosing dates does not bring the rest in.',
    );
    expect(itemCostHistoryCutSubtitle(cut)).toBe('Incomplete: 10,000 of 12,345 purchase order lines counted');
  });

  it('name the receipt lines that were cut, with an unknown total', () => {
    const cut = { orderLines: null, receiptLines: { counted: 10000, total: null } };
    expect(itemCostHistoryCutCopy(cut)).toBe(
      'Only 10,000 receipt lines for this item are counted, and there are more. The observations, last cost and average cost do not cover every line, and choosing dates does not bring the rest in.',
    );
    expect(itemCostHistoryCutSubtitle(cut)).toBe(
      'Incomplete: 10,000 receipt lines counted, and there are more',
    );
  });

  it('name both when both were cut', () => {
    const cut = {
      orderLines: { counted: 10000, total: 12345 },
      receiptLines: { counted: 10000, total: 10001 },
    };
    expect(itemCostHistoryCutCopy(cut)).toBe(
      'Only 10,000 of 12,345 purchase order lines for this item are counted. Only 10,000 of 10,001 receipt lines for this item are counted. The observations, last cost and average cost do not cover every line, and choosing dates does not bring the rest in.',
    );
    expect(itemCostHistoryCutSubtitle(cut)).toBe(
      'Incomplete: 10,000 of 12,345 purchase order lines counted; 10,000 of 10,001 receipt lines counted',
    );
  });
});
