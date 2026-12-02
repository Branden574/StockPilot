import 'server-only';

import { isIP } from 'node:net';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { keepAlive } from '@/server/services/lib/defer';

/**
 * The published list of Tor exit addresses, held in memory, for one question
 * asked at sign-in: did this sign-in come from one of them? Record-only
 * (stage 1): a match writes one security event (lib/auth/login-device.ts,
 * server/security/sign-in-alert-events.ts) and changes nothing else.
 *
 * THE SOURCE is a fixed address of the Tor Project (CC0 data): plain text,
 * one IPv4 address per line. Nothing from a request is ever part of the call.
 *
 * WHERE THE LIST LIVES: in this server instance's memory only, under a
 * registered symbol on globalThis, so every copy of this module in one
 * instance shares one list (the security-events recorder does the same). No
 * table and no shared cache: the app has no runtime cache of its own, and
 * Next's data cache is not used in Server Action paths (lib/dashboard/
 * cached-org.ts). So each instance loads the list itself.
 *
 * WHEN IT IS LOADED:
 *   - once a day by the daily ssl-check cron (refreshAnonymizingNetworkList,
 *     beside the scanner library refresh), which refreshes the instance that
 *     serves it;
 *   - lazily, in the background, the first time an instance is asked and has
 *     no list, or has one older than REFRESH_AFTER_MS. The sign-in that asked
 *     is answered 'unknown' (no match) and never waits for the load.
 *   A failed load keeps the last good list and is not tried again on this
 *   instance for RETRY_AFTER_FAILURE_MS. A list older than STALE_AFTER_MS is
 *   never trusted: every answer is 'unknown' until a load succeeds.
 *
 * THE FETCH: https only, the fixed host, redirects refused, a time limit, a
 * cap on the size of the answer, no cookies, a plain User-Agent that names
 * nobody. THE PARSE is strict: each non-blank line must be an IPv4 dotted
 * quad; a list with more than a small share of other lines, or with too few
 * or too many entries, is refused as a whole and the last good list is kept.
 *
 * NEVER THROWS. Every report is a fixed sentence with numbers at most.
 *
 * OFF SWITCH: the server setting SECURITY_SIGN_IN_NETWORK_FLAG=off turns the
 * whole feature off (no load, no fetch, every answer 'off'). Any other value,
 * or none, leaves it on.
 */

/** The published list. Fixed: never built from anything a request carries. */
export const EXIT_LIST_URL = 'https://check.torproject.org/torbulkexitlist';
const EXIT_LIST_HOST = 'check.torproject.org';
/** A plain agent that names no customer, no user and no contact. */
export const EXIT_LIST_USER_AGENT = 'list-refresh/1.0';

/** How long the source has to answer, body included. */
export const EXIT_LIST_TIMEOUT_MS = 5_000;
/** The most bytes of an answer read; a larger answer is refused. */
export const EXIT_LIST_MAX_BYTES = 1_000_000;
/** Fewer entries than this is not a real list. */
export const EXIT_LIST_MIN_ENTRIES = 200;
/** More entries than this is not a real list. */
export const EXIT_LIST_MAX_ENTRIES = 20_000;
/** The largest share of non-blank lines that may fail the parse before the whole list is refused. */
export const EXIT_LIST_MAX_INVALID_SHARE = 0.01;
/** A list this old is refreshed in the background when asked. */
export const REFRESH_AFTER_MS = 24 * 60 * 60_000;
/** A list this old is not trusted: every answer is 'unknown'. */
export const STALE_AFTER_MS = 72 * 60 * 60_000;
/** After a failed load, this instance does not try again for this long. */
export const RETRY_AFTER_FAILURE_MS = 60 * 60_000;

const REPORT_TAG = 'security.sign-in-network-list';

export type ExitListRefreshReason =
  | 'off'
  | 'refused'
  | 'redirected'
  | 'unreachable'
  | 'timeout'
  | 'too_large'
  | 'unusable';

export type ExitListRefreshResult =
  | { ok: true; entries: number }
  | { ok: false; reason: ExitListRefreshReason };

/** The answer at sign-in. Only 'match' records anything. */
export type ExitListAnswer = 'match' | 'no_match' | 'unknown' | 'off';

interface ExitListState {
  addresses: ReadonlySet<string> | null;
  /** When the list in hand was loaded, ms since 1970. */
  loadedAt: number | null;
  /** The load now running, shared by every caller. */
  inflight: Promise<ExitListRefreshResult> | null;
  /** When the last load failed, ms since 1970. */
  lastFailureAt: number | null;
}

const STATE_KEY = Symbol.for('stockpilot.sign-in-network-list.state.v1');
const state: ExitListState = ((globalThis as { [STATE_KEY]?: ExitListState })[STATE_KEY] ??= {
  addresses: null,
  loadedAt: null,
  inflight: null,
  lastFailureAt: null,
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
 * network call and nothing to wait for. With no list, or one past
 * REFRESH_AFTER_MS, a load is started in the background (at most one at a
 * time, and not within RETRY_AFTER_FAILURE_MS of a failure); with no list or
 * one past STALE_AFTER_MS, the answer is 'unknown'. Never throws.
 */
export function anonymizingNetworkLookup(ip: string | null | undefined, now: number = Date.now()): ExitListAnswer {
  try {
    if (!anonymizingNetworkFlagOn()) return 'off';
    const age = state.loadedAt === null ? null : now - state.loadedAt;
    if (age === null || age > REFRESH_AFTER_MS) startBackgroundLoad(now);
    if (state.addresses === null || age === null || age > STALE_AFTER_MS) return 'unknown';
    const listed = asListedForm(ip);
    if (listed === null) return 'no_match';
    return state.addresses.has(listed) ? 'match' : 'no_match';
  } catch {
    return 'unknown';
  }
}

function startBackgroundLoad(now: number): void {
  if (state.inflight) return;
  if (state.lastFailureAt !== null && now - state.lastFailureAt < RETRY_AFTER_FAILURE_MS) return;
  keepAlive(refreshAnonymizingNetworkList());
}

/**
 * Loads the list once, for the daily cron and the background load. One load
 * at a time per instance: a second caller shares the first one's. Never
 * throws; a failure keeps the last good list.
 */
export function refreshAnonymizingNetworkList(): Promise<ExitListRefreshResult> {
  if (!anonymizingNetworkFlagOn()) return Promise.resolve({ ok: false, reason: 'off' });
  if (state.inflight) return state.inflight;
  const run = loadOnce()
    .catch((): ExitListRefreshResult => ({ ok: false, reason: 'unreachable' }))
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

async function loadOnce(): Promise<ExitListRefreshResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXIT_LIST_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetch(EXIT_LIST_URL, {
        method: 'GET',
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        headers: { 'user-agent': EXIT_LIST_USER_AGENT, accept: 'text/plain' },
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.aborted) return fail('timeout', 'The sign-in network list did not answer within its time limit');
      // A redirect refused by fetch lands here too; it is not told apart.
      return fail('unreachable', 'The sign-in network list could not be reached');
    }
    // Belt and braces: an answer that came from anywhere but the fixed host is refused.
    if (res.redirected || (res.url && hostOf(res.url) !== EXIT_LIST_HOST)) {
      await discard(res);
      return fail('redirected', 'The sign-in network list answered from another address; it was not used');
    }
    if (res.status < 200 || res.status >= 300) {
      await discard(res);
      return fail('refused', 'The sign-in network list refused the request', res.status);
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > EXIT_LIST_MAX_BYTES) {
      await discard(res);
      return fail('too_large', 'The sign-in network list was larger than allowed; it was not used');
    }
    const text = await readCapped(res, controller);
    if (text === 'too_large') return fail('too_large', 'The sign-in network list was larger than allowed; it was not used');
    if (text === 'timeout') return fail('timeout', 'The sign-in network list did not answer within its time limit');
    if (text === 'failed') return fail('unreachable', 'The sign-in network list could not be read');
    const parsed = parseExitList(text);
    if (!parsed.ok) return fail('unusable', 'The sign-in network list was not usable; the last good list is kept');
    state.addresses = parsed.addresses;
    state.loadedAt = Date.now();
    state.lastFailureAt = null;
    return { ok: true, entries: parsed.addresses.size };
  } finally {
    clearTimeout(timer);
  }
}

function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.host : null;
  } catch {
    return null;
  }
}

async function discard(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // Not read either way.
  }
}

/** The body as text, at most EXIT_LIST_MAX_BYTES; stops reading past it. */
async function readCapped(
  res: Response,
  controller: AbortController,
): Promise<string | 'too_large' | 'timeout' | 'failed'> {
  const body = res.body;
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > EXIT_LIST_MAX_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // Nothing more is read.
        }
        return 'too_large';
      }
      chunks.push(value);
    }
  } catch {
    return controller.signal.aborted ? 'timeout' : 'failed';
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(all);
}

function fail(reason: ExitListRefreshReason, sentence: string, status?: number): ExitListRefreshResult {
  void reportError(new Error(sentence), {
    tag: REPORT_TAG,
    level: 'warning',
    ...(status === undefined ? {} : { extra: { status } }),
  });
  return { ok: false, reason };
}

/** For tests only: forget the list and every clock. */
export function resetAnonymizingNetworkListForTests(): void {
  state.addresses = null;
  state.loadedAt = null;
  state.inflight = null;
  state.lastFailureAt = null;
}

/** For tests only: the age of the list in hand, or null. */
export function anonymizingNetworkListLoadedAtForTests(): number | null {
  return state.loadedAt;
}
