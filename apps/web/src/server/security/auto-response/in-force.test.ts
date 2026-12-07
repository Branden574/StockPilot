// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { autoResponseSignedPayload, type AutoResponseKind } from '@stockpilot/core';

/**
 * The in-force read, against a database double. Security invariant: a
 * restriction is in force only when the host setting is armed, the database
 * says so and the signature verifies over the epoch now; a failure of any
 * kind is "not in force". A preservation checks neither and fails toward
 * keeping.
 */

type Answer = { data: unknown; error: unknown };

const h = vi.hoisted(() => {
  const s = {
    cronSecret: 'test-only-cron-secret-0123456789' as string | undefined,
    allowlist: 'admin@example.test' as string | undefined,
    rpc: vi.fn<(name: string, args: unknown, signal: AbortSignal) => Promise<Answer>>(),
    createAdminClient: vi.fn(),
    reportError: vi.fn(async (_e: unknown, _c: unknown) => undefined),
    isArmed: vi.fn(() => true),
    env: {} as Record<string, unknown>,
  };
  Object.defineProperty(s.env, 'CRON_SECRET', { get: () => s.cronSecret });
  Object.defineProperty(s.env, 'STOCKPILOT_PLATFORM_ADMIN_EMAILS', { get: () => s.allowlist });
  return s;
});

vi.mock('@/lib/env', () => ({
  get env() {
    return h.env;
  },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.createAdminClient }));
vi.mock('./armed', () => ({ isArmed: h.isArmed }));

import {
  AUTO_RESPONSE_IN_FORCE_TIMEOUT_MS,
  __resetAutoResponseInForceForTests,
  autoResponseInForce,
} from './in-force';
import { signAutoResponseModeOn } from './mode-signature';

const USER = '00000000-0000-4000-8000-000000000001';
const ORG = '00000000-0000-4000-8000-000000000002';
const ACTOR = '00000000-0000-4000-8000-000000000006';
const CHANGE = '00000000-0000-4000-8000-000000000007';
const RESPONSE = '00000000-0000-4000-8000-000000000008';
const EPOCH = '7000000000000000001:1';

const ROW = {
  response_id: RESPONSE,
  decided_at: '2026-01-03T00:00:00.000Z',
  expires_at: '2026-01-03T01:00:00.000Z',
  object_id: null,
  params: {},
};

function payload(kind: AutoResponseKind, epoch: string) {
  return autoResponseSignedPayload({
    kind,
    changedAt: '2026-01-02T03:04:05.678Z',
    actorUserId: ACTOR,
    changeId: CHANGE,
    clusterEpoch: epoch,
  })!;
}

/** An in-force answer for a restriction, signed under `setUnder` and written with `epochNow`. */
function restrictionInForce(kind: AutoResponseKind, setUnder = EPOCH, epochNow = EPOCH) {
  return {
    refused: null,
    in_force: true,
    why_not: null,
    kind,
    preservation: false,
    rows: [ROW],
    kind_mode_change_id: CHANGE,
    kind_mode_signature: signAutoResponseModeOn(payload(kind, setUnder)),
    kind_signed_payload: payload(kind, epochNow),
  };
}

const ok = (data: unknown): Promise<Answer> => Promise.resolve({ data, error: null });
const fail = (code: string): Promise<Answer> => Promise.resolve({ data: null, error: { code } });

beforeEach(() => {
  __resetAutoResponseInForceForTests();
  h.rpc.mockReset();
  h.createAdminClient.mockReset();
  h.createAdminClient.mockImplementation(() => ({
    rpc: (name: string, args?: unknown) => ({
      abortSignal: (signal: AbortSignal) => h.rpc(name, args, signal),
    }),
  }));
  h.reportError.mockClear();
  h.isArmed.mockReset();
  h.isArmed.mockReturnValue(true);
  h.cronSecret = 'test-only-cron-secret-0123456789';
  h.allowlist = 'admin@example.test';
});

afterEach(() => vi.useRealTimers());

describe('a restriction', () => {
  const kind = 'require_code_after_not_me' as const;
  const target = { user_id: USER };

  it('is in force when armed, answered in force and signed over the epoch now', async () => {
    h.rpc.mockImplementation(() => ok(restrictionInForce(kind)));
    const result = await autoResponseInForce(kind, target);
    expect(result).toMatchObject({ inForce: true, known: true });
    const [name, args] = h.rpc.mock.calls[0]!;
    expect(name).toBe('platform_auto_response_in_force');
    expect(args).toEqual({
      p_kind: kind,
      p_target: target,
      p_admin_emails: ['admin@example.test'],
    });
  });

  it('is not in force and reads nothing when the host setting is not armed', async () => {
    h.isArmed.mockReturnValue(false);
    expect(await autoResponseInForce(kind, target)).toEqual({ inForce: false, why: 'not_armed' });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('reads the host setting again after the answer', async () => {
    h.isArmed.mockReturnValueOnce(true).mockReturnValue(false);
    h.rpc.mockImplementation(() => ok(restrictionInForce(kind)));
    expect(await autoResponseInForce(kind, target)).toEqual({ inForce: false, why: 'not_armed' });
  });

  it('is not in force for a bad signature', async () => {
    h.rpc.mockImplementation(() =>
      ok({ ...restrictionInForce(kind), kind_mode_signature: 'b'.repeat(64) }),
    );
    expect(await autoResponseInForce(kind, target)).toEqual({
      inForce: false,
      why: 'signature_invalid',
    });
  });

  it('is not in force when the epoch changed since the on', async () => {
    h.rpc.mockImplementation(() => ok(restrictionInForce(kind, EPOCH, '7000000000000000001:2')));
    expect(await autoResponseInForce(kind, target)).toEqual({
      inForce: false,
      why: 'signature_invalid',
    });
  });

  it('is not in force with no signed text (an epoch that cannot be read)', async () => {
    h.rpc.mockImplementation(() => ok({ ...restrictionInForce(kind), kind_signed_payload: null }));
    expect(await autoResponseInForce(kind, target)).toEqual({
      inForce: false,
      why: 'signature_invalid',
    });
  });

  it('is not in force for a signature of another change', async () => {
    h.rpc.mockImplementation(() =>
      ok({
        ...restrictionInForce(kind),
        kind_mode_change_id: '00000000-0000-4000-8000-00000000000f',
      }),
    );
    expect(await autoResponseInForce(kind, target)).toEqual({
      inForce: false,
      why: 'signature_invalid',
    });
  });

  it('is not in force when there is no key', async () => {
    h.rpc.mockImplementation(() => ok(restrictionInForce(kind)));
    h.cronSecret = undefined;
    expect(await autoResponseInForce(kind, target)).toEqual({
      inForce: false,
      why: 'signature_invalid',
    });
  });

  it('passes an empty allowlist as it is (the database then cannot tell)', async () => {
    h.allowlist = '';
    h.rpc.mockImplementation(() =>
      ok({ ...restrictionInForce(kind), in_force: false, rows: [], why_not: 'cannot_tell' }),
    );
    expect(await autoResponseInForce(kind, target)).toEqual({ inForce: false, why: 'cannot_tell' });
    expect((h.rpc.mock.calls[0]![1] as Record<string, unknown>).p_admin_emails).toEqual([]);
  });

  it.each(['55P03', '42501', 'PGRST202', 'XX000'])(
    'is not in force on the error %s',
    async (code) => {
      h.rpc.mockImplementation(() => fail(code));
      expect(await autoResponseInForce(kind, target)).toMatchObject({ inForce: false });
    },
  );

  it('is not in force past its time limit', async () => {
    vi.useFakeTimers();
    h.rpc.mockImplementation(() => new Promise<Answer>(() => undefined));
    const pending = autoResponseInForce(kind, target);
    await vi.advanceTimersByTimeAsync(AUTO_RESPONSE_IN_FORCE_TIMEOUT_MS);
    expect(await pending).toEqual({ inForce: false, why: 'timeout' });
  });

  it('is not in force for an answer it cannot read', async () => {
    h.rpc.mockImplementation(() => ok({ in_force: true }));
    expect(await autoResponseInForce(kind, target)).toEqual({ inForce: false, why: 'unreadable' });
  });

  it('is not in force for a target of the wrong shape, reads nothing, and reports it as an error', async () => {
    expect(await autoResponseInForce(kind, { organization_id: ORG })).toEqual({
      inForce: false,
      why: 'not_a_target',
    });
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: 'error', extra: { what: 'restriction:not_a_target' } }),
    );
  });

  it('is not in force when the database says so', async () => {
    h.rpc.mockImplementation(() =>
      ok({ ...restrictionInForce(kind), in_force: false, rows: [], why_not: 'all_off' }),
    );
    expect(await autoResponseInForce(kind, target)).toEqual({ inForce: false, why: 'all_off' });
  });
});

describe('a preservation', () => {
  const kind = 'pause_auto_delete' as const;
  const target = { organization_id: ORG };

  it('checks neither the host setting nor a signature', async () => {
    h.isArmed.mockReturnValue(false);
    h.rpc.mockImplementation(() =>
      ok({
        refused: null,
        in_force: true,
        why_not: null,
        kind,
        preservation: true,
        rows: [ROW],
        kind_mode_change_id: null,
        kind_mode_signature: null,
        kind_signed_payload: null,
      }),
    );
    expect(await autoResponseInForce(kind, target)).toMatchObject({ inForce: true, known: true });
    expect(h.isArmed).not.toHaveBeenCalled();
  });

  it('is not in force when the database says none', async () => {
    h.rpc.mockImplementation(() =>
      ok({ refused: null, in_force: false, why_not: 'none', kind, preservation: true, rows: [] }),
    );
    expect(await autoResponseInForce(kind, target)).toEqual({ inForce: false, why: 'none' });
  });

  it.each(['55P03', 'XX000'])('keeps on the error %s', async (code) => {
    h.rpc.mockImplementation(() => fail(code));
    expect(await autoResponseInForce(kind, target)).toEqual({
      inForce: true,
      known: false,
      rows: [],
    });
  });

  it('keeps past its time limit', async () => {
    vi.useFakeTimers();
    h.rpc.mockImplementation(() => new Promise<Answer>(() => undefined));
    const pending = autoResponseInForce(kind, target);
    await vi.advanceTimersByTimeAsync(AUTO_RESPONSE_IN_FORCE_TIMEOUT_MS);
    expect(await pending).toEqual({ inForce: true, known: false, rows: [] });
  });

  it('keeps on an answer it cannot read', async () => {
    h.rpc.mockImplementation(() => ok({ nonsense: true }));
    expect(await autoResponseInForce(kind, target)).toEqual({
      inForce: true,
      known: false,
      rows: [],
    });
  });

  it('keeps when the database is not reachable', async () => {
    h.createAdminClient.mockImplementation(() => {
      throw new Error('not configured');
    });
    expect(await autoResponseInForce(kind, target)).toEqual({
      inForce: true,
      known: false,
      rows: [],
    });
  });

  it('keeps on a target of the wrong shape, reads nothing, and reports it as an error', async () => {
    expect(await autoResponseInForce(kind, { user_id: ORG })).toEqual({
      inForce: true,
      known: false,
      rows: [],
    });
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: 'error', extra: { what: 'preservation:not_a_target' } }),
    );
  });

  it("keeps on the database's refusal of the ask, reported as an error", async () => {
    h.rpc.mockImplementation(() =>
      ok({
        refused: 'not_a_target',
        in_force: false,
        why_not: null,
        kind,
        preservation: true,
        rows: [],
      }),
    );
    expect(await autoResponseInForce(kind, target)).toEqual({
      inForce: true,
      known: false,
      rows: [],
    });
    expect(h.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: 'error' }),
    );
  });

  it('a read that times out keeps, reported only as a warning (the weather, not a mistake)', async () => {
    h.rpc.mockImplementation(() => fail('55P03'));
    await autoResponseInForce(kind, target);
    expect(h.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: 'warning' }),
    );
  });

  it('a restore point is read by organization, or by organization and object', async () => {
    h.rpc.mockImplementation(() =>
      ok({
        refused: null,
        in_force: false,
        why_not: 'none',
        kind: 'keep_restore_point',
        preservation: true,
        rows: [],
      }),
    );
    await autoResponseInForce('keep_restore_point', { organization_id: ORG });
    await autoResponseInForce('keep_restore_point', {
      organization_id: ORG,
      object_id: '00000000-0000-4000-8000-000000000004',
    });
    expect(h.rpc).toHaveBeenCalledTimes(2);
  });
});
