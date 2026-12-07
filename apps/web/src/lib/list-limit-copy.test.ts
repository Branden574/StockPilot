import { describe, expect, it } from 'vitest';

import {
  ADMIN_LIST_LIMIT,
  CALENDAR_EVENTS_LIMIT,
  CALENDAR_EVENTS_LIMIT_COPY,
  RACKS_LIST_LIMIT_COPY,
  UOM_LIST_LIMIT_COPY,
  VENDOR_MAPPINGS_LIST_LIMIT_COPY,
} from './list-limit-copy';

/**
 * The lines a list shows when it stops at its limit (B55), word for word, and
 * each line's number is the limit its list really reads.
 */
describe('list limit lines', () => {
  it('says the approved sentences', () => {
    expect(UOM_LIST_LIMIT_COPY).toBe('Showing the first 1,000 units of measure.');
    expect(VENDOR_MAPPINGS_LIST_LIMIT_COPY).toBe('Showing the first 1,000 vendor mappings.');
    expect(RACKS_LIST_LIMIT_COPY).toBe('Showing the first 1,000 racks.');
    expect(CALENDAR_EVENTS_LIMIT_COPY).toBe(
      'This month has more than 500 events. Only the first 500 are shown.',
    );
  });

  it('names the limit each list reads', () => {
    const admin = ADMIN_LIST_LIMIT.toLocaleString('en-US');
    for (const line of [UOM_LIST_LIMIT_COPY, VENDOR_MAPPINGS_LIST_LIMIT_COPY, RACKS_LIST_LIMIT_COPY]) {
      expect(line).toContain(`the first ${admin} `);
    }
    expect(CALENDAR_EVENTS_LIMIT_COPY).toContain(`more than ${CALENDAR_EVENTS_LIMIT} events`);
    expect(CALENDAR_EVENTS_LIMIT_COPY).toContain(`the first ${CALENDAR_EVENTS_LIMIT} are`);
  });
});
