import { describe, expect, it } from 'vitest';

import { selectBarMoreChoices } from './select-bar-more';

describe('selectBarMoreChoices: who sees what in the folded select bar', () => {
  it('always offers Clear, first', () => {
    expect(
      selectBarMoreChoices({ canGroup: false, canUngroup: false, canStartOrder: false }),
    ).toEqual(['clear']);
  });

  it('adds each action only behind its own gate, in the bar order', () => {
    const on = (canGroup: boolean, canUngroup: boolean, canStartOrder: boolean) =>
      selectBarMoreChoices({ canGroup, canUngroup, canStartOrder });
    expect(on(true, false, false)).toEqual(['clear', 'group']);
    expect(on(false, true, false)).toEqual(['clear', 'ungroup']);
    expect(on(false, false, true)).toEqual(['clear', 'startOrder']);
    expect(on(true, true, false)).toEqual(['clear', 'group', 'ungroup']);
    expect(on(true, false, true)).toEqual(['clear', 'group', 'startOrder']);
    expect(on(false, true, true)).toEqual(['clear', 'ungroup', 'startOrder']);
    expect(on(true, true, true)).toEqual(['clear', 'group', 'ungroup', 'startOrder']);
  });
});
