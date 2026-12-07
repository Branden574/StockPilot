/**
 * The rack chooser's rows at the largest text sizes (the second simulator
 * walk, N1). The flag alone was on and the rows still did not stack: in a row
 * of exact width Yoga gives the only child with flexGrow and flexShrink a flex
 * basis of 0, so flexBasis '100%' and flexWrap never moved the quantity field
 * under the rack's name (see pick-rack-layout.ts). These pin the stacked
 * container itself: a column, the name stretched to the full width, the field
 * under it.
 */
import { describe, expect, it } from 'vitest';

import { shouldStackRow } from './dynamic-type-layout';
import { HEADING_ROW_GAP, SPLIT_ROW_GAP, headingRowStyles, splitRowStyles } from './pick-rack-layout';

const BOX = 22;

/** iOS text sizes: Large (default), xxxLarge, AX1, AX5. */
const DEFAULT = 1;
const XXXL = 1.35;
const AX1 = 1.643;
const AX5 = 3.12;

describe('a split row', () => {
  it('stacked: a column, the name on the full width, the quantity under it past the box', () => {
    const s = splitRowStyles(true, BOX);
    expect(s.row).toEqual({ flexDirection: 'column', alignItems: 'flex-start', rowGap: 4 });
    expect(s.label).toEqual({ alignSelf: 'stretch', minWidth: 0 });
    expect(s.field).toEqual({ marginLeft: BOX + SPLIT_ROW_GAP });
  });

  it('stacked: nothing relies on flexBasis or flexWrap to move the field (Yoga ignores both here)', () => {
    const s = splitRowStyles(true, BOX);
    for (const style of [s.row, s.label, s.field]) {
      expect(style).not.toHaveProperty('flexBasis');
      expect(style).not.toHaveProperty('flexWrap');
      expect(style).not.toHaveProperty('flexGrow');
      expect(style).not.toHaveProperty('flexShrink');
    }
  });

  it('not stacked: one line, as before the walk', () => {
    const s = splitRowStyles(false, BOX);
    expect(s.row).toEqual({ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: SPLIT_ROW_GAP });
    expect(s.label).toEqual({ flexGrow: 1, flexShrink: 1 });
    expect(s.field).toEqual({});
  });
});

describe("the chooser's heading", () => {
  it('stacked: a column, the heading on the full width, the actions under it and free to wrap', () => {
    const s = headingRowStyles(true);
    expect(s.row).toEqual({ flexDirection: 'column', alignItems: 'flex-start' });
    expect(s.heading).toEqual({ alignSelf: 'stretch', minWidth: 0 });
    expect(s.actions).toEqual({ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' });
  });

  it('not stacked: as before the walk', () => {
    const s = headingRowStyles(false);
    expect(s.row).toEqual({ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: HEADING_ROW_GAP });
    expect(s.heading).toEqual({ flexGrow: 1, flexShrink: 1 });
    expect(s.actions).toEqual({ flexDirection: 'row', alignItems: 'center' });
  });
});

describe('which sizes stack (the shared threshold the Settings identity card uses)', () => {
  it.each([
    [DEFAULT, 'row'],
    [XXXL, 'row'],
    [AX1, 'column'],
    [AX5, 'column'],
  ] as const)('fontScale %s: a split row is a %s', (scale, direction) => {
    expect(splitRowStyles(shouldStackRow(scale), BOX).row.flexDirection).toBe(direction);
    expect(headingRowStyles(shouldStackRow(scale)).row.flexDirection).toBe(direction);
  });
});
