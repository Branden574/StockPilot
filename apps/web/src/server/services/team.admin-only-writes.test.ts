// The Team writes whose row rules ask the admin role beside the permission
// (organization_invites, organization_members, user_warehouse_assignments): a
// member below admin who holds the permission is refused before any read or
// write, with a sentence that names the rule. A member without the permission
// keeps the permission refusal.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

const h = vi.hoisted(() => ({
  audit: vi.fn(async (..._a: unknown[]) => undefined),
}));

vi.mock('@/server/services/audit', () => ({
  audit: (...a: unknown[]) => h.audit(...a),
  insertAuditRowReported: vi.fn(async () => undefined),
}));
vi.mock('@/server/services/integration-events', () => ({
  dispatchEvent: vi.fn(async () => undefined),
}));
vi.mock('@/server/services/platform/sessions', () => ({
  revokeAllSessionsForUser: vi.fn(async () => ({ ok: true, sessionIds: [] })),
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => null }));
vi.mock('@/lib/email/resend', () => ({ sendEmail: vi.fn(async () => ({ ok: true, id: 't' })) }));

import {
  TEAM_INVITES_OWNER_ADMIN_ONLY_COPY,
  TEAM_REMOVE_OWNER_ADMIN_ONLY_COPY,
  TEAM_ROLE_OWNER_ADMIN_ONLY_COPY,
  TEAM_WAREHOUSE_ACCESS_OWNER_ADMIN_ONLY_COPY,
  TeamService,
} from './team';

const ORG = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const MEMBER = '44444444-4444-4444-8444-444444444444';
const INVITE = '55555555-5555-4555-8555-555555555555';
const USER = '66666666-6666-4666-8666-666666666666';

type Perm = 'members:invite' | 'members:update_role' | 'members:remove';

const CASES: Array<{
  name: string;
  permission: Perm;
  copy: string;
  call: (svc: TeamService) => Promise<unknown>;
}> = [
  {
    name: 'invite',
    permission: 'members:invite',
    copy: TEAM_INVITES_OWNER_ADMIN_ONLY_COPY,
    call: (svc) =>
      svc.invite({
        email: 'new.person@example.invalid',
        role: 'manager',
        organizationName: 'Example Org',
        inviterName: 'Example Inviter',
      }),
  },
  {
    name: 'revokeInvite',
    permission: 'members:invite',
    copy: TEAM_INVITES_OWNER_ADMIN_ONLY_COPY,
    call: (svc) => svc.revokeInvite(INVITE),
  },
  {
    name: 'resendInvite',
    permission: 'members:invite',
    copy: TEAM_INVITES_OWNER_ADMIN_ONLY_COPY,
    call: (svc) => svc.resendInvite(INVITE),
  },
  {
    name: 'updateMemberRole',
    permission: 'members:update_role',
    copy: TEAM_ROLE_OWNER_ADMIN_ONLY_COPY,
    call: (svc) => svc.updateMemberRole(MEMBER, 'manager'),
  },
  {
    name: 'setDeliveryDriver',
    permission: 'members:update_role',
    copy: TEAM_ROLE_OWNER_ADMIN_ONLY_COPY,
    call: (svc) => svc.setDeliveryDriver(MEMBER, true),
  },
  {
    name: 'removeMember',
    permission: 'members:remove',
    copy: TEAM_REMOVE_OWNER_ADMIN_ONLY_COPY,
    call: (svc) => svc.removeMember(MEMBER),
  },
  {
    name: 'setMemberWarehouseAccess',
    permission: 'members:invite',
    copy: TEAM_WAREHOUSE_ACCESS_OWNER_ADMIN_ONLY_COPY,
    call: (svc) => svc.setMemberWarehouseAccess({ userId: USER, allWarehouses: true }),
  },
];

function service(
  role: 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
  permissions: string[],
) {
  const stub = makeSupabaseStub({});
  const ctx = makeServiceContext(stub.client, {
    role,
    organizationId: ORG,
    userId: ACTOR,
    permissions: new Set(permissions),
  });
  return { stub, svc: new TeamService(ctx as never) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each(CASES)('TeamService.$name', ({ permission, copy, call }) => {
  it.each(['manager', 'staff', 'viewer'] as const)(
    'refuses a %s who holds the permission, with the owner-or-admin sentence, before any read or write',
    async (role) => {
      const { stub, svc } = service(role, [permission]);

      await expect(call(svc)).rejects.toMatchObject({ code: 'forbidden', message: copy });

      expect(stub.fromCalls).toEqual([]);
      expect(h.audit).not.toHaveBeenCalled();
    },
  );

  it('keeps the permission refusal for a manager without the permission', async () => {
    const { stub, svc } = service('manager', []);

    await expect(call(svc)).rejects.toMatchObject({
      code: 'forbidden',
      missingPermission: permission,
    });
    expect(stub.fromCalls).toEqual([]);
  });

  it('keeps the permission refusal for an admin whose permission was revoked', async () => {
    const { stub, svc } = service('admin', []);

    await expect(call(svc)).rejects.toMatchObject({
      code: 'forbidden',
      missingPermission: permission,
    });
    expect(stub.fromCalls).toEqual([]);
  });

  it.each(['owner', 'admin'] as const)('lets an %s who holds the permission past the gate', async (role) => {
    const { stub, svc } = service(role, [permission]);

    // The stub answers every read with no row, so the call may end in its own
    // later refusal; what matters is that it got past the gate and read.
    await call(svc).catch((e: unknown) => {
      expect((e as { message?: string }).message).not.toBe(copy);
    });

    expect(stub.fromCalls.length).toBeGreaterThan(0);
  });
});
