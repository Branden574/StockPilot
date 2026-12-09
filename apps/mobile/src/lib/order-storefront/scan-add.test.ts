import { describe, expect, it } from 'vitest';

import {
  SCAN_ADD_COPY,
  SCAN_NO_MATCH_COPY,
  SCAN_NOT_ORDERABLE_COPY,
  SCAN_REPEAT_MS,
  scanAddPlan,
  scanFailureMessage,
  scanLookupPath,
  shouldIgnoreRepeat,
} from './scan-add';

const match = (id: string, barcode: string | null = 'b') => ({ id, name: `Item ${id}`, barcode });

describe('scan to add (F6-5)', () => {
  it('names the entry and the two refusals', () => {
    expect(SCAN_ADD_COPY).toBe('Scan to add');
    expect(SCAN_NOT_ORDERABLE_COPY).toBe('That item cannot be ordered here.');
    expect(SCAN_NO_MATCH_COPY).toBe('No item has that code.');
  });

  it('asks the existing lookup route for the code, escaped', () => {
    expect(scanLookupPath('978 0/1')).toBe('/api/v1/items/lookup?code=978%200%2F1');
  });

  it('adds the one match that is orderable here', () => {
    expect(scanAddPlan([match('a')], (id) => id === 'a')).toEqual({ kind: 'add', itemId: 'a', name: 'Item a' });
  });

  it('with several records for one code, adds the first that is orderable here', () => {
    expect(scanAddPlan([match('a'), match('b')], (id) => id === 'b')).toEqual({ kind: 'add', itemId: 'b', name: 'Item b' });
  });

  it('says it cannot be ordered here when no match is orderable, and when nothing matched', () => {
    expect(scanAddPlan([match('a')], () => false)).toEqual({ kind: 'refused', message: SCAN_NOT_ORDERABLE_COPY });
    expect(scanAddPlan([], () => true)).toEqual({ kind: 'refused', message: SCAN_NO_MATCH_COPY });
  });

  it('ignores the same code seen again within the repeat window, never a different code', () => {
    const last = { code: 'x', at: 1000 };
    expect(shouldIgnoreRepeat(last, 'x', 1000 + SCAN_REPEAT_MS - 1)).toBe(true);
    expect(shouldIgnoreRepeat(last, 'x', 1000 + SCAN_REPEAT_MS)).toBe(false);
    expect(shouldIgnoreRepeat(last, 'y', 1001)).toBe(false);
    expect(shouldIgnoreRepeat(null, 'x', 1)).toBe(false);
  });
});

describe('a failed lookup (F6-5 review)', () => {
  it('shows the server\'s own plain sentence for a client error, and "Please try again." for a server error or no message', () => {
    expect(scanFailureMessage({ status: 403, message: 'Not allowed.' })).toBe('Not allowed.');
    expect(scanFailureMessage({ status: 500, message: 'internal_error' })).toBe('Please try again.');
    expect(scanFailureMessage({ status: 503, message: 'Service unavailable' })).toBe('Please try again.');
    expect(scanFailureMessage(new Error('Network request failed'))).toBe('Please try again.');
    expect(scanFailureMessage({ status: 400, message: '' })).toBe('Please try again.');
    expect(scanFailureMessage(null)).toBe('Please try again.');
  });
});
