import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));

import { diffMetadataFields } from '@/components/audit/metadata-diff';
import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { audit } from './audit';
import { LocationsService } from './locations';
import { SuppliersService } from './suppliers';

/**
 * B158 (b): a supplier or location edit writes an audit row, as its archive
 * and restore do. The row holds the changed fields as they were (before) and
 * as they are now (after), so the Audit log's drawer lists each change, a
 * cleared field included ("Dana Reyes -> —"). Made-up data only.
 */

const ID = '00000000-0000-4000-8000-0000000000b1';

const svcCtx = (client: unknown) => makeServiceContext(client) as never;

/** The one audit() call's payload. */
function auditPayload() {
  const calls = vi.mocked(audit).mock.calls;
  expect(calls).toHaveLength(1);
  return calls[0]![0] as {
    event: string;
    entityType?: string;
    entityId?: string;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
  };
}

beforeEach(() => vi.clearAllMocks());

describe('SuppliersService.update writes an audit row', () => {
  it('with the changed fields before and after, a cleared one included', async () => {
    const stub = makeSupabaseStub({
      'suppliers.select': {
        data: {
          id: ID,
          name: 'Harbor Paper Co',
          contact_name: 'Dana Reyes',
          email: 'orders@harbor.example',
          phone: null,
          website: null,
          notes: null,
        },
        error: null,
      },
      'suppliers.update': {
        data: {
          id: ID,
          name: 'Harbor Paper Company',
          contact_name: null,
          email: 'orders@harbor.example',
          phone: null,
          website: null,
          notes: null,
        },
        error: null,
      },
    });
    await new SuppliersService(svcCtx(stub.client)).update(ID, {
      name: 'Harbor Paper Company',
      contactName: '',
      email: 'orders@harbor.example',
    });
    const row = auditPayload();
    expect(row).toMatchObject({ event: 'supplier.updated', entityType: 'supplier', entityId: ID });
    expect(diffMetadataFields(row.before, row.after)).toEqual([
      { field: 'name', before: 'Harbor Paper Co', after: 'Harbor Paper Company' },
      { field: 'contact_name', before: 'Dana Reyes', after: '—' },
    ]);
  });

  it('writes no row when the supplier is not found', async () => {
    const stub = makeSupabaseStub({
      'suppliers.select': { data: null, error: null },
      'suppliers.update': { data: null, error: null },
    });
    await expect(
      new SuppliersService(svcCtx(stub.client)).update(ID, { name: 'Harbor Paper Co' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });
});

describe('LocationsService.update writes an audit row', () => {
  it('with the changed fields before and after, a cleared one included', async () => {
    const stub = makeSupabaseStub({
      'locations.select': {
        data: {
          id: ID,
          name: 'Back room',
          type: 'room',
          parent_id: null,
          notes: 'Key at the front desk',
          kind: null,
          rack_number: null,
          rack_row: null,
        },
        error: null,
      },
      'locations.update': {
        data: { id: ID, name: 'Back storage room', type: 'room', parent_id: null, notes: null },
        error: null,
      },
    });
    await new LocationsService(svcCtx(stub.client)).update(ID, {
      name: 'Back storage room',
      notes: '',
    });
    const row = auditPayload();
    expect(row).toMatchObject({ event: 'location.updated', entityType: 'location', entityId: ID });
    expect(diffMetadataFields(row.before, row.after)).toEqual([
      { field: 'name', before: 'Back room', after: 'Back storage room' },
      { field: 'notes', before: 'Key at the front desk', after: '—' },
    ]);
  });
});
