// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  POLICY_ADMIN_COPY,
  POLICY_PAGE_COPY,
  policyCorrectionNotice,
  policyNotice,
  policyRefusalWords,
  policyTextProblemWords,
} from '@stockpilot/core';

import { makeServiceContext } from '@/test/supabase-mock';

/**
 * Policy sign-off, the website's service half (server/services/policies.ts).
 * A fake `ctx.supabase.rpc` and a fake seat read (`from('organization_members')`)
 * stand in for the database; createNotification and audit are recorded.
 *
 * What is held here:
 *   - the ORDER of the admin gates: the authenticator step, the role, the
 *     support seat, then the database;
 *   - another organization's answer is "not found";
 *   - posted text goes through core first (raw size, runs of marks, NFC);
 *   - every database refusal maps to core's words, and the shared words are
 *     core's own (policyRefusalWords);
 *   - a missing function is "could not check" (reads) or "nothing saved" (writes);
 *   - the member's acknowledgement checks, the publish / retire / remind
 *     notices and the audit rows (never the policy's text).
 * Names and texts are made up.
 */

const h = vi.hoisted(() => ({
  report: vi.fn(async (..._a: unknown[]) => undefined),
  audit: vi.fn(async (..._a: unknown[]) => undefined),
  notify: vi.fn(async (..._a: unknown[]) => 'notice-id' as string | null),
  /** Work handed to defer() (after the answer): kept here, run by the test. */
  deferred: [] as Array<() => Promise<unknown>>,
}));

vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('./audit', () => ({ audit: (...a: unknown[]) => h.audit(...a) }));
vi.mock('./notifications', () => ({ createNotification: (...a: unknown[]) => h.notify(...a) }));
vi.mock('./lib/defer', () => ({
  defer: (fn: () => Promise<unknown>) => {
    h.deferred.push(fn);
  },
  keepAlive: () => undefined,
}));

import {
  assertMayManagePolicies,
  POLICY_MISSING_REPORT_EVERY_MS,
  POLICY_NOTICE_AFTER_BUDGET_MS,
  POLICY_NOTICE_BUDGET_MS,
  PolicyAdminService,
  PolicyMemberService,
  policyCorrectionNoticeFor,
  policyRefusalOf,
} from './policies';

const ORG = '0f1e2d3c-4b5a-4968-8776-655443322110';
const OTHER_ORG = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ME = '11111111-1111-4111-8111-111111111111';
const POLICY = 'b0000000-0000-4000-8000-000000000001';
const V1 = 'c0000000-0000-4000-8000-000000000001';
const V2 = 'c0000000-0000-4000-8000-000000000002';
const HASH = 'ab'.repeat(32);
const AVERY = 'd0000000-0000-4000-8000-0000000000a1';
const BLAKE = 'd0000000-0000-4000-8000-0000000000b2';
const BODY_SECRET = 'Example Co private paragraph that must stay out of the audit log.';

type Answer = { data: unknown; error: unknown };
type Answers = Record<string, Answer | Answer[] | ((args: Record<string, unknown>) => Answer)>;

const okAnswer = (data: unknown): Answer => ({ data, error: null });
const failure = (code: string, hint?: string, details?: string): Answer => ({
  data: null,
  error: { code, hint, details, message: 'raw database text that must never be shown' },
});

/**
 * The fake database. `answers` is per function name: one answer, a list
 * (served in order, the last one repeating) or a function of the arguments.
 * `seat` answers the caller's own membership read.
 */
function makeDb(answers: Answers, seat: 'member' | 'support' | 'unreadable' | 'two_rows' = 'member') {
  const served: Record<string, number> = {};
  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    const a = answers[fn];
    if (a === undefined) return failure('PGRST202');
    if (typeof a === 'function') return a(args ?? {});
    if (!Array.isArray(a)) return a;
    const i = Math.min(served[fn] ?? 0, a.length - 1);
    served[fn] = (served[fn] ?? 0) + 1;
    return a[i]!;
  });
  const seatAnswer: Answer =
    seat === 'member'
      ? okAnswer([{ impersonation_expires_at: null }])
      : seat === 'support'
        ? okAnswer([{ impersonation_expires_at: '2026-12-01T00:00:00Z' }])
        : seat === 'two_rows'
          ? okAnswer([{ impersonation_expires_at: null }, { impersonation_expires_at: null }])
          : { data: null, error: { code: 'XX000' } };
  const from = vi.fn((table: string) => {
    if (table !== 'organization_members') throw new Error(`unexpected table ${table}`);
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'not', 'limit']) b[m] = () => b;
    b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
      Promise.resolve(seatAnswer).then(ok, bad);
    return b;
  });
  return { rpc, from };
}

type Db = ReturnType<typeof makeDb>;
type Over = Parameters<typeof makeServiceContext>[1] & { mfaEnrolled?: boolean };

function ctxOf(db: Db, over: Over = {}) {
  const { mfaEnrolled, ...rest } = over;
  return {
    ...makeServiceContext(db, { organizationId: ORG, userId: ME, role: 'admin', ...rest }),
    ...(mfaEnrolled === undefined ? {} : { mfaEnrolled }),
  } as never;
}

const admin = (db: Db, over: Over = {}) => new PolicyAdminService(ctxOf(db, over));
const member = (db: Db, over: Over = {}) => new PolicyMemberService(ctxOf(db, { role: 'staff', ...over }));
const rpcNames = (db: Db) => db.rpc.mock.calls.map((c) => c[0]);

function version(over: Record<string, unknown> = {}) {
  return {
    version_id: V1,
    version_number: 1,
    kind: 'acceptable_use',
    title: 'Example Use Policy',
    text_hash: HASH,
    needs_acknowledgement: true,
    acknowledgement_round: 1,
    published_at: '2026-11-20T10:00:00Z',
    published_by_name: 'Avery Example',
    ...over,
  };
}

/** What org_policy_draft answers. */
function draftPayload(over: Record<string, unknown> = {}) {
  return {
    policy_id: POLICY,
    organization_id: ORG,
    kind: 'acceptable_use',
    status: 'published',
    title: 'Example Use Policy',
    draft: {
      version_id: V2,
      kind: 'acceptable_use',
      title: 'Example Use Policy',
      body: BODY_SECRET,
      text_hash: HASH,
      updated_at: '2026-11-21T10:00:00Z',
    },
    current: version(),
    versions: [version()],
    ...over,
  };
}

/** What org_policy_text answers. */
function textPayload(over: Record<string, unknown> = {}) {
  return {
    policy_id: POLICY,
    organization_id: ORG,
    version_id: V2,
    version_number: 2,
    current_version_number: 2,
    is_current: true,
    kind: 'acceptable_use',
    status: 'published',
    title: 'Example Use Policy',
    body: 'Use Example Co systems for work only.',
    text_hash: HASH,
    needs_acknowledgement: true,
    published_at: '2026-11-20T10:00:00Z',
    owed: true,
    ...over,
  };
}

const ackRow = (over: Record<string, unknown> = {}) => ({
  acknowledgement_id: 'e0000000-0000-4000-8000-000000000001',
  policy_id: POLICY,
  version_id: V2,
  version_number: 2,
  acknowledged_at: '2026-11-22T09:00:00Z',
  method: 'web',
  already: false,
  ...over,
});

beforeEach(() => {
  h.report.mockClear();
  h.audit.mockClear();
  h.notify.mockReset();
  h.notify.mockResolvedValue('notice-id');
  h.deferred.length = 0;
});

/* ───────────────────────────── the admin gates ───────────────────────────── */

const ADMIN_CALLS: Record<string, (s: PolicyAdminService) => Promise<unknown>> = {
  list: (s) => s.list(),
  draft: (s) => s.draft(POLICY),
  detail: (s) => s.detail(POLICY),
  versionText: (s) => s.versionText(POLICY, 1),
  record: (s) => s.record(POLICY),
  saveDraft: (s) => s.saveDraft({ policyId: null, kind: 'acceptable_use', title: 'Example', body: 'Text.' }),
  discardDraft: (s) => s.discardDraft(POLICY),
  publish: (s) => s.publish({ policyId: POLICY, change: 'new_version', textHash: HASH }),
  retire: (s) => s.retire(POLICY),
  remindNow: (s) => s.remindNow(POLICY),
};
const WRITE_CALLS = ['saveDraft', 'discardDraft', 'publish', 'retire', 'remindNow'] as const;

describe('admin gates: the order', () => {
  it.each(Object.keys(ADMIN_CALLS))(
    '%s: an authenticator step owed is refused first, before the role, any read or the seat',
    async (name) => {
      const db = makeDb({});
      // A staff member who also owes the step: the step is what they are told.
      await expect(
        ADMIN_CALLS[name]!(admin(db, { role: 'staff', mfaRequired: true, mfaSatisfied: false })),
      ).rejects.toMatchObject({ code: 'forbidden', details: { reason: 'mfa_required' } });
      expect(db.rpc).not.toHaveBeenCalled();
      expect(db.from).not.toHaveBeenCalled();
    },
  );

  it('an enrolled account that owes the step is told to re-authenticate (aal2_required)', async () => {
    const db = makeDb({});
    await expect(
      admin(db, { mfaRequired: true, mfaSatisfied: false, mfaEnrolled: true }).list(),
    ).rejects.toMatchObject({ code: 'forbidden', details: { reason: 'aal2_required' } });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each(['manager', 'staff', 'viewer'] as const)('%s is refused with policy_admins_only, nothing sent', async (role) => {
    for (const name of Object.keys(ADMIN_CALLS)) {
      const db = makeDb({});
      await expect(ADMIN_CALLS[name]!(admin(db, { role }))).rejects.toMatchObject({
        code: 'forbidden',
        message: POLICY_ADMIN_COPY.notAllowed,
        details: { reason: 'policy_admins_only' },
      });
      expect(db.rpc, name).not.toHaveBeenCalled();
      expect(db.from, name).not.toHaveBeenCalled();
    }
  });

  it('seat() is gated the same way', () => {
    const db = makeDb({});
    expect(() => admin(db, { role: 'staff' }).seat()).toThrow(
      expect.objectContaining({ code: 'forbidden' }) as never,
    );
    expect(db.from).not.toHaveBeenCalled();
  });

  it.each(['owner', 'admin'] as const)('%s passes the gates and reaches the database', async (role) => {
    const db = makeDb({ org_policies_for_admin: okAnswer([]) });
    await expect(admin(db, { role }).list()).resolves.toEqual({ state: 'ok', value: [] });
    expect(rpcNames(db)).toEqual(['org_policies_for_admin']);
    expect(db.rpc).toHaveBeenCalledWith('org_policies_for_admin', { p_organization_id: ORG });
  });

  it.each(WRITE_CALLS)('%s: a support seat is refused with policy_act_as_read_only and no database call', async (name) => {
    const db = makeDb({}, 'support');
    await expect(ADMIN_CALLS[name]!(admin(db))).rejects.toMatchObject({
      code: 'forbidden',
      message: POLICY_ADMIN_COPY.actAsReadOnly,
      details: { reason: 'policy_act_as_read_only' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each(WRITE_CALLS)('%s: a seat that could not be read refuses, nothing sent', async (name) => {
    for (const seat of ['unreadable', 'two_rows'] as const) {
      const db = makeDb({}, seat);
      await expect(ADMIN_CALLS[name]!(admin(db))).rejects.toMatchObject({
        code: 'conflict',
        message: POLICY_PAGE_COPY.seatUnknown,
        details: { reason: 'could_not_check', retryable: true },
      });
      expect(db.rpc).not.toHaveBeenCalled();
    }
  });

  it('a seat read that throws is "unknown", not a pass', async () => {
    const db = makeDb({});
    db.from.mockImplementation(() => {
      throw new Error('network');
    });
    await expect(admin(db).retire(POLICY)).rejects.toMatchObject({ code: 'conflict' });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('the reads do not read the seat at all', async () => {
    const db = makeDb({ org_policies_for_admin: okAnswer([]), org_policy_draft: okAnswer(draftPayload()) });
    await admin(db).list();
    await admin(db).draft(POLICY);
    expect(db.from).not.toHaveBeenCalled();
  });

  it('seat() answers member, support and unknown', async () => {
    await expect(admin(makeDb({}, 'member')).seat()).resolves.toBe('member');
    await expect(admin(makeDb({}, 'support')).seat()).resolves.toBe('support');
    await expect(admin(makeDb({}, 'unreadable')).seat()).resolves.toBe('unknown');
  });

  it('the seat read is the caller\'s own membership in this organization', async () => {
    const db = makeDb({});
    const calls: Array<[string, unknown[]]> = [];
    db.from.mockImplementation(() => {
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'not', 'limit']) {
        b[m] = (...args: unknown[]) => {
          calls.push([m, args]);
          return b;
        };
      }
      b.then = (ok: (v: unknown) => unknown) => Promise.resolve(okAnswer([{ impersonation_expires_at: null }])).then(ok);
      return b;
    });
    await admin(db).seat();
    expect(calls).toContainEqual(['eq', ['organization_id', ORG]]);
    expect(calls).toContainEqual(['eq', ['user_id', ME]]);
  });

  it('assertMayManagePolicies: step first, then role', () => {
    const ctx = (over: Over) => ctxOf(makeDb({}), over);
    expect(() => assertMayManagePolicies(ctx({ role: 'staff', mfaRequired: true, mfaSatisfied: false }))).toThrow(
      expect.objectContaining({ details: { reason: 'mfa_required' } }) as never,
    );
    expect(() => assertMayManagePolicies(ctx({ role: 'manager' }))).toThrow(
      expect.objectContaining({ details: { reason: 'policy_admins_only' } }) as never,
    );
    expect(() => assertMayManagePolicies(ctx({ role: 'owner' }))).not.toThrow();
    expect(() => assertMayManagePolicies(ctx({ role: 'admin', mfaRequired: true, mfaSatisfied: true }))).not.toThrow();
  });
});

/* ───────────────────────────── another organization ───────────────────────────── */

describe('another organization', () => {
  const foreign = () => okAnswer(draftPayload({ organization_id: OTHER_ORG }));

  it('draft: an answer for another organization is not found', async () => {
    const db = makeDb({ org_policy_draft: foreign() });
    await expect(admin(db).draft(POLICY)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('draft: an answer for another policy id is not found', async () => {
    const db = makeDb({ org_policy_draft: okAnswer(draftPayload({ policy_id: 'b0000000-0000-4000-8000-0000000000ff' })) });
    await expect(admin(db).draft(POLICY)).rejects.toMatchObject({ code: 'not_found' });
  });

  it.each([
    ['discardDraft', (s: PolicyAdminService) => s.discardDraft(POLICY), 'org_policy_discard_draft'],
    ['publish', (s: PolicyAdminService) => s.publish({ policyId: POLICY, change: 'new_version', textHash: HASH }), 'org_policy_publish'],
    ['retire', (s: PolicyAdminService) => s.retire(POLICY), 'org_policy_retire'],
    ['remindNow', (s: PolicyAdminService) => s.remindNow(POLICY), 'org_policy_remind_now'],
    ['record', (s: PolicyAdminService) => s.record(POLICY), 'org_policy_acknowledgement_record'],
    ['detail', (s: PolicyAdminService) => s.detail(POLICY), 'org_policy_status'],
  ])('%s: the policy is read first and another organization stops it before %s', async (_n, run, fn) => {
    const db = makeDb({ org_policy_draft: foreign() });
    await expect(run(admin(db))).rejects.toMatchObject({ code: 'not_found' });
    expect(rpcNames(db)).not.toContain(fn);
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('member text: another organization or policy id is not found', async () => {
    const db = makeDb({ org_policy_text: okAnswer(textPayload({ organization_id: OTHER_ORG })) });
    await expect(member(db).text(POLICY)).rejects.toMatchObject({ code: 'not_found' });
    const db2 = makeDb({ org_policy_text: okAnswer(textPayload({ policy_id: 'b0000000-0000-4000-8000-0000000000ff' })) });
    await expect(member(db2).text(POLICY)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('the admin status of another organization is read as could not check, never as numbers', async () => {
    const db = makeDb({
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_status: okAnswer({ policy: { organization_id: OTHER_ORG }, counts: { members: 9 } }),
      org_policy_acknowledgement_record: okAnswer([]),
    });
    const res = await admin(db).detail(POLICY);
    expect(res).toMatchObject({ state: 'ok', value: { status: { state: 'could_not_check' }, record: { state: 'ok', value: [] } } });
  });
});

/* ───────────────────────────── posted text ───────────────────────────── */

describe('saveDraft: the posted text goes through core first', () => {
  const save = (s: PolicyAdminService, over: Partial<{ kind: string; title: string; body: string }> = {}) =>
    s.saveDraft({ policyId: null, kind: 'acceptable_use', title: 'Example Use Policy', body: 'Use it well.', ...over });

  it('a raw body over 100,000 UTF-16 code units: validation_error with core\'s words, no seat read, no rpc', async () => {
    const db = makeDb({});
    const err = await save(admin(db), { body: 'a'.repeat(100_001) }).catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: 'validation_error',
      message: policyTextProblemWords('too_long', 'body'),
      details: { refusal: 'policy_body_invalid', field: 'body', problem: 'too_long' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.from).not.toHaveBeenCalled();
  });

  it('a raw text over the raw limit is never normalised: not by the service, not by core', async () => {
    const db = makeDb({});
    const body = 'é'.repeat(50_001); // 100,002 code units, decomposed
    const title = 'é'.repeat(241); // 482 code units
    const seen: string[] = [];
    const real = String.prototype.normalize;
    const spy = vi.spyOn(String.prototype, 'normalize').mockImplementation(function (this: string, form?: string) {
      seen.push(String(this));
      return real.call(this, form);
    });
    try {
      await expect(save(admin(db), { body })).rejects.toMatchObject({ details: { problem: 'too_long' } });
      await expect(save(admin(db), { title })).rejects.toMatchObject({ details: { problem: 'too_long' } });
    } finally {
      spy.mockRestore();
    }
    expect(seen).not.toContain(body);
    expect(seen).not.toContain(title);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('exactly 100,000 code units is not refused for its raw size (it is refused later for its real length)', async () => {
    const db = makeDb({});
    await expect(save(admin(db), { body: 'a'.repeat(100_000) })).rejects.toMatchObject({
      details: { problem: 'too_long' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a raw title over 480 code units is refused as a title', async () => {
    const db = makeDb({});
    await expect(save(admin(db), { title: 't'.repeat(481) })).rejects.toMatchObject({
      code: 'validation_error',
      message: policyTextProblemWords('too_long', 'title'),
      details: { refusal: 'policy_title_invalid', field: 'title', problem: 'too_long' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a raw run of 31 combining marks in the body: too_many_marks, no rpc', async () => {
    const db = makeDb({});
    const body = `a${'́'.repeat(31)}`;
    await expect(save(admin(db), { body })).rejects.toMatchObject({
      code: 'validation_error',
      message: policyTextProblemWords('too_many_marks', 'body'),
      details: { refusal: 'policy_body_invalid', field: 'body', problem: 'too_many_marks' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a raw run of 31 combining marks in the title: too_many_marks', async () => {
    const db = makeDb({});
    await expect(save(admin(db), { title: `a${'́'.repeat(31)}` })).rejects.toMatchObject({
      message: policyTextProblemWords('too_many_marks', 'title'),
      details: { field: 'title', problem: 'too_many_marks' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a run of exactly 30 marks is accepted', async () => {
    const db = makeDb({
      org_policy_save_draft: okAnswer({ policy_id: POLICY, draft_version_id: V2, text_hash: HASH, created: true }),
    });
    await expect(save(admin(db), { body: `a${'́'.repeat(30)}` })).resolves.toMatchObject({ policyId: POLICY });
  });

  it('an empty body and a hidden character are refused with their own words', async () => {
    const db = makeDb({});
    await expect(save(admin(db), { body: '' })).rejects.toMatchObject({
      message: policyTextProblemWords('empty', 'body'),
      details: { problem: 'empty' },
    });
    await expect(save(admin(db), { title: 'Bad​Title' })).rejects.toMatchObject({
      message: policyTextProblemWords('forbidden_character', 'title'),
    });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a text problem wins over a support seat (the page asks nothing of the seat first)', async () => {
    const db = makeDb({}, 'support');
    await expect(save(admin(db), { body: '' })).rejects.toMatchObject({ code: 'validation_error' });
    expect(db.from).not.toHaveBeenCalled();
  });

  it('a kind that is not one of the three: policy_kind_invalid, no rpc', async () => {
    const db = makeDb({});
    await expect(save(admin(db), { kind: 'secret' })).rejects.toMatchObject({
      code: 'validation_error',
      message: policyRefusalWords('policy_kind_invalid'),
      details: { refusal: 'policy_kind_invalid' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a decomposed (NFD) Korean body of about 20,000 characters is accepted and the rpc gets the composed (NFC) text', async () => {
    const composed = '한글정책'.repeat(5000);
    const decomposed = composed.normalize('NFD');
    expect(decomposed).not.toBe(composed);
    expect(decomposed.length).toBeLessThan(100_000);
    const db = makeDb({
      org_policy_save_draft: okAnswer({
        policy_id: POLICY,
        draft_version_id: V2,
        text_hash: HASH,
        updated_at: '2026-11-22T09:00:00Z',
        created: true,
      }),
    });
    const res = await save(admin(db), { title: '한글'.normalize('NFD'), body: decomposed });
    expect(res).toEqual({
      policyId: POLICY,
      draftVersionId: V2,
      textHash: HASH,
      updatedAt: '2026-11-22T09:00:00Z',
      created: true,
    });
    const [fn, args] = db.rpc.mock.calls[0]!;
    expect(fn).toBe('org_policy_save_draft');
    expect(args).toMatchObject({
      p_organization_id: ORG,
      p_policy_id: null,
      p_kind: 'acceptable_use',
      p_title: '한글',
      p_body: composed,
    });
    expect((args as { p_body: string }).p_body.normalize('NFC')).toBe((args as { p_body: string }).p_body);
  });

  it('an answer without a draft is an internal error, reported', async () => {
    const db = makeDb({ org_policy_save_draft: okAnswer({ policy_id: POLICY }) });
    await expect(save(admin(db))).rejects.toMatchObject({ code: 'internal_error' });
    expect(h.report).toHaveBeenCalled();
  });
});

/* ───────────────────────────── the refusals ───────────────────────────── */

describe('policyRefusalOf', () => {
  it.each(['mfa_required', 'aal2_required', 'policy_act_as_read_only', 'policy_admins_only'])(
    '42501 %s: forbidden with details.reason and core\'s words',
    (hint) => {
      const e = policyRefusalOf({ code: '42501', hint });
      expect(e).toMatchObject({ code: 'forbidden', message: policyRefusalWords(hint), details: { reason: hint } });
    },
  );

  it('42501 policy_not_allowed: not_found', () => {
    expect(policyRefusalOf({ code: '42501', hint: 'policy_not_allowed' })).toMatchObject({
      code: 'not_found',
      message: policyRefusalWords('policy_not_allowed'),
      details: { reason: 'policy_not_allowed' },
    });
  });

  it('42501 with no hint or an unknown one is a deployment fault, not a refusal', () => {
    expect(policyRefusalOf({ code: '42501' })).toBeNull();
    expect(policyRefusalOf({ code: '42501', hint: 'something_else' })).toBeNull();
  });

  it.each(['policy_kind_invalid', 'policy_change_invalid', 'policy_hash_invalid', 'policy_method_invalid'])(
    '22023 %s: validation_error with the refusal word',
    (hint) => {
      expect(policyRefusalOf({ code: '22023', hint })).toMatchObject({
        code: 'validation_error',
        message: policyRefusalWords(hint),
        details: { refusal: hint },
      });
    },
  );

  it.each([
    ['policy_title_invalid', 'title', 'too_long'],
    ['policy_body_invalid', 'body', 'too_many_marks'],
    ['policy_body_invalid', 'body', 'too_many_lines'],
  ] as const)('22023 %s with detail %s: refusal, field and problem', (hint, field, problem) => {
    expect(policyRefusalOf({ code: '22023', hint, details: ` ${problem} ` })).toMatchObject({
      code: 'validation_error',
      message: policyTextProblemWords(problem, field),
      details: { refusal: hint, field, problem },
    });
  });

  it('22023 title or body invalid with no detail word falls back to the hint\'s words and carries no problem', () => {
    const e = policyRefusalOf({ code: '22023', hint: 'policy_title_invalid' });
    expect(e?.message).toBe(policyRefusalWords('policy_title_invalid'));
    expect(e?.details).toEqual({ refusal: 'policy_title_invalid', field: 'title' });
    const unknown = policyRefusalOf({ code: '22023', hint: 'policy_body_invalid', details: 'a word nobody knows' });
    expect(unknown?.message).toBe(policyRefusalWords('policy_body_invalid'));
  });

  it('22023 with an unknown hint is not a refusal', () => {
    expect(policyRefusalOf({ code: '22023', hint: 'nope' })).toBeNull();
  });

  it.each([
    'policy_no_draft',
    'policy_draft_changed',
    'policy_draft_unchanged',
    'policy_correction_needs_a_version',
    'policy_correction_changes_title',
    'policy_correction_changes_kind',
    'policy_retired',
    'policy_not_published',
    'policy_version_not_found',
  ])('P0001 %s: conflict without reload', (hint) => {
    const e = policyRefusalOf({ code: 'P0001', hint });
    expect(e).toMatchObject({ code: 'conflict', message: policyRefusalWords(hint), details: { refusal: hint } });
    expect(e?.details).not.toHaveProperty('reload');
  });

  it.each(['policy_version_not_current', 'policy_text_changed'])('P0001 %s: conflict with reload: true', (hint) => {
    expect(policyRefusalOf({ code: 'P0001', hint })).toMatchObject({
      code: 'conflict',
      message: policyRefusalWords(hint),
      details: { refusal: hint, reload: true },
    });
  });

  it('P0001 with an unknown hint is not a refusal; the error text is never read', () => {
    expect(policyRefusalOf({ code: 'P0001', hint: 'raise_exception_unknown', message: 'policy_retired' })).toBeNull();
    expect(policyRefusalOf({ code: 'P0001', message: 'policy_retired' })).toBeNull();
  });

  it('55P03: conflict, busy, retryable', () => {
    expect(policyRefusalOf({ code: '55P03' })).toMatchObject({
      code: 'conflict',
      message: POLICY_PAGE_COPY.busy,
      details: { reason: 'busy', retryable: true },
    });
  });

  it('any other code is not a refusal', () => {
    expect(policyRefusalOf({ code: '23505', hint: 'policy_retired' })).toBeNull();
    expect(policyRefusalOf({})).toBeNull();
  });

  it('the words never repeat the database\'s own message', () => {
    const e = policyRefusalOf({ code: 'P0001', hint: 'policy_retired', message: 'relation org_policies row 42' });
    expect(e?.message).not.toContain('org_policies');
  });
});

describe('refusals through the service', () => {
  it('a write answers a refusal as the thrown error (retire: policy_retired)', async () => {
    const db = makeDb({
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_retire: failure('P0001', 'policy_retired'),
    });
    await expect(admin(db).retire(POLICY)).rejects.toMatchObject({
      code: 'conflict',
      details: { refusal: 'policy_retired' },
    });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('publish: policy_draft_unchanged and policy_no_draft are conflicts', async () => {
    for (const hint of ['policy_draft_unchanged', 'policy_no_draft']) {
      const db = makeDb({ org_policy_draft: okAnswer(draftPayload()), org_policy_publish: failure('P0001', hint) });
      await expect(
        admin(db).publish({ policyId: POLICY, change: 'new_version', textHash: HASH }),
      ).rejects.toMatchObject({ code: 'conflict', message: policyRefusalWords(hint) });
      expect(h.notify).not.toHaveBeenCalled();
    }
  });

  it('publish: policy_text_changed asks for a reload', async () => {
    const db = makeDb({ org_policy_draft: okAnswer(draftPayload()), org_policy_publish: failure('P0001', 'policy_text_changed') });
    await expect(
      admin(db).publish({ policyId: POLICY, change: 'correction', textHash: HASH }),
    ).rejects.toMatchObject({ code: 'conflict', details: { reload: true } });
  });

  it('the database\'s own authenticator refusal comes back as the step-up reason', async () => {
    const db = makeDb({ org_policy_save_draft: failure('42501', 'aal2_required') });
    await expect(
      admin(db).saveDraft({ policyId: null, kind: 'other', title: 'Example', body: 'Text.' }),
    ).rejects.toMatchObject({ code: 'forbidden', details: { reason: 'aal2_required' } });
  });

  it('a read throws a refusal too (list: mfa_required)', async () => {
    const db = makeDb({ org_policies_for_admin: failure('42501', 'mfa_required') });
    await expect(admin(db).list()).rejects.toMatchObject({ details: { reason: 'mfa_required' } });
  });

  it('55P03 once, then success: tried a second time and the answer is the second one', async () => {
    const db = makeDb({
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_retire: [failure('55P03'), okAnswer({ retired_at: '2026-11-22T10:00:00Z', already: false })],
    });
    await expect(admin(db).retire(POLICY)).resolves.toEqual({ retiredAt: '2026-11-22T10:00:00Z', already: false });
    expect(rpcNames(db).filter((n) => n === 'org_policy_retire')).toHaveLength(2);
  });

  it('55P03 twice: retried ONCE only, then a busy, retryable conflict', async () => {
    const db = makeDb({ org_policy_draft: okAnswer(draftPayload()), org_policy_retire: failure('55P03') });
    await expect(admin(db).retire(POLICY)).rejects.toMatchObject({
      code: 'conflict',
      message: POLICY_PAGE_COPY.busy,
      details: { reason: 'busy', retryable: true },
    });
    expect(rpcNames(db).filter((n) => n === 'org_policy_retire')).toHaveLength(2);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('no other error is retried', async () => {
    const db = makeDb({ org_policy_draft: okAnswer(draftPayload()), org_policy_retire: failure('40001') });
    await expect(admin(db).retire(POLICY)).rejects.toMatchObject({ code: 'internal_error' });
    expect(rpcNames(db).filter((n) => n === 'org_policy_retire')).toHaveLength(1);
  });

  it('an unknown write failure is an internal error whose public words are generic', async () => {
    const db = makeDb({ org_policy_save_draft: failure('XX000') });
    const err = await admin(db)
      .saveDraft({ policyId: null, kind: 'other', title: 'Example', body: 'Text.' })
      .then(
        () => null,
        (e: unknown) => e as Error,
      );
    expect(err).toMatchObject({ code: 'internal_error' });
    expect(err?.message).not.toContain('raw database text');
    expect(h.report).toHaveBeenCalled();
  });

  it('an rpc that throws is an internal error for a write', async () => {
    const db = makeDb({});
    db.rpc.mockRejectedValue(new Error('socket hang up'));
    await expect(
      admin(db).saveDraft({ policyId: null, kind: 'other', title: 'Example', body: 'Text.' }),
    ).rejects.toMatchObject({ code: 'internal_error' });
  });
});

/* ───────────────────────────── function missing ───────────────────────────── */

describe('a function that is missing (0482 not applied)', () => {
  it.each(['PGRST202', '42883'])('reads answer could_not_check on %s, never an empty list', async (code) => {
    const db = makeDb({
      org_policies_for_admin: failure(code),
      org_policies_for_member: failure(code),
      org_policy_draft: failure(code),
      org_policy_text: failure(code),
    });
    await expect(admin(db).list()).resolves.toEqual({ state: 'could_not_check' });
    await expect(admin(db).draft(POLICY)).resolves.toEqual({ state: 'could_not_check' });
    await expect(admin(db).detail(POLICY)).resolves.toEqual({ state: 'could_not_check' });
    await expect(member(db).list()).resolves.toEqual({ state: 'could_not_check' });
    await expect(member(db).text(POLICY)).resolves.toEqual({ state: 'could_not_check' });
    // A warning, the first time this server instance meets each function with this code (the next test).
    expect(h.report).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ level: 'warning' }));
  });

  it('a missing function is reported the first time, then at most once every 15 minutes per function and code', async () => {
    // A fake clock far past any real time, so earlier tests' reports are long expired.
    vi.useFakeTimers();
    try {
      const t0 = Date.parse('2100-01-01T00:00:00Z');
      vi.setSystemTime(t0);
      const reportsOf = (fn: string, code: string) =>
        h.report.mock.calls.filter((c) => {
          const extra = (c[1] as { extra?: { fn?: string; code?: string } } | undefined)?.extra;
          return extra?.fn === fn && extra?.code === code;
        }).length;
      const missing = makeDb({ org_policies_for_member: failure('PGRST202') });
      const read = () => expect(member(missing).list()).resolves.toEqual({ state: 'could_not_check' });

      await read(); // the first: reported
      expect(reportsOf('org_policies_for_member', 'PGRST202')).toBe(1);
      for (let i = 0; i < 5; i += 1) await read(); // the banner on every page load: not again
      vi.setSystemTime(t0 + POLICY_MISSING_REPORT_EVERY_MS - 1);
      await read();
      expect(reportsOf('org_policies_for_member', 'PGRST202')).toBe(1);

      // The same function with another code is its own key: reported at once.
      await member(makeDb({ org_policies_for_member: failure('42883') })).list();
      expect(reportsOf('org_policies_for_member', '42883')).toBe(1);
      // Another function is its own key too.
      await member(makeDb({ org_policy_text: failure('PGRST202') })).text(POLICY);
      expect(reportsOf('org_policy_text', 'PGRST202')).toBe(1);

      // 15 minutes after the first report: reported again, then quiet again.
      vi.setSystemTime(t0 + POLICY_MISSING_REPORT_EVERY_MS);
      await read();
      await read();
      expect(reportsOf('org_policies_for_member', 'PGRST202')).toBe(2);
      vi.setSystemTime(t0 + 2 * POLICY_MISSING_REPORT_EVERY_MS + 1);
      await read();
      expect(reportsOf('org_policies_for_member', 'PGRST202')).toBe(3);

      // Any other failure of the same function is reported every time, as an error.
      const broken = makeDb({ org_policies_for_member: failure('57014') });
      await member(broken).list();
      await member(broken).list();
      expect(reportsOf('org_policies_for_member', '57014')).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a read that fails for another reason, throws, or answers a non-list is could_not_check too', async () => {
    await expect(admin(makeDb({ org_policies_for_admin: failure('57014') })).list()).resolves.toEqual({
      state: 'could_not_check',
    });
    const throwing = makeDb({});
    throwing.rpc.mockRejectedValue(new Error('boom'));
    await expect(admin(throwing).list()).resolves.toEqual({ state: 'could_not_check' });
    await expect(admin(makeDb({ org_policies_for_admin: okAnswer({ not: 'a list' }) })).list()).resolves.toEqual({
      state: 'could_not_check',
    });
    await expect(member(makeDb({ org_policies_for_member: okAnswer(null) })).list()).resolves.toEqual({
      state: 'could_not_check',
    });
    await expect(member(makeDb({ org_policy_text: okAnswer({ nonsense: true }) })).text(POLICY)).resolves.toEqual({
      state: 'could_not_check',
    });
  });

  it.each(['PGRST202', '42883'])('writes throw conflict could_not_check, "nothing saved", on %s', async (code) => {
    const db = makeDb({
      org_policy_save_draft: failure(code),
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_publish: failure(code),
      org_policy_retire: failure(code),
      org_policy_discard_draft: failure(code),
      org_policy_remind_now: failure(code),
    });
    const expected = {
      code: 'conflict',
      message: POLICY_PAGE_COPY.nothingSaved,
      details: { reason: 'could_not_check', retryable: true },
    };
    await expect(
      admin(db).saveDraft({ policyId: null, kind: 'other', title: 'Example', body: 'Text.' }),
    ).rejects.toMatchObject(expected);
    await expect(
      admin(db).publish({ policyId: POLICY, change: 'new_version', textHash: HASH }),
    ).rejects.toMatchObject(expected);
    await expect(admin(db).retire(POLICY)).rejects.toMatchObject(expected);
    await expect(admin(db).discardDraft(POLICY)).rejects.toMatchObject(expected);
    await expect(admin(db).remindNow(POLICY)).rejects.toMatchObject(expected);
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('a write whose pre-read could not check is "nothing saved" too', async () => {
    const db = makeDb({ org_policy_draft: failure('PGRST202') });
    await expect(admin(db).retire(POLICY)).rejects.toMatchObject({
      code: 'conflict',
      message: POLICY_PAGE_COPY.nothingSaved,
    });
    expect(rpcNames(db)).toEqual(['org_policy_draft']);
  });

  it('the CSV record refuses with could_not_check when the record read fails', async () => {
    const db = makeDb({ org_policy_draft: okAnswer(draftPayload()), org_policy_acknowledgement_record: failure('PGRST202') });
    await expect(admin(db).record(POLICY)).rejects.toMatchObject({
      code: 'conflict',
      message: POLICY_PAGE_COPY.couldNotCheck,
      details: { reason: 'could_not_check', retryable: true },
    });
  });

  it('detail: a failed status or record read is could_not_check for that part only', async () => {
    const db = makeDb({
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_status: failure('PGRST202'),
      org_policy_acknowledgement_record: failure('PGRST202'),
    });
    const res = await admin(db).detail(POLICY);
    expect(res).toMatchObject({
      state: 'ok',
      value: { status: { state: 'could_not_check' }, record: { state: 'could_not_check' } },
    });
  });
});

/* ───────────────────────────── the member ───────────────────────────── */

describe('member: acknowledge', () => {
  const input = (
    over: Partial<{
      versionId: string;
      textHash: string;
      method: 'web' | 'phone';
      deviceCannotShowEveryCharacter: boolean | undefined;
    }> = {},
  ) => ({
    policyId: POLICY,
    versionId: V2,
    textHash: HASH,
    method: 'web' as const,
    // What a phone that drew the words whole sends; the website sends nothing.
    ...(over.method === 'phone' ? { deviceCannotShowEveryCharacter: false } : {}),
    ...over,
  });

  const happy = (body = 'Use Example Co systems for work only.') =>
    makeDb({
      org_policy_text: okAnswer(textPayload({ body })),
      org_policy_acknowledge: okAnswer(ackRow()),
    });

  it('sends the version, the hash and the method, and reads the answer', async () => {
    const db = happy();
    const res = await member(db).acknowledge(input());
    expect(res).toEqual({
      acknowledgementId: 'e0000000-0000-4000-8000-000000000001',
      policyId: POLICY,
      versionId: V2,
      versionNumber: 2,
      acknowledgedAt: '2026-11-22T09:00:00Z',
      method: 'web',
      already: false,
    });
    expect(db.rpc).toHaveBeenCalledWith('org_policy_acknowledge', {
      p_version_id: V2,
      p_text_hash: HASH,
      p_method: 'web',
    });
    expect(db.rpc).toHaveBeenCalledWith('org_policy_text', { p_policy_id: POLICY, p_version_number: null });
  });

  it('a repeat (already: true) is passed through', async () => {
    const db = makeDb({
      org_policy_text: okAnswer(textPayload()),
      org_policy_acknowledge: okAnswer(ackRow({ already: true })),
    });
    await expect(member(db).acknowledge(input())).resolves.toMatchObject({ already: true });
  });

  it('a method that is not web or phone: policy_method_invalid, nothing sent', async () => {
    const db = happy();
    await expect(member(db).acknowledge(input({ method: 'fax' as never }))).rejects.toMatchObject({
      code: 'validation_error',
      details: { refusal: 'policy_method_invalid' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.from).not.toHaveBeenCalled();
  });

  it.each(['abc', 'AB'.repeat(32), 'ab'.repeat(32) + '0', '', 'zz'.repeat(32)])('a hash that is not 64 lower-case hex (%s): policy_hash_invalid', async (textHash) => {
    const db = happy();
    await expect(member(db).acknowledge(input({ textHash }))).rejects.toMatchObject({
      code: 'validation_error',
      message: policyRefusalWords('policy_hash_invalid'),
      details: { refusal: 'policy_hash_invalid' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('the authenticator step owed comes first, before everything', async () => {
    const db = happy();
    await expect(
      member(db, { mfaRequired: true, mfaSatisfied: false }).acknowledge(input({ method: 'fax' as never })),
    ).rejects.toMatchObject({ details: { reason: 'mfa_required' } });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.from).not.toHaveBeenCalled();
  });

  it('a support seat cannot acknowledge: no database call at all', async () => {
    const db = makeDb({ org_policy_text: okAnswer(textPayload()), org_policy_acknowledge: okAnswer(ackRow()) }, 'support');
    await expect(member(db).acknowledge(input())).rejects.toMatchObject({
      code: 'forbidden',
      message: POLICY_PAGE_COPY.supportCannotAcknowledge,
      details: { reason: 'policy_act_as_read_only' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a seat that could not be read refuses, nothing sent', async () => {
    const db = makeDb({ org_policy_text: okAnswer(textPayload()) }, 'unreadable');
    await expect(member(db).acknowledge(input())).rejects.toMatchObject({
      code: 'conflict',
      details: { reason: 'could_not_check' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a version that is not the current one: policy_version_not_current with reload, and NO org_policy_acknowledge call', async () => {
    const db = happy();
    await expect(member(db).acknowledge(input({ versionId: V1 }))).rejects.toMatchObject({
      code: 'conflict',
      message: policyRefusalWords('policy_version_not_current'),
      details: { refusal: 'policy_version_not_current', reload: true },
    });
    expect(rpcNames(db)).toEqual(['org_policy_text']);
  });

  it('a policy of another organization: not found, nothing acknowledged', async () => {
    const db = makeDb({
      org_policy_text: okAnswer(textPayload({ organization_id: OTHER_ORG })),
      org_policy_acknowledge: okAnswer(ackRow()),
    });
    await expect(member(db).acknowledge(input())).rejects.toMatchObject({ code: 'not_found' });
    expect(rpcNames(db)).toEqual(['org_policy_text']);
  });

  it('the policy could not be read: "nothing saved", nothing acknowledged', async () => {
    const db = makeDb({ org_policy_text: failure('PGRST202'), org_policy_acknowledge: okAnswer(ackRow()) });
    await expect(member(db).acknowledge(input())).rejects.toMatchObject({
      code: 'conflict',
      message: POLICY_PAGE_COPY.nothingSaved,
    });
    expect(rpcNames(db)).toEqual(['org_policy_text']);
  });

  describe('words this engine could not show whole (a run of 31 unassigned marks)', () => {
    const odd = `Example Co ${'͸'.repeat(31)} end`;

    it('method web: conflict cannot_show_all, and NO org_policy_acknowledge call', async () => {
      const db = happy(odd);
      await expect(member(db).acknowledge(input({ method: 'web' }))).rejects.toMatchObject({
        code: 'conflict',
        message: POLICY_PAGE_COPY.cannotShowAllWeb,
        details: { reason: 'cannot_show_all' },
      });
      expect(rpcNames(db)).not.toContain('org_policy_acknowledge');
    });

    it('the same text with method phone, and the phone says it drew every character, DOES call org_policy_acknowledge with p_method phone', async () => {
      const db = makeDb({
        org_policy_text: okAnswer(textPayload({ body: odd })),
        org_policy_acknowledge: okAnswer(ackRow({ method: 'phone' })),
      });
      const res = await member(db).acknowledge(input({ method: 'phone' }));
      expect(res.method).toBe('phone');
      expect(db.rpc).toHaveBeenCalledWith('org_policy_acknowledge', {
        p_version_id: V2,
        p_text_hash: HASH,
        p_method: 'phone',
      });
    });

    // Review 8-web S1: the phone is the device that draws the words, so the
    // server holds the phone to its own check's answer: it must be sent, and
    // it must be false. A missing or true answer records nothing.
    it.each([
      ['missing', undefined],
      ['true', true],
    ])('method phone with the device\'s check %s: cannot_show_all, nothing read or sent', async (_label, value) => {
      const db = happy();
      await expect(
        member(db).acknowledge(input({ method: 'phone', deviceCannotShowEveryCharacter: value })),
      ).rejects.toMatchObject({
        code: 'conflict',
        message: POLICY_PAGE_COPY.cannotShowAllPhone,
        details: { reason: 'cannot_show_all' },
      });
      expect(db.rpc).not.toHaveBeenCalled();
      expect(db.from).not.toHaveBeenCalled();
    });

    it('a website caller that says it cannot show every character is refused too', async () => {
      const db = happy();
      await expect(
        member(db).acknowledge(input({ method: 'web', deviceCannotShowEveryCharacter: true })),
      ).rejects.toMatchObject({ code: 'conflict', details: { reason: 'cannot_show_all' } });
      expect(db.rpc).not.toHaveBeenCalled();
    });

    it('the website\'s own rule does not depend on what a caller says: web + false is still checked here', async () => {
      const db = happy(odd);
      await expect(
        member(db).acknowledge(input({ method: 'web', deviceCannotShowEveryCharacter: false })),
      ).rejects.toMatchObject({ message: POLICY_PAGE_COPY.cannotShowAllWeb, details: { reason: 'cannot_show_all' } });
      expect(rpcNames(db)).not.toContain('org_policy_acknowledge');
    });

    it('a run in the title counts too (web is refused)', async () => {
      const db = makeDb({
        org_policy_text: okAnswer(textPayload({ title: `Example ${'͸'.repeat(31)}` })),
        org_policy_acknowledge: okAnswer(ackRow()),
      });
      await expect(member(db).acknowledge(input())).rejects.toMatchObject({ details: { reason: 'cannot_show_all' } });
    });

    it('a short run of 30 is shown whole and acknowledged on the web', async () => {
      const db = makeDb({
        org_policy_text: okAnswer(textPayload({ body: `Example ${'͸'.repeat(30)} end` })),
        org_policy_acknowledge: okAnswer(ackRow()),
      });
      await expect(member(db).acknowledge(input())).resolves.toMatchObject({ method: 'web' });
    });
  });

  it('a database answer without a row is an internal error, reported', async () => {
    const db = makeDb({ org_policy_text: okAnswer(textPayload()), org_policy_acknowledge: okAnswer({ nothing: true }) });
    await expect(member(db).acknowledge(input())).rejects.toMatchObject({ code: 'internal_error' });
    expect(h.report).toHaveBeenCalled();
  });

  it('database refusals: policy_text_changed asks for a reload', async () => {
    const db = makeDb({ org_policy_text: okAnswer(textPayload()), org_policy_acknowledge: failure('P0001', 'policy_text_changed') });
    await expect(member(db).acknowledge(input())).rejects.toMatchObject({
      code: 'conflict',
      details: { reload: true },
    });
  });

  it('55P03 on an acknowledgement is retried once', async () => {
    const db = makeDb({
      org_policy_text: okAnswer(textPayload()),
      org_policy_acknowledge: [failure('55P03'), okAnswer(ackRow())],
    });
    await expect(member(db).acknowledge(input())).resolves.toMatchObject({ already: false });
    expect(rpcNames(db).filter((n) => n === 'org_policy_acknowledge')).toHaveLength(2);
  });

  it('a member of any role may read: no role gate on list or text', async () => {
    const db = makeDb({
      org_policies_for_member: okAnswer([
        {
          policy_id: POLICY,
          version_id: V2,
          version_number: 2,
          kind: 'acceptable_use',
          status: 'published',
          title: 'Example Use Policy',
          text_hash: HASH,
          owed: true,
          acknowledged: false,
          my_acknowledgements: [{ version_number: 1, acknowledged_at: '2026-11-01T00:00:00Z', method: 'phone' }],
        },
        { policy_id: 'broken row' },
      ]),
    });
    const res = await member(db, { role: 'viewer' }).list();
    expect(res).toMatchObject({ state: 'ok' });
    if (res.state === 'ok') {
      expect(res.value).toHaveLength(1);
      expect(res.value[0]).toMatchObject({
        policyId: POLICY,
        owed: true,
        myAcknowledgements: [{ versionNumber: 1, method: 'phone' }],
      });
    }
    expect(db.rpc).toHaveBeenCalledWith('org_policies_for_member', { p_organization_id: ORG });
  });

  it('seat() reads the caller\'s own membership', async () => {
    await expect(member(makeDb({}, 'support')).seat()).resolves.toBe('support');
  });
});

/* ───────────────────────────── publish ───────────────────────────── */

describe('publish: notices and audit', () => {
  const publishDb = (data: Record<string, unknown>) =>
    makeDb({ org_policy_draft: okAnswer(draftPayload()), org_policy_publish: okAnswer(data) });
  const run = (db: Db, change: string = 'new_version') =>
    admin(db).publish({ policyId: POLICY, change, textHash: HASH });

  it('a change that is neither new_version nor correction, or a bad hash: refused before the seat or the database', async () => {
    const db = makeDb({});
    await expect(run(db, 'rewrite')).rejects.toMatchObject({ details: { refusal: 'policy_change_invalid' } });
    await expect(admin(db).publish({ policyId: POLICY, change: 'new_version', textHash: 'xyz' })).rejects.toMatchObject({
      details: { refusal: 'policy_hash_invalid' },
    });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.from).not.toHaveBeenCalled();
  });

  it('new_version: one notice per asked_user_ids entry, linked to the member page', async () => {
    const db = publishDb({
      version_number: 2,
      version_id: V2,
      kind: 'acceptable_use',
      title: 'Example Use Policy',
      asked_user_ids: [AVERY, BLAKE],
    });
    const res = await run(db);
    expect(res).toEqual({
      policyId: POLICY,
      versionNumber: 2,
      change: 'new_version',
      asked: 2,
      noticesSent: 2,
      noticesFailed: 0,
      noticesPending: 0,
    });
    expect(db.rpc).toHaveBeenCalledWith('org_policy_publish', {
      p_policy_id: POLICY,
      p_change: 'new_version',
      p_text_hash: HASH,
    });
    expect(h.notify).toHaveBeenCalledTimes(2);
    const words = policyNotice('Example Use Policy', 'published');
    for (const userId of [AVERY, BLAKE]) {
      expect(h.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: ORG,
          userId,
          type: 'policy.published',
          title: words.title,
          body: words.body,
          link: `/dashboard/policies/${POLICY}`,
        }),
      );
    }
  });

  it('a person asked twice gets one notice; a notice that writes nothing is not counted', async () => {
    h.notify.mockImplementation(async (...a: unknown[]) =>
      (a[0] as { userId: string }).userId === BLAKE ? null : 'notice-id',
    );
    const db = publishDb({ version_number: 2, asked_user_ids: [AVERY, AVERY, BLAKE, 42, ''] });
    const res = await run(db);
    expect(h.notify).toHaveBeenCalledTimes(2);
    expect(res).toMatchObject({ noticesSent: 1, noticesFailed: 1, noticesPending: 0 });
  });

  it('the notice title is the title the database answered, else the policy\'s own', async () => {
    await run(publishDb({ version_number: 2, title: 'Renamed Policy', asked_user_ids: [AVERY] }));
    expect(h.notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: policyNotice('Renamed Policy', 'published').title }),
    );
    await run(publishDb({ version_number: 2, asked_user_ids: [AVERY] }));
    expect(h.notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: policyNotice('Example Use Policy', 'published').title }),
    );
  });

  it('a correction sends no notice from publish, even when ids come back', async () => {
    const db = publishDb({ version_number: 2, asked_user_ids: [AVERY, BLAKE] });
    const res = await run(db, 'correction');
    expect(h.notify).not.toHaveBeenCalled();
    expect(res).toMatchObject({ change: 'correction', noticesSent: 0 });
  });

  it('audit names: policy.published for the first version', async () => {
    await run(publishDb({ version_number: 1, kind: 'acceptable_use', asked_user_ids: [] }));
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit.mock.calls[0]![0]).toMatchObject({
      event: 'policy.published',
      entityType: 'policy',
      entityId: POLICY,
      extra: { version_number: 1, change: 'new_version', asked: 0 },
    });
  });

  it('audit names: policy.new_version for a later version', async () => {
    await run(publishDb({ version_number: 3, asked_user_ids: [AVERY] }));
    expect(h.audit.mock.calls[0]![0]).toMatchObject({
      event: 'policy.new_version',
      extra: { version_number: 3, asked: 1 },
    });
  });

  it('audit names: policy.corrected for a correction (even of version 1)', async () => {
    await run(publishDb({ version_number: 1 }), 'correction');
    expect(h.audit.mock.calls[0]![0]).toMatchObject({ event: 'policy.corrected', extra: { change: 'correction' } });
  });

  it('audit is given the context as its second argument', async () => {
    await run(publishDb({ version_number: 2 }));
    expect(h.audit.mock.calls[0]![1]).toMatchObject({ organizationId: ORG, userId: ME });
  });

  it('the audit payload and the notices never include the policy body', async () => {
    const db = publishDb({ version_number: 2, asked_user_ids: [AVERY] });
    await run(db);
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(BODY_SECRET);
    expect(JSON.stringify(h.notify.mock.calls)).not.toContain(BODY_SECRET);
  });

  it('an answer without a version number is an internal error, with no notice and no audit', async () => {
    const db = publishDb({ asked_user_ids: [AVERY] });
    await expect(run(db)).rejects.toMatchObject({ code: 'internal_error' });
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('a refused publish sends nothing and writes no audit row', async () => {
    const db = makeDb({ org_policy_draft: okAnswer(draftPayload()), org_policy_publish: failure('P0001', 'policy_retired') });
    await expect(run(db)).rejects.toMatchObject({ code: 'conflict' });
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
});

/* ─────────────── the order of a publish and of Remind now (review 8-web S2) ─────────────── */

// The database write, then the audit row, then the notices in bounded batches
// within their own time; whatever the time cut off goes on after the answer
// (defer), and the answer says how many were sent, failed or are still going.
// Members a cut-off send missed are asked by the daily reminder (0482: the
// claim asks every current member with no acknowledgement in the round, from
// day 3, whatever the first notice did). No person is ever in an audit row.
describe('publish and Remind now: database, audit row, then notices', () => {
  const people = (n: number) =>
    Array.from({ length: n }, (_, i) => `d0000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
  let clock = 0;
  let nowSpy: { mockRestore: () => void } | null = null;

  beforeEach(() => {
    clock = 1_800_000_000_000;
    nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
  });
  afterEach(() => {
    nowSpy?.mockRestore();
  });

  /** Each notice takes this long on the fake clock. */
  const slowNotices = (ms: number) =>
    h.notify.mockImplementation(async () => {
      clock += ms;
      return 'notice-id';
    });

  const publishDb = (asked: unknown[]) =>
    makeDb({
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_publish: okAnswer({ version_number: 2, version_id: V2, title: 'Example Use Policy', asked_user_ids: asked }),
    });
  const remindDb = (recipients: unknown[]) =>
    makeDb({
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_remind_now: okAnswer({ reminded: true, recipients, version_id: V2, version_number: 2, title: 'Example Use Policy' }),
    });

  it('publish: the audit row is written before the first notice, and names no person', async () => {
    await admin(publishDb([AVERY, BLAKE])).publish({ policyId: POLICY, change: 'new_version', textHash: HASH });
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledTimes(2);
    expect(h.audit.mock.invocationCallOrder[0]!).toBeLessThan(h.notify.mock.invocationCallOrder[0]!);
    const audited = JSON.stringify(h.audit.mock.calls.map((c) => c[0]));
    for (const person of [AVERY, BLAKE, 'Avery Example', 'avery@example.test']) expect(audited).not.toContain(person);
    expect(h.audit.mock.calls[0]![0]).toEqual({
      event: 'policy.new_version',
      entityType: 'policy',
      entityId: POLICY,
      extra: { version_number: 2, change: 'new_version', kind: null, title: 'Example Use Policy', asked: 2 },
    });
  });

  it('Remind now: the audit row is written before the first reminder, and names no person', async () => {
    await admin(remindDb([AVERY, BLAKE])).remindNow(POLICY);
    expect(h.audit.mock.invocationCallOrder[0]!).toBeLessThan(h.notify.mock.invocationCallOrder[0]!);
    const audited = JSON.stringify(h.audit.mock.calls.map((c) => c[0]));
    for (const person of [AVERY, BLAKE, 'Avery Example']) expect(audited).not.toContain(person);
    expect(h.audit.mock.calls[0]![0]).toEqual({
      event: 'policy.reminded',
      entityType: 'policy',
      entityId: POLICY,
      extra: { title: 'Example Use Policy', version_number: 2, recipients: 2 },
    });
  });

  it('publish: the notices stop at their time budget, the rest go on after the answer, and the answer says so', async () => {
    const asked = people(20);
    // 8 at a time; one batch takes past the budget.
    slowNotices(POLICY_NOTICE_BUDGET_MS);
    const res = await admin(publishDb(asked)).publish({ policyId: POLICY, change: 'new_version', textHash: HASH });
    expect(res).toMatchObject({ asked: 20, noticesSent: 8, noticesFailed: 0, noticesPending: 12 });
    expect(h.notify).toHaveBeenCalledTimes(8);
    expect(h.audit).toHaveBeenCalledTimes(1);
    // After the answer: the rest, each once, nobody twice.
    expect(h.deferred).toHaveLength(1);
    slowNotices(1);
    await h.deferred[0]!();
    const sentTo = h.notify.mock.calls.map((c) => (c[0] as { userId: string }).userId);
    expect(sentTo).toHaveLength(20);
    expect(new Set(sentTo)).toEqual(new Set(asked));
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it('publish: within the budget nothing is left for after the answer', async () => {
    slowNotices(10);
    const res = await admin(publishDb(people(20))).publish({ policyId: POLICY, change: 'new_version', textHash: HASH });
    expect(res).toMatchObject({ noticesSent: 20, noticesFailed: 0, noticesPending: 0 });
    expect(h.deferred).toHaveLength(0);
  });

  it('after the answer the sends have their own budget; what they could not send is reported, never retried', async () => {
    slowNotices(POLICY_NOTICE_BUDGET_MS);
    await admin(publishDb(people(40))).publish({ policyId: POLICY, change: 'new_version', textHash: HASH });
    expect(h.notify).toHaveBeenCalledTimes(8);
    // Each batch of 8 after the answer takes past that budget too: one batch, then stop.
    slowNotices(POLICY_NOTICE_AFTER_BUDGET_MS);
    h.report.mockClear();
    await h.deferred[0]!();
    expect(h.notify).toHaveBeenCalledTimes(16);
    expect(h.report).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'policies', level: 'warning', extra: expect.objectContaining({ notSent: 24 }) }),
    );
    expect(JSON.stringify(h.report.mock.calls)).not.toContain(people(40)[30]!);
  });

  it('a notice that writes nothing or throws is counted as failed, and the others are still sent', async () => {
    const asked = people(5);
    h.notify.mockImplementation(async (...a: unknown[]) => {
      const id = (a[0] as { userId: string }).userId;
      if (id === asked[0]) return null;
      if (id === asked[1]) throw new Error('lost');
      return 'notice-id';
    });
    const res = await admin(publishDb(asked)).publish({ policyId: POLICY, change: 'new_version', textHash: HASH });
    expect(res).toMatchObject({ noticesSent: 3, noticesFailed: 2, noticesPending: 0 });
    expect(h.notify).toHaveBeenCalledTimes(5);
  });

  it('Remind now: cut off by the budget, the rest go on after the answer', async () => {
    slowNotices(POLICY_NOTICE_BUDGET_MS);
    const res = await admin(remindDb(people(12))).remindNow(POLICY);
    expect(res).toMatchObject({ reminded: true, recipients: 12, sent: 8, failed: 0, pending: 4 });
    expect(h.deferred).toHaveLength(1);
    slowNotices(1);
    await h.deferred[0]!();
    expect(h.notify).toHaveBeenCalledTimes(12);
  });
});

/* ───────────────────────────── retire, discard, remind ───────────────────────────── */

describe('retire', () => {
  it('writes policy.retired with the title and the current version number', async () => {
    const db = makeDb({
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_retire: okAnswer({ retired_at: '2026-11-23T08:00:00Z', already: false }),
    });
    await expect(admin(db).retire(POLICY)).resolves.toEqual({ retiredAt: '2026-11-23T08:00:00Z', already: false });
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit.mock.calls[0]![0]).toMatchObject({
      event: 'policy.retired',
      entityType: 'policy',
      entityId: POLICY,
      extra: { title: 'Example Use Policy', version_number: 1 },
    });
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(BODY_SECRET);
  });

  it('a policy already retired writes no second audit row', async () => {
    const db = makeDb({
      org_policy_draft: okAnswer(draftPayload({ status: 'retired' })),
      org_policy_retire: okAnswer({ retired_at: '2026-11-01T08:00:00Z', already: true }),
    });
    await expect(admin(db).retire(POLICY)).resolves.toEqual({ retiredAt: '2026-11-01T08:00:00Z', already: true });
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe('discardDraft', () => {
  it.each([
    ['policy', 'policy'],
    ['draft', 'draft'],
    ['nothing', 'nothing'],
    ['something else', 'nothing'],
  ])('the database says %s, the service says %s', async (said, out) => {
    const db = makeDb({
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_discard_draft: okAnswer({ discarded: said }),
    });
    await expect(admin(db).discardDraft(POLICY)).resolves.toBe(out);
    expect(db.rpc).toHaveBeenCalledWith('org_policy_discard_draft', { p_policy_id: POLICY });
  });
});

describe('remindNow', () => {
  const remindDb = (data: unknown) =>
    makeDb({ org_policy_draft: okAnswer(draftPayload()), org_policy_remind_now: okAnswer(data) });

  it('sends one reminder to each recipient, then writes policy.reminded', async () => {
    const db = remindDb({
      reminded: true,
      recipients: [AVERY, BLAKE],
      version_id: V2,
      version_number: 2,
      title: 'Example Use Policy',
      next_allowed_at: '2026-11-24T08:00:00Z',
    });
    const res = await admin(db).remindNow(POLICY);
    expect(res).toEqual({
      reminded: true,
      recipients: 2,
      sent: 2,
      failed: 0,
      pending: 0,
      nextAllowedAt: '2026-11-24T08:00:00Z',
    });
    expect(h.notify).toHaveBeenCalledTimes(2);
    const words = policyNotice('Example Use Policy', 'reminder');
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG,
        userId: AVERY,
        type: 'policy.reminder',
        title: words.title,
        body: words.body,
        link: `/dashboard/policies/${POLICY}`,
        metadata: { policy_id: POLICY, version_id: V2, remind_now: true },
      }),
    );
    expect(h.audit.mock.calls[0]![0]).toMatchObject({
      event: 'policy.reminded',
      entityType: 'policy',
      entityId: POLICY,
      extra: { title: 'Example Use Policy', version_number: 2, recipients: 2 },
    });
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(BODY_SECRET);
  });

  it('a failed send is lost, never repeated: sent counts only the notices written', async () => {
    h.notify.mockResolvedValueOnce(null).mockResolvedValue('notice-id');
    const db = remindDb({ reminded: true, recipients: [AVERY, BLAKE], version_number: 2 });
    await expect(admin(db).remindNow(POLICY)).resolves.toMatchObject({ recipients: 2, sent: 1, failed: 1, pending: 0 });
    expect(h.notify).toHaveBeenCalledTimes(2);
    expect(h.audit.mock.calls[0]![0]).toMatchObject({ extra: { recipients: 2 } });
  });

  it('too_soon: no notice, no audit row, and the next time is passed on', async () => {
    const db = remindDb({ reminded: false, reason: 'too_soon', next_allowed_at: '2026-11-24T08:00:00Z' });
    await expect(admin(db).remindNow(POLICY)).resolves.toEqual({
      reminded: false,
      reason: 'too_soon',
      nextAllowedAt: '2026-11-24T08:00:00Z',
    });
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('nobody_owed: no notice, no audit row', async () => {
    const db = remindDb({ reminded: false, reason: 'nobody_owed' });
    await expect(admin(db).remindNow(POLICY)).resolves.toEqual({ reminded: false, reason: 'nobody_owed' });
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it('an answer that is not an object is an internal error', async () => {
    await expect(admin(remindDb(null)).remindNow(POLICY)).rejects.toMatchObject({ code: 'internal_error' });
    expect(h.notify).not.toHaveBeenCalled();
  });
});

/* ───────────────────────────── detail, record and the correction notice ───────────────────────────── */

describe('detail and record', () => {
  const statusPayload = {
    policy: { organization_id: ORG, current_version_number: 2 },
    counts: { members: 3, acknowledged: 1, not_acknowledged: 1, invited: 1 },
    acknowledged: [{ user_id: AVERY, name: 'Avery Example', email: 'avery@example.test', role: 'staff', version_number: 2, method: 'web', acknowledged_at: '2026-11-22T09:00:00Z' }],
    not_acknowledged: [{ user_id: BLAKE, name: 'Blake Example', reminders_sent: 1 }],
    invited: [{ email: 'new@example.test', role: 'staff' }],
  };
  const recordRow = {
    acknowledgement_id: 'e0000000-0000-4000-8000-000000000001',
    version_id: V2,
    version_number: 2,
    version_title: 'Example Use Policy',
    text_hash: HASH,
    user_id: AVERY,
    name: 'Avery Example',
    method: 'web',
    acknowledged_at: '2026-11-22T09:00:00Z',
    since_acknowledged: 'something the contract does not name',
  };

  it('detail: the draft, the status and the record, read in this organization', async () => {
    const db = makeDb({
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_status: okAnswer(statusPayload),
      org_policy_acknowledgement_record: okAnswer([recordRow, { junk: true }]),
    });
    const res = await admin(db).detail(POLICY);
    expect(res.state).toBe('ok');
    if (res.state !== 'ok') return;
    expect(res.value.draft.policyId).toBe(POLICY);
    expect(res.value.status).toMatchObject({
      state: 'ok',
      value: {
        counts: { members: 3, acknowledged: 1, notAcknowledged: 1, invited: 1 },
        acknowledged: [{ userId: AVERY, method: 'web' }],
        notAcknowledged: [{ userId: BLAKE, remindersSent: 1 }],
        invited: [{ email: 'new@example.test' }],
      },
    });
    // An unnamed change is said as the strongest, never as "unchanged".
    expect(res.value.record).toMatchObject({ state: 'ok', value: [{ sinceAcknowledged: 'new_version', name: 'Avery Example' }] });
  });

  it('record: the draft and the rows', async () => {
    const db = makeDb({
      org_policy_draft: okAnswer(draftPayload()),
      org_policy_acknowledgement_record: okAnswer([recordRow]),
    });
    const res = await admin(db).record(POLICY);
    expect(res.draft.title).toBe('Example Use Policy');
    expect(res.rows).toHaveLength(1);
    expect(db.rpc).toHaveBeenCalledWith('org_policy_acknowledgement_record', { p_policy_id: POLICY });
  });

  // Review 8-web M2: the first publish's confirm count is the admin list's
  // count of current members, never 0 and never a guess.
  describe('membersAskedByPublish', () => {
    const OTHER = 'b0000000-0000-4000-8000-000000000002';
    const row = (policy_id: string, members: unknown) => ({
      policy_id,
      kind: 'other',
      status: 'draft',
      title: 'Example draft',
      members,
      acknowledged: 0,
      not_acknowledged: 0,
    });

    it('the admin list\'s count for this policy', async () => {
      const db = makeDb({ org_policies_for_admin: okAnswer([row(OTHER, 99), row(POLICY, 12)]) });
      await expect(admin(db).membersAskedByPublish(POLICY)).resolves.toBe(12);
      expect(db.rpc).toHaveBeenCalledWith('org_policies_for_admin', { p_organization_id: ORG });
    });

    it.each([
      ['a count of 0', okAnswer([row(POLICY, 0)])],
      ['no count at all', okAnswer([row(POLICY, null)])],
      ['the policy is not in the list', okAnswer([row(OTHER, 12)])],
      ['the list could not be read', failure('XX000')],
      ['the function is missing', failure('PGRST202')],
      ['a refusal', failure('42501', 'aal2_required')],
    ])('%s: unknown, never a number', async (_label, answer) => {
      const db = makeDb({ org_policies_for_admin: answer });
      await expect(admin(db).membersAskedByPublish(POLICY)).resolves.toBe('unknown');
    });
  });

  it('versionText is the member text read of a given version, gated for admins', async () => {
    const db = makeDb({ org_policy_text: okAnswer(textPayload({ version_number: 1, is_current: false })) });
    const res = await admin(db).versionText(POLICY, 1);
    expect(res).toMatchObject({ state: 'ok', value: { versionNumber: 1, isCurrent: false } });
    expect(db.rpc).toHaveBeenCalledWith('org_policy_text', { p_policy_id: POLICY, p_version_number: 1 });
  });
});

describe('policyCorrectionNoticeFor', () => {
  it('is core\'s words with the member link and the corrected type', () => {
    expect(policyCorrectionNoticeFor(POLICY, 'Example Use Policy')).toEqual({
      ...policyCorrectionNotice('Example Use Policy'),
      link: `/dashboard/policies/${POLICY}`,
      type: 'policy.corrected',
    });
  });
});
