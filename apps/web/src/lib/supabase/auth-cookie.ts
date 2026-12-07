import { combineChunks, stringFromBase64URL } from '@supabase/ssr';

/**
 * Reading the session the Supabase auth cookie holds, the way @supabase/ssr's
 * cookie storage reads it, WITHOUT a client: no network call, no refresh, and
 * no cookie written. Used by the public sign page (server/lib/sign-page-session.ts)
 * and by withApiContext (lib/auth/api-context.ts), which reads it only to
 * judge the shape and expiry of a cookie session's access token when the auth
 * server could not be asked about it.
 *
 * Strings in, a string or null out; never throws. It imports only
 * @supabase/ssr's chunk and base64url readers.
 */

const BASE64_PREFIX = 'base64-';

/** supabase-js's default storage key, which the SSR cookie storage uses as the cookie name. */
export function authCookieKey(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
}

/**
 * The access token in the (possibly chunked, possibly base64url-encoded) auth
 * cookie, read the way @supabase/ssr's cookie storage reads it, or null.
 */
export async function accessTokenFromAuthCookie(
  getCookie: (name: string) => string | undefined,
  key: string,
): Promise<string | null> {
  try {
    const combined = await combineChunks(key, (name) => getCookie(name) ?? null);
    if (!combined) return null;
    const json = combined.startsWith(BASE64_PREFIX)
      ? stringFromBase64URL(combined.slice(BASE64_PREFIX.length))
      : combined;
    const stored = JSON.parse(json) as {
      access_token?: unknown;
      currentSession?: { access_token?: unknown } | null;
    } | null;
    const token = stored?.access_token ?? stored?.currentSession?.access_token;
    return typeof token === 'string' && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}
