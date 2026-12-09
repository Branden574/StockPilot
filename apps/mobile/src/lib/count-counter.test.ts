import { describe, expect, it } from 'vitest';

import {
  COUNTER_LABEL,
  COUNTER_ME_LABEL,
  COUNTER_NONE,
  COUNTER_UNASSIGNED_LABEL,
  counterAssignedTo,
  counterOptions,
  counterStartNotice,
} from './count-counter';

const ME = '11111111-1111-4111-8111-111111111111';
const ANA = '22222222-2222-4222-8222-222222222222';
const BEN = '33333333-3333-4333-8333-333333333333';

const people = [
  { userId: ANA, name: 'Ana Example', role: 'manager' },
  { userId: ME, name: 'Me Example', role: 'admin' },
  { userId: BEN, name: 'Ben Example', role: 'staff' },
];

describe('the Counter picker words', () => {
  it('is labelled Counter and defaults to Me', () => {
    expect(COUNTER_LABEL).toBe('Counter');
    expect(COUNTER_ME_LABEL).toBe('Me');
  });

  it('calls the no-one choice Unassigned, the web start-count word (selection-confirm.tsx:155)', () => {
    expect(COUNTER_UNASSIGNED_LABEL).toBe('Unassigned');
  });
});

describe('counterOptions', () => {
  it('puts Me first and leaves the reader out of the rest of the list', () => {
    const list = counterOptions(ME, people);
    expect(list.map((o) => o.name)).toEqual(['Me', 'Unassigned', 'Ana Example', 'Ben Example']);
    expect(list[0]).toMatchObject({ userId: ME, isMe: true });
    expect(list.filter((o) => o.isMe)).toHaveLength(1);
  });

  it('still offers Me when the member list could not be read', () => {
    expect(counterOptions(ME, []).map((o) => o.name)).toEqual(['Me', 'Unassigned']);
  });

  it('offers Unassigned and the full list before the reader is known', () => {
    expect(counterOptions(null, people).map((o) => o.name)).toEqual([
      'Unassigned',
      'Ana Example',
      'Me Example',
      'Ben Example',
    ]);
  });
});

describe('counterOptions: Unassigned', () => {
  it('is a row of its own that is not Me and not a member', () => {
    const none = counterOptions(ME, people).find((o) => o.name === 'Unassigned');
    expect(none).toMatchObject({ userId: COUNTER_NONE, isMe: false, detail: null });
    expect(people.map((p) => p.userId)).not.toContain(COUNTER_NONE);
  });
});

describe('counterAssignedTo', () => {
  it('sends null for Unassigned, even when the reader is known', () => {
    expect(counterAssignedTo(COUNTER_NONE, ME)).toBeNull();
  });

  it('sends the reader for the default, the chosen person otherwise', () => {
    expect(counterAssignedTo(null, ME)).toBe(ME);
    expect(counterAssignedTo(ANA, ME)).toBe(ANA);
  });

  it('sends nobody when the default cannot be resolved', () => {
    expect(counterAssignedTo(null, null)).toBeNull();
  });
});

describe('counterStartNotice', () => {
  it('says so when a chosen counter was refused after the start', () => {
    expect(counterStartNotice(ME, null)).toBe(
      'It was started unassigned and nobody was notified. Assign it from the count.',
    );
    expect(counterStartNotice(ME, ME)).toBeNull();
    expect(counterStartNotice(null, null)).toBeNull();
    // Unassigned was asked for: nothing to apologise for.
    expect(counterStartNotice(counterAssignedTo(COUNTER_NONE, ME), null)).toBeNull();
  });
});
