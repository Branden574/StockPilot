import 'server-only';

import { isIP } from 'node:net';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { keepAlive } from '@/server/services/lib/defer';

/**
 * The published list of anonymizing-network exit addresses, held in memory,
 * for one question asked at sign-in: did this sign-in come from one of them?
 * Record only: a match writes one security event and marks the sign-in alert
 * that is written anyway (lib/auth/login-device.ts,
 * server/security/sign-in-alert-events.ts). Nothing is refused or held.
 *
 * WHERE THE LIST COMES FROM: the stored copy, one row of
 * public.sign_in_network_list (migration 0489), which only the daily cron
 * writes (the refresh module beside this one, from the ssl-check cron).
 * THIS MODULE NEVER CALLS THE LIST'S SOURCE: every instance reads the stored
 * copy with the service-role client (named columns), checks it as strictly as
 * the cron checked the source's answer, and keeps it in memory under a
 * registered symbol on globalThis, so every copy of this module in one
 * instance shares one list.
 *
 * WHEN IT IS READ: in the background, the first time an instance is asked and
 * has no copy, or has one it read more than STORE_RELOAD_AFTER_MS ago. The
 * sign-in that asked is answered from what is in hand ('unknown' with
 * nothing) and never waits for the read. A failed read keeps the copy in hand
 * and is not tried again on this instance for RETRY_AFTER_FAILURE_MS.
 *
 * HOW OLD IT MAY BE: STALE_AFTER_MS counted from the stored fetched_at (when
 * the cron fetched it), not from when this instance read it. Past it every
 * answer is 'unknown' until a newer copy is read.
 *
 * NO STORED COPY: a missing table (a web release ahead of its migration), an
 * empty one, a read error or a copy that fails the check all leave every
 * sign-in 'unknown'. A missing table is reported once per instance, at the
 * info level.
 *
 * NEVER THROWS. Every report is a fixed sentence with numbers at most.
 *
 * OFF SWITCH: the server setting SECURITY_SIGN_IN_NETWORK_FLAG=off turns the
 * whole feature off (no read, no fetch, every answer 'off'). Any other value,
 * or none, leaves it on.
 */

/** The most bytes of a list's text (the source's answer, and the stored copy; 0489's check). */
export const EXIT_LIST_MAX_BYTES = 1_000_000;
/** Fewer entries than this is not a real list (0489's check). */
export const EXIT_LIST_MIN_ENTRIES = 200;
/** More entries than this is not a real list (0489's check). */
export const EXIT_LIST_MAX_ENTRIES = 20_000;
/** The largest share of non-blank lines that may fail the parse before the whole list is refused. */
export const EXIT_LIST_MAX_INVALID_SHARE = 0.01;
/** An instance reads the stored copy again when the one in hand was read this long ago. */
export const STORE_RELOAD_AFTER_MS = 3 * 60 * 60_000;
/** A list fetched this long ago is not trusted: every answer is 'unknown'. */
export const STALE_AFTER_MS = 72 * 60 * 60_000;
/** After a failed read, this instance does not try again for this long. */
export const RETRY_AFTER_FAILURE_MS = 15 * 60_000;
/**
 * How long the post-response work of a sign-in (lib/auth/login-device.ts,
 * never the sign-in's own answer) waits for this instance's first read of the
 * stored copy before it answers 'unknown'.
 */
export const COLD_START_WAIT_MS = 1_000;
/** A stored fetched_at this far ahead of this instance's clock is refused. */
export const FETCHED_AT_SKEW_MS = 5 * 60_000;

/** The stored copy (migration 0489, public.sign_in_network_list): the columns read, by name. */
export const NETWORK_LIST_COLUMNS = 'addresses, entries, fetched_at';

const REPORT_TAG = 'security.sign-in-network-list';

/** The answers of PostgREST (its schema cache) and Postgres for a table that is not there. */
const MISSING_TABLE_CODES = new Set(['PGRST205', '42P01']);

/** Whether an error is the answer for a missing table. */
export function isMissingTableError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && MISSING_TABLE_CODES.has(code);
}

export type StoredListReadReason = 'off' | 'no_store' | 'empty' | 'unreadable' | 'unusable' | 'stale';

export type StoredListReadResult =
  | { ok: true; entries: number }
  | { ok: false; reason: StoredListReadReason };

/** The answer at sign-in. Only 'match' records anything. */
export type ExitListAnswer = 'match' | 'no_match' | 'unknown' | 'off';

interface ExitListState {
  addresses: ReadonlySet<string> | null;
  /** When the copy in hand was fetched from its source (the stored fetched_at), ms since 1970. */
  fetchedAt: number | null;
  /** When this instance took the copy in hand, ms since 1970. */
  loadedAt: number | null;
  /** The read now running, shared by every caller. */
  inflight: Promise<StoredListReadResult> | null;
  /** When the last read failed, ms since 1970. */
  lastFailureAt: number | null;
  /** A missing table was reported on this instance. */
  noStoreReported: boolean;
}

const STATE_KEY = Symbol.for('stockpilot.sign-in-network-list.state.v2');
const state: ExitListState = ((globalThis as { [STATE_KEY]?: ExitListState })[STATE_KEY] ??= {
  addresses: null,
  fetchedAt: null,
  loadedAt: null,
  inflight: null,
  lastFailureAt: null,
  noStoreReported: false,
});

/** Whether the feature is on (the default). */
export function anonymizingNetworkFlagOn(): boolean {
  try {
    return (env.SECURITY_SIGN_IN_NETWORK_FLAG ?? '').trim().toLowerCase() !== 'off';
  } catch {
    return true;
  }
}

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** True for an IPv4 dotted quad with no leading zeros. */
export function isIpv4DottedQuad(text: string): boolean {
  return IPV4_RE.test(text);
}

export type ExitListParse =
  | { ok: true; addresses: Set<string> }
  | { ok: false; why: 'invalid_share' | 'too_few' | 'too_many' };

/**
 * The list's text as a set, or why it was refused. Blank lines are skipped;
 * every other line must be an IPv4 dotted quad.
 */
export function parseExitList(
  text: string,
  limits: { min: number; max: number; invalidShare: number } = {
    min: EXIT_LIST_MIN_ENTRIES,
    max: EXIT_LIST_MAX_ENTRIES,
    invalidShare: EXIT_LIST_MAX_INVALID_SHARE,
  },
): ExitListParse {
  const addresses = new Set<string>();
  let lines = 0;
  let invalid = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    lines += 1;
    if (isIpv4DottedQuad(line)) addresses.add(line);
    else invalid += 1;
  }
  if (lines > 0 && invalid / lines > limits.invalidShare) return { ok: false, why: 'invalid_share' };
  if (addresses.size < limits.min) return { ok: false, why: 'too_few' };
  if (addresses.size > limits.max) return { ok: false, why: 'too_many' };
  return { ok: true, addresses };
}

/** An address as the list spells it: IPv4 only, an IPv4-mapped IPv6 address unwrapped. */
function asListedForm(ip: string | null | undefined): string | null {
  if (typeof ip !== 'string') return null;
  const text = ip.trim().toLowerCase();
  const unwrapped = text.startsWith('::ffff:') ? text.slice(7) : text;
  return isIP(unwrapped) === 4 && isIpv4DottedQuad(unwrapped) ? unwrapped : null;
}

/**
 * The question asked at sign-in. SYNCHRONOUS: set membership in memory, no
 * network call and nothing to wait for. With no copy, or one read more than
 * STORE_RELOAD_AFTER_MS ago, a read of the stored copy is started in the
 * background (at most one at a time, and not within RETRY_AFTER_FAILURE_MS of
 * a failure); with no copy, or one fetched more than STALE_AFTER_MS ago, the
 * answer is 'unknown'. Never throws.
 */
export function anonymizingNetworkLookup(ip: string | null | undefined, now: number = Date.now()): ExitListAnswer {
  try {
    if (!anonymizingNetworkFlagOn()) return 'off';
    if (state.loadedAt === null || now - state.loadedAt > STORE_RELOAD_AFTER_MS) startBackgroundRead(now);
    if (state.addresses === null || state.fetchedAt === null || now - state.fetchedAt > STALE_AFTER_MS) {
      return 'unknown';
    }
    const listed = asListedForm(ip);
    if (listed === null) return 'no_match';
    return state.addresses.has(listed) ? 'match' : 'no_match';
  } catch {
    return 'unknown';
  }
}

/**
 * The same question, for work that runs AFTER the sign-in has been answered
 * (noteLoginDevice runs from after()/defer at every caller). On an instance
 * with no copy in hand yet, whose first read is running, it waits for that
 * read up to `waitMs` (COLD_START_WAIT_MS) and asks again; otherwise it
 * answers at once, as anonymizingNetworkLookup does. Never rejects.
 */
export async function anonymizingNetworkLookupAfterResponse(
  ip: string | null | undefined,
  waitMs: number = COLD_START_WAIT_MS,
): Promise<ExitListAnswer> {
  try {
    const first = anonymizingNetworkLookup(ip);
    const running = state.inflight;
    if (first !== 'unknown' || state.addresses !== null || running === null) return first;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      running.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    return anonymizingNetworkLookup(ip);
  } catch {
    return 'unknown';
  }
}

function startBackgroundRead(now: number): void {
  if (state.inflight) return;
  if (state.lastFailureAt !== null && now - state.lastFailureAt < RETRY_AFTER_FAILURE_MS) return;
  keepAlive(loadStoredAnonymizingNetworkList());
}

/**
 * Reads the stored copy once (the background read). One read at a time per
 * instance: a second caller shares the first one's. Never throws; a failure
 * keeps the copy in hand.
 */
export function loadStoredAnonymizingNetworkList(): Promise<StoredListReadResult> {
  if (!anonymizingNetworkFlagOn()) return Promise.resolve({ ok: false, reason: 'off' });
  if (state.inflight) return state.inflight;
  const run = readOnce()
    .catch((): StoredListReadResult => ({ ok: false, reason: 'unreadable' }))
    .then((result) => {
      if (!result.ok) state.lastFailureAt = Date.now();
      return result;
    })
    .finally(() => {
      state.inflight = null;
    });
  state.inflight = run;
  return run;
}

async function readOnce(): Promise<StoredListReadResult> {
  const { data, error } = await createAdminClient()
    .from('sign_in_network_list')
    .select(NETWORK_LIST_COLUMNS)
    .eq('id', true)
    .maybeSingle();
  if (error) {
    if (isMissingTableError(error)) {
      noteNoStore();
      return { ok: false, reason: 'no_store' };
    }
    void reportError(new Error('The stored sign-in network list could not be read'), {
      tag: REPORT_TAG,
      level: 'warning',
    });
    return { ok: false, reason: 'unreadable' };
  }
  if (data === null || data === undefined) return { ok: false, reason: 'empty' };
  const checked = checkStoredCopy(data as Record<string, unknown>, Date.now());
  if (!checked.ok) {
    if (checked.reason === 'unusable') {
      void reportError(new Error('The stored sign-in network list was not usable; the copy in hand is kept'), {
        tag: REPORT_TAG,
        level: 'warning',
      });
    }
    return checked;
  }
  takeList(checked.addresses, checked.fetchedAt);
  return { ok: true, entries: checked.addresses.size };
}

/**
 * The stored row checked as strictly as the source's answer: the text within
 * EXIT_LIST_MAX_BYTES and through parseExitList, the stored count equal to
 * the parse's, and a fetched_at that is a time, not ahead of this instance's
 * clock by more than FETCHED_AT_SKEW_MS, and not past STALE_AFTER_MS.
 */
export function checkStoredCopy(
  row: Record<string, unknown>,
  now: number,
):
  | { ok: true; addresses: Set<string>; fetchedAt: number }
  | { ok: false; reason: 'unusable' | 'stale' } {
  const text = row.addresses;
  const entries = row.entries;
  const fetched = typeof row.fetched_at === 'string' ? Date.parse(row.fetched_at) : Number.NaN;
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > EXIT_LIST_MAX_BYTES) {
    return { ok: false, reason: 'unusable' };
  }
  if (!Number.isInteger(entries) || !Number.isFinite(fetched) || fetched > now + FETCHED_AT_SKEW_MS) {
    return { ok: false, reason: 'unusable' };
  }
  const parsed = parseExitList(text);
  if (!parsed.ok || parsed.addresses.size !== entries) return { ok: false, reason: 'unusable' };
  if (now - fetched > STALE_AFTER_MS) return { ok: false, reason: 'stale' };
  return { ok: true, addresses: parsed.addresses, fetchedAt: fetched };
}

/** One info line per instance for a missing table (a web release ahead of its migration). */
export function noteNoStore(): void {
  if (state.noStoreReported) return;
  state.noStoreReported = true;
  void reportError(new Error('The stored sign-in network list is not there yet'), {
    tag: REPORT_TAG,
    level: 'info',
  });
}

/**
 * Puts a checked list in hand on this instance, with when its source was
 * fetched. Called by this module's read, and by the cron's refresh after it
 * checked the source's answer.
 */
export function takeList(addresses: ReadonlySet<string>, fetchedAt: number): void {
  state.addresses = addresses;
  state.fetchedAt = fetchedAt;
  state.loadedAt = Date.now();
  state.lastFailureAt = null;
}

/** For tests only: forget the list and every clock. */
export function resetAnonymizingNetworkListForTests(): void {
  state.addresses = null;
  state.fetchedAt = null;
  state.loadedAt = null;
  state.inflight = null;
  state.lastFailureAt = null;
  state.noStoreReported = false;
}
