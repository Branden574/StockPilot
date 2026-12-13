import { describe, expect, it } from 'vitest';

import { choosePortalMapping } from './portal-invite-choice';

/**
 * Security invariant (docket S84): which mapping the portal opens, and whether
 * an acceptance may be stored. Candidates arrive in the resolver's order
 * (accepted before pending).
 */

const m = (id: string, accepted: string | null = null) => ({ accepted_at: accepted, customer: { id } });
const A = m('cust-a');
const B = m('cust-b');
const ACC = m('cust-acc', '2026-10-01T00:00:00Z');

describe('choosePortalMapping', () => {
  it('opens the account\'s only mapping with no pass, and stores nothing', () => {
    expect(choosePortalMapping([A], { passCustomerId: null, totalMappings: 1 })).toEqual({
      kind: 'open',
      chosen: A,
      store: false,
      pressedNotOpened: false,
    });
  });

  it('opens nothing for several pending mappings with no pass', () => {
    expect(choosePortalMapping([A, B], { passCustomerId: null, totalMappings: 2 })).toEqual({ kind: 'none' });
  });

  it('a pending mapping beside a row at an archived customer is not the only one', () => {
    expect(choosePortalMapping([A], { passCustomerId: null, totalMappings: 2 })).toEqual({ kind: 'none' });
  });

  it('with a pass for one of several pending mappings, opens that one and stores only it', () => {
    expect(choosePortalMapping([A, B], { passCustomerId: 'cust-b', totalMappings: 2 })).toEqual({
      kind: 'open',
      chosen: B,
      store: true,
      pressedNotOpened: false,
    });
  });

  it('a pass for a mapping the account does not hold (gone, archived) is no pass', () => {
    expect(choosePortalMapping([A, B], { passCustomerId: 'cust-gone', totalMappings: 3 })).toEqual({ kind: 'none' });
    expect(choosePortalMapping([A], { passCustomerId: 'cust-gone', totalMappings: 1 })).toMatchObject({
      kind: 'open',
      chosen: A,
      store: false,
    });
  });

  it('an accepted mapping opens and stays; a pass for a pending one stores nothing and says it was not opened', () => {
    expect(choosePortalMapping([ACC, A], { passCustomerId: 'cust-a', totalMappings: 2 })).toEqual({
      kind: 'open',
      chosen: ACC,
      store: false,
      pressedNotOpened: true,
    });
  });

  it('an accepted mapping opens with no pass, or with a pass for itself, with nothing to say', () => {
    expect(choosePortalMapping([ACC, A], { passCustomerId: null, totalMappings: 2 })).toMatchObject({
      chosen: ACC,
      store: false,
      pressedNotOpened: false,
    });
    expect(choosePortalMapping([ACC, A], { passCustomerId: 'cust-acc', totalMappings: 2 })).toMatchObject({
      chosen: ACC,
      store: false,
      pressedNotOpened: false,
    });
  });

  it('with no candidate at all nothing opens', () => {
    expect(choosePortalMapping([], { passCustomerId: 'cust-a', totalMappings: 1 })).toEqual({ kind: 'none' });
  });
});
