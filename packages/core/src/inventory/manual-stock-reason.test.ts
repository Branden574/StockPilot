import { describe, expect, it } from 'vitest';

import {
  checkManualStockReason,
  composeManualStockReason,
  describeOpenPurchaseOrder,
  everyOpenPurchaseOrderAcknowledged,
  MANUAL_MOVEMENT_DIRECTION,
  MANUAL_MOVEMENT_TYPE_ADD_ONLY_COPY,
  MANUAL_MOVEMENT_TYPE_REMOVE_ONLY_COPY,
  MANUAL_MOVEMENT_TYPES,
  MANUAL_STOCK_QUANTITY_MIN,
  MANUAL_STOCK_QUANTITY_TOO_SMALL_COPY,
  MANUAL_STOCK_REASON_ADD_ONLY_COPY,
  MANUAL_STOCK_REASON_CODE_MAX,
  MANUAL_STOCK_REASON_DETAILS_MAX,
  MANUAL_STOCK_REASON_OTHER_COPY,
  MANUAL_STOCK_REASON_REMOVE_ONLY_COPY,
  MANUAL_STOCK_REASON_REQUIRED_COPY,
  MANUAL_STOCK_REASON_TOO_LONG_COPY,
  MANUAL_STOCK_REASONS,
  manualAdjustStockSchema,
  manualStockReasonsFor,
  OPEN_PURCHASE_ORDER_WARNING,
  OPEN_PURCHASE_ORDER_WARNING_MAX,
  openPurchaseOrderWarningMessage,
  purchaseOrderIdsShown,
  readOpenPurchaseOrderWarning,
} from './manual-stock-reason';

const ITEM = '11111111-1111-4111-8111-111111111111';

describe('the reason list', () => {
  it('offers the add reasons for an add and the removal reasons for a removal', () => {
    expect(manualStockReasonsFor('add').map((r) => r.label)).toEqual([
      'Delivery received without a purchase order',
      'Found during a count',
      'Correction of an earlier entry',
      'Other',
    ]);
    expect(manualStockReasonsFor('remove').map((r) => r.label)).toEqual([
      'Damaged or lost',
      'Correction of an earlier entry',
      'Other',
    ]);
  });

  it('offers a Return its own five reasons, in place of the stock-in reasons', () => {
    expect(manualStockReasonsFor('add', 'return').map((r) => r.label)).toEqual([
      'Returned by a customer',
      'Returned from an event',
      'Returned from a rental',
      'Correction of an earlier entry',
      'Other',
    ]);
  });

  it('never offers the return reasons to any other type of change or to a phone that names none', () => {
    for (const type of [undefined, 'add', 'adjust', 'correction']) {
      const labels = manualStockReasonsFor('add', type).map((r) => r.label);
      expect(labels).toEqual([
        'Delivery received without a purchase order',
        'Found during a count',
        'Correction of an earlier entry',
        'Other',
      ]);
    }
  });

  it('accepts a Return with a return reason and refuses a return reason on any other type', () => {
    for (const code of ['returned_by_customer', 'returned_from_event', 'returned_from_rental']) {
      expect(
        checkManualStockReason({ quantityChange: 2, movementType: 'return', reasonCode: code }),
      ).toMatchObject({ ok: true });
      for (const movementType of [undefined, 'add', 'adjust', 'correction']) {
        expect(
          checkManualStockReason({ quantityChange: 2, movementType, reasonCode: code }),
        ).toEqual({
          ok: false,
          message: MANUAL_STOCK_REASON_REQUIRED_COPY,
        });
      }
      expect(checkManualStockReason({ quantityChange: 2, reasonCode: code }).ok).toBe(false);
    }
    expect(
      checkManualStockReason({
        quantityChange: 2,
        movementType: 'return',
        reasonCode: 'returned_by_customer',
      }),
    ).toMatchObject({ reason: 'Returned by a customer' });
    expect(
      manualAdjustStockSchema.safeParse({
        itemId: ITEM,
        quantityChange: 2,
        movementType: 'return',
        reasonCode: 'returned_from_event',
      }).success,
    ).toBe(true);
  });

  it('every stored text fits the 500 characters the reason column has always been held to', () => {
    const longest = Math.max(...MANUAL_STOCK_REASONS.map((r) => r.label.length));
    expect(longest + 2 + MANUAL_STOCK_REASON_DETAILS_MAX).toBeLessThanOrEqual(500);
  });

  it('never calls the recorded quantity "the book" and uses no emoji', () => {
    for (const r of MANUAL_STOCK_REASONS) {
      expect(r.label).not.toMatch(/\bbook\b/i);
      expect(r.label).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});

describe('checkManualStockReason', () => {
  it('stores the label alone, or the label and the details', () => {
    expect(
      checkManualStockReason({ quantityChange: 4, reasonCode: 'delivery_without_po' }),
    ).toEqual({
      ok: true,
      code: 'delivery_without_po',
      details: null,
      reason: 'Delivery received without a purchase order',
    });
    expect(
      checkManualStockReason({
        quantityChange: -2,
        reasonCode: 'damaged_or_lost',
        reasonText: '  Water leak ',
      }),
    ).toMatchObject({ ok: true, details: 'Water leak', reason: 'Damaged or lost: Water leak' });
    expect(composeManualStockReason('other', 'Sample for a teacher')).toBe(
      'Other: Sample for a teacher',
    );
  });

  it('refuses a missing or unknown reason with one sentence', () => {
    for (const reasonCode of [undefined, null, '', 'shrinkage', 3]) {
      expect(checkManualStockReason({ quantityChange: 1, reasonCode })).toEqual({
        ok: false,
        message: MANUAL_STOCK_REASON_REQUIRED_COPY,
      });
    }
  });

  it('Other needs at least five characters of details, counted after trimming', () => {
    expect(checkManualStockReason({ quantityChange: 1, reasonCode: 'other' })).toEqual({
      ok: false,
      message: MANUAL_STOCK_REASON_OTHER_COPY,
    });
    expect(
      checkManualStockReason({ quantityChange: 1, reasonCode: 'other', reasonText: '  abcd   ' }),
    ).toEqual({
      ok: false,
      message: MANUAL_STOCK_REASON_OTHER_COPY,
    });
    expect(
      checkManualStockReason({ quantityChange: 1, reasonCode: 'other', reasonText: 'abcde' }),
    ).toMatchObject({
      ok: true,
      reason: 'Other: abcde',
    });
  });

  it('refuses a reason offered only for the other direction', () => {
    expect(
      checkManualStockReason({ quantityChange: -1, reasonCode: 'delivery_without_po' }),
    ).toEqual({
      ok: false,
      message: MANUAL_STOCK_REASON_ADD_ONLY_COPY,
    });
    expect(checkManualStockReason({ quantityChange: 3, reasonCode: 'damaged_or_lost' })).toEqual({
      ok: false,
      message: MANUAL_STOCK_REASON_REMOVE_ONLY_COPY,
    });
  });

  it('refuses details over the limit', () => {
    expect(
      checkManualStockReason({
        quantityChange: 1,
        reasonCode: 'correction',
        reasonText: 'x'.repeat(MANUAL_STOCK_REASON_DETAILS_MAX + 1),
      }),
    ).toEqual({ ok: false, message: MANUAL_STOCK_REASON_TOO_LONG_COPY });
  });

  it('refuses a type of change that goes the other way from the quantity', () => {
    // An "in" type with a minus.
    for (const movementType of ['add', 'return']) {
      expect(
        checkManualStockReason({ quantityChange: -3, movementType, reasonCode: 'correction' }),
      ).toEqual({ ok: false, message: MANUAL_MOVEMENT_TYPE_ADD_ONLY_COPY, field: 'movementType' });
    }
    // An "out" type with a plus.
    for (const movementType of ['remove', 'damage', 'loss']) {
      expect(
        checkManualStockReason({ quantityChange: 5, movementType, reasonCode: 'correction' }),
      ).toEqual({
        ok: false,
        message: MANUAL_MOVEMENT_TYPE_REMOVE_ONLY_COPY,
        field: 'movementType',
      });
    }
  });

  it('accepts each type going its own way, and the neutral types either way', () => {
    for (const [movementType, quantityChange] of [
      ['add', 2],
      ['return', 2],
      ['remove', -2],
      ['damage', -2],
      ['loss', -2],
      ['adjust', 2],
      ['adjust', -2],
      ['correction', 2],
      ['correction', -2],
    ] as const) {
      expect(
        checkManualStockReason({ quantityChange, movementType, reasonCode: 'correction' }).ok,
      ).toBe(true);
    }
    // Every by-hand type is placed, and only these two go either way.
    expect(Object.keys(MANUAL_MOVEMENT_DIRECTION).sort()).toEqual(
      [...MANUAL_MOVEMENT_TYPES].sort(),
    );
    expect(
      MANUAL_MOVEMENT_TYPES.filter((t) => MANUAL_MOVEMENT_DIRECTION[t] === null).sort(),
    ).toEqual(['adjust', 'correction']);
  });

  it('without a type of change (the phone sheet) only the reason is asked about', () => {
    expect(checkManualStockReason({ quantityChange: -1, reasonCode: 'correction' }).ok).toBe(true);
    expect(
      checkManualStockReason({
        quantityChange: -1,
        movementType: 'receive_po',
        reasonCode: 'correction',
      }).ok,
    ).toBe(true);
  });

  it('the type-of-change sentences are plain, with no emoji and no "book"', () => {
    for (const copy of [
      MANUAL_MOVEMENT_TYPE_ADD_ONLY_COPY,
      MANUAL_MOVEMENT_TYPE_REMOVE_ONLY_COPY,
    ]) {
      expect(copy).toMatch(/^That type of change is for stock being (added|removed)\. /);
      expect(copy).not.toMatch(/\bbook\b/i);
      expect(copy).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});

describe('manualAdjustStockSchema (the web action)', () => {
  const base = { itemId: ITEM, quantityChange: 3, movementType: 'add' as const };

  it('accepts a change with a reason', () => {
    expect(
      manualAdjustStockSchema.safeParse({ ...base, reasonCode: 'found_in_count' }).success,
    ).toBe(true);
  });

  it('refuses a change with no reason, with the sentence the dialog shows', () => {
    const r = manualAdjustStockSchema.safeParse(base);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe(MANUAL_STOCK_REASON_REQUIRED_COPY);
  });

  it('refuses a zero change and the kinds only other flows write', () => {
    expect(
      manualAdjustStockSchema.safeParse({
        ...base,
        quantityChange: 0,
        reasonCode: 'other',
        reasonText: 'abcdef',
      }).success,
    ).toBe(false);
    for (const movementType of ['receive_po', 'transfer', 'initial']) {
      expect(
        manualAdjustStockSchema.safeParse({ ...base, movementType, reasonCode: 'found_in_count' })
          .success,
      ).toBe(false);
    }
  });

  it('caps the reason code at 64 characters, as the phone route does, before the list is asked', () => {
    const r = manualAdjustStockSchema.safeParse({
      ...base,
      reasonCode: 'x'.repeat(MANUAL_STOCK_REASON_CODE_MAX + 1),
    });
    expect(MANUAL_STOCK_REASON_CODE_MAX).toBe(64);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]).toMatchObject({
      code: 'too_big',
      maximum: 64,
      path: ['reasonCode'],
      message: MANUAL_STOCK_REASON_REQUIRED_COPY,
    });
  });

  it('refuses a change too small to record (it would be stored as 0), with a plain sentence', () => {
    for (const quantityChange of [1e-9, 5e-324, 0.00009, -0.00005, -1e-12]) {
      const r = manualAdjustStockSchema.safeParse({
        ...base,
        quantityChange,
        movementType: quantityChange > 0 ? 'add' : 'remove',
        reasonCode: 'correction',
      });
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]).toMatchObject({
        message: MANUAL_STOCK_QUANTITY_TOO_SMALL_COPY,
        path: ['quantityChange'],
      });
    }
    expect(MANUAL_STOCK_QUANTITY_TOO_SMALL_COPY).toBe('Enter a quantity of at least 0.0001.');
    for (const quantityChange of [MANUAL_STOCK_QUANTITY_MIN, -MANUAL_STOCK_QUANTITY_MIN, 0.5]) {
      expect(
        manualAdjustStockSchema.safeParse({
          ...base,
          quantityChange,
          movementType: 'correction',
          reasonCode: 'correction',
        }).success,
      ).toBe(true);
    }
    // Zero keeps its own sentence.
    expect(
      manualAdjustStockSchema.safeParse({ ...base, quantityChange: 0, reasonCode: 'correction' })
        .error?.issues[0]?.message,
    ).toBe('Enter a quantity other than 0.');
  });

  it('refuses a type of change that contradicts the sign, on the type field', () => {
    const r = manualAdjustStockSchema.safeParse({
      ...base,
      quantityChange: 5,
      movementType: 'damage',
      reasonCode: 'delivery_without_po',
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]).toMatchObject({
      message: MANUAL_MOVEMENT_TYPE_REMOVE_ONLY_COPY,
      path: ['movementType'],
    });
    const back = manualAdjustStockSchema.safeParse({
      ...base,
      quantityChange: -2,
      movementType: 'add',
      reasonCode: 'correction',
    });
    expect(back.error?.issues[0]?.message).toBe(MANUAL_MOVEMENT_TYPE_ADD_ONLY_COPY);
  });
});

describe('the open purchase order warning', () => {
  const one = {
    id: 'po-1',
    poNumber: 'PO-1001',
    supplierName: 'Sample Supply Co',
    quantityExpected: 12,
  };

  it('names the orders and says what to do', () => {
    expect(openPurchaseOrderWarningMessage([one])).toBe(
      'This item is on an open purchase order (PO-1001). If this stock came in on that order, receive it on ' +
        'the purchase order instead, so it is not counted twice. To add it by hand anyway, make the change ' +
        'again from the item.',
    );
    expect(
      openPurchaseOrderWarningMessage([one, { ...one, id: 'po-2', poNumber: 'PO-1002' }]),
    ).toContain(
      'on open purchase orders (PO-1001, PO-1002). If this stock came in on one of them,',
    );
  });

  it('describes one order, leaving out an unknown supplier', () => {
    expect(describeOpenPurchaseOrder(one)).toBe('PO-1001 · Sample Supply Co · 12 still expected');
    expect(describeOpenPurchaseOrder({ ...one, supplierName: null, quantityExpected: 2.5 })).toBe(
      'PO-1001 · 2.5 still expected',
    );
  });

  it('reads the warning only from the shape the server sends', () => {
    expect(
      readOpenPurchaseOrderWarning({
        reason: OPEN_PURCHASE_ORDER_WARNING,
        purchaseOrders: [one],
        canReceive: true,
      }),
    ).toEqual({ purchaseOrders: [one], canReceive: true });
    expect(readOpenPurchaseOrderWarning({ reason: 'other', purchaseOrders: [one] })).toBeNull();
    expect(
      readOpenPurchaseOrderWarning({ reason: OPEN_PURCHASE_ORDER_WARNING, purchaseOrders: [] }),
    ).toBeNull();
    expect(readOpenPurchaseOrderWarning(null)).toBeNull();
    expect(
      readOpenPurchaseOrderWarning({
        reason: OPEN_PURCHASE_ORDER_WARNING,
        purchaseOrders: [
          { id: 3 },
          { id: 'po-9', poNumber: 'PO-9', supplierName: ' ', quantityExpected: 'x' },
        ],
      }),
    ).toEqual({
      purchaseOrders: [{ id: 'po-9', poNumber: 'PO-9', supplierName: null, quantityExpected: 0 }],
      canReceive: false,
    });
  });
});

describe('the acknowledgement is the list that was shown', () => {
  const PO1 = 'aaaaaaaa-0000-4000-8000-000000001001';
  const PO2 = 'aaaaaaaa-0000-4000-8000-000000001002';
  const order = (id: string, poNumber: string) => ({
    id,
    poNumber,
    supplierName: null,
    quantityExpected: 1,
  });
  const base = { itemId: ITEM, quantityChange: 3, movementType: 'add' as const };

  it('sends back the ids of the orders the warning showed, and nothing without a warning', () => {
    expect(purchaseOrderIdsShown(null)).toEqual([]);
    expect(
      purchaseOrderIdsShown({
        purchaseOrders: [order(PO1, 'PO-1001'), order(PO2, 'PO-1002')],
        canReceive: false,
      }),
    ).toEqual([PO1, PO2]);
    const many = Array.from({ length: 7 }, (_, i) => order(`po-${i}`, `PO-${i}`));
    expect(purchaseOrderIdsShown({ purchaseOrders: many, canReceive: true })).toHaveLength(
      OPEN_PURCHASE_ORDER_WARNING_MAX,
    );
  });

  it('is acknowledged only when every order found now was among those shown', () => {
    const found = [order(PO1, 'PO-1001'), order(PO2, 'PO-1002')];
    expect(everyOpenPurchaseOrderAcknowledged(found, [PO1, PO2])).toBe(true);
    expect(everyOpenPurchaseOrderAcknowledged(found, [PO2.toUpperCase(), PO1])).toBe(true);
    // Shown and since closed: unused.
    expect(everyOpenPurchaseOrderAcknowledged([found[1]!], [PO1, PO2])).toBe(true);
    // An order not shown, no list, or an empty one: not acknowledged.
    expect(everyOpenPurchaseOrderAcknowledged(found, [PO1])).toBe(false);
    expect(everyOpenPurchaseOrderAcknowledged(found, undefined)).toBe(false);
    expect(everyOpenPurchaseOrderAcknowledged(found, null)).toBe(false);
    expect(everyOpenPurchaseOrderAcknowledged(found, [])).toBe(false);
  });

  it("the web request carries at most one warning's ids, each a uuid, and no bare yes", () => {
    const ok = manualAdjustStockSchema.safeParse({
      ...base,
      reasonCode: 'found_in_count',
      acknowledgedPurchaseOrderIds: [PO1, PO2],
    });
    expect(ok.success && ok.data.acknowledgedPurchaseOrderIds).toEqual([PO1, PO2]);
    for (const acknowledgedPurchaseOrderIds of [
      ['po-1'],
      Array.from({ length: OPEN_PURCHASE_ORDER_WARNING_MAX + 1 }, () => PO1),
      true,
    ]) {
      expect(
        manualAdjustStockSchema.safeParse({
          ...base,
          reasonCode: 'found_in_count',
          acknowledgedPurchaseOrderIds,
        }).success,
      ).toBe(false);
    }
    const bare = manualAdjustStockSchema.safeParse({
      ...base,
      reasonCode: 'found_in_count',
      acknowledgeOpenPo: true,
    });
    expect(bare.success).toBe(true);
    expect(bare.data).not.toHaveProperty('acknowledgeOpenPo');
    expect(bare.data?.acknowledgedPurchaseOrderIds).toBeUndefined();
  });
});
