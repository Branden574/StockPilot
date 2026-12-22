import { describe, expect, it } from 'vitest';

import {
  CHARTER_NOT_YOURS_COPY,
  canWorkInCharter,
  chartersMemberMayPick,
  pairsMemberMayPick,
  type CharterScopeAssignment,
} from './charter-scope';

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

describe('chartersMemberMayPick: the charters a form offers one member in one warehouse', () => {
  const all = [
    { id: X, name: 'Charter X' },
    { id: Y, name: 'Charter Y' },
  ];

  it('managers, admins and owners are offered every charter', () => {
    for (const role of ['owner', 'admin', 'manager'] as const) {
      expect(chartersMemberMayPick(all, { role, assignments: [] }, MAIN)).toEqual(all);
    }
  });

  it('a whole-warehouse member is offered every charter of that warehouse', () => {
    expect(chartersMemberMayPick(all, { role: 'staff', assignments: wholeMain }, MAIN)).toEqual(all);
  });

  it('a charter-limited member is offered only their own charters', () => {
    expect(chartersMemberMayPick(all, { role: 'staff', assignments: onlyY }, MAIN)).toEqual([all[1]]);
  });

  it('rows at one warehouse add nothing at another', () => {
    expect(chartersMemberMayPick(all, { role: 'staff', assignments: onlyY }, ANNEX)).toEqual([]);
    expect(chartersMemberMayPick(all, { role: 'staff', assignments: wholeMain }, ANNEX)).toEqual([]);
  });

  it('with no warehouse chosen yet, offers what the member works in at any warehouse they are assigned to', () => {
    expect(chartersMemberMayPick(all, { role: 'staff', assignments: onlyY }, null)).toEqual([all[1]]);
    expect(chartersMemberMayPick(all, { role: 'staff', assignments: wholeMain }, null)).toEqual(all);
    expect(chartersMemberMayPick(all, { role: 'staff', assignments: [] }, null)).toEqual([]);
    expect(chartersMemberMayPick(all, { role: 'manager', assignments: [] }, null)).toEqual(all);
  });

  it('keeps the stored charter in the list when asked, and only that one', () => {
    expect(chartersMemberMayPick(all, { role: 'staff', assignments: onlyY }, MAIN, X)).toEqual(all);
    expect(chartersMemberMayPick(all, { role: 'staff', assignments: [] }, MAIN, X)).toEqual([all[0]]);
  });
});

describe('pairsMemberMayPick: the warehouse and charter links a form offers one member', () => {
  const pairs = [
    { warehouse_id: MAIN, charter_id: X },
    { warehouse_id: MAIN, charter_id: Y },
    { warehouse_id: ANNEX, charter_id: X },
  ];

  it('managers keep every link', () => {
    expect(pairsMemberMayPick(pairs, { role: 'manager', assignments: [] })).toEqual(pairs);
  });

  it('a whole-warehouse member keeps every link of that warehouse and none elsewhere', () => {
    expect(pairsMemberMayPick(pairs, { role: 'staff', assignments: wholeMain })).toEqual([pairs[0], pairs[1]]);
  });

  it('a charter-limited member keeps only their own links', () => {
    expect(pairsMemberMayPick(pairs, { role: 'staff', assignments: onlyY })).toEqual([pairs[1]]);
  });

  it('keeps the link of the record being edited, and no other', () => {
    expect(
      pairsMemberMayPick(pairs, { role: 'staff', assignments: onlyY }, { warehouseId: ANNEX, charterId: X }),
    ).toEqual([pairs[1], pairs[2]]);
    expect(
      pairsMemberMayPick(pairs, { role: 'staff', assignments: onlyY }, { warehouseId: MAIN, charterId: null }),
    ).toEqual([pairs[1]]);
  });
});
