import { describe, expect, it, vi } from 'vitest';

import { fetchOrderDrivers, offerableOrderDrivers, type OrderDriverMemberRow } from './order-drivers';

/**
 * The members offered as the driver of a delivery are the members the
 * assign_order_delivery function accepts (0390): accepted, no expired
 * impersonation seat, and an account that is not disabled. Of those, the
 * members marked as delivery drivers when anyone is marked, else all of them.
 */

const NOW = new Date('2026-12-01T12:00:00.000Z');
const FUTURE = '2026-12-02T12:00:00.000Z';
const PAST = '2026-11-30T12:00:00.000Z';

function member(
  id: string,
  over: Partial<{
    isDriver: boolean | null;
    expires: string | null;
    disabledAt: string | null;
    name: string | null;
    email: string;
    profile: 'none' | 'array' | 'object';
  }> = {},
): OrderDriverMemberRow {
  const profile = {
    id,
    full_name: over.name === undefined ? `Member ${id}` : over.name,
    email: over.email ?? `${id}@example.test`,
    disabled_at: over.disabledAt ?? null,
  };
  return {
    user_id: id,
    is_delivery_driver: over.isDriver ?? false,
    impersonation_expires_at: over.expires ?? null,
    user: over.profile === 'none' ? null : over.profile === 'array' ? [profile] : profile,
  };
}

const ids = (rows: OrderDriverMemberRow[]) => offerableOrderDrivers(rows, NOW).map((d) => d.userId);

describe('offerableOrderDrivers', () => {
  it('does not offer a member whose account is disabled', () => {
    expect(ids([member('a', { isDriver: true }), member('b', { isDriver: true, disabledAt: PAST })])).toEqual(['a']);
  });

  it('does not offer a member whose act-as seat has lapsed, and keeps one still running or with no end', () => {
    expect(
      ids([
        member('lapsed', { isDriver: true, expires: PAST }),
        member('at-now', { isDriver: true, expires: NOW.toISOString() }),
        member('live', { isDriver: true, expires: FUTURE }),
        member('plain', { isDriver: true, expires: null }),
      ]),
    ).toEqual(['live', 'plain']);
  });

  it('when only drivers are marked, offers the marked and active ones', () => {
    expect(ids([member('a', { isDriver: true }), member('b'), member('c', { isDriver: true })])).toEqual(['a', 'c']);
  });

  it('falls back to every active member when nobody is marked', () => {
    expect(ids([member('a'), member('b'), member('c', { disabledAt: PAST })])).toEqual(['a', 'b']);
  });

  it('applies the fallback after the filter: a marked member who is excluded does not hide the others', () => {
    expect(ids([member('marked-off', { isDriver: true, disabledAt: PAST }), member('b'), member('c')])).toEqual(['b', 'c']);
    expect(ids([member('marked-lapsed', { isDriver: true, expires: PAST }), member('b')])).toEqual(['b']);
  });

  it('offers nobody when nobody is active', () => {
    expect(ids([member('a', { disabledAt: PAST }), member('b', { expires: PAST })])).toEqual([]);
  });

  it('reads the profile as one object or as a one-element list, and skips a member with no profile or no email', () => {
    expect(
      ids([member('obj'), member('arr', { profile: 'array' }), member('none', { profile: 'none' })]),
    ).toEqual(['obj', 'arr']);
    const noEmail = member('x');
    (noEmail.user as { email: unknown }).email = null;
    expect(ids([noEmail])).toEqual([]);
  });

  it('keeps the query order and carries only id, name and email', () => {
    const out = offerableOrderDrivers([member('z', { name: null }), member('a')], NOW);
    expect(out.map((d) => d.userId)).toEqual(['z', 'a']);
    expect(out[0]).toEqual({ userId: 'z', fullName: null, email: 'z@example.test' });
  });
});

function client(result: { data: unknown; error: unknown }) {
  const calls: Array<[string, unknown[]]> = [];
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'not']) {
    chain[m] = (...args: unknown[]) => {
      calls.push([m, args]);
      return chain;
    };
  }
  (chain as { then: unknown }).then = (resolve: (v: unknown) => unknown) => resolve(result);
  return {
    calls,
    supabase: {
      from: vi.fn((table: string) => {
        calls.push(['from', [table]]);
        return chain;
      }),
    },
  };
}

describe('fetchOrderDrivers', () => {
  it("reads this organization's accepted members with the columns the assign rule tests", async () => {
    const { supabase, calls } = client({ data: [member('a'), member('b', { disabledAt: PAST })], error: null });
    const out = await fetchOrderDrivers(supabase as never, 'org-1', NOW);
    expect(out).toEqual({
      drivers: [{ userId: 'a', fullName: 'Member a', email: 'a@example.test' }],
      failed: false,
    });
    expect(calls).toEqual(
      expect.arrayContaining([
        ['from', ['organization_members']],
        ['eq', ['organization_id', 'org-1']],
        ['not', ['accepted_at', 'is', null]],
      ]),
    );
    const select = String(calls.find(([m]) => m === 'select')?.[1][0]);
    expect(select).toMatch(/\bis_delivery_driver\b/);
    expect(select).toMatch(/\bimpersonation_expires_at\b/);
    expect(select).toMatch(/\bdisabled_at\b/);
  });

  it('answers failed with no drivers when the read fails', async () => {
    const { supabase } = client({ data: null, error: { message: 'boom' } });
    expect(await fetchOrderDrivers(supabase as never, 'org-1', NOW)).toEqual({ drivers: [], failed: true });
  });
});
