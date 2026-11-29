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
  ORG_AUDIT_COLUMNS,
  ORG_SIGN_IN_ALERT_COLUMNS,
  readOrganizationSecurityBlocks,
} from './org-security';

const ORG = '0a000000-0000-4000-8000-000000000001';
const NOW = Date.parse('2026-11-29T12:00:00Z');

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
    organizations: () => ({ data: { id: ORG, name: 'Example Learning Co' }, error: null }),
    api_keys: () => ({
      data: [
        {
          name: 'Warehouse sync',
          key_prefix: 'sk_live_00000000',
          scopes: ['inventory:read'],
          created_at: '2026-11-01T10:00:00Z',
          last_used_at: '2026-11-28T10:00:00Z',
          expires_at: null,
          revoked_at: null,
        },
        {
          name: 'Old export',
          key_prefix: 'sk_live_11111111',
          scopes: ['orders:read'],
          created_at: '2026-10-01T10:00:00Z',
          last_used_at: null,
          expires_at: null,
          revoked_at: '2026-10-05T10:00:00Z',
        },
        {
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

  it('reads the three blocks and not the organization row again', async () => {
    const answer = await read();
    expect(answer.state).toBe('blocks');
    expect(tableReads('organizations')).toEqual([]);
    expect(new Set(queries.map((q) => q.table))).toEqual(
      new Set(['api_keys', 'audit_logs', 'organization_members', 'sign_in_alerts']),
    );
  });

  it('API keys: the named columns, never key_hash, newest first; the status from revoked and expiry', async () => {
    expect(API_KEY_COLUMNS).not.toContain('key_hash');
    expect(API_KEY_COLUMNS).not.toContain('*');
    expect(API_KEY_COLUMNS.split(',').map((c) => c.trim())).toEqual([
      'name',
      'key_prefix',
      'scopes',
      'created_at',
      'last_used_at',
      'expires_at',
      'revoked_at',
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
          name: 'Warehouse sync',
          keyPrefix: 'sk_live_00000000',
          scopes: ['inventory:read'],
          createdAt: '2026-11-01T10:00:00Z',
          lastUsedAt: '2026-11-28T10:00:00Z',
          status: 'active',
        },
        {
          name: 'Old export',
          keyPrefix: 'sk_live_11111111',
          scopes: ['orders:read'],
          createdAt: '2026-10-01T10:00:00Z',
          lastUsedAt: null,
          status: 'revoked',
        },
        {
          name: 'Paused',
          keyPrefix: 'sk_live_22222222',
          scopes: [],
          createdAt: '2026-09-01T10:00:00Z',
          lastUsedAt: null,
          status: 'expired',
        },
      ],
      capped: false,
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
    expect(h.report).toHaveBeenCalledTimes(3);
  });

  it('writes nothing: no query inserts, updates, deletes or upserts', async () => {
    await read();
    await find();
    expect(queries.length).toBeGreaterThan(0);
    expectNoWrites();
  });
});
