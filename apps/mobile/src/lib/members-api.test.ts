import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTHENTICATOR_SET_UP_OWED_COPY, contextUnavailableBody } from '@stockpilot/core';

import { SIGN_IN_AGAIN_COPY } from './api-error-body';
import { CONNECTION_FAILURE_COPY, REQUEST_TIMED_OUT_COPY } from './connection-copy';
import { POSTGREST_MAX_ROWS } from './inventory-paging';
import {
  changeMemberRole,
  describeMemberWriteFailure,
  memberCategoryAccessPath,
  memberRolePath,
  readAllCategories,
  readMemberCategoryGrants,
  readMemberRole,
  saveMemberCategoryGrant,
  saveMemberRole,
} from './members-api';

/**
 * SETTINGS > TEAM ON THE PHONE SAVES THROUGH THE SERVER.
 *
 * A role change is PATCH /api/v1/members/[id]/role with `{ role }`; a category
 * box is POST /api/v1/members/[id]/category-access with `{ categoryId,
 * granted }`. Both go through api(), under the workspace whose list is on
 * screen and the account it was read for. The routes answer 200 or a refusal
 * in the shape `{ error, message, details? }`
 * (apps/web/src/app/api/v1/members/error-response.ts). Here: each request,
 * the words for each answer, what a role change does after a request with no
 * clear answer, and the three reads beside them.
 */

// ./api reaches for expo-constants, AsyncStorage and Supabase at import time.
const apiMock = vi.hoisted(() => {
  class ApiError extends Error {
    status: number;
    code?: string;
    details?: unknown;
    constructor(message: string, status: number, code?: string, details?: unknown) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
      this.details = details;
    }
  }
  return { api: vi.fn(async (..._a: unknown[]) => ({}) as unknown), ApiError };
});
vi.mock('./api', () => apiMock);

const MEMBER = '3e000000-0000-4000-8000-0000000000e1';
const CATEGORY = 'ca000000-0000-4000-8000-0000000000c1';
const ORG = 'a0000000-0000-4000-8000-00000000000a';
const USER = 'u1';

const err = (status: number, message: string, code?: string, details?: unknown) =>
  new apiMock.ApiError(message, status, code, details);

/** A network failure as expo fetch words it on iOS. */
const noAnswer = () =>
  new Error(
    'fetch failed: UnexpectedException: Could not connect to the server. (at ExpoModulesCore/Promise.swift:56)',
  );

/**
 * A stand-in for the Supabase client's read chain: records each table, select
 * and filter, and answers each `.range()` from `pages` in order.
 */
function reader(pages: { data: unknown[] | null; error: { message: string } | null }[]) {
  const calls: { table: string; columns: string; filters: unknown[][]; range: number[] }[] = [];
  let next = 0;
  const client = {
    from(table: string) {
      return {
        select(columns: string) {
          const call = { table, columns, filters: [] as unknown[][], range: [] as number[] };
          const chain: Record<string, unknown> = {};
          for (const op of ['eq', 'is', 'order', 'in', 'not', 'gt']) {
            chain[op] = (...a: unknown[]) => {
              call.filters.push([op, ...a]);
              return chain;
            };
          }
          chain.range = async (from: number, to: number) => {
            call.range = [from, to];
            calls.push(call);
            const page = pages[next];
            next += 1;
            if (!page) throw new Error('no page');
            return page;
          };
          return chain;
        },
      };
    },
  };
  return { client, calls };
}

beforeEach(() => apiMock.api.mockReset());

describe('the role request', () => {
  it('is one PATCH to the member’s role route with the role, under the workspace and account on screen', async () => {
    apiMock.api.mockResolvedValueOnce({ ok: true, role: 'manager' });
    await expect(saveMemberRole(MEMBER, 'manager', ORG, USER)).resolves.toEqual({ role: 'manager' });
    expect(apiMock.api).toHaveBeenCalledTimes(1);
    expect(apiMock.api).toHaveBeenCalledWith(`/api/v1/members/${MEMBER}/role`, {
      method: 'PATCH',
      body: { role: 'manager' },
      orgId: ORG,
      asUserId: USER,
    });
  });

  it('keeps the id to one path segment', () => {
    expect(memberRolePath('a/b?c')).toBe('/api/v1/members/a%2Fb%3Fc/role');
    expect(memberCategoryAccessPath('a/b?c')).toBe('/api/v1/members/a%2Fb%3Fc/category-access');
  });

  it.each([
    ['an empty body', {}],
    ['no ok', { role: 'manager' }],
    ['another role', { ok: true, role: 'staff' }],
    ['text', 'ok'],
    ['null', null],
  ])('an answer that is not the route’s (%s) is not read as saved', async (_label, answer) => {
    apiMock.api.mockResolvedValueOnce(answer);
    await expect(saveMemberRole(MEMBER, 'manager', ORG, USER)).rejects.toMatchObject({
      name: 'MemberAnswerUnreadError',
    });
  });
});

describe('the category request', () => {
  it.each([
    ['grants', true],
    ['removes', false],
  ])('%s one category with one POST and nothing else in the body', async (_label, granted) => {
    apiMock.api.mockResolvedValueOnce({ ok: true, changed: true, granted, categoryIds: [] });
    await expect(saveMemberCategoryGrant(MEMBER, CATEGORY, granted, ORG, USER)).resolves.toEqual({
      granted,
      changed: true,
    });
    expect(apiMock.api).toHaveBeenCalledTimes(1);
    expect(apiMock.api).toHaveBeenCalledWith(`/api/v1/members/${MEMBER}/category-access`, {
      method: 'POST',
      body: { categoryId: CATEGORY, granted },
      orgId: ORG,
      asUserId: USER,
    });
  });

  it('a grant that was already there is still an answer (changed: false)', async () => {
    apiMock.api.mockResolvedValueOnce({ ok: true, changed: false, granted: true, categoryIds: null });
    await expect(saveMemberCategoryGrant(MEMBER, CATEGORY, true, ORG, USER)).resolves.toEqual({
      granted: true,
      changed: false,
    });
  });

  it.each([
    ['the other flag', { ok: true, changed: true, granted: false }],
    ['no changed', { ok: true, granted: true }],
    ['no ok', { changed: true, granted: true }],
  ])('an answer that is not the route’s (%s) is not read as saved', async (_label, answer) => {
    apiMock.api.mockResolvedValueOnce(answer);
    await expect(saveMemberCategoryGrant(MEMBER, CATEGORY, true, ORG, USER)).rejects.toMatchObject({
      name: 'MemberAnswerUnreadError',
    });
  });
});

describe('what a failed save says', () => {
  it.each([
    [400, 'validation_error', 'Choose a role: admin, manager, staff or viewer.', false],
    [403, 'forbidden', 'You cannot change your own role. Ask another admin.', false],
    [404, 'not_found', 'Member not found', true],
    [409, 'conflict', 'Member not found or already changed.', true],
    [429, 'rate_limited', 'Too many requests. Wait a moment and try again.', false],
  ])('a %i says the server’s own sentence, and nothing was saved', (status, code, message, stale) => {
    expect(describeMemberWriteFailure(err(status, message, code))).toEqual({
      message,
      refused: true,
      stale,
    });
  });

  it('an account that must set up an authenticator reads core’s sentence, chosen by the reason', () => {
    const e = err(403, 'Some other words from the server.', 'forbidden', { reason: 'mfa_required' });
    expect(describeMemberWriteFailure(e)).toEqual({
      message: AUTHENTICATOR_SET_UP_OWED_COPY,
      refused: true,
      stale: false,
    });
    expect(AUTHENTICATOR_SET_UP_OWED_COPY).toBe(
      'Your organization requires an authenticator for your account. Set one up on the website, then try again.',
    );
    // The reason on another status, or another reason, keeps the server's sentence.
    expect(
      describeMemberWriteFailure(err(409, 'Changed meanwhile.', 'conflict', { reason: 'mfa_required' }))
        .message,
    ).toBe('Changed meanwhile.');
    expect(
      describeMemberWriteFailure(err(403, 'Not allowed here.', 'forbidden', { reason: 'other' })).message,
    ).toBe('Not allowed here.');
  });

  it('a 401, whose answer carries no sentence, reads the sign-in-again sentence', () => {
    // api() puts the body's code in `message` when the body has no message.
    expect(describeMemberWriteFailure(err(401, 'unauthenticated', 'unauthenticated'))).toEqual({
      message: SIGN_IN_AGAIN_COPY,
      refused: true,
      stale: false,
    });
  });

  it('never shows a bare code', () => {
    expect(describeMemberWriteFailure(err(403, 'forbidden', 'forbidden')).message).toBe(
      'You do not have access to that.',
    );
  });

  it('a server error does not say whether the change was saved', () => {
    expect(
      describeMemberWriteFailure(err(500, 'Something went wrong on our end.', 'internal_error')),
    ).toEqual({ message: 'Something went wrong on our end.', refused: false, stale: false });
  });

  it('the answer given before any work is a refusal', () => {
    const body = contextUnavailableBody();
    expect(describeMemberWriteFailure(err(503, body.message, body.error, body.details))).toEqual({
      message: body.message,
      refused: true,
      stale: false,
    });
    // The same status without that marker is not known to have saved nothing.
    expect(describeMemberWriteFailure(err(503, body.message, body.error)).refused).toBe(false);
  });

  it('no answer reads the connection sentence, never the network layer’s text', () => {
    expect(describeMemberWriteFailure(noAnswer())).toEqual({
      message: CONNECTION_FAILURE_COPY,
      refused: false,
      stale: false,
    });
    expect(CONNECTION_FAILURE_COPY).toBe(
      'Could not reach the server. Check your connection and try again.',
    );
    expect(describeMemberWriteFailure(new Error(REQUEST_TIMED_OUT_COPY))).toEqual({
      message: REQUEST_TIMED_OUT_COPY,
      refused: false,
      stale: false,
    });
  });

  it('a 2xx the app cannot read does not say whether the change was saved', () => {
    const said = describeMemberWriteFailure(new SyntaxError('Unexpected token <'));
    expect(said).toEqual({
      message: 'The server had a problem. Try again in a moment.',
      refused: false,
      stale: false,
    });
  });

  it('a request api() did not send for this account saved nothing', () => {
    const e = new Error('session changed');
    e.name = 'OutboxSessionChangedError';
    expect(describeMemberWriteFailure(e)).toEqual({
      message: SIGN_IN_AGAIN_COPY,
      refused: true,
      stale: false,
    });
  });
});

describe('a role change', () => {
  const input = { memberId: MEMBER, role: 'manager' as const, orgId: ORG, userId: USER };

  it('an answered success is saved, and the row is not read', async () => {
    apiMock.api.mockResolvedValueOnce({ ok: true, role: 'manager' });
    const { client, calls } = reader([]);
    await expect(changeMemberRole(input, client)).resolves.toEqual({ kind: 'saved', role: 'manager' });
    expect(calls).toEqual([]);
  });

  it('an answered refusal is the result, and the row is not read', async () => {
    apiMock.api.mockRejectedValueOnce(err(409, 'Member not found or already changed.', 'conflict'));
    const { client, calls } = reader([]);
    await expect(changeMemberRole(input, client)).resolves.toEqual({
      kind: 'refused',
      message: 'Member not found or already changed.',
      stale: true,
    });
    expect(calls).toEqual([]);
  });

  it('after no answer the member’s row is read again: the new role there means saved', async () => {
    apiMock.api.mockRejectedValueOnce(noAnswer());
    const { client, calls } = reader([{ data: [{ id: MEMBER, role: 'manager' }], error: null }]);
    await expect(changeMemberRole(input, client)).resolves.toEqual({ kind: 'saved', role: 'manager' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.table).toBe('organization_members');
    expect(calls[0]!.filters).toEqual(
      expect.arrayContaining([
        ['eq', 'organization_id', ORG],
        ['eq', 'id', MEMBER],
      ]),
    );
  });

  it('after no answer, the old role in the row means not saved, with the connection sentence', async () => {
    apiMock.api.mockRejectedValueOnce(noAnswer());
    const { client } = reader([{ data: [{ id: MEMBER, role: 'staff' }], error: null }]);
    await expect(changeMemberRole(input, client)).resolves.toEqual({
      kind: 'not-saved',
      message: CONNECTION_FAILURE_COPY,
      role: 'staff',
    });
  });

  it('after no answer, a member who is gone is not saved, with no role', async () => {
    apiMock.api.mockRejectedValueOnce(new Error(REQUEST_TIMED_OUT_COPY));
    const { client } = reader([{ data: [], error: null }]);
    await expect(changeMemberRole(input, client)).resolves.toEqual({
      kind: 'not-saved',
      message: REQUEST_TIMED_OUT_COPY,
      role: null,
    });
  });

  it('after no answer and a row that cannot be read, neither result is claimed', async () => {
    apiMock.api.mockRejectedValueOnce(noAnswer());
    const { client } = reader([{ data: null, error: { message: 'offline' } }]);
    await expect(changeMemberRole(input, client)).resolves.toEqual({
      kind: 'unconfirmed',
      message: CONNECTION_FAILURE_COPY,
    });
  });

  it('a server error is checked against the row too', async () => {
    apiMock.api.mockRejectedValueOnce(err(500, 'Something went wrong on our end.', 'internal_error'));
    const { client, calls } = reader([{ data: [{ id: MEMBER, role: 'manager' }], error: null }]);
    await expect(changeMemberRole(input, client)).resolves.toEqual({ kind: 'saved', role: 'manager' });
    expect(calls).toHaveLength(1);
  });
});

describe('the reads', () => {
  it('a member’s role is read by membership id in the workspace; a failed read is an error, not "gone"', async () => {
    const ok = reader([{ data: [{ id: MEMBER, role: 'viewer' }], error: null }]);
    await expect(readMemberRole(ok.client, ORG, MEMBER)).resolves.toEqual({
      data: { role: 'viewer' },
      error: null,
    });
    const failed = reader([{ data: null, error: { message: 'boom' } }]);
    const res = await readMemberRole(failed.client, ORG, MEMBER);
    expect(res.data).toBeNull();
    expect(res.error).not.toBeNull();
  });

  it('the categories are read past one page, whole and in order', async () => {
    const page = (start: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `cat-${String(start + i).padStart(5, '0')}`,
        name: `Category ${String(start + i).padStart(5, '0')}`,
      }));
    const { client, calls } = reader([
      { data: page(0, POSTGREST_MAX_ROWS), error: null },
      { data: page(POSTGREST_MAX_ROWS, 5), error: null },
    ]);
    const res = await readAllCategories(client, ORG);
    expect(res.error).toBeNull();
    expect(res.data).toHaveLength(POSTGREST_MAX_ROWS + 5);
    expect(res.data![POSTGREST_MAX_ROWS + 4]).toEqual({
      id: `cat-${String(POSTGREST_MAX_ROWS + 4).padStart(5, '0')}`,
      name: `Category ${String(POSTGREST_MAX_ROWS + 4).padStart(5, '0')}`,
    });
    expect(calls.map((c) => c.range)).toEqual([
      [0, POSTGREST_MAX_ROWS - 1],
      [POSTGREST_MAX_ROWS, 2 * POSTGREST_MAX_ROWS - 1],
    ]);
    expect(calls[0]!.table).toBe('categories');
    expect(calls[0]!.columns).toBe('id, name');
    // This workspace's, not deleted, by name and then id (a total order, so no
    // row lands on two pages or none).
    expect(calls[0]!.filters).toEqual([
      ['eq', 'organization_id', ORG],
      ['is', 'deleted_at', null],
      ['order', 'name', { ascending: true }],
      ['order', 'id', { ascending: true }],
    ]);
  });

  it('a categories page that fails is an error, never a short list', async () => {
    const { client } = reader([
      { data: Array.from({ length: POSTGREST_MAX_ROWS }, (_, i) => ({ id: `c${i}`, name: `C${i}` })), error: null },
      { data: null, error: { message: 'boom' } },
    ]);
    const res = await readAllCategories(client, ORG);
    expect(res.data).toBeNull();
    expect(res.error).not.toBeNull();
  });

  it('a member’s grants are read for that member in the workspace', async () => {
    const { client, calls } = reader([
      { data: [{ category_id: 'c1' }, { category_id: 'c2' }], error: null },
    ]);
    await expect(readMemberCategoryGrants(client, ORG, 'account-1')).resolves.toEqual({
      data: ['c1', 'c2'],
      error: null,
    });
    expect(calls[0]!.table).toBe('user_category_assignments');
    expect(calls[0]!.filters).toEqual(
      expect.arrayContaining([
        ['eq', 'organization_id', ORG],
        ['eq', 'user_id', 'account-1'],
      ]),
    );
  });
});
