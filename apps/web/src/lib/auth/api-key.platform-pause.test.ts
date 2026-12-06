import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * withApiKey and the platform's pause (migration 0486): a key whose
 * `platform_paused_at` is set is refused 401 "API key expired.", the same
 * answer an expired key gets, for as long as the pause is set. There is no
 * clock check: a pause whose end has passed stays in force until the release
 * job or a platform admin clears it.
 *
 * The order of the answers: revoked first, then paused, then expired. A paused
 * key is refused before the module check, the per-key limiter and the
 * last-used stamp. The pause is one more column in the one read the check
 * already makes, and the answer says nothing of who paused the key or until
 * when. A key that is not paused behaves exactly as before.
 *
 * Every id and time here is made up.
 */

const PAUSED_BY = '00000000-0000-4000-8000-0000000000aa';
const HOUR = 3_600_000;
const past = (ms: number) => new Date(Date.now() - ms).toISOString();
const future = (ms: number) => new Date(Date.now() + ms).toISOString();

const LIVE = {
  id: 'key-1',
  organization_id: 'org-1',
  scopes: ['inventory:read'],
  revoked_at: null,
  expires_at: null,
  platform_paused_at: null,
  platform_paused_until: null,
  platform_paused_by: null,
} as const;

const state = vi.hoisted(() => ({
  key: null as Record<string, unknown> | null,
  /** Every select string sent to api_keys, in order. */
  keySelects: [] as string[],
  lastUsedStamps: 0,
  moduleChecks: 0,
  /** Every rate-limit key asked for, in order. */
  limits: [] as string[],
}));

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async (key: string) => {
    state.limits.push(key);
    return { allowed: true, count: 1, resetAt: Date.now() + 60_000 };
  },
}));
vi.mock('@/lib/modules/org-may-use-module', () => ({
  orgMayUseModule: vi.fn(async () => {
    state.moduleChecks += 1;
    return true;
  }),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from(table: string) {
      const q: Record<string, unknown> = {};
      let op = 'select';
      q.select = (columns: string) => {
        if (table === 'api_keys') state.keySelects.push(columns);
        return q;
      };
      q.eq = () => q;
      q.update = () => {
        op = 'update';
        return q;
      };
      q.maybeSingle = async () => ({ data: table === 'api_keys' ? state.key : null, error: null });
      q.then = (ok: (v: unknown) => unknown) => {
        if (op === 'update' && table === 'api_keys') state.lastUsedStamps += 1;
        return Promise.resolve({ data: null, error: null }).then(ok);
      };
      return q;
    },
  }),
}));

import { recordSecurityEvent } from '@/server/security/events';

import { generateApiKey, withApiKey } from './api-key';

const request = () =>
  new Request('https://app.example.com/api/public/v1/items', {
    headers: { authorization: `Bearer ${generateApiKey().key}` },
  });

const EXPIRED_ANSWER = { ok: false, status: 401, error: 'API key expired.' };
const REVOKED_ANSWER = { ok: false, status: 401, error: 'API key revoked.' };

/** True when the key got past the checks to the per-key work. */
const reachedPerKeyWork = () =>
  state.moduleChecks > 0 || state.limits.some((k) => k.startsWith('api-key:'));

beforeEach(() => {
  state.key = { ...LIVE };
  state.keySelects.length = 0;
  state.lastUsedStamps = 0;
  state.moduleChecks = 0;
  state.limits.length = 0;
});

describe('withApiKey reads the pause in the one key read', () => {
  it('names platform_paused_at in the same select, and no other pause column', async () => {
    await withApiKey(request());
    expect(state.keySelects).toEqual([
      'id, organization_id, scopes, revoked_at, expires_at, platform_paused_at',
    ]);
    expect(state.keySelects[0]).not.toMatch(/platform_paused_until|platform_paused_by/);
  });

  it('a paused key is still one read: no second query for the pause', async () => {
    state.key = { ...LIVE, platform_paused_at: past(HOUR) };
    await withApiKey(request());
    expect(state.keySelects).toHaveLength(1);
  });
});

describe('withApiKey refuses a key paused by the platform', () => {
  it('a paused key is refused 401 and its last use is not stamped', async () => {
    state.key = { ...LIVE, platform_paused_at: past(HOUR), platform_paused_by: PAUSED_BY };
    expect(await withApiKey(request())).toEqual(EXPIRED_ANSWER);
    expect(state.lastUsedStamps).toBe(0);
    // Refused before the module check and the per-key limiter.
    expect(reachedPerKeyWork()).toBe(false);
  });

  it.each([
    ['no end', null],
    ['an end still ahead', future(HOUR)],
    ['an end that has passed', past(HOUR)],
    ['an end long past', '2020-01-02T00:00:00Z'],
  ])('a pause with %s is refused: there is no clock check', async (_n, until) => {
    state.key = {
      ...LIVE,
      platform_paused_at: past(2 * HOUR),
      platform_paused_until: until,
      platform_paused_by: PAUSED_BY,
    };
    expect(await withApiKey(request())).toEqual(EXPIRED_ANSWER);
    expect(state.lastUsedStamps).toBe(0);
    expect(reachedPerKeyWork()).toBe(false);
  });

  it('the answer says nothing of who paused the key or until when', async () => {
    const until = future(HOUR);
    state.key = {
      ...LIVE,
      platform_paused_at: past(HOUR),
      platform_paused_until: until,
      platform_paused_by: PAUSED_BY,
    };
    const res = await withApiKey(request());
    expect(res).toEqual(EXPIRED_ANSWER);
    const text = JSON.stringify(res);
    expect(text).not.toContain(PAUSED_BY);
    expect(text).not.toContain(until);
    expect(text).not.toMatch(/paus/i);
  });

  it('a paused and revoked key answers revoked: revoked is checked first', async () => {
    state.key = {
      ...LIVE,
      revoked_at: past(HOUR),
      platform_paused_at: past(2 * HOUR),
      platform_paused_by: PAUSED_BY,
    };
    expect(await withApiKey(request())).toEqual(REVOKED_ANSWER);
    expect(state.lastUsedStamps).toBe(0);
    expect(reachedPerKeyWork()).toBe(false);
  });

  it('a paused and expired key answers expired, with no stamp', async () => {
    state.key = {
      ...LIVE,
      expires_at: past(3 * HOUR),
      platform_paused_at: past(HOUR),
      platform_paused_by: PAUSED_BY,
    };
    expect(await withApiKey(request())).toEqual(EXPIRED_ANSWER);
    expect(state.lastUsedStamps).toBe(0);
    expect(reachedPerKeyWork()).toBe(false);
  });

  it('a paused key whose expiry is still ahead is refused all the same', async () => {
    state.key = { ...LIVE, expires_at: future(24 * HOUR), platform_paused_at: past(HOUR) };
    expect(await withApiKey(request())).toEqual(EXPIRED_ANSWER);
    expect(state.lastUsedStamps).toBe(0);
  });

  it('a paused key records no security event, as a revoked or an expired key records none', async () => {
    state.key = { ...LIVE, platform_paused_at: past(HOUR) };
    await withApiKey(request());
    expect(recordSecurityEvent).not.toHaveBeenCalled();
  });
});

describe('withApiKey: a key that is not paused behaves as before', () => {
  it('a live key is accepted, checked, limited and stamped once', async () => {
    expect(await withApiKey(request())).toEqual({
      ok: true,
      ctx: { organizationId: 'org-1', keyId: 'key-1', scopes: ['inventory:read'] },
    });
    expect(state.moduleChecks).toBe(1);
    expect(state.limits).toContain('api-key:key-1');
    // The stamp is sent without being awaited; let it run.
    await Promise.resolve();
    expect(state.lastUsedStamps).toBe(1);
  });

  it('a live key with an expiry still ahead is accepted', async () => {
    state.key = { ...LIVE, expires_at: future(HOUR) };
    expect(await withApiKey(request())).toMatchObject({ ok: true });
  });

  it('a revoked key answers revoked, with no stamp', async () => {
    state.key = { ...LIVE, revoked_at: past(HOUR) };
    expect(await withApiKey(request())).toEqual(REVOKED_ANSWER);
    expect(state.lastUsedStamps).toBe(0);
  });

  it('an expired key answers expired, with no stamp', async () => {
    state.key = { ...LIVE, expires_at: past(HOUR) };
    expect(await withApiKey(request())).toEqual(EXPIRED_ANSWER);
    expect(state.lastUsedStamps).toBe(0);
  });
});
