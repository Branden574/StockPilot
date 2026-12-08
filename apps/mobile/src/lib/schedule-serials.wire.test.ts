import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CONTEXT_UNAVAILABLE_COPY, contextUnavailableBody } from '@stockpilot/core';

import { fakePostgrest } from './__fixtures__/fake-postgrest';
import { SIGN_IN_AGAIN_COPY } from './api-error-body';
import { CONNECTION_FAILURE_COPY } from './connection-copy';
import { SCHEDULE_CREATE_COPY, createScheduleEvent, scheduleCreateBody } from './schedule-create';
import { addItemSerials, changeSerialStatus, deleteSerial } from './serials-api';
import { supabase } from './supabase';

/**
 * The Schedule and serial number requests through the REAL api(), on a
 * stubbed fetch: the method, the address, the JSON body and the headers every
 * /api/v1 call sends, the account the screen was read for, and the answers
 * that reach the phone only as the real api() reads them.
 */

// api() resolves its base URL AT LOAD and reads React Native's __DEV__, so this
// must run before the imports above (the setup of customer-status.wire.test.ts).
vi.hoisted(() => {
  (globalThis as Record<string, unknown>).__DEV__ = true;
});

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(async () => null) },
}));
vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: {} } } }));
vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: { access_token: 'test-access-token', user: { id: 'u1' } } },
      })),
    },
  },
}));
vi.mock('./account-eviction', () => ({ notifyUnauthorized: vi.fn() }));
vi.mock('./request-cancellation', () => ({ registerInFlight: vi.fn(() => vi.fn()) }));

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const USER = 'u1';
const WAREHOUSE = 'c0000000-0000-4000-8000-00000000000c';
const ITEM = 'e0000000-0000-4000-8000-00000000000e';
const SERIAL = 'f0000000-0000-4000-8000-00000000000f';
const HEADERS = {
  'Content-Type': 'application/json',
  Authorization: 'Bearer test-access-token',
  'X-Organization-Id': ORG,
};
const FORM = {
  title: 'Delivery',
  startsAt: new Date('2026-12-09T17:00:00.000Z'),
  endsAt: null,
  allDay: false,
  location: '',
  warehouseId: null,
  requesterName: '',
};

const online = async () => true;
const noReads = () =>
  fakePostgrest(() => {
    throw new Error('the serial numbers were read');
  });
const readFails = () => fakePostgrest(() => ({ data: null, error: { message: 'connection reset' } }));

function respondWith(status: number, body: string) {
  const fetchMock = vi.fn(async (..._a: unknown[]) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
    json: async () => JSON.parse(body),
  }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('on the wire', () => {
  it('a new event is a POST to the route with the JSON body, the bearer and the organization', async () => {
    const fetchMock = respondWith(201, JSON.stringify({ ok: true, id: 'e1' }));
    await expect(createScheduleEvent(FORM, ORG, USER, online)).resolves.toEqual({
      kind: 'saved',
      id: 'e1',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/schedule$/);
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify(scheduleCreateBody(FORM)));
    expect(init.headers).toEqual(HEADERS);
  });

  it('serial numbers are added, given a status and deleted at their routes, under the same headers', async () => {
    let fetchMock = respondWith(201, JSON.stringify({ ok: true, added: 1 }));
    await expect(
      addItemSerials(
        { itemId: ITEM, warehouseId: WAREHOUSE, serials: ['SN-001'], orgId: ORG, userId: USER },
        { client: noReads(), isOnline: online },
      ),
    ).resolves.toEqual({ kind: 'saved', added: 1 });
    let [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(new RegExp(`/api/v1/items/${ITEM}/serials$`));
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ warehouseId: WAREHOUSE, serials: ['SN-001'] }));
    expect(init.headers).toEqual(HEADERS);

    fetchMock = respondWith(
      200,
      JSON.stringify({ ok: true, id: SERIAL, itemId: ITEM, serialNumber: 'SN-001', status: 'sold' }),
    );
    await expect(
      changeSerialStatus(
        { serialId: SERIAL, serialNumber: 'SN-001', status: 'sold', orgId: ORG, userId: USER },
        { client: noReads(), isOnline: online },
      ),
    ).resolves.toEqual({ kind: 'saved', status: 'sold' });
    [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(new RegExp(`/api/v1/serials/${SERIAL}$`));
    expect(init.method).toBe('PATCH');
    expect(init.body).toBe(JSON.stringify({ status: 'sold' }));
    expect(init.headers).toEqual(HEADERS);

    fetchMock = respondWith(200, JSON.stringify({ ok: true, itemId: ITEM }));
    await expect(
      deleteSerial(
        { serialId: SERIAL, serialNumber: 'SN-001', orgId: ORG, userId: USER },
        { client: noReads(), isOnline: online },
      ),
    ).resolves.toEqual({ kind: 'saved' });
    [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(new RegExp(`/api/v1/serials/${SERIAL}$`));
    expect(init.method).toBe('DELETE');
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual(HEADERS);
  });

  it('nothing is sent under another account’s session, or with none', async () => {
    const fetchMock = respondWith(201, JSON.stringify({ ok: true, id: 'e1' }));
    // The signed-in session is u1; the screen was read for another account.
    await expect(createScheduleEvent(FORM, ORG, 'u2', online)).resolves.toEqual({
      kind: 'refused',
      message: SIGN_IN_AGAIN_COPY,
    });
    await expect(
      deleteSerial(
        { serialId: SERIAL, serialNumber: 'SN-001', orgId: ORG, userId: 'u2' },
        { client: noReads(), isOnline: online },
      ),
    ).resolves.toEqual({ kind: 'refused', message: SIGN_IN_AGAIN_COPY, gone: false });
    vi.mocked(supabase.auth.getSession).mockResolvedValueOnce({ data: { session: null } } as never);
    await expect(
      changeSerialStatus(
        { serialId: SERIAL, serialNumber: 'SN-001', status: 'sold', orgId: ORG, userId: USER },
        { client: noReads(), isOnline: online },
      ),
    ).resolves.toEqual({ kind: 'refused', message: SIGN_IN_AGAIN_COPY, gone: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a session read that fails sent nothing', async () => {
    const fetchMock = respondWith(201, JSON.stringify({ ok: true, id: 'e1' }));
    vi.mocked(supabase.auth.getSession).mockRejectedValueOnce(new Error('storage'));
    await expect(createScheduleEvent(FORM, ORG, USER, online)).resolves.toEqual({
      kind: 'refused',
      message: CONNECTION_FAILURE_COPY,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('the answer given before any work reads as nothing changed', async () => {
    respondWith(503, JSON.stringify(contextUnavailableBody()));
    await expect(createScheduleEvent(FORM, ORG, USER, online)).resolves.toEqual({
      kind: 'refused',
      message: CONTEXT_UNAVAILABLE_COPY,
    });
    await expect(
      deleteSerial(
        { serialId: SERIAL, serialNumber: 'SN-001', orgId: ORG, userId: USER },
        { client: noReads(), isOnline: online },
      ),
    ).resolves.toEqual({ kind: 'refused', message: CONTEXT_UNAVAILABLE_COPY, gone: false });
  });

  it.each([
    ['a page of markup with a 200', 200, '<!DOCTYPE html><html><body>Sign in</body></html>'],
    ['an empty 201', 201, ''],
    ['a page of markup with a 502', 502, '<html><body>Bad gateway</body></html>'],
  ])('%s is never shown and never read as saved', async (_label, status, body) => {
    respondWith(status, body);
    const event = await createScheduleEvent(FORM, ORG, USER, online);
    expect(event).toEqual({ kind: 'unconfirmed', message: SCHEDULE_CREATE_COPY.maybeSaved });
    const serial = await changeSerialStatus(
      { serialId: SERIAL, serialNumber: 'SN-001', status: 'sold', orgId: ORG, userId: USER },
      { client: readFails(), isOnline: online },
    );
    expect(serial).toEqual({
      kind: 'unconfirmed',
      message: 'The server had a problem. Try again in a moment.',
    });
  });

  it('a request the network drops is not known, in the app’s own words', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed: UnexpectedException (at ExpoModulesCore/Promise.swift:56)');
      }),
    );
    await expect(createScheduleEvent(FORM, ORG, USER, online)).resolves.toEqual({
      kind: 'unconfirmed',
      message: SCHEDULE_CREATE_COPY.maybeSaved,
    });
    await expect(
      addItemSerials(
        { itemId: ITEM, warehouseId: WAREHOUSE, serials: ['SN-001'], orgId: ORG, userId: USER },
        { client: readFails(), isOnline: online },
      ),
    ).resolves.toEqual({ kind: 'unconfirmed', message: CONNECTION_FAILURE_COPY });
  });
});
