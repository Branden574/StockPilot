import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub, type MockCall, type QueryResult } from '@/test/supabase-mock';

/**
 * "Act as this org": the reads and the grant delete that decide what start,
 * stop and the sweep write next. A read that answers an error is never read as
 * "no organization", "not a member", "no previous organization" or "no session
 * to end": start and stop write nothing more (the action reports it and shows
 * its sentence). A grant delete that fails ends no session, so a later sweep
 * tries it again.
 */

const { recordPlatformAudit, reportError } = vi.hoisted(() => ({
  recordPlatformAudit: vi.fn(async (_row: unknown) => {}),
  reportError: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock('./audit', () => ({ recordPlatformAudit }));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

const ADMIN_ID = 'a0000000-0000-4000-8000-000000000001';
const ORG_ID = '0a000000-0000-4000-8000-000000000002';
const PREVIOUS_ORG_ID = '0a000000-0000-4000-8000-000000000003';
const OTHER_ORG_ID = '0a000000-0000-4000-8000-000000000004';
const READ_FAILED = { message: 'canceling statement due to statement timeout', code: '57014' };

/** What each read answers in a test, and the organizations whose grant delete fails. */
const answers: {
  expired: QueryResult;
  activeSession: QueryResult;
  org: QueryResult;
  membership: QueryResult;
  /** The sweep's read of an unexpired seat for a session's admin and organization. */
  liveSeat: QueryResult;
  profile: QueryResult;
  grantDeleteFailsFor: string[];
  /** What a profile restore, a session end and the expired-seat delete answer. */
  profileUpdate: QueryResult;
  sessionEnd: QueryResult;
  seatsDelete: QueryResult;
} = {
  expired: { data: [], error: null },
  activeSession: { data: null, error: null },
  org: { data: null, error: null },
  membership: { data: null, error: null },
  liveSeat: { data: null, error: null },
  profile: { data: null, error: null },
  grantDeleteFailsFor: [],
  profileUpdate: { data: null, error: null },
  sessionEnd: { data: null, error: null },
  seatsDelete: { data: null, error: null },
};

/** Every read and write the stub answered, as "table.op", in the order they ran. */
let ran: string[] = [];

let stub = makeStub();

/** The value of the chain's `.eq(column, value)` filter. */
function eqValue(call: MockCall, column: string): unknown {
  const i = call.methods.findIndex((m, n) => m === 'eq' && call.args[n]?.[0] === column);
  return i === -1 ? undefined : call.args[i]?.[1];
}

/** Logs each answered call in `ran`, then answers it as given. */
function logged(
  results: Record<string, QueryResult | ((call: MockCall) => QueryResult)>,
): Record<string, (call: MockCall) => QueryResult> {
  return Object.fromEntries(
    Object.entries(results).map(([key, result]) => [
      key,
      (call: MockCall) => {
        ran.push(`${call.table}.${call.op}`);
        return typeof result === 'function' ? result(call) : result;
      },
    ]),
  );
}

function makeStub() {
  ran = [];
  return makeSupabaseStub(
    logged({
      'platform_impersonation_sessions.select': (call: MockCall) =>
        // The sweep's expired sessions (`.lt('expires_at', now)`), else the active one.
        call.methods.includes('lt') ? answers.expired : answers.activeSession,
      'platform_impersonation_sessions.insert': { data: null, error: null },
      'platform_impersonation_sessions.update': () => answers.sessionEnd,
      'organizations.select': () => answers.org,
      'organization_members.select': (call: MockCall) =>
        // The sweep's unexpired-seat read (`.gte('impersonation_expires_at', now)`).
        call.methods.includes('gte') ? answers.liveSeat : answers.membership,
      'organization_members.insert': { data: null, error: null },
      'organization_members.delete': (call: MockCall) =>
        // The sweep's expired-seat delete names no organization.
        eqValue(call, 'organization_id') === undefined
          ? answers.seatsDelete
          : answers.grantDeleteFailsFor.includes(eqValue(call, 'organization_id') as string)
            ? { data: null, error: READ_FAILED }
            : { data: null, error: null },
      'user_profiles.select': () => answers.profile,
      'user_profiles.update': () => answers.profileUpdate,
    }),
  );
}

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => stub.client,
}));

import { startActingAs, stopActingAs, sweepExpiredImpersonations } from './impersonation';

/** Every write the stub saw, as "table.op". */
function writes(): string[] {
  return [...stub.chainsAll.keys()].filter((k) => !k.endsWith('.select'));
}

/** Whether a delete chain is the sweep's delete of expired seats (by expiry, no organization). */
function isExpiredSeatDelete(chain: string[], args: unknown[][]): boolean {
  return chain.includes('lt') && !args.some((a) => a[0] === 'organization_id');
}

/** Every write the stub saw but the sweep's delete of expired seats, as "table.op", one per call. */
function writesButExpiredSeats(): string[] {
  const out: string[] = [];
  for (const [key, chains] of stub.chainsAll) {
    if (key.endsWith('.select')) continue;
    const argsAll = stub.chainArgsAll.get(key) ?? [];
    chains.forEach((chain, i) => {
      if (key === 'organization_members.delete' && isExpiredSeatDelete(chain, argsAll[i] ?? []))
        return;
      out.push(key);
    });
  }
  return out;
}

/** The sweep's deletes of expired seats: each one's filters, as [method, column, value]. */
function expiredSeatDeletes(): unknown[][][] {
  const chains = stub.chainsAll.get('organization_members.delete') ?? [];
  const argsAll = stub.chainArgsAll.get('organization_members.delete') ?? [];
  return chains
    .map((chain, i) => ({ chain, args: argsAll[i] ?? [] }))
    .filter(({ chain, args }) => isExpiredSeatDelete(chain, args))
    .map(({ chain, args }) =>
      chain.map((m, n) => [m, ...(args[n] ?? [])]).filter(([m]) => m !== 'delete'),
    );
}

/** The session ids the stub saw ended. */
function endedSessions(): unknown[] {
  return (stub.chainArgsAll.get('platform_impersonation_sessions.update') ?? []).map(
    (args) => args.find((a, n) => n > 0 && a[0] === 'id')?.[1],
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  stub = makeStub();
  answers.expired = { data: [], error: null };
  answers.activeSession = { data: null, error: null };
  answers.org = { data: { id: ORG_ID, name: 'Example Org' }, error: null };
  answers.membership = { data: null, error: null };
  answers.liveSeat = { data: null, error: null };
  answers.profile = { data: { default_organization_id: PREVIOUS_ORG_ID }, error: null };
  answers.grantDeleteFailsFor = [];
  answers.profileUpdate = { data: null, error: null };
  answers.sessionEnd = { data: null, error: null };
  answers.seatsDelete = { data: null, error: null };
});

const START = { adminUserId: ADMIN_ID, adminEmail: 'ops@example.test', organizationId: ORG_ID, now: 1_000 };
const STOP = { adminUserId: ADMIN_ID, adminEmail: 'ops@example.test' };
const ACTIVE = {
  data: { id: 's-1', target_organization_id: ORG_ID, previous_organization_id: PREVIOUS_ORG_ID },
  error: null,
};

const EXPIRED = {
  data: [
    {
      id: 's-0',
      admin_user_id: ADMIN_ID,
      target_organization_id: OTHER_ORG_ID,
      previous_organization_id: PREVIOUS_ORG_ID,
    },
  ],
  error: null,
};
const EARLIER = {
  data: { id: 's-1', target_organization_id: OTHER_ORG_ID, previous_organization_id: PREVIOUS_ORG_ID },
  error: null,
};

describe('startActingAs reads the organization before anything else', () => {
  it('with an earlier session open, an organization read that fails writes nothing at all', async () => {
    answers.expired = EXPIRED;
    answers.activeSession = EARLIER;
    answers.org = { data: null, error: READ_FAILED };
    await expect(startActingAs(START)).resolves.toEqual({ ok: false, reason: 'org_unreadable' });
    expect(writes()).toEqual([]);
    expect(endedSessions()).toEqual([]);
    expect(ran).toEqual(['organizations.select']);
  });

  it('with an earlier session open, an unknown organization ends nobody\'s session', async () => {
    answers.expired = EXPIRED;
    answers.activeSession = EARLIER;
    answers.org = { data: null, error: null };
    await expect(startActingAs(START)).resolves.toEqual({ ok: false, reason: 'org_not_found' });
    expect(writes()).toEqual([]);
    expect(ran).toEqual(['organizations.select']);
  });

  it('the healthy path writes the same things in the same order, after the organization read', async () => {
    answers.expired = EXPIRED;
    answers.activeSession = EARLIER;
    await expect(startActingAs(START)).resolves.toEqual({ ok: true, alreadyMember: false });
    expect(ran[0]).toBe('organizations.select');
    expect(ran.filter((r) => !r.endsWith('.select'))).toEqual([
      // The sweep of the expired session: restore, grant delete, session end,
      // then the admin's expired seats.
      'user_profiles.update',
      'organization_members.delete',
      'platform_impersonation_sessions.update',
      'organization_members.delete',
      // The silent stop of the earlier session: grant delete, restore, session end.
      'organization_members.delete',
      'user_profiles.update',
      'platform_impersonation_sessions.update',
      // The new grant (an upsert), the session, the switch.
      'organization_members.insert',
      'platform_impersonation_sessions.insert',
      'user_profiles.update',
    ]);
    expect(endedSessions()).toEqual(['s-0', 's-1']);
  });
});

describe('startActingAs', () => {
  it('writes nothing when the earlier session could not be read', async () => {
    answers.activeSession = { data: null, error: READ_FAILED };
    await expect(startActingAs(START)).rejects.toThrow(/session/);
    // Only the sweep that runs first: its delete of the admin's expired seats.
    expect(writesButExpiredSeats()).toEqual([]);
    expect(recordPlatformAudit).not.toHaveBeenCalled();
  });

  it('writes nothing and says so when the organization could not be read', async () => {
    answers.org = { data: null, error: READ_FAILED };
    await expect(startActingAs(START)).resolves.toEqual({ ok: false, reason: 'org_unreadable' });
    expect(writes()).toEqual([]);
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tag: 'platform.impersonation.org-read' }),
    );
  });

  it('an organization that does not exist is not found', async () => {
    answers.org = { data: null, error: null };
    await expect(startActingAs(START)).resolves.toEqual({ ok: false, reason: 'org_not_found' });
    expect(writes()).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('writes nothing when the admin membership in the organization could not be read', async () => {
    answers.membership = { data: null, error: READ_FAILED };
    await expect(startActingAs(START)).rejects.toThrow(/membership/);
    // Only the sweep that runs first: its delete of the admin's expired seats.
    expect(writesButExpiredSeats()).toEqual([]);
    expect(recordPlatformAudit).not.toHaveBeenCalled();
  });

  it('writes nothing when the admin active organization could not be read', async () => {
    answers.profile = { data: null, error: READ_FAILED };
    await expect(startActingAs(START)).rejects.toThrow(/profile/);
    // Only the sweep that runs first: its delete of the admin's expired seats.
    expect(writesButExpiredSeats()).toEqual([]);
    expect(recordPlatformAudit).not.toHaveBeenCalled();
  });

  it('a real member gets no temporary grant, only the switch', async () => {
    answers.membership = { data: { id: 'm-1', impersonation_expires_at: null }, error: null };
    await expect(startActingAs(START)).resolves.toEqual({ ok: true, alreadyMember: true });
    expect(stub.chainsAll.get('organization_members.insert')).toBeUndefined();
    expect(stub.chainArgs.get('platform_impersonation_sessions.insert')?.[0]?.[0]).toMatchObject({
      previous_organization_id: PREVIOUS_ORG_ID,
    });
  });

  it('a non-member gets the temporary owner grant', async () => {
    await expect(startActingAs(START)).resolves.toEqual({ ok: true, alreadyMember: false });
    expect(stub.chainArgs.get('organization_members.insert')?.[0]?.[0]).toMatchObject({
      organization_id: ORG_ID,
      user_id: ADMIN_ID,
      role: 'owner',
    });
  });
});

describe('stopActingAs', () => {
  it('ends nothing and throws when the active session could not be read', async () => {
    answers.activeSession = { data: null, error: READ_FAILED };
    await expect(stopActingAs(STOP)).rejects.toThrow(/session/);
    expect(writes()).toEqual([]);
  });

  it('with no active session there is nothing to end', async () => {
    await expect(stopActingAs(STOP)).resolves.toEqual({ stopped: false });
    expect(writes()).toEqual([]);
  });

  it('when the grant delete fails it throws, restores no profile and ends no session', async () => {
    answers.activeSession = ACTIVE;
    answers.grantDeleteFailsFor = [ORG_ID];
    await expect(stopActingAs(STOP)).rejects.toThrow(/grant/);
    expect(writes()).toEqual(['organization_members.delete']);
    expect(recordPlatformAudit).not.toHaveBeenCalled();
  });

  it('ends the active session and removes only the temporary grant', async () => {
    answers.activeSession = ACTIVE;
    await expect(stopActingAs(STOP)).resolves.toEqual({ stopped: true });
    expect(stub.chains.get('organization_members.delete')).toContain('not');
    expect(endedSessions()).toEqual(['s-1']);
    expect(recordPlatformAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'acted_as_end' }));
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a profile restore that fails after the grant is gone is reported, and the stop completes', async () => {
    answers.activeSession = ACTIVE;
    answers.profileUpdate = { data: null, error: READ_FAILED };
    await expect(stopActingAs(STOP)).resolves.toEqual({ stopped: true });
    expect(endedSessions()).toEqual(['s-1']);
    expect(recordPlatformAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'acted_as_end' }),
    );
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      READ_FAILED,
      expect.objectContaining({
        tag: 'platform.impersonation.stop-profile-restore',
        extra: { sessionId: 's-1' },
      }),
    );
  });

  it('a session end that fails after the grant is gone is reported, and the stop completes', async () => {
    answers.activeSession = ACTIVE;
    answers.sessionEnd = { data: null, error: READ_FAILED };
    await expect(stopActingAs(STOP)).resolves.toEqual({ stopped: true });
    expect(writes()).toEqual([
      'organization_members.delete',
      'user_profiles.update',
      'platform_impersonation_sessions.update',
    ]);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      READ_FAILED,
      expect.objectContaining({
        tag: 'platform.impersonation.stop-session-end',
        extra: { sessionId: 's-1' },
      }),
    );
  });
});

describe('sweepExpiredImpersonations', () => {
  it('a grant delete that fails ends no session for it, is reported, and the next session is still swept', async () => {
    answers.expired = {
      data: [
        { id: 's-1', admin_user_id: ADMIN_ID, target_organization_id: ORG_ID, previous_organization_id: null },
        {
          id: 's-2',
          admin_user_id: ADMIN_ID,
          target_organization_id: OTHER_ORG_ID,
          previous_organization_id: PREVIOUS_ORG_ID,
        },
      ],
      error: null,
    };
    answers.grantDeleteFailsFor = [ORG_ID];
    await expect(sweepExpiredImpersonations(1_000)).resolves.toBeUndefined();
    const deletes = stub.chainArgsAll.get('organization_members.delete') ?? [];
    expect(deletes.map((args) => args.find((a) => a[0] === 'organization_id')?.[1])).toEqual([
      ORG_ID,
      OTHER_ORG_ID,
      undefined, // then the expired-seat delete
    ]);
    expect(endedSessions()).toEqual(['s-2']);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tag: 'platform.impersonation.sweep-grant-delete', extra: { sessionId: 's-1' } }),
    );
  });

  it('deletes every temporary seat past its expiry, with no session left to name it', async () => {
    // No open session: a seat whose session an earlier failure already ended.
    answers.expired = { data: [], error: null };
    await expect(sweepExpiredImpersonations(1_000)).resolves.toBeUndefined();
    const nowIso = new Date(1_000).toISOString();
    // By its expiry only, and never a real membership (its expiry is null).
    expect(expiredSeatDeletes()).toEqual([
      [
        ['not', 'impersonation_expires_at', 'is', null],
        ['lt', 'impersonation_expires_at', nowIso],
      ],
    ]);
    expect(endedSessions()).toEqual([]);
  });

  it("a session's own grant delete is limited to seats past their expiry", async () => {
    answers.expired = EXPIRED;
    await expect(sweepExpiredImpersonations(1_000)).resolves.toBeUndefined();
    const chains = stub.chainsAll.get('organization_members.delete') ?? [];
    const argsAll = stub.chainArgsAll.get('organization_members.delete') ?? [];
    const own = chains
      .map((chain, i) => chain.map((m, n) => [m, ...(argsAll[i]?.[n] ?? [])]))
      .find((filters) => filters.some(([m, c]) => m === 'eq' && c === 'organization_id'));
    expect(own?.filter(([m]) => m !== 'delete')).toEqual([
      ['eq', 'organization_id', OTHER_ORG_ID],
      ['eq', 'user_id', ADMIN_ID],
      ['not', 'impersonation_expires_at', 'is', null],
      ['lt', 'impersonation_expires_at', new Date(1_000).toISOString()],
    ]);
    // No unexpired seat for it: the admin's organization is restored, the session ended.
    expect(stub.chainsAll.get('user_profiles.update') ?? []).toHaveLength(1);
    expect(endedSessions()).toEqual(['s-0']);
  });

  it('with a later Act-as for the same organization still running, its unexpired seat survives and the admin stays on it', async () => {
    // s-0 expired but stayed open (its end write failed); a later Act-as for
    // the same organization holds an unexpired seat.
    answers.expired = EXPIRED;
    answers.liveSeat = { data: { id: 'm-later' }, error: null };
    await expect(sweepExpiredImpersonations(1_000)).resolves.toBeUndefined();
    const nowIso = new Date(1_000).toISOString();
    // The seat read looks for an unexpired seat of this admin in this organization.
    const reads = stub.chainArgsAll.get('organization_members.select') ?? [];
    expect(reads).toHaveLength(1);
    expect(reads[0]).toEqual(
      expect.arrayContaining([
        ['organization_id', OTHER_ORG_ID],
        ['user_id', ADMIN_ID],
        ['impersonation_expires_at', nowIso],
      ]),
    );
    // Every delete is limited to seats past their expiry, so the unexpired seat is kept.
    const deletes = stub.chainsAll.get('organization_members.delete') ?? [];
    const deleteArgs = stub.chainArgsAll.get('organization_members.delete') ?? [];
    expect(deletes).toHaveLength(2);
    deletes.forEach((chain, i) => {
      const lt = chain.indexOf('lt');
      expect(lt).toBeGreaterThan(-1);
      expect(deleteArgs[i]?.[lt]).toEqual(['impersonation_expires_at', nowIso]);
    });
    // The admin's organization is not reset, and the old session is ended.
    expect(stub.chainsAll.get('user_profiles.update') ?? []).toHaveLength(0);
    expect(endedSessions()).toEqual(['s-0']);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a seat read that fails is reported, restores nothing, and the session stays open for the next sweep', async () => {
    answers.expired = EXPIRED;
    answers.liveSeat = { data: null, error: READ_FAILED };
    await expect(sweepExpiredImpersonations(1_000)).resolves.toBeUndefined();
    expect(stub.chainsAll.get('user_profiles.update') ?? []).toHaveLength(0);
    expect(endedSessions()).toEqual([]);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      READ_FAILED,
      expect.objectContaining({
        tag: 'platform.impersonation.sweep-seat-read',
        extra: { sessionId: 's-0' },
      }),
    );
  });

  it("the start path deletes only its own admin's expired seats", async () => {
    await expect(sweepExpiredImpersonations(1_000, ADMIN_ID)).resolves.toBeUndefined();
    expect(expiredSeatDeletes()).toEqual([
      [
        ['not', 'impersonation_expires_at', 'is', null],
        ['lt', 'impersonation_expires_at', new Date(1_000).toISOString()],
        ['eq', 'user_id', ADMIN_ID],
      ],
    ]);
  });

  it('a session read that fails still deletes the expired seats, then throws', async () => {
    answers.expired = { data: null, error: READ_FAILED };
    await expect(sweepExpiredImpersonations(1_000)).rejects.toThrow(/statement timeout/);
    expect(expiredSeatDeletes()).toHaveLength(1);
    expect(endedSessions()).toEqual([]);
  });

  it('an expired-seat delete that fails is reported, and the sweep goes on', async () => {
    answers.expired = EXPIRED;
    answers.seatsDelete = { data: null, error: READ_FAILED };
    await expect(sweepExpiredImpersonations(1_000)).resolves.toBeUndefined();
    expect(endedSessions()).toEqual(['s-0']);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      READ_FAILED,
      expect.objectContaining({ tag: 'platform.impersonation.sweep-expired-seats' }),
    );
  });

  it('a profile restore that fails is reported, the grant is still deleted, and the session stays open for the next sweep', async () => {
    answers.expired = EXPIRED;
    answers.profileUpdate = { data: null, error: READ_FAILED };
    await expect(sweepExpiredImpersonations(1_000)).resolves.toBeUndefined();
    const deletes = stub.chainArgsAll.get('organization_members.delete') ?? [];
    expect(deletes.map((args) => args.find((a) => a[0] === 'organization_id')?.[1])).toEqual([
      OTHER_ORG_ID,
      undefined, // the expired-seat delete
    ]);
    expect(endedSessions()).toEqual([]);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      READ_FAILED,
      expect.objectContaining({
        tag: 'platform.impersonation.sweep-profile-restore',
        extra: { sessionId: 's-0' },
      }),
    );
  });

  it('a session end that fails is reported, and the next session is still swept', async () => {
    // Both ends fail here: each is reported on its own.
    answers.expired = {
      data: [
        {
          id: 's-1',
          admin_user_id: ADMIN_ID,
          target_organization_id: ORG_ID,
          previous_organization_id: null,
        },
        {
          id: 's-2',
          admin_user_id: ADMIN_ID,
          target_organization_id: OTHER_ORG_ID,
          previous_organization_id: PREVIOUS_ORG_ID,
        },
      ],
      error: null,
    };
    answers.sessionEnd = { data: null, error: READ_FAILED };
    await expect(sweepExpiredImpersonations(1_000)).resolves.toBeUndefined();
    expect(endedSessions()).toEqual(['s-1', 's-2']);
    expect(reportError).toHaveBeenCalledTimes(2);
    expect(reportError).toHaveBeenCalledWith(
      READ_FAILED,
      expect.objectContaining({
        tag: 'platform.impersonation.sweep-session-end',
        extra: { sessionId: 's-1' },
      }),
    );
  });
});
