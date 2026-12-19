import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The service-role client keeps the URL-length guard as its fetch. A caller
 * may ask for failures of its own requests to be named in the log; without
 * the option the client is exactly what it was. Made-up values only.
 */

const seen = vi.hoisted(() => ({
  options: [] as Array<Record<string, unknown> | undefined>,
  guarded: vi.fn(),
}));

vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  },
}));
vi.mock('@/lib/supabase/url-length-guard.server', () => ({
  guardedServerSupabaseFetch: seen.guarded,
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, options?: Record<string, unknown>) => {
    seen.options.push(options);
    return {};
  },
}));

import { createAdminClient } from './admin';

const fetchOf = (o: Record<string, unknown> | undefined) =>
  (o?.global as { fetch?: (...a: unknown[]) => Promise<unknown> }).fetch!;

beforeEach(() => {
  seen.options.length = 0;
  seen.guarded.mockReset();
});

describe('createAdminClient', () => {
  it('without an option the fetch is the guard itself, as before', () => {
    createAdminClient();
    expect(fetchOf(seen.options[0])).toBe(seen.guarded);
    expect(seen.options[0]).toEqual({
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: seen.guarded },
    });
  });

  it('with a label the guard still answers, and a failure is named once then rethrown unchanged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    createAdminClient({ logFetchFailureAs: 'unit label' });
    const wrapped = fetchOf(seen.options[0]);
    expect(wrapped).not.toBe(seen.guarded);

    const response = new Response('ok');
    seen.guarded.mockResolvedValueOnce(response);
    expect(await wrapped('https://example.supabase.co/rest/v1/rpc/x', { method: 'POST' })).toBe(
      response,
    );
    expect(seen.guarded).toHaveBeenCalledWith('https://example.supabase.co/rest/v1/rpc/x', {
      method: 'POST',
    });
    expect(warn).not.toHaveBeenCalled();

    const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'EBUSY' } });
    seen.guarded.mockRejectedValueOnce(err);
    await expect(wrapped('https://example.supabase.co/rest/v1/rpc/x?k=SECRET')).rejects.toBe(err);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).not.toContain('SECRET');
    warn.mockRestore();
  });
});
