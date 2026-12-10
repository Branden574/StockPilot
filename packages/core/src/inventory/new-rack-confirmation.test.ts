import { describe, expect, it } from 'vitest';

import {
  bulkCreateSizedVariantsSchema,
  createItemSchema,
  updateItemSchema,
} from '../schemas/inventory';
import { duplicateItemSchema } from '../schemas/duplicate-item';
import type { Permission } from '../constants/permissions';
import {
  bodyAnswersNewRack,
  NEW_RACK_REQUIRES_CONFIRMATION,
  newRackBlockerFor,
  newRackConfirmationDetail,
  parseNewRackConfirmationDetail,
} from './new-rack-confirmation';

/** Warehouse A's racks, as the phone guard's own test has them (create-rack-check.test.ts). */
const WAREHOUSE_A = ['17-B', '18-B', '20-A', '22-A', '35', '35-A', '36-A'];

describe('newRackConfirmationDetail', () => {
  it('words the 2026-09-24 incident exactly as the phone does, near-matches first', () => {
    const detail = newRackConfirmationDetail({
      label: '1-B',
      warehouseName: 'Warehouse A',
      quantity: 130,
      existingLabels: WAREHOUSE_A,
    });
    expect(detail).toEqual({
      reason: NEW_RACK_REQUIRES_CONFIRMATION,
      label: '1-B',
      title: 'Create new rack 1-B?',
      message:
        '1-B does not exist in Warehouse A yet. Continuing creates it and moves 130 units into it. Did you mean 17-B or 18-B?',
      suggestions: ['17-B', '18-B'],
      canCreateRack: true,
    });
  });

  it('for a member whose yes cannot put the stock on the rack, says what saving does and marks it', () => {
    const detail = newRackConfirmationDetail({
      label: '1-B',
      warehouseName: 'Warehouse A',
      quantity: 130,
      existingLabels: WAREHOUSE_A,
      blockedBy: 'create_rack',
    });
    expect(detail).toEqual({
      reason: NEW_RACK_REQUIRES_CONFIRMATION,
      label: '1-B',
      title: 'Rack 1-B does not exist',
      message:
        '1-B does not exist in Warehouse A yet, and creating a rack needs the Manage locations permission. Saving does not put the 130 units on a rack. Did you mean 17-B or 18-B?',
      suggestions: ['17-B', '18-B'],
      canCreateRack: false,
    });
  });

  it('says "1 unit", and leaves the warehouse out when its name is unknown', () => {
    const detail = newRackConfirmationDetail({
      label: '77-A',
      warehouseName: null,
      quantity: 1,
      existingLabels: [],
    });
    expect(detail?.message).toBe(
      '77-A does not exist yet. Continuing creates it and moves 1 unit into it.',
    );
    expect(detail?.suggestions).toEqual([]);
  });

  it('asks nothing when the rack is among the labels after all (case and spaces do not matter)', () => {
    expect(
      newRackConfirmationDetail({
        label: '17-b ',
        warehouseName: 'Warehouse A',
        quantity: 5,
        existingLabels: WAREHOUSE_A,
      }),
    ).toBeNull();
  });
});

describe('parseNewRackConfirmationDetail', () => {
  const detail = newRackConfirmationDetail({
    label: '1-B',
    warehouseName: 'Warehouse A',
    quantity: 130,
    existingLabels: WAREHOUSE_A,
  })!;

  it('reads back what the server sends, including over JSON', () => {
    expect(parseNewRackConfirmationDetail(detail)).toEqual(detail);
    expect(parseNewRackConfirmationDetail(JSON.parse(JSON.stringify(detail)))).toEqual(detail);
  });

  it('refuses anything that is not exactly the refusal, so no empty question can open', () => {
    expect(parseNewRackConfirmationDetail(null)).toBeNull();
    expect(parseNewRackConfirmationDetail('NEW_RACK_REQUIRES_CONFIRMATION')).toBeNull();
    expect(
      parseNewRackConfirmationDetail({
        ...detail,
        reason: 'BOOK_CRATE_CHANGE_REQUIRES_CONFIRMATION',
      }),
    ).toBeNull();
    expect(parseNewRackConfirmationDetail({ ...detail, title: '' })).toBeNull();
    expect(parseNewRackConfirmationDetail({ ...detail, message: undefined })).toBeNull();
    expect(parseNewRackConfirmationDetail({ ...detail, label: 42 })).toBeNull();
  });

  it('reads whether the yes creates the rack, and only an explicit false says it does not', () => {
    const blocked = newRackConfirmationDetail({
      label: '1-B',
      warehouseName: 'Warehouse A',
      quantity: 130,
      existingLabels: WAREHOUSE_A,
      blockedBy: 'move_stock',
    })!;
    expect(parseNewRackConfirmationDetail(JSON.parse(JSON.stringify(blocked)))).toEqual(blocked);
    expect(parseNewRackConfirmationDetail(blocked)?.canCreateRack).toBe(false);
    // A payload without the flag, or with anything but false, keeps the words
    // "Create rack and save" were written for: the yes creates the rack.
    const { canCreateRack: _omitted, ...withoutFlag } = detail;
    expect(parseNewRackConfirmationDetail(withoutFlag)?.canCreateRack).toBe(true);
    expect(parseNewRackConfirmationDetail({ ...detail, canCreateRack: 'no' })?.canCreateRack).toBe(
      true,
    );
  });

  it('keeps only real suggestions', () => {
    expect(
      parseNewRackConfirmationDetail({ ...detail, suggestions: ['17-B', '', 7, null] })
        ?.suggestions,
    ).toEqual(['17-B']);
    expect(parseNewRackConfirmationDetail({ ...detail, suggestions: 'x' })?.suggestions).toEqual(
      [],
    );
  });
});

describe('newRackBlockerFor (what a yes can do, by the permissions the create checks)', () => {
  const set = (...p: Permission[]) => new Set<Permission>(p);

  it('owners, admins and managers can create the rack and move the stock onto it', () => {
    expect(newRackBlockerFor({ role: 'owner' })).toBeNull();
    expect(newRackBlockerFor({ role: 'admin' })).toBeNull();
    expect(newRackBlockerFor({ role: 'manager' })).toBeNull();
  });

  it('the Staff preset cannot create racks (no Manage locations)', () => {
    expect(newRackBlockerFor({ role: 'staff' })).toBe('create_rack');
    expect(newRackBlockerFor({ role: 'viewer' })).toBe('create_rack');
  });

  it('reads the effective permissions when the context carries them', () => {
    // Staff granted Manage locations.
    expect(
      newRackBlockerFor({ role: 'staff', permissions: set('locations:manage', 'stock:transfer') }),
    ).toBeNull();
    // A manager whose Manage locations was revoked.
    expect(newRackBlockerFor({ role: 'manager', permissions: set('stock:transfer') })).toBe(
      'create_rack',
    );
    // A manager whose Transfer stock was revoked: the rack could be created,
    // but the stock could not be moved onto it.
    expect(newRackBlockerFor({ role: 'manager', permissions: set('locations:manage') })).toBe(
      'move_stock',
    );
    expect(newRackBlockerFor({ role: 'staff', permissions: set('items:create') })).toBe(
      'create_rack',
    );
  });
});

describe('bodyAnswersNewRack (the key, not its value, says the client can be asked)', () => {
  it('a body without the key is a client from before the question', () => {
    expect(bodyAnswersNewRack({ name: 'Spiral notebook', binLocation: '1-B' })).toBe(false);
    expect(bodyAnswersNewRack(null)).toBe(false);
    expect(bodyAnswersNewRack('confirmNewRack')).toBe(false);
    expect(bodyAnswersNewRack([{ confirmNewRack: true }])).toBe(false);
  });

  it('a body with the key answers, whether yes or no', () => {
    expect(bodyAnswersNewRack({ confirmNewRack: true })).toBe(true);
    expect(bodyAnswersNewRack({ confirmNewRack: false })).toBe(true);
    expect(bodyAnswersNewRack(JSON.parse('{"confirmNewRack":false}'))).toBe(true);
  });
});

describe('the answer on the request schemas', () => {
  const ITEM = { name: 'Spiral notebook', quantityOnHand: 130, binLocation: '1-B' };

  it('a create carries it through, and leaves it out when it was not sent', () => {
    expect(createItemSchema.parse({ ...ITEM, confirmNewRack: true }).confirmNewRack).toBe(true);
    expect(createItemSchema.parse({ ...ITEM, confirmNewRack: false }).confirmNewRack).toBe(false);
    expect(createItemSchema.parse(ITEM)).not.toHaveProperty('confirmNewRack');
    expect(createItemSchema.safeParse({ ...ITEM, confirmNewRack: 'yes' }).success).toBe(false);
  });

  it('an edit never carries it (an edit is not a create)', () => {
    expect(updateItemSchema.parse({ binLocation: '1-B', confirmNewRack: true })).not.toHaveProperty(
      'confirmNewRack',
    );
  });

  it('a size run and a duplicated product carry it too', () => {
    const run = bulkCreateSizedVariantsSchema.parse({
      baseName: 'Team Shirt',
      baseSku: null,
      baseBarcode: null,
      description: null,
      categoryId: '11111111-1111-4111-8111-111111111111',
      supplierId: null,
      warehouseId: '22222222-2222-4222-8222-222222222222',
      charterId: null,
      primaryLocationId: null,
      binLocation: '1-B',
      retailPrice: 0,
      unitCost: 0,
      reorderPoint: 0,
      reorderQuantity: 0,
      variants: [{ size: 'M', quantity: 4 }],
      confirmNewRack: true,
    });
    expect(run.confirmNewRack).toBe(true);
    const dup = duplicateItemSchema.parse({
      originalId: '33333333-3333-4333-8333-333333333333',
      itemType: 'product',
      rackNumber: '1',
      rackRow: 'B',
      quantity: 4,
      confirmNewRack: true,
    });
    expect(dup).toMatchObject({ confirmNewRack: true });
  });
});
