import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * One organization's security details (S5-R2a, T1): the two reads, the
 * lookup (findSecurityDetailsOrganization) and the blocks
 * (readOrganizationSecurityBlocks). Each asks the gate first, and a refusal
 * reads nothing; neither writes anything; the API keys' columns (never
 * key_hash), the caps and the blocks failing alone. The gate here is a stub
 * that answers yes or no; security-details.real-gate.test.ts runs both
 * through the REAL checkPlatformConsoleRead(). The viewed_org row between
 * them is the section's (platform-security-details-section.test.tsx).
 * Made-up organizations and people only.
 */

type Answer = { data: unknown; error: unknown; count?: number };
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
  API_KEY_COLUMNS,
  findSecurityDetailsOrganization,
  keyPauseRecordOf,
  MFA_POLICY_CHANGED_EVENT,
  instantKey,
  openMfaRaise,
  mfaRaiseRecordOf,
  ORG_AUDIT_COLUMNS,
  ORG_KEY_PAUSE_READ_LIMIT,
  sameInstant,
  ORG_SIGN_IN_ALERT_COLUMNS,
  platformHoldOf,
  platformPauseOf,
  PLATFORM_RECORD_COLUMNS,
  readOrganizationSecurityBlocks,
} from './org-security';

const ORG = '0a000000-0000-4000-8000-000000000001';
const NOW = Date.parse('2026-11-29T12:00:00Z');
const KEY_A = '0a000000-0000-4000-8000-0000000000a1';
const KEY_B = '0a000000-0000-4000-8000-0000000000b2';
const KEY_C = '0a000000-0000-4000-8000-0000000000c3';

let queries: Query[] = [];
let answers: Record<string, (q: Query) => Answer> = {};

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
  };
}

const opsOf = (q: Query | undefined, name: string) =>
  (q?.ops ?? []).filter(([m]) => m === name).map(([, a]) => a);
const tableReads = (table: string) => queries.filter((q) => q.table === table);
const uuidN = (n: number) => `0b000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function rows<T>(n: number, make: (i: number) => T): T[] {
  return Array.from({ length: n }, (_, i) => make(i));
}

/** No query of any kind changed anything. */
function expectNoWrites() {
  for (const q of queries) {
    for (const [m] of q.ops) expect(['insert', 'update', 'delete', 'upsert']).not.toContain(m);
  }
}

function alert(createdAt: string, over: Record<string, unknown> = {}) {
  return {
    new_device: true,
    new_country: false,
    client: 'web',
    device_family: 'Chrome on macOS',
    country: 'US',
    city: null,
    status: 'open',
    resolved_at: null,
    created_at: createdAt,
    member: { full_name: 'Riley Example', email: 'riley@example.test' },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  queries = [];
  h.gate.mockResolvedValue({ ok: true });
  h.createAdmin.mockImplementation(() => fakeAdmin());
  answers = {
    organizations: () => ({
      data: { id: ORG, name: 'Example Learning Co', mfa_policy: 'optional' },
      error: null,
    }),
    api_keys: () => ({
      data: [
        {
          id: KEY_A,
          name: 'Warehouse sync',
          key_prefix: 'sk_live_00000000',
          scopes: ['inventory:read'],
          created_at: '2026-11-01T10:00:00Z',
          last_used_at: '2026-11-28T10:00:00Z',
          expires_at: null,
          revoked_at: null,
        },
        {
          id: KEY_B,
          name: 'Old export',
          key_prefix: 'sk_live_11111111',
          scopes: ['orders:read'],
          created_at: '2026-10-01T10:00:00Z',
          last_used_at: null,
          expires_at: null,
          revoked_at: '2026-10-05T10:00:00Z',
        },
        {
          id: KEY_C,
          name: 'Paused',
          key_prefix: 'sk_live_22222222',
          scopes: [],
          created_at: '2026-09-01T10:00:00Z',
          last_used_at: null,
          expires_at: '2026-11-29T11:00:00Z',
          revoked_at: null,
        },
      ],
      error: null,
    }),
    audit_logs: () => ({
      data: [
        {
          event: 'api_key.created',
          created_at: '2026-11-01T10:00:00Z',
          ip: '203.0.113.7',
          user_id: uuidN(1),
          deleted_users: null,
          entity_type: 'api_key',
          actor: { full_name: 'Riley Example', email: 'riley@example.test' },
        },
        {
          event: 'stock.adjusted',
          created_at: '2026-10-31T10:00:00Z',
          ip: null,
          user_id: null,
          deleted_users: { user_id: '2026-11-02T10:00:00Z' },
          entity_type: null,
          actor: null,
        },
      ],
      error: null,
    }),
    organization_members: () => ({
      data: [{ user_id: uuidN(1) }, { user_id: uuidN(2) }],
      error: null,
    }),
    sign_in_alerts: () => ({ data: [alert('2026-11-28T09:00:00Z')], error: null }),
  };
});

const find = () => findSecurityDetailsOrganization({ organizationId: ORG });
const read = () => readOrganizationSecurityBlocks({ organizationId: ORG }, NOW);

describe('findSecurityDetailsOrganization: the organization', () => {
  it('the gate first: a refusal answers refused and the service client is never made', async () => {
    h.gate.mockResolvedValue({ ok: false });
    await expect(find()).resolves.toEqual({ state: 'refused' });
    expect(h.gate).toHaveBeenCalledTimes(1);
    expect(h.createAdmin).not.toHaveBeenCalled();
    expect(queries).toEqual([]);
  });

  it('an id that is not a uuid is not found, and nothing is read', async () => {
    await expect(findSecurityDetailsOrganization({ organizationId: 'nope' })).resolves.toEqual({
      state: 'not_found',
    });
    expect(h.createAdmin).not.toHaveBeenCalled();
  });

  it('found: its id and name, from its row only, and nothing written', async () => {
    await expect(find()).resolves.toEqual({
      state: 'found',
      organization: { id: ORG, name: 'Example Learning Co' },
    });
    expect(queries.map((q) => q.table)).toEqual(['organizations']);
    expect(opsOf(queries[0], 'eq')).toEqual([['id', ORG]]);
    expectNoWrites();
  });

  it('an organization that is not there: not found, and no block read', async () => {
    answers.organizations = () => ({ data: null, error: null });
    await expect(find()).resolves.toEqual({ state: 'not_found' });
    expect(queries.map((q) => q.table)).toEqual(['organizations']);
  });

  it('an organization that cannot be checked: failed, reported once', async () => {
    answers.organizations = () => ({ data: null, error: { code: '57014' } });
    await expect(find()).resolves.toEqual({ state: 'failed' });
    expect(h.report).toHaveBeenCalledTimes(1);
  });
});

describe('readOrganizationSecurityBlocks: the blocks', () => {
  it('the gate first: a refusal answers refused, the service client is never made, nothing is read', async () => {
    h.gate.mockResolvedValue({ ok: false });
    await expect(read()).resolves.toEqual({ state: 'refused' });
    expect(h.gate).toHaveBeenCalledTimes(1);
    expect(h.createAdmin).not.toHaveBeenCalled();
    expect(queries).toEqual([]);
  });

  it('an id that is not a uuid reads nothing', async () => {
    await expect(readOrganizationSecurityBlocks({ organizationId: 'nope' }, NOW)).resolves.toEqual({
      state: 'refused',
    });
    expect(h.createAdmin).not.toHaveBeenCalled();
  });

  it('reads the blocks; the organization row again only for its authenticator rule', async () => {
    const answer = await read();
    expect(answer.state).toBe('blocks');
    const orgReads = tableReads('organizations');
    expect(orgReads).toHaveLength(1);
    expect(opsOf(orgReads[0], 'select')).toEqual([['mfa_policy']]);
    expect(opsOf(orgReads[0], 'eq')).toEqual([['id', ORG]]);
    expect(new Set(queries.map((q) => q.table))).toEqual(
      new Set([
        'api_keys',
        'audit_logs',
        'organization_members',
        'sign_in_alerts',
        'organizations',
        'platform_admin_audit',
      ]),
    );
  });

  it('API keys: the named columns, never key_hash, newest first; the status from revoked and expiry', async () => {
    expect(API_KEY_COLUMNS).not.toContain('key_hash');
    expect(API_KEY_COLUMNS).not.toContain('*');
    expect(API_KEY_COLUMNS.split(',').map((c) => c.trim())).toEqual([
      'id',
      'name',
      'key_prefix',
      'scopes',
      'created_at',
      'last_used_at',
      'expires_at',
      'revoked_at',
      'platform_paused_at',
      'platform_paused_until',
      'platform_paused_by',
    ]);
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    const keys = tableReads('api_keys');
    expect(keys).toHaveLength(1);
    const selects = opsOf(keys[0], 'select');
    expect(selects).toEqual([[API_KEY_COLUMNS]]);
    expect(JSON.stringify(selects)).not.toContain('key_hash');
    expect(opsOf(keys[0], 'eq')).toEqual([['organization_id', ORG]]);
    expect(opsOf(keys[0], 'order')[0]).toEqual(['created_at', { ascending: false }]);
    expect(answer.apiKeys).toEqual({
      state: 'ok',
      rows: [
        {
          id: KEY_A,
          name: 'Warehouse sync',
          keyPrefix: 'sk_live_00000000',
          scopes: ['inventory:read'],
          createdAt: '2026-11-01T10:00:00Z',
          lastUsedAt: '2026-11-28T10:00:00Z',
          expiresAt: null,
          status: 'active',
          platformHold: null,
          platformPause: null,
        },
        {
          id: KEY_B,
          name: 'Old export',
          keyPrefix: 'sk_live_11111111',
          scopes: ['orders:read'],
          createdAt: '2026-10-01T10:00:00Z',
          lastUsedAt: null,
          expiresAt: null,
          status: 'revoked',
          platformHold: null,
          platformPause: null,
        },
        {
          // An expiry in the past with no pause of the platform's: expired.
          id: KEY_C,
          name: 'Paused',
          keyPrefix: 'sk_live_22222222',
          scopes: [],
          createdAt: '2026-09-01T10:00:00Z',
          lastUsedAt: null,
          expiresAt: '2026-11-29T11:00:00Z',
          status: 'expired',
          platformHold: null,
          platformPause: null,
        },
      ],
      capped: false,
      pauseRecords: 'read',
    });
  });

  it('a key_hash the database would add is never carried into the answer', async () => {
    const before = answers.api_keys!;
    answers.api_keys = (q) => {
      const a = before(q);
      return {
        ...a,
        data: (a.data as Array<Record<string, unknown>>).map((r) => ({
          ...r,
          key_hash: 'f'.repeat(64),
        })),
      };
    };
    const answer = await read();
    expect(JSON.stringify(answer)).not.toContain('f'.repeat(64));
    expect(JSON.stringify(answer)).not.toContain('key_hash');
  });

  it('audit: the newest 50, the entity type from the metadata (not the metadata), System and Deleted user told apart', async () => {
    expect(ORG_AUDIT_COLUMNS).toContain('entity_type:metadata->>entity_type');
    expect(ORG_AUDIT_COLUMNS.split(',').map((c) => c.trim())).not.toContain('metadata');
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    const audit = tableReads('audit_logs')[0];
    expect(opsOf(audit, 'select')).toEqual([[ORG_AUDIT_COLUMNS]]);
    expect(opsOf(audit, 'eq')).toEqual([['organization_id', ORG]]);
    expect(opsOf(audit, 'order')[0]).toEqual(['created_at', { ascending: false }]);
    expect(opsOf(audit, 'limit')).toEqual([[51]]);
    expect(answer.audit).toEqual({
      state: 'ok',
      rows: [
        {
          event: 'api_key.created',
          createdAt: '2026-11-01T10:00:00Z',
          actorName: 'Riley Example',
          actorEmail: 'riley@example.test',
          actorDeleted: false,
          entityType: 'api_key',
          ip: '203.0.113.7',
        },
        {
          event: 'stock.adjusted',
          createdAt: '2026-10-31T10:00:00Z',
          actorName: null,
          actorEmail: null,
          actorDeleted: true,
          entityType: null,
          ip: null,
        },
      ],
      capped: false,
    });
  });

  it("sign-in alerts: the organization's accepted members (not act-as seats), last 90 days, the organization's device words, no session id", async () => {
    for (const column of ['session_id', 'device_hash', 'device_label', '*']) {
      expect(ORG_SIGN_IN_ALERT_COLUMNS).not.toContain(column);
    }
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    const members = tableReads('organization_members')[0];
    expect(opsOf(members, 'select')).toEqual([['user_id', { count: 'exact' }]]);
    expect(opsOf(members, 'eq')).toEqual([['organization_id', ORG]]);
    expect(opsOf(members, 'not')).toEqual([['accepted_at', 'is', null]]);
    expect(opsOf(members, 'is')).toEqual([['impersonation_expires_at', null]]);
    expect(opsOf(members, 'limit')).toEqual([[1000]]);
    // Newest members first, with an id tiebreak.
    expect(opsOf(members, 'order')).toEqual([
      ['accepted_at', { ascending: false }],
      ['user_id', { ascending: false }],
    ]);
    const alerts = tableReads('sign_in_alerts')[0];
    expect(opsOf(alerts, 'select')).toEqual([[ORG_SIGN_IN_ALERT_COLUMNS]]);
    expect(opsOf(alerts, 'in')).toEqual([['user_id', [uuidN(1), uuidN(2)]]]);
    expect(opsOf(alerts, 'gte')).toEqual([['created_at', '2026-08-31T12:00:00.000Z']]);
    expect(answer.signInAlerts).toEqual({
      state: 'ok',
      rows: [
        {
          memberName: 'Riley Example',
          memberEmail: 'riley@example.test',
          newDevice: true,
          newCountry: false,
          client: 'web',
          deviceFamily: 'Chrome on macOS',
          country: 'US',
          city: null,
          status: 'open',
          resolvedAt: null,
          createdAt: '2026-11-28T09:00:00Z',
        },
      ],
      capped: false,
      membersCapped: false,
    });
  });

  it('an organization with no members reads no alerts', async () => {
    answers.organization_members = () => ({ data: [], error: null });
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.signInAlerts).toEqual({
      state: 'ok',
      rows: [],
      capped: false,
      membersCapped: false,
    });
    expect(tableReads('sign_in_alerts')).toEqual([]);
  });

  it('alerts of many members: batches of 100 accounts, merged newest first, cut to 100', async () => {
    answers.organization_members = () => ({
      data: rows(250, (i) => ({ user_id: uuidN(i + 1) })),
      error: null,
    });
    // Each batch answers 101 alerts; the batches interleave in time.
    let batchNo = 0;
    answers.sign_in_alerts = () => {
      const b = batchNo++;
      return {
        data: rows(101, (i) => alert(new Date(NOW - (i * 3 + b) * 60_000).toISOString())),
        error: null,
      };
    };
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    const batches = tableReads('sign_in_alerts').map(
      (q) => (opsOf(q, 'in')[0]?.[1] as string[]).length,
    );
    expect(batches).toEqual([100, 100, 50]);
    if (answer.signInAlerts.state !== 'ok') throw new Error('failed');
    expect(answer.signInAlerts.rows).toHaveLength(100);
    expect(answer.signInAlerts.capped).toBe(true);
    const times = answer.signInAlerts.rows.map((r) => Date.parse(r.createdAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(times[0]).toBe(NOW);
  });

  it('past a thousand members: the flag is set, and only the first page (newest first) is read', async () => {
    answers.organization_members = () => ({
      data: rows(1000, (i) => ({ user_id: uuidN(i + 1) })),
      count: 1001,
      error: null,
    });
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.signInAlerts.state === 'ok' && answer.signInAlerts.membersCapped).toBe(true);
    expect(tableReads('sign_in_alerts')).toHaveLength(10);
  });

  it('exactly a thousand members: the flag is not set', async () => {
    answers.organization_members = () => ({
      data: rows(1000, (i) => ({ user_id: uuidN(i + 1) })),
      count: 1000,
      error: null,
    });
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.signInAlerts.state === 'ok' && answer.signInAlerts.membersCapped).toBe(false);
  });

  it('caps hold: 100 keys and 50 audit entries, each saying it was cut', async () => {
    answers.api_keys = () => ({
      data: rows(101, (i) => ({
        name: `Key ${i}`,
        key_prefix: 'sk_live_00000000',
        scopes: [],
        created_at: null,
        last_used_at: null,
        expires_at: null,
        revoked_at: null,
      })),
      error: null,
    });
    answers.audit_logs = () => ({
      data: rows(51, (i) => ({
        event: 'item.updated',
        created_at: new Date(NOW - i * 1000).toISOString(),
        ip: null,
        user_id: null,
        deleted_users: null,
        entity_type: null,
        actor: null,
      })),
      error: null,
    });
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.apiKeys.state === 'ok' && answer.apiKeys.rows.length).toBe(100);
    expect(answer.apiKeys.state === 'ok' && answer.apiKeys.capped).toBe(true);
    expect(answer.audit.state === 'ok' && answer.audit.rows.length).toBe(50);
    expect(answer.audit.state === 'ok' && answer.audit.capped).toBe(true);
    expect(opsOf(tableReads('api_keys')[0], 'limit')).toEqual([[101]]);
  });

  it('a block that fails fails alone, reported once; the others still answer', async () => {
    answers.audit_logs = () => ({ data: null, error: { code: '57014' } });
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.audit).toEqual({ state: 'failed' });
    expect(answer.apiKeys.state).toBe('ok');
    expect(answer.signInAlerts.state).toBe('ok');
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report.mock.calls[0]?.[1]).toMatchObject({
      tag: 'platform.security-details',
      extra: { view: 'organization', block: 'audit', code: '57014' },
    });
  });

  it('one batch of alerts failing fails the alerts block (never half a list), and nothing else', async () => {
    answers.organization_members = () => ({
      data: rows(150, (i) => ({ user_id: uuidN(i + 1) })),
      error: null,
    });
    let n = 0;
    answers.sign_in_alerts = () =>
      n++ === 1 ? { data: null, error: { code: '08006' } } : { data: [], error: null };
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.signInAlerts).toEqual({ state: 'failed' });
    expect(answer.apiKeys.state).toBe('ok');
    expect(answer.audit.state).toBe('ok');
  });

  it('every block throwing still answers (nothing throws the page)', async () => {
    for (const table of ['api_keys', 'audit_logs', 'organization_members']) {
      answers[table] = () => {
        throw new Error('socket closed');
      };
    }
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.apiKeys).toEqual({ state: 'failed' });
    expect(answer.audit).toEqual({ state: 'failed' });
    expect(answer.signInAlerts).toEqual({ state: 'failed' });
    // The rule's own reads answered, so it still shows.
    expect(answer.authenticatorRule.state).toBe('ok');
    expect(h.report).toHaveBeenCalledTimes(3);
  });

  it('writes nothing: no query inserts, updates, deletes or upserts', async () => {
    await read();
    await find();
    expect(queries.length).toBeGreaterThan(0);
    expectNoWrites();
  });
});

// ── The platform's key pauses (T4) and rule raises (T6) on the view ────────

function pauseRow(
  keyId: string,
  at: string,
  previous: string | null,
  over: Record<string, unknown> = {},
) {
  return {
    action: 'api_key_paused',
    created_at: at,
    detail: {
      key_id: keyId,
      prefix: 'sk_live_00000000',
      previous_expires_at: previous,
      paused_at: at,
      ...over,
    },
  };
}
function releaseRow(keyId: string, at: string, over: Record<string, unknown> = {}) {
  return {
    action: 'api_key_released',
    created_at: at,
    detail: { key_id: keyId, prefix: 'sk_live_00000000', by: 'admin', ...over },
  };
}
const PRESS_A = '0d000000-0000-4000-8000-00000000000a';
const PRESS_B = '0d000000-0000-4000-8000-00000000000b';

function raiseRow(at: string, previous: unknown, over: Record<string, unknown> = {}) {
  return {
    action: 'org_mfa_required',
    created_at: at,
    detail: { previous_policy: previous, press_id: PRESS_A, ...over },
  };
}
function restoreRow(at: string, over: Record<string, unknown> = {}) {
  return {
    action: 'org_mfa_requirement_restored',
    created_at: at,
    detail: { restored_policy: 'optional', press_id: PRESS_A, ...over },
  };
}
const keyRecords = (...rs: Array<Record<string, unknown>>) =>
  rs.map(keyPauseRecordOf).filter((r): r is NonNullable<typeof r> => r !== null);
const raiseRecords = (...rs: Array<Record<string, unknown>>) =>
  rs.map(mfaRaiseRecordOf).filter((r): r is NonNullable<typeof r> => r !== null);

const T1 = '2026-11-29T09:00:00.000Z';
const T2 = '2026-11-29T10:00:00.000Z';
const T3 = '2026-11-29T11:00:00.000Z';

/** Which platform_admin_audit read a query is: the key pauses' or the rule's. */
const isKeyPauseRead = (q: Query) =>
  opsOf(q, 'eq').some(([c, v]) => c === 'action' && v === 'api_key_paused');
const isRuleRaiseRead = (q: Query) =>
  ((opsOf(q, 'in')[0]?.[1] as string[] | undefined) ?? []).includes('org_mfa_required');
/** The rule's later-change read of audit_logs (the audit block selects its own columns). */
const isLaterChangeRead = (q: Query) =>
  String(opsOf(q, 'select')[0]?.[0]).startsWith('created_at,');

describe('the pairing of pause and release records (T4)', () => {
  it('a record is read only when it names one key by its id; the id lowercased; an unknown outcome kept', () => {
    expect(keyPauseRecordOf({ action: 'api_key_paused', created_at: T1, detail: {} })).toBeNull();
    expect(keyPauseRecordOf(pauseRow('not-a-uuid', T1, null))).toBeNull();
    expect(
      keyPauseRecordOf({ ...pauseRow(KEY_A, T1, null), action: 'api_key_revoked_by_platform' }),
    ).toBeNull();
    expect(keyPauseRecordOf({ ...pauseRow(KEY_A, T1, null), detail: 'x' })).toBeNull();
    expect(
      keyPauseRecordOf(pauseRow(KEY_A.toUpperCase(), T1, null, { outcome: 'unknown' })),
    ).toEqual({
      action: 'api_key_paused',
      at: T1,
      keyId: KEY_A,
      unknown: true,
      previousExpiresAt: null,
      pausedAt: T1,
    });
    // A pause whose record holds no readable expiry: nothing to put back.
    const { previous_expires_at: _, ...noExpiry } = pauseRow(KEY_A, T1, null).detail;
    expect(
      keyPauseRecordOf({ action: 'api_key_paused', created_at: T1, detail: noExpiry })
        ?.previousExpiresAt,
    ).toBe(undefined);
    expect(keyPauseRecordOf(pauseRow(KEY_A, T1, 'not a time'))?.previousExpiresAt).toBe(undefined);
  });

  it('a pause record carries its exact time; one without a readable paused_at has none', () => {
    expect(keyPauseRecordOf(pauseRow(KEY_A, T1, null))?.pausedAt).toBe(T1);
    expect(keyPauseRecordOf(pauseRow(KEY_A, T1, null, { paused_at: 'soon' }))?.pausedAt).toBe(
      undefined,
    );
    expect(keyPauseRecordOf(releaseRow(KEY_A, T2, { paused_at: T1 }))?.pausedAt).toBe(T1);
  });
});

describe('instants are compared exactly, not as text (T4)', () => {
  it('one stored time written the database way equals the one the server wrote', () => {
    expect(sameInstant('2026-11-29T11:30:00.123Z', '2026-11-29T11:30:00.123+00:00')).toBe(true);
    expect(sameInstant('2026-11-29T11:30:00.123Z', '2026-11-29T11:30:00.123000+00:00')).toBe(true);
    expect(sameInstant('2026-11-29T11:30:00.000Z', '2026-11-29T11:30:00+00:00')).toBe(true);
    expect(sameInstant('2026-11-29T11:30:00.123Z', '2026-11-29 11:30:00.123+00')).toBe(true);
    expect(sameInstant('2026-11-29T11:30:00.123Z', '2026-11-29T12:30:00.123+01:00')).toBe(true);
  });
  it('a millisecond or a microsecond apart is not the same instant; a non-time never is', () => {
    expect(sameInstant('2026-11-29T11:30:00.123Z', '2026-11-29T11:30:00.124Z')).toBe(false);
    expect(sameInstant('2026-11-29T11:30:00.123Z', '2026-11-29T11:30:00.123001+00:00')).toBe(false);
    expect(sameInstant('soon', 'soon')).toBe(false);
    expect(instantKey(null)).toBeNull();
    expect(instantKey('2026-11-29')).toBeNull();
  });
});

describe('platformPauseOf: the key is paused by the platform only while it holds the pause (T4)', () => {
  const PAUSED = '2026-11-29T11:30:00.123Z';
  const KEY = { expires_at: '2026-11-29T11:30:00.123+00:00', revoked_at: null };
  const paused = (over: Record<string, unknown> = {}, prev: string | null = null) =>
    pauseRow(KEY_A, '2026-11-29T11:30:00.100Z', prev, { paused_at: PAUSED, ...over });
  const pair = (...rs: Array<Record<string, unknown>>) => platformPauseOf(KEY, keyRecords(...rs));

  it("its expiry is exactly the record's paused_at (the database's way of writing it): paused, with what Release puts back", () => {
    expect(pair(paused({}, '2027-01-01T00:00:00.000Z'))).toEqual({
      since: PAUSED,
      pausedAt: PAUSED,
      previousExpiresAt: '2027-01-01T00:00:00.000Z',
    });
  });
  it('one millisecond off, in either direction, or no expiry: not paused', () => {
    const records = keyRecords(paused());
    for (const expires_at of [
      '2026-11-29T11:30:00.122+00:00',
      '2026-11-29T11:30:00.124+00:00',
      '2026-11-29T11:30:05.000+00:00',
      null,
    ]) {
      expect(platformPauseOf({ expires_at, revoked_at: null }, records)).toBeNull();
    }
  });
  it('revoked: not paused', () => {
    expect(
      platformPauseOf({ ...KEY, revoked_at: '2026-11-29T11:40:00Z' }, keyRecords(paused())),
    ).toBeNull();
  });
  it('release rows decide nothing: a release record that lands AFTER a newer pause does not hide the newer pause', () => {
    // Newest first: the late release (by admin, no paused_at), the newer pause, the older pause.
    const second = '2026-11-29T11:30:00.500Z';
    expect(
      platformPauseOf(
        { expires_at: second, revoked_at: null },
        keyRecords(
          releaseRow(KEY_A, T3),
          pauseRow(KEY_A, T2, '2027-03-01T00:00:00.000Z', { paused_at: second }),
          paused(),
        ),
      ),
    ).toMatchObject({ pausedAt: second, previousExpiresAt: '2027-03-01T00:00:00.000Z' });
  });
  it('two pauses in the same millisecond: the winning one still shows Release, whatever the loser wrote after it', () => {
    const winner = paused({}, '2027-01-01T00:00:00.000Z');
    const loser = pauseRow(KEY_A, '2026-11-29T11:30:00.200Z', null, { paused_at: PAUSED });
    const notApplied = releaseRow(KEY_A, T3, { by: 'pause_not_applied', paused_at: PAUSED });
    expect(pair(notApplied, loser, winner)).toMatchObject({ pausedAt: PAUSED });
    // Equal instants: the newest row that matches decides.
    expect(pair(notApplied, loser, winner)?.previousExpiresAt).toBe(null);
  });
  it('after a real release (the expiry restored) the key is not paused although its pause row has no closing row', () => {
    for (const expires_at of [null, '2027-01-01T00:00:00.000Z']) {
      expect(platformPauseOf({ expires_at, revoked_at: null }, keyRecords(paused()))).toBeNull();
    }
  });
  it('a release record, a pause that was not applied, or a release that got no answer: records only', () => {
    expect(pair(releaseRow(KEY_A, T3), paused())).not.toBeNull();
    expect(pair(releaseRow(KEY_A, T3, { outcome: 'unknown' }), paused())).not.toBeNull();
    expect(
      pair(releaseRow(KEY_A, T3, { by: 'pause_not_applied', paused_at: PAUSED }), paused()),
    ).not.toBeNull();
    expect(pair(releaseRow(KEY_A, T3))).toBeNull();
  });
  it('paused, released, paused again: the last pause counts', () => {
    const second = '2026-11-29T11:30:00.500Z';
    expect(
      platformPauseOf(
        { expires_at: second, revoked_at: null },
        keyRecords(
          pauseRow(KEY_A, T3, '2027-03-01T00:00:00.000Z', { paused_at: second }),
          releaseRow(KEY_A, T2),
          pauseRow(KEY_A, T1, null),
        ),
      ),
    ).toMatchObject({ pausedAt: second, previousExpiresAt: '2027-03-01T00:00:00.000Z' });
  });
  it('a pause that got no answer still counts (the key itself decides); one with no readable time or previous expiry never', () => {
    expect(pair(paused({ outcome: 'unknown' }))).not.toBeNull();
    expect(pair(paused({ paused_at: undefined }))).toBeNull();
    expect(pair(paused({ previous_expires_at: 'not a time' }))).toBeNull();
  });
});

describe("the key block's pause on the key row (T4, migration 0486)", () => {
  function withRows(over: Record<string, Record<string, unknown>>) {
    const before = answers.api_keys!;
    answers.api_keys = (q) => {
      const a = before(q);
      return {
        ...a,
        data: (a.data as Array<Record<string, unknown>>).map((r) =>
          over[r.id as string] ? { ...r, ...over[r.id as string] } : r,
        ),
      };
    };
  }

  it('platformHoldOf: since and until from the row; overdue only once the end has passed; a revoked key is revoked, not paused', () => {
    const at = '2026-11-29T11:00:00Z';
    expect(platformHoldOf({ platform_paused_at: null }, NOW)).toBeNull();
    expect(platformHoldOf({ platform_paused_at: at, platform_paused_until: null }, NOW)).toEqual({
      since: at,
      until: null,
      releaseOverdue: false,
    });
    expect(
      platformHoldOf(
        { platform_paused_at: at, platform_paused_until: '2026-11-29T12:00:01Z' },
        NOW,
      ),
    ).toEqual({ since: at, until: '2026-11-29T12:00:01Z', releaseOverdue: false });
    for (const until of ['2026-11-29T12:00:00Z', '2026-11-29T11:59:59Z']) {
      expect(
        platformHoldOf({ platform_paused_at: at, platform_paused_until: until }, NOW)
          ?.releaseOverdue,
      ).toBe(true);
    }
    expect(
      platformHoldOf({ platform_paused_at: at, revoked_at: '2026-11-29T11:30:00Z' }, NOW),
    ).toBeNull();
  });

  it('a key paused on its row is Paused with its pause (whatever its own expiry), is not a candidate for the earlier pairing, and its revoked twin is Revoked', async () => {
    withRows({
      [KEY_A]: {
        platform_paused_at: '2026-11-29T11:00:00Z',
        platform_paused_until: '2026-11-29T11:30:00Z',
        platform_paused_by: '0a000000-0000-4000-8000-0000000000ad',
      },
      [KEY_B]: { platform_paused_at: '2026-11-29T10:00:00Z' },
      // KEY_C's expiry passed; a pause on its row means no records are read for it.
      [KEY_C]: { platform_paused_at: '2026-11-29T10:30:00Z', platform_paused_until: null },
    });
    const answer = await read();
    if (answer.state !== 'blocks' || answer.apiKeys.state !== 'ok') throw new Error('not read');
    const [a, b, c] = answer.apiKeys.rows;
    expect(a).toMatchObject({
      status: 'paused',
      platformHold: {
        since: '2026-11-29T11:00:00Z',
        until: '2026-11-29T11:30:00Z',
        releaseOverdue: true,
      },
      platformPause: null,
    });
    expect(b).toMatchObject({ status: 'revoked', platformHold: null });
    expect(c).toMatchObject({
      status: 'paused',
      platformHold: { since: '2026-11-29T10:30:00Z', until: null, releaseOverdue: false },
    });
    // No key is a candidate for the earlier pairing: no pause record is read.
    expect(tableReads('platform_admin_audit').filter(isKeyPauseRead)).toEqual([]);
    expect(answer.apiKeys.pauseRecords).toBe('read');
    // The view never names who paused it on the row.
    expect(JSON.stringify(answer.apiKeys)).not.toContain('0a000000-0000-4000-8000-0000000000ad');
  });
});

describe("the key block's pauses made the earlier way (T4)", () => {
  /** The trail answers the ONE read for the candidate keys with their pause rows, newest first, cut at the limit. */
  const forKey =
    (records: Array<Record<string, unknown>>) =>
    (q: Query): Answer => {
      if (!isKeyPauseRead(q)) return { data: [], error: null };
      const wanted = opsOf(q, 'in').find(([c]) => c === 'detail->>key_id')?.[1] as
        string[] | undefined;
      const mine = records
        .filter((r) => r.action === 'api_key_paused')
        .filter((r) => wanted?.includes((r.detail as { key_id?: string }).key_id ?? ''))
        .sort((x, y) => Date.parse(String(y.created_at)) - Date.parse(String(x.created_at)));
      const limit = (opsOf(q, 'limit')[0]?.[0] as number | undefined) ?? mine.length;
      return { data: mine.slice(0, limit), error: null };
    };
  function withPausedKeyA(
    records: Array<Record<string, unknown>>,
    keyA: Record<string, unknown> = {},
  ) {
    const before = answers.api_keys!;
    answers.api_keys = (q) => {
      const a = before(q);
      return {
        ...a,
        data: (a.data as Array<Record<string, unknown>>).map((r) =>
          r.id === KEY_A ? { ...r, ...keyA } : r,
        ),
      };
    };
    answers.platform_admin_audit = forKey(records);
  }
  const PAUSED = '2026-11-29T11:30:00.123Z';

  it('ONE read of pause rows, only for the keys that could be paused (expiry set and passed, not revoked): the named columns, those keys, newest first, capped', async () => {
    expect(PLATFORM_RECORD_COLUMNS).toBe('action, created_at, detail');
    await read();
    const reads = tableReads('platform_admin_audit').filter(isKeyPauseRead);
    // KEY_A has no expiry, KEY_B is revoked: only KEY_C (expiry passed) is a candidate.
    expect(reads).toHaveLength(1);
    expect(opsOf(reads[0], 'select')).toEqual([[PLATFORM_RECORD_COLUMNS]]);
    expect(opsOf(reads[0], 'eq')).toEqual([
      ['target_organization_id', ORG],
      ['action', 'api_key_paused'],
    ]);
    expect(opsOf(reads[0], 'in')).toEqual([['detail->>key_id', [KEY_C]]]);
    expect(opsOf(reads[0], 'order')).toEqual([['created_at', { ascending: false }]]);
    expect(opsOf(reads[0], 'limit')).toEqual([[21]]);
    expect(ORG_KEY_PAUSE_READ_LIMIT).toBe(100);
  });

  it('several candidate keys are still ONE read, its cap 20 rows for each of them', async () => {
    const dated = (id: string, n: number) => ({
      id,
      name: `Key ${n}`,
      key_prefix: `sk_live_${n}`,
      scopes: [],
      created_at: '2026-10-01T10:00:00Z',
      expires_at: '2026-11-29T11:00:00Z',
      revoked_at: null,
    });
    answers.api_keys = () => ({
      data: [dated(KEY_A, 1), dated(KEY_B, 2), dated(KEY_C, 3)],
      error: null,
    });
    await read();
    const reads = tableReads('platform_admin_audit').filter(isKeyPauseRead);
    expect(reads).toHaveLength(1);
    expect(opsOf(reads[0], 'in')).toEqual([['detail->>key_id', [KEY_A, KEY_B, KEY_C]]]);
    expect(opsOf(reads[0], 'limit')).toEqual([[61]]);
  });

  it('no candidate key: no read of the trail at all', async () => {
    answers.api_keys = () => ({
      data: [
        {
          id: KEY_A,
          name: 'A',
          key_prefix: 'sk_live_1',
          created_at: '2026-10-01T10:00:00Z',
          expires_at: null,
          revoked_at: null,
        },
      ],
      error: null,
    });
    await read();
    expect(tableReads('platform_admin_audit').filter(isKeyPauseRead)).toEqual([]);
  });

  it('a key the platform paused: Paused, since the pause took effect, with what Release puts back', async () => {
    withPausedKeyA([pauseRow(KEY_A, '2026-11-29T11:30:00.100Z', null, { paused_at: PAUSED })], {
      expires_at: '2026-11-29T11:30:00.123+00:00',
    });
    const answer = await read();
    if (answer.state !== 'blocks' || answer.apiKeys.state !== 'ok') throw new Error('not read');
    expect(answer.apiKeys.rows[0]).toMatchObject({
      id: KEY_A,
      status: 'paused',
      platformPause: { since: PAUSED, pausedAt: PAUSED, previousExpiresAt: null },
    });
    expect(answer.apiKeys.rows.filter((r) => r.platformPause !== null)).toHaveLength(1);
    expect(answer.apiKeys.pauseRecords).toBe('read');
  });

  it('a key whose expiry is one millisecond off its pause is Expired, with no Release', async () => {
    withPausedKeyA([pauseRow(KEY_A, '2026-11-29T11:30:00.100Z', null, { paused_at: PAUSED })], {
      expires_at: '2026-11-29T11:30:00.124+00:00',
    });
    const answer = await read();
    if (answer.state !== 'blocks' || answer.apiKeys.state !== 'ok') throw new Error('not read');
    expect(answer.apiKeys.rows[0]).toMatchObject({ status: 'expired', platformPause: null });
  });

  it('a pause buried under hundreds of records of OTHER keys still shows Release (no window over the whole trail)', async () => {
    const others = rows(450, (i) =>
      i % 2 === 0
        ? releaseRow(uuidN(900 + i), new Date(NOW - i * 1000).toISOString())
        : pauseRow(uuidN(900 + i), new Date(NOW - i * 1000).toISOString(), null),
    );
    withPausedKeyA(
      [pauseRow(KEY_A, '2026-10-01T00:00:00.100Z', null, { paused_at: PAUSED }), ...others],
      { expires_at: PAUSED },
    );
    const answer = await read();
    if (answer.state !== 'blocks' || answer.apiKeys.state !== 'ok') throw new Error('not read');
    expect(answer.apiKeys.rows[0]).toMatchObject({ status: 'paused' });
    expect(answer.apiKeys.rows[0]?.pauseUnread).toBeUndefined();
    expect(answer.apiKeys.pauseRecords).toBe('read');
  });

  it('a key with more pause rows than are read and none holding its expiry says so on its row; one whose pause is among them does not', async () => {
    const many = rows(25, (i) =>
      pauseRow(KEY_A, new Date(NOW - 60_000 * (i + 1)).toISOString(), null, {
        paused_at: new Date(NOW - 7_200_000 - 1000 * i).toISOString(),
      }),
    );
    withPausedKeyA(many, { expires_at: PAUSED });
    let answer = await read();
    if (answer.state !== 'blocks' || answer.apiKeys.state !== 'ok') throw new Error('not read');
    expect(answer.apiKeys.rows[0]).toMatchObject({ status: 'expired', pauseUnread: true });
    expect(answer.apiKeys.pauseRecords).toBe('capped');

    withPausedKeyA(
      [pauseRow(KEY_A, new Date(NOW - 5000).toISOString(), null, { paused_at: PAUSED }), ...many],
      { expires_at: PAUSED },
    );
    answer = await read();
    if (answer.state !== 'blocks' || answer.apiKeys.state !== 'ok') throw new Error('not read');
    expect(answer.apiKeys.rows[0]).toMatchObject({ status: 'paused' });
    expect(answer.apiKeys.rows[0]?.pauseUnread).toBeUndefined();
  });

  it('the one read reaching its cap: a candidate with no pause among the rows read says so', async () => {
    const cap = 20; // one candidate (KEY_C): the cap is 20 rows
    const flood = rows(cap + 5, (i) =>
      pauseRow(KEY_C, new Date(NOW - 60_000 * (i + 1)).toISOString(), null, {
        paused_at: new Date(NOW - 7_200_000 - 1000 * i).toISOString(),
      }),
    );
    answers.platform_admin_audit = forKey(flood);
    const answer = await read();
    if (answer.state !== 'blocks' || answer.apiKeys.state !== 'ok') throw new Error('not read');
    expect(answer.apiKeys.pauseRecords).toBe('capped');
    expect(answer.apiKeys.rows.find((r) => r.id === KEY_C)).toMatchObject({ pauseUnread: true });
  });

  it('revoked after the pause: Revoked, no Release; its expiry moved by the organization: no Release', async () => {
    withPausedKeyA([pauseRow(KEY_A, '2026-11-29T11:30:00.100Z', null, { paused_at: PAUSED })], {
      expires_at: PAUSED,
      revoked_at: '2026-11-29T11:45:00.000Z',
    });
    let answer = await read();
    if (answer.state !== 'blocks' || answer.apiKeys.state !== 'ok') throw new Error('not read');
    expect(answer.apiKeys.rows[0]).toMatchObject({ status: 'revoked', platformPause: null });

    queries = [];
    answers.api_keys = () => ({
      data: [
        {
          id: KEY_A,
          name: 'Warehouse sync',
          key_prefix: 'sk_live_00000000',
          expires_at: '2027-06-01T00:00:00Z',
          revoked_at: null,
        },
      ],
      error: null,
    });
    answer = await read();
    if (answer.state !== 'blocks' || answer.apiKeys.state !== 'ok') throw new Error('not read');
    expect(answer.apiKeys.rows[0]).toMatchObject({ status: 'active', platformPause: null });
  });

  it('the records cannot be read: the keys still show, none offered Release, the row says so, reported once by its code', async () => {
    answers.api_keys = () => ({
      data: [
        {
          id: KEY_A,
          name: 'Warehouse sync',
          key_prefix: 'sk_live_00000000',
          expires_at: '2026-11-29T11:30:00Z',
          revoked_at: null,
        },
      ],
      error: null,
    });
    answers.platform_admin_audit = (q) =>
      isKeyPauseRead(q) ? { data: null, error: { code: '57014' } } : { data: [], error: null };
    const answer = await read();
    if (answer.state !== 'blocks' || answer.apiKeys.state !== 'ok') throw new Error('not read');
    expect(answer.apiKeys.pauseRecords).toBe('failed');
    expect(answer.apiKeys.rows).toHaveLength(1);
    expect(answer.apiKeys.rows[0]).toMatchObject({
      status: 'expired',
      platformPause: null,
      pauseUnread: true,
    });
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report.mock.calls[0]?.[1]).toMatchObject({
      extra: { view: 'organization', block: 'api_key_pauses', code: '57014' },
    });
  });

  it('the pause records never carry the hash out, even if a record held one', async () => {
    withPausedKeyA(
      [pauseRow(KEY_A, '2026-11-29T11:30:01.000Z', null, { key_hash: 'e'.repeat(64) })],
      { expires_at: '2026-11-29T11:30:01.000Z' },
    );
    const answer = await read();
    expect(
      answer.state === 'blocks' && answer.apiKeys.state === 'ok' && answer.apiKeys.rows[0]?.status,
    ).toBe('paused');
    expect(JSON.stringify(answer)).not.toContain('e'.repeat(64));
    expect(JSON.stringify(answer)).not.toContain('key_hash');
  });
});

describe('the pairing of raise and restore records (T6)', () => {
  it('raised: open since the record, with the rule before it', () => {
    expect(openMfaRaise(raiseRecords(raiseRow(T1, 'admins_required')))).toEqual({
      since: T1,
      previousPolicy: 'admins_required',
      pressId: PRESS_A,
    });
  });
  it('raised then restored: none; raised, restored, raised again: the last raise', () => {
    expect(openMfaRaise(raiseRecords(restoreRow(T2), raiseRow(T1, 'optional')))).toBeNull();
    expect(
      openMfaRaise(
        raiseRecords(
          raiseRow(T3, 'admins_required', { press_id: PRESS_B }),
          restoreRow(T2),
          raiseRow(T1, 'optional'),
        ),
      ),
    ).toEqual({
      since: T3,
      previousPolicy: 'admins_required',
      pressId: PRESS_B,
    });
  });
  it('a restore that got no answer is passed over; a raise with no readable rule before it is not offered', () => {
    expect(
      openMfaRaise(raiseRecords(restoreRow(T2, { outcome: 'unknown' }), raiseRow(T1, 'optional'))),
    ).toEqual({
      since: T1,
      previousPolicy: 'optional',
      pressId: PRESS_A,
    });
    expect(openMfaRaise(raiseRecords(raiseRow(T1, 'nonsense')))).toBeNull();
    expect(openMfaRaise([])).toBeNull();
  });
  it('a restore closes only the raise whose press_id it names: a not-applied or late restore never hides another raise', () => {
    // Two Require presses at once: A applied, B did not and wrote its own closing row, later than A's raise.
    const applied = raiseRow(T1, 'admins_required', { press_id: PRESS_A });
    const loser = raiseRow(T2, 'admins_required', { press_id: PRESS_B });
    const loserClosed = restoreRow(T3, { by: 'not_applied', press_id: PRESS_B });
    expect(openMfaRaise(raiseRecords(loserClosed, loser, applied))).toEqual({
      since: T1,
      previousPolicy: 'admins_required',
      pressId: PRESS_A,
    });
    // A Restore of the first raise whose record lands after a newer raise: the newer one stays open.
    const newer = raiseRow(T2, 'optional', { press_id: PRESS_B });
    const lateRestoreOfA = restoreRow(T3, { press_id: PRESS_A });
    expect(openMfaRaise(raiseRecords(lateRestoreOfA, newer, applied))).toMatchObject({
      pressId: PRESS_B,
      previousPolicy: 'optional',
    });
  });
  it('a raise row without a press_id is not open, and a restore without one closes nothing', () => {
    const { press_id: _a, ...noId } = raiseRow(T1, 'optional').detail;
    const legacy = { action: 'org_mfa_required', created_at: T1, detail: noId };
    expect(openMfaRaise(raiseRecords(legacy))).toBeNull();
    const { press_id: _b, ...noRestoreId } = restoreRow(T2).detail;
    const legacyRestore = {
      action: 'org_mfa_requirement_restored',
      created_at: T2,
      detail: noRestoreId,
    };
    expect(openMfaRaise(raiseRecords(legacyRestore, raiseRow(T1, 'optional')))).toMatchObject({
      pressId: PRESS_A,
    });
  });
});

/** 0467's row for the platform's own raise: the service role, no actor, to Required for everyone. */
const OWN_RAISE_ROW = {
  created_at: '2026-11-29T09:00:01.000Z',
  user_id: null,
  made_as: 'service_role',
  before_policy: 'optional',
  after_policy: 'all_required',
};

describe('the authenticator rule block on the view (T6)', () => {
  function withRule(
    policy: string,
    records: Array<Record<string, unknown>>,
    laterChange: boolean | 'fail' | 'own' | Array<Record<string, unknown>> = false,
  ) {
    answers.organizations = () => ({
      data: { id: ORG, name: 'Example Learning Co', mfa_policy: policy },
      error: null,
    });
    answers.platform_admin_audit = (q) =>
      isRuleRaiseRead(q) ? { data: records, error: null } : { data: [], error: null };
    const audit = answers.audit_logs!;
    answers.audit_logs = (q) =>
      isLaterChangeRead(q)
        ? laterChange === 'fail'
          ? { data: null, error: { code: '57014' } }
          : {
              data: Array.isArray(laterChange)
                ? laterChange
                : laterChange === 'own'
                  ? [OWN_RAISE_ROW]
                  : laterChange
                    ? [
                        {
                          created_at: '2026-11-29T11:00:00Z',
                          user_id: uuidN(1),
                          made_as: 'authenticated',
                          after_policy: 'optional',
                        },
                      ]
                    : [],
              error: null,
            }
        : audit(q);
  }

  it('never raised: the policy, nothing to restore, and no look for a later change', async () => {
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.authenticatorRule).toEqual({
      state: 'ok',
      rule: { policy: 'optional', raise: { state: 'none' } },
    });
    const raises = tableReads('platform_admin_audit').filter(isRuleRaiseRead);
    expect(raises).toHaveLength(1);
    expect(opsOf(raises[0], 'select')).toEqual([[PLATFORM_RECORD_COLUMNS]]);
    expect(opsOf(raises[0], 'eq')).toEqual([['target_organization_id', ORG]]);
    expect(opsOf(raises[0], 'in')).toEqual([
      ['action', ['org_mfa_required', 'org_mfa_requirement_restored']],
    ]);
    expect(opsOf(raises[0], 'order')).toEqual([['created_at', { ascending: false }]]);
    expect(tableReads('audit_logs').filter(isLaterChangeRead)).toEqual([]);
  });

  it("raised, still Required for everyone, no change since: open; the later-change look is the organization's own event after the raise", async () => {
    withRule('all_required', [raiseRow(T1, 'optional')]);
    const answer = await read();
    if (answer.state !== 'blocks') throw new Error(answer.state);
    expect(answer.authenticatorRule).toEqual({
      state: 'ok',
      rule: {
        policy: 'all_required',
        raise: { state: 'open', since: T1, previousPolicy: 'optional', pressId: PRESS_A },
      },
    });
    const later = tableReads('audit_logs').filter(isLaterChangeRead);
    expect(later).toHaveLength(1);
    expect(opsOf(later[0], 'eq')).toEqual([
      ['organization_id', ORG],
      ['event', MFA_POLICY_CHANGED_EVENT],
    ]);
    expect(opsOf(later[0], 'gt')).toEqual([['created_at', T1]]);
    expect(opsOf(later[0], 'order')).toEqual([['created_at', { ascending: true }]]);
    expect(opsOf(later[0], 'limit')).toEqual([[50]]);
    expect(MFA_POLICY_CHANGED_EVENT).toBe('organization.mfa_policy.changed');
  });

  it('the organization changed the rule after the raise: changed_by_org, even if it is Required for everyone again', async () => {
    withRule('all_required', [raiseRow(T1, 'optional')], true);
    const answer = await read();
    if (answer.state !== 'blocks' || answer.authenticatorRule.state !== 'ok')
      throw new Error('not read');
    expect(answer.authenticatorRule.rule.raise).toEqual({
      state: 'changed_by_org',
      since: T1,
      previousPolicy: 'optional',
      pressId: PRESS_A,
    });
  });

  it("the database's own row for the platform's raise (later than its record, no actor, to Required for everyone) is not the organization's change", async () => {
    withRule('all_required', [raiseRow(T1, 'optional')], 'own');
    const answer = await read();
    if (answer.state !== 'blocks' || answer.authenticatorRule.state !== 'ok')
      throw new Error('not read');
    expect(answer.authenticatorRule.rule.raise).toMatchObject({ state: 'open', since: T1 });
  });

  it("only ONE row is set aside for the platform's own change: a second service-role row to Required for everyone, or one from another policy, is a change by someone else", async () => {
    const own = { ...OWN_RAISE_ROW };
    const another = { ...OWN_RAISE_ROW, created_at: '2026-11-29T09:30:00.000Z' };
    const fromOther = { ...OWN_RAISE_ROW, before_policy: 'admins_required' };
    for (const rowsLater of [[own, another], [fromOther], [own, { ...own, user_id: uuidN(1) }]]) {
      withRule('all_required', [raiseRow(T1, 'optional')], rowsLater);
      const answer = await read();
      if (answer.state !== 'blocks' || answer.authenticatorRule.state !== 'ok')
        throw new Error('not read');
      expect(answer.authenticatorRule.rule.raise).toMatchObject({ state: 'changed_by_org' });
    }
    withRule('all_required', [raiseRow(T1, 'optional')], [own]);
    const answer = await read();
    expect(
      answer.state === 'blocks' &&
        answer.authenticatorRule.state === 'ok' &&
        answer.authenticatorRule.rule.raise.state,
    ).toBe('open');
  });

  it('a raise that got no answer and never took effect (no change since, not Required for everyone): none', async () => {
    withRule('optional', [raiseRow(T1, 'optional', { outcome: 'unknown' })]);
    const answer = await read();
    if (answer.state !== 'blocks' || answer.authenticatorRule.state !== 'ok')
      throw new Error('not read');
    expect(answer.authenticatorRule.rule).toEqual({ policy: 'optional', raise: { state: 'none' } });
  });

  it('restored: none; a restore that got no answer: still open', async () => {
    withRule('optional', [restoreRow(T2), raiseRow(T1, 'optional')]);
    let answer = await read();
    expect(
      answer.state === 'blocks' &&
        answer.authenticatorRule.state === 'ok' &&
        answer.authenticatorRule.rule.raise,
    ).toEqual({
      state: 'none',
    });
    withRule('all_required', [restoreRow(T2, { outcome: 'unknown' }), raiseRow(T1, 'optional')]);
    answer = await read();
    expect(
      answer.state === 'blocks' &&
        answer.authenticatorRule.state === 'ok' &&
        answer.authenticatorRule.rule.raise,
    ).toEqual({
      state: 'open',
      since: T1,
      previousPolicy: 'optional',
      pressId: PRESS_A,
    });
  });

  it('a read that fails (the policy, unreadable, the records or the later look): the block fails alone, reported once', async () => {
    const cases: Array<() => void> = [
      () => {
        answers.organizations = () => ({ data: null, error: { code: '57014' } });
      },
      () => withRule('strict', []),
      () => {
        answers.platform_admin_audit = (q) =>
          isRuleRaiseRead(q) ? { data: null, error: { code: '57014' } } : { data: [], error: null };
      },
      () => withRule('all_required', [raiseRow(T1, 'optional')], 'fail'),
    ];
    for (const arrange of cases) {
      vi.clearAllMocks();
      h.gate.mockResolvedValue({ ok: true });
      arrange();
      const answer = await read();
      if (answer.state !== 'blocks') throw new Error(answer.state);
      expect(answer.authenticatorRule).toEqual({ state: 'failed' });
      expect(answer.apiKeys.state).toBe('ok');
      expect(answer.audit.state).toBe('ok');
      expect(h.report).toHaveBeenCalledTimes(1);
      expect(h.report.mock.calls[0]?.[1]).toMatchObject({
        extra: { view: 'organization', block: 'authenticator_rule' },
      });
      answers.organizations = () => ({
        data: { id: ORG, name: 'Example Learning Co', mfa_policy: 'optional' },
        error: null,
      });
      answers.platform_admin_audit = () => ({ data: [], error: null });
    }
  });
});
