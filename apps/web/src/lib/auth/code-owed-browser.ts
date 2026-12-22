'use client';

/**
 * A browser read or live channel that the database refused because the
 * session owes its authenticator code (a 403 or a 42501 that carries
 * aal2_required) would otherwise fail without a word: the bell shows no
 * count, a live refresh never comes. The server already knows what to do with
 * such a session, and does it for every page it draws: it sends the person to
 * the code page (lib/auth/session.ts, before any read). So the browser asks
 * the server by refreshing the page the person is on, and the redirect does
 * the rest. No new route, no new redirect, no new sentence.
 *
 * At most once a minute: a page the server does not redirect (the session is
 * not what the refusal said) must not refresh itself in a loop.
 */

const ASK_AT_MOST_EVERY_MS = 60_000;
let lastAskedAt: number | null = null;

interface ErrorShape {
  code?: unknown;
  hint?: unknown;
  details?: unknown;
  message?: unknown;
  status?: unknown;
}

/**
 * Whether an error from a member-client read, or from a channel, is the
 * database's "enter your authenticator code" refusal: the word aal2_required
 * in its message, hint or details, on a 42501 or a 403. `status` is the
 * HTTP status of the answer when the caller has it (supabase-js gives it
 * beside the error); an error object's own `status` counts too.
 */
export function isCodeOwedRefusal(error: unknown, status?: number | null): boolean {
  if (error === null || typeof error !== 'object') return false;
  const e = error as ErrorShape;
  const text = [e.message, e.hint, e.details]
    .filter((v): v is string => typeof v === 'string')
    .join(' ');
  if (!text.includes('aal2_required')) return false;
  const http = status ?? (typeof e.status === 'number' ? e.status : null);
  return e.code === '42501' || http === 403;
}

/**
 * Asks the server (`refresh` is the router's refresh) unless it was asked in
 * the last minute. True when it asked. Never throws.
 */
export function askServerAboutCode(refresh: () => void, now: number = Date.now()): boolean {
  if (lastAskedAt !== null && now - lastAskedAt >= 0 && now - lastAskedAt < ASK_AT_MOST_EVERY_MS) {
    return false;
  }
  lastAskedAt = now;
  try {
    refresh();
  } catch {
    // The page keeps what it shows; the next navigation asks the server anyway.
  }
  return true;
}

/** isCodeOwedRefusal, then askServerAboutCode. True when the server was asked. */
export function askIfCodeOwed(
  error: unknown,
  refresh: () => void,
  status?: number | null,
): boolean {
  return isCodeOwedRefusal(error, status) ? askServerAboutCode(refresh) : false;
}

/** For tests: forget when the server was last asked. */
export function forgetCodeAsked(): void {
  lastAskedAt = null;
}
