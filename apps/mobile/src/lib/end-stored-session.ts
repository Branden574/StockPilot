/**
 * Ends, on the auth server, the session that a start has just removed from
 * the phone (the start check, supabase.ts). Scope 'local': that session
 * only, never the person's other devices.
 *
 * The requests are the ones auth-js sends (auth-js 2.105.1, dist/main):
 *   - logout: GoTrueAdminApi.js signOut 66-84: POST <auth>/logout?scope=local,
 *     the access token as the bearer, no body, noResolveJson; lib/fetch.js
 *     _request 80-99 adds X-Supabase-Api-Version and the bearer,
 *     _getRequestParams 71-79 the JSON content type. Success is any 2xx
 *     (_handleRequest 111). GoTrueClient.js _signOut 3182-3205 takes 401, 403
 *     and 404 as "the session is already gone or the token is not valid".
 *   - refresh: GoTrueClient.js _refreshAccessToken 3753-3775: POST
 *     <auth>/token?grant_type=refresh_token with {"refresh_token": ...}.
 *
 * An access token is valid for an hour, so a stored one is usually past it:
 * the logout is then refused with 401 or 403 and, when a refresh token is
 * stored, ONE refresh gives a token the logout accepts. The session the
 * refresh returns is used for that one logout and for nothing else; it is
 * stored nowhere.
 *
 * At most three requests, one overall bound, redirects refused, nothing
 * retried. Never rejects, never throws, and the answer changes nothing: it is
 * started without being awaited. Plain fetch, never the client's: the client's
 * fetch counts writes in flight and checks refused sessions
 * (update-prompt-holds.ts, session-refusal.ts), which these requests must not
 * trigger.
 */
export const END_SESSION_TIMEOUT_MS = 8000;

export interface EndStoredSessionInput {
  authUrl: string;
  publicKey: string;
  accessToken: string | null;
  refreshToken: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function endStoredSessionOnServer(input: EndStoredSessionInput): Promise<void> {
  const { authUrl, publicKey, accessToken, refreshToken } = input;
  const send = input.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), input.timeoutMs ?? END_SESSION_TIMEOUT_MS);
  const post = (path: string, bearer: string, body?: unknown): Promise<Response> =>
    send(`${authUrl}${path}`, {
      method: 'POST',
      headers: {
        apikey: publicKey,
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json;charset=UTF-8',
        'X-Supabase-Api-Version': '2024-01-01',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: ctrl.signal,
    });
  const refused = (r: Response) => r.status === 401 || r.status === 403;
  try {
    if (!accessToken && !refreshToken) return;
    if (accessToken) {
      const first = await post('/logout?scope=local', accessToken);
      if (!refused(first) || !refreshToken) return;
    }
    if (!refreshToken) return;
    const refreshed = await post('/token?grant_type=refresh_token', publicKey, {
      refresh_token: refreshToken,
    });
    if (!refreshed.ok) return;
    const fresh = (await refreshed.json()) as { access_token?: unknown };
    if (typeof fresh.access_token !== 'string' || !fresh.access_token) return;
    await post('/logout?scope=local', fresh.access_token);
  } catch {
    // A network failure or the bound: nothing changes, nothing is retried.
  } finally {
    clearTimeout(timer);
  }
}
