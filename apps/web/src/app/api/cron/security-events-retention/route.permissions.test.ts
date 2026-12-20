import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Security invariant: the retention job removes the server's short-lived
 * permissions (server/security/factor-confirm-permission.ts) only once they
 * are a day past their expiry, never an unexpired row; a table that is not
 * there is tolerated; a failure is reported inside and never changes the
 * job's answer; and the step does not depend on the passkey upkeep.
 */

const h = vi.hoisted(() => ({
  env: { CRON_SECRET: 'cron-secret-for-tests' as string | undefined },
  deletes: [] as Array<Array<[string, string, unknown]>>,
  tables: [] as string[],
  deleteError: null as { code: string } | null,
  deleteThrows: false,
  passkey: vi.fn(async () => ({ ran: false })),
  report: vi.fn(async () => undefined),
}));

vi.mock('@/lib/env', () => ({ env: h.env }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/server/security/passkey-maintenance', () => ({
  runPasskeyMaintenance: () => h.passkey(),
}));
vi.mock('@/server/services/platform/held-uploads', () => ({
  runHeldUploadsRetention: async () => ({ ok: true, missing: false }),
}));
vi.mock('@/server/security/auto-response/upkeep', () => ({
  runAutoResponsePurge: async () => ({ ok: true, missing: false }),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, resetAt: Date.now() + 1000 })),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    rpc: async (fn: string) => {
      if (fn === 'purge_security_events')
        return { data: { deleted: 0, hashes_cleared: 0 }, error: null };
      if (fn === 'purge_sign_in_alerts') return { data: 0, error: null };
      return { data: { deleted: 0 }, error: null };
    },
    from: (table: string) => {
      h.tables.push(table);
      return {
        delete: () => {
          const filters: Array<[string, string, unknown]> = [];
          const q = {
            eq: (c: string, v: unknown) => (filters.push([c, 'eq', v]), q),
            lt: (c: string, v: unknown) => (filters.push([c, 'lt', v]), q),
            lte: (c: string, v: unknown) => (filters.push([c, 'lte', v]), q),
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
              if (h.deleteThrows) return Promise.reject(new Error('boom')).then(resolve, reject);
              h.deletes.push(filters);
              return Promise.resolve({ error: h.deleteError }).then(resolve, reject);
            },
          };
          return q;
        },
      };
    },
  }),
}));

import * as route from './route';

const req = () =>
  new Request('https://app.example.com/api/cron/security-events-retention', {
    headers: { authorization: 'Bearer cron-secret-for-tests' },
  });

beforeEach(() => {
  vi.useRealTimers();
  h.env.CRON_SECRET = 'cron-secret-for-tests';
  h.deletes = [];
  h.tables = [];
  h.deleteError = null;
  h.deleteThrows = false;
  h.passkey.mockReset();
  h.passkey.mockResolvedValue({ ran: false });
  h.report.mockClear();
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

describe('the permission step of the retention job', () => {
  it('deletes only rows a day past their expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-01-02T12:00:00.000Z'));
    const res = await route.GET(req());
    expect(res.status).toBe(200);
    expect(h.tables).toEqual(['factor_confirm_permissions']);
    expect(h.deletes).toEqual([[['expires_at', 'lt', '2030-01-01T12:00:00.000Z']]]);
  });

  it('runs only after the secret check', async () => {
    const res = await route.GET(
      new Request('https://app.example.com/x', { headers: { authorization: 'Bearer wrong' } }),
    );
    expect(res.status).toBe(401);
    expect(h.deletes).toEqual([]);
  });

  it('tolerates a missing table: the answer stays 200 and nothing is reported', async () => {
    h.deleteError = { code: 'PGRST205' };
    const res = await route.GET(req());
    expect(res.status).toBe(200);
    expect(h.report).not.toHaveBeenCalled();
  });

  it('a failure is reported (code only) and does not fail the route', async () => {
    h.deleteError = { code: '57014' };
    const res = await route.GET(req());
    expect(res.status).toBe(200);
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tag: 'factor_confirm.sweep_failed', extra: { code: '57014' } }),
    );
  });

  it('a call that throws does not fail the route either', async () => {
    h.deleteThrows = true;
    const res = await route.GET(req());
    expect(res.status).toBe(200);
  });

  it('does not depend on the passkey upkeep', async () => {
    h.passkey.mockRejectedValue(new Error('upkeep down'));
    const res = await route.GET(req()).catch((e: unknown) => e);
    expect(h.deletes).toHaveLength(1);
    // The upkeep's own failure is its own: it is not this step's answer.
    expect(res instanceof Error || (res as Response).status === 200).toBe(true);
  });
});
