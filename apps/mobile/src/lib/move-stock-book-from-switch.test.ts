import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  EMPTY_DESTINATION_FIELDS,
  bookDestination,
  fieldsAfterFromSwitch,
  fieldsFromDestination,
  type DestinationFields,
  type MoveDestination,
} from './move-stock-form';

/**
 * N89 (a gap in N78). Switching FROM to a holding in another warehouse cleared
 * a picked destination outside it, but for a BOOK a chip is a shortcut that
 * fills the rack and crate boxes, and the boxes kept what the chip had put
 * there. The boxes ARE a book's destination, so Move stock stayed available
 * against the new warehouse with the old warehouse's rack still typed in.
 *
 * Books now behave like items: what the stale chip filled in is cleared, and
 * Move stock stays off until a place in the new warehouse is chosen. Text the
 * person typed by hand is kept, as an item keeps the text of a "+ New rack".
 */

const rack = (id: string, warehouseId: string, rackNumber: string, rackRow: string) =>
  ({
    id,
    name: `${rackNumber}-${rackRow}`,
    kind: 'rack',
    warehouseId,
    rackNumber,
    rackRow,
  }) as MoveDestination;

const OLD_RACK = rack('r-old', 'wh-aisle', '28', 'B');
const NEW_RACK_CHIP = rack('r-new', 'wh-north', '7', 'B');

describe('N89: books clear what a stale chip filled in', () => {
  it('clears the boxes when they still equal the picked chip that is now stale', () => {
    const fields = fieldsFromDestination(OLD_RACK);
    const next = fieldsAfterFromSwitch({ isBook: true, fields, picked: OLD_RACK, stale: true });
    expect(next).toEqual(EMPTY_DESTINATION_FIELDS);
    // Nothing is named, so Move stock stays off (destChosen needs a destination).
    expect(bookDestination(next, null)).toBeNull();
  });

  it('keeps hand-typed text, as an item keeps its "+ New rack" text', () => {
    const typed: DestinationFields = { ...fieldsFromDestination(OLD_RACK), rackRow: 'C' };
    const next = fieldsAfterFromSwitch({ isBook: true, fields: typed, picked: OLD_RACK, stale: true });
    expect(next).toBe(typed);
  });

  it('keeps the boxes when the pick is still fine', () => {
    const fields = fieldsFromDestination(NEW_RACK_CHIP);
    expect(
      fieldsAfterFromSwitch({ isBook: true, fields, picked: NEW_RACK_CHIP, stale: false }),
    ).toBe(fields);
  });

  it('keeps the boxes when no chip was picked (seeded or typed)', () => {
    const fields = fieldsFromDestination(OLD_RACK);
    expect(fieldsAfterFromSwitch({ isBook: true, fields, picked: undefined, stale: true })).toBe(
      fields,
    );
  });

  it('never touches an item', () => {
    const fields = fieldsFromDestination(OLD_RACK);
    expect(fieldsAfterFromSwitch({ isBook: false, fields, picked: OLD_RACK, stale: true })).toBe(
      fields,
    );
  });
});

describe('N89: the sheet clears the boxes in the FROM chip handler', () => {
  const modal = readFileSync(
    path.resolve(__dirname, '../components/move-stock-modal.tsx'),
    'utf8',
  );
  it('calls fieldsAfterFromSwitch when the pick is stale', () => {
    expect(modal).toContain('fieldsAfterFromSwitch({');
    expect(modal).toMatch(/if \(stale\) \{\s*setToId\(''\);[\s\S]*?setFields\(/);
  });
});
