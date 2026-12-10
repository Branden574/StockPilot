import { resolveOrgTimezone, zonedParts } from '@stockpilot/core';

/**
 * The calendar day (YYYY-MM-DD) an instant falls on in the organization's zone.
 * N90: the ONE place Item cost history decides a day, so the since/until range
 * and the Date column of the page, CSV and Excel (and the PDF's formatter) agree.
 * A date-only value is already a calendar day and is returned as is (reading it
 * as UTC midnight would move it a day west of UTC). An unparseable value, or no
 * zone, falls back to its first ten characters. An unknown zone is Pacific, as
 * resolveOrgTimezone says everywhere.
 */
export function orgDayOf(iso: string, zone: string | null | undefined): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const t = new Date(iso);
  if (zone === null || zone === undefined || Number.isNaN(t.getTime())) return iso.slice(0, 10);
  const p = zonedParts(t, resolveOrgTimezone(zone));
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
