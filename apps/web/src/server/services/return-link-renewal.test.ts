import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub } from '@/test/supabase-mock';

import { newLinkRequestAllowed, processNewLinkRequest } from './return-link-renewal';

/**
 * "Email me a new link" (docket S24). Made-up data only; no email is sent (the
 * mail provider is mocked). The loads this file proves:
 *   - nothing is asked of the database or the mailer for an unknown code;
 *   - the email goes to the address the ORDER holds and to no other, and only
 *     for an order that was handed over, with returns on and a requester who
 *     has not deleted the account;
 *   - the per-order count (3 a day) ends the request silently;
 *   - a live code is answered unchanged, a code that is no longer live is
 *     replaced; the audit row says which, and holds no code, address or name;
 *   - the three limiter keys hold a hash, never a code or an order id.
 */

const sendEmailMock = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({ ok: true })));
vi.mock('@/lib/email/resend', () => ({ sendEmail: sendEmailMock }));

const reportErrorMock = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
vi.mock('@/lib/error-reporter', () => ({ reportError: reportErrorMock }));

const checkRateLimit = vi.hoisted(() =>
  vi.fn(async (..._a: unknown[]) => ({ allowed: true, count: 1, resetAt: Date.now() + 3_600_000 })),
);
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit }));

const insertAuditRowReported = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => true));
vi.mock('./audit', () => ({ insertAuditRowReported }));

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const ORG_ID = '22222222-2222-4222-8222-222222222222';
const OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NEW = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const APP_URL = 'https://app.example.com';
const EMAIL = 'requester@example.com';

const ORDER = {
  id: ORDER_ID,
  organization_id: ORG_ID,
  status: 'completed',
  requester_email: EMAIL,
  requester_name: 'Reggie Requester',
  requester_user_id: null,
  requester_deleted_at: null,
  order_number: 103,
};

function stub(over: Record<string, unknown> = {}, order: Record<string, unknown> = {}) {
  return makeSupabaseStub({
    'rpc:order_id_for_any_return_token': { data: ORDER_ID, error: null },
    'rpc:order_return_link_renew': { data: NEW, error: null },
    'order_requests.select': { data: [{ ...ORDER, ...order }], error: null },
    'organization_modules.select': { data: [{ module_id: 'returns' }], error: null },
    'public_email_unsubscribes.select': { data: [], error: null },
    ...over,
  });
}
const run = (s: ReturnType<typeof makeSupabaseStub>) =>
  processNewLinkRequest(s.client as never, OLD, { appUrl: APP_URL });

beforeEach(() => {
  vi.clearAllMocks();
  checkRateLimit.mockImplementation(async () => ({ allowed: true, count: 1, resetAt: Date.now() + 3_600_000 }));
});

describe('processNewLinkRequest', () => {
  it('an unknown code asks nothing further: no limiter, no read, no renewal, no email, no audit row', async () => {
    const s = stub({ 'rpc:order_id_for_any_return_token': { data: null, error: null } });
    await run(s);
    expect(s.rpcCalls.map((c) => c.name)).toEqual(['order_id_for_any_return_token']);
    expect(s.fromCalls).toEqual([]);
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(insertAuditRowReported).not.toHaveBeenCalled();
  });

  it('a code that is no longer live: one new code, one email to the order\'s own address, one audit row', async () => {
    const s = stub();
    await run(s);
    expect(s.rpcCalls).toEqual([
      { name: 'order_id_for_any_return_token', args: { p_token: OLD } },
      { name: 'order_return_link_renew', args: { p_token: OLD } },
    ]);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    const mail = sendEmailMock.mock.calls[0]![0] as { to: string; html: string; text: string; subject: string };
    expect(mail.to).toBe(EMAIL);
    expect(mail.html).toContain(`${APP_URL}/returns/request/${NEW}`);
    expect(mail.text).toContain(`${APP_URL}/returns/request/${NEW}`);
    expect(`${mail.html}${mail.text}${mail.subject}`).not.toContain(OLD);
    expect(insertAuditRowReported).toHaveBeenCalledTimes(1);
    const row = insertAuditRowReported.mock.calls[0]![0] as { event: string; organization_id: string; user_id: unknown; metadata: unknown };
    expect(row).toMatchObject({
      event: 'return.link_renewed',
      organization_id: ORG_ID,
      user_id: null,
      metadata: { entity_type: 'order', entity_id: ORDER_ID, replaced: true, emailed: true },
    });
    const dump = JSON.stringify(row);
    for (const secret of [OLD, NEW, EMAIL, 'Reggie']) expect(dump).not.toContain(secret);
  });

  it('a live code is answered unchanged and emailed: replaced is false', async () => {
    const s = stub({ 'rpc:order_return_link_renew': { data: OLD, error: null } });
    await run(s);
    expect((sendEmailMock.mock.calls[0]![0] as { html: string }).html).toContain(`/returns/request/${OLD}`);
    expect(insertAuditRowReported.mock.calls[0]![0]).toMatchObject({ metadata: { replaced: false, emailed: true } });
  });

  it('counts the order\'s own requests: 3 a day under a hash of its id, fail-closed; over the count ends silently', async () => {
    const hashed = createHash('sha256').update(ORDER_ID).digest('hex');
    await run(stub());
    expect(checkRateLimit).toHaveBeenCalledWith(`public-return-link:order:${hashed}`, 3, 86_400_000, 'closed');
    vi.clearAllMocks();
    checkRateLimit.mockImplementation(async () => ({ allowed: false, count: 4, resetAt: Date.now() + 1000 }));
    const s = stub();
    await run(s);
    expect(s.rpcCalls.map((c) => c.name)).toEqual(['order_id_for_any_return_token']);
    expect(s.fromCalls).toEqual([]);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(insertAuditRowReported).not.toHaveBeenCalled();
  });

  it.each([
    ['the requester deleted the account', { requester_deleted_at: '2026-11-01T00:00:00Z' }],
    ['the order holds no address', { requester_email: null }],
    ['the order was not handed over', { status: 'approved' }],
  ])('%s: no new code and no email', async (_why, order) => {
    const s = stub({}, order);
    await run(s);
    expect(s.rpcCalls.map((c) => c.name)).toEqual(['order_id_for_any_return_token']);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(insertAuditRowReported).not.toHaveBeenCalled();
  });

  it('returns switched off for the organization: no new code and no email', async () => {
    const s = stub({ 'organization_modules.select': { data: [], error: null } });
    await run(s);
    expect(s.rpcCalls.map((c) => c.name)).toEqual(['order_id_for_any_return_token']);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('a recorded public opt-out gets no email (and the row says so)', async () => {
    const s = stub({ 'public_email_unsubscribes.select': { data: [{ email: EMAIL }], error: null } });
    await run(s);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(insertAuditRowReported.mock.calls[0]![0]).toMatchObject({ metadata: { emailed: false } });
  });

  it('a mailer that throws resolves; nothing is rethrown, and the report holds no code or address', async () => {
    sendEmailMock.mockRejectedValueOnce(new Error(`provider said no to ${EMAIL}`));
    await expect(run(stub())).resolves.toBeUndefined();
    expect(insertAuditRowReported.mock.calls[0]![0]).toMatchObject({ metadata: { emailed: false } });
    for (const call of reportErrorMock.mock.calls) {
      expect(JSON.stringify(call[1])).not.toContain(OLD);
      expect(JSON.stringify(call[1])).not.toContain(NEW);
    }
  });

  it('a lookup that throws resolves', async () => {
    const s = stub({ 'rpc:order_id_for_any_return_token': () => { throw new Error('down'); } });
    await expect(run(s)).resolves.toBeUndefined();
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it('a renewal that fails sends nothing', async () => {
    const s = stub({ 'rpc:order_return_link_renew': { data: null, error: { message: 'down' } } });
    await run(s);
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(insertAuditRowReported).not.toHaveBeenCalled();
  });
});

describe('newLinkRequestAllowed', () => {
  it('counts the address (5 an hour) and the code (3 an hour, under its sha256), fail-closed; no raw code in a key', async () => {
    const hashed = createHash('sha256').update(OLD).digest('hex');
    await expect(newLinkRequestAllowed(OLD.toUpperCase(), '203.0.113.7')).resolves.toEqual({ allowed: true });
    expect(checkRateLimit).toHaveBeenCalledWith('public-return-link:ip:203.0.113.7', 5, 3_600_000, 'closed');
    expect(checkRateLimit).toHaveBeenCalledWith(`public-return-link:token:${hashed}`, 3, 3_600_000, 'closed');
    for (const call of checkRateLimit.mock.calls) expect(String(call[0])).not.toContain(OLD);
  });

  it('a refusal carries the seconds to wait (at least 1)', async () => {
    checkRateLimit.mockImplementationOnce(async () => ({ allowed: false, count: 6, resetAt: Date.now() + 120_000 }));
    const out = await newLinkRequestAllowed(OLD, '203.0.113.7');
    expect(out.allowed).toBe(false);
    expect((out as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThanOrEqual(119);
  });
});
