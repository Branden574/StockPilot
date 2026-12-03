import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Completing a Schedule event that names a kit while the Bundles module is
 * turned off (B108). The completion is saved, the kit is not handed out
 * (distribute_bundle is never called), the completion's audit row says
 * autoDistributed false and why, and the person reads one sentence saying the
 * kit was not handed out because Bundles is turned off. The completion is
 * never refused for it, and the hand-out's own checks (the role and the kit
 * warehouse) do not apply when nothing is handed out. With Bundles on,
 * completing still hands the kit out. Whether Bundles is on is read before
 * the status write on every completion: when it cannot be read, the
 * completion is refused before anything is saved, never saved without its
 * audit row.
 */

const h = vi.hoisted(() => ({ withContext: vi.fn() }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/warehouse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/warehouse')>()),
  assertWarehouseAccess: vi.fn(),
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('./context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./context')>()),
  withContext: h.withContext,
}));

import {
  DEFAULT_MODULE_IDS,
  effectivePermissions,
  type ModuleId,
  type Role,
} from '@stockpilot/core';

import { assertWarehouseAccess, ForbiddenError } from '@/lib/auth/warehouse';
import { ModulesUnavailableError, UnreadableModuleSet } from '@/lib/modules/module-state';
import { updateScheduleEventAction } from '@/server/actions/schedule';
import {
  callArgs,
  makeServiceContext,
  makeSupabaseStub,
  type MockCall,
  type SupabaseStub,
} from '@/test/supabase-mock';

import { audit } from './audit';
import { SCHEDULE_KIT_NOT_HANDED_OUT_BUNDLES_OFF, ScheduleService } from './schedule';

const EVENT = 'e1e1e1e1-0000-4000-8000-000000000401';
const KIT_WAREHOUSE = 'b2b2b2b2-0000-4000-8000-000000000403';
const KIT = 'd4d4d4d4-0000-4000-8000-000000000405';

type Row = Record<string, unknown>;

function eventRow(over: Row = {}): Row {
  return {
    id: EVENT,
    organization_id: 'org-test',
    title: 'Book fair setup',
    starts_at: '2026-12-04T17:00:00.000Z',
    ends_at: null,
    all_day: false,
    location_text: null,
    warehouse_id: null,
    requester_name: null,
    details: null,
    status: 'in_progress',
    bundle_id: KIT,
    bundle_quantity: 3,
    bundle_warehouse_id: KIT_WAREHOUSE,
    order_request_id: null,
    created_by: 'user-creator',
    updated_by: 'user-creator',
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
    deleted_users: null,
    warehouse: null,
    ...over,
  };
}

let row: Row;
let stub: SupabaseStub;

const WITHOUT_BUNDLES = new Set<ModuleId>(
  [...DEFAULT_MODULE_IDS, 'schedule' as ModuleId].filter((m) => m !== 'bundles'),
);
// Every module's state read except Bundles': asking about Bundles throws
// ModulesUnavailableError, as a context whose module rows could not be read
// does.
const BUNDLES_UNREADABLE = new UnreadableModuleSet(
  [...DEFAULT_MODULE_IDS, 'schedule' as ModuleId].filter((m) => m !== 'bundles'),
);
const WITH_BUNDLES = new Set<ModuleId>([
  ...DEFAULT_MODULE_IDS,
  'schedule' as ModuleId,
  'bundles' as ModuleId,
]);

function signIn(role: Role, modules: Set<ModuleId>, over: Row = {}, changedMeanwhile: Row = {}) {
  row = eventRow(over);
  stub = makeSupabaseStub({
    'schedule_events.select': () => ({ data: [row], error: null }),
    'schedule_events.update': (call: MockCall) => {
      // `changedMeanwhile`: what another save wrote between this save's read
      // and its update.
      row = { ...row, ...changedMeanwhile, ...((callArgs(call, 'update')?.[0] ?? {}) as Row) };
      return { data: [row], error: null };
    },
    'bundle_distributions.select': { data: [], error: null },
    'user_profiles.select': { data: [], error: null },
    'rpc:distribute_bundle': { data: 'dist-1', error: null },
  });
  const ctx = makeServiceContext(stub.client, {
    role,
    userId: `user-${role}`,
    permissions: effectivePermissions(role, [{ permission: 'schedule:manage', granted: true }]),
    enabledModules: modules,
  });
  h.withContext.mockResolvedValue(ctx);
  return new ScheduleService(ctx as never);
}

function completedRow() {
  return vi
    .mocked(audit)
    .mock.calls.map((c) => c[0] as { event: string; extra?: Row })
    .find((e) => e.event === 'schedule.completed');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertWarehouseAccess).mockResolvedValue(undefined);
});

describe('completing an event with a kit while Bundles is turned off', () => {
  it('saves the completion, hands nothing out, and says why', async () => {
    const svc = signIn('manager', WITHOUT_BUNDLES);

    const saved = await svc.update(EVENT, { status: 'completed' });

    expect(saved.status).toBe('completed');
    expect(saved.notice).toBe(SCHEDULE_KIT_NOT_HANDED_OUT_BUNDLES_OFF);
    expect(SCHEDULE_KIT_NOT_HANDED_OUT_BUNDLES_OFF).toBe(
      "This event's kit was not handed out because Bundles is turned off.",
    );
    expect(stub.rpcCalls.filter((c) => c.name === 'distribute_bundle')).toEqual([]);
    expect(row.status).toBe('completed');
    expect(completedRow()?.extra).toEqual({
      autoDistributed: false,
      kitNotHandedOut: 'bundles_off',
    });
  });

  it('is not refused for a role that could not hand the kit out, since nothing is handed out', async () => {
    const svc = signIn('staff', WITHOUT_BUNDLES);

    const saved = await svc.update(EVENT, { status: 'completed' });

    expect(saved.status).toBe('completed');
    expect(saved.notice).toBe(SCHEDULE_KIT_NOT_HANDED_OUT_BUNDLES_OFF);
    expect(stub.rpcCalls).toEqual([]);
  });

  it('is not refused for a kit warehouse the person cannot write, since nothing is drawn from it', async () => {
    vi.mocked(assertWarehouseAccess).mockImplementation(async (wh) => {
      if (wh === KIT_WAREHOUSE) throw new ForbiddenError('no write access');
    });
    const svc = signIn('manager', WITHOUT_BUNDLES);

    const saved = await svc.update(EVENT, { status: 'completed' });

    expect(saved.status).toBe('completed');
    expect(stub.rpcCalls).toEqual([]);
  });

  it('the action answers the completion with the sentence for the page to show', async () => {
    signIn('manager', WITHOUT_BUNDLES);

    const res = await updateScheduleEventAction(EVENT, { status: 'completed' });

    expect(res).toEqual({
      ok: true,
      data: { id: EVENT, notice: SCHEDULE_KIT_NOT_HANDED_OUT_BUNDLES_OFF },
    });
  });

  it('an event with no kit completes with no notice', async () => {
    const svc = signIn('manager', WITHOUT_BUNDLES, {
      bundle_id: null,
      bundle_quantity: null,
      bundle_warehouse_id: null,
    });

    const saved = await svc.update(EVENT, { status: 'completed' });

    expect(saved.notice).toBeNull();
    expect(completedRow()?.extra).toEqual({ autoDistributed: false });
  });
});

describe('completing an event with a kit while Bundles is on', () => {
  it('still hands the kit out, with no notice', async () => {
    const svc = signIn('manager', WITH_BUNDLES);

    const saved = await svc.update(EVENT, { status: 'completed' });

    expect(stub.rpcCalls.filter((c) => c.name === 'distribute_bundle')).toHaveLength(1);
    expect(saved.notice).toBeNull();
    expect(completedRow()?.extra).toEqual({ autoDistributed: true });
  });
});

describe('completing when whether Bundles is on could not be read', () => {
  it('refuses before anything is saved, with no audit row', async () => {
    const svc = signIn('manager', BUNDLES_UNREADABLE);

    await expect(svc.update(EVENT, { status: 'completed' })).rejects.toBeInstanceOf(
      ModulesUnavailableError,
    );
    expect(stub.chainsAll.get('schedule_events.update')).toBeUndefined();
    expect(row.status).toBe('in_progress');
    expect(stub.rpcCalls).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it('refuses a completion with no kit the same way, since the saved row can name one', async () => {
    const svc = signIn('manager', BUNDLES_UNREADABLE, {
      bundle_id: null,
      bundle_quantity: null,
      bundle_warehouse_id: null,
    });

    await expect(svc.update(EVENT, { status: 'completed' })).rejects.toBeInstanceOf(
      ModulesUnavailableError,
    );
    expect(stub.chainsAll.get('schedule_events.update')).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });

  it('refuses before the save even when a kit is put on the event after the read, so no completion is saved without its audit row', async () => {
    // The event had no kit when this save read it; another save puts one on
    // before this one writes. Asked only after the save, the unreadable
    // Bundles state threw with the completion saved and no audit row.
    const svc = signIn(
      'manager',
      BUNDLES_UNREADABLE,
      { bundle_id: null, bundle_quantity: null, bundle_warehouse_id: null },
      { bundle_id: KIT, bundle_quantity: 3, bundle_warehouse_id: KIT_WAREHOUSE },
    );

    await expect(svc.update(EVENT, { status: 'completed' })).rejects.toBeInstanceOf(
      ModulesUnavailableError,
    );
    expect(stub.chainsAll.get('schedule_events.update')).toBeUndefined();
    expect(row.status).toBe('in_progress');
    expect(audit).not.toHaveBeenCalled();
  });

  it('the action answers the try-again sentence and nothing is saved', async () => {
    signIn('manager', BUNDLES_UNREADABLE);

    const res = await updateScheduleEventAction(EVENT, { status: 'completed' });

    expect(res).toMatchObject({
      ok: false,
      error: { message: 'Your access could not be checked. Please try again.' },
    });
    expect(row.status).toBe('in_progress');
  });

  it('any other save is not stopped by it', async () => {
    const svc = signIn('manager', BUNDLES_UNREADABLE);

    const saved = await svc.update(EVENT, { title: 'Book fair teardown' });

    expect(saved.title).toBe('Book fair teardown');
    expect(saved.status).toBe('in_progress');
  });
});

describe('a kit put on the event between the read and the save, with Bundles off', () => {
  it('is not handed out, and the completion is audited', async () => {
    const svc = signIn(
      'manager',
      WITHOUT_BUNDLES,
      { bundle_id: null, bundle_quantity: null, bundle_warehouse_id: null },
      { bundle_id: KIT, bundle_quantity: 3, bundle_warehouse_id: KIT_WAREHOUSE },
    );

    const saved = await svc.update(EVENT, { status: 'completed' });

    expect(saved.status).toBe('completed');
    expect(saved.notice).toBe(SCHEDULE_KIT_NOT_HANDED_OUT_BUNDLES_OFF);
    expect(stub.rpcCalls).toEqual([]);
    expect(completedRow()?.extra).toEqual({
      autoDistributed: false,
      kitNotHandedOut: 'bundles_off',
    });
  });
});
