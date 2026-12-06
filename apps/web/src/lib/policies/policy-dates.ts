/**
 * Policy sign-off: dates said in words, in the organization's time zone, on
 * the server (the pages and the record), so the words a member and an admin
 * read do not move with the viewer's clock or the server's. An instant that
 * cannot be read is said as "an unknown date", never as a guess.
 */

const UNKNOWN = 'an unknown date';

function valid(iso: string | null | undefined): Date | null {
  if (typeof iso !== 'string' || iso.length === 0) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function format(d: Date, timeZone: string, opts: Intl.DateTimeFormatOptions): string {
  try {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone }).format(d);
  } catch {
    // A zone this engine does not know: UTC, named as such.
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }).format(d);
  }
}

/** "Nov 27, 2026". */
export function policyDay(iso: string | null | undefined, timeZone: string): string {
  const d = valid(iso);
  return d ? format(d, timeZone, { year: 'numeric', month: 'short', day: 'numeric' }) : UNKNOWN;
}

/** "Nov 27, 2026, 3:04 PM PST". */
export function policyWhen(iso: string | null | undefined, timeZone: string): string {
  const d = valid(iso);
  return d
    ? format(d, timeZone, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      })
    : UNKNOWN;
}
