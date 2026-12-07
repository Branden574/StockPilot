import { AuthClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';

import { classifyAuthProbe } from './account-disabled-probe';

/**
 * THE AUTH LIBRARY'S OWN getUser(), RUN AS SHIPPED (docket B159). Only its
 * fetch and its storage are faked. Pins the two shapes the phone's account
 * probe is built on (account-disabled-probe.ts):
 *  - 403 session_not_found: auth-js rewrites it as AuthSessionMissingError
 *    (no code) and removes the stored session itself;
 *  - 403 user_not_found (a deleted account): passed through as an
 *    AuthApiError with its code and status, the session left stored.
 * A library upgrade that changes either fails here.
 */

const URL = 'https://auth.example.test/auth/v1';
const KEY = 'sb-example-auth-token';

/** A made-up access token, valid for an hour, naming its account and session. */
function token(sub: string, sessionId: string): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, session_id: sessionId, exp, aud: 'authenticated', role: 'authenticated' })}.sig`;
}

function storedSession() {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  return {
    access_token: token('u1', 's1'),
    refresh_token: 'r1',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: expiresAt,
    user: { id: 'u1', aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
  };
}

async function clientAnswering(status: number, body: unknown) {
  const items = new Map<string, string>([[KEY, JSON.stringify(storedSession())]]);
  const storage = {
    getItem: async (k: string) => items.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      items.set(k, v);
    },
    removeItem: async (k: string) => {
      items.delete(k);
    },
  };
  const calls: string[] = [];
  const fetchFake = async (input: RequestInfo | URL): Promise<Response> => {
    calls.push(String(input));
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', 'X-Supabase-Api-Version': '2024-01-01' },
    });
  };
  const client = new AuthClient({
    url: URL,
    headers: { apikey: 'public-example-key' },
    storageKey: KEY,
    storage,
    autoRefreshToken: false,
    persistSession: true,
    detectSessionInUrl: false,
    fetch: fetchFake as typeof fetch,
  });
  await client.initialize();
  return { client, items, calls };
}

describe("auth-js getUser(), the real library: what the phone's probe reads", () => {
  it('403 session_not_found: AuthSessionMissingError with no code, and the stored session removed', async () => {
    const { client, items, calls } = await clientAnswering(403, {
      code: 'session_not_found',
      message: 'Session from session_id claim in JWT does not exist',
    });
    const res = await client.getUser();
    expect(calls.some((u) => u.endsWith('/user'))).toBe(true);
    expect(res.data.user).toBeNull();
    expect(res.error?.name).toBe('AuthSessionMissingError');
    expect((res.error as { code?: unknown }).code).toBeUndefined();
    expect(items.has(KEY)).toBe(false);
    expect(classifyAuthProbe(res)).toBe('signed-out');
  });

  it('403 user_not_found (a deleted account): passed through with its code, the session left stored', async () => {
    const { client, items } = await clientAnswering(403, {
      code: 'user_not_found',
      message: 'User from sub claim in JWT does not exist',
    });
    const res = await client.getUser();
    expect(res.data.user).toBeNull();
    expect(res.error?.name).toBe('AuthApiError');
    expect((res.error as { code?: unknown }).code).toBe('user_not_found');
    expect(res.error?.status).toBe(403);
    expect(items.has(KEY)).toBe(true);
    expect(classifyAuthProbe(res)).toBe('signed-out');
  });
});
