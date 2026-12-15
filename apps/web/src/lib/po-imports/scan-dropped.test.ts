import { describe, expect, it } from 'vitest';

import { droppedScanLinesSentence, readDroppedLineCount } from './scan-dropped';

describe('readDroppedLineCount', () => {
  it('reads a positive whole number', () => {
    expect(readDroppedLineCount({ droppedLineCount: 7 })).toBe(7);
  });
  it.each([
    ['nothing stored', null],
    ['an array', [1]],
    ['a string', 'x'],
    ['no key', {}],
    ['zero', { droppedLineCount: 0 }],
    ['a negative', { droppedLineCount: -3 }],
    ['a fraction', { droppedLineCount: 2.5 }],
    ['text', { droppedLineCount: '9' }],
    ['not a number', { droppedLineCount: Number.NaN }],
    ['infinite', { droppedLineCount: Number.POSITIVE_INFINITY }],
  ])('reads %s as none', (_label, value) => {
    expect(readDroppedLineCount(value)).toBe(0);
  });
});

describe('droppedScanLinesSentence', () => {
  it('names the limit, the count and what to do', () => {
    const s = droppedScanLinesSentence(1);
    expect(s).toContain('first 500 lines');
    expect(s).toContain('1 more line was');
    expect(s).toMatch(/another way/);
  });
  it('says lines for more than one', () => {
    expect(droppedScanLinesSentence(203)).toContain('203 more lines were');
  });
});
