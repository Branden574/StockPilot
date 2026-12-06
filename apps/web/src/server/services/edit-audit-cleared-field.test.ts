import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));

import { diffMetadataFields } from '@/components/audit/metadata-diff';
import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { audit } from './audit';
import { ChartersService } from './charters';
import { WarehousesService } from './warehouses';

/**
 * B158 (d): the Audit log's drawer lists a field whose two sides differ. A
 * charter or warehouse edit recorded only the patch (after), so a cleared
 * field read "—" on both sides and was not listed. The row now holds each
 * edited field as it stood (before), so the drawer lists "Old text -> —".
 * Made-up data only.
 */

const ID = '00000000-0000-4000-8000-0000000000d1';

const svcCtx = (client: unknown) => makeServiceContext(client) as never;

function auditRow(event: string) {
  const call = vi.mocked(audit).mock.calls.find((c) => (c[0] as { event: string }).event === event);
  expect(call).toBeDefined();
  return call![0] as { before?: unknown; after?: unknown };
}

beforeEach(() => vi.clearAllMocks());

describe('a cleared field is listed in the Audit log drawer', () => {
  it('on a charter edit', async () => {
    const stub = makeSupabaseStub({
      'charters.select': {
        data: { id: ID, name: 'North Campus', notes: 'Gate code at the desk', contact_phone: null },
        error: null,
      },
      'charters.update': { data: { id: ID }, error: null },
    });
    await new ChartersService(svcCtx(stub.client)).update(ID, { name: 'North Campus', notes: '' });
    const row = auditRow('charter.updated');
    expect(diffMetadataFields(row.before, row.after)).toEqual([
      { field: 'notes', before: 'Gate code at the desk', after: '—' },
    ]);
  });

  it('on a warehouse edit', async () => {
    const stub = makeSupabaseStub({
      'warehouses.select': {
        data: { id: ID, name: 'Main DC', contact_name: 'Sam Ortiz', notes: null },
        error: null,
      },
      'warehouses.update': { data: { id: ID }, error: null },
    });
    await new WarehousesService(svcCtx(stub.client)).update(ID, {
      name: 'Main DC',
      contactName: '',
    });
    const row = auditRow('warehouse.updated');
    expect(diffMetadataFields(row.before, row.after)).toEqual([
      { field: 'contactName', before: 'Sam Ortiz', after: '—' },
    ]);
  });
});
