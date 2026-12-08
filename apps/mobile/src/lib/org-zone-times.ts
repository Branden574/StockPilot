import { resolveOrgTimezone, wallClockToInstant, zonedParts } from '@stockpilot/core';

/**
 * Schedule times in the ORGANIZATION's time zone (B35), so an event typed as
 * 9:00 is saved as 9:00 there and the agenda shows the same time the web
 * does, whatever zone the phone is set to.
 *
 * `zone` is organizations.timezone as the screen read it (readOrgTimeZone,
 * learned the way the Receive screen learns it: receive-overdue.ts
 * nextKnownOrgZone), passed through core's resolveOrgTimezone here so an
 * unset or unrecognised value reads as core's documented default zone, never
 * throws out of a render. `null` means the zone has not been read yet: every
 * function then does what the screens did before (the phone's own clock and
 * zone).
 *
 * Pure: no React Native import, so it is tested on its own.
 */

/** A calendar day, as year/month/day. */
interface Day {
  year: number;
  month: number;
  day: number;
}

/** The day `at` falls on in `zone` (the phone's own zone for null). */
function dayOf(at: Date, zone: string | null): Day {
  if (zone === null) {
    return { year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate() };
  }
  const p = zonedParts(at, resolveOrgTimezone(zone));
  return { year: p.year, month: p.month, day: p.day };
}

/** `days` calendar days after `from` (calendar arithmetic, never 24-hour steps). */
function addDays(from: Day, days: number): Day {
  const d = new Date(Date.UTC(from.year, from.month - 1, from.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function sameDay(a: Day, b: Day): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

/**
 * The instant for `day` at `hour`:`minute` in `zone`. A time that never
 * happens in the zone (the skipped hour when the clocks go forward) is null
 * for a timed event, as an unreadable time is; midnight for an all-day event
 * is always an instant (the arithmetic of the zone's offset, unchecked).
 */
function instantAt(
  day: Day,
  hour: number,
  minute: number,
  zone: string,
  strict: boolean,
): Date | null {
  const ms = wallClockToInstant({ ...day, hour, minute }, resolveOrgTimezone(zone), { strict });
  return ms === null ? null : new Date(ms);
}

/**
 * When the event starts. `daysFromNow` and `timeOfDay` are the two boxes as
 * typed ("0", "09:00"); an all-day event starts at midnight of its day. Null
 * for a negative or unreadable day count, an unreadable time, or a time the
 * zone skips.
 */
export function eventStartAt(
  now: Date,
  daysFromNow: string,
  timeOfDay: string,
  allDay: boolean,
  zone: string | null,
): Date | null {
  const days = parseInt(daysFromNow, 10);
  if (Number.isNaN(days) || days < 0) return null;
  if (zone === null) {
    const d = new Date(now.getTime());
    d.setDate(d.getDate() + days);
    if (allDay) {
      d.setHours(0, 0, 0, 0);
      return d;
    }
    const [hh, mm] = timeOfDay.split(':').map((x) => parseInt(x, 10));
    if (Number.isNaN(hh) || Number.isNaN(mm)) return null;
    d.setHours(hh as number, mm as number, 0, 0);
    return d;
  }
  const day = addDays(dayOf(now, zone), days);
  if (allDay) return instantAt(day, 0, 0, zone, false);
  const [hh, mm] = timeOfDay.split(':').map((x) => parseInt(x, 10));
  if (hh === undefined || mm === undefined || Number.isNaN(hh) || Number.isNaN(mm)) return null;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return instantAt(day, hh, mm, zone, true);
}

/**
 * When the event ends: the last second of its day for an all-day event, else
 * the start plus the duration in hours (elapsed time, so a duration across a
 * clock change is that many real hours). Null without a start or for an
 * unreadable or non-positive duration.
 */
export function eventEndAt(
  startsAt: Date | null,
  durationHours: string,
  allDay: boolean,
  zone: string | null,
): Date | null {
  if (!startsAt) return null;
  if (allDay) {
    if (zone === null) {
      const d = new Date(startsAt);
      d.setHours(23, 59, 59, 0);
      return d;
    }
    const lastMinute = instantAt(dayOf(startsAt, zone), 23, 59, zone, false);
    return lastMinute ? new Date(lastMinute.getTime() + 59 * 1000) : null;
  }
  const hrs = parseFloat(durationHours);
  if (Number.isNaN(hrs) || hrs <= 0) return null;
  return new Date(startsAt.getTime() + hrs * 60 * 60 * 1000);
}

function tz(zone: string | null): { timeZone?: string } {
  return zone === null ? {} : { timeZone: resolveOrgTimezone(zone) };
}

/** The New event line's start: the date, and the time unless all-day. */
export function formatEventStart(
  at: Date,
  allDay: boolean,
  zone: string | null,
  locale?: string,
): string {
  return at.toLocaleString(locale, {
    dateStyle: 'medium',
    timeStyle: allDay ? undefined : 'short',
    ...tz(zone),
  });
}

/** The New event line's end time. */
export function formatEventEnd(at: Date, zone: string | null, locale?: string): string {
  return at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', ...tz(zone) });
}

/** A PO import's created date (short month, day, year) in the organization zone. */
export function formatPoImportDate(at: Date, zone: string | null, locale?: string): string {
  return at.toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...tz(zone),
  });
}

/** What an agenda card's date block shows, and whether it is today or tomorrow. */
export interface AgendaDay {
  month: string;
  day: number;
  /** The time, or "all day". */
  time: string;
  isToday: boolean;
  isTomorrow: boolean;
}

export function agendaDay(
  at: Date,
  allDay: boolean,
  now: Date,
  zone: string | null,
  locale?: string,
): AgendaDay {
  const eventDay = dayOf(at, zone);
  const today = dayOf(now, zone);
  return {
    month: at.toLocaleDateString(locale, { month: 'short', ...tz(zone) }),
    day: eventDay.day,
    time: allDay
      ? 'all day'
      : at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', ...tz(zone) }),
    isToday: sameDay(eventDay, today),
    isTomorrow: sameDay(eventDay, addDays(today, 1)),
  };
}
