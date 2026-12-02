import 'server-only';

import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import {
  anonymizingNetworkFlagOn,
  EXIT_LIST_MAX_BYTES,
  isMissingTableError,
  noteNoStore,
  parseExitList,
  takeList,
} from './anonymizing-network-list';

/**
 * THE ONE PLACE THE LIST'S SOURCE IS CALLED: the daily ssl-check cron
 * (app/api/cron/ssl-check/route.ts) and nothing else (a guard test holds
 * both: no other module imports this one, and no other module names the
 * source). It fetches the published list of anonymizing-network exit
 * addresses, checks it (./anonymizing-network-list.ts parseExitList), and
 * writes the checked list to the stored copy, public.sign_in_network_list
 * (migration 0489), with the service-role client and named columns. Every
 * instance reads that copy (./anonymizing-network-list.ts); none calls the
 * source.
 *
 * THE SOURCE is a fixed address of the Tor Project (CC0 data): plain text,
 * one IPv4 address per line. Nothing from a request is ever part of the call.
 *
 * THE FETCH: https only, the fixed host, redirects refused, a time limit, a
 * cap on the size of the answer, no cookies, a plain User-Agent that names
 * nobody. A list that fails the check is not stored: the stored copy stays
 * as it was, and instances keep trusting it until it is STALE_AFTER_MS old.
 *
 * THE STORE: one upsert of the one row (id true): addresses (the checked
 * addresses, one per line), entries, fetched_at (when this fetch was made)
 * and updated_at. A missing table (a web release ahead of its migration)
 * answers { ok: false, reason: 'no_store' }, reported once per instance at
 * the info level. The instance that ran the cron also takes the checked list
 * in hand.
 *
 * NEVER THROWS. Every report is a fixed sentence with numbers at most.
 */

/** The published list. Fixed: never built from anything a request carries. */
export const EXIT_LIST_URL = 'https://check.torproject.org/torbulkexitlist';
const EXIT_LIST_HOST = 'check.torproject.org';
/** A plain agent that names no customer, no user and no contact. */
export const EXIT_LIST_USER_AGENT = 'list-refresh/1.0';
/** How long the source has to answer, body included. */
export const EXIT_LIST_TIMEOUT_MS = 5_000;

const REPORT_TAG = 'security.sign-in-network-list';

export type ExitListRefreshReason =
  | 'off'
  | 'refused'
  | 'redirected'
  | 'unreachable'
  | 'timeout'
  | 'too_large'
  | 'unusable'
  | 'no_store'
  | 'store_failed';

export type ExitListRefreshResult =
  | { ok: true; entries: number }
  | { ok: false; reason: ExitListRefreshReason };

const INFLIGHT_KEY = Symbol.for('stockpilot.sign-in-network-list.refresh.v1');
const holder = ((globalThis as { [INFLIGHT_KEY]?: { inflight: Promise<ExitListRefreshResult> | null } })[
  INFLIGHT_KEY
] ??= { inflight: null });

/**
 * Fetches, checks and stores the list once, for the daily cron. One run at a
 * time per instance: a second caller shares the first one's. Never throws.
 */
export function refreshAnonymizingNetworkList(): Promise<ExitListRefreshResult> {
  if (!anonymizingNetworkFlagOn()) return Promise.resolve({ ok: false, reason: 'off' });
  if (holder.inflight) return holder.inflight;
  const run = refreshOnce()
    .catch((): ExitListRefreshResult => ({ ok: false, reason: 'unreachable' }))
    .finally(() => {
      holder.inflight = null;
    });
  holder.inflight = run;
  return run;
}

async function refreshOnce(): Promise<ExitListRefreshResult> {
  const fetchedAt = Date.now();
  const fetched = await fetchOnce();
  if (!fetched.ok) return fetched;
  const addresses = fetched.addresses;
  takeList(addresses, fetchedAt);
  return storeCopy(addresses, fetchedAt);
}

async function storeCopy(addresses: ReadonlySet<string>, fetchedAt: number): Promise<ExitListRefreshResult> {
  try {
    const at = new Date(fetchedAt).toISOString();
    const { error } = await createAdminClient()
      .from('sign_in_network_list')
      .upsert(
        {
          id: true,
          addresses: [...addresses].join('\n'),
          entries: addresses.size,
          fetched_at: at,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' },
      );
    if (error) {
      if (isMissingTableError(error)) {
        noteNoStore();
        return { ok: false, reason: 'no_store' };
      }
      return fail('store_failed', 'The sign-in network list could not be stored');
    }
    return { ok: true, entries: addresses.size };
  } catch {
    return fail('store_failed', 'The sign-in network list could not be stored');
  }
}

type FetchResult = { ok: true; addresses: Set<string> } | { ok: false; reason: ExitListRefreshReason };

async function fetchOnce(): Promise<FetchResult> {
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
    if (!parsed.ok) return fail('unusable', 'The sign-in network list was not usable; the stored copy is kept');
    return { ok: true, addresses: parsed.addresses };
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

function fail(
  reason: ExitListRefreshReason,
  sentence: string,
  status?: number,
): { ok: false; reason: ExitListRefreshReason } {
  void reportError(new Error(sentence), {
    tag: REPORT_TAG,
    level: 'warning',
    ...(status === undefined ? {} : { extra: { status } }),
  });
  return { ok: false, reason };
}

/** For tests only: forget a run in flight. */
export function resetAnonymizingNetworkListRefreshForTests(): void {
  holder.inflight = null;
}
