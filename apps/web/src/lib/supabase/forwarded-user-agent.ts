/**
 * The browser's User-Agent, forwarded to Supabase Auth so a session made or
 * refreshed by the server is recorded with the browser's agent and Active
 * sessions can name it. Without it Auth records the server's own ("node") and
 * the session reads "Unknown device".
 *
 * Done at the FETCH level, for the Auth URL only: no other Supabase service
 * (PostgREST, storage) gets the header. No `server-only` import so the proxy's
 * refresh client can use it too; the reporter is passed in.
 *
 * SAFETY NET. This cannot be tried against the hosted Auth service's edge
 * before release. If a call that carries the browser's agent comes back as
 * something that is not a normal Auth answer (a 403 or a 5xx whose body is not
 * Auth's JSON error shape, or a refusal at the network level), it is sent
 * ONCE more with the server's default agent, and one report is made (fixed
 * words, no agent text). A normal Auth answer is never retried, whatever its
 * status: wrong credentials, Auth's own rate limit or any other 4xx in Auth's
 * error shape come back as they are, so a retry never doubles a password
 * attempt.
 */

/**
 * The browser's agent as a header value Auth may store: printable ASCII only
 * (a header with anything else makes the request throw), at most 400
 * characters, or null (nothing forwarded) when nothing usable is left.
 */
export function forwardableUserAgent(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const clean = ua
    .replace(/[^\x20-\x7e]/g, '')
    .trim()
    .slice(0, 400);
  return clean.length > 0 ? clean : null;
}

type Fetch = typeof fetch;
type Report = (err: unknown, context: { tag: string; level: 'error' }) => Promise<void>;

export const FORWARDED_AGENT_REFUSED_TAG = 'supabase.forwarded_user_agent_refused';

/** Whether a body is Auth's JSON error shape (it names an error in one of Auth's fields). */
function isAuthErrorShape(text: string): boolean {
  try {
    const body: unknown = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
    const o = body as Record<string, unknown>;
    return ['msg', 'message', 'error', 'error_code', 'code', 'error_description'].some(
      (k) => typeof o[k] === 'string' || typeof o[k] === 'number',
    );
  } catch {
    return false;
  }
}

/** A 403 or a 5xx that is not Auth speaking: the edge (or a proxy) refused the call. */
async function isEdgeRefusal(res: Response): Promise<boolean> {
  if (res.ok || (res.status !== 403 && res.status < 500)) return false;
  let text = '';
  try {
    text = await res.clone().text();
  } catch {
    return true;
  }
  return !isAuthErrorShape(text);
}

/**
 * A fetch that adds `userAgent` to calls to `authBase` (the project's
 * `/auth/v1/` URL) and falls back once to the default agent (above). Calls to
 * any other URL go to `base` untouched.
 */
export function forwardingAuthFetch(
  userAgent: string,
  authBase: string,
  base: Fetch,
  report: Report,
): Fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : null;
    if (url === null || !url.startsWith(authBase)) return base(input, init);

    const headers = new Headers(init?.headers);
    headers.set('User-Agent', userAgent);
    try {
      const res = await base(input, { ...init, headers });
      if (!(await isEdgeRefusal(res))) return res;
    } catch (e) {
      // A caller's own abort is not a refusal.
      if (e instanceof Error && e.name === 'AbortError') throw e;
    }
    await report(new Error('Auth refused a call that carried the browser agent'), {
      tag: FORWARDED_AGENT_REFUSED_TAG,
      level: 'error',
    });
    return base(input, init);
  };
}
