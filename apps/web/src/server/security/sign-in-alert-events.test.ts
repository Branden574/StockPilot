// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The security events of a sign-in alert (part 3): a sign-in from a new
 * country, and a member's "this was not me". Each is phishing / flagged, in
 * every organization the account really belongs to (an accepted membership
 * that is not a support act-as seat, at most 5), found on the server from the
 * account id, never from a request. The place is the sign-in's (the alert's),
 * not the reader's, and no address is hashed. Never throws.
 */

const h = vi.hoisted(() => ({
  members: { data: [] as unknown[] | null, error: null as unknown },
  calls: [] as Array<[string, ...unknown[]]>,
  throwOnFrom: false,
}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (h.throwOnFrom) throw new Error('down');
      h.calls.push(['from', table]);
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'is', 'not', 'limit', 'order']) {
        chain[m] = (...args: unknown[]) => {
          h.calls.push([m, ...args]);
          return chain;
        };
      }
      chain.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
        Promise.resolve({ data: h.members.data, error: h.members.error }).then(ok, bad);
      return chain;
    },
  }),
}));
const reportError = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

import { recordSecurityEvent } from '@/server/security/events';
import { clientPlaceFromHeaders, clientSourceHash } from '@/lib/client-ip';

import {
  recordSignInAlertEvent,
  recordSignInAlertsHeldEvent,
  recordSignInNetworkEvent,
} from './sign-in-alert-events';
import { resetSignInNetworkLimitForTests, SIGN_IN_NETWORK_ORGANIZATION_WINDOW_MS } from './sign-in-network-limit';

const USER = '11111111-1111-4111-8111-111111111111';
const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const recorded = vi.mocked(recordSecurityEvent);

beforeEach(() => {
  h.members = { data: [], error: null };
  h.calls = [];
  h.throwOnFrom = false;
  recorded.mockClear();
  reportError.mockClear();
  resetSignInNetworkLimitForTests();
  vi.stubEnv('VERCEL', '1');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('recordSignInAlertEvent', () => {
  it('a new country: phishing / flagged / sign_in_new_country in each organization of the account', async () => {
    h.members.data = [{ organization_id: ORG_A }, { organization_id: ORG_B }];
    await recordSignInAlertEvent({
      reason: 'sign_in_new_country',
      userId: USER,
      source: 'phone',
      place: { country: 'MX', city: 'Tijuana' },
    });
    expect(recorded).toHaveBeenCalledTimes(2);
    expect(recorded.mock.calls.map((c) => c[0])).toEqual([
      { category: 'phishing', outcome: 'flagged', reason: 'sign_in_new_country', source: 'phone', organizationId: ORG_A },
      { category: 'phishing', outcome: 'flagged', reason: 'sign_in_new_country', source: 'phone', organizationId: ORG_B },
    ]);
  });

  it('the organizations are the account’s real memberships, read on the server: accepted, not act-as, at most 5', async () => {
    h.members.data = [{ organization_id: ORG_A }];
    await recordSignInAlertEvent({
      reason: 'sign_in_not_me',
      userId: USER,
      source: 'web',
      place: { country: null, city: null },
    });
    expect(h.calls).toEqual([
      ['from', 'organization_members'],
      ['select', 'organization_id'],
      ['eq', 'user_id', USER],
      ['not', 'accepted_at', 'is', null],
      ['is', 'impersonation_expires_at', null],
      ['limit', 5],
    ]);
  });

  it('the place handed to the recorder is the sign-in’s, and it names no address (so no source hash)', async () => {
    h.members.data = [{ organization_id: ORG_A }];
    await recordSignInAlertEvent({
      reason: 'sign_in_not_me',
      userId: USER,
      source: 'web',
      place: { country: 'BR', city: 'São Paulo' },
    });
    const headers = recorded.mock.calls[0]![1]!;
    expect(clientPlaceFromHeaders(headers)).toEqual({ country: 'BR', city: 'São Paulo' });
    expect(clientSourceHash(headers)).toBeNull();
    expect(headers.get('x-forwarded-for')).toBeNull();
    expect(headers.get('x-real-ip')).toBeNull();
  });

  it('a city the tables would refuse is not handed on; the country is', async () => {
    h.members.data = [{ organization_id: ORG_A }];
    await recordSignInAlertEvent({
      reason: 'sign_in_new_country',
      userId: USER,
      source: 'web',
      place: { country: 'US', city: 'Springfield (East)' },
    });
    expect(clientPlaceFromHeaders(recorded.mock.calls[0]![1]!)).toEqual({ country: 'US', city: null });
  });

  it('an account in no organization: one event with no organization', async () => {
    await recordSignInAlertEvent({
      reason: 'sign_in_new_country',
      userId: USER,
      source: 'web',
      place: { country: 'MX', city: null },
    });
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(recorded.mock.calls[0]![0]).toEqual({
      category: 'phishing',
      outcome: 'flagged',
      reason: 'sign_in_new_country',
      source: 'web',
      organizationId: null,
    });
  });

  it('a membership read that fails: one event with no organization, and the failure is reported with its code only', async () => {
    h.members = { data: null, error: { code: '57014', message: 'timeout for user 1111' } };
    await recordSignInAlertEvent({
      reason: 'sign_in_not_me',
      userId: USER,
      source: 'web',
      place: { country: null, city: null },
    });
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(recorded.mock.calls[0]![0]).toMatchObject({ organizationId: null });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]![1]).toEqual({
      tag: 'security.sign_in_alert_event_organizations',
      level: 'warning',
      extra: { code: '57014' },
    });
    expect(JSON.stringify(reportError.mock.calls)).not.toContain(USER);
  });

  it('never throws, even when the client cannot be made', async () => {
    h.throwOnFrom = true;
    await expect(
      recordSignInAlertEvent({
        reason: 'sign_in_not_me',
        userId: USER,
        source: 'web',
        place: { country: null, city: null },
      }),
    ).resolves.toBeUndefined();
  });

  it('off Vercel the place headers name nothing, as every other place there', async () => {
    vi.stubEnv('VERCEL', '');
    h.members.data = [{ organization_id: ORG_A }];
    await recordSignInAlertEvent({
      reason: 'sign_in_new_country',
      userId: USER,
      source: 'web',
      place: { country: 'MX', city: 'Tijuana' },
    });
    expect(clientPlaceFromHeaders(recorded.mock.calls[0]![1]!)).toEqual({ country: null, city: null });
  });
});

describe('recordSignInAlertsHeldEvent: a sign-in turned away by the daily ceiling on alert rows', () => {
  it('password_guessing / flagged / sign_in_alerts_held in each organization of the account', async () => {
    h.members.data = [{ organization_id: ORG_A }, { organization_id: ORG_B }];
    await recordSignInAlertsHeldEvent({
      userId: USER,
      source: 'phone',
      place: { country: 'MX', city: 'Tijuana' },
    });
    expect(recorded.mock.calls.map((c) => c[0])).toEqual([
      { category: 'password_guessing', outcome: 'flagged', reason: 'sign_in_alerts_held', source: 'phone', organizationId: ORG_A },
      { category: 'password_guessing', outcome: 'flagged', reason: 'sign_in_alerts_held', source: 'phone', organizationId: ORG_B },
    ]);
  });

  it('the organizations are read the same way: the account’s own, accepted, not act-as, at most 5', async () => {
    h.members.data = Array.from({ length: 9 }, (_, i) => ({
      organization_id: `0000000${i}-0000-4000-8000-000000000000`,
    }));
    await recordSignInAlertsHeldEvent({ userId: USER, source: 'web', place: { country: null, city: null } });
    expect(recorded).toHaveBeenCalledTimes(5);
    expect(h.calls).toContainEqual(['from', 'organization_members']);
    expect(h.calls).toContainEqual(['eq', 'user_id', USER]);
    expect(h.calls).toContainEqual(['not', 'accepted_at', 'is', null]);
    expect(h.calls).toContainEqual(['is', 'impersonation_expires_at', null]);
    expect(h.calls).toContainEqual(['limit', 5]);
  });

  it('an account in no organization, or whose memberships cannot be read: one event with no organization', async () => {
    await recordSignInAlertsHeldEvent({ userId: USER, source: 'web', place: { country: 'MX', city: null } });
    h.members = { data: null, error: { code: '57014', message: 'timeout' } };
    await recordSignInAlertsHeldEvent({ userId: USER, source: 'web', place: { country: 'MX', city: null } });
    expect(recorded.mock.calls.map((c) => c[0].organizationId)).toEqual([null, null]);
  });

  it('carries the sign-in’s place and no address', async () => {
    await recordSignInAlertsHeldEvent({ userId: USER, source: 'web', place: { country: 'MX', city: 'Tijuana' } });
    const headers = recorded.mock.calls[0]![1]!;
    expect(clientPlaceFromHeaders(headers)).toEqual({ country: 'MX', city: 'Tijuana' });
    expect(clientSourceHash(headers)).toBeNull();
  });

  it('never throws', async () => {
    h.throwOnFrom = true;
    await expect(
      recordSignInAlertsHeldEvent({ userId: USER, source: 'web', place: { country: 'MX', city: null } }),
    ).resolves.toBeUndefined();
  });
});

describe('recordSignInNetworkEvent: a sign-in from a listed exit address (record only)', () => {
  it('phishing / allowed / sign_in_tor_exit in each organization of the account, the row shape the console reads', async () => {
    h.members.data = [{ organization_id: ORG_A }, { organization_id: ORG_B }];
    await recordSignInNetworkEvent({ userId: USER, source: 'web', place: { country: 'NL', city: 'Amsterdam' } });
    expect(recorded.mock.calls.map((c) => c[0])).toEqual([
      { category: 'phishing', outcome: 'allowed', reason: 'sign_in_tor_exit', source: 'web', organizationId: ORG_A },
      { category: 'phishing', outcome: 'allowed', reason: 'sign_in_tor_exit', source: 'web', organizationId: ORG_B },
    ]);
  });

  it('the place as the other sign-in rows hold it, and no address and no hash of one', async () => {
    h.members.data = [{ organization_id: ORG_A }];
    await recordSignInNetworkEvent({ userId: USER, source: 'phone', place: { country: 'DE', city: 'Berlin' } });
    const headers = recorded.mock.calls[0]![1]!;
    expect(clientPlaceFromHeaders(headers)).toEqual({ country: 'DE', city: 'Berlin' });
    expect(clientSourceHash(headers)).toBeNull();
    expect(headers.get('x-forwarded-for')).toBeNull();
    expect(headers.get('x-real-ip')).toBeNull();
  });

  it('an account in no organization: one event with no organization', async () => {
    await recordSignInNetworkEvent({ userId: USER, source: 'web', place: { country: null, city: null } });
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(recorded.mock.calls[0]![0]).toMatchObject({ reason: 'sign_in_tor_exit', organizationId: null });
  });

  it('at most one row per organization per minute in this instance, however many accounts sign in', async () => {
    h.members.data = [{ organization_id: ORG_A }, { organization_id: ORG_B }];
    for (let i = 0; i < 40; i += 1) {
      await recordSignInNetworkEvent({
        userId: `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
        source: i % 2 ? 'web' : 'phone',
        place: { country: i % 3 ? 'NL' : 'DE', city: null },
      });
    }
    const torRows = recorded.mock.calls.map((c) => c[0]).filter((e) => e.reason === 'sign_in_tor_exit');
    expect(torRows.map((e) => e.organizationId)).toEqual([ORG_A, ORG_B]);
    expect(SIGN_IN_NETWORK_ORGANIZATION_WINDOW_MS).toBe(60_000);
  });

  it('so the overflow path is never reached by this reason: one key of an organization\'s slice and of its minute', async () => {
    const real = await vi.importActual<typeof import('@/server/security/events')>('@/server/security/events');
    h.members.data = [{ organization_id: ORG_A }];
    for (let i = 0; i < 200; i += 1) {
      await recordSignInNetworkEvent({
        userId: `22222222-2222-4222-8222-${String(i).padStart(12, '0')}`,
        source: 'web',
        place: { country: 'NL', city: null },
      });
    }
    const perOrganization = recorded.mock.calls.filter((c) => c[0].organizationId === ORG_A).length;
    expect(perOrganization).toBe(1);
    // Fewer than the recorder's per-organization slice (past which over_buffer_cap rows are made) and the
    // database's 60 rows a minute (past which over_minute_cap rows are made).
    expect(perOrganization).toBeLessThan(real.MAX_WAITING_KEYS_PER_ORGANIZATION);
    expect(perOrganization).toBeLessThan(60);
    expect(recorded.mock.calls.some((c) => /over_/.test(String(c[0].reason)))).toBe(false);
  });

  it('never throws', async () => {
    h.throwOnFrom = true;
    await expect(
      recordSignInNetworkEvent({ userId: USER, source: 'web', place: { country: null, city: null } }),
    ).resolves.toBeUndefined();
  });
});
