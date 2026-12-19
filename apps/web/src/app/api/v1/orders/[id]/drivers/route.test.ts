import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { makeSupabaseStub } from '@/test/supabase-mock';

/**
 * GET /api/v1/orders/[id]/drivers: the phone's roster for Assign delivery.
 * It offers the members assign_order_delivery accepts (the shared
 * server/lib/order-drivers.ts, the list the web order page offers too), in the
 * shape older phone builds read: { drivers: [{ id, name, email }] }, sorted by
 * name.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

import { withApiContext } from '@/lib/auth/api-context';
import { reportError } from '@/lib/error-reporter';

import { GET } from './route';

const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2999-01-01T00:00:00.000Z';

function row(
  id: string,
  over: { name?: string | null; driver?: boolean; expires?: string | null; disabledAt?: string | null } = {},
) {
  return {
    user_id: id,
    is_delivery_driver: over.driver ?? false,
    impersonation_expires_at: over.expires ?? null,
    user: {
      id,
      full_name: over.name === undefined ? `Member ${id}` : over.name,
      email: `${id}@example.test`,
      disabled_at: over.disabledAt ?? null,
    },
  };
}

function signIn(
  members: { data: unknown; error: { message: string } | null },
  permissions: string[] = ['orders:assign_delivery'],
) {
  const stub = makeSupabaseStub({ 'organization_members.select': members });
  vi.mocked(withApiContext).mockResolvedValueOnce({
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'staff',
    permissions: new Set(permissions),
    supabase: stub.client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(),
  } as never);
  return stub;
}

const request = () =>
  new Request('https://t.local/api/v1/orders/o-1/drivers', {
    headers: { authorization: 'Bearer token-1' },
  }) as never;

beforeEach(() => vi.clearAllMocks());

describe('GET /api/v1/orders/[id]/drivers', () => {
  it('401 without a session, and reads nothing', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null);
    const res = await GET(request());
    expect(res.status).toBe(401);
  });

  it('403 without orders:assign_delivery, and reads no members', async () => {
    const stub = signIn({ data: [row('a')], error: null }, ['orders:read']);
    const res = await GET(request());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden' });
    expect(stub.fromCalls).toEqual([]);
  });

  it("reads this organization's accepted members", async () => {
    const stub = signIn({ data: [row('a')], error: null });
    await GET(request());
    expect(stub.fromCalls).toEqual(['organization_members']);
    expect(stub.chainArgs.get('organization_members.select')).toEqual(
      expect.arrayContaining([
        ['organization_id', 'org-1'],
        ['accepted_at', 'is', null],
      ]),
    );
  });

  it('answers { drivers } of id, name and email only, sorted by name, falling back to the email', async () => {
    signIn({
      data: [row('c', { name: 'Zed' }), row('a', { name: '  ' }), row('b', { name: 'Bea' })],
      error: null,
    });
    const res = await GET(request());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { drivers: Array<Record<string, unknown>> };
    expect(Object.keys(body)).toEqual(['drivers']);
    expect(body.drivers).toEqual([
      { id: 'a', name: 'a@example.test', email: 'a@example.test' },
      { id: 'b', name: 'Bea', email: 'b@example.test' },
      { id: 'c', name: 'Zed', email: 'c@example.test' },
    ]);
    for (const d of body.drivers) expect(Object.keys(d).sort()).toEqual(['email', 'id', 'name']);
  });

  it('does not offer a disabled member or one whose act-as seat has lapsed', async () => {
    signIn({
      data: [
        row('ok', { driver: true }),
        row('off', { driver: true, disabledAt: PAST }),
        row('lapsed', { driver: true, expires: PAST }),
        row('live', { driver: true, expires: FUTURE }),
      ],
      error: null,
    });
    const body = (await (await GET(request())).json()) as { drivers: Array<{ id: string }> };
    expect(body.drivers.map((d) => d.id)).toEqual(['live', 'ok']);
  });

  it('keeps the all-members fallback, applied after the filter', async () => {
    signIn({
      data: [row('marked-off', { driver: true, disabledAt: PAST }), row('b'), row('c', { disabledAt: PAST })],
      error: null,
    });
    const body = (await (await GET(request())).json()) as { drivers: Array<{ id: string }> };
    expect(body.drivers.map((d) => d.id)).toEqual(['b']);
  });

  it('500 internal_error when the members read fails', async () => {
    signIn({ data: null, error: { message: 'boom' } });
    const res = await GET(request());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });

  it('500 internal_error, reported, when the read throws', async () => {
    const stub = signIn({ data: [], error: null });
    stub.client.from = () => {
      throw new Error('down');
    };
    const res = await GET(request());
    expect(res.status).toBe(500);
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), { tag: 'api.v1.orders.drivers' });
  });
});
