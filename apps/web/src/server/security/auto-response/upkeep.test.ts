// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
} from '@stockpilot/core';

/**
 * Automatic response's upkeep, against a database double: the sweep while it
 * says more, the kinds read's findings (a runaway under an hour old, one in
 * the future, a trip, an on under another epoch), the purge while it says
 * more; counts only in the answers, and never a throw.
 */

type Answer = { data: unknown; error: unknown };

const h = vi.hoisted(() => ({
  rpc: vi.fn<(name: string) => Promise<Answer>>(),
  createAdminClient: vi.fn(),
  reportError: vi.fn(async (_e: unknown, _c: unknown) => undefined),
}));

vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.createAdminClient }));

import {
  AUTO_RESPONSE_PURGE_BUSY_PAUSE_MS,
  AUTO_RESPONSE_UPKEEP_CALL_MS,
  AUTO_RESPONSE_UPKEEP_MAX_CALLS,
  runAutoResponsePurge,
  runAutoResponseSweep,
} from './upkeep';

const EPOCH = '7000000000000000001:1';
const NOW = '2026-01-03T12:00:00.000Z';

function kindsRead(
  over: Partial<Record<string, Record<string, unknown>>> = {},
  epoch: string | null = EPOCH,
) {
  return {
    refused: null,
    generated_at: NOW,
    cluster_epoch: epoch,
    state: {
      all_off: false,
      all_off_at: null,
      all_off_via: null,
      all_off_released_at: null,
      caps: { ...AUTO_RESPONSE_STATE_CAP_DEFAULTS },
      last_sweep_at: null,
    },
    kinds: AUTO_RESPONSE_KINDS.map((kind) => ({
      kind,
      mode: 'off',
      mode_changed_at: null,
      mode_changed_by: null,
      mode_change_id: null,
      mode_signature: null,
      mode_epoch: null,
      signed_payload: null,
      review_ref: null,
      record_only_since: null,
      tripped_at: null,
      tripped_cap: null,
      runaway_at: null,
      caps: { ...AUTO_RESPONSE_KIND_CAP_DEFAULTS[kind] },
      ...over[kind],
    })),
  };
}

const sweepAnswer = (more: boolean, busy = false) => ({
  lapsed: 2,
  hashes_cleared: 3,
  networks_purged: 1,
  more,
  busy,
});

function database(answers: Record<string, Array<() => Promise<Answer>>>) {
  const used: Record<string, number> = {};
  h.rpc.mockImplementation((name) => {
    const list = answers[name];
    if (!list) return Promise.resolve({ data: null, error: { code: 'PGRST202' } });
    const i = used[name] ?? 0;
    used[name] = i + 1;
    return list[Math.min(i, list.length - 1)]!();
  });
}
const ok = (data: unknown) => () => Promise.resolve({ data, error: null });
const fail = (code: string) => () => Promise.resolve({ data: null, error: { code } });
const calls = (name: string) => h.rpc.mock.calls.filter(([n]) => n === name).length;

beforeEach(() => {
  h.rpc.mockReset();
  h.createAdminClient.mockReset();
  h.createAdminClient.mockImplementation(() => ({
    rpc: (name: string) => ({ abortSignal: () => h.rpc(name) }),
  }));
  h.reportError.mockClear();
});

describe('runAutoResponseSweep', () => {
  it('sweeps while there is more, then reads the kinds; counts only', async () => {
    database({
      platform_auto_response_sweep: [ok(sweepAnswer(true)), ok(sweepAnswer(false))],
      platform_auto_response_kinds_read: [ok(kindsRead())],
    });
    const run = await runAutoResponseSweep();
    expect(run).toEqual({
      ok: true,
      lapsed: 4,
      hashesCleared: 6,
      networksPurged: 2,
      calls: 2,
      stop: null,
      missing: false,
      findings: 0,
    });
    expect(calls('platform_auto_response_kinds_read')).toBe(1);
    expect(h.reportError).not.toHaveBeenCalled();
  });

  it('stops at once when the other upkeep holds its lock', async () => {
    database({
      platform_auto_response_sweep: [
        ok({ ...sweepAnswer(false), lapsed: 0, hashes_cleared: 0, networks_purged: 0, busy: true }),
      ],
      platform_auto_response_kinds_read: [ok(kindsRead())],
    });
    expect(await runAutoResponseSweep()).toMatchObject({ ok: true, calls: 1, stop: 'busy' });
  });

  it('stops on 55P03 without an error', async () => {
    database({
      platform_auto_response_sweep: [fail('55P03')],
      platform_auto_response_kinds_read: [ok(kindsRead())],
    });
    expect(await runAutoResponseSweep()).toMatchObject({ ok: true, stop: 'busy' });
    expect(h.reportError).not.toHaveBeenCalled();
  });

  it('makes at most its calls', async () => {
    database({
      platform_auto_response_sweep: [ok(sweepAnswer(true))],
      platform_auto_response_kinds_read: [ok(kindsRead())],
    });
    const run = await runAutoResponseSweep();
    expect(run).toMatchObject({ calls: AUTO_RESPONSE_UPKEEP_MAX_CALLS, stop: 'call_limit' });
  });

  it('a missing function is not ok and is reported by its code', async () => {
    database({
      platform_auto_response_sweep: [fail('PGRST202')],
      platform_auto_response_kinds_read: [ok(kindsRead())],
    });
    expect(await runAutoResponseSweep()).toMatchObject({ ok: false, missing: true });
    expect(h.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ extra: { step: 'sweep', code: 'PGRST202' } }),
    );
  });

  it('reports a runaway under an hour old as an error, an older one not at all', async () => {
    database({
      platform_auto_response_sweep: [ok(sweepAnswer(false))],
      platform_auto_response_kinds_read: [
        ok(
          kindsRead({
            keep_restore_point: { runaway_at: '2026-01-03T11:30:00.000Z' },
            pause_auto_delete: { runaway_at: '2026-01-03T10:00:00.000Z' },
          }),
        ),
      ],
    });
    const run = await runAutoResponseSweep();
    expect(run.findings).toBe(1);
    expect(h.reportError).toHaveBeenCalledTimes(1);
    expect(h.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: 'error', extra: { what: 'runaway', kind: 'R1' } }),
    );
  });

  it('reports a runaway in the future as an error', async () => {
    database({
      platform_auto_response_sweep: [ok(sweepAnswer(false))],
      platform_auto_response_kinds_read: [
        ok(kindsRead({ hold_invites_after_not_me: { runaway_at: '2026-01-03T12:05:00.000Z' } })),
      ],
    });
    await runAutoResponseSweep();
    expect(h.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: 'error', extra: { what: 'runaway_in_future', kind: 'E4' } }),
    );
  });

  it('reports a trip and an on under another epoch as warnings', async () => {
    database({
      platform_auto_response_sweep: [ok(sweepAnswer(false))],
      platform_auto_response_kinds_read: [
        ok(
          kindsRead({
            slow_public_source: {
              mode: 'record_only',
              record_only_since: '2026-01-01T00:00:00.000Z',
              tripped_at: '2026-01-03T11:00:00.000Z',
              tripped_cap: 'cap_kind_hour',
            },
            prove_again_new_place: {
              mode: 'on',
              mode_changed_at: '2026-01-02T00:00:00.000Z',
              mode_changed_by: '00000000-0000-4000-8000-000000000006',
              mode_change_id: '00000000-0000-4000-8000-000000000007',
              mode_signature: 'c'.repeat(64),
              mode_epoch: '7000000000000000001:0',
              record_only_since: '2025-12-01T00:00:00.000Z',
            },
          }),
        ),
      ],
    });
    const run = await runAutoResponseSweep();
    expect(run.findings).toBe(2);
    const extras = h.reportError.mock.calls.map(([, c]) => (c as { extra: unknown }).extra);
    expect(extras).toEqual([
      { what: 'tripped', kind: 'D1' },
      { what: 'epoch_changed', kind: 'I1' },
    ]);
  });

  it('a kinds read that fails is reported, and the sweep counts stand', async () => {
    database({
      platform_auto_response_sweep: [ok(sweepAnswer(false))],
      platform_auto_response_kinds_read: [fail('XX000')],
    });
    expect(await runAutoResponseSweep()).toMatchObject({ ok: true, lapsed: 2, findings: 0 });
    expect(h.reportError).toHaveBeenCalledTimes(1);
  });

  it('never throws when the database cannot be reached', async () => {
    h.createAdminClient.mockImplementation(() => {
      throw new Error('not configured');
    });
    await expect(runAutoResponseSweep()).resolves.toMatchObject({ ok: false });
  });
});

describe('runAutoResponsePurge', () => {
  it('purges while there is more; counts only', async () => {
    database({
      platform_auto_response_purge: [
        ok({ deleted: 500, overflow_deleted: 1, more: true, busy: false }),
        ok({ deleted: 3, overflow_deleted: 0, more: false, busy: false }),
      ],
    });
    expect(await runAutoResponsePurge()).toEqual({
      ok: true,
      deleted: 503,
      overflowDeleted: 1,
      calls: 2,
      stop: null,
      missing: false,
    });
  });

  it('a busy purge waits once and tries again, then stops without failing', async () => {
    vi.useFakeTimers();
    database({
      platform_auto_response_purge: [
        ok({ deleted: 0, overflow_deleted: 0, more: false, busy: true }),
      ],
    });
    const pending = runAutoResponsePurge();
    await vi.advanceTimersByTimeAsync(AUTO_RESPONSE_PURGE_BUSY_PAUSE_MS);
    expect(await pending).toMatchObject({ ok: true, stop: 'busy', calls: 2 });
    vi.useRealTimers();
  });

  it('a busy purge that is free on the second try carries on', async () => {
    vi.useFakeTimers();
    database({
      platform_auto_response_purge: [
        fail('55P03'),
        ok({ deleted: 7, overflow_deleted: 0, more: false, busy: false }),
      ],
    });
    const pending = runAutoResponsePurge();
    await vi.advanceTimersByTimeAsync(AUTO_RESPONSE_PURGE_BUSY_PAUSE_MS);
    expect(await pending).toMatchObject({ ok: true, stop: null, deleted: 7, calls: 2 });
    vi.useRealTimers();
  });

  it('a slow purge is a stop, not a failure', async () => {
    // A call that never answers: its time limit aborts it.
    h.createAdminClient.mockImplementation(() => ({
      rpc: () => ({
        abortSignal: (signal: AbortSignal) =>
          new Promise<Answer>((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      }),
    }));
    vi.useFakeTimers();
    const pending = runAutoResponsePurge();
    await vi.advanceTimersByTimeAsync(AUTO_RESPONSE_UPKEEP_CALL_MS);
    expect(await pending).toMatchObject({ ok: true, stop: 'timeout', calls: 1 });
    vi.useRealTimers();
  });

  it('a stop with work left is reported', async () => {
    database({
      platform_auto_response_purge: [
        ok({ deleted: 500, overflow_deleted: 0, more: true, busy: false }),
      ],
    });
    expect(await runAutoResponsePurge()).toMatchObject({ stop: 'call_limit' });
    expect(h.reportError).toHaveBeenCalledTimes(1);
  });

  it('a missing function is not ok', async () => {
    database({ platform_auto_response_purge: [fail('42883')] });
    expect(await runAutoResponsePurge()).toMatchObject({ ok: false, missing: true });
  });

  it('an answer it cannot read is not ok', async () => {
    database({ platform_auto_response_purge: [ok({ deleted: -1 })] });
    expect(await runAutoResponsePurge()).toMatchObject({ ok: false, missing: false });
  });
});
