/**
 * Removing or regenerating a request link retires every form of its URL,
 * including the organization-level one (organizations.public_request_token_hash,
 * which the General request link shares since 0261).
 *
 * The stubs here answer from one small in-memory table set and honour the
 * filters each write carries, so a compare-and-set that does not match
 * really changes nothing. Two changes to the same link at once are played
 * by letting a second change land between the first one's steps.
 */
import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({
  unstable_cache: vi.fn((fn: unknown) => fn),
  revalidateTag: vi.fn(),
}));

vi.mock('@/server/services/audit', () => ({
  audit: vi.fn(async () => undefined),
}));

const { createAdminClientMock } = vi.hoisted(() => ({ createAdminClientMock: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: createAdminClientMock,
}));

import { makeServiceContext, makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

import { audit } from './audit';
import { resolvePublicRequestToken } from './public-catalog';
import { PublicLinksService } from './public-links';

const ORG_ID = 'org-test';
const LINK_ID = '33333333-3333-4333-8333-333333333333';
const OLD_TOKEN = 'e'.repeat(64);
const UNKNOWN_TOKEN = 'f'.repeat(64);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

interface FakeLink {
  id: string;
  organization_id: string;
  token_hash: string;
}

interface FakeDb {
  orgHash: string | null;
  link: FakeLink | null;
  /** Runs once, right after the organization column write is applied. */
  afterOrgWrite: (() => void) | null;
  /** Makes the next link write fail with a database error. */
  failLinkWrite: boolean;
}

function eqFilters(call: MockCall): Map<string, unknown> {
  const out = new Map<string, unknown>();
  call.methods.forEach((m, i) => {
    if (m === 'eq') {
      const [col, val] = call.args[i] as [string, unknown];
      out.set(col, val);
    }
  });
  return out;
}

function argsOf(call: MockCall, method: string): unknown[] {
  const i = call.methods.indexOf(method);
  return i >= 0 ? (call.args[i] as unknown[]) : [];
}

function linkMatches(db: FakeDb, f: Map<string, unknown>): boolean {
  const l = db.link;
  if (!l) return false;
  for (const [col, val] of f) {
    if ((l as unknown as Record<string, unknown>)[col] !== val) return false;
  }
  return true;
}

/** The full link row the service and the resolver read. */
function linkRow(l: FakeLink) {
  return {
    ...l,
    name: 'General request link',
    instructions: null,
    active: true,
    expires_at: null,
    available_from: null,
    available_until: null,
    availability_display: 'exact',
    books_enabled: true,
    items_enabled: false,
    include_public_pool: false,
    default_max_qty: null,
  };
}

function results(db: FakeDb) {
  return {
    'public_request_links.select': (call: MockCall) => {
      const f = eqFilters(call);
      return { data: linkMatches(db, f) ? [linkRow(db.link!)] : [], error: null };
    },
    'public_request_links.update': (call: MockCall) => {
      if (db.failLinkWrite) return { data: null, error: { message: 'write failed' } };
      const f = eqFilters(call);
      if (!linkMatches(db, f)) return { data: [], error: null };
      const patch = argsOf(call, 'update')[0] as { token_hash: string };
      db.link = { ...db.link!, token_hash: patch.token_hash };
      return { data: [{ id: db.link.id }], error: null };
    },
    'public_request_links.delete': (call: MockCall) => {
      if (db.failLinkWrite) return { data: null, error: { message: 'write failed' } };
      const f = eqFilters(call);
      if (!linkMatches(db, f)) return { data: [], error: null };
      const id = db.link!.id;
      db.link = null;
      return { data: [{ id }], error: null };
    },
    'organizations.select': (call: MockCall) => {
      const f = eqFilters(call);
      if (f.has('id') && f.get('id') !== ORG_ID) return { data: [], error: null };
      if (f.has('public_request_token_hash') && f.get('public_request_token_hash') !== db.orgHash) {
        return { data: [], error: null };
      }
      return {
        data: [{ id: ORG_ID, name: 'Example Academy', logo_url: null, public_request_blurb: null }],
        error: null,
      };
    },
    'organizations.update': (call: MockCall) => {
      const f = eqFilters(call);
      if (f.get('id') !== ORG_ID || f.get('public_request_token_hash') !== db.orgHash) {
        return { data: [], error: null };
      }
      const patch = argsOf(call, 'update')[0] as { public_request_token_hash: string | null };
      db.orgHash = patch.public_request_token_hash;
      const after = db.afterOrgWrite;
      db.afterOrgWrite = null;
      after?.();
      return { data: [{ id: ORG_ID }], error: null };
    },
    'organization_modules.select': {
      data: [{ module_id: 'public_requests' }],
      error: null,
    },
  };
}

/** One table set; the member's client and the service-role client both read it. */
function setUp(opts: { orgHash: string | null; role?: 'admin' | 'manager' }) {
  const db: FakeDb = {
    orgHash: opts.orgHash,
    link: { id: LINK_ID, organization_id: ORG_ID, token_hash: sha256(OLD_TOKEN) },
    afterOrgWrite: null,
    failLinkWrite: false,
  };
  const userStub = makeSupabaseStub(results(db));
  const adminStub = makeSupabaseStub(results(db));
  createAdminClientMock.mockReturnValue(adminStub.client);
  const ctx = makeServiceContext(userStub.client, {
    organizationId: ORG_ID,
    ...(opts.role === 'manager'
      ? { role: 'manager' as const, permissions: new Set(['public_links:manage']) }
      : {}),
  });
  return { db, userStub, adminStub, svc: new PublicLinksService(ctx) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('rotateToken and the organization-level form', () => {
  it('General link: the column moves with the link; the old token resolves to nothing, the new one to the link', async () => {
    const { db, svc } = setUp({ orgHash: sha256(OLD_TOKEN) });

    const { token } = await svc.rotateToken(LINK_ID);

    expect(db.orgHash).toBe(sha256(token));
    expect(db.link!.token_hash).toBe(sha256(token));
    await expect(resolvePublicRequestToken(OLD_TOKEN)).resolves.toBeNull();
    await expect(resolvePublicRequestToken(token)).resolves.toMatchObject({
      link: { id: LINK_ID },
    });
  });

  it('another link: the column keeps its own value (the compare-and-set matches no row)', async () => {
    const otherHash = sha256('0'.repeat(64));
    const { db, adminStub, svc } = setUp({ orgHash: otherHash });

    const { token } = await svc.rotateToken(LINK_ID);

    expect(db.orgHash).toBe(otherHash);
    expect(db.link!.token_hash).toBe(sha256(token));
    expect(adminStub.chainArgs.get('organizations.update')).toContainEqual([
      'public_request_token_hash',
      sha256(OLD_TOKEN),
    ]);
    const extra = vi.mocked(audit).mock.calls[0]![0].extra as Record<string, unknown>;
    expect(extra).not.toHaveProperty('organization_token');
  });

  it('a member below admin who manages links moves the column too', async () => {
    const { db, svc } = setUp({ orgHash: sha256(OLD_TOKEN), role: 'manager' });

    const { token } = await svc.rotateToken(LINK_ID);

    expect(db.orgHash).toBe(sha256(token));
  });

  it('the link write matches the hash it read: when another change lands first, this one is refused, hands out no token, and leaves the column on a hash nobody was shown', async () => {
    const { db, svc } = setUp({ orgHash: sha256(OLD_TOKEN) });
    const winnerHash = sha256('1'.repeat(64));
    // Another new address for the same link lands between this change's
    // column write and its link write (its own column write matched nothing).
    db.afterOrgWrite = () => {
      db.link = { ...db.link!, token_hash: winnerHash };
    };
    const columnBefore = db.orgHash;

    await expect(svc.rotateToken(LINK_ID)).rejects.toMatchObject({
      code: 'conflict',
      message: 'Public link not found or already changed.',
    });

    expect(db.link!.token_hash).toBe(winnerHash);
    expect(db.orgHash).not.toBe(columnBefore);
    expect(db.orgHash).not.toBe(winnerHash);
    await expect(resolvePublicRequestToken(OLD_TOKEN)).resolves.toBeNull();
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });

  it('when the link was removed in between, the change is refused and the old token resolves to nothing', async () => {
    const { db, svc } = setUp({ orgHash: sha256(OLD_TOKEN) });
    db.afterOrgWrite = () => {
      db.link = null;
    };

    await expect(svc.rotateToken(LINK_ID)).rejects.toMatchObject({ code: 'conflict' });

    await expect(resolvePublicRequestToken(OLD_TOKEN)).resolves.toBeNull();
  });

  it('a failed link write after the column moved is refused; the column is not put back, and the old token still opens only through the link row', async () => {
    const { db, svc } = setUp({ orgHash: sha256(OLD_TOKEN) });
    db.failLinkWrite = true;

    await expect(svc.rotateToken(LINK_ID)).rejects.toMatchObject({ code: 'internal_error' });

    expect(db.orgHash).not.toBe(sha256(OLD_TOKEN));
    expect(db.orgHash).toMatch(/^[0-9a-f]{64}$/);
    expect(db.link!.token_hash).toBe(sha256(OLD_TOKEN));
    await expect(resolvePublicRequestToken(OLD_TOKEN)).resolves.toMatchObject({
      link: { id: LINK_ID },
    });
  });
});

describe('remove and the organization-level form', () => {
  it('General link: the column is cleared with the link; the old token answers exactly like a token that never existed', async () => {
    const { db, svc } = setUp({ orgHash: sha256(OLD_TOKEN) });
    await expect(resolvePublicRequestToken(OLD_TOKEN)).resolves.not.toBeNull();

    await svc.remove(LINK_ID);

    expect(db.orgHash).toBeNull();
    expect(db.link).toBeNull();
    const retired = await resolvePublicRequestToken(OLD_TOKEN);
    const unknown = await resolvePublicRequestToken(UNKNOWN_TOKEN);
    expect(retired).toBeNull();
    expect(retired).toEqual(unknown);
  });

  it('another link: removed, and the column keeps its own value', async () => {
    const otherHash = sha256('0'.repeat(64));
    const { db, svc } = setUp({ orgHash: otherHash });

    await svc.remove(LINK_ID);

    expect(db.link).toBeNull();
    expect(db.orgHash).toBe(otherHash);
  });

  it('a member below admin who manages links clears the column too', async () => {
    const { db, svc } = setUp({ orgHash: sha256(OLD_TOKEN), role: 'manager' });

    await svc.remove(LINK_ID);

    expect(db.orgHash).toBeNull();
  });

  it('when the link got a new address in between, the removal is refused and the link keeps working under that address only', async () => {
    const { db, svc } = setUp({ orgHash: sha256(OLD_TOKEN) });
    const winnerToken = '2'.repeat(64);
    db.afterOrgWrite = () => {
      db.link = { ...db.link!, token_hash: sha256(winnerToken) };
    };

    await expect(svc.remove(LINK_ID)).rejects.toMatchObject({
      code: 'conflict',
      message: 'Public link not found or already changed.',
    });

    expect(db.link).not.toBeNull();
    expect(db.orgHash).toBeNull();
    await expect(resolvePublicRequestToken(OLD_TOKEN)).resolves.toBeNull();
    await expect(resolvePublicRequestToken(winnerToken)).resolves.toMatchObject({
      link: { id: LINK_ID },
    });
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });

  it('a failed link delete after the column was cleared is refused; the link still works through its row', async () => {
    const { db, svc } = setUp({ orgHash: sha256(OLD_TOKEN) });
    db.failLinkWrite = true;

    await expect(svc.remove(LINK_ID)).rejects.toMatchObject({ code: 'internal_error' });

    expect(db.orgHash).toBeNull();
    await expect(resolvePublicRequestToken(OLD_TOKEN)).resolves.toMatchObject({
      link: { id: LINK_ID },
    });
  });
});
