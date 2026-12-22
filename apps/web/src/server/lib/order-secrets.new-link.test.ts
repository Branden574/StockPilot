import { describe, expect, it } from 'vitest';

import { makeSupabaseStub } from '@/test/supabase-mock';

import { orderIdForAnyReturnToken, renewReturnLink } from './order-secrets';

/** The two service-role asks of the new-link request (0552), both POSTs, never a table read. */

const TOK = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NEW = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ORDER = '0a000000-0000-4000-8000-000000000552';

describe('orderIdForAnyReturnToken', () => {
  it('one POST to order_id_for_any_return_token; no table is read', async () => {
    const s = makeSupabaseStub({ 'rpc:order_id_for_any_return_token': { data: ORDER, error: null } });
    expect(await orderIdForAnyReturnToken(s.client, TOK)).toBe(ORDER);
    expect(s.rpcCalls).toEqual([{ name: 'order_id_for_any_return_token', args: { p_token: TOK } }]);
    expect(s.fromCalls).toEqual([]);
  });
  it('unknown, failed, thrown and not-a-uuid are all null (the last asks nothing)', async () => {
    expect(await orderIdForAnyReturnToken(makeSupabaseStub({ 'rpc:order_id_for_any_return_token': { data: null, error: null } }).client, TOK)).toBeNull();
    expect(await orderIdForAnyReturnToken(makeSupabaseStub({ 'rpc:order_id_for_any_return_token': { data: null, error: { message: 'x' } } }).client, TOK)).toBeNull();
    expect(await orderIdForAnyReturnToken(makeSupabaseStub({ 'rpc:order_id_for_any_return_token': () => { throw new Error('x'); } }).client, TOK)).toBeNull();
    const junk = makeSupabaseStub({});
    expect(await orderIdForAnyReturnToken(junk.client, 'nope')).toBeNull();
    expect(junk.rpcCalls).toEqual([]);
  });
});

describe('renewReturnLink', () => {
  it('one POST to order_return_link_renew; the answer is the code to email', async () => {
    const s = makeSupabaseStub({ 'rpc:order_return_link_renew': { data: NEW, error: null } });
    expect(await renewReturnLink(s.client, TOK)).toBe(NEW);
    expect(s.rpcCalls).toEqual([{ name: 'order_return_link_renew', args: { p_token: TOK } }]);
    expect(s.fromCalls).toEqual([]);
  });
  it('unknown, failed, an answer that is not a code, and not-a-uuid are all null', async () => {
    expect(await renewReturnLink(makeSupabaseStub({ 'rpc:order_return_link_renew': { data: null, error: null } }).client, TOK)).toBeNull();
    expect(await renewReturnLink(makeSupabaseStub({ 'rpc:order_return_link_renew': { data: null, error: { message: 'x' } } }).client, TOK)).toBeNull();
    expect(await renewReturnLink(makeSupabaseStub({ 'rpc:order_return_link_renew': { data: 'not-a-code', error: null } }).client, TOK)).toBeNull();
    const junk = makeSupabaseStub({});
    expect(await renewReturnLink(junk.client, 'nope')).toBeNull();
    expect(junk.rpcCalls).toEqual([]);
  });
});
