import 'server-only';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';

/**
 * The upload scanner's daily rebuild (apps/scanner).
 *
 * The scanner's image carries the virus library, read once while the image is
 * built, so the scanner project is built afresh once a day. This asks for that
 * build through the scanner project's Vercel deploy hook, whose address is the
 * setting SCANNER_LIBRARY_REFRESH_HOOK_URL on this project, with
 * buildCache=false so the build reuses nothing of the last one. The daily
 * ssl-check cron calls it once a day, after its own secret check, beside its
 * own work.
 *
 * THE ADDRESS IS A SECRET: anyone who has it can start a build. It is never
 * logged, answered or reported. Every report here is a fixed sentence, with
 * the HTTP status number at most, and a failed request's own error is never
 * read, because its text can name the address. The answer's body (job ids) is
 * never read either.
 *
 * NEVER THROWS, and waits at most SCANNER_REFRESH_TIMEOUT_MS for the hook. It
 * answers fixed words only: { ok: true }, or { ok: false, reason }. Unset, it
 * sends nothing and reports nothing (the normal state until the hook is set).
 */

/** How long the hook has to answer. */
export const SCANNER_REFRESH_TIMEOUT_MS = 10_000;

const DEPLOY_HOOK_HOST = 'api.vercel.com';
const DEPLOY_HOOK_PATH = '/v1/integrations/deploy/';
const REPORT_TAG = 'cron.scanner-library-refresh';

export type ScannerLibraryRefreshReason =
  | 'not_configured'
  | 'address_unusable'
  | 'refused'
  | 'unreachable'
  | 'timeout';

export type ScannerLibraryRefreshResult =
  | { ok: true }
  | { ok: false; reason: ScannerLibraryRefreshReason };

/**
 * The address to call, or null when the stored one is not a Vercel deploy
 * hook: https only, host exactly api.vercel.com (no other port), a path under
 * /v1/integrations/deploy/, no user name or password, no fragment. A query it
 * already has is kept, and buildCache=false is set on it.
 */
export function deployHookAddress(stored: string): URL | null {
  if (stored.includes('#')) return null;
  let url: URL;
  try {
    url = new URL(stored);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.host !== DEPLOY_HOOK_HOST) return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.hash !== '') return null;
  if (!url.pathname.startsWith(DEPLOY_HOOK_PATH)) return null;
  if (url.pathname.length === DEPLOY_HOOK_PATH.length) return null;
  url.searchParams.set('buildCache', 'false');
  return url;
}

/** Asks for the scanner's rebuild once. Never throws; never names the address. */
export async function refreshScannerLibrary(): Promise<ScannerLibraryRefreshResult> {
  try {
    const stored = env.SCANNER_LIBRARY_REFRESH_HOOK_URL;
    if (!stored) return { ok: false, reason: 'not_configured' };
    const url = deployHookAddress(stored);
    if (!url) {
      report('The scanner library refresh address is not a deploy hook address; nothing was sent');
      return { ok: false, reason: 'address_unusable' };
    }
    return await callHook(url);
  } catch {
    report('The scanner library refresh stopped on an unexpected error');
    return { ok: false, reason: 'unreachable' };
  }
}

type CallOutcome = { kind: 'answered'; status: number } | { kind: 'failed' } | { kind: 'timeout' };

/**
 * One POST, no body, no headers, no cookies, a redirect refused (so it is
 * never sent on anywhere else), nothing cached, within the time limit. Only
 * the answer's status is used; its body is discarded unread.
 */
async function callHook(url: URL): Promise<ScannerLibraryRefreshResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<CallOutcome>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ kind: 'timeout' });
    }, SCANNER_REFRESH_TIMEOUT_MS);
  });
  let outcome: CallOutcome;
  try {
    const call = fetch(url, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: controller.signal,
    }).then(
      async (res): Promise<CallOutcome> => {
        try {
          await res.body?.cancel();
        } catch {
          // Nothing to do: the body is not read either way.
        }
        return { kind: 'answered', status: res.status };
      },
      // The error itself is never read: its text can name the address.
      (): CallOutcome => ({ kind: 'failed' }),
    );
    outcome = await Promise.race([call, deadline]);
  } catch {
    // The error itself is never read: its text can name the address.
    outcome = { kind: 'failed' };
  } finally {
    clearTimeout(timer);
  }

  if (outcome.kind === 'timeout' || (outcome.kind === 'failed' && controller.signal.aborted)) {
    report('The scanner library refresh hook did not answer within its time limit');
    return { ok: false, reason: 'timeout' };
  }
  if (outcome.kind === 'failed') {
    report('The scanner library refresh hook could not be reached');
    return { ok: false, reason: 'unreachable' };
  }
  if (outcome.status >= 200 && outcome.status < 300) return { ok: true };
  report('The scanner library refresh hook refused the request', outcome.status);
  return { ok: false, reason: 'refused' };
}

/** One report in fixed words, with the HTTP status number at most. */
function report(sentence: string, status?: number): void {
  void reportError(new Error(sentence), {
    tag: REPORT_TAG,
    level: 'warning',
    ...(status === undefined ? {} : { extra: { status } }),
  });
}
