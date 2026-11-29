import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { cookies, headers } from 'next/headers';

import { env } from '@/lib/env';
import { applyRememberSession } from '@/lib/supabase/session-cookies';
import { reportError } from '@/lib/error-reporter';
import { forwardableUserAgent, forwardingAuthFetch } from '@/lib/supabase/forwarded-user-agent';
import { guardedServerSupabaseFetch } from '@/lib/supabase/url-length-guard.server';

import type { Database } from '@stockpilot/core';

interface CookieToSet {
  name: string;
  value: string;
  options?: CookieOptions;
}

// Kept importable from here (the helper itself lives in forwarded-user-agent).
export { forwardableUserAgent };

interface CreateClientOptions {
  rememberSession?: boolean;
  /**
   * The signed-in browser's own User-Agent. A sign-in made from the server
   * is recorded by Auth with the server's agent ("node") unless this is
   * forwarded, and Active sessions then names the session "Unknown browser
   * on Unknown OS". Pass it where a session is created (the password
   * sign-in, the invite sign-up, the emailed link, the callback). Sent to
   * Auth only, with a one-time fallback (lib/supabase/forwarded-user-agent).
   * Left out, the CURRENT request's own agent is forwarded (a refresh made
   * here would otherwise store the server's agent over the member's);
   * `null` forwards nothing.
   */
  userAgent?: string | null;
}

/**
 * The user agent of the request this client is built in, or null outside one
 * (a cron job, a script) or when it has none. `cookies()` above already makes
 * every caller dynamic, so reading the headers here changes no route's
 * caching. Only the member's cookie-session client: the admin client
 * (lib/supabase/admin.ts) never comes through here.
 */
async function requestUserAgent(): Promise<string | null> {
  try {
    return (await headers()).get('user-agent');
  } catch {
    return null;
  }
}

/**
 * Server Supabase client — reads the user session from request cookies.
 * Use in Server Components, Server Actions, and Route Handlers.
 */
export async function createClient(options: CreateClientOptions = {}) {
  const cookieStore = await cookies();
  const rememberSession = options.rememberSession ?? true;
  const userAgent = forwardableUserAgent(
    options.userAgent === undefined ? await requestUserAgent() : options.userAgent,
  );

  return createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet: CookieToSet[]) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, applyRememberSession(options, rememberSession)),
            );
          } catch {
            // `set` is a no-op outside of Server Actions / Route Handlers.
            // Middleware handles refresh; ignore.
          }
        },
      },
      // Refuses a PostgREST URL too long to succeed instead of letting it fail
      // after ~7 s of retries (see url-length-guard.ts).
      global: {
        fetch: userAgent
          ? forwardingAuthFetch(
              userAgent,
              `${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/`,
              guardedServerSupabaseFetch,
              reportError,
            )
          : guardedServerSupabaseFetch,
      },
    },
  );
}
