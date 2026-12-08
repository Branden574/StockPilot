import { afterEach, describe, expect, it } from 'vitest';

import { REAL_DTF, restoreIntl } from '../time/__fixtures__/hermes-like-intl';
import { resolveOrgTimezone } from '../time/org-timezone';
import {
  formatMovementWhen,
  MOVEMENT_WHEN_OPTIONS,
} from './movement-when';

/**
 * L7 (owner decision Q1, 2026-10-05): movement times use the ORGANIZATION's
 * time zone on the web and the phone, like counts, exceptions and orders.
 * They used to print in the viewer's zone, so a movement near midnight showed
 * one day on the Movements page and another on a count card.
 */
describe('movement times in the organization zone (L7)', () => {
  // 05:30 UTC on 5 October is 22:30 on 4 October in Los Angeles and 14:30 on
  // 5 October in Tokyo: the calendar day depends on the zone.
  const LATE = '2026-10-05T05:30:00.000Z';

  it('prints the date and time in the zone it is given, never the runtime zone', () => {
    expect(formatMovementWhen(LATE, 'America/Los_Angeles')).toBe('Oct 4, 2026, 10:30 PM');
    expect(formatMovementWhen(LATE, 'UTC')).toBe('Oct 5, 2026, 5:30 AM');
    expect(formatMovementWhen(LATE, 'Asia/Tokyo')).toBe('Oct 5, 2026, 2:30 PM');
  });

  it('a zone that did not arrive, or one the runtime does not know, uses core’s documented default', () => {
    expect(formatMovementWhen(LATE, null)).toBe('Oct 4, 2026, 10:30 PM');
    expect(formatMovementWhen(LATE, undefined)).toBe('Oct 4, 2026, 10:30 PM');
    expect(formatMovementWhen(LATE, 'Not/AZone')).toBe('Oct 4, 2026, 10:30 PM');
  });

  it('a value that is not a date gives null, so a surface renders nothing', () => {
    expect(formatMovementWhen('not a date', 'UTC')).toBeNull();
    expect(formatMovementWhen('', 'UTC')).toBeNull();
  });

  it('keeps the shape the viewer-zone text had, so only the zone changes', () => {
    expect(MOVEMENT_WHEN_OPTIONS).toEqual({
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    // Plain spaces: Hermes and newer ICU put U+202F before AM/PM.
    expect(formatMovementWhen(LATE, 'UTC')).not.toMatch(/[  ]/);
  });
});

/**
 * Slice 3 review (2026-10-24): the web Movements page formats every row of its
 * instant ledger on the server, up to 1,000, through formatMovementWhen. It
 * built two Intl formatters per row (about 50 to 80 ms per visit, measured);
 * the formatters are now built once per zone (core formatOrgDateTime).
 */
describe('a whole ledger builds its formatters once (slice 3 review, 2026-10-24)', () => {
  afterEach(() => {
    restoreIntl();
  });

  it('1,000 movements in the organization zone build two Intl formatters, not two per row', () => {
    const zone = 'Asia/Tokyo';
    resolveOrgTimezone(zone);
    const start = Date.parse('2026-10-05T05:30:00.000Z');
    const isos = Array.from({ length: 1000 }, (_, i) => new Date(start + i * 3_600_000).toISOString());
    let built = 0;
    class CountingDateTimeFormat {
      private readonly real: Intl.DateTimeFormat;
      constructor(locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
        built += 1;
        this.real = new REAL_DTF(locales, options);
      }
      format(date?: Date | number): string {
        return this.real.format(date);
      }
    }
    Object.defineProperty(Intl, 'DateTimeFormat', {
      value: CountingDateTimeFormat,
      configurable: true,
      writable: true,
    });
    const labels = isos.map((iso) => formatMovementWhen(iso, zone));
    expect(built).toBe(2);
    expect(labels[0]).toBe('Oct 5, 2026, 2:30 PM');
    // 999 hours (41 days and 15 hours) later: 5:30 AM on 16 November in
    // Tokyo, which keeps no daylight saving.
    expect(labels[999]).toBe('Nov 16, 2026, 5:30 AM');
  });
});
