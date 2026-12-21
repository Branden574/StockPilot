import { describe, expect, it } from 'vitest';

import { chartersForNewItem } from './new-item-charters';

const MAIN = 'wh-main';
const ANNEX = 'wh-annex';
const NORTH = { id: 'chr-north', name: 'North Academy' };
const SOUTH = { id: 'chr-south', name: 'South Academy' };
const ALL = [NORTH, SOUTH];

describe('chartersForNewItem: the charters New item and the PO import item-charter choice offer one member', () => {
  it('a manager is offered every charter', () => {
    expect(
      chartersForNewItem({ charters: ALL, role: 'manager', assignments: [], warehouseId: MAIN }),
    ).toEqual(ALL);
  });

  it('a whole-warehouse member is offered every charter of that warehouse', () => {
    expect(
      chartersForNewItem({
        charters: ALL,
        role: 'staff',
        assignments: [{ warehouseId: MAIN, charterId: null }],
        warehouseId: MAIN,
      }),
    ).toEqual(ALL);
  });

  it('a charter-limited member is offered only their own charter', () => {
    expect(
      chartersForNewItem({
        charters: ALL,
        role: 'staff',
        assignments: [{ warehouseId: MAIN, charterId: SOUTH.id }],
        warehouseId: MAIN,
      }),
    ).toEqual([SOUTH]);
  });

  it('rows at warehouse A add nothing at warehouse B', () => {
    expect(
      chartersForNewItem({
        charters: ALL,
        role: 'staff',
        assignments: [{ warehouseId: MAIN, charterId: SOUTH.id }],
        warehouseId: ANNEX,
      }),
    ).toEqual([]);
  });

  it('with no warehouse chosen, offers what the member works in anywhere they are assigned', () => {
    expect(
      chartersForNewItem({
        charters: ALL,
        role: 'staff',
        assignments: [{ warehouseId: MAIN, charterId: SOUTH.id }],
        warehouseId: null,
      }),
    ).toEqual([SOUTH]);
  });

  it('a role or assignment read that is not known yet narrows nothing: the server still decides', () => {
    expect(chartersForNewItem({ charters: ALL, role: null, assignments: [], warehouseId: MAIN })).toEqual(ALL);
    expect(
      chartersForNewItem({ charters: ALL, role: 'staff', assignments: null, warehouseId: MAIN }),
    ).toEqual(ALL);
  });
});
