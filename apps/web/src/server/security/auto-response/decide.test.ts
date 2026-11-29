// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_DECIDE_REFUSALS,
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
  autoResponseSignedPayload,
  type AutoResponseAsk,
  type AutoResponseKind,
} from '@stockpilot/core';

/**
 * The one decision module of automatic response, against a database double.
 * Security invariant: nothing acts in this release. Every refusal, a wait for
 * the decisions' lock (55P03), a time limit, an answer it cannot read, a bad
 * signature, an epoch that changed or cannot be read, an empty or unreadable
 * allowlist: each ends in "did not act" or a recorded no, and the kept kinds
 * read can only make a decision act less.
 */

type Answer = { data: unknown; error: unknown };

const h = vi.hoisted(() => {
  const s = {
    cronSecret: 'test-only-cron-secret-0123456789' as string | undefined,
    allowlist: 'admin@example.test' as string | undefined,
    allowlistThrows: false,
    rpc: vi.fn<(name: string, args: unknown, signal: AbortSignal) => Promise<Answer>>(),
    getUserById: vi.fn<(id: string) => Promise<Answer>>(),
    createAdminClient: vi.fn(),
    reportError: vi.fn(async (_e: unknown, _c: unknown) => undefined),
    after: vi.fn(),
    isArmed: vi.fn(() => false),
    env: {} as Record<string, unknown>,
  };
  Object.defineProperty(s.env, 'CRON_SECRET', { get: () => s.cronSecret });
  Object.defineProperty(s.env, 'STOCKPILOT_PLATFORM_ADMIN_EMAILS', {
    get: () => {
      if (s.allowlistThrows) throw new Error('unreadable');
      return s.allowlist;
    },
  });
  return s;
});

vi.mock('next/server', () => ({ after: h.after }));
vi.mock('@/lib/env', () => ({
  get env() {
    return h.env;
  },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.createAdminClient }));
vi.mock('./armed', () => ({ isArmed: h.isArmed }));

import {
  AUTO_RESPONSE_DECIDE_TIMEOUT_MS,
  AUTO_RESPONSE_KINDS_CACHE_MS,
  __resetAutoResponseDecideForTests,
  isActedDecision,
  scheduleAutoResponseDecision,
  type AutoResponseDecision,
} from './decide';
import { signAutoResponseModeOn } from './mode-signature';

/**
 * One decision as a detector gets it: scheduled, then the work handed to
 * after() run here (the inline form is not exported: review M3). The work
 * resolves with the decision.
 */
async function decideAutoResponseNow(
  ask: Parameters<typeof scheduleAutoResponseDecision>[0],
): Promise<AutoResponseDecision> {
  const before = h.after.mock.calls.length;
  scheduleAutoResponseDecision(ask);
  const work = h.after.mock.calls[before]?.[0] as (() => Promise<AutoResponseDecision>) | undefined;
  if (work === undefined) throw new Error('the decision was not handed to after()');
  return work();
}

/* ── tiny made-up data ── */
const USER = '00000000-0000-4000-8000-000000000001';
const ORG = '00000000-0000-4000-8000-000000000002';
const SESSION = '00000000-0000-4000-8000-000000000003';
const OBJECT = '00000000-0000-4000-8000-000000000004';
const ROW = '00000000-0000-4000-8000-000000000005';
const ACTOR = '00000000-0000-4000-8000-000000000006';
const CHANGE = '00000000-0000-4000-8000-000000000007';
const RESPONSE = '00000000-0000-4000-8000-000000000008';
const EPOCH = '7000000000000000001:1';
const VERIFIED_FACTOR = { id: '00000000-0000-4000-8000-000000000009', status: 'verified' };
const SIGNED_AT = '2026-01-02T03:04:05.678Z';

const holdInvites: AutoResponseAsk = {
  kind: 'hold_invites_after_not_me',
  signalReason: 'sign_in_not_me',
  signalRef: ROW,
  targetUserId: USER,
  targetOrgId: ORG,
  lifeSeconds: 3_600,
};
const proveAgain: AutoResponseAsk = {
  kind: 'prove_again_new_place',
  signalReason: 'sign_in_new_device',
  signalRef: ROW,
  targetUserId: USER,
  targetSessionId: SESSION,
  targetOrgId: ORG,
  lifeSeconds: 3_600,
};
const keepRestorePoint: AutoResponseAsk = {
  kind: 'keep_restore_point',
  signalReason: 'mass_mutation',
  signalRef: ROW,
  targetOrgId: ORG,
  targetObjectId: OBJECT,
  lifeSeconds: 86_400,
};

/* ── the database's answers, in its own names ── */

function kindRow(kind: AutoResponseKind, mode: 'off' | 'record_only' | 'on', on?: OnRow) {
  return {
    kind,
    mode,
    mode_changed_at: on?.changedAt ?? null,
    mode_changed_by: on ? ACTOR : null,
    mode_change_id: on ? CHANGE : null,
    mode_signature: on?.signature ?? null,
    mode_epoch: on?.modeEpoch ?? null,
    signed_payload: on?.payload ?? null,
    review_ref: on ? 'REVIEW-0001' : null,
    record_only_since: mode === 'off' ? null : '2025-12-01T00:00:00.000Z',
    tripped_at: null,
    tripped_cap: null,
    runaway_at: null,
    caps: { ...AUTO_RESPONSE_KIND_CAP_DEFAULTS[kind] },
  };
}

interface OnRow {
  changedAt: string;
  signature: string | null;
  modeEpoch: string | null;
  payload: string | null;
}

/** A properly signed on, as the console's action would leave it, read under `epochNow`. */
function signedOn(kind: AutoResponseKind, epochNow: string | null, setUnder = EPOCH): OnRow {
  const signedText = autoResponseSignedPayload({
    kind,
    changedAt: SIGNED_AT,
    actorUserId: ACTOR,
    changeId: CHANGE,
    clusterEpoch: setUnder,
  })!;
  const payloadNow =
    epochNow === null
      ? null
      : autoResponseSignedPayload({
          kind,
          changedAt: SIGNED_AT,
          actorUserId: ACTOR,
          changeId: CHANGE,
          clusterEpoch: epochNow,
        });
  return {
    // PostgREST writes a timestamptz with an offset; the module reads it back to the signed form.
    changedAt: '2026-01-02T03:04:05.678+00:00',
    signature: signAutoResponseModeOn(signedText),
    modeEpoch: setUnder,
    payload: payloadNow,
  };
}

function kindsRead(opts: {
  epoch?: string | null;
  allOff?: boolean;
  modes?: Partial<Record<AutoResponseKind, 'off' | 'record_only' | 'on'>>;
  on?: Partial<Record<AutoResponseKind, OnRow>>;
}) {
  return {
    refused: null,
    generated_at: '2026-01-03T00:00:00.000Z',
    cluster_epoch: opts.epoch === undefined ? EPOCH : opts.epoch,
    state: {
      all_off: opts.allOff ?? false,
      all_off_at: null,
      all_off_via: null,
      all_off_released_at: null,
      caps: { ...AUTO_RESPONSE_STATE_CAP_DEFAULTS },
      last_sweep_at: null,
    },
    kinds: AUTO_RESPONSE_KINDS.map((k) =>
      kindRow(k, opts.modes?.[k] ?? (opts.on?.[k] ? 'on' : 'off'), opts.on?.[k]),
    ),
  };
}

function decided(outcome: 'acted' | 'would_have' | 'skipped', whyNot: string | null) {
  return {
    refused: null,
    response_id: RESPONSE,
    outcome,
    why_not: whyNot,
    expires_at: '2026-01-03T01:00:00.000Z',
    took_slot: outcome === 'acted',
    tripped: null,
    runaway: false,
    written: true,
    overflow: false,
    mode: outcome === 'acted' ? 'on' : 'record_only',
    shadow: outcome !== 'acted',
  };
}

const ok = (data: unknown): Promise<Answer> => Promise.resolve({ data, error: null });
const fail = (code: string): Promise<Answer> =>
  Promise.resolve({ data: null, error: { code, message: 'database text that must not travel' } });

/** Every kind in record only, as the owner's taps would leave them. */
const ALL_RECORD_ONLY = Object.fromEntries(
  AUTO_RESPONSE_KINDS.map((k) => [k, 'record_only' as const]),
) as Record<AutoResponseKind, 'record_only'>;

/**
 * The database double: each function's answers in turn (the last one
 * repeats). Unless a test says otherwise the kinds read answers every kind in
 * record only (release S5-R3a: an off kind is never asked of the database,
 * so the module reads the kinds first).
 */
function database(answers: Record<string, Array<() => Promise<Answer>>>) {
  const used: Record<string, number> = {};
  const all: Record<string, Array<() => Promise<Answer>>> = {
    platform_auto_response_kinds_read: [() => ok(kindsRead({ modes: ALL_RECORD_ONLY }))],
    ...answers,
  };
  h.rpc.mockImplementation((name) => {
    const list = all[name];
    if (!list) return fail('PGRST202');
    const i = used[name] ?? 0;
    used[name] = i + 1;
    return list[Math.min(i, list.length - 1)]!();
  });
}

function callsOf(name: string) {
  return h.rpc.mock.calls
    .filter(([n]) => n === name)
    .map(([, args]) => args as Record<string, unknown>);
}

beforeEach(() => {
  __resetAutoResponseDecideForTests();
  h.rpc.mockReset();
  h.getUserById.mockReset();
  // An account with a second step, unless a test says otherwise (S5-R3a: the
  // kinds that ask for the code skip an account without one).
  h.getUserById.mockImplementation(() =>
    ok({ user: { id: USER, email: 'someone@example.test', factors: [VERIFIED_FACTOR] } }),
  );
  h.createAdminClient.mockReset();
  h.createAdminClient.mockImplementation(() => ({
    rpc: (name: string, args?: unknown) => ({
      abortSignal: (signal: AbortSignal) => h.rpc(name, args, signal),
    }),
    auth: { admin: { getUserById: h.getUserById } },
  }));
  h.reportError.mockClear();
  h.after.mockReset();
  h.isArmed.mockReset();
  h.isArmed.mockReturnValue(false);
  h.cronSecret = 'test-only-cron-secret-0123456789';
  h.allowlist = 'admin@example.test';
  h.allowlistThrows = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the ask', () => {
  it("refuses a bad ask with the database's word and sends nothing", async () => {
    const result = await decideAutoResponseNow({ ...holdInvites, signalReason: 'free text' });
    expect(result).toEqual({ status: 'refused', word: 'not_a_signal' });
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.createAdminClient).not.toHaveBeenCalled();
  });

  it('refuses a "not me" ask that does not name the organization', async () => {
    const result = await decideAutoResponseNow({ ...holdInvites, targetOrgId: null });
    expect(result).toEqual({ status: 'refused', word: 'not_a_target' });
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe('not armed', () => {
  // S5-R3a: the kinds are read once (kept 30 s) to leave an off kind
  // unasked; a server that is not armed still verifies no signature.
  it('reads the kinds only to see the kind is not off, and says armed false, signature false', async () => {
    database({ platform_auto_response_decide: [() => ok(decided('would_have', 'not_armed'))] });
    const result = await decideAutoResponseNow(proveAgain);
    expect(result).toEqual({
      status: 'decided',
      outcome: 'would_have',
      whyNot: 'not_armed',
      responseId: RESPONSE,
    });
    expect(callsOf('platform_auto_response_kinds_read')).toHaveLength(1);
    const [args] = callsOf('platform_auto_response_decide');
    expect(args!.p_web).toEqual({
      armed: false,
      signature_ok: false,
      admin_clear: true,
      skip: null,
    });
    expect(args!.p_ask).toMatchObject({ kind: 'prove_again_new_place', target_org_id: ORG });
  });
});

describe('the signature of an on', () => {
  beforeEach(() => h.isArmed.mockReturnValue(true));

  async function webFor(read: unknown, ask: AutoResponseAsk = holdInvites) {
    database({
      platform_auto_response_kinds_read: [() => ok(read)],
      platform_auto_response_decide: [() => ok(decided('would_have', 'signature_invalid'))],
    });
    await decideAutoResponseNow(ask);
    return callsOf('platform_auto_response_decide')[0]!.p_web as Record<string, unknown>;
  }

  it('verifies a proper on set under the epoch now', async () => {
    const web = await webFor(
      kindsRead({
        on: { hold_invites_after_not_me: signedOn('hold_invites_after_not_me', EPOCH) },
      }),
    );
    expect(web).toMatchObject({ armed: true, signature_ok: true });
  });

  it('is false for a kind in record only', async () => {
    const web = await webFor(kindsRead({ modes: { hold_invites_after_not_me: 'record_only' } }));
    expect(web.signature_ok).toBe(false);
  });

  it("is false for a signature that is not this server's", async () => {
    const on = signedOn('hold_invites_after_not_me', EPOCH);
    const web = await webFor(
      kindsRead({ on: { hold_invites_after_not_me: { ...on, signature: 'a'.repeat(64) } } }),
    );
    expect(web.signature_ok).toBe(false);
  });

  it('is false for a signature under another key', async () => {
    const on = signedOn('hold_invites_after_not_me', EPOCH);
    h.cronSecret = 'another-test-only-secret-98765';
    const web = await webFor(kindsRead({ on: { hold_invites_after_not_me: on } }));
    expect(web.signature_ok).toBe(false);
  });

  it('is false when there is no key at all', async () => {
    const on = signedOn('hold_invites_after_not_me', EPOCH);
    h.cronSecret = undefined;
    const web = await webFor(kindsRead({ on: { hold_invites_after_not_me: on } }));
    expect(web.signature_ok).toBe(false);
  });

  it("is false for another kind's on", async () => {
    const web = await webFor(
      kindsRead({
        on: { hold_invites_after_not_me: signedOn('require_code_after_not_me', EPOCH) },
      }),
    );
    expect(web.signature_ok).toBe(false);
  });

  it('is false when the epoch changed (a restore or a failover since the on)', async () => {
    const web = await webFor(
      kindsRead({
        epoch: '7000000000000000001:2',
        on: {
          hold_invites_after_not_me: signedOn('hold_invites_after_not_me', '7000000000000000001:2'),
        },
      }),
    );
    expect(web.signature_ok).toBe(false);
  });

  it('is false when the epoch cannot be read (null)', async () => {
    const web = await webFor(
      kindsRead({
        epoch: null,
        on: { hold_invites_after_not_me: signedOn('hold_invites_after_not_me', null) },
      }),
    );
    expect(web.signature_ok).toBe(false);
  });

  it("is false when the database's text is not the text of its fields", async () => {
    const on = signedOn('hold_invites_after_not_me', EPOCH);
    const other = autoResponseSignedPayload({
      kind: 'hold_invites_after_not_me',
      changedAt: '2026-01-02T03:04:05.679Z',
      actorUserId: ACTOR,
      changeId: CHANGE,
      clusterEpoch: EPOCH,
    })!;
    const web = await webFor(
      kindsRead({
        on: {
          hold_invites_after_not_me: {
            ...on,
            payload: other,
            signature: signAutoResponseModeOn(other),
          },
        },
      }),
    );
    expect(web.signature_ok).toBe(false);
  });

  // S5-R3a: kinds that cannot be read now end the decision before the
  // database is asked at all (stronger than signature_ok false).
  it('kinds that cannot be read: the database is not asked', async () => {
    database({
      platform_auto_response_kinds_read: [() => fail('57014')],
      platform_auto_response_decide: [() => ok(decided('would_have', 'signature_invalid'))],
    });
    expect(await decideAutoResponseNow(holdInvites)).toEqual({
      status: 'not_asked',
      why: 'kinds_unreadable',
    });
    expect(callsOf('platform_auto_response_decide')).toHaveLength(0);
  });

  it('a kinds answer not of its shape: the database is not asked', async () => {
    database({
      platform_auto_response_kinds_read: [() => ok({ refused: null, kinds: [] })],
      platform_auto_response_decide: [() => ok(decided('would_have', 'signature_invalid'))],
    });
    expect(await decideAutoResponseNow(holdInvites)).toEqual({
      status: 'not_asked',
      why: 'kinds_unreadable',
    });
    expect(callsOf('platform_auto_response_decide')).toHaveLength(0);
  });
});

describe('the kept kinds read only ever says no', () => {
  beforeEach(() => {
    h.isArmed.mockReturnValue(true);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-03T00:00:00.000Z'));
  });

  it('an on that was kept is read again, and a lowering since is seen', async () => {
    const on = kindsRead({
      on: { hold_invites_after_not_me: signedOn('hold_invites_after_not_me', EPOCH) },
    });
    const lowered = kindsRead({ modes: { hold_invites_after_not_me: 'record_only' } });
    database({
      platform_auto_response_kinds_read: [() => ok(on), () => ok(lowered)],
      platform_auto_response_decide: [() => ok(decided('would_have', 'record_only'))],
    });
    await decideAutoResponseNow(holdInvites);
    await decideAutoResponseNow(holdInvites);
    const webs = callsOf('platform_auto_response_decide').map(
      (a) => a.p_web as Record<string, unknown>,
    );
    expect(webs.map((w) => w.signature_ok)).toEqual([true, false]);
    expect(callsOf('platform_auto_response_kinds_read')).toHaveLength(2);
  });

  it('a kept "not on" says no without a read, even when the database now says on', async () => {
    const recordOnly = kindsRead({ modes: { hold_invites_after_not_me: 'record_only' } });
    const on = kindsRead({
      on: { hold_invites_after_not_me: signedOn('hold_invites_after_not_me', EPOCH) },
    });
    database({
      platform_auto_response_kinds_read: [() => ok(recordOnly), () => ok(on)],
      platform_auto_response_decide: [() => ok(decided('would_have', 'record_only'))],
    });
    await decideAutoResponseNow(holdInvites);
    vi.setSystemTime(new Date(Date.now() + AUTO_RESPONSE_KINDS_CACHE_MS - 1));
    await decideAutoResponseNow(holdInvites);
    expect(callsOf('platform_auto_response_kinds_read')).toHaveLength(1);
    vi.setSystemTime(new Date(Date.now() + 2));
    await decideAutoResponseNow(holdInvites);
    expect(callsOf('platform_auto_response_kinds_read')).toHaveLength(2);
    const webs = callsOf('platform_auto_response_decide').map(
      (a) => a.p_web as Record<string, unknown>,
    );
    expect(webs.map((w) => w.signature_ok)).toEqual([false, false, true]);
  });

  it('a failed read after a kept on is not an on', async () => {
    const on = kindsRead({
      on: { hold_invites_after_not_me: signedOn('hold_invites_after_not_me', EPOCH) },
    });
    database({
      platform_auto_response_kinds_read: [() => ok(on), () => fail('XX000')],
      platform_auto_response_decide: [() => ok(decided('would_have', 'signature_invalid'))],
    });
    await decideAutoResponseNow(holdInvites);
    await decideAutoResponseNow(holdInvites);
    const webs = callsOf('platform_auto_response_decide').map(
      (a) => a.p_web as Record<string, unknown>,
    );
    expect(webs.map((w) => w.signature_ok)).toEqual([true, false]);
  });
});

describe("the platform admin's exemption, the web's half", () => {
  beforeEach(() => {
    database({ platform_auto_response_decide: [() => ok(decided('skipped', 'cannot_tell'))] });
  });

  async function sent(ask: AutoResponseAsk = holdInvites) {
    await decideAutoResponseNow(ask);
    return callsOf('platform_auto_response_decide')[0]!;
  }

  it('passes the allowlist on every call, lowered and trimmed', async () => {
    h.allowlist = ' Admin@Example.test ,other@example.test';
    const args = await sent();
    expect(args.p_admin_emails).toEqual(['admin@example.test', 'other@example.test']);
    expect((args.p_web as Record<string, unknown>).admin_clear).toBe(true);
  });

  it('an empty allowlist is passed as it is, and is not clear', async () => {
    h.allowlist = '';
    const args = await sent();
    expect(args.p_admin_emails).toEqual([]);
    expect((args.p_web as Record<string, unknown>).admin_clear).toBe(false);
    expect(h.getUserById).not.toHaveBeenCalled();
  });

  it('an allowlist that is not set is empty, and is not clear', async () => {
    h.allowlist = undefined;
    const args = await sent();
    expect(args.p_admin_emails).toEqual([]);
    expect((args.p_web as Record<string, unknown>).admin_clear).toBe(false);
  });

  it('an allowlist that cannot be read is passed as null, and is not clear', async () => {
    h.allowlistThrows = true;
    const args = await sent();
    expect(args.p_admin_emails).toBeNull();
    expect((args.p_web as Record<string, unknown>).admin_clear).toBe(false);
  });

  it('more than 20 addresses is not clear', async () => {
    h.allowlist = Array.from({ length: 21 }, (_, i) => `a${i}@example.test`).join(',');
    const args = await sent();
    expect((args.p_web as Record<string, unknown>).admin_clear).toBe(false);
  });

  it('the admin as the target is not clear', async () => {
    h.getUserById.mockImplementation(() => ok({ user: { id: USER, email: 'ADMIN@example.test' } }));
    const args = await sent();
    expect((args.p_web as Record<string, unknown>).admin_clear).toBe(false);
  });

  it('an account that cannot be read is not clear', async () => {
    h.getUserById.mockImplementation(() => fail('user_not_found'));
    const args = await sent();
    expect((args.p_web as Record<string, unknown>).admin_clear).toBe(false);
  });

  it('an account read that answers no user is not clear', async () => {
    h.getUserById.mockImplementation(() => ok({ user: null }));
    const args = await sent();
    expect((args.p_web as Record<string, unknown>).admin_clear).toBe(false);
  });

  it('a preservation does not depend on it, and reads no account', async () => {
    h.allowlist = '';
    const args = await sent(keepRestorePoint);
    expect((args.p_web as Record<string, unknown>).admin_clear).toBe(true);
    expect(h.getUserById).not.toHaveBeenCalled();
  });
});

describe('answers that are not a decision', () => {
  it("a wait for the decisions' lock (55P03) did not act", async () => {
    database({ platform_auto_response_decide: [() => fail('55P03')] });
    expect(await decideAutoResponseNow(proveAgain)).toEqual({ status: 'did_not_act', why: 'busy' });
    expect(callsOf('platform_auto_response_decide')).toHaveLength(1);
  });

  it('the two "not me" kinds try once more on 55P03, never twice', async () => {
    database({ platform_auto_response_decide: [() => fail('55P03')] });
    expect(await decideAutoResponseNow(holdInvites)).toEqual({
      status: 'did_not_act',
      why: 'busy',
    });
    const calls = callsOf('platform_auto_response_decide');
    expect(calls).toHaveLength(2);
    // The allowlist goes with the retry too.
    expect(calls[1]!.p_admin_emails).toEqual(['admin@example.test']);
  });

  it('a "not me" retry that is answered is that decision', async () => {
    database({
      platform_auto_response_decide: [
        () => fail('55P03'),
        () => ok(decided('would_have', 'record_only')),
      ],
    });
    const result = await decideAutoResponseNow({
      ...holdInvites,
      kind: 'require_code_after_not_me',
    });
    expect(result).toMatchObject({ status: 'decided', whyNot: 'record_only' });
  });

  it('a "not me" kind does not try again on a time limit', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | null = null;
    h.rpc.mockImplementation((name, _args, s) => {
      if (name === 'platform_auto_response_kinds_read') {
        return ok(kindsRead({ modes: ALL_RECORD_ONLY }));
      }
      signal = s;
      return new Promise<Answer>(() => undefined);
    });
    const pending = decideAutoResponseNow(holdInvites);
    await vi.advanceTimersByTimeAsync(AUTO_RESPONSE_DECIDE_TIMEOUT_MS);
    expect(await pending).toEqual({ status: 'did_not_act', why: 'timeout' });
    expect(signal!.aborted).toBe(true);
    expect(callsOf('platform_auto_response_decide')).toHaveLength(1);
  });

  it('a missing function did not act and is reported by its code only', async () => {
    database({ platform_auto_response_decide: [() => fail('PGRST202')] });
    expect(await decideAutoResponseNow(proveAgain)).toEqual({
      status: 'did_not_act',
      why: 'missing',
    });
    const text = JSON.stringify(h.reportError.mock.calls);
    expect(text).toContain('PGRST202');
    expect(text).not.toContain('database text');
  });

  it('an answer of no known shape did not act', async () => {
    database({ platform_auto_response_decide: [() => ok({ outcome: 'acted' })] });
    expect(await decideAutoResponseNow(proveAgain)).toEqual({
      status: 'did_not_act',
      why: 'unreadable',
    });
  });

  it('no database client did not act', async () => {
    h.createAdminClient.mockImplementation(() => {
      throw new Error('not configured');
    });
    expect(await decideAutoResponseNow(proveAgain)).toEqual({
      status: 'did_not_act',
      why: 'error',
    });
  });

  it.each(AUTO_RESPONSE_DECIDE_REFUSALS.map((w) => [w]))(
    "the database's refusal %s is a refusal",
    async (word) => {
      database({
        platform_auto_response_decide: [
          () =>
            ok({
              refused: word,
              response_id: null,
              outcome: null,
              why_not: null,
              expires_at: null,
              took_slot: false,
              tripped: null,
              runaway: false,
              written: false,
              overflow: false,
              mode: null,
              shadow: null,
            }),
        ],
      });
      expect(await decideAutoResponseNow(proveAgain)).toEqual({ status: 'refused', word });
    },
  );

  it('a skipped kind that is off is a decision not to act', async () => {
    database({
      platform_auto_response_decide: [
        () =>
          ok({
            refused: null,
            mode: 'off',
            outcome: 'skipped',
            why_not: 'kind_off',
            took_slot: false,
            runaway: false,
            written: false,
            overflow: false,
          }),
      ],
    });
    expect(await decideAutoResponseNow(proveAgain)).toEqual({
      status: 'decided',
      outcome: 'skipped',
      whyNot: 'kind_off',
      responseId: null,
    });
  });
});

describe('an acted answer applies nothing in this release', () => {
  beforeEach(() => h.isArmed.mockReturnValue(true));

  it('records apply_failed (no enforcement), alone, and reports it', async () => {
    const on = kindsRead({
      on: { hold_invites_after_not_me: signedOn('hold_invites_after_not_me', EPOCH) },
    });
    database({
      platform_auto_response_kinds_read: [() => ok(on)],
      platform_auto_response_decide: [() => ok(decided('acted', null))],
      platform_auto_response_followup: [
        () => ok({ recorded: true, refused: null, step: 'apply_failed' }),
      ],
    });
    const result = await decideAutoResponseNow(holdInvites);
    expect(result).toEqual({
      status: 'acted',
      responseId: RESPONSE,
      applied: false,
      why: 'no_enforcement',
    });
    expect(callsOf('platform_auto_response_followup')).toEqual([
      { p_response_id: RESPONSE, p_step: 'apply_failed', p_detail: { enforcement: 'unavailable' } },
    ]);
    expect(h.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: 'error', extra: { kind: 'hold_invites_after_not_me' } }),
    );
  });

  it('stops when all-off was pressed since the decision', async () => {
    const on = { hold_invites_after_not_me: signedOn('hold_invites_after_not_me', EPOCH) };
    database({
      platform_auto_response_kinds_read: [
        () => ok(kindsRead({ on })),
        () => ok(kindsRead({ on, allOff: true })),
      ],
      platform_auto_response_decide: [() => ok(decided('acted', null))],
      platform_auto_response_followup: [
        () => ok({ recorded: true, refused: null, step: 'apply_failed' }),
      ],
    });
    const result = await decideAutoResponseNow(holdInvites);
    expect(result).toEqual({
      status: 'acted',
      responseId: RESPONSE,
      applied: false,
      why: 'stopped',
    });
    expect(callsOf('platform_auto_response_followup')[0]!.p_detail).toEqual({ stopped: true });
  });

  it('stops when the host setting was turned off since the decision', async () => {
    const on = kindsRead({
      on: { hold_invites_after_not_me: signedOn('hold_invites_after_not_me', EPOCH) },
    });
    database({
      platform_auto_response_kinds_read: [() => ok(on)],
      platform_auto_response_decide: [() => ok(decided('acted', null))],
      platform_auto_response_followup: [
        () => ok({ recorded: true, refused: null, step: 'apply_failed' }),
      ],
    });
    h.isArmed.mockReturnValueOnce(true).mockReturnValue(false);
    expect(await decideAutoResponseNow(holdInvites)).toMatchObject({ why: 'stopped' });
  });

  it('an object of the same shape made elsewhere is not an acted decision', () => {
    const madeUp = Object.freeze({
      responseId: RESPONSE,
      kind: 'hold_invites_after_not_me',
      expiresAt: '2026-01-03T01:00:00.000Z',
      ask: {},
    });
    expect(isActedDecision(madeUp)).toBe(false);
    expect(isActedDecision(null)).toBe(false);
    expect(isActedDecision('acted')).toBe(false);
  });

  it('a follow-up that is not recorded is reported, and the answer is unchanged', async () => {
    const on = kindsRead({
      on: { hold_invites_after_not_me: signedOn('hold_invites_after_not_me', EPOCH) },
    });
    database({
      platform_auto_response_kinds_read: [() => ok(on)],
      platform_auto_response_decide: [() => ok(decided('acted', null))],
      platform_auto_response_followup: [() => fail('55P03')],
    });
    expect(await decideAutoResponseNow(holdInvites)).toMatchObject({
      status: 'acted',
      applied: false,
    });
    expect(
      h.reportError.mock.calls.some(
        ([, c]) => (c as { tag: string }).tag === 'auto-response.followup',
      ),
    ).toBe(true);
  });
});

describe('reports', () => {
  it('a runaway and a trip are reported, each at most once an hour on an instance', async () => {
    database({
      platform_auto_response_decide: [
        () => ok({ ...decided('would_have', 'cap_runaway'), runaway: true, tripped: 'kind' }),
      ],
    });
    await decideAutoResponseNow(holdInvites);
    await decideAutoResponseNow(holdInvites);
    const tags = h.reportError.mock.calls.map(([, c]) => (c as { tag: string }).tag);
    expect(tags.filter((t) => t === 'auto-response.runaway')).toHaveLength(1);
    expect(tags.filter((t) => t === 'auto-response.tripped')).toHaveLength(1);
  });

  it('never carries an id or an address', async () => {
    h.allowlistThrows = false;
    database({
      platform_auto_response_decide: [
        () => ok({ ...decided('would_have', 'cap_runaway'), runaway: true }),
      ],
    });
    await decideAutoResponseNow(holdInvites);
    const text = JSON.stringify(h.reportError.mock.calls.map(([e, c]) => [String(e), c]));
    for (const secret of [USER, ORG, ROW, RESPONSE, 'admin@example.test', 'someone@example.test']) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('scheduleAutoResponseDecision', () => {
  it('is the only way to a decision: nothing that decides inline is exported', async () => {
    const decide = await import('./decide');
    expect(Object.keys(decide).sort()).toEqual([
      'AUTO_RESPONSE_ACCOUNT_TIMEOUT_MS',
      'AUTO_RESPONSE_DECIDE_TIMEOUT_MS',
      'AUTO_RESPONSE_KINDS_CACHE_MS',
      'AUTO_RESPONSE_READ_TIMEOUT_MS',
      '__resetAutoResponseDecideForTests',
      'isActedDecision',
      'scheduleAutoResponseDecision',
    ]);
  });

  it("runs nothing on the caller's path: the decision is handed to after()", () => {
    scheduleAutoResponseDecision(holdInvites);
    expect(h.after).toHaveBeenCalledTimes(1);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.createAdminClient).not.toHaveBeenCalled();
  });

  it('the work handed to after() decides, and never throws', async () => {
    database({ platform_auto_response_decide: [() => ok(decided('skipped', 'kind_off'))] });
    scheduleAutoResponseDecision(holdInvites);
    const work = h.after.mock.calls[0]![0] as () => Promise<unknown>;
    await expect(work()).resolves.toMatchObject({ status: 'decided', outcome: 'skipped' });
    expect(callsOf('platform_auto_response_decide')).toHaveLength(1);
  });

  it('outside a request the decision is dropped, not run inline', () => {
    h.after.mockImplementation(() => {
      throw new Error('after() was called outside a request scope');
    });
    expect(() => scheduleAutoResponseDecision(holdInvites)).not.toThrow();
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.reportError).toHaveBeenCalledTimes(1);
  });
});
