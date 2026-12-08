import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * B162: a kit handed out from its own page with no event named does not count
 * as the hand-out of an event that names that kit, so completing the event
 * later hands the kit out again. The kit page now asks: when an open event
 * names this kit from the chosen warehouse and has no hand-out yet, the
 * hand-out names an event or says "not for an event". The server asks the
 * same of the web action, so a page loaded before the change cannot send
 * neither. Nothing is matched by quantity or time.
 *
 * A caller that does not ask for the check (the phone's route, for a build
 * that does not know the field) is answered as before.
 *
 * Made-up data only.
 */

const h = vi.hoisted(() => ({ withContext: vi.fn() }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/warehouse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/warehouse')>()),
  assertWarehouseAccess: vi.fn(async () => undefined),
}));
vi.mock('@/server/loaders/inventory-list', () => ({
  revalidateInventoryListForCurrentOrg: vi.fn(async () => undefined),
  revalidateInventoryList: vi.fn(),
}));
vi.mock('./lib/inventory-list-cache', () => ({ invalidateInventoryListAfterWrite: vi.fn() }));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('./context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./context')>()),
  withContext: h.withContext,
}));

import { DEFAULT_MODULE_IDS, type ModuleId } from '@stockpilot/core';

import { HAND_OUT_EVENT_CHOICE_REQUIRED } from '@/lib/bundles/hand-out-event-words';
import { distributeBundleAction } from '@/server/actions/bundles';
import {
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
  type SupabaseStub,
} from '@/test/supabase-mock';

import { audit } from './audit';
import { BundlesService } from './bundles';
import { ScheduleService } from './schedule';

const ORG = 'org-test';
const KIT = '5e5e5e5e-0000-4000-8000-000000000601';
const OTHER_KIT = '5e5e5e5e-0000-4000-8000-000000000602';
const EAST = '6f6f6f6f-0000-4000-8000-000000000603';
const WEST = '6f6f6f6f-0000-4000-8000-000000000604';
const EVENT = 'e1e1e1e1-0000-4000-8000-000000000605';
const OTHER_EVENT = 'e1e1e1e1-0000-4000-8000-000000000606';

type Row = Record<string, unknown>;

function eventRow(over: Row = {}): Row {
  return {
    id: EVENT,
    organization_id: ORG,
    title: 'Library open day',
    starts_at: '2026-12-20T17:00:00.000Z',
    ends_at: null,
    all_day: false,
    location_text: null,
    warehouse_id: null,
    requester_name: null,
    details: null,
    status: 'in_progress',
    bundle_id: KIT,
    bundle_quantity: 2,
    bundle_warehouse_id: EAST,
    order_request_id: null,
    created_by: 'user-test',
    updated_by: 'user-test',
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
    deleted_users: null,
    warehouse: null,
    ...over,
  };
}

interface World {
  events: Row[];
  /** bundle_distributions rows: what distribute_bundle has written. */
  handOuts: Row[];
  eventsRead: { data: unknown; error: { message: string } | null } | null;
}

let world: World;
let stub: SupabaseStub;

function sign(over: Partial<World> = {}) {
  world = { events: [eventRow()], handOuts: [], eventsRead: null, ...over };
  stub = makeSupabaseStub({
    'bundles.select': servedLikePostgrest([{ id: KIT, organization_id: ORG }]),
    'schedule_events.select': (call: MockCall) =>
      world.eventsRead ?? servedLikePostgrest(() => world.events)(call),
    'schedule_events.update': (call: MockCall) => {
      const i = call.methods.indexOf('update');
      const payload = (call.args[i]?.[0] ?? {}) as Row;
      world.events = world.events.map((e) => (e.id === EVENT ? { ...e, ...payload } : e));
      return { data: world.events.filter((e) => e.id === EVENT), error: null };
    },
    'bundle_distributions.select': servedLikePostgrest(() => world.handOuts),
    'user_profiles.select': { data: [], error: null },
    'rpc:distribute_bundle': (call: MockCall) => {
      const args = call.args[0]?.[0] as Row;
      world.handOuts.push({
        id: `dist-${world.handOuts.length + 1}`,
        organization_id: ORG,
        bundle_id: args.p_bundle_id,
        warehouse_id: args.p_warehouse_id,
        quantity: args.p_quantity,
        schedule_event_id: args.p_schedule_event_id ?? null,
      });
      return { data: `dist-${world.handOuts.length}`, error: null };
    },
  });
  const ctx = makeServiceContext(stub.client, {
    role: 'manager',
    enabledModules: new Set<ModuleId>([...DEFAULT_MODULE_IDS, 'schedule' as ModuleId]),
  });
  h.withContext.mockResolvedValue(ctx);
  return ctx;
}

const kitPage = (over: Row = {}) =>
  distributeBundleAction({ id: KIT, quantity: 2, warehouseId: EAST, ...over });

beforeEach(() => vi.clearAllMocks());

describe('kit page hand-out: an open event names this kit from this warehouse', () => {
  it('names neither an event nor "not for an event": refused with the sentence, nothing drawn', async () => {
    sign();
    const res = await kitPage();
    expect(res).toEqual({
      ok: false,
      error: { code: 'validation_error', message: HAND_OUT_EVENT_CHOICE_REQUIRED },
    });
    expect(stub.rpcCalls).toEqual([]);
    expect(world.handOuts).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it('an explicit null event with no choice is refused the same way (a page loaded before the change)', async () => {
    sign();
    const res = await kitPage({ scheduleEventId: null, notes: null, allowShortage: false });
    expect(res).toMatchObject({ ok: false, error: { message: HAND_OUT_EVENT_CHOICE_REQUIRED } });
    expect(stub.rpcCalls).toEqual([]);
  });

  it('the event chosen: linked as the event\'s own hand-out is, and completing the event draws nothing more', async () => {
    const ctx = sign();
    const res = await kitPage({ scheduleEventId: EVENT });
    expect(res).toMatchObject({ ok: true });
    expect(stub.rpcCalls).toEqual([
      expect.objectContaining({
        name: 'distribute_bundle',
        args: expect.objectContaining({ p_bundle_id: KIT, p_schedule_event_id: EVENT }),
      }),
    ]);
    expect(world.handOuts).toHaveLength(1);

    const saved = await new ScheduleService(ctx as never).update(EVENT, { status: 'completed' });
    expect(saved.status).toBe('completed');
    expect(saved.bundleDistributed).toBe(true);
    // Still the one call the kit page made: the completion handed nothing out.
    expect(stub.rpcCalls).toHaveLength(1);
    expect(world.handOuts).toHaveLength(1);
  });

  it('"not for an event": recorded with no event, as a hand-out was before', async () => {
    sign();
    const res = await kitPage({ notForAnEvent: true });
    expect(res).toMatchObject({ ok: true });
    expect(stub.rpcCalls).toEqual([
      expect.objectContaining({
        name: 'distribute_bundle',
        args: expect.objectContaining({ p_bundle_id: KIT, p_schedule_event_id: null }),
      }),
    ]);
    expect(world.handOuts).toEqual([expect.objectContaining({ schedule_event_id: null })]);
  });

  it('the open events could not be read: nothing is drawn', async () => {
    sign({ eventsRead: { data: null, error: { message: 'statement timeout' } } });
    const res = await kitPage();
    expect(res.ok).toBe(false);
    expect(stub.rpcCalls).toEqual([]);
  });
});

describe('kit page hand-out: no open event it could be for', () => {
  it.each([
    ['there is no event', []],
    ['the event names another kit', [eventRow({ bundle_id: OTHER_KIT })]],
    ['the event takes the kit from another warehouse', [eventRow({ bundle_warehouse_id: WEST })]],
    ['the event is completed', [eventRow({ status: 'completed' })]],
    ['the event is cancelled', [eventRow({ status: 'cancelled' })]],
    ['the event has no quantity', [eventRow({ bundle_quantity: null })]],
    ['the event is another organization\'s', [eventRow({ organization_id: 'org-other' })]],
  ])('goes through unchanged when %s', async (_label, events) => {
    sign({ events });
    const res = await kitPage();
    expect(res).toMatchObject({ ok: true });
    expect(stub.rpcCalls).toEqual([
      expect.objectContaining({
        name: 'distribute_bundle',
        args: expect.objectContaining({ p_schedule_event_id: null }),
      }),
    ]);
  });

  it('goes through when the only such event already has its hand-out', async () => {
    sign({
      handOuts: [{ id: 'dist-0', organization_id: ORG, bundle_id: KIT, schedule_event_id: EVENT }],
    });
    const res = await kitPage();
    expect(res).toMatchObject({ ok: true });
    expect(stub.rpcCalls).toHaveLength(1);
  });

  it('a scheduled event counts as open', async () => {
    sign({ events: [eventRow({ id: OTHER_EVENT, status: 'scheduled' })] });
    const res = await kitPage();
    expect(res).toMatchObject({ ok: false, error: { message: HAND_OUT_EVENT_CHOICE_REQUIRED } });
  });
});

describe('a caller that does not ask for the event check (a phone build without the field)', () => {
  it('hands out with no event and reads no event, as before', async () => {
    const ctx = sign();
    const out = await new BundlesService(ctx as never).distribute(KIT, {
      quantity: 2,
      warehouseId: EAST,
    });
    expect(out).toEqual({ distributionId: 'dist-1' });
    expect(stub.fromCalls).not.toContain('schedule_events');
    expect(world.handOuts).toEqual([expect.objectContaining({ schedule_event_id: null })]);
  });

  it('a caller that asks for the check and names neither is refused', async () => {
    const ctx = sign();
    await expect(
      new BundlesService(ctx as never).distribute(KIT, {
        quantity: 2,
        warehouseId: EAST,
        eventChoiceRequired: true,
      }),
    ).rejects.toMatchObject({
      code: 'validation_error',
      message: HAND_OUT_EVENT_CHOICE_REQUIRED,
    });
    expect(stub.rpcCalls).toEqual([]);
  });
});
