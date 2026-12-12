import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A schedule event's kit must be the organization's own, on create and on
 * update. The service reads the kit under the member's own client, inside the
 * active organization, before it saves. A kit not found there is refused with
 * the sentence the kit pages use, and nothing is written.
 */

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/warehouse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/warehouse')>()),
  assertWarehouseAccess: vi.fn(async () => undefined),
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));

import { makeServiceContext, makeSupabaseStub, servedLikePostgrest, type SupabaseStub } from '@/test/supabase-mock';

import { audit } from './audit';
import { ServiceError } from './context';
import { ScheduleService } from './schedule';

const ORG = 'org-a';
const OWN_KIT = '4d4d4d4d-0000-4000-8000-0000000000a1';
const OTHER_KIT = '4d4d4d4d-0000-4000-8000-0000000000b1';
const WAREHOUSE = '3c1d2e4f-0000-4000-8000-000000000051';
const EVENT = 'eeeeeeee-0000-4000-8000-000000000001';
const NOT_FOUND = 'Bundle not found';

const base = {
  title: 'Science night setup',
  startsAt: '2026-12-03T17:00:00.000Z',
  allDay: false,
  status: 'scheduled' as const,
};
const withKit = (bundleId: string) => ({
  ...base,
  bundleId,
  bundleQuantity: 2,
  bundleWarehouseId: WAREHOUSE,
});

const savedRow = {
  id: EVENT,
  organization_id: ORG,
  title: base.title,
  starts_at: base.startsAt,
  status: 'scheduled',
  all_day: false,
  bundle_id: OWN_KIT,
  bundle_quantity: 2,
  bundle_warehouse_id: WAREHOUSE,
  created_by: 'user-a',
};

let stub: SupabaseStub;

function service(opts: { storedKit?: string | null; bundleReadError?: boolean } = {}) {
  // The kit table answers like the database does for a member of org-a: only
  // org-a's kit comes back, and only for a read that names org-a.
  const kits = servedLikePostgrest([{ id: OWN_KIT, organization_id: ORG }]);
  stub = makeSupabaseStub({
    'bundles.select': opts.bundleReadError
      ? { data: null, error: { message: 'read failed' } }
      : kits,
    'schedule_events.insert': { data: savedRow, error: null },
    'schedule_events.select': {
      data: {
        status: 'scheduled',
        starts_at: base.startsAt,
        bundle_id: opts.storedKit ?? null,
        bundle_quantity: opts.storedKit ? 2 : null,
        bundle_warehouse_id: opts.storedKit ? WAREHOUSE : null,
        warehouse_id: null,
      },
      error: null,
    },
    'schedule_events.update': { data: [savedRow], error: null },
    'bundle_distributions.select': { data: [], error: null },
  });
  const ctx = makeServiceContext(stub.client, {
    organizationId: ORG,
    userId: 'user-a',
    role: 'manager',
    permissions: new Set(['schedule:manage']),
  });
  return new ScheduleService(ctx as never);
}

const wrote = (table: string, op: string) => stub.chains.has(`${table}.${op}`);

beforeEach(() => vi.clearAllMocks());

describe('ScheduleService.create: the kit is the organization own', () => {
  it("a kit outside the organization is refused on create and nothing is written", async () => {
    const svc = service();
    const err = await svc.create(withKit(OTHER_KIT)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err).toMatchObject({ code: 'not_found', message: NOT_FOUND });
    expect((err as Error).message).not.toContain(OTHER_KIT);
    expect(wrote('schedule_events', 'insert')).toBe(false);
    expect(audit).not.toHaveBeenCalled();
  });

  it("reads the kit inside the active organization, under the member's client", async () => {
    const svc = service();
    await svc.create(withKit(OWN_KIT));
    const args = stub.chainArgsAll.get('bundles.select')?.[0] ?? [];
    const eqs = args.filter((a) => a.length === 2 && (a[0] === 'organization_id' || a[0] === 'id'));
    expect(eqs).toEqual([
      ['organization_id', ORG],
      ['id', OWN_KIT],
    ]);
  });

  it("saves an event whose kit is the organization's own", async () => {
    const svc = service();
    const row = await svc.create(withKit(OWN_KIT));
    expect(row.bundleId).toBe(OWN_KIT);
    expect(wrote('schedule_events', 'insert')).toBe(true);
  });

  it('reads no kit when the event has none', async () => {
    const svc = service();
    await svc.create(base);
    expect(wrote('bundles', 'select')).toBe(false);
    expect(wrote('schedule_events', 'insert')).toBe(true);
  });

  it('a kit read that fails is an internal error, never a save', async () => {
    const svc = service({ bundleReadError: true });
    const err = await svc.create(withKit(OWN_KIT)).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'internal_error' });
    expect(wrote('schedule_events', 'insert')).toBe(false);
  });
});

describe('ScheduleService.update: the kit is the organization own', () => {
  it('refuses a changed kit that is not in the organization and writes nothing', async () => {
    const svc = service({ storedKit: OWN_KIT });
    const err = await svc.update(EVENT, { bundleId: OTHER_KIT }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'not_found', message: NOT_FOUND });
    expect(wrote('schedule_events', 'update')).toBe(false);
    expect(audit).not.toHaveBeenCalled();
  });

  it('refuses a foreign kit set on an event that had none', async () => {
    const svc = service({ storedKit: null });
    const err = await svc
      .update(EVENT, { bundleId: OTHER_KIT, bundleQuantity: 2, bundleWarehouseId: WAREHOUSE })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'not_found', message: NOT_FOUND });
    expect(wrote('schedule_events', 'update')).toBe(false);
  });

  it("saves a changed kit that is the organization's own", async () => {
    const svc = service({ storedKit: null });
    await svc.update(EVENT, { bundleId: OWN_KIT, bundleQuantity: 2, bundleWarehouseId: WAREHOUSE });
    expect(wrote('schedule_events', 'update')).toBe(true);
  });

  it('reads no kit when the kit is cleared or left as stored', async () => {
    const cleared = service({ storedKit: OTHER_KIT });
    await cleared.update(EVENT, { bundleId: null, bundleQuantity: null, bundleWarehouseId: null });
    expect(wrote('bundles', 'select')).toBe(false);
    expect(wrote('schedule_events', 'update')).toBe(true);

    const resent = service({ storedKit: OTHER_KIT });
    await resent.update(EVENT, { title: 'Renamed', bundleId: OTHER_KIT });
    expect(wrote('bundles', 'select')).toBe(false);
    expect(wrote('schedule_events', 'update')).toBe(true);
  });
});
