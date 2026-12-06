import { beforeEach, describe, expect, it, vi } from 'vitest';

const { ceiling, reportError, audit } = vi.hoisted(() => ({
  ceiling: { value: 10_000 },
  reportError: vi.fn(async (..._args: unknown[]) => {}),
  audit: vi.fn(async (..._args: unknown[]) => undefined),
}));

vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('./audit', () => ({ audit }));
vi.mock('./lib/lookup-ceiling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/lookup-ceiling')>()),
  get LOOKUP_ROW_CEILING() {
    return ceiling.value;
  },
}));

import {
  callArgs,
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
} from '@/test/supabase-mock';

import { UserCategoriesService } from './user-categories';

/**
 * A viewer's category grants, read past PostgREST's 1000-row max_rows
 * (docket B90, part 4).
 *
 * Every grant reader was one unranged read, cut at 1000 rows with no error.
 * The Category access save compared the new set with that cut prior set: with
 * more than 1000 grants, unticking a grant past the cut made the two sets
 * look equal, so the save skipped the write and the viewer KEPT a category the
 * admin removed; and a failed prior read read as "no grants", so Clear all on
 * a restricted viewer wrote nothing and still answered ok. The readers are now
 * paged (by id) up to LOOKUP_ROW_CEILING plus one row.
 */

const ORG = 'org-test';
const VIEWER = '00000000-0000-4000-8000-00000000beef';
const cat = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

function grants(n: number, over: Record<string, unknown> = {}) {
  return Array.from({ length: n }, (_, i) => ({
    id: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`,
    user_id: VIEWER,
    organization_id: ORG,
    category_id: cat(i),
    ...over,
  }));
}

function svcFor(rows: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
  const stub = makeSupabaseStub({
    'organization_members.select': {
      data: [{ organization_id: ORG, role: 'viewer' }],
      error: null,
    },
    'user_category_assignments.select': servedLikePostgrest(rows),
    'rpc:set_user_category_access': { data: null, error: null },
    ...(extra as Record<string, never>),
  });
  const svc = new UserCategoriesService(makeServiceContext(stub.client) as never);
  return { stub, svc };
}

const auditExtra = () =>
  (audit.mock.calls[0]?.[0] as { extra: Record<string, unknown> } | undefined)?.extra;

beforeEach(() => {
  ceiling.value = 10_000;
  reportError.mockClear();
  audit.mockClear();
});

describe('setUserCategoryAccess reads every prior grant', () => {
  it('revokes a grant past the first 1000 when it is unticked', async () => {
    const all = grants(1001);
    const { stub, svc } = svcFor(all);
    const keep = all.slice(0, 1000).map((g) => g.category_id);
    await svc.setUserCategoryAccess(VIEWER, keep);
    const calls = stub.rpcCalls.filter((c) => c.name === 'set_user_category_access');
    expect(calls).toHaveLength(1);
    expect((calls[0]!.args as { p_category_ids: string[] }).p_category_ids).toEqual(keep);
    expect(auditExtra()).toMatchObject({ revoked_count: 1, granted_count: 0, prior_complete: true });
  });

  it('1001 grants saved unchanged: writes (the read took two pages) but adds no audit row', async () => {
    // Past one page the prior read is not one snapshot, so the save never
    // trusts it to skip the write (review 1, S1). The RPC replaces the set
    // and 0503's trigger logs only real changes; the app's own audit row is
    // skipped because nothing was granted or revoked.
    const all = grants(1001);
    const { stub, svc } = svcFor(all);
    await svc.setUserCategoryAccess(
      VIEWER,
      all.map((g) => g.category_id),
    );
    expect(stub.rpcCalls.filter((c) => c.name === 'set_user_category_access')).toHaveLength(1);
    expect(audit).not.toHaveBeenCalled();
  });

  it('writes nothing for a set saved unchanged when the prior read fit in one page', async () => {
    const all = grants(999);
    const { stub, svc } = svcFor(all);
    await svc.setUserCategoryAccess(
      VIEWER,
      all.map((g) => g.category_id),
    );
    expect(stub.rpcCalls.filter((c) => c.name === 'set_user_category_access')).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it('still revokes when another change between the two pages makes the sets look equal', async () => {
    // 1500 grants. The admin unticks X (row 1000 by id). Between the save's
    // first and second page, another admin revokes Y (row 200): page 2 then
    // starts one row later and skips X, so the prior set read lacks X and
    // equals the new set. The save must still write.
    let rows = grants(1500);
    const x = rows[1000]!.category_id;
    const y = rows[200]!.id;
    let pagesRead = 0;
    const { stub, svc } = svcFor([], {
      'user_category_assignments.select': (call: MockCall) => {
        const answer = servedLikePostgrest(rows)(call);
        pagesRead += 1;
        if (pagesRead === 1) rows = rows.filter((r) => r.id !== y);
        return answer;
      },
    });
    const next = grants(1500)
      .map((g) => g.category_id)
      .filter((c) => c !== x);
    await svc.setUserCategoryAccess(VIEWER, next);
    const calls = stub.rpcCalls.filter((c) => c.name === 'set_user_category_access');
    expect(calls).toHaveLength(1);
    expect((calls[0]!.args as { p_category_ids: string[] }).p_category_ids).not.toContain(x);
  });

  it('pages the prior read by id, filtered to the viewer and the organization on every page', async () => {
    const { stub, svc } = svcFor(grants(1500));
    await svc.setUserCategoryAccess(VIEWER, []);
    const chains = stub.chainsAll.get('user_category_assignments.select') ?? [];
    const argsAll = stub.chainArgsAll.get('user_category_assignments.select') ?? [];
    expect(chains).toHaveLength(2);
    chains.forEach((methods, p) => {
      const call: MockCall = {
        table: 'user_category_assignments',
        op: 'select',
        methods,
        args: argsAll[p]!,
      };
      const eqs = methods.flatMap((m, i) => (m === 'eq' ? [argsAll[p]![i]] : []));
      expect(eqs).toEqual(
        expect.arrayContaining([
          ['user_id', VIEWER],
          ['organization_id', ORG],
        ]),
      );
      expect(callArgs(call, 'order')?.[0]).toBe('id');
    });
  });

  it('stops with an error and writes nothing when the prior read fails', async () => {
    const { stub, svc } = svcFor([], {
      'user_category_assignments.select': { data: null, error: { message: 'statement timeout' } },
    });
    await expect(svc.setUserCategoryAccess(VIEWER, [])).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect(stub.rpcCalls.filter((c) => c.name === 'set_user_category_access')).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it('stops with an error when the prior read answers with no list', async () => {
    const { stub, svc } = svcFor([], {
      'user_category_assignments.select': { data: null, error: null },
    });
    await expect(svc.setUserCategoryAccess(VIEWER, [])).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect(stub.rpcCalls.filter((c) => c.name === 'set_user_category_access')).toHaveLength(0);
  });

  it('past the ceiling of prior grants, still writes the whole set and marks the audit incomplete', async () => {
    ceiling.value = 1200;
    const all = grants(1300);
    const { stub, svc } = svcFor(all);
    // The same set: with the prior read cut, the save cannot tell, so it writes.
    await svc.setUserCategoryAccess(
      VIEWER,
      all.map((g) => g.category_id),
    );
    expect(stub.rpcCalls.filter((c) => c.name === 'set_user_category_access')).toHaveLength(1);
    expect(auditExtra()).toMatchObject({ prior_complete: false });
  });

  it('keeps at most 1000 ids per audit list, with the counts', async () => {
    const { svc } = svcFor(grants(1200));
    await svc.setUserCategoryAccess(VIEWER, []);
    const extra = auditExtra()!;
    expect(extra.revoked_count).toBe(1200);
    expect(extra.granted_count).toBe(0);
    expect((extra.revoked_ids as string[]).length).toBe(1000);
    expect(extra.ids_truncated).toBe(true);
    expect(extra.category_count).toBe(0);
  });
});

describe('the viewer grant readers', () => {
  it('getGrantedCategoryIdsForViewer returns all 1001 grants', async () => {
    const { svc } = svcFor(grants(1001));
    const ids = await svc.getGrantedCategoryIdsForViewer(VIEWER);
    expect(ids?.size).toBe(1001);
  });

  it('getGrantedCategoryIdsForViewer keeps its own error text on a failed read', async () => {
    const { svc } = svcFor([], {
      'user_category_assignments.select': { data: null, error: { message: 'timeout' } },
    });
    await expect(svc.getGrantedCategoryIdsForViewer(VIEWER)).rejects.toThrow(
      /user_category_assignments read failed: .*timeout/,
    );
  });

  it('getGrantedCategoryIdsForViewer throws past the ceiling, so RLS decides', async () => {
    ceiling.value = 1200;
    const { svc } = svcFor(grants(1300));
    await expect(svc.getGrantedCategoryIdsForViewer(VIEWER)).rejects.toThrow();
  });

  it('getAccessibleCategoryIds returns all 1001 grants, and throws on a failed read', async () => {
    const { svc } = svcFor(grants(1001));
    expect((await svc.getAccessibleCategoryIds(VIEWER))?.size).toBe(1001);
    const failing = svcFor([], {
      'user_category_assignments.select': { data: null, error: { message: 'timeout' } },
    });
    await expect(failing.svc.getAccessibleCategoryIds(VIEWER)).rejects.toThrow();
  });
});
