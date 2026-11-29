// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The console's organization tools (S5-R2b part 2, T4, T5, T6): the order of
 * the checks before anything changes, each press's ONE guarded write and its
 * ONE platform audit row, a concurrent change that leaves nothing written,
 * the pairing of the platform's own pause and raise records, every failure
 * answered as it is (a refusal is not "no answer"), and what never leaves the
 * server (a key's hash). The gate here is a stub that answers as
 * checkPlatformAdmin({ requireStepUp: true }) does;
 * server/actions/platform/organization-tools.real-gate.test.ts runs every
 * press through the REAL gate. Below the gate everything is real (the reads,
 * the pairing, the audit recorder) over a small in-memory model of the four
 * tables, whose filters are applied as the database applies them, so a
 * guarded write that no longer matches changes nothing. Made-up
 * organizations and keys only.
 */

const ORG = '0c000000-0000-4000-8000-000000000001';
const OTHER_ORG = '0c000000-0000-4000-8000-000000000002';
const ADMIN = '0c000000-0000-4000-8000-0000000000ad';
const ADMIN_EMAIL = 'console-admin@example.test';
const KEY = '0c000000-0000-4000-8000-0000000000a1';
const OTHER_KEY = '0c000000-0000-4000-8000-0000000000a2';
const PREFIX = 'sk_live_0a1b2c3d';
const HASH = 'f'.repeat(64);
const T0 = Date.parse('2026-11-29T12:00:00.000Z');

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: unknown };
type Table = 'api_keys' | 'organizations' | 'platform_admin_audit' | 'audit_logs';
interface Query {
  table: string;
  ops: Array<[string, unknown[]]>;
}

const h = vi.hoisted(() => ({
  gate: vi.fn(),
  createAdmin: vi.fn(),
  report: vi.fn(async (_e: unknown, _c: unknown) => undefined),
  dispatch: vi.fn(),
}));

vi.mock('@/lib/auth/platform-admin', () => ({
  checkPlatformAdmin: h.gate,
  checkPlatformConsoleRead: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: h.createAdmin }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
// Nothing here may tell the organization (its security events).
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent: h.dispatch }));

import {
  KEY_TOOL_COLUMNS,
  pauseOrgApiKey,
  releaseOrgApiKey,
  requireOrgAuthenticator,
  restoreOrgAuthenticatorRule,
  revokeOrgApiKey,
} from './organization-tools';

// ── The model ──────────────────────────────────────────────────────────────

let db: Record<Table, Row[]>;
let queries: Query[] = [];
/** Runs just before a table's write is applied (a concurrent change). */
let beforeWrite: Partial<Record<Table, () => void>> = {};
/** A table's read or write answered by this instead (an error, or a throw). */
let failRead: Partial<Record<Table, () => Answer | 'throw'>> = {};
let failWrite: Partial<Record<Table, () => Answer | 'throw'>> = {};
let auditError: unknown = null;
/** Runs once just before the next audit insert is stored (another admin's press lands first). */
let beforeInsert: (() => void) | null = null;
/** What the readiness probe (0485's session list) answers: rows, an error, or a throw. */
let probe: Answer | 'throw' = { data: [], error: null };
let rpcCalls: string[] = [];
const MISSING_FUNCTION: Answer = { data: null, error: { code: '42883', message: 'no function' } };

const now = () => new Date(Date.now()).toISOString();
/** The database's clock moves on a second after every write it stamps. */
function tick() {
  vi.setSystemTime(Date.now() + 1000);
}

function valueOf(row: Row, column: string): unknown {
  const json = column.match(/^(\w+)->>(\w+)$/);
  if (json) {
    const doc = row[json[1]!] as Record<string, unknown> | null | undefined;
    const v = doc?.[json[2]!];
    return v === undefined || v === null ? null : String(v);
  }
  return row[column];
}

const TIMES = new Set(['expires_at', 'revoked_at']);
/** The database compares times as instants, and writes them its own way. */
function sameValue(col: string, stored: unknown, wanted: unknown): boolean {
  if (TIMES.has(col) && typeof stored === 'string' && typeof wanted === 'string') {
    return Date.parse(stored) === Date.parse(wanted);
  }
  return stored === wanted;
}

/** A time the way the database hands it back: "+00:00", trailing zeros of the fraction dropped. */
function dbTime(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/.exec(v);
  if (!m) return v;
  const frac = (m[2] ?? '').replace(/0+$/, '');
  return `${m[1]}${frac ? `.${frac}` : ''}+00:00`;
}

function matches(row: Row, ops: Query['ops']): boolean {
  for (const [m, args] of ops) {
    const [col, a, b] = args as [string, unknown, unknown];
    if (m === 'eq' && !sameValue(col, valueOf(row, col), a)) return false;
    if (m === 'is' && a === null && valueOf(row, col) != null) return false;
    if (m === 'in' && !(a as unknown[]).includes(valueOf(row, col))) return false;
    if (m === 'gt' && !(Date.parse(String(valueOf(row, col))) > Date.parse(String(a))))
      return false;
    if (m === 'filter') {
      if (a === 'is' && b === 'null' && valueOf(row, col) != null) return false;
      if (a === 'eq' && !sameValue(col, valueOf(row, col), b)) return false;
      if (a !== 'is' && a !== 'eq') throw new Error(`unmodelled filter ${String(a)}`);
    }
  }
  return true;
}

function project(row: Row, columns: string): Row {
  const out: Row = {};
  for (const c of columns.split(',').map((s) => s.trim())) {
    const name = c.split(':')[0]!;
    out[name] = (TIMES.has(name) ? dbTime(row[name]) : row[name]) ?? null;
  }
  return out;
}

function run(q: Query): Answer {
  const table = q.table as Table;
  const op = (name: string) => q.ops.find(([m]) => m === name);
  const insert = op('insert');
  const update = op('update');
  if (insert) {
    if (table !== 'platform_admin_audit') throw new Error(`unexpected insert into ${table}`);
    if (auditError) return { data: null, error: auditError };
    if (beforeInsert) {
      const hook = beforeInsert;
      beforeInsert = null;
      hook();
    }
    db.platform_admin_audit.push({ ...(insert[1][0] as Row), created_at: now() });
    tick();
    return { data: null, error: null };
  }
  if (update) {
    beforeWrite[table]?.();
    const failed = failWrite[table]?.();
    if (failed === 'throw') throw new Error('socket hang up');
    if (failed) return failed;
    const hit = db[table].filter((r) => matches(r, q.ops));
    const values = update[1][0] as Row;
    for (const r of hit) {
      const before = r.mfa_policy;
      Object.assign(r, values);
      // 0467's trigger: a change of the rule writes the organization's own audit row.
      if (table === 'organizations' && 'mfa_policy' in values && before !== r.mfa_policy) {
        db.audit_logs.push({
          organization_id: r.id,
          event: 'organization.mfa_policy.changed',
          user_id: null,
          made_as: 'service_role',
          before_policy: before,
          after_policy: r.mfa_policy,
          created_at: now(),
        });
      }
    }
    if (hit.length > 0) tick();
    const sel = op('select');
    return { data: hit.map((r) => project(r, String(sel?.[1][0] ?? 'id'))), error: null };
  }
  const failed = failRead[table]?.();
  if (failed === 'throw') throw new Error('socket hang up');
  if (failed) return failed;
  let rows = db[table].filter((r) => matches(r, q.ops));
  const order = op('order');
  if (order) {
    const [col, { ascending }] = order[1] as [string, { ascending: boolean }];
    rows = [...rows].sort(
      (x, y) => (Date.parse(String(x[col])) - Date.parse(String(y[col]))) * (ascending ? 1 : -1),
    );
  }
  const limit = op('limit');
  if (limit) rows = rows.slice(0, limit[1][0] as number);
  const sel = String(op('select')?.[1][0] ?? '*');
  const projected = sel === '*' ? rows : rows.map((r) => project(r, sel));
  if (op('maybeSingle')) return { data: projected[0] ?? null, error: null };
  return { data: projected, error: null };
}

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
                  .then(() => run(q))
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
    // The only function these tools call: 0485's session list, as the readiness probe.
    rpc: vi.fn(async (fn: string) => {
      rpcCalls.push(fn);
      if (fn !== 'admin_list_user_sessions') throw new Error(`unexpected function ${fn}`);
      if (probe === 'throw') throw new Error('socket hang up');
      return probe;
    }),
    auth: new Proxy(
      {},
      {
        get: () => {
          throw new Error('no Auth call is made by these tools');
        },
      },
    ),
  };
}

// ── Helpers ────────────────────────────────────────────────────────────────

const GATE_OK = {
  ok: true,
  session: {
    userId: ADMIN,
    email: ADMIN_EMAIL,
    fullName: null,
    avatarUrl: null,
    defaultOrganizationId: null,
  },
  verifiedEmail: ADMIN_EMAIL,
  verifiedUserId: ADMIN,
  stepUpAt: '2026-11-29T11:59:00.000Z',
};

function key(over: Row = {}): Row {
  return {
    id: KEY,
    organization_id: ORG,
    name: 'Warehouse sync',
    key_hash: HASH,
    key_prefix: PREFIX,
    scopes: ['inventory:read'],
    expires_at: null,
    revoked_at: null,
    ...over,
  };
}

/** A platform record already in the trail (the actor is not read by the tools). */
function trail(action: string, at: number, detail: Row, org = ORG): Row {
  return {
    actor_user_id: ADMIN,
    actor_email: ADMIN_EMAIL,
    action,
    target_organization_id: org,
    target_user_id: null,
    detail,
    created_at: new Date(at).toISOString(),
  };
}

const inserts = () => db.platform_admin_audit.filter((r) => Date.parse(String(r.created_at)) >= T0);
const writes = () =>
  queries.filter((q) => q.ops.some(([m]) => ['update', 'insert', 'delete', 'upsert'].includes(m)));
const keyWrites = () =>
  queries.filter((q) => q.table === 'api_keys' && q.ops.some(([m]) => m === 'update'));
const orgWrites = () =>
  queries.filter((q) => q.table === 'organizations' && q.ops.some(([m]) => m === 'update'));

/** Nothing was changed: no write of any table, no record. */
function expectNothingWritten() {
  expect(writes()).toEqual([]);
  expect(inserts()).toEqual([]);
}

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  vi.clearAllMocks();
  queries = [];
  beforeWrite = {};
  failRead = {};
  failWrite = {};
  auditError = null;
  beforeInsert = null;
  probe = { data: [], error: null };
  rpcCalls = [];
  db = {
    api_keys: [
      key(),
      key({ id: OTHER_KEY, organization_id: OTHER_ORG, key_prefix: 'sk_live_99999999' }),
    ],
    organizations: [
      { id: ORG, name: 'Example Learning Co', mfa_policy: 'admins_required' },
      { id: OTHER_ORG, name: 'Other Example Co', mfa_policy: 'optional' },
    ],
    platform_admin_audit: [],
    audit_logs: [],
  };
  h.gate.mockResolvedValue(GATE_OK);
  h.createAdmin.mockImplementation(() => fakeAdmin());
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const keyRow = () => db.api_keys.find((r) => r.id === KEY)!;
const orgRow = () => db.organizations.find((r) => r.id === ORG)!;

const TOOLS = [
  {
    name: 'pauseOrgApiKey (T4)',
    run: (o: Row = {}) => pauseOrgApiKey({ organizationId: ORG, keyId: KEY, ...o }),
  },
  {
    name: 'releaseOrgApiKey (T4)',
    run: (o: Row = {}) => releaseOrgApiKey({ organizationId: ORG, keyId: KEY, ...o }),
  },
  {
    name: 'revokeOrgApiKey (T5)',
    run: (o: Row = {}) =>
      revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX, ...o }),
  },
  {
    name: 'requireOrgAuthenticator (T6)',
    run: (o: Row = {}) =>
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co', ...o }),
  },
  {
    name: 'restoreOrgAuthenticatorRule (T6)',
    run: (o: Row = {}) => restoreOrgAuthenticatorRule({ organizationId: ORG, ...o }),
  },
] as const;

for (const tool of TOOLS) {
  describe(`${tool.name}: nothing is changed before every check passed`, () => {
    it('the gate first: a refusal never makes the service client', async () => {
      h.gate.mockResolvedValue({ ok: false, reason: 'forbidden' });
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'not_authorized' });
      expect(h.createAdmin).not.toHaveBeenCalled();
      expect(queries).toEqual([]);
    });

    it('a stale code answers the step-up, and nothing is read', async () => {
      h.gate.mockResolvedValue({ ok: false, reason: 'aal2_required' });
      await expect(tool.run()).resolves.toEqual({
        ok: false,
        code: 'not_authorized',
        stepUp: true,
      });
      expect(h.createAdmin).not.toHaveBeenCalled();
    });

    it('the gate runs before the input is looked at', async () => {
      h.gate.mockResolvedValue({ ok: false, reason: 'forbidden' });
      await expect(tool.run({ organizationId: 'not-an-id' })).resolves.toEqual({
        ok: false,
        code: 'not_authorized',
      });
      expect(h.gate).toHaveBeenCalledTimes(1);
      expect(h.gate).toHaveBeenCalledWith({ requireStepUp: true });
    });

    it("a verified id that is not the session's account is refused", async () => {
      h.gate.mockResolvedValue({ ...GATE_OK, verifiedUserId: OTHER_KEY });
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'not_authorized' });
      expect(h.createAdmin).not.toHaveBeenCalled();
    });

    it('ids that are not uuids, or an extra field: invalid, and the service client is never made', async () => {
      for (const over of [
        { organizationId: 'not-an-id' },
        { organizationId: `${ORG}x` },
        { organizationId: "' or 1=1 --" },
        { keyId: 'nope' },
        { extra: true },
      ]) {
        const res = await tool.run(over);
        // A tool without a key id does not read keyId: an unknown field.
        expect(res).toEqual({ ok: false, code: 'invalid' });
      }
      expect(h.createAdmin).not.toHaveBeenCalled();
    });

    it('tools in place: on a database older than 0485 it refuses not_available before any read, and nothing is changed', async () => {
      probe = MISSING_FUNCTION;
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'not_available' });
      expect(rpcCalls).toEqual(['admin_list_user_sessions']);
      // The probe came before every read: no table was touched at all.
      expect(queries).toEqual([]);
      expectNothingWritten();
      expect(h.report.mock.calls[0]?.[1]).toMatchObject({
        extra: { step: 'not_in_place', code: '42883' },
      });
    });

    it('tools in place: PostgREST\'s "no such function" answer refuses the same way', async () => {
      probe = { data: null, error: { code: 'PGRST202', message: 'x' } };
      await expect(tool.run()).resolves.toEqual({ ok: false, code: 'not_available' });
      expect(queries).toEqual([]);
    });

    it('tools in place: any other failure of the probe does not stop the press (the press stops on its own record)', async () => {
      probe = 'throw';
      const res = await tool.run();
      expect(res).not.toMatchObject({ code: 'not_available' });
      expect(rpcCalls).toEqual(['admin_list_user_sessions']);
    });

    it('no automatic response row and no word to the organization, whatever happens', async () => {
      await tool.run();
      expect(queries.some((q) => q.table === 'platform_auto_responses')).toBe(false);
      expect(h.dispatch).not.toHaveBeenCalled();
      expect(writes().some((q) => q.table === 'audit_logs')).toBe(false);
    });
  });
}

// ── T4: pause ─────────────────────────────────────────────────────────────

/** The time the database hands back for an instant written as ISO. */
const stored = (iso: string) => dbTime(iso) as string;
const PAUSED_AT = new Date(T0).toISOString();
const PRESS = expect.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
);
/** The order the queries ran in: the record BEFORE the change. */
const orderOf = () => queries.filter((q) => q.ops.some(([m]) => m === 'insert' || m === 'update'));

describe('pauseOrgApiKey (T4): the record first, until released', () => {
  it('pauses an active key with no expiry: the record, THEN one guarded write of the same time; ONE row in all', async () => {
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: true,
      recorded: true,
      previousExpiresAt: null,
    });
    expect(keyRow().expires_at).toBe(PAUSED_AT);
    const [write] = keyWrites();
    expect(write!.ops).toEqual([
      ['update', [{ expires_at: PAUSED_AT }]],
      ['eq', ['organization_id', ORG]],
      ['eq', ['id', KEY]],
      ['is', ['revoked_at', null]],
      ['filter', ['expires_at', 'is', 'null']],
      ['select', ['id']],
    ]);
    expect(keyWrites()).toHaveLength(1);
    // Exactly one row for a pause that took effect, written BEFORE the change.
    expect(inserts()).toEqual([
      expect.objectContaining({
        actor_user_id: ADMIN,
        actor_email: ADMIN_EMAIL,
        action: 'api_key_paused',
        target_organization_id: ORG,
        target_user_id: null,
        detail: {
          key_id: KEY,
          prefix: PREFIX,
          previous_expires_at: null,
          paused_at: PAUSED_AT,
        },
      }),
    ]);
    expect(orderOf().map((q) => q.table)).toEqual(['platform_admin_audit', 'api_keys']);
  });

  it('a key with an expiry ahead: written only where it still holds that expiry (as the database wrote it), which is recorded', async () => {
    const ahead = '2027-01-01T00:00:00.000Z';
    Object.assign(keyRow(), { expires_at: ahead });
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
      previousExpiresAt: stored(ahead),
    });
    expect(keyWrites()[0]!.ops).toContainEqual(['filter', ['expires_at', 'eq', stored(ahead)]]);
    expect(inserts()[0]!.detail).toEqual({
      key_id: KEY,
      prefix: PREFIX,
      previous_expires_at: stored(ahead),
      paused_at: PAUSED_AT,
    });
  });

  it("the key is read again IN THIS organization: another organization's key is not found, and nothing is written", async () => {
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: OTHER_KEY })).resolves.toEqual({
      ok: false,
      code: 'key_not_found',
    });
    const read = queries.find((q) => q.table === 'api_keys')!;
    expect(read.ops).toContainEqual(['eq', ['organization_id', ORG]]);
    expect(read.ops).toContainEqual(['eq', ['id', OTHER_KEY]]);
    expectNothingWritten();
  });

  it('a revoked key, an expired key: refused, nothing written', async () => {
    Object.assign(keyRow(), { revoked_at: '2026-11-01T00:00:00.000Z' });
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'key_revoked',
    });
    Object.assign(keyRow(), { revoked_at: null, expires_at: '2026-11-29T11:00:00.000Z' });
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'key_expired',
    });
    expectNothingWritten();
  });

  it("a key whose expiry is exactly the platform's pause (not released) is not paused twice, told it is paused rather than expired", async () => {
    const pausedAt = new Date(T0 - 60_000).toISOString();
    db.platform_admin_audit.push(
      trail('api_key_paused', T0 - 60_100, {
        key_id: KEY,
        prefix: PREFIX,
        previous_expires_at: null,
        paused_at: pausedAt,
      }),
    );
    Object.assign(keyRow(), { expires_at: pausedAt });
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'already_paused',
    });
    expectNothingWritten();
  });

  it('a key whose expiry is one millisecond off the pause is not "paused": it is just expired', async () => {
    const pausedAt = T0 - 60_000;
    db.platform_admin_audit.push(
      trail('api_key_paused', pausedAt - 100, {
        key_id: KEY,
        prefix: PREFIX,
        previous_expires_at: null,
        paused_at: new Date(pausedAt).toISOString(),
      }),
    );
    Object.assign(keyRow(), { expires_at: new Date(pausedAt + 1).toISOString() });
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'key_expired',
    });
    expectNothingWritten();
  });

  it('a key that expired on its own (no pause of the platform): key_expired', async () => {
    Object.assign(keyRow(), { expires_at: new Date(T0 - 60_000).toISOString() });
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'key_expired',
    });
    expectNothingWritten();
  });

  it('the record REFUSED: nothing is changed (no write to the key), the key still works, and the admin is told', async () => {
    auditError = { code: '23514', message: 'check constraint' };
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'record_refused',
    });
    expect(keyWrites()).toEqual([]);
    expect(keyRow().expires_at).toBeNull();
    expect(db.platform_admin_audit).toEqual([]);
  });

  it('the record got NO ANSWER: nothing is changed either, said apart from a refusal', async () => {
    auditError = { message: 'TypeError: fetch failed' };
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'record_no_answer',
    });
    expect(keyWrites()).toEqual([]);
    expect(keyRow().expires_at).toBeNull();
  });

  it('the record written but the change finds zero rows (the organization set an expiry meanwhile): NOT paused; a compensating record; TWO rows in all', async () => {
    beforeWrite.api_keys = () =>
      Object.assign(keyRow(), { expires_at: '2027-06-01T00:00:00.000Z' });
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'changed',
    });
    expect(keyRow().expires_at).toBe('2027-06-01T00:00:00.000Z');
    expect(inserts()).toEqual([
      expect.objectContaining({
        action: 'api_key_paused',
        detail: expect.objectContaining({ paused_at: PAUSED_AT }),
      }),
      expect.objectContaining({
        action: 'api_key_released',
        target_organization_id: ORG,
        detail: { key_id: KEY, prefix: PREFIX, by: 'pause_not_applied', paused_at: PAUSED_AT },
      }),
    ]);
  });

  it('a concurrent revoke: not paused, the same two rows', async () => {
    beforeWrite.api_keys = () =>
      Object.assign(keyRow(), { revoked_at: '2026-11-29T11:59:59.000Z' });
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'changed',
    });
    expect(keyRow().expires_at).toBeNull();
    expect(inserts().map((r) => r.action)).toEqual(['api_key_paused', 'api_key_released']);
  });

  it('a change the database REFUSED: nothing changed, the same two rows, nothing leaks', async () => {
    failWrite.api_keys = () => ({
      data: null,
      error: { code: '42501', message: 'raw database text' },
    });
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'write_failed',
    });
    expect(inserts().map((r) => r.action)).toEqual(['api_key_paused', 'api_key_released']);
    expect(JSON.stringify(h.report.mock.calls)).not.toContain('raw database text');
    expect(h.report.mock.calls[0]?.[1]).toMatchObject({
      tag: 'platform.organization-tools',
      extra: { tool: 'pause', step: 'write', code: '42501' },
    });
  });

  it('NO ANSWER (a throw, or an error without a code): unknown; the record BEFORE the change plus one record of the attempt', async () => {
    for (const answer of [
      (): Answer | 'throw' => 'throw',
      (): Answer | 'throw' => ({
        data: null,
        error: { message: 'TypeError: fetch failed', code: '' },
      }),
    ]) {
      db.platform_admin_audit = [];
      failWrite.api_keys = answer;
      await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
        ok: false,
        code: 'pause_unknown',
        recorded: true,
      });
      const at = String((inserts()[0]!.detail as Row).paused_at);
      expect(at).toMatch(/Z$/);
      expect(inserts()).toEqual([
        expect.objectContaining({
          action: 'api_key_paused',
          detail: {
            key_id: KEY,
            prefix: PREFIX,
            previous_expires_at: null,
            paused_at: at,
          },
        }),
        expect.objectContaining({
          action: 'api_key_paused',
          detail: {
            outcome: 'unknown',
            step: 'pause',
            key_id: KEY,
            prefix: PREFIX,
            previous_expires_at: null,
            paused_at: at,
          },
        }),
      ]);
    }
  });

  it('the database format of a stored time round-trips: a key paused at a time with milliseconds is found paused again', async () => {
    vi.setSystemTime(T0 + 123);
    await pauseOrgApiKey({ organizationId: ORG, keyId: KEY });
    const at = new Date(T0 + 123).toISOString();
    expect(keyRow().expires_at).toBe(at);
    vi.setSystemTime(T0 + 60_000);
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'already_paused',
    });
  });

  it('a key that cannot be read, or whose records cannot be read: nothing changed', async () => {
    failRead.api_keys = () => ({ data: null, error: { code: '57014' } });
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'not_checked',
    });
    failRead = { platform_admin_audit: () => 'throw' };
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'not_checked',
    });
    expectNothingWritten();
  });
});

// ── T4: release ───────────────────────────────────────────────────────────

/** Pause through the tool, then move the clock on. */
async function pausedByTool() {
  await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
    ok: true,
  });
  vi.setSystemTime(Date.now() + 60_000);
  queries = [];
}

describe('releaseOrgApiKey (T4): the newest pause of THAT key, put back', () => {
  it("puts back no expiry, guarded on the pause's value; ONE record { key_id, prefix, by: admin }", async () => {
    await pausedByTool();
    const pausedAt = keyRow().expires_at;
    const before = db.platform_admin_audit.length;
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: true,
      recorded: true,
      restoredExpiresAt: null,
      stillExpired: false,
    });
    expect(keyRow().expires_at).toBeNull();
    expect(keyWrites()[0]!.ops).toEqual([
      ['update', [{ expires_at: null }]],
      ['eq', ['organization_id', ORG]],
      ['eq', ['id', KEY]],
      ['is', ['revoked_at', null]],
      ['eq', ['expires_at', pausedAt]],
      ['select', ['id']],
    ]);
    expect(db.platform_admin_audit.slice(before)).toEqual([
      expect.objectContaining({
        action: 'api_key_released',
        target_organization_id: ORG,
        detail: { key_id: KEY, prefix: PREFIX, by: 'admin' },
      }),
    ]);
    // The records were read for THIS key in THIS organization, newest first, capped.
    const read = queries.find(
      (q) => q.table === 'platform_admin_audit' && q.ops.some(([m]) => m === 'select'),
    )!;
    expect(read.ops).toEqual([
      ['select', ['action, created_at, detail']],
      ['eq', ['target_organization_id', ORG]],
      ['eq', ['action', 'api_key_paused']],
      ['eq', ['detail->>key_id', KEY]],
      ['order', ['created_at', { ascending: false }]],
      ['limit', [21]],
    ]);
  });

  it('an expiry still ahead is put back, and the key works again', async () => {
    Object.assign(keyRow(), { expires_at: '2027-01-01T00:00:00.000Z' });
    await pausedByTool();
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
      restoredExpiresAt: stored('2027-01-01T00:00:00.000Z'),
      stillExpired: false,
    });
    expect(Date.parse(String(keyRow().expires_at))).toBe(Date.parse('2027-01-01T00:00:00.000Z'));
  });

  it('an expiry that passed while paused is put back anyway, and the answer says it stays expired', async () => {
    Object.assign(keyRow(), { expires_at: '2026-11-29T13:00:00.000Z' });
    await pausedByTool();
    vi.setSystemTime(Date.parse('2026-11-30T00:00:00.000Z'));
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
      restoredExpiresAt: stored('2026-11-29T13:00:00.000Z'),
      stillExpired: true,
    });
    expect(Date.parse(String(keyRow().expires_at))).toBe(Date.parse('2026-11-29T13:00:00.000Z'));
  });

  it('paused, released, paused again: the newest pause is the one released, with ITS previous expiry', async () => {
    db.platform_admin_audit.push(
      trail('api_key_paused', T0 - 30_000, {
        key_id: KEY,
        prefix: PREFIX,
        previous_expires_at: '2026-12-31T00:00:00.000Z',
      }),
      trail('api_key_released', T0 - 20_000, { key_id: KEY, prefix: PREFIX, by: 'admin' }),
    );
    await pausedByTool();
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
      restoredExpiresAt: null,
    });
  });

  it("a release row for ANOTHER key does not close this key's pause", async () => {
    await pausedByTool();
    db.platform_admin_audit.push(
      trail('api_key_released', Date.now() - 1000, {
        key_id: OTHER_KEY,
        prefix: 'sk_live_99999999',
        by: 'admin',
      }),
    );
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
    });
  });

  it('a release that got NO ANSWER does not close the pause: it can be released again', async () => {
    await pausedByTool();
    db.platform_admin_audit.push(
      trail('api_key_released', Date.now() - 1000, {
        outcome: 'unknown',
        step: 'release',
        key_id: KEY,
        prefix: PREFIX,
        by: 'admin',
      }),
    );
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
    });
  });

  it('a pause that got no answer but did act can be released from its record', async () => {
    failWrite.api_keys = () => {
      // The write lands, but its answer is lost.
      Object.assign(keyRow(), { expires_at: PAUSED_AT });
      return 'throw';
    };
    await expect(pauseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      code: 'pause_unknown',
    });
    failWrite = {};
    vi.setSystemTime(Date.now() + 60_000);
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
      restoredExpiresAt: null,
    });
    expect(keyRow().expires_at).toBeNull();
  });

  it('no pause of the platform, or only a release: nothing to release, nothing written', async () => {
    Object.assign(keyRow(), { expires_at: '2026-11-01T00:00:00.000Z' });
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'not_paused',
    });
    db.platform_admin_audit.push(
      trail('api_key_released', T0 - 1000, { key_id: KEY, prefix: PREFIX, by: 'admin' }),
    );
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'not_paused',
    });
    expectNothingWritten();
  });

  it('revoked by the organization after the pause: stays revoked, nothing written', async () => {
    await pausedByTool();
    Object.assign(keyRow(), { revoked_at: now() });
    const before = db.platform_admin_audit.length;
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'revoked_since_pause',
    });
    expect(keyWrites()).toEqual([]);
    expect(db.platform_admin_audit.length).toBe(before);
  });

  it('an expiry the organization set after the pause (later, earlier, or cleared) is never overwritten', async () => {
    for (const changed of ['2027-03-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', null]) {
      await pausedByTool();
      Object.assign(keyRow(), { expires_at: changed });
      const before = db.platform_admin_audit.length;
      await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
        ok: false,
        code: 'not_paused',
      });
      expect(keyRow().expires_at).toBe(changed);
      expect(keyWrites()).toEqual([]);
      expect(db.platform_admin_audit.length).toBe(before);
      // Ready for the next round: a fresh active key.
      db.platform_admin_audit = [];
      Object.assign(keyRow(), { expires_at: null });
    }
  });

  it("an expiry one millisecond off the pause's own time is not the pause's: no Release, nothing written", async () => {
    await pausedByTool();
    const pausedAt = Date.parse(String(keyRow().expires_at));
    for (const off of [1, -1]) {
      Object.assign(keyRow(), { expires_at: new Date(pausedAt + off).toISOString() });
      queries = [];
      await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
        ok: false,
        code: 'not_paused',
      });
      expect(keyWrites()).toEqual([]);
    }
    Object.assign(keyRow(), { expires_at: new Date(pausedAt).toISOString() });
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
    });
  });

  it('a release that worked but whose record could not be written: said, the key works, and it cannot be released twice', async () => {
    await pausedByTool();
    auditError = { code: '57014', message: 'timeout' };
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: true,
      recorded: false,
      restoredExpiresAt: null,
      stillExpired: false,
    });
    expect(keyRow().expires_at).toBeNull();
    // The pause row is unpaired, yet the key no longer holds its time: not paused.
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'not_paused',
    });
  });

  it("a Release whose record lands AFTER a second admin's Pause completed: the new pause still shows Release and restores the expiry from before it", async () => {
    await pausedByTool();
    // The second admin pauses between the release's change and its record.
    const second = new Date(Date.now() + 5000).toISOString();
    beforeInsert = () => {
      db.platform_admin_audit.push(
        trail('api_key_paused', Date.now() + 5000, {
          key_id: KEY,
          prefix: PREFIX,
          previous_expires_at: null,
          paused_at: second,
        }),
      );
      Object.assign(keyRow(), { expires_at: second });
    };
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
      recorded: true,
    });
    // Newest record is now the first release's (by admin, naming no pause).
    expect(keyRow().expires_at).toBe(second);
    vi.setSystemTime(Date.now() + 60_000);
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
      restoredExpiresAt: null,
    });
    expect(keyRow().expires_at).toBeNull();
  });

  it('a pause that was not applied (its compensating record) is not released, and the one that took effect is', async () => {
    await pausedByTool();
    const winner = db.platform_admin_audit.at(-1)!;
    // A second admin pressed at the same moment; their change found zero rows.
    const other = new Date(Date.parse(String(winner.created_at)) + 5).toISOString();
    db.platform_admin_audit.push(
      trail('api_key_paused', Date.now() - 2000, {
        key_id: KEY,
        prefix: PREFIX,
        previous_expires_at: null,
        paused_at: other,
      }),
      trail('api_key_released', Date.now() - 1000, {
        key_id: KEY,
        prefix: PREFIX,
        by: 'pause_not_applied',
        paused_at: other,
      }),
    );
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toMatchObject({
      ok: true,
      restoredExpiresAt: null,
    });
    expect(keyRow().expires_at).toBeNull();
  });

  it('a concurrent change between the read and the write: nothing written, no record', async () => {
    await pausedByTool();
    beforeWrite.api_keys = () => Object.assign(keyRow(), { revoked_at: now() });
    const before = db.platform_admin_audit.length;
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'changed',
    });
    expect(keyRow().expires_at).not.toBeNull();
    expect(db.platform_admin_audit.length).toBe(before);
  });

  it('records that cannot be read: nothing changed', async () => {
    await pausedByTool();
    failRead.platform_admin_audit = () => ({ data: null, error: { code: '57014' } });
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'not_checked',
    });
    expect(keyWrites()).toEqual([]);
  });

  it('NO ANSWER: unknown, ONE record of the attempt', async () => {
    await pausedByTool();
    failWrite.api_keys = () => 'throw';
    const before = db.platform_admin_audit.length;
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'release_unknown',
      recorded: true,
    });
    expect(db.platform_admin_audit.slice(before)).toEqual([
      expect.objectContaining({
        action: 'api_key_released',
        detail: { outcome: 'unknown', step: 'release', key_id: KEY, prefix: PREFIX, by: 'admin' },
      }),
    ]);
  });

  it('the cap: only the newest 20 pause records of the key are read; a pause behind 20 newer ones that the key does not hold is not offered', async () => {
    db.platform_admin_audit.push(
      trail('api_key_paused', T0 - 100_000, {
        key_id: KEY,
        prefix: PREFIX,
        previous_expires_at: null,
        paused_at: new Date(T0 - 100_000).toISOString(),
      }),
    );
    for (let i = 0; i < 20; i += 1) {
      db.platform_admin_audit.push(
        trail('api_key_paused', T0 - 50_000 + i, {
          key_id: KEY,
          prefix: PREFIX,
          previous_expires_at: null,
          paused_at: new Date(T0 - 90_000 + i).toISOString(),
        }),
      );
    }
    Object.assign(keyRow(), { expires_at: new Date(T0 - 100_000).toISOString() });
    await expect(releaseOrgApiKey({ organizationId: ORG, keyId: KEY })).resolves.toEqual({
      ok: false,
      code: 'not_paused',
    });
    expect(keyWrites()).toEqual([]);
  });
});

// ── T5: revoke ────────────────────────────────────────────────────────────

describe("revokeOrgApiKey (T5): the typed prefix, then ApiKeysService.revoke's write", () => {
  it("revokes: the same write as the organization's own revoke, and ONE record { key_id, prefix }", async () => {
    await expect(
      revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX }),
    ).resolves.toEqual({ ok: true, recorded: true });
    expect(keyRow().revoked_at).toBe(new Date(T0).toISOString());
    expect(keyWrites()[0]!.ops).toEqual([
      ['update', [{ revoked_at: new Date(T0).toISOString() }]],
      ['eq', ['organization_id', ORG]],
      ['eq', ['id', KEY]],
      ['is', ['revoked_at', null]],
      ['select', ['id']],
    ]);
    expect(inserts()).toEqual([
      expect.objectContaining({
        action: 'api_key_revoked_by_platform',
        target_organization_id: ORG,
        target_user_id: null,
        detail: { key_id: KEY, prefix: PREFIX },
      }),
    ]);
  });

  it('what was TYPED is compared: trimmed, exact; anything else refused with nothing written', async () => {
    for (const typed of ['sk_live_0A1B2C3D', 'sk_live_0a1b2c3', 'sk_live_99999999', '', HASH]) {
      await expect(
        revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: typed }),
      ).resolves.toEqual({ ok: false, code: 'prefix_mismatch' });
    }
    expectNothingWritten();
    await expect(
      revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: `  ${PREFIX}\t` }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('a typed prefix longer than any prefix is invalid before anything is read', async () => {
    await expect(
      revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: 'x'.repeat(65) }),
    ).resolves.toEqual({ ok: false, code: 'invalid' });
    expect(h.createAdmin).not.toHaveBeenCalled();
  });

  it("another organization's key: not found, nothing written", async () => {
    await expect(
      revokeOrgApiKey({ organizationId: ORG, keyId: OTHER_KEY, confirmPrefix: 'sk_live_99999999' }),
    ).resolves.toEqual({ ok: false, code: 'key_not_found' });
    expect(db.api_keys.find((r) => r.id === OTHER_KEY)!.revoked_at).toBeNull();
    expectNothingWritten();
  });

  it('already revoked: refused, nothing written or recorded', async () => {
    Object.assign(keyRow(), { revoked_at: '2026-11-01T00:00:00.000Z' });
    await expect(
      revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX }),
    ).resolves.toEqual({ ok: false, code: 'already_revoked' });
    expectNothingWritten();
  });

  it('revoked by the organization between the read and the write: the write changes nothing, read again, no record', async () => {
    beforeWrite.api_keys = () =>
      Object.assign(keyRow(), { revoked_at: '2026-11-29T11:59:59.000Z' });
    await expect(
      revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX }),
    ).resolves.toEqual({ ok: false, code: 'already_revoked' });
    expect(keyRow().revoked_at).toBe('2026-11-29T11:59:59.000Z');
    expect(inserts()).toEqual([]);
  });

  it('a paused key can be revoked (revoking is final whatever the pause)', async () => {
    await pausedByTool();
    await expect(
      revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('revoked, but the record could not be written: the key IS revoked, and the answer says the record is missing', async () => {
    auditError = { code: '57014', message: 'timeout' };
    await expect(
      revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX }),
    ).resolves.toEqual({ ok: true, recorded: false });
    expect(keyRow().revoked_at).not.toBeNull();
  });

  it('refused vs no answer', async () => {
    failWrite.api_keys = () => ({ data: null, error: { code: '42501', message: 'x' } });
    await expect(
      revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX }),
    ).resolves.toEqual({ ok: false, code: 'write_failed' });
    expect(inserts()).toEqual([]);
    failWrite.api_keys = () => 'throw';
    await expect(
      revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX }),
    ).resolves.toEqual({ ok: false, code: 'revoke_unknown', recorded: true });
    expect(inserts()).toEqual([
      expect.objectContaining({
        action: 'api_key_revoked_by_platform',
        detail: { outcome: 'unknown', step: 'revoke', key_id: KEY, prefix: PREFIX },
      }),
    ]);
  });
});

// ── T6: require ───────────────────────────────────────────────────────────

describe('requireOrgAuthenticator (T6): the typed name, then one guarded write', () => {
  it('raises the rule where it still holds the rule read; ONE record { previous_policy }', async () => {
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    ).resolves.toEqual({ ok: true, recorded: true, previousPolicy: 'admins_required' });
    expect(orgRow().mfa_policy).toBe('all_required');
    expect(orgWrites()[0]!.ops).toEqual([
      ['update', [{ mfa_policy: 'all_required' }]],
      ['eq', ['id', ORG]],
      ['eq', ['mfa_policy', 'admins_required']],
      ['select', ['id']],
    ]);
    // ONE row for a raise that took effect, written BEFORE the change.
    expect(inserts()).toEqual([
      expect.objectContaining({
        action: 'org_mfa_required',
        target_organization_id: ORG,
        target_user_id: null,
        detail: { previous_policy: 'admins_required', press_id: PRESS },
      }),
    ]);
    expect(orderOf().map((q) => q.table)).toEqual(['platform_admin_audit', 'organizations']);
    // The other organization is untouched.
    expect(db.organizations.find((r) => r.id === OTHER_ORG)!.mfa_policy).toBe('optional');
  });

  it('what was TYPED is compared: trimmed, case aside; anything else refused with nothing written', async () => {
    for (const typed of ['Example Learning', 'Other Example Co', '', 'Example  Learning Co']) {
      await expect(
        requireOrgAuthenticator({ organizationId: ORG, confirmName: typed }),
      ).resolves.toEqual({ ok: false, code: 'name_mismatch' });
    }
    expectNothingWritten();
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: '  example LEARNING co ' }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('already Required for everyone: refused, nothing written', async () => {
    orgRow().mfa_policy = 'all_required';
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    ).resolves.toEqual({ ok: false, code: 'already_required' });
    expectNothingWritten();
  });

  it('the record REFUSED, or no answer: the rule is not touched, and the two are told apart', async () => {
    auditError = { code: '23514', message: 'check constraint' };
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    ).resolves.toEqual({ ok: false, code: 'record_refused' });
    auditError = { message: 'fetch failed' };
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    ).resolves.toEqual({ ok: false, code: 'record_no_answer' });
    expect(orgWrites()).toEqual([]);
    expect(orgRow().mfa_policy).toBe('admins_required');
    expect(db.audit_logs).toEqual([]);
  });

  it('the record written but the rule changed meanwhile (zero rows): NOT raised; a compensating record; TWO rows in all', async () => {
    beforeWrite.organizations = () => {
      orgRow().mfa_policy = 'optional';
    };
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    ).resolves.toEqual({ ok: false, code: 'changed' });
    expect(orgRow().mfa_policy).toBe('optional');
    expect(inserts()).toEqual([
      expect.objectContaining({
        action: 'org_mfa_required',
        detail: { previous_policy: 'admins_required', press_id: PRESS },
      }),
      expect.objectContaining({
        action: 'org_mfa_requirement_restored',
        detail: { restored_policy: 'admins_required', by: 'not_applied', press_id: PRESS },
      }),
    ]);
    // The raise reads as closed: nothing to restore.
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: false,
      code: 'not_raised',
    });
  });

  it('no such organization, one that cannot be read, a rule that is not one of the three: nothing written', async () => {
    await expect(
      requireOrgAuthenticator({
        organizationId: '0c000000-0000-4000-8000-000000000009',
        confirmName: 'Example Learning Co',
      }),
    ).resolves.toEqual({ ok: false, code: 'org_not_found' });
    failRead.organizations = () => ({ data: null, error: { code: '57014' } });
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    ).resolves.toEqual({ ok: false, code: 'not_checked' });
    failRead = {};
    orgRow().mfa_policy = 'strict';
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    ).resolves.toEqual({ ok: false, code: 'not_checked' });
    expectNothingWritten();
  });

  it('refused vs no answer', async () => {
    failWrite.organizations = () => ({ data: null, error: { code: '23514', message: 'x' } });
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    ).resolves.toEqual({ ok: false, code: 'write_failed' });
    expect(inserts().map((r) => r.action)).toEqual([
      'org_mfa_required',
      'org_mfa_requirement_restored',
    ]);
    db.platform_admin_audit = [];
    failWrite.organizations = () => ({ data: null, error: { message: 'aborted' } });
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    ).resolves.toEqual({ ok: false, code: 'require_unknown', recorded: true });
    expect(inserts()).toEqual([
      expect.objectContaining({
        action: 'org_mfa_required',
        detail: { previous_policy: 'admins_required', press_id: PRESS },
      }),
      expect.objectContaining({
        action: 'org_mfa_required',
        detail: {
          outcome: 'unknown',
          step: 'require',
          previous_policy: 'admins_required',
          press_id: PRESS,
        },
      }),
    ]);
  });
});

// ── T6: restore ───────────────────────────────────────────────────────────

async function raisedByTool() {
  await expect(
    requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
  ).resolves.toMatchObject({ ok: true });
  vi.setSystemTime(Date.now() + 60_000);
  queries = [];
}

describe('restoreOrgAuthenticatorRule (T6): the newest raise, untouched since, put back', () => {
  it('puts the previous rule back where it is still Required for everyone; ONE record { restored_policy }', async () => {
    await raisedByTool();
    const before = db.platform_admin_audit.length;
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: true,
      recorded: true,
      restoredPolicy: 'admins_required',
    });
    expect(orgRow().mfa_policy).toBe('admins_required');
    expect(orgWrites()[0]!.ops).toEqual([
      ['update', [{ mfa_policy: 'admins_required' }]],
      ['eq', ['id', ORG]],
      ['eq', ['mfa_policy', 'all_required']],
      ['select', ['id']],
    ]);
    expect(db.platform_admin_audit.slice(before)).toEqual([
      expect.objectContaining({
        action: 'org_mfa_requirement_restored',
        target_organization_id: ORG,
        detail: { restored_policy: 'admins_required', press_id: PRESS },
      }),
    ]);
  });

  it('raised, restored, raised again: the newest raise is restored, to ITS previous rule', async () => {
    await raisedByTool();
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toMatchObject({
      ok: true,
    });
    vi.setSystemTime(Date.now() + 60_000);
    // The organization lowers it itself (its own audit row), then the platform raises again.
    orgRow().mfa_policy = 'optional';
    db.audit_logs.push({
      organization_id: ORG,
      event: 'organization.mfa_policy.changed',
      created_at: now(),
    });
    vi.setSystemTime(Date.now() + 60_000);
    await raisedByTool();
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toMatchObject({
      ok: true,
      restoredPolicy: 'optional',
    });
    expect(orgRow().mfa_policy).toBe('optional');
  });

  it('never raised, or already restored: nothing to restore, nothing written', async () => {
    orgRow().mfa_policy = 'all_required';
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: false,
      code: 'not_raised',
    });
    orgRow().mfa_policy = 'admins_required';
    await raisedByTool();
    await restoreOrgAuthenticatorRule({ organizationId: ORG });
    queries = [];
    const before = db.platform_admin_audit.length;
    orgRow().mfa_policy = 'all_required';
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: false,
      code: 'not_raised',
    });
    expect(orgWrites()).toEqual([]);
    expect(db.platform_admin_audit.length).toBe(before);
  });

  it('the organization changed its rule after the raise (lowered it, or lowered and raised it again): never overwritten', async () => {
    await raisedByTool();
    // Its admin lowers it (0467's trigger records it).
    orgRow().mfa_policy = 'optional';
    db.audit_logs.push({
      organization_id: ORG,
      event: 'organization.mfa_policy.changed',
      created_at: now(),
    });
    const before = db.platform_admin_audit.length;
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: false,
      code: 'policy_changed',
    });
    // ...and sets everyone again, on purpose.
    vi.setSystemTime(Date.now() + 1000);
    orgRow().mfa_policy = 'all_required';
    db.audit_logs.push({
      organization_id: ORG,
      event: 'organization.mfa_policy.changed',
      created_at: now(),
    });
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: false,
      code: 'policy_changed',
    });
    expect(orgRow().mfa_policy).toBe('all_required');
    expect(orgWrites()).toEqual([]);
    expect(db.platform_admin_audit.length).toBe(before);
    // The later change was looked for in the organization's own audit log, after the raise.
    const look = queries.find((q) => q.table === 'audit_logs')!;
    expect(look.ops).toContainEqual(['eq', ['organization_id', ORG]]);
    expect(look.ops).toContainEqual(['eq', ['event', 'organization.mfa_policy.changed']]);
    expect(look.ops.find(([m]) => m === 'gt')?.[1][0]).toBe('created_at');
  });

  it("the raise's own change (its row is later than the platform's record, written by the service role with no actor) does not count as a later change", async () => {
    await raisedByTool();
    expect(db.audit_logs).toHaveLength(1);
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toMatchObject({
      ok: true,
    });
  });

  it('a restore that got NO ANSWER does not close the raise', async () => {
    await raisedByTool();
    db.platform_admin_audit.push(
      trail('org_mfa_requirement_restored', Date.now() - 1000, {
        outcome: 'unknown',
        step: 'restore',
        restored_policy: 'admins_required',
      }),
    );
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toMatchObject({
      ok: true,
    });
  });

  it('a raise that got no answer and never acted: nothing to restore', async () => {
    db.platform_admin_audit.push(
      trail('org_mfa_required', T0 - 1000, {
        outcome: 'unknown',
        step: 'require',
        previous_policy: 'admins_required',
      }),
    );
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: false,
      code: 'not_raised',
    });
    expectNothingWritten();
  });

  it('restored, but the record could not be written: the rule is back, said, and not restorable twice', async () => {
    await raisedByTool();
    auditError = { code: '57014', message: 'timeout' };
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: true,
      recorded: false,
      restoredPolicy: 'admins_required',
    });
    expect(orgRow().mfa_policy).toBe('admins_required');
  });

  it('a concurrent change between the read and the write: nothing written, no record', async () => {
    await raisedByTool();
    beforeWrite.organizations = () => {
      orgRow().mfa_policy = 'optional';
    };
    const before = db.platform_admin_audit.length;
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: false,
      code: 'changed',
    });
    expect(orgRow().mfa_policy).toBe('optional');
    expect(db.platform_admin_audit.length).toBe(before);
  });

  it("two Require presses at once (one applied, one not applied): Restore is offered with the APPLIED press's previous rule and closes that press", async () => {
    const pressA = '0c000000-0000-4000-8000-0000000000e1';
    // B reads the rule, writes its record, and finds the rule already raised by A.
    beforeWrite.organizations = () => {
      beforeWrite = {};
      db.platform_admin_audit.push(
        trail('org_mfa_required', Date.now(), {
          previous_policy: 'admins_required',
          press_id: pressA,
        }),
      );
      tick();
      orgRow().mfa_policy = 'all_required';
      db.audit_logs.push({
        organization_id: ORG,
        event: 'organization.mfa_policy.changed',
        user_id: null,
        made_as: 'service_role',
        before_policy: 'admins_required',
        after_policy: 'all_required',
        created_at: now(),
      });
      tick();
    };
    await expect(
      requireOrgAuthenticator({ organizationId: ORG, confirmName: 'Example Learning Co' }),
    ).resolves.toEqual({ ok: false, code: 'changed' });
    vi.setSystemTime(Date.now() + 60_000);
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: true,
      recorded: true,
      restoredPolicy: 'admins_required',
    });
    expect(orgRow().mfa_policy).toBe('admins_required');
    expect(db.platform_admin_audit.at(-1)!.detail).toEqual({
      restored_policy: 'admins_required',
      press_id: pressA,
    });
  });

  it('no organization, and a read that fails', async () => {
    await expect(
      restoreOrgAuthenticatorRule({ organizationId: '0c000000-0000-4000-8000-000000000009' }),
    ).resolves.toEqual({ ok: false, code: 'org_not_found' });
    failRead.platform_admin_audit = () => ({ data: null, error: { code: '57014' } });
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: false,
      code: 'not_checked',
    });
    expectNothingWritten();
  });

  it('NO ANSWER: unknown, ONE record of the attempt', async () => {
    await raisedByTool();
    failWrite.organizations = () => 'throw';
    const before = db.platform_admin_audit.length;
    await expect(restoreOrgAuthenticatorRule({ organizationId: ORG })).resolves.toEqual({
      ok: false,
      code: 'restore_unknown',
      recorded: true,
    });
    expect(db.platform_admin_audit.slice(before)).toEqual([
      expect.objectContaining({
        action: 'org_mfa_requirement_restored',
        detail: {
          outcome: 'unknown',
          step: 'restore',
          restored_policy: 'admins_required',
          press_id: PRESS,
        },
      }),
    ]);
  });
});

// ── What never leaves the server ──────────────────────────────────────────

describe("a key's hash", () => {
  it('is never selected: every api_keys read names its columns, and none is key_hash', async () => {
    expect(KEY_TOOL_COLUMNS).not.toContain('key_hash');
    expect(KEY_TOOL_COLUMNS).not.toContain('*');
    await pauseOrgApiKey({ organizationId: ORG, keyId: KEY });
    vi.setSystemTime(Date.now() + 60_000);
    await releaseOrgApiKey({ organizationId: ORG, keyId: KEY });
    await revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX });
    const selects = queries
      .filter((q) => q.table === 'api_keys')
      .flatMap((q) => q.ops.filter(([m]) => m === 'select').map(([, a]) => String(a[0])));
    expect(selects.length).toBeGreaterThan(0);
    for (const s of selects) {
      expect(s).not.toContain('key_hash');
      expect(s).not.toContain('*');
    }
  });

  it('is never in an answer, a report, a log line or a record, even when the database hands it back', async () => {
    // A database that returns every column, key_hash too.
    const results: unknown[] = [];
    failRead.api_keys = () => ({ data: { ...keyRow() }, error: null });
    results.push(await pauseOrgApiKey({ organizationId: ORG, keyId: KEY }));
    failRead = {};
    vi.setSystemTime(Date.now() + 60_000);
    results.push(await releaseOrgApiKey({ organizationId: ORG, keyId: KEY }));
    failWrite.api_keys = () => ({ data: null, error: { code: 'XX000', message: HASH } });
    results.push(await revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX }));
    failWrite.api_keys = () => 'throw';
    results.push(await revokeOrgApiKey({ organizationId: ORG, keyId: KEY, confirmPrefix: PREFIX }));
    const outside = JSON.stringify({
      results,
      reports: h.report.mock.calls,
      logs: consoleSpies.map((s) => s.mock.calls),
      audit: db.platform_admin_audit,
    });
    expect(outside).not.toContain(HASH);
    expect(outside).not.toContain('key_hash');
  });
});
