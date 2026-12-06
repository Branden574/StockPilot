// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The sign-in network record at the match point (record only):
 * noteLoginDevice asks the in-memory list about the sign-in's address, the
 * one its caller read with the trusted rule (lib/client-ip.ts), and on a
 * match writes one sign_in_tor_exit event through the sign-in event writer.
 * On its own it makes no alert, email, webhook, limiter count or automatic
 * response (an alert written anyway for a new device or country carries the
 * mark: login-device.test.ts). The lookup is synchronous and asked before any
 * database call, so a failure anywhere in the device work cannot skip it.
 *
 * Addresses are from the documentation ranges; ids are made up.
 */

const h = vi.hoisted(() => ({
  answer: 'unknown' as 'match' | 'no_match' | 'unknown' | 'off',
  order: [] as string[],
  adminThrows: false,
}));

const lookup = vi.hoisted(() =>
  vi.fn((_ip: string | null) => {
    h.order.push('lookup');
    return h.answer;
  }),
);
vi.mock('@/server/security/anonymizing-network-list', () => ({
  // The post-response lookup asks the in-memory list at once (synchronously, in the async body's first step).
  anonymizingNetworkLookupAfterResponse: async (ip: string | null) => lookup(ip),
}));

const recordSignInNetworkEvent = vi.hoisted(() =>
  vi.fn(async (_args: Record<string, unknown>) => {
    h.order.push('record');
  }),
);
const recordSignInAlertEvent = vi.hoisted(() => vi.fn(async (_a: unknown) => undefined));
const recordSignInAlertsHeldEvent = vi.hoisted(() => vi.fn(async (_a: unknown) => undefined));
vi.mock('@/server/security/sign-in-alert-events', () => ({
  recordSignInAlertEvent,
  recordSignInAlertsHeldEvent,
  recordSignInNetworkEvent,
}));

const scheduleAutoResponseDecision = vi.hoisted(() => vi.fn());
vi.mock('@/server/security/auto-response/decide', () => ({ scheduleAutoResponseDecision }));
const sendNewDeviceLoginEmail = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/lib/email/login-alert', () => ({ sendNewDeviceLoginEmail }));
const dispatchEvent = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent }));
const checkRateLimit = vi.hoisted(() => vi.fn(async () => ({ allowed: true, failed: false, count: 1 })));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/sign-in-alert-url', () => ({ signInAlertLinkUrl: () => 'https://app.example.test/x' }));

/** An admin client for an account's FIRST device: recorded silently, nothing owed. */
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    if (h.adminThrows) throw new Error('made-up outage');
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'update', 'insert', 'delete', 'is', 'not', 'limit']) {
      chain[m] = () => {
        h.order.push(`db:${m}`);
        return chain;
      };
    }
    chain.maybeSingle = async () => ({ data: null, error: null });
    chain.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null, count: 0 }).then(ok);
    return { from: () => chain };
  },
}));

import {
  resetSignInNetworkLimitForTests,
  SIGN_IN_NETWORK_ACCOUNT_WINDOW_MS,
} from '@/server/security/sign-in-network-limit';

import { noteLoginDevice } from './login-device';

const USER = '11111111-1111-4111-8111-111111111111';
const ADDRESS = '203.0.113.9';

function base(overrides: Partial<Parameters<typeof noteLoginDevice>[0]> = {}) {
  return {
    userId: USER,
    email: 'member@example.test',
    userAgent: 'Mozilla/5.0 (Macintosh) Chrome/131',
    ip: ADDRESS,
    place: { country: 'NL', city: 'Amsterdam' },
    sessionId: '22222222-2222-4222-8222-222222222222',
    client: 'web' as const,
    ...overrides,
  };
}

beforeEach(() => {
  h.answer = 'unknown';
  h.order = [];
  h.adminThrows = false;
  resetSignInNetworkLimitForTests();
  for (const f of [
    lookup,
    recordSignInNetworkEvent,
    recordSignInAlertEvent,
    recordSignInAlertsHeldEvent,
    scheduleAutoResponseDecision,
    sendNewDeviceLoginEmail,
    dispatchEvent,
    checkRateLimit,
  ]) {
    f.mockClear();
  }
});

describe('noteLoginDevice: the sign-in network record', () => {
  it("asks about the caller's address, synchronously, before any database call", async () => {
    const running = noteLoginDevice(base());
    // Already asked, before the first await of the device work.
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith(ADDRESS);
    expect(h.order[0]).toBe('lookup');
    await running;
  });

  it('a match writes one event, with the account, the client and the place, and nothing else', async () => {
    h.answer = 'match';
    await noteLoginDevice(base({ client: 'phone' }));
    expect(recordSignInNetworkEvent).toHaveBeenCalledTimes(1);
    expect(recordSignInNetworkEvent).toHaveBeenCalledWith({
      userId: USER,
      source: 'phone',
      place: { country: 'NL', city: null },
    });
    // Record only: no alert, email, webhook, limiter count or automatic response.
    expect(recordSignInAlertEvent).not.toHaveBeenCalled();
    expect(sendNewDeviceLoginEmail).not.toHaveBeenCalled();
    expect(dispatchEvent).not.toHaveBeenCalled();
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(scheduleAutoResponseDecision).not.toHaveBeenCalled();
  });

  it('a place the tables would refuse is not handed on', async () => {
    h.answer = 'match';
    await noteLoginDevice(base({ place: { country: 'nl', city: 'Amsterdam' } }));
    expect(recordSignInNetworkEvent.mock.calls[0]![0]).toMatchObject({ place: { country: null, city: null } });
  });

  it.each(['no_match', 'unknown', 'off'] as const)('%s writes nothing', async (answer) => {
    h.answer = answer;
    await noteLoginDevice(base());
    expect(recordSignInNetworkEvent).not.toHaveBeenCalled();
  });

  it('a match is recorded even when the device work fails, and the sign-in note still never throws', async () => {
    h.answer = 'match';
    h.adminThrows = true;
    await expect(noteLoginDevice(base())).resolves.toBeUndefined();
    expect(recordSignInNetworkEvent).toHaveBeenCalledTimes(1);
  });

  it('a writer that rejects is swallowed', async () => {
    h.answer = 'match';
    recordSignInNetworkEvent.mockImplementationOnce(async () => {
      throw new Error('made-up');
    });
    await expect(noteLoginDevice(base())).resolves.toBeUndefined();
  });

  it('a lookup that throws is no match', async () => {
    lookup.mockImplementationOnce(() => {
      throw new Error('made-up');
    });
    await expect(noteLoginDevice(base())).resolves.toBeUndefined();
    expect(recordSignInNetworkEvent).not.toHaveBeenCalled();
  });
});

describe('noteLoginDevice: at most one sign-in network event per account per hour (this instance)', () => {
  it('N listed sign-ins from one account write one event; another account still writes its own', async () => {
    h.answer = 'match';
    for (let i = 0; i < 25; i += 1) await noteLoginDevice(base());
    expect(recordSignInNetworkEvent).toHaveBeenCalledTimes(1);
    await noteLoginDevice(base({ userId: '33333333-3333-4333-8333-333333333333' }));
    expect(recordSignInNetworkEvent).toHaveBeenCalledTimes(2);
  });

  it('after the window the account is recorded again', async () => {
    h.answer = 'match';
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.UTC(2026, 11, 1, 9, 0));
      await noteLoginDevice(base());
      vi.setSystemTime(Date.UTC(2026, 11, 1, 9, 0) + SIGN_IN_NETWORK_ACCOUNT_WINDOW_MS - 1);
      await noteLoginDevice(base());
      expect(recordSignInNetworkEvent).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.UTC(2026, 11, 1, 9, 0) + SIGN_IN_NETWORK_ACCOUNT_WINDOW_MS + 1);
      await noteLoginDevice(base());
      expect(recordSignInNetworkEvent).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the event carries the country only, never the city', async () => {
    h.answer = 'match';
    await noteLoginDevice(base());
    expect(recordSignInNetworkEvent.mock.calls[0]![0]).toMatchObject({ place: { country: 'NL', city: null } });
  });
});
