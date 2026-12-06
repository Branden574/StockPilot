import { describe, expect, it } from 'vitest';

import { crateOnRackNotice, decideDestinationPick } from './move-stock-destinations';
import type { MoveDestination, MoveHolding } from './move-stock-form';

const W1 = 'wh-1';
const RACK: MoveDestination = {
  id: 'rack-22b',
  name: 'Rack 22-B',
  kind: 'rack',
  warehouseId: W1,
  rackNumber: '22',
  rackRow: 'B',
};
const CRATE: MoveDestination = {
  id: 'crate-blue-42',
  name: 'Blue #42 on rack 22-B',
  kind: 'crate',
  warehouseId: W1,
  rackNumber: '22',
  rackRow: 'B',
  crateColor: 'blue',
  crateNumber: '42',
};
const OTHER_RACK: MoveDestination = {
  id: 'rack-9-a',
  name: 'Rack 9-A',
  kind: 'rack',
  warehouseId: W1,
  rackNumber: '9',
  rackRow: 'A',
};
const STAGING: MoveDestination = { id: 'stg', name: 'Staging', kind: 'staging', warehouseId: W1 };

const hold = (locationId: string, quantity: number, kind: string): MoveHolding => ({
  locationId,
  name: locationId,
  kind,
  quantity,
  warehouseId: W1,
});

const base = {
  pickedId: RACK.id,
  all: [RACK, CRATE, OTHER_RACK, STAGING],
  choices: [RACK, CRATE, OTHER_RACK],
  holdings: [hold('stg', 10, 'staging'), hold(CRATE.id, 6, 'crate')],
  fromId: 'stg',
  keptRackIds: new Set<string>(),
  current: null,
};

describe('decideDestinationPick', () => {
  it('switches a rack tap to the crate on that rack that holds the item', () => {
    const d = decideDestinationPick(base);
    expect(d).toEqual({
      kind: 'switch',
      crate: CRATE,
      notice: { rackId: RACK.id, crateId: CRATE.id, crateName: 'Blue #42' },
    });
  });

  it('keeps the rack when it is tapped again while the notice is up', () => {
    const current = { rackId: RACK.id, crateId: CRATE.id, crateName: 'Blue #42' };
    expect(decideDestinationPick({ ...base, current })).toEqual({ kind: 'keep-rack' });
  });

  it('keeps the rack for the rest of the sheet once it was kept, and never switches twice', () => {
    expect(decideDestinationPick({ ...base, keptRackIds: new Set([RACK.id]) })).toEqual({
      kind: 'keep-rack',
    });
  });

  it('does not switch when the crate is the source of the move', () => {
    const d = decideDestinationPick({
      ...base,
      fromId: CRATE.id,
      choices: [RACK, OTHER_RACK],
      holdings: [hold(CRATE.id, 6, 'crate')],
    });
    expect(d).toEqual({ kind: 'plain' });
  });

  it('does not switch to a crate the member is not offered', () => {
    expect(decideDestinationPick({ ...base, choices: [RACK, OTHER_RACK] })).toEqual({
      kind: 'plain',
    });
  });

  it('ignores a crate on another rack', () => {
    const elsewhere = { ...CRATE, rackNumber: '9', rackRow: 'A' };
    const d = decideDestinationPick({
      ...base,
      all: [RACK, elsewhere, OTHER_RACK, STAGING],
      choices: [RACK, elsewhere, OTHER_RACK],
    });
    expect(d).toEqual({ kind: 'plain' });
  });

  it('ignores a crate on the same rack position in another warehouse', () => {
    const far = { ...CRATE, warehouseId: 'wh-2' };
    const d = decideDestinationPick({
      ...base,
      all: [RACK, far, STAGING],
      choices: [RACK, far],
    });
    expect(d).toEqual({ kind: 'plain' });
  });

  it('ignores an archived crate (not among the live destinations)', () => {
    const d = decideDestinationPick({
      ...base,
      all: [RACK, OTHER_RACK, STAGING],
      choices: [RACK, OTHER_RACK],
    });
    expect(d).toEqual({ kind: 'plain' });
  });

  it('ignores a crate with no position', () => {
    const bare = { ...CRATE, rackNumber: null, rackRow: null };
    const d = decideDestinationPick({
      ...base,
      all: [RACK, bare, STAGING],
      choices: [RACK, bare],
    });
    expect(d).toEqual({ kind: 'plain' });
  });

  it('ignores a rack with no position', () => {
    const noPos = { ...RACK, rackNumber: null, rackRow: null };
    const d = decideDestinationPick({
      ...base,
      all: [noPos, CRATE, STAGING],
      choices: [noPos, CRATE],
    });
    expect(d).toEqual({ kind: 'plain' });
  });

  it('ignores a crate that holds none of the item', () => {
    expect(
      decideDestinationPick({ ...base, holdings: [hold('stg', 10, 'staging')] }),
    ).toEqual({ kind: 'plain' });
  });

  it('is plain for a crate, an unplaced bucket or an unknown tap', () => {
    expect(decideDestinationPick({ ...base, pickedId: CRATE.id })).toEqual({ kind: 'plain' });
    expect(decideDestinationPick({ ...base, pickedId: 'nope' })).toEqual({ kind: 'plain' });
  });
});

describe('crateOnRackNotice', () => {
  it('names the crate and says how to get the rack back', () => {
    expect(crateOnRackNotice('Blue #42')).toBe(
      'This item is already in crate Blue #42 on this rack, so the crate is selected. Tap the rack again to place it on the rack itself.',
    );
  });
  it('does not say crate twice', () => {
    expect(crateOnRackNotice('Crate #42')).toContain('in Crate #42 on this rack');
  });
});
