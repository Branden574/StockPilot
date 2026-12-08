import { describe, expect, it } from 'vitest';

import {
  agendaDay,
  eventEndAt,
  eventStartAt,
  formatEventEnd,
  formatEventStart,
  formatPoImportDate,
} from './org-zone-times';

// Made-up dates. The zones are chosen so none of them is the zone a test
// machine is likely to run in; every instant below is written in UTC so the
// answer does not depend on the machine's own zone.
const NEW_YORK = 'America/New_York';
const AUCKLAND = 'Pacific/Auckland';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

describe('eventStartAt: the wall clock typed is the organization zone clock', () => {
  it('9:00 today in New York is 14:00 UTC in winter, whatever the phone zone', () => {
    // 2027-01-20 20:00 UTC is 15:00 in New York, the same day.
    const now = new Date('2027-01-20T20:00:00Z');
    expect(iso(eventStartAt(now, '0', '09:00', false, NEW_YORK))).toBe('2027-01-20T14:00:00.000Z');
  });

  it('the organization day, not the phone day, is "today"', () => {
    // 2027-01-21 03:00 UTC: still Jan 20 in New York (22:00), already Jan 21 in Auckland.
    const now = new Date('2027-01-21T03:00:00Z');
    expect(iso(eventStartAt(now, '0', '09:00', false, NEW_YORK))).toBe('2027-01-20T14:00:00.000Z');
    expect(iso(eventStartAt(now, '0', '09:00', false, AUCKLAND))).toBe('2027-01-20T20:00:00.000Z');
    // Auckland's Jan 21 is 16:00 on Jan 21 NZ time = 2027-01-20T20:00Z (NZDT, +13).
  });

  it('days from today counts calendar days in the organization zone', () => {
    const now = new Date('2027-01-31T20:00:00Z');
    expect(iso(eventStartAt(now, '1', '09:00', false, NEW_YORK))).toBe('2027-02-01T14:00:00.000Z');
  });

  it('refuses a negative or unreadable day count and an unreadable time', () => {
    const now = new Date('2027-01-20T20:00:00Z');
    expect(eventStartAt(now, '-1', '09:00', false, NEW_YORK)).toBeNull();
    expect(eventStartAt(now, 'x', '09:00', false, NEW_YORK)).toBeNull();
    expect(eventStartAt(now, '0', 'nine', false, NEW_YORK)).toBeNull();
    expect(eventStartAt(now, '0', '25:00', false, NEW_YORK)).toBeNull();
  });

  it('an all-day event starts at midnight of the organization day', () => {
    const now = new Date('2027-01-20T20:00:00Z');
    expect(iso(eventStartAt(now, '0', '09:00', true, NEW_YORK))).toBe('2027-01-20T05:00:00.000Z');
  });
});

describe('daylight saving: the day the clocks spring forward (a skipped hour)', () => {
  // New York, 2027-03-14: 02:00 jumps to 03:00. 02:30 never happens.
  const now = new Date('2027-03-13T20:00:00Z'); // 15:00 on Mar 13 in New York

  it('a time inside the skipped hour is refused, as an unreadable time is', () => {
    expect(eventStartAt(now, '1', '02:30', false, NEW_YORK)).toBeNull();
  });

  it('the hour before and the hour after resolve to the right offsets', () => {
    expect(iso(eventStartAt(now, '1', '01:30', false, NEW_YORK))).toBe('2027-03-14T06:30:00.000Z'); // EST
    expect(iso(eventStartAt(now, '1', '03:30', false, NEW_YORK))).toBe('2027-03-14T07:30:00.000Z'); // EDT
  });

  it('a day count that crosses the change keeps the wall clock', () => {
    // Mar 13 is EST, Mar 14 9:00 is EDT: 13:00 UTC, not 14:00.
    expect(iso(eventStartAt(now, '1', '09:00', false, NEW_YORK))).toBe('2027-03-14T13:00:00.000Z');
  });

  it('an all-day event on that day is 23 hours long', () => {
    const start = eventStartAt(now, '1', '09:00', true, NEW_YORK);
    expect(iso(start)).toBe('2027-03-14T05:00:00.000Z');
    expect(iso(eventEndAt(start, '1', true, NEW_YORK))).toBe('2027-03-15T03:59:59.000Z');
  });

  it('a duration that spans the jump is elapsed time', () => {
    const start = eventStartAt(now, '1', '01:30', false, NEW_YORK);
    // 01:30 EST + 1 hour = 03:30 EDT.
    expect(iso(eventEndAt(start, '1', false, NEW_YORK))).toBe('2027-03-14T07:30:00.000Z');
    expect(formatEventEnd(eventEndAt(start, '1', false, NEW_YORK) as Date, NEW_YORK, 'en-US')).toMatch(/3:30/);
  });
});

describe('daylight saving: the day the clocks fall back (a repeated hour)', () => {
  // New York, 2027-11-07: 02:00 EDT returns to 01:00 EST; 01:30 happens twice.
  const now = new Date('2027-11-06T20:00:00Z');

  it('a time in the repeated hour resolves to one of its two instants, deterministically', () => {
    const a = eventStartAt(now, '1', '01:30', false, NEW_YORK);
    const b = eventStartAt(now, '1', '01:30', false, NEW_YORK);
    expect(a).not.toBeNull();
    expect(iso(a)).toBe(iso(b));
    expect(['2027-11-07T05:30:00.000Z', '2027-11-07T06:30:00.000Z']).toContain(iso(a));
    // Either way it reads back as 1:30 on Nov 7 in the organization zone.
    expect(formatEventStart(a as Date, false, NEW_YORK, 'en-US')).toMatch(/Nov 7, 2027.*1:30/);
  });

  it('a duration that spans the repeat is elapsed time', () => {
    const start = eventStartAt(now, '1', '00:30', false, NEW_YORK); // 00:30 EDT = 04:30Z
    expect(iso(start)).toBe('2027-11-07T04:30:00.000Z');
    // 2 hours later is 06:30Z = 01:30 EST.
    const end = eventEndAt(start, '2', false, NEW_YORK) as Date;
    expect(iso(end)).toBe('2027-11-07T06:30:00.000Z');
    expect(formatEventEnd(end, NEW_YORK, 'en-US')).toMatch(/1:30/);
  });

  it('an all-day event on that day is 25 hours long', () => {
    const start = eventStartAt(now, '1', '09:00', true, NEW_YORK);
    expect(iso(start)).toBe('2027-11-07T04:00:00.000Z');
    expect(iso(eventEndAt(start, '1', true, NEW_YORK))).toBe('2027-11-08T04:59:59.000Z');
  });

  it('a nine o\'clock event after the change is on the new offset', () => {
    expect(iso(eventStartAt(now, '1', '09:00', false, NEW_YORK))).toBe('2027-11-07T14:00:00.000Z');
  });
});

describe('no zone known yet: today\'s behaviour, the phone clock', () => {
  it('builds the start and end from the phone\'s own clock', () => {
    const now = new Date(2027, 5, 10, 8, 0, 0);
    const start = eventStartAt(now, '2', '09:15', false, null) as Date;
    expect(start.getFullYear()).toBe(2027);
    expect(start.getMonth()).toBe(5);
    expect(start.getDate()).toBe(12);
    expect(start.getHours()).toBe(9);
    expect(start.getMinutes()).toBe(15);
    const end = eventEndAt(start, '1.5', false, null) as Date;
    expect(end.getTime() - start.getTime()).toBe(90 * 60 * 1000);
    const day = eventStartAt(now, '0', '09:00', true, null) as Date;
    expect([day.getHours(), day.getMinutes(), day.getSeconds()]).toEqual([0, 0, 0]);
    const dayEnd = eventEndAt(day, '1', true, null) as Date;
    expect([dayEnd.getHours(), dayEnd.getMinutes(), dayEnd.getSeconds()]).toEqual([23, 59, 59]);
  });
});

describe('eventEndAt', () => {
  it('is null without a start, for a zero or unreadable duration', () => {
    const start = new Date('2027-01-20T14:00:00Z');
    expect(eventEndAt(null, '1', false, NEW_YORK)).toBeNull();
    expect(eventEndAt(start, '0', false, NEW_YORK)).toBeNull();
    expect(eventEndAt(start, 'x', false, NEW_YORK)).toBeNull();
  });
});

describe('formatEventStart: shown in the organization zone', () => {
  it('shows 9:00 for a 9:00 New York event while the phone could be anywhere', () => {
    const at = new Date('2027-01-20T14:00:00Z');
    expect(formatEventStart(at, false, NEW_YORK, 'en-US')).toMatch(/Jan 20, 2027.*9:00/);
    expect(formatEventStart(at, false, AUCKLAND, 'en-US')).toMatch(/Jan 21, 2027.*3:00/);
  });

  it('an all-day event shows the date only', () => {
    const at = new Date('2027-01-20T05:00:00Z');
    expect(formatEventStart(at, true, NEW_YORK, 'en-US')).toBe('Jan 20, 2027');
  });
});

describe('agendaDay: the agenda card in the organization zone', () => {
  it('month, day and time are the organization zone\'s', () => {
    // 2027-02-01 03:30 UTC is Jan 31, 22:30 in New York.
    const at = new Date('2027-02-01T03:30:00Z');
    const now = new Date('2027-01-10T12:00:00Z');
    const d = agendaDay(at, false, now, NEW_YORK, 'en-US');
    expect(d.month).toBe('Jan');
    expect(d.day).toBe(31);
    expect(d.time).toBe('10:30 PM');
  });

  it('an all-day event says "all day"', () => {
    const at = new Date('2027-01-20T05:00:00Z');
    expect(agendaDay(at, true, new Date('2027-01-10T12:00:00Z'), NEW_YORK, 'en-US').time).toBe('all day');
  });

  it('today and tomorrow follow the organization day', () => {
    // Now: 2027-01-21 03:00 UTC = Jan 20 22:00 in New York, Jan 21 16:00 in Auckland.
    const now = new Date('2027-01-21T03:00:00Z');
    const jan20Noon = new Date('2027-01-20T17:00:00Z'); // Jan 20 noon in New York
    const jan21Noon = new Date('2027-01-21T17:00:00Z');
    expect(agendaDay(jan20Noon, false, now, NEW_YORK, 'en-US')).toMatchObject({ isToday: true, isTomorrow: false });
    expect(agendaDay(jan21Noon, false, now, NEW_YORK, 'en-US')).toMatchObject({ isToday: false, isTomorrow: true });
    // For an Auckland organization, the same instant is Jan 21 (today) at 6 AM next day.
    expect(agendaDay(jan21Noon, false, now, AUCKLAND, 'en-US').isToday).toBe(false);
  });

  it('tomorrow is the next calendar day across a clock change, not 24 hours on', () => {
    // Mar 13 2027, 23:30 in New York (EST); Mar 14 is 23 hours long.
    const now = new Date('2027-03-14T04:30:00Z');
    const mar14Late = new Date('2027-03-15T03:00:00Z'); // Mar 14 23:00 EDT
    expect(agendaDay(mar14Late, false, now, NEW_YORK, 'en-US').isTomorrow).toBe(true);
  });

  it('no zone known: the phone\'s own day', () => {
    const now = new Date(2027, 5, 10, 8, 0, 0);
    const at = new Date(2027, 5, 10, 17, 0, 0);
    const d = agendaDay(at, false, now, null, 'en-US');
    expect(d.isToday).toBe(true);
    expect(d.day).toBe(10);
  });
});

describe("formatPoImportDate: a PO import's created date in the organization zone", () => {
  it('a date near midnight falls on the organization day, not the phone day', () => {
    // 2027-01-21 03:30 UTC: Jan 20 in New York (22:30), Jan 21 in Auckland (16:30).
    const at = new Date('2027-01-21T03:30:00Z');
    expect(formatPoImportDate(at, NEW_YORK, 'en-US')).toBe('Jan 20, 2027');
    expect(formatPoImportDate(at, AUCKLAND, 'en-US')).toBe('Jan 21, 2027');
  });

  it('keeps the same style: short month, day, year', () => {
    expect(formatPoImportDate(new Date('2027-07-04T16:00:00Z'), NEW_YORK, 'en-US')).toBe(
      'Jul 4, 2027',
    );
  });

  it('follows the clock change: 00:30 on the first summer-time day is that day', () => {
    // New York springs forward 2027-03-14 at 07:00 UTC. 04:30 UTC on Mar 15 is
    // 00:30 EDT on Mar 15 (it would read Mar 14 at the winter offset).
    expect(formatPoImportDate(new Date('2027-03-15T04:30:00Z'), NEW_YORK, 'en-US')).toBe(
      'Mar 15, 2027',
    );
    // 04:30 UTC on Mar 14 is still Mar 13 at 23:30 EST.
    expect(formatPoImportDate(new Date('2027-03-14T04:30:00Z'), NEW_YORK, 'en-US')).toBe(
      'Mar 13, 2027',
    );
  });

  it('follows the clock change back in autumn too', () => {
    // New York falls back 2027-11-07 at 06:00 UTC. 04:30 UTC Nov 8 is 23:30 EST Nov 7.
    expect(formatPoImportDate(new Date('2027-11-08T04:30:00Z'), NEW_YORK, 'en-US')).toBe(
      'Nov 7, 2027',
    );
  });

  it('no zone known yet: the phone clock, as before', () => {
    const at = new Date('2027-01-21T03:30:00Z');
    expect(formatPoImportDate(at, null, 'en-US')).toBe(
      at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    );
  });
});
