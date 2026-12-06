import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  callArgs,
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
} from '@/test/supabase-mock';

/**
 * LocationsService.findRackOrCrate read a warehouse's racks (or crates) in
 * ONE read with no order and no range (docket B90, part 1). PostgREST cuts
 * every unranged read at max_rows (1000) with no error, so past 1000 racks of
 * one kind in one warehouse an existing rack could be missed: bulk Set rack,
 * an item's rack change, a create, a size run and Duplicate then left the
 * stock where it was ("could not be placed on rack"), and a legacy spaced name
 * ("22 - B") past the cut got a look-alike "22-B" minted beside it.
 *
 * The read is now paged (name, then id) up to the shared LOOKUP_ROW_CEILING
 * plus one row. Past the ceiling with no exact match among the rows read, it
 * refuses instead of guessing, because every caller decides a write on it.
 */

const { ceiling, reportError } = vi.hoisted(() => ({
  ceiling: { value: 10_000 },
  reportError: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock('@/lib/error-reporter', () => ({ reportError }));
// A getter, so a test can lower the ceiling: the lookup reads the binding on
// every call.
vi.mock('./lib/lookup-ceiling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/lookup-ceiling')>()),
  get LOOKUP_ROW_CEILING() {
    return ceiling.value;
  },
}));

const { LocationsService } = await import('./locations');

const ORG = 'org-test';
const WH = '00000000-0000-4000-8000-0000000000aa';

const pad = (i: number) => String(i).padStart(5, '0');

/** n live racks named "A0000".."A{n-1}" (all sort before "Z..." targets). */
function racks(n: number, kind: 'rack' | 'crate' = 'rack') {
  return Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    organization_id: ORG,
    warehouse_id: WH,
    name: `A${pad(i)}`,
    kind,
    type: kind === 'rack' ? 'shelf' : 'bin',
    deleted_at: null,
  }));
}

function row(id: string, name: string, kind: 'rack' | 'crate' = 'rack') {
  return {
    id,
    organization_id: ORG,
    warehouse_id: WH,
    name,
    kind,
    type: kind === 'rack' ? 'shelf' : 'bin',
    deleted_at: null,
  };
}

const TARGET_ID = 'ffffffff-0000-4000-8000-000000000001';

function svcFor(rows: ReadonlyArray<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
  const stub = makeSupabaseStub({ 'locations.select': servedLikePostgrest(rows), ...extra });
  const svc = new LocationsService(makeServiceContext(stub.client) as never);
  return { stub, svc };
}

const rackInput = (name: string) =>
  ({ name, type: 'shelf', kind: 'rack', warehouseId: WH }) as never;

beforeEach(() => {
  ceiling.value = 10_000;
  reportError.mockClear();
});

describe('findRackOrCrate reads every page of the warehouse', () => {
  it('finds a rack past the first 1000 rows', async () => {
    const { svc } = svcFor([...racks(1000), row(TARGET_ID, 'Z9-B')]);
    const found = await svc.findRackOrCrate(rackInput('Z9-B'));
    expect((found as { id: string } | null)?.id).toBe(TARGET_ID);
  });

  it('finds a legacy spaced name ("22 - B") past the first 1000 rows for "22-B"', async () => {
    const { svc } = svcFor([...racks(1000), row(TARGET_ID, 'Z22 - B')]);
    const found = await svc.findRackOrCrate(rackInput('Z22-B'));
    expect((found as { id: string } | null)?.id).toBe(TARGET_ID);
  });

  it('finds a crate past the first 1000 rows', async () => {
    const { svc } = svcFor([...racks(1000, 'crate'), row(TARGET_ID, 'Zinc #4', 'crate')]);
    const found = await svc.findRackOrCrate({
      name: 'Zinc #4',
      type: 'bin',
      kind: 'crate',
      warehouseId: WH,
    } as never);
    expect((found as { id: string } | null)?.id).toBe(TARGET_ID);
  });

  it('orders every page by name then id and keeps every filter on every page', async () => {
    const { stub, svc } = svcFor([...racks(1500)]);
    await svc.findRackOrCrate(rackInput('Nope-1'));
    const chains = stub.chainsAll.get('locations.select') ?? [];
    const argsAll = stub.chainArgsAll.get('locations.select') ?? [];
    expect(chains).toHaveLength(2);
    chains.forEach((methods, p) => {
      const call: MockCall = { table: 'locations', op: 'select', methods, args: argsAll[p]! };
      const eqs = methods.flatMap((m, i) => (m === 'eq' ? [argsAll[p]![i]] : []));
      expect(eqs).toEqual([
        ['organization_id', ORG],
        ['warehouse_id', WH],
        ['kind', 'rack'],
      ]);
      expect(callArgs(call, 'is')).toEqual(['deleted_at', null]);
      const orders = methods.flatMap((m, i) => (m === 'order' ? [argsAll[p]![i]![0]] : []));
      expect(orders).toEqual(['name', 'id']);
    });
    expect(callArgs({ table: 'locations', op: 'select', methods: chains[1]!, args: argsAll[1]! }, 'range')).toEqual([
      1000, 1999,
    ]);
  });

  it('throws internal_error with the cause when a later page fails', async () => {
    let n = 0;
    const served = servedLikePostgrest(racks(1500));
    const { svc } = svcFor([], {
      'locations.select': (call: MockCall) => {
        n += 1;
        if (n === 2) return { data: null, error: { message: 'canceling statement due to statement timeout' } };
        return served(call);
      },
    });
    await expect(svc.findRackOrCrate(rackInput('Nope-1'))).rejects.toMatchObject({
      code: 'internal_error',
      internalDetail: expect.stringContaining('statement timeout'),
    });
  });

  it('throws when a page answers with no list instead of reading it as "no racks"', async () => {
    const { svc } = svcFor([], { 'locations.select': { data: null, error: null } });
    await expect(svc.findRackOrCrate(rackInput('Z9-B'))).rejects.toMatchObject({
      code: 'internal_error',
    });
  });
});

describe('findRackOrCrate at the ceiling', () => {
  it('refuses with a plain sentence when more than the ceiling are read and none matches exactly', async () => {
    ceiling.value = 1500;
    const { stub, svc } = svcFor([...racks(1600)]);
    const err = await svc.findRackOrCrate(rackInput('Z9-B')).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'conflict' });
    const message = (err as Error).message;
    expect(message).toContain('more than 1,500 racks');
    expect(message).toContain('rack Z9-B');
    expect(message).toContain('nothing was changed');
    // No details: no client reads it as the new-rack question or the crate prompt.
    expect((err as { details?: unknown }).details).toBeUndefined();
    // It read the ceiling plus one row, no more.
    const ranges = (stub.chainsAll.get('locations.select') ?? []).map((methods, p) =>
      callArgs(
        {
          table: 'locations',
          op: 'select',
          methods,
          args: stub.chainArgsAll.get('locations.select')![p]!,
        },
        'range',
      ),
    );
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1500],
    ]);
    // Reported once, naming the warehouse only (never a rack's name).
    expect(reportError).toHaveBeenCalledTimes(1);
    const ctx = reportError.mock.calls[0]![1] as { tag: string; extra: Record<string, unknown> };
    expect(ctx.tag).toBe('lookup_ceiling.locations.find_rack_or_crate');
    expect(JSON.stringify(ctx)).not.toContain('Z9-B');
  });

  it('says crates for a crate lookup', async () => {
    ceiling.value = 1500;
    const { svc } = svcFor([...racks(1600, 'crate')]);
    const err = await svc
      .findRackOrCrate({ name: 'Zinc #4', type: 'bin', kind: 'crate', warehouseId: WH } as never)
      .catch((e: unknown) => e);
    expect((err as Error).message).toContain('more than 1,500 crates');
    expect((err as Error).message).toContain('crate Zinc #4');
  });

  it('answers null, with no report, at exactly the ceiling', async () => {
    ceiling.value = 1500;
    const { svc } = svcFor([...racks(1500)]);
    await expect(svc.findRackOrCrate(rackInput('Z9-B'))).resolves.toBeNull();
    expect(reportError).not.toHaveBeenCalled();
  });

  it('returns an exact match found within the rows read', async () => {
    ceiling.value = 1500;
    const { svc } = svcFor([...racks(1600)]);
    const found = await svc.findRackOrCrate(rackInput('A00007'));
    expect((found as { name: string } | null)?.name).toBe('A00007');
  });

  it('refuses when the read was cut and only a look-alike (canonical) name matched', async () => {
    ceiling.value = 1500;
    // "A00007 - B" is canonically "A00007-B", but an exact "A00007-B" could lie past the cut.
    const rows = [...racks(1600)];
    rows[3] = row(rows[3]!.id, 'A00003 - B');
    const { svc } = svcFor(rows);
    await expect(svc.findRackOrCrate(rackInput('A00003-B'))).rejects.toMatchObject({
      code: 'conflict',
    });
  });
});

describe('the find-or-create paths past 1000 racks', () => {
  it('findOrCreateRackOrCrate reuses the rack past row 1000 and inserts nothing', async () => {
    const { stub, svc } = svcFor([...racks(1000), row(TARGET_ID, 'Z9-B')]);
    const loc = await svc.findOrCreateRackOrCrate(rackInput('Z9-B'));
    expect((loc as { id: string }).id).toBe(TARGET_ID);
    expect(stub.chainsAll.get('locations.insert') ?? []).toHaveLength(0);
  });

  it('findOrCreatePlacementDestination mints nothing for a spaced legacy name past row 1000', async () => {
    const { stub, svc } = svcFor([...racks(1000), row(TARGET_ID, 'Z22 - B')]);
    const loc = await svc.findOrCreatePlacementDestination(rackInput('Z22-B'));
    expect((loc as { id: string }).id).toBe(TARGET_ID);
    expect(stub.rpcCalls.filter((c) => c.name === 'mint_placement_location')).toHaveLength(0);
  });
});
