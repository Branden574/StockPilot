import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTHENTICATOR_SET_UP_OWED_COPY,
  CONTEXT_UNAVAILABLE_COPY,
  contextUnavailableBody,
} from '@stockpilot/core';

import { fakePostgrest, filterValue, inValues, type FakeHandler } from './__fixtures__/fake-postgrest';
import { SIGN_IN_AGAIN_COPY } from './api-error-body';
import { CONNECTION_FAILURE_COPY, REQUEST_TIMED_OUT_COPY } from './connection-copy';
import {
  addItemSerials,
  changeSerialStatus,
  deleteSerial,
  itemSerialsPath,
  serialPath,
} from './serials-api';

/**
 * Serial numbers from the phone's item screen, over the routes the website's
 * item page shares: the request each change sends, what each answer says, and
 * the read that follows a request with no clear answer. api() is replaced
 * here; schedule-serials-server.wiring.test.ts runs the screen.
 */

const apiMock = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', () => apiMock);

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const USER = 'b0000000-0000-4000-8000-00000000000b';
const WAREHOUSE = 'c0000000-0000-4000-8000-00000000000c';
const ITEM = 'e0000000-0000-4000-8000-00000000000e';
const SERIAL = 'f0000000-0000-4000-8000-00000000000f';

const online = async () => true;

function refusal(status: number, body: { error?: string; message?: string; details?: unknown }) {
  return Object.assign(new Error(body.message ?? body.error ?? `Request failed (${status}).`), {
    name: 'ApiError',
    status,
    code: body.error,
    details: body.details,
  });
}

function sends(result: { answer: unknown } | { error: unknown }) {
  apiMock.api.mockImplementationOnce(async (_path: string, opts: { onSend?: () => void }) => {
    opts.onSend?.();
    if ('error' in result) throw result.error;
    return result.answer;
  });
}

/** A client whose reads must not run. */
const noReads = () =>
  fakePostgrest(() => {
    throw new Error('the serial numbers were read');
  });
const rows = (data: unknown[]): FakeHandler => () => ({ data, error: null });
const readFails: FakeHandler = () => ({ data: null, error: { message: 'connection reset' } });

const NO_ANSWER: [string, unknown, string][] = [
  ['the request timed out', new Error(REQUEST_TIMED_OUT_COPY), REQUEST_TIMED_OUT_COPY],
  ['the connection dropped', new TypeError('Network request failed'), CONNECTION_FAILURE_COPY],
  [
    'a 2xx body that is not JSON',
    new SyntaxError('Unexpected token <'),
    'The server had a problem. Try again in a moment.',
  ],
  [
    'a server error',
    refusal(500, { error: 'internal_error', message: 'Something went wrong. Please try again.' }),
    'Something went wrong. Please try again.',
  ],
  ['a gateway error with no body', refusal(502, {}), 'Request failed (502).'],
  [
    'a check that could not run, without the mark that nothing was written',
    refusal(503, {
      error: 'check_failed',
      message: 'Your access could not be checked just now, so nothing was changed. Try again in a moment.',
    }),
    'Your access could not be checked just now, so nothing was changed. Try again in a moment.',
  ],
];

/** Refusals every one of the three changes reads the same way. */
const SHARED_REFUSALS: [string, unknown, string][] = [
  ['the access check could not run', refusal(503, contextUnavailableBody()), CONTEXT_UNAVAILABLE_COPY],
  ['no session', refusal(401, { error: 'unauthenticated' }), 'Your session has ended. Sign in again.'],
  [
    'an authenticator not set up',
    refusal(403, {
      error: 'forbidden',
      message: 'Missing permission: items:update',
      details: { reason: 'mfa_required' },
    }),
    AUTHENTICATOR_SET_UP_OWED_COPY,
  ],
  [
    'a code not entered',
    refusal(403, { error: 'forbidden', details: { reason: 'aal2_required' } }),
    'Enter your authenticator code, then try again.',
  ],
  [
    'a missing permission',
    refusal(403, { error: 'forbidden', message: 'Missing permission: items:update' }),
    'You do not have access to do that in this organization.',
  ],
  ['a 403 with no body', refusal(403, {}), 'You do not have access to do that in this organization.'],
  ['too many requests', refusal(429, { error: 'rate_limited' }), 'Too many requests. Wait a moment and try again.'],
  [
    'a field the route refuses',
    refusal(400, { error: 'validation_error', message: 'Warehouse not found in your organization.' }),
    'Warehouse not found in your organization.',
  ],
  ['a refusal with only a code', refusal(400, { error: 'validation_error' }), 'Request failed (400).'],
  [
    'a session that is no longer this account’s',
    Object.assign(new Error('session changed'), { name: 'OutboxSessionChangedError' }),
    SIGN_IN_AGAIN_COPY,
  ],
];

beforeEach(() => {
  apiMock.api.mockReset();
});

describe('the addresses', () => {
  it('name the item or the serial number as one path segment', () => {
    expect(itemSerialsPath(ITEM)).toBe(`/api/v1/items/${ITEM}/serials`);
    expect(serialPath(SERIAL)).toBe(`/api/v1/serials/${SERIAL}`);
    expect(itemSerialsPath('a/b?c')).toBe('/api/v1/items/a%2Fb%3Fc/serials');
    expect(serialPath('a/b?c')).toBe('/api/v1/serials/a%2Fb%3Fc');
  });
});

describe('adding serial numbers', () => {
  const input = {
    itemId: ITEM,
    warehouseId: WAREHOUSE,
    serials: ['SN-001', 'SN-002'],
    orgId: ORG,
    userId: USER,
  };

  it('is one POST with the warehouse and the list, under the organization and account given', async () => {
    sends({ answer: { ok: true, added: 2 } });
    const client = noReads();
    await expect(addItemSerials(input, { client, isOnline: online })).resolves.toEqual({
      kind: 'saved',
      added: 2,
    });
    expect(apiMock.api).toHaveBeenCalledTimes(1);
    const [path, opts] = apiMock.api.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe(`/api/v1/items/${ITEM}/serials`);
    expect(opts).toMatchObject({
      method: 'POST',
      body: { warehouseId: WAREHOUSE, serials: ['SN-001', 'SN-002'] },
      orgId: ORG,
      asUserId: USER,
    });
  });

  it('with no connection nothing is sent or read', async () => {
    const client = noReads();
    await expect(addItemSerials(input, { client, isOnline: async () => false })).resolves.toEqual({
      kind: 'refused',
      message: CONNECTION_FAILURE_COPY,
    });
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  it.each(SHARED_REFUSALS)('refused, %s: nothing is read again', async (_label, error, message) => {
    sends({ error });
    await expect(addItemSerials(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message,
    });
  });

  it('a serial number already on the item is named', async () => {
    sends({
      error: refusal(409, {
        error: 'conflict',
        message: 'Already registered for this item: SN-002. Remove the duplicate and try again.',
        details: { duplicates: ['SN-002', 'SN-001'] },
      }),
    });
    await expect(addItemSerials(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message: 'Serial SN-002 already exists for this item. Remove it and try again.',
    });
  });

  it.each([
    ['no details', undefined],
    ['an empty list', { duplicates: [] }],
    ['a list that is not text', { duplicates: [7] }],
    ['details that are not a list', { duplicates: 'SN-002' }],
  ])('a conflict with %s names none', async (_label, details) => {
    sends({ error: refusal(409, { error: 'conflict', message: 'x', details }) });
    await expect(addItemSerials(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message: 'One of these serials already exists for this item.',
    });
  });

  it('an item that is gone reads the route’s sentence', async () => {
    sends({ error: refusal(404, { error: 'not_found', message: 'Item not found.' }) });
    await expect(addItemSerials(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message: 'Item not found.',
    });
  });

  it.each([
    ['null', null],
    ['no count', { ok: true }],
    ['ok false', { ok: false, added: 2 }],
    ['a count that is not a number', { ok: true, added: '2' }],
  ])('a 2xx that is %s is not read as saved: the item is read again', async (_label, answer) => {
    sends({ answer });
    const client = fakePostgrest(rows([]));
    await expect(addItemSerials(input, { client, isOnline: online })).resolves.toEqual({
      kind: 'not-saved',
      message: 'The server had a problem. Try again in a moment.',
    });
    expect(client.calls).toHaveLength(1);
  });

  describe.each(NO_ANSWER)('no clear answer (%s)', (_label, error, message) => {
    it('reads the item’s serial numbers in this organization', async () => {
      sends({ error });
      const client = fakePostgrest(rows([{ id: '1', serial_number: 'SN-001' }, { id: '2', serial_number: 'SN-002' }]));
      await addItemSerials(input, { client, isOnline: online });
      expect(client.calls).toHaveLength(1);
      const call = client.calls[0]!;
      expect(call.table).toBe('serial_registry');
      expect(filterValue(call, 'eq', 'organization_id')).toBe(ORG);
      expect(filterValue(call, 'eq', 'item_id')).toBe(ITEM);
      expect(inValues(call, 'serial_number')).toEqual(['SN-001', 'SN-002']);
    });

    it('every one is on the item: saved', async () => {
      sends({ error });
      const client = fakePostgrest(rows([{ id: '1', serial_number: 'SN-001' }, { id: '2', serial_number: 'SN-002' }]));
      await expect(addItemSerials(input, { client, isOnline: online })).resolves.toEqual({
        kind: 'saved',
        added: 2,
      });
    });

    it.each([
      ['none', []],
      ['only one', [{ id: '1', serial_number: 'SN-001' }]],
    ])('%s is on the item: not saved', async (_l, data) => {
      sends({ error });
      const client = fakePostgrest(rows(data));
      await expect(addItemSerials(input, { client, isOnline: online })).resolves.toEqual({
        kind: 'not-saved',
        message,
      });
    });

    it('the read fails too: not known', async () => {
      sends({ error });
      await expect(
        addItemSerials(input, { client: fakePostgrest(readFails), isOnline: online }),
      ).resolves.toEqual({ kind: 'unconfirmed', message });
    });
  });

  describe('after a try whose result is not known', () => {
    const again = { ...input, recheck: true };
    const taken = refusal(409, {
      error: 'conflict',
      message: 'x',
      details: { duplicates: ['SN-001', 'SN-002'] },
    });

    it('a refused try is followed by the read: every one on the item is saved', async () => {
      sends({ error: taken });
      const client = fakePostgrest(rows([{ id: '1', serial_number: 'SN-001' }, { id: '2', serial_number: 'SN-002' }]));
      await expect(addItemSerials(again, { client, isOnline: online })).resolves.toEqual({
        kind: 'saved',
        added: 2,
      });
    });

    it('a refused try whose read fails leaves the result not known', async () => {
      sends({ error: refusal(403, { error: 'forbidden', message: 'Missing permission: items:update' }) });
      await expect(
        addItemSerials(again, { client: fakePostgrest(readFails), isOnline: online }),
      ).resolves.toEqual({
        kind: 'unconfirmed',
        message: 'You do not have access to do that in this organization.',
      });
    });

    it('a refused try whose read shows them missing is a refusal', async () => {
      sends({ error: refusal(429, { error: 'rate_limited' }) });
      await expect(
        addItemSerials(again, { client: fakePostgrest(rows([])), isOnline: online }),
      ).resolves.toEqual({
        kind: 'refused',
        message: 'Too many requests. Wait a moment and try again.',
      });
    });

    it('no connection still reads, and a failed read leaves the result not known', async () => {
      const client = fakePostgrest(readFails);
      await expect(addItemSerials(again, { client, isOnline: async () => false })).resolves.toEqual({
        kind: 'unconfirmed',
        message: CONNECTION_FAILURE_COPY,
      });
      expect(apiMock.api).not.toHaveBeenCalled();
      expect(client.calls).toHaveLength(1);
    });

    it('an answered success needs no read', async () => {
      sends({ answer: { ok: true, added: 2 } });
      await expect(addItemSerials(again, { client: noReads(), isOnline: online })).resolves.toEqual({
        kind: 'saved',
        added: 2,
      });
    });
  });
});

describe('changing a serial number’s status', () => {
  const input = {
    serialId: SERIAL,
    serialNumber: 'SN-001',
    status: 'damaged' as const,
    orgId: ORG,
    userId: USER,
  };
  const answered = { ok: true, id: SERIAL, itemId: ITEM, serialNumber: 'SN-001', status: 'damaged' };

  it('is one PATCH with the status alone, under the organization and account given', async () => {
    sends({ answer: answered });
    await expect(changeSerialStatus(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'saved',
      status: 'damaged',
    });
    expect(apiMock.api).toHaveBeenCalledTimes(1);
    const [path, opts] = apiMock.api.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe(`/api/v1/serials/${SERIAL}`);
    expect(opts).toMatchObject({ method: 'PATCH', body: { status: 'damaged' }, orgId: ORG, asUserId: USER });
  });

  it('with no connection nothing is sent or read', async () => {
    await expect(
      changeSerialStatus(input, { client: noReads(), isOnline: async () => false }),
    ).resolves.toEqual({ kind: 'refused', message: CONNECTION_FAILURE_COPY, gone: false });
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  it.each(SHARED_REFUSALS)('refused, %s: nothing is read again', async (_label, error, message) => {
    sends({ error });
    await expect(changeSerialStatus(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message,
      gone: false,
    });
  });

  it('a serial number that is gone says so', async () => {
    sends({ error: refusal(404, { error: 'not_found', message: 'Serial not found.' }) });
    await expect(changeSerialStatus(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message: 'Could not update SN-001 — it may have been removed or you may not have access.',
      gone: true,
    });
  });

  it('a server without the route is not read as a serial number that is gone', async () => {
    const message = 'That is not available on this version of the app. Update the app and try again.';
    sends({ error: refusal(404, { message }) });
    await expect(changeSerialStatus(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message,
      gone: false,
    });
  });

  it('a conflict says the number is already on the item', async () => {
    sends({ error: refusal(409, { error: 'conflict', message: 'x' }) });
    await expect(changeSerialStatus(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message: 'That serial number is already on this item.',
      gone: false,
    });
  });

  it.each([
    ['null', null],
    ['another status', { ...answered, status: 'available' }],
    ['another serial number', { ...answered, id: 'f0000000-0000-4000-8000-0000000000aa' }],
    ['ok false', { ...answered, ok: false }],
    ['no id', { ok: true, status: 'damaged' }],
  ])('a 2xx that is %s is not read as saved: the row is read again', async (_label, answer) => {
    sends({ answer });
    const client = fakePostgrest(rows([{ id: SERIAL, current_status: 'available' }]));
    await expect(changeSerialStatus(input, { client, isOnline: online })).resolves.toEqual({
      kind: 'not-saved',
      message: 'The server had a problem. Try again in a moment.',
      status: 'available',
    });
    expect(client.calls).toHaveLength(1);
  });

  it('an id the server answers in capitals is the same serial number', async () => {
    sends({ answer: { ...answered, id: SERIAL.toUpperCase() } });
    await expect(changeSerialStatus(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'saved',
      status: 'damaged',
    });
  });

  describe.each(NO_ANSWER)('no clear answer (%s)', (_label, error, message) => {
    it('reads the row by id in this organization', async () => {
      sends({ error });
      const client = fakePostgrest(rows([{ id: SERIAL, current_status: 'damaged' }]));
      await changeSerialStatus(input, { client, isOnline: online });
      expect(client.calls).toHaveLength(1);
      const call = client.calls[0]!;
      expect(call.table).toBe('serial_registry');
      expect(filterValue(call, 'eq', 'organization_id')).toBe(ORG);
      expect(filterValue(call, 'eq', 'id')).toBe(SERIAL);
    });

    it('the row has the new status: saved', async () => {
      sends({ error });
      const client = fakePostgrest(rows([{ id: SERIAL, current_status: 'damaged' }]));
      await expect(changeSerialStatus(input, { client, isOnline: online })).resolves.toEqual({
        kind: 'saved',
        status: 'damaged',
      });
    });

    it('the row has another status: not saved, and that status is given', async () => {
      sends({ error });
      const client = fakePostgrest(rows([{ id: SERIAL, current_status: 'reserved' }]));
      await expect(changeSerialStatus(input, { client, isOnline: online })).resolves.toEqual({
        kind: 'not-saved',
        message,
        status: 'reserved',
      });
    });

    it('the row is gone: not saved, with the sentence for that', async () => {
      sends({ error });
      const client = fakePostgrest(rows([]));
      await expect(changeSerialStatus(input, { client, isOnline: online })).resolves.toEqual({
        kind: 'not-saved',
        message: 'Could not update SN-001 — it may have been removed or you may not have access.',
        status: null,
      });
    });

    it('the read fails too: not known', async () => {
      sends({ error });
      await expect(
        changeSerialStatus(input, { client: fakePostgrest(readFails), isOnline: online }),
      ).resolves.toEqual({ kind: 'unconfirmed', message });
    });
  });
});

describe('deleting a serial number', () => {
  const input = { serialId: SERIAL, serialNumber: 'SN-001', orgId: ORG, userId: USER };

  it('is one DELETE with no body, under the organization and account given', async () => {
    sends({ answer: { ok: true, itemId: ITEM } });
    await expect(deleteSerial(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'saved',
    });
    expect(apiMock.api).toHaveBeenCalledTimes(1);
    const [path, opts] = apiMock.api.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe(`/api/v1/serials/${SERIAL}`);
    expect(opts).toMatchObject({ method: 'DELETE', orgId: ORG, asUserId: USER });
    expect(opts.body).toBeUndefined();
  });

  it('with no connection nothing is sent or read', async () => {
    await expect(
      deleteSerial(input, { client: noReads(), isOnline: async () => false }),
    ).resolves.toEqual({ kind: 'refused', message: CONNECTION_FAILURE_COPY, gone: false });
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  it.each(SHARED_REFUSALS)('refused, %s: nothing is read again', async (_label, error, message) => {
    sends({ error });
    await expect(deleteSerial(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message,
      gone: false,
    });
  });

  it('a serial number captured at a receipt says to change its status', async () => {
    sends({ error: refusal(409, { error: 'conflict', message: 'x' }) });
    await expect(deleteSerial(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message: 'This serial was captured at a purchase order receipt. Change its status instead.',
      gone: false,
    });
  });

  it('a serial number that is already gone says so', async () => {
    sends({ error: refusal(404, { error: 'not_found', message: 'Serial not found.' }) });
    await expect(deleteSerial(input, { client: noReads(), isOnline: online })).resolves.toEqual({
      kind: 'refused',
      message: 'Could not delete SN-001 — it may be receipt-linked or already removed.',
      gone: true,
    });
  });

  it.each([
    ['null', null],
    ['ok false', { ok: false, itemId: ITEM }],
    ['no item', { ok: true }],
  ])('a 2xx that is %s is not read as saved: the row is read again', async (_label, answer) => {
    sends({ answer });
    const client = fakePostgrest(rows([{ id: SERIAL, current_status: 'available' }]));
    await expect(deleteSerial(input, { client, isOnline: online })).resolves.toEqual({
      kind: 'not-saved',
      message: 'The server had a problem. Try again in a moment.',
    });
    expect(client.calls).toHaveLength(1);
  });

  describe.each(NO_ANSWER)('no clear answer (%s)', (_label, error, message) => {
    it('the row is gone: saved', async () => {
      sends({ error });
      const client = fakePostgrest(rows([]));
      await expect(deleteSerial(input, { client, isOnline: online })).resolves.toEqual({ kind: 'saved' });
      const call = client.calls[0]!;
      expect(call.table).toBe('serial_registry');
      expect(filterValue(call, 'eq', 'organization_id')).toBe(ORG);
      expect(filterValue(call, 'eq', 'id')).toBe(SERIAL);
    });

    it('the row is still there: not saved', async () => {
      sends({ error });
      const client = fakePostgrest(rows([{ id: SERIAL, current_status: 'available' }]));
      await expect(deleteSerial(input, { client, isOnline: online })).resolves.toEqual({
        kind: 'not-saved',
        message,
      });
    });

    it('the read fails too: not known', async () => {
      sends({ error });
      await expect(
        deleteSerial(input, { client: fakePostgrest(readFails), isOnline: online }),
      ).resolves.toEqual({ kind: 'unconfirmed', message });
    });
  });
});

describe('what is said', () => {
  it('is never a permission name or a bare code', async () => {
    for (const [, error] of [...SHARED_REFUSALS, ...NO_ANSWER]) {
      sends({ error });
      const outcome = await changeSerialStatus(
        { serialId: SERIAL, serialNumber: 'SN-001', status: 'sold', orgId: ORG, userId: USER },
        { client: fakePostgrest(readFails), isOnline: online },
      );
      const said = 'message' in outcome ? outcome.message : '';
      expect(said).not.toMatch(/Missing permission|items:update|Network request failed|Unexpected token/);
      expect(said).not.toMatch(/^[a-z0-9_]+$/);
    }
  });
});
