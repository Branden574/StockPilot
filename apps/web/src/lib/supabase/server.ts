import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { cookies } from 'next/headers';

import { env } from '@/lib/env';
import { applyRememberSession } from '@/lib/supabase/session-cookies';
import { guardedServerSupabaseFetch } from '@/lib/supabase/url-length-guard.server';

import type { Database } from '@stockpilot/core';

interface CookieToSet {
  name: string;
  value: string;
  options?: CookieOptions;
}

interface CreateClientOptions {
  rememberSession?: boolean;
  /**
   * The signed-in browser's own User-Agent. A sign-in made from the server
   * is recorded by Auth with the server's agent ("node") unless this is
   * forwarded, and Active sessions then names the session "Unknown browser
   * on Unknown OS". Pass it only where a session is created (the password
   * sign-in, the emailed link).
   */
  userAgent?: string | null;
}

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

/**
 * Server Supabase client — reads the user session from request cookies.
 * Use in Server Components, Server Actions, and Route Handlers.
 */
export async function createClient(options: CreateClientOptions = {}) {
  const cookieStore = await cookies();
  const rememberSession = options.rememberSession ?? true;
  const userAgent = forwardableUserAgent(options.userAgent);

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
        fetch: guardedServerSupabaseFetch,
        ...(userAgent ? { headers: { 'User-Agent': userAgent } } : {}),
      },
    },
  );
}
