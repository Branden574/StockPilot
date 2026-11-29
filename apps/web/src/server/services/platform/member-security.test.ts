import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * One member's security details (S5-R2a, T1): the two reads, the lookup
 * (findSecurityDetailsMember) and the blocks (readMemberSecurityBlocks). Each
 * asks the gate first, and a refusal reads nothing; neither writes anything;
 * the columns, the caps and the blocks failing alone. The gate here is a stub
 * that answers yes or no; security-details.real-gate.test.ts runs both
 * through the REAL checkPlatformConsoleRead(). The viewed_org row between
 * them is the section's (platform-security-details-section.test.tsx). Made-up
 * people only.
 */

type Answer = { data: unknown; error: unknown; count?: number | null };
interface Query {
  table: string;
  ops: Array<[string, unknown[]]>;
}

const h = vi.hoisted(() => ({
  gate: vi.fn(async () => ({ ok: true }) as { ok: boolean }),
  report: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  createAdmin: vi.fn(),
}));

vi.mock('@/lib/auth/platform-admin', () => ({ checkPlatformConsoleRead: h.gate }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.createAdmin }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));

import {
  findSecurityDetailsMember,
  MEMBER_PASSKEY_COLUMNS,
  MEMBER_SIGN_IN_ALERT_COLUMNS,
  readMemberSecurityBlocks,
} from './member-security';

const ORG = '0a000000-0000-4000-8000-000000000001';
const MEMBER = '0a000000-0000-4000-8000-0000000000b1';
const NOW = Date.parse('2026-11-29T12:00:00Z');

let queries: Query[] = [];
let answers: Record<string, (q: Query) => Answer> = {};
let factors: { data: unknown; error: unknown } = { data: { factors: [] }, error: null };
/** What Auth answers for the account's own record (its sign-in email). */
let authUser: (id: string) => { data: unknown; error: unknown } = (id) => ({
  data: { user: { id, email: 'riley@example.test' } },
  error: null,
});
const listFactors = vi.fn(async (_p: { userId: string }) => factors);
/** admin_list_user_sessions's answer (0485): eight columns, the full id among them. */
const SESSION_A = '5e55a001-0000-4000-8000-00000000aa01';
const SESSION_B = '5e55b002-0000-4000-8000-00000000bb02';
let sessionsAnswer: () => { data: unknown; error: unknown } = () => ({ data: [], error: null });
const rpc = vi.fn(async (_fn: string, _args: unknown) => sessionsAnswer());

/** A service client whose every query is recorded and answered by its table. */
function fakeAdmin() {
  return {
    from(table: string) {
      const q: Query = { table, ops: [] };
      queries.push(q);
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') {
              return (res: (v: Answer) => unknown, rej: (e: unknown) => unknown) =>
                Promise.resolve()
                  .then(() => (answers[table] ?? (() => ({ data: [], error: null })))(q))
                  .then(res, rej);
            }
            return (...args: unknown[]) => {
              q.ops.push([String(prop), args]);
              return builder;
            };
          },
        },
      );
      return builder;
    },
    rpc,
    auth: {
      admin: { mfa: { listFactors }, getUserById: async (id: string) => authUser(id) },
    },
  };
}

const opsOf = (q: Query | undefined, name: string) =>
  (q?.ops ?? []).filter(([m]) => m === name).map(([, a]) => a);
const tableReads = (table: string) => queries.filter((q) => q.table === table);

function rows<T>(n: number, make: (i: number) => T): T[] {
  return Array.from({ length: n }, (_, i) => make(i));
}

/** No query of any kind changed anything. */
function expectNoWrites() {
  for (const q of queries) {
    for (const [m] of q.ops) expect(['insert', 'update', 'delete', 'upsert']).not.toContain(m);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  queries = [];
  authUser = (id) => ({ data: { user: { id, email: 'riley@example.test' } }, error: null });
  h.gate.mockResolvedValue({ ok: true });
  h.createAdmin.mockImplementation(() => fakeAdmin());
  sessionsAnswer = () => ({
    data: [
      {
        id: SESSION_A,
        user_agent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        ip: '203.0.113.7',
        created_at: '2026-11-28T17:00:00+00:00',
        refreshed_at: '2026-11-29T11:00:00+00:00',
        aal: 'aal2',
        not_after: null,
        custom_name: 'Work laptop',
      },
      {
        id: SESSION_B,
        user_agent: 'StockPilot/1.0 (iPhone; iOS 18) Expo',
        ip: null,
        created_at: '2026-11-20T17:00:00+00:00',
        refreshed_at: null,
        aal: 'aal1',
        not_after: '2026-12-20T17:00:00+00:00',
        custom_name: null,
      },
    ],
    error: null,
  });
  factors = {
    data: {
      factors: [
        {
          id: 'f0000000-0000-4000-8000-000000000001',
          factor_type: 'totp',
          friendly_name: 'Work phone',
          status: 'verified',
          created_at: '2026-10-01T10:00:00Z',
          secret: 'not-a-real-value',
          phone: '+10000000000',
        },
        {
          id: 'f0000000-0000-4000-8000-000000000002',
          factor_type: 'totp',
          friendly_name: 'sp-passkey-bridge-0000',
          status: 'verified',
          created_at: '2026-11-01T10:00:00Z',
        },
      ],
    },
    error: null,
  };
  answers = {
    organizations: () => ({ data: { id: ORG, name: 'Example Learning Co' }, error: null }),
    organization_members: () => ({
      data: {
        role: 'staff',
        user_profiles: {
          full_name: 'Riley Example',
          email: 'riley@example.test',
          disabled_at: null,
        },
      },
      error: null,
    }),
    member_passkeys: () => ({
      data: [
        {
          name: 'Laptop',
          created_at: '2026-11-02T10:00:00Z',
          last_used_at: null,
          backed_up: true,
        },
      ],
      error: null,
    }),
    mfa_recovery_codes: (q) => ({
      data: null,
      error: null,
      count: opsOf(q, 'is').length > 0 ? 7 : 10,
    }),
    sign_in_alerts: () => ({
      data: [
        {
          new_device: true,
          new_country: false,
          client: 'web',
          device_label: 'Chrome on macOS',
          country: 'US',
          city: 'Springfield',
          status: 'open',
          resolved_at: null,
          created_at: '2026-11-28T09:00:00Z',
        },
      ],
      error: null,
    }),
  };
});

const find = () => findSecurityDetailsMember({ organizationId: ORG, userId: MEMBER });
const blocks = () => readMemberSecurityBlocks({ userId: MEMBER }, NOW);

describe('findSecurityDetailsMember: the member, in the organization', () => {
  it('the gate first: a refusal answers refused and the service client is never made', async () => {
    h.gate.mockResolvedValue({ ok: false });
    await expect(find()).resolves.toEqual({ state: 'refused' });
    expect(h.gate).toHaveBeenCalledTimes(1);
    expect(h.createAdmin).not.toHaveBeenCalled();
    expect(queries).toEqual([]);
  });

  it('an id that is not a uuid is not found, and nothing is read', async () => {
    await expect(
      findSecurityDetailsMember({ organizationId: ORG, userId: 'not-an-id' }),
    ).resolves.toEqual({ state: 'not_found' });
    expect(h.createAdmin).not.toHaveBeenCalled();
  });

  it('found: the organization and the member, from the accepted membership that is not an act-as seat', async () => {
    await expect(find()).resolves.toEqual({
      state: 'found',
      organization: { id: ORG, name: 'Example Learning Co' },
      member: {
        userId: MEMBER,
        name: 'Riley Example',
        email: 'riley@example.test',
        role: 'staff',
        disabled: false,
      },
    });
    const membership = tableReads('organization_members')[0];
    expect(opsOf(membership, 'eq')).toEqual([
      ['organization_id', ORG],
      ['user_id', MEMBER],
    ]);
    expect(opsOf(membership, 'not')).toEqual([['accepted_at', 'is', null]]);
    expect(opsOf(membership, 'is')).toEqual([['impersonation_expires_at', null]]);
    // Only the lookup: nothing about the account yet.
    expect(queries.map((q) => q.table).sort()).toEqual(['organization_members', 'organizations']);
    expect(listFactors).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it('a disabled member is still found, and shown as disabled', async () => {
    answers.organization_members = () => ({
      data: {
        role: 'staff',
        user_profiles: { full_name: null, email: 'riley@example.test', disabled_at: '2026-11-01' },
      },
      error: null,
    });
    const answer = await find();
    expect(answer.state === 'found' && answer.member.disabled).toBe(true);
  });

  it('not an accepted member of the organization, or no such organization: not found', async () => {
    answers.organization_members = () => ({ data: null, error: null });
    await expect(find()).resolves.toEqual({ state: 'not_found' });
    answers.organization_members = () => ({
      data: { role: 'staff', user_profiles: null },
      error: null,
    });
    answers.organizations = () => ({ data: null, error: null });
    await expect(find()).resolves.toEqual({ state: 'not_found' });
  });

  it('a membership that cannot be checked: failed, reported once', async () => {
    answers.organization_members = () => ({ data: null, error: { code: '57014' } });
    await expect(find()).resolves.toEqual({ state: 'failed' });
    expect(h.report).toHaveBeenCalledTimes(1);
  });
});

describe('readMemberSecurityBlocks: the account, block by block', () => {
  it('the gate first: a refusal answers refused, and neither the service client nor Auth is asked', async () => {
    h.gate.mockResolvedValue({ ok: false });
    await expect(blocks()).resolves.toEqual({ state: 'refused' });
    expect(h.gate).toHaveBeenCalledTimes(1);
    expect(h.createAdmin).not.toHaveBeenCalled();
    expect(listFactors).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(queries).toEqual([]);
  });

  it("sessions: admin_list_user_sessions for this account, in the member's own words, and never the full id", async () => {
    const answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('admin_list_user_sessions', { p_user_id: MEMBER });
    expect(answer.sessions).toEqual({
      state: 'ok',
      rows: [
        {
          ref: '5e55a001',
          device: 'Chrome on macOS',
          customName: 'Work laptop',
          ip: '203.0.113.7',
          signedInAt: '2026-11-28T17:00:00+00:00',
          lastActiveAt: '2026-11-29T11:00:00+00:00',
          secondStep: true,
          endsAt: null,
        },
        {
          ref: '5e55b002',
          device: 'StockPilot app on iOS',
          customName: null,
          ip: null,
          signedInAt: '2026-11-20T17:00:00+00:00',
          // Never renewed: last active is the sign-in.
          lastActiveAt: '2026-11-20T17:00:00+00:00',
          secondStep: false,
          endsAt: '2026-12-20T17:00:00+00:00',
        },
      ],
      capped: false,
    });
    const text = JSON.stringify(answer);
    for (const id of [SESSION_A, SESSION_B]) {
      expect(text).not.toContain(id);
      // Nothing past the first 8 characters, in any form.
      expect(text).not.toContain(id.slice(8));
    }
    expect(text).not.toContain('Mozilla/5.0');
    expectNoWrites();
  });

  it('sessions: exactly 50 back is capped (there may be more); 49 is not', async () => {
    const make = (n: number) => () => ({
      data: rows(n, (i) => ({
        id: `5e550000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        user_agent: null,
        ip: null,
        created_at: new Date(NOW - i * 60_000).toISOString(),
        refreshed_at: null,
        aal: 'aal1',
        not_after: null,
        custom_name: null,
      })),
      error: null,
    });
    sessionsAnswer = make(50);
    let answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.sessions.state === 'ok' && answer.sessions.rows.length).toBe(50);
    expect(answer.sessions.state === 'ok' && answer.sessions.capped).toBe(true);
    sessionsAnswer = make(49);
    answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.sessions.state === 'ok' && answer.sessions.capped).toBe(false);
  });

  it('sessions on a database older than 0485 (no such function): this block alone failed, reported once by its code', async () => {
    for (const code of ['PGRST202', '42883']) {
      vi.clearAllMocks();
      sessionsAnswer = () => ({ data: null, error: { code, message: 'not the text we send on' } });
      const answer = await blocks();
      if (answer.state !== 'blocks') throw new Error(answer.state);
      expect(answer.sessions).toEqual({ state: 'failed' });
      expect(answer.factors.state).toBe('ok');
      expect(answer.passkeys.state).toBe('ok');
      expect(h.report).toHaveBeenCalledTimes(1);
      expect(h.report.mock.calls[0]?.[1]).toMatchObject({
        extra: { view: 'member', block: 'sessions', code },
      });
      expect(JSON.stringify(h.report.mock.calls)).not.toContain('not the text we send on');
    }
  });

  it('sessions: a read that throws is a failed block, and nothing about a session is reported', async () => {
    rpc.mockRejectedValueOnce(new Error('socket closed'));
    const answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.sessions).toEqual({ state: 'failed' });
    expect(JSON.stringify(h.report.mock.calls)).not.toMatch(/203\.0\.113|5e55/);
  });

  it('answers every block', async () => {
    const answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.sessions.state).toBe('ok');
    expect(answer.recoveryCodes).toEqual({ state: 'ok', total: 10, unused: 7 });
    expect(answer.passkeys).toEqual({
      state: 'ok',
      rows: [
        { name: 'Laptop', createdAt: '2026-11-02T10:00:00Z', lastUsedAt: null, backedUp: true },
      ],
      capped: false,
    });
    expect(answer.signInAlerts).toEqual({
      state: 'ok',
      rows: [
        {
          newDevice: true,
          newCountry: false,
          client: 'web',
          deviceLabel: 'Chrome on macOS',
          country: 'US',
          city: 'Springfield',
          status: 'open',
          resolvedAt: null,
          createdAt: '2026-11-28T09:00:00Z',
        },
      ],
      capped: false,
    });
    expectNoWrites();
  });

  it('authenticators: type, name, status and when added, newest first; never an id, a secret or a number; the bridge by what it is', async () => {
    const answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(listFactors).toHaveBeenCalledWith({ userId: MEMBER });
    expect(answer.factors).toEqual({
      state: 'ok',
      rows: [
        {
          type: 'totp',
          name: null,
          bridge: true,
          verified: true,
          createdAt: '2026-11-01T10:00:00Z',
        },
        {
          type: 'totp',
          name: 'Work phone',
          bridge: false,
          verified: true,
          createdAt: '2026-10-01T10:00:00Z',
        },
      ],
      capped: false,
    });
    const text = JSON.stringify(answer);
    expect(text).not.toContain('not-a-real-value');
    expect(text).not.toContain('+10000000000');
    expect(text).not.toContain('f0000000-');
    expect(text).not.toContain('sp-passkey-bridge-');
  });

  it('selects no key material, no session id, no device row and no code: the columns are named', async () => {
    await blocks();
    const select = (table: string) => opsOf(tableReads(table)[0], 'select')[0]?.[0];
    expect(select('member_passkeys')).toBe(MEMBER_PASSKEY_COLUMNS);
    expect(select('sign_in_alerts')).toBe(MEMBER_SIGN_IN_ALERT_COLUMNS);
    for (const column of ['credential_id', 'public_key', 'counter', 'rp_id', '*']) {
      expect(MEMBER_PASSKEY_COLUMNS).not.toContain(column);
    }
    for (const column of ['session_id', 'device_hash', '*']) {
      expect(MEMBER_SIGN_IN_ALERT_COLUMNS).not.toContain(column);
    }
    // Recovery codes: two counts, each asking for the id with no rows back.
    const codes = tableReads('mfa_recovery_codes');
    expect(codes).toHaveLength(2);
    for (const q of codes) {
      expect(opsOf(q, 'select')).toEqual([['id', { count: 'exact', head: true }]]);
      expect(opsOf(q, 'eq')).toEqual([['user_id', MEMBER]]);
    }
  });

  it('only active passkeys, newest first; alerts of the last 90 days, newest first', async () => {
    await blocks();
    const passkeys = tableReads('member_passkeys')[0];
    expect(opsOf(passkeys, 'eq')).toEqual([['user_id', MEMBER]]);
    expect(opsOf(passkeys, 'is')).toEqual([['removed_at', null]]);
    expect(opsOf(passkeys, 'order')[0]).toEqual(['created_at', { ascending: false }]);
    const alerts = tableReads('sign_in_alerts')[0];
    expect(opsOf(alerts, 'eq')).toEqual([['user_id', MEMBER]]);
    expect(opsOf(alerts, 'gte')).toEqual([['created_at', '2026-08-31T12:00:00.000Z']]);
    expect(opsOf(alerts, 'order')[0]).toEqual(['created_at', { ascending: false }]);
  });

  it('caps hold: 20 authenticators, 20 passkeys, 50 alerts, each saying it was cut', async () => {
    factors = {
      data: {
        factors: rows(25, (i) => ({
          factor_type: 'totp',
          friendly_name: `App ${i}`,
          status: 'verified',
          created_at: new Date(NOW - i * 60_000).toISOString(),
        })),
      },
      error: null,
    };
    answers.member_passkeys = () => ({
      data: rows(21, (i) => ({
        name: `Key ${i}`,
        created_at: null,
        last_used_at: null,
        backed_up: false,
      })),
      error: null,
    });
    answers.sign_in_alerts = () => ({
      data: rows(51, (i) => ({
        new_device: true,
        new_country: false,
        client: 'phone',
        device_label: 'StockPilot app on iPhone',
        country: null,
        city: null,
        status: 'was_me',
        resolved_at: null,
        created_at: new Date(NOW - i * 60_000).toISOString(),
      })),
      error: null,
    });
    const answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.factors.state === 'ok' && answer.factors.rows.length).toBe(20);
    expect(answer.factors.state === 'ok' && answer.factors.capped).toBe(true);
    expect(answer.factors.state === 'ok' && answer.factors.rows[0]?.name).toBe('App 0');
    expect(answer.passkeys.state === 'ok' && answer.passkeys.rows.length).toBe(20);
    expect(answer.passkeys.state === 'ok' && answer.passkeys.capped).toBe(true);
    expect(answer.signInAlerts.state === 'ok' && answer.signInAlerts.rows.length).toBe(50);
    expect(answer.signInAlerts.state === 'ok' && answer.signInAlerts.capped).toBe(true);
    // The reads ask for one more than the cap, to know whether it cut.
    expect(opsOf(tableReads('member_passkeys')[0], 'limit')).toEqual([[21]]);
    expect(opsOf(tableReads('sign_in_alerts')[0], 'limit')).toEqual([[51]]);
  });

  it('a block that fails fails alone: the others still answer, and it is reported once', async () => {
    answers.member_passkeys = () => ({ data: null, error: { code: '57014' } });
    const answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.passkeys).toEqual({ state: 'failed' });
    expect(answer.factors.state).toBe('ok');
    expect(answer.recoveryCodes.state).toBe('ok');
    expect(answer.signInAlerts.state).toBe('ok');
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report.mock.calls[0]?.[1]).toMatchObject({
      tag: 'platform.security-details',
      extra: { view: 'member', block: 'passkeys', code: '57014' },
    });
  });

  it('every block failing at once still answers (nothing throws), one report each', async () => {
    factors = { data: null, error: { code: 'unexpected_failure' } };
    for (const table of ['member_passkeys', 'mfa_recovery_codes', 'sign_in_alerts']) {
      answers[table] = () => ({ data: null, error: { code: 'XX000' } });
    }
    const answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.factors).toEqual({ state: 'failed' });
    expect(answer.passkeys).toEqual({ state: 'failed' });
    expect(answer.recoveryCodes).toEqual({ state: 'failed' });
    expect(answer.signInAlerts).toEqual({ state: 'failed' });
    expect(h.report).toHaveBeenCalledTimes(4);
  });

  it("the account's sign-in email is Auth's own, even when it differs from the profile's", async () => {
    authUser = (id) => ({
      data: { user: { id, email: 'riley.signin@example.test' } },
      error: null,
    });
    const answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.signInEmail).toBe('riley.signin@example.test');
  });

  it('an account Auth has no email for: null; an Auth read that fails: absent, reported once by its code', async () => {
    authUser = (id) => ({ data: { user: { id, email: null } }, error: null });
    let answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.signInEmail).toBeNull();
    vi.clearAllMocks();
    authUser = () => ({
      data: { user: null },
      error: { code: 'unexpected_failure', message: 'raw text' },
    });
    answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect('signInEmail' in answer).toBe(false);
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report.mock.calls[0]?.[1]).toMatchObject({
      extra: { view: 'member', block: 'sign_in_email', code: 'unexpected_failure' },
    });
    expect(JSON.stringify(h.report.mock.calls)).not.toContain('raw text');
  });

  it('a read that throws is a failed block, never a thrown page', async () => {
    listFactors.mockRejectedValueOnce(new Error('network down'));
    answers.sign_in_alerts = () => {
      throw new Error('socket closed');
    };
    const answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.factors).toEqual({ state: 'failed' });
    expect(answer.signInAlerts).toEqual({ state: 'failed' });
    expect(answer.passkeys.state).toBe('ok');
  });

  it('no service client: every block failed, nothing thrown', async () => {
    h.createAdmin.mockImplementation(() => {
      throw new Error('not configured');
    });
    const answer = await blocks();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.factors).toEqual({ state: 'failed' });
    expect(answer.recoveryCodes).toEqual({ state: 'failed' });
  });
});
