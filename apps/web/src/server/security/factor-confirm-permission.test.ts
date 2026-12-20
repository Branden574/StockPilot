import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Security invariant: the server writes a short-lived, one-use permission
 * naming the factor and its account before it asks the sign-in service to
 * confirm that factor, and removes it afterwards.
 *
 * The module's rules: the permission names the factor id and the account id
 * and lasts 90 seconds; the account's expired rows are swept first, then the
 * factor's own row is replaced (delete, then insert: neither asks for the
 * row back; the service role holds SELECT, INSERT and DELETE, no UPDATE); a table that is not there
 * answers "not_installed"; any other error answers "failed" and is reported
 * (a code and a hash of the account, never an id), at most once an hour per
 * account; nothing throws. The retention sweep removes rows a day past their
 * expiry and tolerates a missing table.
 */

const h = vi.hoisted(() => ({
  /** Every call on the table, in order. */
  ops: [] as Array<{ op: string; filters: Array<[string, string, unknown]>; row?: unknown }>,
  /** The error each operation answers, by op name (delete, insert), consumed per call. */
  errors: {} as Record<string, Array<{ code?: string } | null>>,
  throwOn: null as string | null,
  reports: [] as Array<{
    error: unknown;
    ctx: { tag: string; level?: string; extra?: Record<string, unknown> };
  }>,
  limiter: [] as string[],
  limiterAllows: true,
  fromTables: [] as string[],
  /** Every call that asks for a row back (a select on any chain). */
  selects: 0,
}));

vi.mock('@/lib/error-reporter', () => ({
  reportError: async (error: unknown, ctx: never) => {
    h.reports.push({ error, ctx });
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async (key: string) => {
    h.limiter.push(key);
    return { allowed: h.limiterAllows, count: 1, resetAt: Date.now() + 1000 };
  }),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      h.fromTables.push(table);
      const next = (op: string) => {
        if (h.throwOn === op) throw new Error('boom');
        return h.errors[op]?.shift() ?? null;
      };
      return {
        delete: () => {
          const filters: Array<[string, string, unknown]> = [];
          const q = {
            select: () => {
              h.selects += 1;
              return q;
            },
            eq: (c: string, v: unknown) => (filters.push([c, 'eq', v]), q),
            lte: (c: string, v: unknown) => (filters.push([c, 'lte', v]), q),
            lt: (c: string, v: unknown) => (filters.push([c, 'lt', v]), q),
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
              try {
                h.ops.push({ op: 'delete', filters });
                return Promise.resolve({ error: next('delete') }).then(resolve, reject);
              } catch (e) {
                return Promise.reject(e).then(resolve, reject);
              }
            },
          };
          return q;
        },
        insert: (row: unknown) => {
          h.ops.push({ op: 'insert', filters: [], row });
          const result = Promise.resolve({ error: next('insert') });
          return Object.assign(result, {
            select: () => {
              h.selects += 1;
              return result;
            },
          });
        },
      };
    },
  }),
}));

import {
  allowFactorConfirm,
  dropFactorConfirm,
  FACTOR_CONFIRM_LIFETIME_MS,
  reportRefusedAfterPermission,
  sweepFactorConfirmPermissions,
} from './factor-confirm-permission';

const USER = '11111111-1111-4111-8111-111111111111';
const FACTOR = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  h.ops = [];
  h.errors = {};
  h.throwOn = null;
  h.reports = [];
  h.limiter = [];
  h.limiterAllows = true;
  h.fromTables = [];
  h.selects = 0;
  vi.useRealTimers();
});

describe('allowFactorConfirm', () => {
  it('writes the factor id, the account id and a 90 second expiry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
    expect(await allowFactorConfirm(USER, FACTOR)).toBe('written');
    const insert = h.ops.find((o) => o.op === 'insert');
    expect(insert?.row).toEqual({
      factor_id: FACTOR,
      user_id: USER,
      expires_at: '2030-01-01T00:01:30.000Z',
    });
    expect(FACTOR_CONFIRM_LIFETIME_MS).toBe(90_000);
    expect(new Set(h.fromTables)).toEqual(new Set(['factor_confirm_permissions']));
  });

  it("sweeps the account's expired rows, then replaces the factor's row, then inserts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
    await allowFactorConfirm(USER, FACTOR);
    expect(h.ops.map((o) => o.op)).toEqual(['delete', 'delete', 'insert']);
    expect(h.ops[0]!.filters).toEqual([
      ['user_id', 'eq', USER],
      ['expires_at', 'lte', '2030-01-01T00:00:00.000Z'],
    ]);
    expect(h.ops[1]!.filters).toEqual([['factor_id', 'eq', FACTOR]]);
  });

  it('goes on when the sweep of expired rows fails or throws', async () => {
    h.errors.delete = [{ code: '57014' }];
    expect(await allowFactorConfirm(USER, FACTOR)).toBe('written');
    h.ops = [];
    h.throwOn = null;
    h.errors.delete = [{ code: '57014' }, null];
    expect(await allowFactorConfirm(USER, FACTOR)).toBe('written');
    expect(h.reports).toEqual([]);
  });

  it.each(['PGRST205', '42P01'])('answers not_installed for %s on the insert', async (code) => {
    h.errors.insert = [{ code }];
    expect(await allowFactorConfirm(USER, FACTOR)).toBe('not_installed');
    expect(h.reports).toEqual([]);
  });

  it.each(['PGRST205', '42P01'])('answers not_installed for %s on the delete', async (code) => {
    h.errors.delete = [null, { code }];
    expect(await allowFactorConfirm(USER, FACTOR)).toBe('not_installed');
    expect(h.ops.map((o) => o.op)).toEqual(['delete', 'delete']);
  });

  it.each([
    ['insert', '23505'],
    ['insert', '42501'],
    ['insert', 'PGRST301'],
    ['delete', '57014'],
  ])('answers failed for %s code %s, and reports it', async (op, code) => {
    h.errors[op] = op === 'delete' ? [null, { code }] : [{ code }];
    expect(await allowFactorConfirm(USER, FACTOR)).toBe('failed');
    expect(h.reports).toHaveLength(1);
    expect(h.reports[0]!.ctx.tag).toBe('factor_confirm.write_failed');
    expect(h.reports[0]!.ctx.level).toBe('error');
    expect(h.reports[0]!.ctx.extra).toMatchObject({ code });
  });

  it('answers failed on an error with no code', async () => {
    h.errors.insert = [{}];
    expect(await allowFactorConfirm(USER, FACTOR)).toBe('failed');
    expect(h.reports[0]!.ctx.extra).toMatchObject({ code: 'none' });
  });

  it('never throws: a thrown call answers failed', async () => {
    h.throwOn = 'insert';
    await expect(allowFactorConfirm(USER, FACTOR)).resolves.toBe('failed');
    h.throwOn = 'delete';
    await expect(allowFactorConfirm(USER, FACTOR)).resolves.toBe('failed');
  });

  it('no report carries an account id or a factor id', async () => {
    h.errors.insert = [{ code: '23505' }];
    await allowFactorConfirm(USER, FACTOR);
    const text = JSON.stringify(h.reports.map((r) => [String(r.error), r.ctx]));
    expect(text).not.toContain(USER);
    expect(text).not.toContain(FACTOR);
    expect(h.reports[0]!.ctx.extra).toHaveProperty('userIdHash');
  });

  it('reports once an hour per account (closed limiter), and still answers failed', async () => {
    h.errors.insert = [{ code: '23505' }];
    h.limiterAllows = false;
    expect(await allowFactorConfirm(USER, FACTOR)).toBe('failed');
    expect(h.reports).toEqual([]);
    expect(h.limiter).toEqual([`factor-confirm-report:${USER}`]);
  });
});

describe('no row is asked back', () => {
  it('no write, drop or sweep calls select', async () => {
    await allowFactorConfirm(USER, FACTOR);
    await dropFactorConfirm(FACTOR);
    await sweepFactorConfirmPermissions();
    h.errors.insert = [{ code: '23505' }];
    await allowFactorConfirm(USER, FACTOR);
    expect(h.ops.length).toBeGreaterThan(0);
    expect(h.selects).toBe(0);
  });
});

describe('dropFactorConfirm', () => {
  it("deletes the factor's row", async () => {
    await dropFactorConfirm(FACTOR);
    expect(h.ops).toEqual([{ op: 'delete', filters: [['factor_id', 'eq', FACTOR]] }]);
  });

  it('never throws, on an error or a thrown call', async () => {
    h.errors.delete = [{ code: '57014' }];
    await expect(dropFactorConfirm(FACTOR)).resolves.toBeUndefined();
    h.throwOn = 'delete';
    await expect(dropFactorConfirm(FACTOR)).resolves.toBeUndefined();
    expect(h.reports).toEqual([]);
  });
});

describe('reportRefusedAfterPermission', () => {
  it('reports once an hour per account, at error level, with no id', async () => {
    await reportRefusedAfterPermission(USER, 'set_up');
    expect(h.limiter).toEqual([`factor-confirm-refused-report:${USER}`]);
    expect(h.reports).toHaveLength(1);
    expect(h.reports[0]!.ctx.tag).toBe('factor_confirm_refused_after_permission');
    expect(h.reports[0]!.ctx.level).toBe('error');
    expect(JSON.stringify(h.reports[0])).not.toContain(USER);
  });

  it('is silent when the limiter says no, and never throws', async () => {
    h.limiterAllows = false;
    await expect(reportRefusedAfterPermission(USER, 'set_up')).resolves.toBeUndefined();
    expect(h.reports).toEqual([]);
  });
});

describe('sweepFactorConfirmPermissions', () => {
  it('deletes only rows a day past their expiry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-02T12:00:00.000Z'));
    expect(await sweepFactorConfirmPermissions()).toEqual({ ok: true, missing: false });
    expect(h.ops).toEqual([
      { op: 'delete', filters: [['expires_at', 'lt', '2030-01-01T12:00:00.000Z']] },
    ]);
  });

  it('tolerates a missing table without a report', async () => {
    h.errors.delete = [{ code: 'PGRST205' }];
    expect(await sweepFactorConfirmPermissions()).toEqual({ ok: false, missing: true });
    expect(h.reports).toEqual([]);
  });

  it('reports any other error (code only) and never throws', async () => {
    h.errors.delete = [{ code: '57014' }];
    expect(await sweepFactorConfirmPermissions()).toEqual({ ok: false, missing: false });
    expect(h.reports).toHaveLength(1);
    expect(h.reports[0]!.ctx.extra).toEqual({ code: '57014' });
    h.throwOn = 'delete';
    await expect(sweepFactorConfirmPermissions()).resolves.toEqual({ ok: false, missing: false });
  });
});
