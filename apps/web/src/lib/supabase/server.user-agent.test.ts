import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Active sessions named a sign-in made from the server "Unknown browser on
 * Unknown OS": Auth records the agent of the request it receives, and the
 * server's calls carried none of the browser's. createClient forwards the
 * browser's agent where a session is created.
 */

const createServerClient = vi.fn();
vi.mock('@supabase/ssr', () => ({
  createServerClient: (...a: unknown[]) => createServerClient(...a),
}));
const request = vi.hoisted(() => ({ agent: null as string | null, outside: false, reads: 0 }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ getAll: () => [], set: vi.fn() }),
  headers: async () => {
    request.reads += 1;
    if (request.outside) throw new Error('headers was called outside a request scope');
    return new Headers(request.agent ? { 'user-agent': request.agent } : {});
  },
}));
const adminCreate = vi.hoisted(() => vi.fn());
vi.mock('@supabase/supabase-js', () => ({ createClient: (...a: unknown[]) => adminCreate(...a) }));
vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.test',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test',
    SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  },
}));
const guarded = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/url-length-guard.server', () => ({ guardedServerSupabaseFetch: guarded }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));

import { createClient, forwardableUserAgent } from './server';
import { guardedServerSupabaseFetch } from '@/lib/supabase/url-length-guard.server';

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

function globalOptions(): { fetch: unknown; headers?: unknown } {
  return (createServerClient.mock.calls.at(-1)?.[2] as { global: { fetch: unknown } }).global;
}

beforeEach(() => {
  createServerClient.mockReset();
  adminCreate.mockReset();
  guarded.mockReset();
  guarded.mockImplementation(async () => new Response('{}', { status: 200 }));
  request.agent = null;
  request.outside = false;
  request.reads = 0;
});

/** The agent the client's fetch sends on a call to Auth (a refresh), or null. */
async function agentSentToAuth(): Promise<string | null> {
  const f = globalOptions().fetch as typeof fetch;
  await f('https://example.test/auth/v1/token?grant_type=refresh_token', { method: 'POST' });
  const init = guarded.mock.calls.at(-1)?.[1] as RequestInit | undefined;
  return new Headers(init?.headers).get('user-agent');
}

describe('createClient: the browser agent', () => {
  it('wraps the fetch when an agent is given, and sets no header on every service', async () => {
    await createClient({ userAgent: CHROME_MAC });
    expect(globalOptions().fetch).not.toBe(guardedServerSupabaseFetch);
    expect(globalOptions().headers).toBeUndefined();
  });

  it('leaves the fetch as it was when none is given (every other client is unchanged)', async () => {
    await createClient();
    expect(globalOptions().fetch).toBe(guardedServerSupabaseFetch);
    await createClient({ userAgent: null });
    expect(globalOptions().fetch).toBe(guardedServerSupabaseFetch);
    await createClient({ userAgent: '\r\n' });
    expect(globalOptions().fetch).toBe(guardedServerSupabaseFetch);
  });
});

describe('createClient: the current request agent by default', () => {
  it('a cookie-session route refresh carries the browser agent without the caller asking', async () => {
    request.agent = CHROME_MAC;
    await createClient();
    expect(await agentSentToAuth()).toBe(CHROME_MAC);
  });

  it('an explicit agent overrides the request, and null forwards nothing', async () => {
    request.agent = CHROME_MAC;
    await createClient({ userAgent: 'Mozilla/5.0 Firefox/145.0' });
    expect(await agentSentToAuth()).toBe('Mozilla/5.0 Firefox/145.0');
    await createClient({ userAgent: null });
    expect(await agentSentToAuth()).toBeNull();
  });

  it('a cron-style call (no request scope) carries none', async () => {
    request.outside = true;
    await createClient();
    expect(globalOptions().fetch).toBe(guarded);
    expect(await agentSentToAuth()).toBeNull();
  });

  it('a request with no agent carries none', async () => {
    await createClient();
    expect(globalOptions().fetch).toBe(guarded);
  });

  it('the agent goes to Auth only, never to the data API', async () => {
    request.agent = CHROME_MAC;
    await createClient();
    await (globalOptions().fetch as typeof fetch)('https://example.test/rest/v1/items');
    const init = guarded.mock.calls.at(-1)?.[1] as RequestInit | undefined;
    expect(new Headers(init?.headers).get('user-agent')).toBeNull();
  });
});

describe('the admin client keeps the server own agent', () => {
  it('reads no request header and wraps nothing', async () => {
    vi.resetModules();
    request.agent = CHROME_MAC;
    const { createAdminClient } = await import('./admin');
    createAdminClient();
    const options = adminCreate.mock.calls.at(-1)?.[2] as { global: { fetch: unknown } };
    expect(options.global.fetch).toBe(guarded);
    expect(request.reads).toBe(0);
  });
});

describe('forwardableUserAgent', () => {
  it('keeps printable text, drops anything a header cannot carry, caps the length', () => {
    expect(forwardableUserAgent(CHROME_MAC)).toBe(CHROME_MAC);
    expect(forwardableUserAgent('Chrome\r\nX-Evil: 1\u0000')).toBe('ChromeX-Evil: 1');
    expect(forwardableUserAgent('a'.repeat(900))).toHaveLength(400);
    expect(forwardableUserAgent('')).toBeNull();
    expect(forwardableUserAgent('\r\n')).toBeNull();
    expect(forwardableUserAgent(undefined)).toBeNull();
  });
});
