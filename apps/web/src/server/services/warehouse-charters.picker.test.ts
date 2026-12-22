import { describe, expect, it, vi } from 'vitest';

const { ceiling } = vi.hoisted(() => ({ ceiling: { value: 10_000 } }));
vi.mock('@/server/services/lib/lookup-ceiling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/lib/lookup-ceiling')>()),
  get LOOKUP_ROW_CEILING() {
    return ceiling.value;
  },
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));

import {
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type QueryResult,
} from '@/test/supabase-mock';

import { WarehouseChartersService } from './warehouse-charters';

/**
 * The item forms list a warehouse's charters from its links. A member who
 * works in only some charters is offered only those (the rule the save
 * enforces, canWorkInCharter); managers, admins and owners see every link.
 */

const ORG = 'org-test';
const ME = 'user-test';
const MAIN = 'wh-main';
const ANNEX = 'wh-annex';
const X = 'charter-x';
const Y = 'charter-y';

const LINKS = [
  { organization_id: ORG, warehouse_id: MAIN, charter_id: X },
  { organization_id: ORG, warehouse_id: MAIN, charter_id: Y },
  { organization_id: ORG, warehouse_id: ANNEX, charter_id: X },
];

function serviceFor(
  role: 'owner' | 'admin' | 'manager' | 'staff',
  assignments: Array<{ warehouse_id: string; charter_id: string | null }> | 'unreadable',
) {
  const stub = makeSupabaseStub({
    'warehouse_charters.select': servedLikePostgrest(LINKS),
    'user_warehouse_assignments.select':
      assignments === 'unreadable'
        ? (): QueryResult => ({ data: null, error: { message: 'down' } as never })
        : servedLikePostgrest(assignments.map((a) => ({ user_id: ME, ...a }))),
  });
  const svc = new WarehouseChartersService(
    makeServiceContext(stub.client, { role, organizationId: ORG, userId: ME }) as never,
  );
  return { svc, stub };
}

const keysOf = (pairs: Array<{ warehouse_id: string; charter_id: string }>) =>
  pairs.map((p) => `${p.warehouse_id}/${p.charter_id}`).sort();

describe('WarehouseChartersService.listPairsMayPick', () => {
  it('a manager sees every link and reads no assignments', async () => {
    const { svc, stub } = serviceFor('manager', []);
    const { pairs } = await svc.listPairsMayPick();
    expect(keysOf(pairs)).toEqual(keysOf(LINKS));
    expect(stub.fromCalls).not.toContain('user_warehouse_assignments');
  });

  it('a member on the whole warehouse sees every charter of that warehouse', async () => {
    const { svc } = serviceFor('staff', [{ warehouse_id: MAIN, charter_id: null }]);
    const { pairs } = await svc.listPairsMayPick();
    expect(keysOf(pairs)).toEqual([`${MAIN}/${X}`, `${MAIN}/${Y}`]);
  });

  it('a charter-limited member sees only their own charters', async () => {
    const { svc } = serviceFor('staff', [{ warehouse_id: MAIN, charter_id: Y }]);
    const { pairs } = await svc.listPairsMayPick();
    expect(keysOf(pairs)).toEqual([`${MAIN}/${Y}`]);
  });

  it('rows at warehouse A add nothing at warehouse B', async () => {
    const { svc } = serviceFor('staff', [{ warehouse_id: ANNEX, charter_id: X }]);
    const { pairs } = await svc.listPairsMayPick();
    expect(keysOf(pairs)).toEqual([`${ANNEX}/${X}`]);
  });

  it('keeps the edited record own link, and only that one', async () => {
    const { svc } = serviceFor('staff', [{ warehouse_id: MAIN, charter_id: Y }]);
    const { pairs } = await svc.listPairsMayPick({ keep: { warehouseId: ANNEX, charterId: X } });
    expect(keysOf(pairs)).toEqual([`${ANNEX}/${X}`, `${MAIN}/${Y}`]);
  });

  it('an assignment read that failed narrows nothing: the save still decides', async () => {
    const { svc } = serviceFor('staff', 'unreadable');
    const { pairs } = await svc.listPairsMayPick();
    expect(keysOf(pairs)).toEqual(keysOf(LINKS));
  });

  it('says whether the unnarrowed list stopped at the lookup ceiling, not the narrowed one', async () => {
    const { svc } = serviceFor('staff', [{ warehouse_id: MAIN, charter_id: Y }]);
    expect((await svc.listPairsMayPick()).capped).toBe(false);
    ceiling.value = 3;
    try {
      const cut = await svc.listPairsMayPick();
      expect(cut.pairs).toHaveLength(1);
      expect(cut.capped).toBe(true);
    } finally {
      ceiling.value = 10_000;
    }
  });
});

describe('WarehouseChartersService.charterChooser', () => {
  it('is null for a manager, admin or owner and reads no assignments', async () => {
    for (const role of ['owner', 'admin', 'manager'] as const) {
      const { svc, stub } = serviceFor(role, []);
      expect(await svc.charterChooser()).toBeNull();
      expect(stub.fromCalls).not.toContain('user_warehouse_assignments');
    }
  });

  it('is the role and own assignment rows for a member', async () => {
    const { svc } = serviceFor('staff', [{ warehouse_id: MAIN, charter_id: Y }]);
    expect(await svc.charterChooser()).toEqual({
      role: 'staff',
      assignments: [{ warehouseId: MAIN, charterId: Y }],
    });
  });

  it('is null when the assignments cannot be read: the save decides', async () => {
    const { svc } = serviceFor('staff', 'unreadable');
    expect(await svc.charterChooser()).toBeNull();
  });
});
