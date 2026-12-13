// The procedure category rules (procedure_categories_insert, _update and
// _delete) ask the admin role and organization:update: a member below admin
// who holds the permission is refused before any read or write.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => undefined) }));

import { ProcedureCategoriesService } from './procedure-categories';
import { PROCEDURE_CATEGORIES_OWNER_ADMIN_ONLY_COPY } from './lib/organization-setup-gate';

const ID = '77777777-7777-4777-8777-777777777777';

const CALLS: Array<[string, (svc: ProcedureCategoriesService) => Promise<unknown>]> = [
  ['create', (svc) => svc.create({ name: 'Safety', color: null } as never)],
  ['update', (svc) => svc.update(ID, { name: 'Safety' } as never)],
  ['archive', (svc) => svc.archive(ID)],
];

function service(
  role: 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
  permissions: string[],
) {
  const stub = makeSupabaseStub({});
  const ctx = makeServiceContext(stub.client, {
    role,
    permissions: new Set(permissions),
  });
  return { stub, svc: new ProcedureCategoriesService(ctx as never) };
}

beforeEach(() => vi.clearAllMocks());

describe.each(CALLS)('ProcedureCategoriesService.%s', (_name, call) => {
  it.each(['manager', 'staff'] as const)(
    'refuses a %s who holds organization:update, with the owner-or-admin sentence, before any write',
    async (role) => {
      const { stub, svc } = service(role, ['organization:update']);
      await expect(call(svc)).rejects.toMatchObject({
        code: 'forbidden',
        message: PROCEDURE_CATEGORIES_OWNER_ADMIN_ONLY_COPY,
      });
      expect(stub.fromCalls).toEqual([]);
    },
  );

  it('keeps the permission refusal for an admin whose organization:update was revoked', async () => {
    const { stub, svc } = service('admin', []);
    await expect(call(svc)).rejects.toMatchObject({
      code: 'forbidden',
      missingPermission: 'organization:update',
    });
    expect(stub.fromCalls).toEqual([]);
  });

  it('lets an admin who holds organization:update reach the write', async () => {
    const { stub, svc } = service('admin', ['organization:update']);
    await call(svc).catch(() => undefined);
    expect(stub.fromCalls).toContain('procedure_categories');
  });
});
