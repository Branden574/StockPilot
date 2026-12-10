import { describe, expect, it } from 'vitest';

import { orgDayOf } from './org-day';

describe('orgDayOf (N90)', () => {
  it('is the day in the zone: 8 pm Eastern on Dec 9 is Dec 9, not the UTC Dec 10', () => {
    expect(orgDayOf('2026-12-10T01:00:00Z', 'America/New_York')).toBe('2026-12-09');
    expect(orgDayOf('2026-12-10T01:00:00Z', 'UTC')).toBe('2026-12-10');
    expect(orgDayOf('2026-12-10T01:00:00Z', 'Australia/Sydney')).toBe('2026-12-10');
  });
  it('is right either side of the DST changes', () => {
    expect(orgDayOf('2026-03-08T04:59:00Z', 'America/New_York')).toBe('2026-03-07');
    expect(orgDayOf('2026-03-08T05:00:00Z', 'America/New_York')).toBe('2026-03-08');
    expect(orgDayOf('2026-11-02T04:59:00Z', 'America/New_York')).toBe('2026-11-01');
    expect(orgDayOf('2026-11-02T05:00:00Z', 'America/New_York')).toBe('2026-11-02');
  });
  it('a date-only value is that day; an unknown or blank zone is Pacific; no zone or a bad date keeps the first ten characters', () => {
    expect(orgDayOf('2026-12-09', 'America/New_York')).toBe('2026-12-09');
    expect(orgDayOf('2026-12-10T05:00:00Z', 'Not/AZone')).toBe('2026-12-09');
    expect(orgDayOf('2026-12-10T05:00:00Z', '  ')).toBe('2026-12-09');
    expect(orgDayOf('2026-12-10T01:00:00Z', undefined)).toBe('2026-12-10');
    expect(orgDayOf('garbage-in', 'UTC')).toBe('garbage-in'.slice(0, 10));
  });
});
