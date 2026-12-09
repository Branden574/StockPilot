import { describe, expect, it } from 'vitest';

import { homeMovementReason, homeMovementVerb } from './home-movement';

// Every value stock_movements.movement_type allows (supabase/migrations/0040_bundles.sql).
const LEDGER_TYPES = [
  'add',
  'remove',
  'adjust',
  'transfer',
  'receive_po',
  'return',
  'damage',
  'loss',
  'correction',
  'initial',
  'bundle_assembly',
  'bundle_distribution',
  'bundle_shortage',
];

describe('Home recent movements: words, never codes', () => {
  it.each(LEDGER_TYPES)('type %s has words, not a code', (type) => {
    const verb = homeMovementVerb(type);
    expect(verb).not.toBe(type);
    expect(verb).not.toMatch(/_/);
    expect(verb.length).toBeGreaterThan(0);
  });

  it('keeps the words Home already used', () => {
    expect(homeMovementVerb('add')).toBe('Added');
    expect(homeMovementVerb('receive_po')).toBe('Received');
  });

  it('says a kit hand-out in the words the item history uses', () => {
    expect(homeMovementVerb('bundle_distribution')).toBe('Bundle distribution');
  });

  it('never shows a code written as a reason', () => {
    expect(homeMovementReason('bundle_distribution')).toBeNull();
    expect(homeMovementReason('bundle_assembly')).toBeNull();
    expect(homeMovementReason('no_stock')).toBeNull();
  });

  it('keeps a reason a person wrote', () => {
    expect(homeMovementReason('Cracked in transit')).toBe('Cracked in transit');
    expect(homeMovementReason(null)).toBeNull();
  });
});
