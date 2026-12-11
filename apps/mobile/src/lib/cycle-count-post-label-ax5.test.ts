import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readSource } from './__fixtures__/jsx-touch-audit';
import { ROW_STACK_FONT_SCALE, postLabelCapped } from './dynamic-type-layout';

/**
 * N154: on an iPhone SE at the largest text size the count screen's pinned
 * Post bar was 193pt tall (29 % of the screen) because its label is uncapped
 * and wraps to several lines. The bar covered Release and Reassign, and a
 * swipe that started on it did not scroll. From the first accessibility size
 * up the label takes the control ceiling, as the shared Button's does; every
 * ordinary size keeps the uncapped label and so every frame as before.
 */
describe('postLabelCapped', () => {
  it('leaves the label uncapped at every ordinary size, including the largest (1.35)', () => {
    for (const fs of [0.82, 1, 1.12, 1.24, 1.35, ROW_STACK_FONT_SCALE])
      expect(postLabelCapped(fs)).toBe(false);
  });
  it('caps it from the first accessibility size up', () => {
    for (const fs of [1.64, 1.79, 2.14, 2.64, 3.12, 3.57]) expect(postLabelCapped(fs)).toBe(true);
  });
  it('a missing or invalid scale leaves the label as it was', () => {
    for (const fs of [NaN, 0, -1, Infinity, null, undefined])
      expect(postLabelCapped(fs)).toBe(false);
  });
});

describe('count screen Post label', () => {
  const code = readSource(path.join(__dirname, '../../app/cycle-count/[id].tsx'));
  it('takes the control cap only through postLabelCapped', () => {
    expect(code).toContain('const POST_LABEL_CAP = capTo(16, TYPE_CEILING.control);');
    expect(code).toContain(
      'maxFontSizeMultiplier={postLabelCapped(fontScale) ? POST_LABEL_CAP : undefined}',
    );
  });
});
