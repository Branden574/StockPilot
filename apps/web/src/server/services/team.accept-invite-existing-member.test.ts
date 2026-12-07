// apps/web/src/server/services/team.accept-invite-existing-member.test.ts
//
// acceptInviteWithToken reads the person's membership of the invite's
// organization before it writes anything:
//   - an ACCEPTED membership is left exactly as it is (role, flags, warehouse
//     access, default organization); the invite is marked used and the result
//     says the person is already a member;
//   - a membership row that is not accepted yet is completed as before;
//   - no membership row: the membership is created as before;
//   - a failed membership read refuses the acceptance and writes nothing;
//   - the invite is claimed (marked used) before the membership is written,
//     and only while it is still open: a claim that matches no row answers
//     as a closed invite and writes nothing else, a failed claim refuses, and
//     a membership write that fails gives the claim back, but only on a row
//     that is still not revoked and not expired (asked back): otherwise the
//     invite stays claimed and the answer is the closed-invite one. A give-back
//     writes accepted_at only. No database text is in any answer.
//
// The admin client is mocked via `@/lib/supabase/admin`. setup.ts mocks
// `@/server/services/audit`: audit() is a no-op spy and insertAuditRowReported
// hands its row to the mocked admin client (audit_logs.insert).
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { audit } from '@/server/services/audit';
import { makeSupabaseStub, type MockCall, type SupabaseStub } from '@/test/supabase-mock';

import { ServiceError } from './context';
import { acceptInviteWithToken } from './team';

import { createAdminClient } from '@/lib/supabase/admin';

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(),
}));
const reportError = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

const ORG = 'org-1';
const USER = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const WH1 = '11111111-1111-1111-1111-111111111111';
const WH2 = '22222222-2222-2222-2222-222222222222';
const EMAIL = 'member.person@example.test';

const futureIso = () => new Date(Date.now() + 86_400_000).toISOString();

function inviteRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'invite-1',
    organization_id: ORG,
    email: EMAIL,
    role: 'viewer',
    expires_at: futureIso(),
    accepted_at: null,
    warehouse_id: WH1,
    charter_id: null,
    charter_ids: null,
    all_warehouses: false,
    invited_by: 'inviter-1',
    ...overrides,
  };
}

type MembershipRead =
  | { row: { id: string; role: string; accepted_at: string | null } | null }
  | { error: { message: string } };

/**
 * One admin-client stub for the whole accept path. The membership read is
 * answered only when it asks for this organization and this person, so a
 * read that forgets either filter finds nothing.
 */
function stubFor(
  invite: Record<string, unknown>,
  membership: MembershipRead,
  options: {
    claim?: 'row' | 'none' | 'fails';
    /** What giving the claim back finds: its row, no row (closed meanwhile), or a failed write. */
    release?: 'row' | 'none' | 'fails';
    /** true: an ordinary write failure. 'foreign_key': a row the write names is gone (23503). */
    memberWriteFails?: boolean | 'foreign_key';
    /** Whether the invite's sender still has a membership row here (default: yes). */
    senderIsMember?: boolean;
    /** The read of the sender's membership fails. */
    senderReadFails?: boolean;
    signedInEmail?: string;
  } = {},
): SupabaseStub {
  const claim = options.claim ?? 'row';
  const stub = makeSupabaseStub({
    'organization_invites.select': { data: [invite], error: null },
    // The claim sets accepted_at and asks the row back; giving a claim back
    // clears it.
    'organization_invites.update': (call: MockCall) => {
      const values = call.args[0]?.[0] as Record<string, unknown>;
      if (values.accepted_at === null) {
        if (options.release === 'fails') return { data: null, error: { message: 'release reset' } };
        return { data: options.release === 'none' ? [] : [{ id: invite.id }], error: null };
      }
      if (claim === 'fails') return { data: null, error: { message: 'connection reset' } };
      return { data: claim === 'row' ? [{ id: invite.id }] : [], error: null };
    },
    // Serves the email match and the default-organization read. No default
    // organization yet, so the path that sets one is reachable.
    'user_profiles.select': {
      data: [{ email: options.signedInEmail ?? EMAIL, default_organization_id: null }],
      error: null,
    },
    'user_profiles.update': { data: null, error: null },
    'organization_members.select': (call: MockCall) => {
      if ('error' in membership) return { data: null, error: membership.error };
      const filters = call.methods
        .map((m, i) => (m === 'eq' ? (call.args[i] as [string, unknown]) : null))
        .filter((f): f is [string, unknown] => f !== null);
      const asksOrg = filters.some(([c, v]) => c === 'organization_id' && v === ORG);
      const asksUser = filters.some(([c, v]) => c === 'user_id' && v === USER);
      // The give-back's read of the invite's sender.
      const sender = invite.invited_by as string | null;
      if (asksOrg && sender && filters.some(([c, v]) => c === 'user_id' && v === sender)) {
        if (options.senderReadFails) return { data: null, error: { message: 'sender read reset' } };
        return { data: options.senderIsMember === false ? [] : [{ id: 'member-sender' }], error: null };
      }
      return { data: asksOrg && asksUser && membership.row ? [membership.row] : [], error: null };
    },
    'organization_members.insert':
      options.memberWriteFails === 'foreign_key'
        ? {
            data: null,
            error: {
              code: '23503',
              message: 'insert or update on table "organization_members" violates foreign key constraint',
            },
          }
        : options.memberWriteFails
          ? { data: null, error: { message: 'relation "organization_members" connection reset' } }
          : { data: null, error: null },
    'organization_members.update': { data: null, error: null },
    'warehouses.select': { data: [{ id: WH1 }, { id: WH2 }], error: null },
    'user_warehouse_assignments.select': { data: null, error: null },
    'user_warehouse_assignments.insert': { data: null, error: null },
    'audit_logs.insert': { data: null, error: null },
  });
  vi.mocked(createAdminClient).mockReturnValue(stub.client);
  return stub;
}

/** Every write chain recorded against a table: insert/upsert, update, delete. */
function writesTo(stub: SupabaseStub, table: string) {
  return ['insert', 'update', 'delete'].flatMap((op) => stub.chainsAll.get(`${table}.${op}`) ?? []);
}

function inviteUpdates(stub: SupabaseStub) {
  return (stub.chainArgsAll.get('organization_invites.update') ?? []).map(
    (args) => args[0]?.[0] as Record<string, unknown>,
  );
}

function auditRows(stub: SupabaseStub) {
  return (stub.chainArgsAll.get('audit_logs.insert') ?? []).map(
    (args) => args[0]?.[0] as Record<string, unknown>,
  );
}

describe('acceptInviteWithToken: the person is already an accepted member', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['owner', inviteRow({ role: 'viewer', warehouse_id: WH1 })],
    ['admin', inviteRow({ role: 'viewer', warehouse_id: null, all_warehouses: true })],
  ])(
    'leaves an accepted %s membership as it is and marks the invite used',
    async (existingRole, invite) => {
      const stub = stubFor(invite, {
        row: { id: 'member-1', role: existingRole, accepted_at: '2026-01-02T03:04:05.000Z' },
      });

      const result = await acceptInviteWithToken('tok', USER);

      // Nothing about the membership, the warehouse access or the profile.
      expect(writesTo(stub, 'organization_members')).toEqual([]);
      expect(writesTo(stub, 'user_warehouse_assignments')).toEqual([]);
      expect(writesTo(stub, 'user_profiles')).toEqual([]);
      expect(vi.mocked(audit)).not.toHaveBeenCalled();

      expect(result).toEqual({ organizationId: ORG, alreadyMember: true });

      // The invite is used, so the link cannot be pressed again.
      const updates = inviteUpdates(stub);
      expect(updates).toHaveLength(1);
      expect(updates[0]).toEqual({ accepted_at: expect.any(String) });
      const updateArgs = stub.chainArgs.get('organization_invites.update') ?? [];
      expect(updateArgs).toContainEqual(['id', 'invite-1']);

      // The record says the invite was closed for an existing member and
      // that the role stayed; it never claims the invite's role was given.
      const rows = auditRows(stub);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        organization_id: ORG,
        user_id: USER,
        event: 'user.invite.accepted',
        metadata: {
          invite_id: 'invite-1',
          already_member: true,
          invite_role: 'viewer',
          member_role: existingRole,
        },
      });
      expect((rows[0]?.metadata as Record<string, unknown>).role).toBeUndefined();
    },
  );
});

describe('acceptInviteWithToken: an owner row, and marking the invite used', () => {
  beforeEach(() => vi.clearAllMocks());

  it('leaves an owner row as it is even when it is not accepted', async () => {
    const stub = stubFor(inviteRow({ role: 'viewer' }), {
      row: { id: 'member-1', role: 'owner', accepted_at: null },
    });

    const result = await acceptInviteWithToken('tok', USER);

    expect(writesTo(stub, 'organization_members')).toEqual([]);
    expect(writesTo(stub, 'user_warehouse_assignments')).toEqual([]);
    expect(writesTo(stub, 'user_profiles')).toEqual([]);
    expect(inviteUpdates(stub)).toEqual([{ accepted_at: expect.any(String) }]);
    expect(result).toEqual({ organizationId: ORG, alreadyMember: true });
    expect(auditRows(stub)[0]).toMatchObject({
      event: 'user.invite.accepted',
      metadata: { already_member: true, invite_role: 'viewer', member_role: 'owner' },
    });
  });

  it('refuses when the claim cannot be written, and writes nothing else', async () => {
    const stub = stubFor(
      inviteRow(),
      { row: { id: 'member-1', role: 'admin', accepted_at: '2026-01-02T03:04:05.000Z' } },
      { claim: 'fails' },
    );

    await expect(acceptInviteWithToken('tok', USER)).rejects.toMatchObject({
      code: 'internal_error',
      message: 'An internal error occurred. Please try again.',
    });
    expect(writesTo(stub, 'organization_members')).toEqual([]);
    expect(writesTo(stub, 'audit_logs')).toEqual([]);
  });

  it('refuses before creating a membership when the claim cannot be written', async () => {
    const stub = stubFor(inviteRow(), { row: null }, { claim: 'fails' });

    await expect(acceptInviteWithToken('tok', USER)).rejects.toMatchObject({ code: 'internal_error' });
    expect(writesTo(stub, 'organization_members')).toEqual([]);
    expect(writesTo(stub, 'user_warehouse_assignments')).toEqual([]);
    expect(writesTo(stub, 'user_profiles')).toEqual([]);
    expect(writesTo(stub, 'audit_logs')).toEqual([]);
  });

  it('marks nothing used for a signed-in person whose address is not the invite\'s', async () => {
    const stub = stubFor(
      inviteRow(),
      { row: { id: 'member-1', role: 'admin', accepted_at: '2026-01-02T03:04:05.000Z' } },
      { signedInEmail: 'someone.else@example.test' },
    );

    const outcome = await acceptInviteWithToken('tok', USER).then(
      () => null,
      (e: unknown) => e,
    );

    expect(outcome).toBeInstanceOf(ServiceError);
    expect((outcome as ServiceError).code).toBe('forbidden');
    expect(writesTo(stub, 'organization_invites')).toEqual([]);
    expect(writesTo(stub, 'organization_members')).toEqual([]);
    expect(writesTo(stub, 'audit_logs')).toEqual([]);
  });
});

describe('acceptInviteWithToken: everyone else', () => {
  beforeEach(() => vi.clearAllMocks());

  it('completes a membership row that is not accepted yet, as before', async () => {
    const stub = stubFor(inviteRow({ role: 'staff' }), {
      row: { id: 'member-1', role: 'viewer', accepted_at: null },
    });

    const result = await acceptInviteWithToken('tok', USER);

    expect(result).toEqual({ organizationId: ORG, alreadyMember: false });
    const upserts = stub.chainArgsAll.get('organization_members.insert') ?? [];
    expect(upserts).toHaveLength(1);
    expect(upserts[0]?.[0]).toEqual([
      {
        organization_id: ORG,
        user_id: USER,
        role: 'staff',
        invited_by: 'inviter-1',
        accepted_at: expect.any(String),
      },
      { onConflict: 'organization_id,user_id' },
    ]);
    expect(stub.chainArgsAll.get('user_warehouse_assignments.insert') ?? []).toHaveLength(1);
    expect(inviteUpdates(stub)).toEqual([{ accepted_at: expect.any(String) }]);
    expect(auditRows(stub)[0]).toMatchObject({
      event: 'user.invite.accepted',
      metadata: { invite_id: 'invite-1', role: 'staff' },
    });
  });

  it('creates the membership when there is none, writing what it wrote before', async () => {
    const stub = stubFor(inviteRow({ role: 'viewer', warehouse_id: null, all_warehouses: true }), {
      row: null,
    });

    const result = await acceptInviteWithToken('tok', USER);

    expect(result).toEqual({ organizationId: ORG, alreadyMember: false });
    const upserts = stub.chainArgsAll.get('organization_members.insert') ?? [];
    expect(upserts).toHaveLength(1);
    expect(upserts[0]?.[0]).toEqual([
      {
        organization_id: ORG,
        user_id: USER,
        role: 'viewer',
        invited_by: 'inviter-1',
        accepted_at: expect.any(String),
        all_warehouses: true,
      },
      { onConflict: 'organization_id,user_id' },
    ]);
    expect(stub.chainArgsAll.get('user_warehouse_assignments.insert') ?? []).toHaveLength(2);
    expect(vi.mocked(audit)).toHaveBeenCalledTimes(1);
    expect(inviteUpdates(stub)).toEqual([{ accepted_at: expect.any(String) }]);
    // No default organization yet, so this one becomes it.
    const profileUpdates = (stub.chainArgsAll.get('user_profiles.update') ?? []).map(
      (args) => args[0]?.[0],
    );
    expect(profileUpdates).toEqual([{ default_organization_id: ORG }]);
    expect(auditRows(stub)).toEqual([
      {
        organization_id: ORG,
        user_id: USER,
        event: 'user.invite.accepted',
        metadata: {
          invite_id: 'invite-1',
          role: 'viewer',
          warehouse_id: null,
          charter_id: null,
          charter_ids: [null],
          all_warehouses: true,
        },
      },
    ]);
  });

  it('refuses when the membership cannot be read, and writes nothing', async () => {
    const stub = stubFor(inviteRow(), { error: { message: 'connection reset' } });

    const outcome = await acceptInviteWithToken('tok', USER).then(
      () => null,
      (e: unknown) => e,
    );

    expect(outcome).toBeInstanceOf(ServiceError);
    expect((outcome as ServiceError).code).toBe('internal_error');
    expect(writesTo(stub, 'organization_members')).toEqual([]);
    expect(writesTo(stub, 'user_warehouse_assignments')).toEqual([]);
    expect(writesTo(stub, 'organization_invites')).toEqual([]);
    expect(writesTo(stub, 'user_profiles')).toEqual([]);
    expect(writesTo(stub, 'audit_logs')).toEqual([]);
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });
});

describe('acceptInviteWithToken: a revoked invite (S11-A)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('refuses a revoked invite as expired, whatever its expiry says, and writes nothing', async () => {
    const stub = stubFor(inviteRow({ revoked_at: '2026-01-02T03:04:05.000Z' }), { row: null });
    await expect(acceptInviteWithToken('tok', USER)).rejects.toMatchObject({
      code: 'validation_error',
      message: 'Invite has expired',
    });
    const read = stub.chainArgs.get('organization_invites.select')!;
    expect(String(read[0]?.[0])).toContain('revoked_at');
    expect(writesTo(stub, 'organization_members')).toEqual([]);
    expect(writesTo(stub, 'organization_invites')).toEqual([]);
    expect(writesTo(stub, 'audit_logs')).toEqual([]);
  });

  it('accepts an invite that is not revoked (control)', async () => {
    const stub = stubFor(inviteRow({ revoked_at: null }), { row: null });
    await expect(acceptInviteWithToken('tok', USER)).resolves.toMatchObject({
      organizationId: ORG,
      alreadyMember: false,
    });
    expect(writesTo(stub, 'organization_members').length).toBeGreaterThan(0);
  });
});

describe('acceptInviteWithToken: the invite is claimed while it is still open', () => {
  beforeEach(() => vi.clearAllMocks());

  it('claims only an open invite (not accepted, not revoked, not expired) and asks the row back', async () => {
    const stub = stubFor(inviteRow(), { row: null });
    await acceptInviteWithToken('tok', USER);

    const claim = (stub.chainArgsAll.get('organization_invites.update') ?? [])[0]!;
    const methods = (stub.chainsAll.get('organization_invites.update') ?? [])[0]!;
    expect(claim[0]?.[0]).toEqual({ accepted_at: expect.any(String) });
    expect(claim).toContainEqual(['id', 'invite-1']);
    expect(claim).toContainEqual(['accepted_at', null]);
    expect(claim).toContainEqual(['revoked_at', null]);
    const gtAt = methods.indexOf('gt');
    expect(gtAt).toBeGreaterThan(-1);
    expect(claim[gtAt]?.[0]).toBe('expires_at');
    // The row is asked back (the stub does not record maybeSingle itself).
    expect(methods.at(-1)).toBe('select');
  });

  it('claims the invite before the membership is written', async () => {
    const stub = stubFor(inviteRow(), { row: null });
    await acceptInviteWithToken('tok', USER);

    const firstClaim = stub.fromCalls.findIndex(
      (t, i) =>
        t === 'organization_invites' &&
        stub.fromCalls.slice(0, i).filter((x) => x === 'organization_invites').length === 1,
    );
    const membershipWrite = stub.fromCalls.lastIndexOf('organization_members');
    expect(firstClaim).toBeGreaterThan(-1);
    expect(firstClaim).toBeLessThan(membershipWrite);
    // One claim, nothing given back.
    expect(inviteUpdates(stub)).toEqual([{ accepted_at: expect.any(String) }]);
  });

  it.each([
    ['a new member', null],
    ['an existing member', { id: 'member-1', role: 'admin', accepted_at: '2026-01-02T03:04:05.000Z' }],
  ])(
    'answers as a closed invite when the claim matches no row (%s), and writes nothing else',
    async (_label, row) => {
      const stub = stubFor(inviteRow(), { row }, { claim: 'none' });

      await expect(acceptInviteWithToken('tok', USER)).rejects.toMatchObject({
        code: 'validation_error',
        message: 'Invite has expired',
      });
      expect(writesTo(stub, 'organization_members')).toEqual([]);
      expect(writesTo(stub, 'user_warehouse_assignments')).toEqual([]);
      expect(writesTo(stub, 'user_profiles')).toEqual([]);
      expect(writesTo(stub, 'audit_logs')).toEqual([]);
      expect(vi.mocked(audit)).not.toHaveBeenCalled();
    },
  );

  it('gives the claim back when the membership write fails: its own claim, on a row still open, asked back', async () => {
    const stub = stubFor(inviteRow(), { row: null }, { memberWriteFails: true });

    const outcome = await acceptInviteWithToken('tok', USER).then(
      () => null,
      (e: unknown) => e,
    );
    // The fixed sentence, never the database's words (kept for the report).
    expect(outcome).toBeInstanceOf(ServiceError);
    expect((outcome as ServiceError).code).toBe('internal_error');
    expect((outcome as ServiceError).message).toBe('An internal error occurred. Please try again.');
    expect((outcome as ServiceError).message).not.toContain('organization_members');
    expect((outcome as ServiceError).internalDetail).toContain('connection reset');

    const updates = stub.chainArgsAll.get('organization_invites.update') ?? [];
    const methods = stub.chainsAll.get('organization_invites.update') ?? [];
    expect(updates).toHaveLength(2);
    const claimedAt = (updates[0]?.[0]?.[0] as { accepted_at: string }).accepted_at;
    expect(updates[1]).toContainEqual(['id', 'invite-1']);
    expect(updates[1]).toContainEqual(['accepted_at', claimedAt]);
    // Only a row that is still not revoked and not expired, and asked back.
    expect(updates[1]).toContainEqual(['revoked_at', null]);
    const gtAt = methods[1]!.indexOf('gt');
    expect(gtAt).toBeGreaterThan(-1);
    expect(updates[1]?.[gtAt]?.[0]).toBe('expires_at');
    expect(methods[1]!.at(-1)).toBe('select');
    expect(writesTo(stub, 'user_warehouse_assignments')).toEqual([]);
    expect(writesTo(stub, 'audit_logs')).toEqual([]);
  });

  it('a give-back writes accepted_at only: it never clears revoked_at or moves the expiry', async () => {
    const stub = stubFor(inviteRow(), { row: null }, { memberWriteFails: true });
    await acceptInviteWithToken('tok', USER).catch(() => undefined);

    const release = (stub.chainArgsAll.get('organization_invites.update') ?? [])[1]!;
    expect(release[0]?.[0]).toEqual({ accepted_at: null });
    expect(Object.keys(release[0]?.[0] as object)).toEqual(['accepted_at']);
  });

  it('an invite revoked or expired after the claim stays closed when the membership write fails', async () => {
    const stub = stubFor(inviteRow(), { row: null }, { memberWriteFails: true, release: 'none' });

    // The give-back matched no row: the invite stays claimed and the answer
    // is the closed-invite one.
    await expect(acceptInviteWithToken('tok', USER)).rejects.toMatchObject({
      code: 'validation_error',
      message: 'Invite has expired',
    });
    // The claim, one give-back that matched nothing, and no other write.
    expect(inviteUpdates(stub)).toEqual([{ accepted_at: expect.any(String) }, { accepted_at: null }]);
    expect(writesTo(stub, 'organization_invites')).toHaveLength(2);
    expect(writesTo(stub, 'user_warehouse_assignments')).toEqual([]);
    expect(writesTo(stub, 'user_profiles')).toEqual([]);
    expect(writesTo(stub, 'audit_logs')).toEqual([]);
    // The membership failure is still reported.
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'team.invite.accept_membership', organizationId: ORG }),
    );
  });

  it('a give-back matches the invite only while it still names the sender it was read with', async () => {
    const stub = stubFor(inviteRow(), { row: null }, { memberWriteFails: true });
    await acceptInviteWithToken('tok', USER).catch(() => undefined);

    const release = (stub.chainArgsAll.get('organization_invites.update') ?? [])[1]!;
    expect(release).toContainEqual(['invited_by', 'inviter-1']);
  });

  it('a give-back for an invite read with no sender matches only a row that still has none', async () => {
    const stub = stubFor(inviteRow({ invited_by: null }), { row: null }, { memberWriteFails: true });
    await acceptInviteWithToken('tok', USER).catch(() => undefined);

    const release = (stub.chainArgsAll.get('organization_invites.update') ?? [])[1]!;
    const methods = (stub.chainsAll.get('organization_invites.update') ?? [])[1]!;
    const at = release.findIndex((a) => a?.[0] === 'invited_by');
    expect(at).toBeGreaterThan(-1);
    expect(release[at]).toEqual(['invited_by', null]);
    expect(methods[at]).toBe('is');
  });

  it('keeps the claim when the membership write fails because a row it names is gone', async () => {
    const stub = stubFor(inviteRow(), { row: null }, { memberWriteFails: 'foreign_key' });

    await expect(acceptInviteWithToken('tok', USER)).rejects.toMatchObject({
      code: 'validation_error',
      message: 'Invite has expired',
    });
    // The claim and nothing else: no give-back.
    expect(inviteUpdates(stub)).toEqual([{ accepted_at: expect.any(String) }]);
    expect(writesTo(stub, 'user_warehouse_assignments')).toEqual([]);
    expect(writesTo(stub, 'user_profiles')).toEqual([]);
    expect(writesTo(stub, 'audit_logs')).toEqual([]);
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'team.invite.accept_membership', organizationId: ORG }),
    );
  });

  it('keeps the claim when the invite\'s sender has no membership here any more', async () => {
    const stub = stubFor(inviteRow(), { row: null }, { memberWriteFails: true, senderIsMember: false });

    await expect(acceptInviteWithToken('tok', USER)).rejects.toMatchObject({
      code: 'validation_error',
      message: 'Invite has expired',
    });
    expect(inviteUpdates(stub)).toEqual([{ accepted_at: expect.any(String) }]);
    expect(writesTo(stub, 'audit_logs')).toEqual([]);
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'team.invite.accept_membership', organizationId: ORG }),
    );
  });

  it('keeps the claim when the sender\'s membership cannot be read, with the fixed sentence', async () => {
    const stub = stubFor(inviteRow(), { row: null }, { memberWriteFails: true, senderReadFails: true });

    await expect(acceptInviteWithToken('tok', USER)).rejects.toMatchObject({
      code: 'internal_error',
      message: 'An internal error occurred. Please try again.',
    });
    expect(inviteUpdates(stub)).toEqual([{ accepted_at: expect.any(String) }]);
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'team.invite.accept_release_claim', organizationId: ORG }),
    );
  });

  it('a give-back that cannot be written is reported, and the answer is the fixed sentence', async () => {
    stubFor(inviteRow(), { row: null }, { memberWriteFails: true, release: 'fails' });

    await expect(acceptInviteWithToken('tok', USER)).rejects.toMatchObject({
      code: 'internal_error',
      message: 'An internal error occurred. Please try again.',
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'team.invite.accept_release_claim', organizationId: ORG }),
    );
  });
});
