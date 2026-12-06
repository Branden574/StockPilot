import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_MODULE_IDS, type ModuleId } from '@stockpilot/core';

import { audit } from '@/server/services/audit';
import { makeServiceContext, makeSupabaseStub, type SupabaseStub } from '@/test/supabase-mock';

import { CustomersService, customerSchema } from './customers';

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

/**
 * Editing a customer account (CustomersService.update, the Accounts page's
 * price list picker through updateCustomerAction) writes one audit row naming
 * only the fields that changed, before and after. A save that changes nothing
 * records nothing, a save that changes no row records nothing, and an edit
 * never writes the account's status: archive and restore go through setStatus,
 * which writes its own row.
 */

const CUSTOMER = '6c6c6c6c-0000-4000-8000-000000000041';
const LIST_A = '7d7d7d7d-0000-4000-8000-0000000000a1';
const LIST_B = '7d7d7d7d-0000-4000-8000-0000000000b2';

const ALL_MODULES = new Set<ModuleId>([...DEFAULT_MODULE_IDS, 'b2b_portal' as ModuleId]);

let stub: SupabaseStub;

function service(results: Parameters<typeof makeSupabaseStub>[0] = {}) {
  stub = makeSupabaseStub({
    'customers.select': {
      data: {
        id: CUSTOMER,
        name: 'Example Academy',
        notes: 'Delivers Tuesdays',
        price_list_id: LIST_A,
      },
      error: null,
    },
    'customers.update': { data: { id: CUSTOMER }, error: null },
    'price_lists.select': { data: { id: LIST_B }, error: null },
    ...results,
  });
  const ctx = makeServiceContext(stub.client, {
    organizationId: 'org-edit',
    userId: 'user-edit',
    role: 'manager',
    enabledModules: ALL_MODULES,
  });
  return new CustomersService(ctx as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CustomersService.update: audit row for an edit', () => {
  it('records only the price list when only the price list changed', async () => {
    const svc = service();
    await svc.update(CUSTOMER, {
      name: 'Example Academy',
      notes: 'Delivers Tuesdays',
      priceListId: LIST_B,
    });

    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toEqual({
      event: 'organization.updated',
      entityType: 'customer',
      entityId: CUSTOMER,
      before: { price_list_id: LIST_A },
      after: { price_list_id: LIST_B },
      extra: {
        action: 'customer_updated',
        name: 'Example Academy',
        changed_keys: ['price_list_id'],
      },
    });
  });

  it('records the name before and after, and only that the notes changed, when both changed', async () => {
    const svc = service();
    await svc.update(CUSTOMER, { name: 'Example Academy East', notes: null, priceListId: LIST_A });

    expect(audit).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(audit).mock.calls[0]![0];
    expect(payload.before).toEqual({ name: 'Example Academy' });
    expect(payload.after).toEqual({ name: 'Example Academy East' });
    expect(payload.extra).toEqual({
      action: 'customer_updated',
      name: 'Example Academy East',
      changed_keys: ['name', 'notes'],
      has_note: false,
    });
  });

  it('never stores the notes text, old or new, in the audit row', async () => {
    const OLD_NOTE = 'Delivers Tuesdays';
    const NEW_NOTE = 'Back gate code changes monthly; call the front office';
    const svc = service();
    await svc.update(CUSTOMER, { name: 'Example Academy', notes: NEW_NOTE, priceListId: LIST_A });

    expect(audit).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(audit).mock.calls[0]![0];
    const stored = JSON.stringify(payload);
    expect(stored).not.toContain(OLD_NOTE);
    expect(stored).not.toContain(NEW_NOTE);
    expect(payload).toEqual({
      event: 'organization.updated',
      entityType: 'customer',
      entityId: CUSTOMER,
      extra: {
        action: 'customer_updated',
        name: 'Example Academy',
        changed_keys: ['notes'],
        has_note: true,
      },
    });
  });

  it('writes and records nothing when the save changed nothing', async () => {
    const svc = service();
    await svc.update(CUSTOMER, {
      name: 'Example Academy',
      notes: 'Delivers Tuesdays',
      priceListId: LIST_A,
    });
    expect(stub.chainsAll.get('customers.update')).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });

  it('writes only the fields that differ from the row it read, so an unchanged name it carries cannot undo a rename', async () => {
    // The save carries the name and notes it was given with the account, the
    // same as the row just read; only the price list differs. Someone else can
    // rename the account between this read and this write: the write does not
    // carry the name, so their rename stands.
    const svc = service();
    await svc.update(CUSTOMER, {
      name: 'Example Academy',
      notes: 'Delivers Tuesdays',
      priceListId: LIST_B,
    });

    const written = stub.chainArgs.get('customers.update')![0]![0] as Record<string, unknown>;
    expect(written).toEqual({ price_list_id: LIST_B });
    expect(stub.chainArgs.get('customers.update')).toContainEqual(['organization_id', 'org-edit']);
    expect(stub.chainArgs.get('customers.update')).toContainEqual(['id', CUSTOMER]);
    // The audit row describes the same write.
    const row = vi.mocked(audit).mock.calls[0]![0];
    expect(row.before).toEqual({ price_list_id: LIST_A });
    expect(row.after).toEqual({ price_list_id: LIST_B });
    expect((row.extra as { changed_keys: string[] }).changed_keys).toEqual(['price_list_id']);
  });

  it('reads the account in the caller organization first, and a missing one is not found with no write', async () => {
    const svc = service({ 'customers.select': { data: null, error: null } });
    await expect(
      svc.update(CUSTOMER, { name: 'Example Academy', priceListId: null }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(stub.chainArgs.get('customers.select')).toContainEqual(['organization_id', 'org-edit']);
    expect(stub.chainsAll.get('customers.update')).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });

  it('records nothing when the update changed no row', async () => {
    const svc = service({ 'customers.update': { data: null, error: null } });
    await expect(
      svc.update(CUSTOMER, { name: 'Example Academy East', priceListId: LIST_A }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(audit).not.toHaveBeenCalled();
  });

  it('never writes the status, even when a caller sends one', async () => {
    const svc = service();
    await svc.update(CUSTOMER, {
      name: 'Example Academy West',
      notes: 'Delivers Tuesdays',
      priceListId: LIST_A,
      status: 'archived',
    } as never);

    const written = stub.chainArgs.get('customers.update')![0]![0] as Record<string, unknown>;
    expect(written).not.toHaveProperty('status');
    expect(written).toEqual({ name: 'Example Academy West' });
    expect(JSON.stringify(vi.mocked(audit).mock.calls[0]![0])).not.toContain('archived');
  });

  it('the edit schema has no status field', () => {
    expect(Object.keys(customerSchema.shape)).toEqual(['name', 'notes', 'priceListId']);
    expect(
      customerSchema.parse({ name: 'Example Academy', status: 'archived' }),
    ).not.toHaveProperty('status');
  });
});
