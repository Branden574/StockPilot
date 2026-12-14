import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { sendEmail } from '@/lib/email/resend';

import { TeamService } from './team';

/**
 * An invitation or a resend sends an email to any address the admin types, so
 * each is counted per acting admin and per organization before anything is
 * written or sent (closed: a limiter that cannot count refuses). The counts
 * are generous enough for one admin to invite a whole staff in a sitting.
 */

vi.mock('@/lib/email/resend', () => ({
  sendEmail: vi.fn(async () => ({ ok: true, id: 'test' })),
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));

const checkRateLimit = vi.fn();
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimit(...args),
}));

const allowed = { allowed: true, count: 1, resetAt: Date.now() + 60_000 };
const refused = { allowed: false, count: 100, resetAt: Date.now() + 60_000 };

function newInviteStub() {
  return makeSupabaseStub({
    'organization_invites.select': { data: null, error: null },
    'organization_invites.insert': {
      data: { id: 'invite-1', token: 'tokHvwVujKf', email: 'theo@north.example' },
      error: null,
    },
    'organization_members.select': { data: null, error: null },
    'user_profiles.select': {
      data: { full_name: 'Carsten Hartley Fowler', email: 'carsten@north.example' },
      error: null,
    },
  });
}

function existingInviteStub() {
  return makeSupabaseStub({
    'organization_invites.select': {
      data: {
        id: 'invite-1',
        email: 'theo@north.example',
        role: 'staff',
        token: 'tokHvwVujKf',
        accepted_at: null,
        organizations: { name: 'Example Charter Group' },
      },
      error: null,
    },
    'organization_invites.update': {
      data: { id: 'invite-1', expires_at: '2026-06-03T18:00:00.000Z' },
      error: null,
    },
    'user_profiles.select': {
      data: { full_name: 'Carsten Hartley Fowler', email: 'carsten@north.example' },
      error: null,
    },
  });
}

const INVITE = {
  email: 'theo@north.example',
  role: 'viewer' as const,
  organizationName: 'Example Charter Group',
  inviterName: 'Carsten',
  allWarehouses: true,
};

function ctxFor(stub: ReturnType<typeof makeSupabaseStub>) {
  return makeServiceContext(stub.client, {
    role: 'admin',
    userId: 'user-admin-1',
    organizationId: 'org-1',
  });
}

const ADMIN_KEY = 'invite-mail-admin-by:user-admin-1';
const ORG_KEY = 'invite-mail-org:org-1';
const HOUR = 60 * 60_000;

beforeEach(() => {
  vi.clearAllMocks();
  checkRateLimit.mockResolvedValue(allowed);
});

describe('invite and resend: the per-admin and per-organization limits', () => {
  it('invite counts the acting admin, then the organization, closed, before it writes or sends', async () => {
    const stub = newInviteStub();
    await new TeamService(ctxFor(stub)).invite(INVITE);
    expect(checkRateLimit.mock.calls).toEqual([
      [ADMIN_KEY, 100, HOUR, 'closed'],
      [ORG_KEY, 300, HOUR, 'closed'],
    ]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the admin', ADMIN_KEY, 'You have sent too many invitations. Try again in an hour.'],
    [
      'the organization',
      ORG_KEY,
      'Too many invitations have been sent for this organization. Try again in an hour.',
    ],
  ])('invite over %s limit writes nothing and sends nothing', async (_who, key, copy) => {
    checkRateLimit.mockImplementation(async (k: string) => (k === key ? refused : allowed));
    const stub = newInviteStub();
    await expect(new TeamService(ctxFor(stub)).invite(INVITE)).rejects.toMatchObject({
      code: 'conflict',
      message: copy,
      details: { reason: 'rate_limited' },
    });
    expect(stub.chains.has('organization_invites.insert')).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a person who is not an admin spends nobody’s count', async () => {
    const stub = newInviteStub();
    const ctx = makeServiceContext(stub.client, {
      role: 'staff',
      userId: 'u2',
      organizationId: 'org-1',
    });
    await expect(new TeamService(ctx).invite(INVITE)).rejects.toMatchObject({ code: 'forbidden' });
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it('resend counts the same two buckets, and over either it renews and sends nothing', async () => {
    const stub = existingInviteStub();
    await new TeamService(ctxFor(stub)).resendInvite('invite-1');
    expect(checkRateLimit.mock.calls).toEqual([
      [ADMIN_KEY, 100, HOUR, 'closed'],
      [ORG_KEY, 300, HOUR, 'closed'],
    ]);

    vi.clearAllMocks();
    checkRateLimit.mockImplementation(async (k: string) => (k === ORG_KEY ? refused : allowed));
    const second = existingInviteStub();
    await expect(new TeamService(ctxFor(second)).resendInvite('invite-1')).rejects.toMatchObject({
      code: 'conflict',
      details: { reason: 'rate_limited' },
    });
    expect(second.chains.has('organization_invites.update')).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('an admin over the limit does not spend the organization’s allowance', async () => {
    checkRateLimit.mockImplementation(async (k: string) => (k === ADMIN_KEY ? refused : allowed));
    await expect(new TeamService(ctxFor(newInviteStub())).invite(INVITE)).rejects.toMatchObject({
      details: { reason: 'rate_limited' },
    });
    expect(checkRateLimit.mock.calls.map((c) => c[0])).toEqual([ADMIN_KEY]);
  });

  it('a staff of sixty invited by one admin in one sitting is not stopped', async () => {
    const counts = new Map<string, number>();
    checkRateLimit.mockImplementation(async (k: string, limit: number) => {
      const n = (counts.get(k) ?? 0) + 1;
      counts.set(k, n);
      return n <= limit ? allowed : refused;
    });
    for (let i = 0; i < 60; i += 1) {
      await new TeamService(ctxFor(newInviteStub())).invite({
        ...INVITE,
        email: `person${i}@north.example`,
      });
    }
    expect(sendEmail).toHaveBeenCalledTimes(60);
  });
});
