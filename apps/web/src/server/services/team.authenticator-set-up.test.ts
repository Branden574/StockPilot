import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext } from '@/test/supabase-mock';

import { TeamService } from './team';

/**
 * The Team page's Authenticator set-up list: the members of the organization
 * who have no verified authenticator, read through the member's own client
 * with the database function members_without_authenticator (0628). Only a
 * person who holds members:invite reads it (the same permission the pending
 * invitations ask); the function is called with the context's organization and
 * nothing else; an answer that cannot be read as a list, or an error, is a
 * failed read (reported by its code only), never a thrown page error.
 */

const h = vi.hoisted(() => ({ report: vi.fn(async () => undefined) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, resetAt: Date.now() + 60_000 })),
}));
vi.mock('@/lib/email/resend', () => ({ sendEmail: vi.fn(async () => ({ ok: true, id: 'test' })) }));
vi.mock('./audit', () => ({
  audit: vi.fn(async () => undefined),
  insertAuditRowReported: vi.fn(async () => undefined),
}));

const ORG = '0f1e2d3c-4b5a-4968-8776-655443322110';

const ROW = {
  member_id: 'a1b2c3d4-0000-4000-8000-000000000001',
  user_id: 'a1b2c3d4-0000-4000-8000-0000000000f1',
  role: 'staff',
  accepted_at: '2026-11-20T10:15:00+00:00',
  asked: true,
};

function client(result: { data: unknown; error: unknown } = { data: [ROW], error: null }) {
  return { rpc: vi.fn(async () => result) };
}

function service(
  supabase: ReturnType<typeof client>,
  over: Parameters<typeof makeServiceContext>[1] = {},
) {
  return new TeamService(
    makeServiceContext(supabase, { organizationId: ORG, role: 'admin', ...over }) as never,
  );
}

beforeEach(() => {
  h.report.mockClear();
});

describe('the permission', () => {
  it.each(['manager', 'staff', 'viewer'] as const)(
    'a %s is refused and the database function is not called',
    async (role) => {
      const db = client();
      await expect(service(db, { role }).listMembersWithoutAuthenticator()).rejects.toMatchObject({
        name: 'ServiceError',
        code: 'forbidden',
      });
      expect(db.rpc).not.toHaveBeenCalled();
    },
  );

  it('an admin whose Invite members permission is off is refused and the function is not called', async () => {
    const db = client();
    const without = new Set(['members:read']);
    await expect(
      service(db, { role: 'admin', permissions: without }).listMembersWithoutAuthenticator(),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a session that owes the authenticator step is stopped before the read', async () => {
    const db = client();
    await expect(
      service(db, { mfaRequired: true, mfaSatisfied: false }).listMembersWithoutAuthenticator(),
    ).rejects.toBeTruthy();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each(['owner', 'admin'] as const)('an %s reads, with the context organization only', async (role) => {
    const db = client();
    await service(db, { role }).listMembersWithoutAuthenticator();
    expect(db.rpc.mock.calls).toEqual([['members_without_authenticator', { p_organization_id: ORG }]]);
  });
});

describe('who is offered the list', () => {
  it('a manager granted Invite members gets no state, no database call and no report', async () => {
    const db = client();
    const out = await service(db, {
      role: 'manager',
      permissions: new Set(['members:invite']),
    }).listMembersWithoutAuthenticator();
    expect(out).toBeUndefined();
    expect(db.rpc).not.toHaveBeenCalled();
    expect(h.report).not.toHaveBeenCalled();
  });

  it.each(['owner', 'admin'] as const)('an %s holding Invite members still gets the list', async (role) => {
    const db = client();
    const out = await service(db, {
      role,
      permissions: new Set(['members:invite']),
    }).listMembersWithoutAuthenticator();
    expect(out?.kind).toBe('ok');
    expect(db.rpc).toHaveBeenCalledTimes(1);
  });
});

describe('the rows', () => {
  it('maps the answer to member id, account id, role, acceptance time and asked', async () => {
    const out = await service(client()).listMembersWithoutAuthenticator();
    expect(out).toEqual({
      kind: 'ok',
      rows: [
        {
          memberId: ROW.member_id,
          userId: ROW.user_id,
          role: 'staff',
          acceptedAt: ROW.accepted_at,
          asked: true,
        },
      ],
    });
  });

  it('keeps asked false as false and the order of the answer', async () => {
    const second = { ...ROW, member_id: 'a1b2c3d4-0000-4000-8000-000000000002', role: 'viewer', asked: false };
    const out = await service(client({ data: [ROW, second], error: null })).listMembersWithoutAuthenticator();
    expect(out?.kind).toBe('ok');
    if (out?.kind !== 'ok') return;
    expect(out.rows.map((r) => [r.memberId, r.role, r.asked])).toEqual([
      [ROW.member_id, 'staff', true],
      [second.member_id, 'viewer', false],
    ]);
  });

  it('an empty answer is an empty list, and a null answer too', async () => {
    expect(await service(client({ data: [], error: null })).listMembersWithoutAuthenticator()).toEqual({
      kind: 'ok',
      rows: [],
    });
    expect(await service(client({ data: null, error: null })).listMembersWithoutAuthenticator()).toEqual({
      kind: 'ok',
      rows: [],
    });
  });
});

describe('a read that failed', () => {
  it('an error is a failed read, reported by its code only', async () => {
    const db = client({ data: null, error: { code: '57014', message: 'canceling statement' } });
    const out = await service(db).listMembersWithoutAuthenticator();
    expect(out).toEqual({ kind: 'failed' });
    expect(h.report).toHaveBeenCalledTimes(1);
    const [err, ctx] = h.report.mock.calls[0] as unknown as [Error, { organizationId: string; extra: unknown }];
    expect(err.message).toBe('members_without_authenticator failed (57014)');
    expect(ctx.organizationId).toBe(ORG);
  });

  it('the database refusal is a failed read too (the page is open to the permission only)', async () => {
    const db = client({ data: null, error: { code: '42501', message: 'x' } });
    expect(await service(db).listMembersWithoutAuthenticator()).toEqual({ kind: 'failed' });
  });

  it.each([
    ['not a list', { not: 'a list' }],
    ['a row with no member id', [{ ...ROW, member_id: null }]],
    ['a row with an unknown role', [{ ...ROW, role: 'root' }]],
    ['a row whose asked is not a boolean', [{ ...ROW, asked: 'yes' }]],
  ])('%s is a failed read, not a partial list', async (_name, data) => {
    expect(await service(client({ data, error: null })).listMembersWithoutAuthenticator()).toEqual({
      kind: 'failed',
    });
  });
});
