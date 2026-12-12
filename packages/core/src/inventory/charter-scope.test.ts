import { describe, expect, it } from 'vitest';

import { CHARTER_NOT_YOURS_COPY, canWorkInCharter, type CharterScopeAssignment } from './charter-scope';

const MAIN = 'wh-main';
const ANNEX = 'wh-annex';
const X = 'charter-x';
const Y = 'charter-y';

const wholeMain: CharterScopeAssignment[] = [{ warehouseId: MAIN, charterId: null }];
const onlyY: CharterScopeAssignment[] = [{ warehouseId: MAIN, charterId: Y }];

describe('canWorkInCharter: the charters a member may save items under', () => {
  it('generic stock is not a charter question', () => {
    expect(canWorkInCharter({ role: 'staff', assignments: [], warehouseId: MAIN, charterId: null })).toBe(true);
    expect(canWorkInCharter({ role: 'staff', assignments: onlyY, warehouseId: ANNEX, charterId: null })).toBe(true);
  });

  it('owners, admins and managers work in every charter', () => {
    for (const role of ['owner', 'admin', 'manager'] as const) {
      expect(canWorkInCharter({ role, assignments: [], warehouseId: MAIN, charterId: X })).toBe(true);
    }
  });

  it('staff assigned to the whole warehouse work in each of its charters', () => {
    expect(canWorkInCharter({ role: 'staff', assignments: wholeMain, warehouseId: MAIN, charterId: X })).toBe(true);
    expect(canWorkInCharter({ role: 'staff', assignments: wholeMain, warehouseId: MAIN, charterId: Y })).toBe(true);
  });

  it('charter-scoped staff work only in their own charters', () => {
    expect(canWorkInCharter({ role: 'staff', assignments: onlyY, warehouseId: MAIN, charterId: Y })).toBe(true);
    expect(canWorkInCharter({ role: 'staff', assignments: onlyY, warehouseId: MAIN, charterId: X })).toBe(false);
  });

  it('an assignment in another warehouse does not count', () => {
    expect(canWorkInCharter({ role: 'staff', assignments: wholeMain, warehouseId: ANNEX, charterId: X })).toBe(false);
    expect(
      canWorkInCharter({ role: 'staff', assignments: [{ warehouseId: ANNEX, charterId: X }], warehouseId: MAIN, charterId: X }),
    ).toBe(false);
  });

  it('a chartered item needs a warehouse, and a member with no assignments works in no charter', () => {
    expect(canWorkInCharter({ role: 'staff', assignments: wholeMain, warehouseId: null, charterId: X })).toBe(false);
    expect(canWorkInCharter({ role: 'staff', assignments: [], warehouseId: MAIN, charterId: X })).toBe(false);
  });

  it('says what to do in a plain sentence', () => {
    expect(CHARTER_NOT_YOURS_COPY).toBe(
      'You can only save items under charters you work in. Pick one of your charters, or mark the item as Generic.',
    );
  });
});
