import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  acknowledgeFailure,
  acknowledgePolicy,
  isPolicyId,
  parseAcknowledgement,
  parsePolicyList,
  parsePolicyRead,
  policyReadPath,
  policyVersionParam,
  readFailure,
  readPolicy,
  readPolicyList,
  type PolicyAcknowledgeBody,
} from './policies-api';
import { ACK, HASH, listEntry, ORG, POL, policyAnswer, USER, VER } from './__fixtures__/policy-fixtures';

// ./api reaches for expo-constants, AsyncStorage and Supabase at import time.
const apiMock = vi.hoisted(() => {
  class ApiError extends Error {
    status: number;
    code?: string;
    details?: unknown;
    constructor(message: string, status: number, code?: string, details?: unknown) {
      super(message);
      this.status = status;
      this.code = code;
      this.details = details;
    }
  }
  return { api: vi.fn(async (..._a: unknown[]) => ({}) as unknown), ApiError };
});
vi.mock('./api', () => apiMock);
const scopeMock = vi.hoisted(() => {
  class OutboxSessionChangedError extends Error {}
  return { OutboxSessionChangedError };
});
vi.mock('./outbox-scope', () => scopeMock);

const online = { offline: () => false };
const body: PolicyAcknowledgeBody = { versionId: VER, textHash: HASH, cannotShowEveryCharacter: false };
const err = (status: number, details?: unknown) => new apiMock.ApiError('words', status, 'code', details);

beforeEach(() => apiMock.api.mockReset());

describe('checking the answers', () => {
  it('reads the list as the route sends it', () => {
    const list = parsePolicyList({ organizationId: ORG, owedCount: 1, policies: [listEntry()] });
    expect(list?.owedCount).toBe(1);
    expect(list?.policies[0]?.title).toBe('Use of shared tablets');
  });

  // Mutation caught: a field of the wrong type passing through as a guess.
  it('any field that is not the route\'s makes the whole answer unreadable', () => {
    for (const bad of [
      { kind: 'other_kind' },
      { status: 'draft' },
      { versionNumber: 0 },
      { owed: 'yes' },
      { acknowledgedMethod: 'fax' },
      { publishedAt: 'not a date' },
      { policyId: 'not-an-id' },
    ]) {
      expect(parsePolicyList({ organizationId: ORG, owedCount: 1, policies: [listEntry(bad)] }), JSON.stringify(bad)).toBeNull();
    }
    expect(parsePolicyList({ organizationId: ORG, owedCount: -1, policies: [] })).toBeNull();
    expect(parsePolicyList({ owedCount: 0, policies: [] })).toBeNull();
    expect(parsePolicyList(null)).toBeNull();
  });

  it('reads one policy, the title and body untouched', () => {
    const raw = policyAnswer({ title: '  Spaced  title ', body: 'Visit https://example.test/x' });
    const read = parsePolicyRead(raw);
    expect(read?.policy.title).toBe('  Spaced  title ');
    expect(read?.policy.body).toBe('Visit https://example.test/x');
    expect(read?.policy.textHash).toBe(HASH);
  });

  it('refuses a policy with a hash that is not 64 lowercase hex, another format, or a draft', () => {
    expect(parsePolicyRead(policyAnswer({ textHash: 'A'.repeat(64) }))).toBeNull();
    expect(parsePolicyRead(policyAnswer({ textHash: 'a'.repeat(63) }))).toBeNull();
    expect(parsePolicyRead(policyAnswer({ format: 'markdown' }))).toBeNull();
    expect(parsePolicyRead(policyAnswer({ status: 'draft' }))).toBeNull();
    expect(parsePolicyRead(policyAnswer({ myAcknowledgementOfThisVersion: { acknowledgedAt: 'x', method: 'web' } }))).toBeNull();
  });

  it('reads an acknowledgement', () => {
    const a = parseAcknowledgement({
      acknowledgement: {
        acknowledgementId: ACK,
        policyId: POL,
        versionId: VER,
        versionNumber: 3,
        acknowledgedAt: '2026-11-27T10:00:00.000Z',
        method: 'phone',
        already: false,
      },
    });
    expect(a?.method).toBe('phone');
    expect(parseAcknowledgement({ acknowledgement: { acknowledgementId: ACK } })).toBeNull();
  });

  it('ids and versions as the routes take them', () => {
    expect(isPolicyId(POL)).toBe(true);
    expect(isPolicyId('../x')).toBe(false);
    expect(policyVersionParam('2')).toBe(2);
    expect(policyVersionParam(['4'])).toBe(4);
    for (const bad of ['0', '-1', '1.5', '1000000', 'x', undefined, '']) expect(policyVersionParam(bad)).toBeNull();
    expect(policyReadPath(POL, null)).toBe(`/api/v1/policies/${POL}`);
    expect(policyReadPath(POL, 2)).toBe(`/api/v1/policies/${POL}?version=2`);
  });
});

describe('reading', () => {
  it('the list: ok, and a 503 is never "no policies"', async () => {
    apiMock.api.mockResolvedValueOnce({ organizationId: ORG, owedCount: 0, policies: [] });
    expect((await readPolicyList(online)).state).toBe('ok');
    apiMock.api.mockRejectedValueOnce(err(503, { reason: 'could_not_check', retryable: true }));
    expect(await readPolicyList(online)).toEqual({ state: 'could_not_check' });
    expect(apiMock.api).toHaveBeenLastCalledWith('/api/v1/policies');
  });

  it('no answer is offline when the phone says so, else could not check', async () => {
    apiMock.api.mockRejectedValueOnce(new TypeError('Network request failed'));
    expect(await readPolicyList({ offline: () => true })).toEqual({ state: 'offline' });
    apiMock.api.mockRejectedValueOnce(new Error('Request timed out. Check your connection and try again.'));
    expect(await readPolicyList(online)).toEqual({ state: 'could_not_check' });
    apiMock.api.mockResolvedValueOnce('<html>');
    expect(await readPolicyList(online)).toEqual({ state: 'could_not_check' });
  });

  it('by status and reason, never the message', () => {
    expect(readFailure(err(401), false)).toEqual({ state: 'signed_out' });
    expect(readFailure(err(403, { reason: 'mfa_required' }), false)).toEqual({ state: 'authenticator' });
    expect(readFailure(err(403), false)).toEqual({ state: 'could_not_check' });
    expect(readFailure(err(404), false)).toEqual({ state: 'not_found' });
    expect(readFailure(err(400), false)).toEqual({ state: 'not_found' });
    expect(readFailure(err(409, { refusal: 'policy_not_published' }), false)).toEqual({ state: 'not_found' });
    expect(readFailure(err(500), true)).toEqual({ state: 'could_not_check' });
  });

  it('one policy: a malformed id never reaches the server; an answer for another policy is unreadable', async () => {
    expect(await readPolicy('not-an-id', null, online)).toEqual({ state: 'not_found' });
    expect(apiMock.api).not.toHaveBeenCalled();
    apiMock.api.mockResolvedValueOnce(policyAnswer());
    expect((await readPolicy(POL, 3, online)).state).toBe('ok');
    expect(apiMock.api).toHaveBeenLastCalledWith(`/api/v1/policies/${POL}?version=3`);
    apiMock.api.mockResolvedValueOnce(policyAnswer({ policyId: VER }));
    expect(await readPolicy(POL, null, online)).toEqual({ state: 'could_not_check' });
  });
});

describe('acknowledging', () => {
  const deps = { offline: () => false, userId: USER };
  const saved = {
    acknowledgement: {
      acknowledgementId: ACK,
      policyId: POL,
      versionId: VER,
      versionNumber: 3,
      acknowledgedAt: '2026-11-27T10:00:00.000Z',
      method: 'phone',
      already: false,
    },
  };

  it('sends exactly the route\'s body, in the workspace the words came from, only as this account', async () => {
    apiMock.api.mockResolvedValueOnce(saved);
    const out = await acknowledgePolicy(POL, ORG, body, deps);
    expect(out.kind).toBe('saved');
    expect(apiMock.api).toHaveBeenCalledWith(`/api/v1/policies/${POL}/acknowledge`, {
      method: 'POST',
      body: { versionId: VER, textHash: HASH, cannotShowEveryCharacter: false },
      orgId: ORG,
      asUserId: USER,
    });
  });

  it('a repeat answers the first acknowledgement (already) and is saved', async () => {
    apiMock.api.mockResolvedValueOnce({ acknowledgement: { ...saved.acknowledgement, already: true } });
    const out = await acknowledgePolicy(POL, ORG, body, deps);
    expect(out.kind === 'saved' && out.acknowledgement.already).toBe(true);
  });

  it('offline: nothing leaves the phone', async () => {
    expect(await acknowledgePolicy(POL, ORG, body, { ...deps, offline: () => true })).toEqual({
      kind: 'not_sent',
      why: 'offline',
    });
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  // RED CHECK (part 8 phone, R2): the boolean is never sent as false when the
  // device's check is true. Whatever a caller hands in, a body that does not
  // say false is never sent. Mutation caught: the guard removed (the request
  // leaves with the caller's value).
  it('a body that does not say cannotShowEveryCharacter: false is never sent', async () => {
    const lying = { ...body, cannotShowEveryCharacter: true } as unknown as PolicyAcknowledgeBody;
    expect(await acknowledgePolicy(POL, ORG, lying, deps)).toEqual({ kind: 'refused', why: 'cannot_show_all' });
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  it('no answer after sending, or an answer that is not the route\'s: it may have been saved', async () => {
    apiMock.api.mockRejectedValueOnce(new TypeError('Network request failed'));
    expect(await acknowledgePolicy(POL, ORG, body, deps)).toEqual({ kind: 'answer_lost' });
    apiMock.api.mockResolvedValueOnce({ ok: true });
    expect(await acknowledgePolicy(POL, ORG, body, deps)).toEqual({ kind: 'answer_lost' });
  });

  it('another account signed in: api() refused before sending', async () => {
    apiMock.api.mockRejectedValueOnce(new scopeMock.OutboxSessionChangedError());
    expect(await acknowledgePolicy(POL, ORG, body, deps)).toEqual({ kind: 'not_sent', why: 'session_changed' });
  });

  it('refusals, by status, reason and refusal word', () => {
    expect(acknowledgeFailure(err(401))).toEqual({ kind: 'signed_out' });
    expect(acknowledgeFailure(err(400, undefined))).toEqual({ kind: 'refused', why: 'bad_request' });
    expect(acknowledgeFailure(err(403, { reason: 'aal2_required' }))).toEqual({ kind: 'step_up' });
    expect(acknowledgeFailure(err(403, { reason: 'mfa_required' }))).toEqual({ kind: 'refused', why: 'authenticator' });
    expect(acknowledgeFailure(err(403, { reason: 'policy_act_as_read_only' }))).toEqual({
      kind: 'refused',
      why: 'act_as_read_only',
    });
    expect(acknowledgeFailure(err(404, { reason: 'policy_not_allowed' }))).toEqual({ kind: 'refused', why: 'not_allowed' });
    expect(acknowledgeFailure(err(409, { refusal: 'policy_text_changed', reload: true }))).toEqual({
      kind: 'reload',
      refusal: 'policy_text_changed',
    });
    expect(acknowledgeFailure(err(409, { refusal: 'policy_version_not_current', reload: true }))).toEqual({
      kind: 'reload',
      refusal: 'policy_version_not_current',
    });
    expect(acknowledgeFailure(err(409, { refusal: 'policy_retired' }))).toEqual({ kind: 'refused', why: 'retired' });
    expect(acknowledgeFailure(err(409, { refusal: 'policy_not_published' }))).toEqual({
      kind: 'refused',
      why: 'not_published',
    });
    expect(acknowledgeFailure(err(409, { reason: 'cannot_show_all' }))).toEqual({ kind: 'refused', why: 'cannot_show_all' });
    expect(acknowledgeFailure(err(409, { reason: 'busy', retryable: true }))).toEqual({ kind: 'retry', why: 'busy' });
    expect(acknowledgeFailure(err(409, { reason: 'could_not_check', retryable: true }))).toEqual({
      kind: 'retry',
      why: 'could_not_check',
    });
    expect(acknowledgeFailure(err(429))).toEqual({ kind: 'retry', why: 'rate_limited' });
    expect(acknowledgeFailure(err(503))).toEqual({ kind: 'retry', why: 'could_not_check' });
  });

  // A 500 can come after the database took the acknowledgement. Mutation
  // caught: a 500 said as "nothing was saved" (retry).
  it('a server failure other than 503 may have saved: said as an answer that did not arrive', () => {
    expect(acknowledgeFailure(err(500))).toEqual({ kind: 'answer_lost' });
    expect(acknowledgeFailure(err(502))).toEqual({ kind: 'answer_lost' });
  });
});
