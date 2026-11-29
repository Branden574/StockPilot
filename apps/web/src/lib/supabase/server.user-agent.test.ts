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
vi.mock('next/headers', () => ({
  cookies: async () => ({ getAll: () => [], set: vi.fn() }),
}));
vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.test',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test',
  },
}));
vi.mock('@/lib/supabase/url-length-guard.server', () => ({ guardedServerSupabaseFetch: vi.fn() }));

import { createClient, forwardableUserAgent } from './server';
import { guardedServerSupabaseFetch } from '@/lib/supabase/url-length-guard.server';

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

function globalOptions(): { fetch: unknown; headers?: unknown } {
  return (createServerClient.mock.calls.at(-1)?.[2] as { global: { fetch: unknown } }).global;
}

beforeEach(() => createServerClient.mockReset());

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
