import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/lib/auth/warehouse', () => {
  class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
  }
  return {
    getWarehouseAccess: vi.fn(async () => ({
      readableIds: [],
      writableIds: [],
      hasAllAccess: true,
      primaryWarehouseId: null,
    })),
    assertWarehouseAccess: vi.fn(async (wh: string) => {
      if (wh !== 'wh-a') throw new ForbiddenError('No access to that warehouse.');
    }),
    forcedWarehouseId: vi.fn(async () => null),
    ForbiddenError,
  };
});
vi.mock('@/lib/auth/session', () => ({ requireOrgContext: vi.fn() }));
vi.mock('@/lib/dashboard/cached-org', () => ({
  getCachedOrgTimezone: vi.fn(async () => 'America/Los_Angeles'),
}));
vi.mock('./lib/count-read-scope', () => ({
  readCountScope: vi.fn(async () => ({ kind: 'all' })),
}));
vi.mock('@/lib/auth/count-read-scope', async (orig) => ({
  ...(await orig<object>()),
  mayReadCount: vi.fn(() => true),
}));
const admin = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => admin.client }));

import { audit } from './audit';
import { CycleCountsService } from './cycle-counts';

const HEADER = { id: 'cc-1', warehouse_id: 'wh-a', assigned_to: null, status: 'completed' };
const PROFILE = { full_name: 'Sam Example', email: 'sam@example.test' };

function member(header: unknown = HEADER) {
  return makeSupabaseStub({
    'cycle_counts.select': { data: header, error: null },
    'user_profiles.select': { data: PROFILE, error: null },
  });
}
function svc(
  stub: ReturnType<typeof makeSupabaseStub>,
  role: 'staff' | 'viewer' | 'manager' = 'staff',
  org = 'org-test',
) {
  return new CycleCountsService(makeServiceContext(stub.client, { role, organizationId: org }));
}

beforeEach(() => {
  vi.clearAllMocks();
  admin.client = null;
});

describe('addNote', () => {
  it('appends a stamped paragraph, keeps the earlier text byte for byte, writes with the admin client on id, organization and closed status, and audits the length only', async () => {
    const earlier = 'Count notes\nline two  \n\nold';
    const a = makeSupabaseStub({
      'cycle_counts.select': { data: { notes: earlier, updated_at: 'T1' }, error: null },
      'cycle_counts.update': { data: { id: 'cc-1' }, error: null },
    });
    admin.client = a.client;
    const out = await svc(member()).addNote('cc-1', '  Found two more <i>boxes</i>  ');
    expect(out.notes.startsWith(`${earlier}\n\n[`)).toBe(true);
    expect(out.notes).toMatch(/\] Found two more <i>boxes<\/i>$/);
    expect(out.notes).toMatch(
      /\[[A-Z][a-z]{2} \d{1,2}, 2\d{3}, \d{1,2}:\d{2}\s?[AP]M [A-Z]{3,4} · Sam Example\]/,
    );
    const upd = a.chainArgsAll.get('cycle_counts.update')?.[0];
    expect(upd).toEqual(
      expect.arrayContaining([
        ['organization_id', 'org-test'],
        ['id', 'cc-1'],
        ['updated_at', 'T1'],
      ]),
    );
    expect(a.chainArgsAll.get('cycle_counts.update')?.[0]).toBeDefined();
    expect(audit).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(audit).mock.calls[0]![0];
    expect(payload).toMatchObject({
      event: 'cycle_count.note_added',
      entityId: 'cc-1',
      extra: { length: 'Found two more <i>boxes</i>'.length },
    });
    expect(JSON.stringify(payload)).not.toContain('boxes');
  });

  it('a count with no notes yet gets the stamped note alone', async () => {
    admin.client = makeSupabaseStub({
      'cycle_counts.select': { data: { notes: null, updated_at: 'T1' }, error: null },
      'cycle_counts.update': { data: { id: 'cc-1' }, error: null },
    }).client;
    const out = await svc(member({ ...HEADER, status: 'canceled' })).addNote('cc-1', 'x');
    expect(out.notes).toMatch(/^\[.* · Sam Example\] x$/);
  });

  it('folds blank lines inside a note, so one note is never read as two', async () => {
    admin.client = makeSupabaseStub({
      'cycle_counts.select': { data: { notes: null, updated_at: 'T1' }, error: null },
      'cycle_counts.update': { data: { id: 'cc-1' }, error: null },
    }).client;
    const out = await svc(member()).addNote(
      'cc-1',
      'first line\r\n\r\n\n[Jan 1, 2026 · Someone Else] second',
    );
    expect(out.notes).not.toContain('\n\n');
    expect(out.notes).toMatch(
      /^\[.* · Sam Example\] first line\n\[Jan 1, 2026 · Someone Else\] second$/,
    );
  });

  it('refuses a viewer, an open count, a warehouse the person cannot write, an empty or too long note, and another organization', async () => {
    admin.client = makeSupabaseStub({}).client;
    await expect(svc(member(), 'viewer').addNote('cc-1', 'x')).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(
      svc(member({ ...HEADER, status: 'in_progress' })).addNote('cc-1', 'x'),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      svc(member({ ...HEADER, warehouse_id: 'wh-b' })).addNote('cc-1', 'x'),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(svc(member()).addNote('cc-1', '   ')).rejects.toMatchObject({
      code: 'validation_error',
    });
    await expect(svc(member()).addNote('cc-1', 'a'.repeat(1001))).rejects.toMatchObject({
      code: 'validation_error',
    });
    const other = member(null);
    await expect(svc(other, 'staff', 'org-B').addNote('cc-1', 'x')).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(other.chainArgsAll.get('cycle_counts.select')?.[0]).toEqual(
      expect.arrayContaining([['organization_id', 'org-B']]),
    );
    expect(audit).not.toHaveBeenCalled();
  });

  it('refuses a note that would take the notes past 8000 characters', async () => {
    admin.client = makeSupabaseStub({
      'cycle_counts.select': { data: { notes: 'a'.repeat(7950), updated_at: 'T1' }, error: null },
    }).client;
    await expect(svc(member()).addNote('cc-1', 'b'.repeat(100))).rejects.toMatchObject({
      code: 'validation_error',
      message: expect.stringContaining('too many notes'),
    });
  });

  it('two people adding at once: the first write finds the row changed, reads again and builds on the other note; a second miss is a conflict', async () => {
    let reads = 0;
    let writes = 0;
    admin.client = makeSupabaseStub({
      'cycle_counts.select': () => {
        reads += 1;
        return {
          data:
            reads === 1
              ? { notes: 'A', updated_at: 'T1' }
              : { notes: 'A\n\n[x] other', updated_at: 'T2' },
          error: null,
        };
      },
      'cycle_counts.update': () => {
        writes += 1;
        return { data: writes === 1 ? null : { id: 'cc-1' }, error: null };
      },
    }).client;
    const out = await svc(member()).addNote('cc-1', 'mine');
    expect(out.notes.startsWith('A\n\n[x] other\n\n[')).toBe(true);
    expect(reads).toBe(2);

    reads = 0;
    admin.client = makeSupabaseStub({
      'cycle_counts.select': { data: { notes: 'A', updated_at: 'T1' }, error: null },
      'cycle_counts.update': { data: null, error: null },
    }).client;
    await expect(svc(member()).addNote('cc-1', 'mine')).rejects.toMatchObject({ code: 'conflict' });
  });
});
