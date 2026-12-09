import { describe, expect, it } from 'vitest';

import { DASHBOARD_WIDGETS } from '@stockpilot/core';

import { WIDGET_COMPONENTS } from './index';
import { OVERVIEW_PARTS, OVERVIEW_PART_FAILED_COPY, WIDGET_PARTS, failedWidgetIds } from './parts';

describe('Overview parts and the widgets that need them', () => {
  it('names the data each widget needs, for every widget there is', () => {
    expect(Object.keys(WIDGET_PARTS).sort()).toEqual(Object.keys(WIDGET_COMPONENTS).sort());
    expect(Object.keys(WIDGET_PARTS).sort()).toEqual(DASHBOARD_WIDGETS.map((w) => w.id).sort());
    for (const parts of Object.values(WIDGET_PARTS)) {
      expect(parts.length).toBeGreaterThan(0);
      for (const p of parts) expect(OVERVIEW_PARTS).toContain(p);
    }
  });

  it('every part is needed by some widget (none is read for nothing)', () => {
    const used = new Set(Object.values(WIDGET_PARTS).flat());
    for (const p of OVERVIEW_PARTS) expect(used).toContain(p);
  });

  it('a failed part marks exactly the widgets that read it', () => {
    expect([...failedWidgetIds(new Set(['valuation']))]).toEqual(['analytics']);
    expect(failedWidgetIds(new Set()).size).toBe(0);
    const summaryDown = failedWidgetIds(new Set(['summary']));
    expect(summaryDown.has('stat-row')).toBe(true);
    expect(summaryDown.has('movements-breakdown')).toBe(false);
  });

  it('says what happened and what to do', () => {
    expect(OVERVIEW_PART_FAILED_COPY).toBe(
      'This part of the overview could not be loaded. Reload the page to try again.',
    );
  });
});
