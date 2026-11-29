// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_SET_REFUSALS,
  AUTO_RESPONSE_SET_REFUSAL_WORDS,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
  AUTO_RESPONSE_UNDO_REFUSALS,
  AUTO_RESPONSE_UNDO_REFUSAL_WORDS,
  AUTO_RESPONSE_WORDS as W,
  parseAutoResponseSignedPayload,
} from '@stockpilot/core';

/**
 * The console's automatic response presses, against a database double.
 * Security invariant: the all-off press asks for no code and never more
 * than the console's own rule; everything that loosens asks for a fresh
 * code (and its typed word); every refusal of the setter and the undo is
 * answered in plain words; an on is signed over the epoch read in the same
 * request, and offered no epoch, nothing is signed.
 */

type Answer = { data: unknown; error: unknown };

const h = vi.hoisted(() => ({
  env: { CRON_SECRET: 'test-only-cron-secret-0123456789' as string | undefined },
  consoleRead: vi.fn(async () => ({ ok: true }) as { ok: boolean }),
  admin: vi.fn(),
  rpc: vi.fn<(name: string, args: Record<string, unknown>) => Promise<Answer>>(),
  report: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  readConsole: vi.fn(async (_opts: unknown) => ({ ok: false })),
}));

vi.mock('@/lib/env', () => ({
  get env() {
    return h.env;
  },
}));
vi.mock('@/lib/auth/platform-admin', () => ({
  checkPlatformConsoleRead: () => h.consoleRead(),
  checkPlatformAdmin: (opts: unknown) => h.admin(opts),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    rpc: (name: string, args: Record<string, unknown> = {}) => ({
      abortSignal: () => h.rpc(name, args),
    }),
  }),
}));
vi.mock('@/server/services/platform/auto-response', () => ({
  readAutoResponseConsole: (opts: unknown) => h.readConsole(opts),
}));

import {
  readAutoResponseAction,
  releaseAllOffAction,
  resumeAutoResponseKindAction,
  setAutoResponseCapAction,
  setAutoResponseModeAction,
  turnAllAutoResponseOffAction,
  undoAutoResponseAction,
  undoEverythingInForceAction,
} from './auto-response';
import { autoResponseModeSignatureOk } from '@/server/security/auto-response/mode-signature';

const ACTOR = '00000000-0000-4000-8000-000000000006';
const RESPONSE = '00000000-0000-4000-8000-000000000008';
const STEP_UP_AT = '2026-01-03T00:00:00.000Z';
const EPOCH = '7000000000000000001:1';

const changed = (name = 'all_off') => ({
  data: {
    changed: true,
    refused: null,
    name,
    kind: null,
    old_value: false,
    new_value: true,
    changed_at: '2026-01-03T00:00:01.000Z',
    change_id: '00000000-0000-4000-8000-0000000000aa',
  },
  error: null,
});
const refusedSet = (word: string) => ({
  data: {
    changed: false,
    refused: word,
    name: null,
    kind: null,
    old_value: null,
    new_value: null,
    changed_at: null,
    change_id: null,
  },
  error: null,
});
const kindsRead = (epoch: string | null) => ({
  data: {
    refused: null,
    generated_at: '2026-01-03T00:00:00.000Z',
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
      mode: 'record_only',
      mode_changed_at: null,
      mode_changed_by: null,
      mode_change_id: null,
      mode_signature: null,
      mode_epoch: null,
      signed_payload: null,
      review_ref: null,
      record_only_since: '2025-12-01T00:00:00.000Z',
      tripped_at: null,
      tripped_cap: null,
      runaway_at: null,
      caps: { ...AUTO_RESPONSE_KIND_CAP_DEFAULTS[kind] },
    })),
  },
  error: null,
});

function passGate() {
  h.admin.mockImplementation(async (opts: { requireStepUp?: boolean } = {}) => ({
    ok: true,
    session: { userId: ACTOR },
    verifiedEmail: 'admin@example.test',
    verifiedUserId: ACTOR,
    ...(opts?.requireStepUp ? { stepUpAt: STEP_UP_AT } : {}),
  }));
}

const setCalls = () =>
  h.rpc.mock.calls.filter(([n]) => n === 'platform_auto_response_set').map(([, a]) => a);
const askedForCode = () =>
  h.admin.mock.calls.some(([o]) => (o as { requireStepUp?: boolean })?.requireStepUp === true);

beforeEach(() => {
  h.env.CRON_SECRET = 'test-only-cron-secret-0123456789';
  h.consoleRead.mockReset();
  h.consoleRead.mockResolvedValue({ ok: true });
  h.admin.mockReset();
  passGate();
  h.rpc.mockReset();
  h.rpc.mockImplementation(async (name) =>
    name === 'platform_auto_response_kinds_read' ? kindsRead(EPOCH) : changed(),
  );
  h.report.mockClear();
  h.readConsole.mockClear();
});

describe('the read', () => {
  it('reads nothing when the console rule refuses', async () => {
    h.consoleRead.mockResolvedValue({ ok: false });
    expect(await readAutoResponseAction({ kind: null, outcome: null, limit: 50 })).toEqual({
      ok: false,
    });
    expect(h.readConsole).not.toHaveBeenCalled();
  });

  it('reads with a strict input', async () => {
    await readAutoResponseAction({ kind: 'pause_auto_delete', outcome: 'skipped', limit: 100 });
    expect(h.readConsole).toHaveBeenCalledWith({
      kind: 'pause_auto_delete',
      outcome: 'skipped',
      limit: 100,
    });
    expect(await readAutoResponseAction({ kind: null, outcome: null, limit: 500 })).toEqual({
      ok: false,
    });
    expect(
      await readAutoResponseAction({ kind: null, outcome: null, limit: 50, extra: 1 }),
    ).toEqual({ ok: false });
  });
});

describe('turn all automatic response off', () => {
  it('is one tap with no code: the console rule and the verified actor, then the safe direction', async () => {
    const res = await turnAllAutoResponseOffAction();
    expect(res).toEqual({
      ok: true,
      data: { changed: true, refused: null, message: W.turnAllOffDone },
    });
    expect(askedForCode()).toBe(false);
    expect(h.consoleRead).toHaveBeenCalledTimes(1);
    expect(setCalls()).toEqual([
      expect.objectContaining({
        p_actor_user_id: ACTOR,
        p_name: 'all_off',
        p_kind: null,
        p_value: true,
        p_expected: null,
        p_step_up_at: null,
      }),
    ]);
  });

  it('already off is said as such', async () => {
    h.rpc.mockResolvedValue(refusedSet('unchanged'));
    const res = await turnAllAutoResponseOffAction();
    expect(res).toMatchObject({ ok: true, data: { changed: false, message: W.turnAllOffAlready } });
  });

  it('a switch that does not answer says how else to turn it off', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: '55P03' } });
    const res = await turnAllAutoResponseOffAction();
    expect(res).toMatchObject({ ok: false, error: { message: W.failedOff } });
  });

  it('refuses, and changes nothing, outside the console rule', async () => {
    h.consoleRead.mockResolvedValue({ ok: false });
    expect(await turnAllAutoResponseOffAction()).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('refuses when the verified id is not the session id', async () => {
    h.admin.mockResolvedValue({
      ok: true,
      session: { userId: '00000000-0000-4000-8000-0000000000ff' },
      verifiedEmail: 'admin@example.test',
      verifiedUserId: ACTOR,
    });
    expect(await turnAllAutoResponseOffAction()).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe('turn it back on', () => {
  it('needs a fresh code and the typed word ARM', async () => {
    expect(await releaseAllOffAction({ confirm: 'arm' })).toMatchObject({
      ok: false,
      error: { message: W.wrongWord },
    });
    expect(h.rpc).not.toHaveBeenCalled();
    const res = await releaseAllOffAction({ confirm: 'ARM' });
    expect(res).toMatchObject({ ok: true, data: { changed: true } });
    expect(askedForCode()).toBe(true);
    expect(setCalls()).toEqual([
      expect.objectContaining({
        p_name: 'all_off',
        p_value: false,
        p_expected: true,
        p_step_up_at: STEP_UP_AT,
      }),
    ]);
  });

  it('a stale code asks for the code in place, and nothing is sent', async () => {
    h.admin.mockResolvedValue({ ok: false, reason: 'aal2_required' });
    expect(await releaseAllOffAction({ confirm: 'ARM' })).toEqual({
      ok: false,
      error: { code: 'forbidden', message: W.stepUpAgain, details: { reason: 'aal2_required' } },
    });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("the setter's step_up_stale asks for the code too", async () => {
    h.rpc.mockResolvedValue(refusedSet('step_up_stale'));
    expect(await releaseAllOffAction({ confirm: 'ARM' })).toMatchObject({
      ok: false,
      error: { details: { reason: 'aal2_required' } },
    });
  });
});

describe('a mode', () => {
  it('off to record only is one tap', async () => {
    await setAutoResponseModeAction({
      kind: 'prove_again_new_place',
      from: 'off',
      to: 'record_only',
    });
    expect(askedForCode()).toBe(false);
    expect(setCalls()[0]).toMatchObject({
      p_name: 'mode',
      p_value: 'record_only',
      p_expected: 'off',
    });
  });

  it("lowering is one tap, but a preservation's needs a fresh code", async () => {
    await setAutoResponseModeAction({
      kind: 'prove_again_new_place',
      from: 'record_only',
      to: 'off',
    });
    expect(askedForCode()).toBe(false);
    h.admin.mockClear();
    await setAutoResponseModeAction({ kind: 'keep_restore_point', from: 'record_only', to: 'off' });
    expect(askedForCode()).toBe(true);
    expect(setCalls()[1]).toMatchObject({ p_step_up_at: STEP_UP_AT });
  });

  it('a change the console does not offer is refused before any gate', async () => {
    expect(
      await setAutoResponseModeAction({ kind: 'pause_auto_delete', from: 'off', to: 'on' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'validation_error' },
    });
    expect(h.admin).not.toHaveBeenCalled();
  });

  describe('switching on', () => {
    const on = { kind: 'hold_invites_after_not_me', from: 'record_only', to: 'on' } as const;

    it('needs a fresh code, the kind typed out and a review', async () => {
      expect(
        await setAutoResponseModeAction({
          ...on,
          typedKind: 'Hold invites',
          reviewRef: 'REVIEW-0001',
        }),
      ).toMatchObject({
        ok: false,
        error: { message: W.wrongWord },
      });
      expect(askedForCode()).toBe(true);
      expect(
        await setAutoResponseModeAction({ ...on, typedKind: on.kind, reviewRef: 'review 1' }),
      ).toMatchObject({
        ok: true,
        data: { changed: false, refused: 'no_review' },
      });
      expect(setCalls()).toHaveLength(0);
    });

    it('is signed over the epoch read in the same request', async () => {
      const res = await setAutoResponseModeAction({
        ...on,
        typedKind: on.kind,
        reviewRef: 'REVIEW-0001',
      });
      expect(res).toMatchObject({ ok: true, data: { changed: true } });
      const order = h.rpc.mock.calls.map(([n]) => n);
      expect(order).toEqual(['platform_auto_response_kinds_read', 'platform_auto_response_set']);
      const args = setCalls()[0]!;
      expect(args).toMatchObject({
        p_name: 'mode',
        p_kind: on.kind,
        p_value: 'on',
        p_expected: 'record_only',
        p_review_ref: 'REVIEW-0001',
        p_step_up_at: STEP_UP_AT,
      });
      const payload = [
        'auto-response/mode/v2',
        on.kind,
        'on',
        args.p_changed_at,
        ACTOR,
        args.p_change_id,
        EPOCH,
      ].join('|');
      expect(parseAutoResponseSignedPayload(payload)).not.toBeNull();
      expect(
        autoResponseModeSignatureOk({
          kind: on.kind,
          payload,
          signature: args.p_signature,
          changeId: args.p_change_id as string,
        }),
      ).toBe(true);
    });

    it('offers no on without an epoch, and signs nothing', async () => {
      h.rpc.mockImplementation(async (name) =>
        name === 'platform_auto_response_kinds_read' ? kindsRead(null) : changed(),
      );
      const res = await setAutoResponseModeAction({
        ...on,
        typedKind: on.kind,
        reviewRef: 'REVIEW-0001',
      });
      expect(res).toEqual({
        ok: true,
        data: { changed: false, refused: 'no_epoch', message: W.noEpochForOn },
      });
      expect(setCalls()).toHaveLength(0);
    });

    it('signs nothing without a key', async () => {
      h.env.CRON_SECRET = undefined;
      const res = await setAutoResponseModeAction({
        ...on,
        typedKind: on.kind,
        reviewRef: 'REVIEW-0001',
      });
      expect(res).toMatchObject({ ok: true, data: { refused: 'no_signature' } });
      expect(setCalls()).toHaveLength(0);
    });

    it("the database's 7 days of record only is said in plain words", async () => {
      h.rpc.mockImplementation(async (name) =>
        name === 'platform_auto_response_kinds_read'
          ? kindsRead(EPOCH)
          : refusedSet('record_only_too_short'),
      );
      const res = await setAutoResponseModeAction({
        ...on,
        typedKind: on.kind,
        reviewRef: 'REVIEW-0001',
      });
      expect(res).toEqual({
        ok: true,
        data: {
          changed: false,
          refused: 'record_only_too_short',
          message: AUTO_RESPONSE_SET_REFUSAL_WORDS.record_only_too_short,
        },
      });
    });
  });
});

describe("the setter's refusals", () => {
  it.each(AUTO_RESPONSE_SET_REFUSALS.filter((w) => w !== 'step_up_stale').map((w) => [w]))(
    '%s is answered in plain words',
    async (word) => {
      h.rpc.mockResolvedValue(refusedSet(word));
      const res = await setAutoResponseModeAction({
        kind: 'support' as never,
        from: 'off',
        to: 'record_only',
      });
      // An input that is not a kind never reaches the setter.
      expect(res).toMatchObject({ ok: false, error: { code: 'validation_error' } });
      const real = await setAutoResponseModeAction({
        kind: 'prove_again_new_place',
        from: 'off',
        to: 'record_only',
      });
      expect(real).toEqual({
        ok: true,
        data: { changed: false, refused: word, message: AUTO_RESPONSE_SET_REFUSAL_WORDS[word] },
      });
      expect(AUTO_RESPONSE_SET_REFUSAL_WORDS[word]).not.toMatch(/_/);
    },
  );
});

describe('resume and limits', () => {
  it('resume needs a fresh code', async () => {
    await resumeAutoResponseKindAction({ kind: 'slow_public_source' });
    expect(askedForCode()).toBe(true);
    expect(setCalls()[0]).toMatchObject({
      p_name: 'resume',
      p_kind: 'slow_public_source',
      p_value: null,
    });
  });

  it('raising a limit needs a fresh code; lowering is one tap', async () => {
    await setAutoResponseCapAction({
      kind: 'slow_public_source',
      name: 'per_hour',
      from: 50,
      to: 60,
    });
    expect(askedForCode()).toBe(true);
    h.admin.mockClear();
    await setAutoResponseCapAction({
      kind: 'slow_public_source',
      name: 'per_hour',
      from: 50,
      to: 40,
    });
    expect(askedForCode()).toBe(false);
    expect(setCalls()[1]).toMatchObject({
      p_name: 'per_hour',
      p_value: 40,
      p_expected: 50,
      p_step_up_at: null,
    });
  });

  it("lowering a preservation's limit, or their runaway bound, needs a fresh code", async () => {
    await setAutoResponseCapAction({ kind: 'pause_auto_delete', name: 'per_hour', from: 5, to: 4 });
    expect(askedForCode()).toBe(true);
    h.admin.mockClear();
    await setAutoResponseCapAction({
      kind: null,
      name: 'preserve_runaway_per_hour',
      from: 100,
      to: 60,
    });
    expect(askedForCode()).toBe(true);
  });

  it("a kind's limit without its kind, or a shared one with a kind, is refused", async () => {
    expect(
      await setAutoResponseCapAction({ kind: null, name: 'per_hour', from: 5, to: 4 }),
    ).toMatchObject({ ok: false });
    expect(
      await setAutoResponseCapAction({
        kind: 'pause_auto_delete',
        name: 'people_per_hour',
        from: 5,
        to: 4,
      }),
    ).toMatchObject({ ok: false });
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe('undo', () => {
  const undoAnswer = (over: Record<string, unknown> = {}) => ({
    data: {
      undone: 1,
      refused: null,
      response_id: RESPONSE,
      kind: null,
      preservation: false,
      was_in_force: true,
      ...over,
    },
    error: null,
  });

  it('a restriction is one tap; a preservation needs a fresh code', async () => {
    h.rpc.mockResolvedValue(undoAnswer());
    await undoAutoResponseAction({ responseId: RESPONSE, kind: 'require_code_after_not_me' });
    expect(askedForCode()).toBe(false);
    h.admin.mockClear();
    await undoAutoResponseAction({ responseId: RESPONSE, kind: 'keep_restore_point' });
    expect(askedForCode()).toBe(true);
    const calls = h.rpc.mock.calls.map(([, a]) => a);
    expect(calls).toEqual([
      { p_actor_user_id: ACTOR, p_response_id: RESPONSE, p_step_up_at: null },
      { p_actor_user_id: ACTOR, p_response_id: RESPONSE, p_step_up_at: STEP_UP_AT },
    ]);
  });

  it('everything in force needs a fresh code and the typed word UNDO', async () => {
    h.rpc.mockResolvedValue(undoAnswer({ undone: 3 }));
    expect(await undoEverythingInForceAction({ confirm: 'undo' })).toMatchObject({ ok: false });
    expect(h.rpc).not.toHaveBeenCalled();
    expect(await undoEverythingInForceAction({ confirm: 'UNDO' })).toMatchObject({
      ok: true,
      data: { changed: true, undone: 3 },
    });
    expect(askedForCode()).toBe(true);
    expect(h.rpc.mock.calls[0]![1]).toEqual({
      p_actor_user_id: ACTOR,
      p_response_id: null,
      p_step_up_at: STEP_UP_AT,
    });
  });

  it.each(AUTO_RESPONSE_UNDO_REFUSALS.filter((w) => w !== 'step_up_stale').map((w) => [w]))(
    'the refusal %s is answered in plain words',
    async (word) => {
      h.rpc.mockResolvedValue(undoAnswer({ undone: 0, refused: word }));
      expect(
        await undoAutoResponseAction({ responseId: RESPONSE, kind: 'require_code_after_not_me' }),
      ).toEqual({
        ok: true,
        data: {
          changed: false,
          refused: word,
          message: AUTO_RESPONSE_UNDO_REFUSAL_WORDS[word],
          undone: 0,
        },
      });
    },
  );

  it("the undo's step_up_stale asks for the code", async () => {
    h.rpc.mockResolvedValue(undoAnswer({ undone: 0, refused: 'step_up_stale' }));
    expect(
      await undoAutoResponseAction({ responseId: RESPONSE, kind: 'pause_auto_delete' }),
    ).toMatchObject({
      ok: false,
      error: { details: { reason: 'aal2_required' } },
    });
  });
});
