// @vitest-environment node
import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The phone's email change routes and the app's own record of the changes it
 * starts (docket S121, migration 0511).
 *
 *   GET  /api/v1/account/email         carries `startedHere` beside the fields
 *                                      the phone already reads;
 *   POST /api/v1/account/email/resend  answers 409 conflict, with the refusal
 *                                      sentence, for a change the app did not
 *                                      start, and mints and sends nothing;
 *   POST /api/v1/account/email/cancel  still cancels it.
 *
 * Real: the routes, their glue and the service. Faked: the context, the
 * service client (the record table, the profile, the auth server's account),
 * the limits, the password check and the emails.
 */

const state = vi.hoisted(() => ({
  ctx: null as Record<string, unknown> | null,
  pending: null as string | null,
  /** The address the record was written for (the table holds only its digest). */
  record: null as string | null,
  recordHash: null as string | null,
  recordAt: null as string | null,
}));
const digest = (a: string) => createHash('sha256').update(a.trim().toLowerCase()).digest('hex');

const checkRateLimit = vi.fn();
const sendEmail = vi.fn();
const generateLink = vi.fn();
const rpc = vi.fn();

vi.mock('@/lib/auth/api-context', () => ({
  withApiContext: vi.fn(async () => state.ctx),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimit(...a),
}));
vi.mock('@/lib/auth/verify-password', () => ({
  verifyPasswordSideChannel: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@/lib/email/resend', () => ({ sendEmail: (a: unknown) => sendEmail(a) }));
vi.mock('@/lib/email/es/families/security', () => {
  const rendered = () => ({ subject: 's', html: '<p>h</p>', text: 't', from: 'from@example.test' });
  return {
    renderEmailChangeCurrentEmail: rendered,
    renderEmailChangeNewEmail: rendered,
    renderEmailChangedNoticeEmail: rendered,
  };
});
vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_APP_URL: 'https://app.example.test',
    SUPABASE_SERVICE_ROLE_KEY: 'test-only-signing-input',
  },
}));
const insertAuditRowReported = vi.fn(async (_row: unknown) => true);
vi.mock('@/server/services/audit', () => ({
  insertAuditRowReported: (row: unknown) => insertAuditRowReported(row),
}));
vi.mock('@/server/services/auth-audit', () => ({
  resolveDefaultOrgAndRole: vi.fn(async () => ({ organizationId: null, role: null })),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () =>
          table === 'email_change_requests'
            ? {
                data:
                  state.recordHash || state.record
                    ? {
                        new_email_hash: state.recordHash ?? digest(state.record!),
                        requested_at: state.recordAt ?? new Date().toISOString(),
                        source: 'web',
                      }
                    : null,
                error: null,
              }
            : {
                data: {
                  email: 'person@example.test',
                  full_name: 'Example Person',
                  disabled_at: null,
                  deleted_at: null,
                },
                error: null,
              },
        upsert: async (p: { new_email_hash: string; requested_at: string }) => {
          state.recordHash = p.new_email_hash;
          state.recordAt = p.requested_at;
          return { error: null };
        },
        delete: () => ({
          eq: async () => {
            state.record = null;
            state.recordHash = null;
            state.recordAt = null;
            return { error: null };
          },
        }),
        update: () => ({ eq: async () => ({ error: null }) }),
      };
      return chain;
    },
    rpc: (...a: unknown[]) => rpc(...a),
    auth: {
      admin: {
        getUserById: async (id: string) => ({
          data: {
            user: {
              id,
              email: 'person@example.test',
              new_email: state.pending,
              email_change_sent_at: state.pending ? new Date().toISOString() : null,
            },
          },
          error: null,
        }),
        generateLink: (...a: unknown[]) => generateLink(...a),
      },
    },
  }),
}));

import { NextRequest } from 'next/server';

import { POST as cancelPOST } from './cancel/route';
import { GET as statusGET } from './route';
import { POST as resendPOST } from './resend/route';

const NOT_STARTED_HERE =
  'This email change was not started in StockPilot, so it cannot be sent again. Cancel it, or start a new change.';

function req(path: string, method: 'GET' | 'POST') {
  return new NextRequest(`https://app.example.test${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-only-token' },
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
}

const notStartedRows = () =>
  insertAuditRowReported.mock.calls
    .map((c) => c[0] as { event: string })
    .filter((r) => r.event === 'user.email.change_not_started_here');

beforeEach(() => {
  vi.clearAllMocks();
  state.ctx = {
    organizationId: 'aaaaaaaa-1111-4111-8111-111111111111',
    userId: '99999999-9999-4999-8999-999999999999',
    role: 'staff',
    supabase: {},
    enabledModules: new Set(),
    mfaRequired: false,
    mfaSatisfied: true,
    mfaEnrolled: false,
  };
  state.pending = 'elsewhere@example.test';
  state.record = null;
  state.recordHash = null;
  state.recordAt = null;
  checkRateLimit.mockResolvedValue({ allowed: true, remaining: 2, resetAt: Date.now() + 1 });
  sendEmail.mockResolvedValue({ ok: true, id: 'msg' });
  rpc.mockImplementation(async (name: string) =>
    name === 'cancel_pending_email_change'
      ? { data: true, error: null }
      : { data: false, error: null },
  );
  generateLink.mockImplementation(async () => ({
    data: { properties: { hashed_token: 'ef'.repeat(28), email_otp: '000000' } },
    error: null,
  }));
});

describe('GET /api/v1/account/email', () => {
  it('a change the app did not start: startedHere false beside the fields the phone reads, and one audit row from the phone', async () => {
    const res = await statusGET(req('/api/v1/account/email', 'GET'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      email: 'person@example.test',
      pendingEmail: 'elsewhere@example.test',
      expired: false,
      startedHere: false,
    });
    expect(typeof body.sentAt).toBe('string');
    expect(typeof body.expiresAt).toBe('string');
    expect(notStartedRows()).toHaveLength(1);
    expect(notStartedRows()[0]).toMatchObject({
      metadata: expect.objectContaining({ source: 'mobile' }),
    });
  });

  it('a change the app started: startedHere true, no audit row', async () => {
    state.record = 'elsewhere@example.test';
    const body = await (await statusGET(req('/api/v1/account/email', 'GET'))).json();
    expect(body.startedHere).toBe(true);
    expect(notStartedRows()).toEqual([]);
  });
});

describe('POST /api/v1/account/email/resend', () => {
  it('a change the app did not start: 409 conflict with the sentence, nothing minted or sent', async () => {
    const res = await resendPOST(req('/api/v1/account/email/resend', 'POST'));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'conflict', message: NOT_STARTED_HERE });
    expect(generateLink).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(notStartedRows()).toHaveLength(1);
  });

  it('a change the app started is re-sent', async () => {
    state.record = 'elsewhere@example.test';
    const res = await resendPOST(req('/api/v1/account/email/resend', 'POST'));
    expect(res.status).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });
});

describe('POST /api/v1/account/email/cancel', () => {
  it('cancels a change the app did not start', async () => {
    const res = await cancelPOST(req('/api/v1/account/email/cancel', 'POST'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cancelled: true });
    expect(rpc).toHaveBeenCalledWith('cancel_pending_email_change', {
      p_user_id: '99999999-9999-4999-8999-999999999999',
    });
  });
});
