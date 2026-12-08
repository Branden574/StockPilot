import { describe, expect, it } from 'vitest';

import {
  claimsACompletedChange,
  createChangeClaimGate,
  SHOWN_WRITE_REASONS,
  UNMADE_CHANGE_SENTENCE,
} from './change-claim-guard';

/**
 * The reading of the model's text, and the gate both chat loops use (docket
 * B118). Made-up names and numbers.
 */

describe('the approved sentence', () => {
  it('is the wording the owner approved, word for word', () => {
    expect(UNMADE_CHANGE_SENTENCE).toBe(
      'I did not make that change. Nothing was changed. Please try again.',
    );
  });

  it('is not itself read as a claim', () => {
    expect(claimsACompletedChange(UNMADE_CHANGE_SENTENCE, 'broad')).toBe(false);
  });
});

describe('claimsACompletedChange', () => {
  const ALWAYS = [
    'Adjustment complete. Example Widget: -1 unit (42 to 41).',
    '**Adjustment complete**\n- Example Widget: -1 unit',
    "I've removed 1 unit from Example Widget.",
    'I have successfully added 5 units.',
    'I adjusted the stock for Example Widget.',
    'I just approved order 1042.',
    "I've made that change.",
    'Successfully cancelled order 1042.',
    'The change was made.',
    'Import is now complete.',
  ];
  it.each(ALWAYS)('reads a claim in every turn: %s', (text) => {
    expect(claimsACompletedChange(text, 'strict')).toBe(true);
    expect(claimsACompletedChange(text, 'broad')).toBe(true);
  });

  const BROAD_ONLY = [
    'The stock has been adjusted.',
    'Order 1042 has been approved.',
    'The reorder point is now set to 10.',
    'Removed 1 unit from Example Widget.',
    '- Added 5 units to Example Widget',
    'Done. Example Widget: 42 to 41.',
    'Done!',
  ];
  it.each(BROAD_ONLY)('reads a claim only on the wide reading: %s', (text) => {
    expect(claimsACompletedChange(text, 'broad')).toBe(true);
    expect(claimsACompletedChange(text, 'strict')).toBe(false);
  });

  const NEVER = [
    "I'll remove 1 unit from Example Widget (42 to 41). Confirm?",
    'Should I go ahead? Once you confirm, I have added nothing yet.',
    'I have not adjusted anything.',
    "I couldn't remove it: only 0 units are on hand.",
    'Nothing was added. Example Widget is still expected on PO-1001.',
    'No stock has been adjusted.',
    'If I removed 1 unit, you would have 41.',
    'Do you want me to remove 1 unit?',
    'You have 42 of Example Widget.',
    'I found 3 items matching that name.',
    "I matched on 'chromebook'.",
    "I ran the lookups but couldn't form a clean answer. Try asking again with a bit more detail.",
    'You do not have permission to run that action.',
    'All set! Let me know if you need anything else.',
    'Has it been adjusted already?',
  ];
  it.each(NEVER)('reads no claim: %s', (text) => {
    expect(claimsACompletedChange(text, 'broad')).toBe(false);
    expect(claimsACompletedChange(text, 'strict')).toBe(false);
  });
});

describe('createChangeClaimGate', () => {
  it('shows text sentence by sentence while no claim has been seen', () => {
    const gate = createChangeClaimGate();
    expect(gate.text('You have 42 of ')).toBe('');
    expect(gate.text('Example Widget. The next')).toBe('You have 42 of Example Widget.');
    expect(gate.text(' delivery is due Friday.')).toBe('');
    expect(gate.finish()).toBe(' The next delivery is due Friday.');
    expect(gate.shown).toBe('You have 42 of Example Widget. The next delivery is due Friday.');
  });

  it('holds a claim and what follows it, and replaces them at the end when nothing was written', () => {
    const gate = createChangeClaimGate();
    expect(gate.text('Adjustment complete. ')).toBe('');
    expect(gate.text('Example Widget now has 41. ')).toBe('');
    expect(gate.finish()).toBe(UNMADE_CHANGE_SENTENCE);
    expect(gate.shown).toBe(UNMADE_CHANGE_SENTENCE);
  });

  it('releases held text the moment a write tool wrote, and shows everything after as it comes', () => {
    const gate = createChangeClaimGate();
    expect(gate.text('Removing it now. ')).toBe('Removing it now.');
    expect(gate.text('Removed 1 unit. ')).toBe('');
    expect(gate.toolSettled({ ok: true, write: { result: 'done' } })).toBe(' Removed 1 unit. ');
    expect(gate.text('It now has 41')).toBe('It now has 41');
    expect(gate.finish()).toBe('');
    expect(gate.shown).toBe('Removing it now. Removed 1 unit. It now has 41');
  });

  it('shows the approved sentence alone: no tool reason is approved for people yet', () => {
    const gate = createChangeClaimGate();
    const refused = { ok: false, write: { result: 'refused' as const, reason: 'Made-up reason one.' } };
    gate.toolSettled(refused);
    gate.toolSettled({ ok: false, write: { result: 'failed', reason: 'Made-up reason two.' } });
    gate.text('I removed 1 unit.');
    expect(gate.finish()).toBe(UNMADE_CHANGE_SENTENCE);
  });

  it('the shipped allowlist of shown reasons is empty until the owner approves entries', () => {
    expect(SHOWN_WRITE_REASONS).toEqual([]);
  });

  it('shows a reason that exactly equals an allowlisted sentence, once each', () => {
    const gate = createChangeClaimGate(['Made-up reason one.', 'Made-up reason two.']);
    const refused = { ok: false, write: { result: 'refused' as const, reason: 'Made-up reason one.' } };
    gate.toolSettled(refused);
    gate.toolSettled(refused);
    gate.toolSettled({ ok: false, write: { result: 'failed', reason: 'Made-up reason two.' } });
    gate.text('I removed 1 unit.');
    expect(gate.finish()).toBe(`${UNMADE_CHANGE_SENTENCE}\n\nMade-up reason one. Made-up reason two.`);
  });

  it('does not show a reason that is not on the allowlist, even a near match', () => {
    const gate = createChangeClaimGate(['Made-up reason one.']);
    gate.toolSettled({ ok: false, write: { result: 'refused', reason: 'Made-up reason one. Extra words.' } });
    gate.toolSettled({ ok: false, write: { result: 'refused', reason: 'Made-up reason three.' } });
    gate.text('I removed 1 unit.');
    expect(gate.finish()).toBe(UNMADE_CHANGE_SENTENCE);
  });

  it('reads narrowly when the turn only looked data up, widely when it looked nothing up', () => {
    const lookedUp = createChangeClaimGate();
    lookedUp.toolSettled({ ok: true });
    lookedUp.text('Order 1042 has been approved.');
    expect(lookedUp.finish()).toBe('Order 1042 has been approved.');

    const nothing = createChangeClaimGate();
    nothing.text('Order 1042 has been approved.');
    expect(nothing.finish()).toBe(UNMADE_CHANGE_SENTENCE);

    const tried = createChangeClaimGate();
    tried.toolSettled({ ok: true });
    tried.toolSettled({ ok: true, write: { result: 'refused' } });
    tried.text('Order 1042 has been approved.');
    expect(tried.finish()).toBe(UNMADE_CHANGE_SENTENCE);
  });

  it('says whether the model wrote any text, held or not', () => {
    const gate = createChangeClaimGate();
    expect(gate.hasText).toBe(false);
    gate.text('Done.');
    expect(gate.hasText).toBe(true);
    expect(gate.shown).toBe('');
  });
});
