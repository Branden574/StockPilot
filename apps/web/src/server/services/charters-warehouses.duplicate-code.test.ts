import { describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

/**
 * A charter's or a warehouse's code is unique per organization (0007:
 * unique (organization_id, code)), and it is the only unique column besides
 * the id. A save that repeats a code another charter or warehouse already
 * holds is refused by the database with 23505. The forms show the plain
 * sentence below, never the generic internal error.
 */

vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));

import { ChartersService } from './charters';
import { ServiceError } from './context';
import { WarehousesService } from './warehouses';

const SENTENCE = 'That code is already used. Choose a different one.';
const DUPLICATE = {
  data: null,
  error: {
    code: '23505',
    message: 'duplicate key value violates unique constraint "charters_organization_id_code_key"',
  },
};
const WH_ID = '00000000-0000-4000-8000-0000000000a1';

async function refusal(p: Promise<unknown>): Promise<ServiceError> {
  try {
    await p;
  } catch (e) {
    return e as ServiceError;
  }
  throw new Error('expected a refusal');
}

describe('a duplicate code', () => {
  it('on a new charter answers conflict with the plain sentence', async () => {
    const stub = makeSupabaseStub({ 'charters.insert': DUPLICATE });
    const svc = new ChartersService(makeServiceContext(stub.client) as never);
    const e = await refusal(
      svc.create({ name: 'North Campus', code: 'NC', status: 'active' } as never),
    );
    expect(e).toBeInstanceOf(ServiceError);
    expect(e.code).toBe('conflict');
    expect(e.message).toBe(SENTENCE);
  });

  it('on an edited charter answers conflict with the plain sentence', async () => {
    const stub = makeSupabaseStub({ 'charters.update': DUPLICATE });
    const svc = new ChartersService(makeServiceContext(stub.client) as never);
    const e = await refusal(svc.update('charter-1', { code: 'NC' }));
    expect(e.code).toBe('conflict');
    expect(e.message).toBe(SENTENCE);
  });

  it('on a new warehouse answers conflict with the plain sentence', async () => {
    const stub = makeSupabaseStub({ 'warehouses.insert': DUPLICATE });
    const svc = new WarehousesService(makeServiceContext(stub.client) as never);
    const e = await refusal(
      svc.create({ name: 'Main DC', code: 'DC1', status: 'active' } as never),
    );
    expect(e.code).toBe('conflict');
    expect(e.message).toBe(SENTENCE);
  });

  it('on an edited warehouse answers conflict with the plain sentence', async () => {
    const stub = makeSupabaseStub({
      'warehouses.select': { data: { id: WH_ID }, error: null },
      'warehouses.update': DUPLICATE,
    });
    const svc = new WarehousesService(makeServiceContext(stub.client) as never);
    const e = await refusal(svc.update(WH_ID, { code: 'DC1' }));
    expect(e.code).toBe('conflict');
    expect(e.message).toBe(SENTENCE);
  });

  it('any other failed write still answers the generic internal error', async () => {
    const stub = makeSupabaseStub({
      'charters.insert': { data: null, error: { code: '08006', message: 'connection reset' } },
    });
    const svc = new ChartersService(makeServiceContext(stub.client) as never);
    const e = await refusal(
      svc.create({ name: 'North Campus', code: 'NC', status: 'active' } as never),
    );
    expect(e.code).toBe('internal_error');
  });
});
