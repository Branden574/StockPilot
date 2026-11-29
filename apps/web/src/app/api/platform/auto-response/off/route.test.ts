// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_OFF_DEADLINE_MS,
  AUTO_RESPONSE_OFF_HEADER,
  AUTO_RESPONSE_WORDS,
} from '@stockpilot/core';

/**
 * POST /api/platform/auto-response/off: "Turn all automatic response off" on
 * its own route (review M1). Pinned: a page of this origin with the header
 * only; the session's own account, owing no authenticator code; the console's
 * own rule and the verified platform admin (no fresh code); then ONE call of
 * the setter's safe direction. And the press never waits without a limit:
 * whichever step does not answer, the answer is the runbook's words by the
 * deadline.
 */

type Answer = { data: unknown; error: unknown };

const W = AUTO_RESPONSE_WORDS;
const USER = '0a000000-0000-4000-8000-000000000001';
const OTHER = '0a000000-0000-4000-8000-000000000002';

const never = <T>() => new Promise<T>(() => undefined);

const h = vi.hoisted(() => ({
  createClient: vi.fn(),
  getUser: vi.fn(),
  owes: vi.fn(),
  consoleRead: vi.fn(),
  platformAdmin: vi.fn(),
  rpc: vi.fn<(name: string, args: unknown) => Promise<Answer>>(),
  createAdminClient: vi.fn(),
  reportError: vi.fn(async (_e: unknown, _c: unknown) => undefined),
}));

vi.mock('@/lib/supabase/server', () => ({ createClient: () => h.createClient() }));
vi.mock('@/lib/auth/api-context', () => ({
  cookieSessionOwesStepUp: (...a: unknown[]) => h.owes(...a),
}));
vi.mock('@/lib/auth/platform-admin', () => ({
  checkPlatformConsoleRead: () => h.consoleRead(),
  checkPlatformAdmin: (o: unknown) => h.platformAdmin(o),
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => h.createAdminClient() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));

import { POST } from './route';

function request(headers: Record<string, string> = {}): Request {
  return new Request('https://app.example.test/api/platform/auto-response/off', {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin', [AUTO_RESPONSE_OFF_HEADER]: '1', ...headers },
  });
}

beforeEach(() => {
  vi.useRealTimers();
  h.getUser.mockReset();
  h.getUser.mockResolvedValue({ data: { user: { id: USER, factors: [] } }, error: null });
  h.createClient.mockReset();
  h.createClient.mockImplementation(async () => ({ auth: { getUser: () => h.getUser() } }));
  h.owes.mockReset();
  h.owes.mockResolvedValue(false);
  h.consoleRead.mockReset();
  h.consoleRead.mockResolvedValue({ ok: true });
  h.platformAdmin.mockReset();
  h.platformAdmin.mockResolvedValue({
    ok: true,
    session: { userId: USER },
    verifiedUserId: USER,
    verifiedEmail: 'admin@example.test',
  });
  h.rpc.mockReset();
  h.rpc.mockResolvedValue({ data: { changed: true, refused: null }, error: null });
  h.createAdminClient.mockReset();
  h.createAdminClient.mockImplementation(() => ({
    rpc: (name: string, args: unknown) => ({ abortSignal: () => h.rpc(name, args) }),
  }));
  h.reportError.mockClear();
});

afterEach(() => vi.useRealTimers());

async function body(res: Response) {
  return (await res.json()) as Record<string, unknown>;
}

describe('who it answers', () => {
  it('refuses a request without the header, or from another site, and reads nothing', async () => {
    for (const req of [
      request({ [AUTO_RESPONSE_OFF_HEADER]: '' }),
      request({ 'sec-fetch-site': 'cross-site' }),
      new Request('https://app.example.test/api/platform/auto-response/off', { method: 'POST' }),
    ]) {
      const res = await POST(req);
      expect(res.status).toBe(403);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    expect(h.createClient).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('a signed-out session, or one that owes its code, is refused in words that say what to do', async () => {
    h.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect(await body(await POST(request()))).toEqual({
      ok: false,
      reason: 'refused',
      message: W.offRefused,
    });
    h.owes.mockResolvedValueOnce(true);
    expect(await body(await POST(request()))).toMatchObject({ reason: 'refused' });
    expect(h.consoleRead).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("refuses when the console's own rule or the platform-admin check says no", async () => {
    h.consoleRead.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    expect(await body(await POST(request()))).toMatchObject({ reason: 'refused' });
    h.platformAdmin.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    expect(await body(await POST(request()))).toMatchObject({ reason: 'refused' });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('asks for no fresh code (one tap)', async () => {
    await POST(request());
    expect(h.platformAdmin).toHaveBeenCalledWith({});
  });

  it("refuses when the verified id is not the session id, or not the route's", async () => {
    h.platformAdmin.mockResolvedValueOnce({
      ok: true,
      session: { userId: OTHER },
      verifiedUserId: USER,
      verifiedEmail: 'admin@example.test',
    });
    expect(await body(await POST(request()))).toMatchObject({ reason: 'refused' });
    h.getUser.mockResolvedValueOnce({ data: { user: { id: OTHER } }, error: null });
    expect(await body(await POST(request()))).toMatchObject({ reason: 'refused' });
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe('the press', () => {
  it("is one call of the setter's safe direction, as the verified admin", async () => {
    const res = await POST(request());
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await body(res)).toEqual({ ok: true, changed: true, message: W.turnAllOffDone });
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(h.rpc).toHaveBeenCalledWith('platform_auto_response_set', {
      p_actor_user_id: USER,
      p_name: 'all_off',
      p_kind: null,
      p_value: true,
      p_expected: null,
      p_step_up_at: null,
      p_review_ref: null,
      p_signature: null,
      p_change_id: null,
      p_changed_at: null,
    });
  });

  it('says so when it was already off', async () => {
    h.rpc.mockResolvedValueOnce({ data: { changed: false, refused: 'unchanged' }, error: null });
    expect(await body(await POST(request()))).toEqual({
      ok: true,
      changed: false,
      message: W.turnAllOffAlready,
    });
  });

  it("a database error, an answer it cannot read or a refusal is the runbook's words", async () => {
    for (const answer of [
      { data: null, error: { code: 'XX000' } },
      { data: { nonsense: true }, error: null },
      { data: { changed: false, refused: 'not_allowed' }, error: null },
    ]) {
      h.rpc.mockResolvedValueOnce(answer);
      expect(await body(await POST(request()))).toEqual({
        ok: false,
        reason: 'failed',
        message: W.failedOff,
      });
    }
    h.createAdminClient.mockImplementationOnce(() => {
      throw new Error('not configured');
    });
    expect(await body(await POST(request()))).toMatchObject({ reason: 'failed' });
  });
});

describe('the press never waits without a limit', () => {
  const steps: Array<[string, () => void]> = [
    ['the cookie client', () => h.createClient.mockImplementation(() => never())],
    ['the session read', () => h.getUser.mockImplementation(() => never())],
    ['the authenticator check', () => h.owes.mockImplementation(() => never())],
    ["the console's own rule", () => h.consoleRead.mockImplementation(() => never())],
    ['the platform-admin check', () => h.platformAdmin.mockImplementation(() => never())],
    ['the setter', () => h.rpc.mockImplementation(() => never())],
    [
      'a report of a failure',
      () => {
        h.rpc.mockResolvedValue({ data: null, error: { code: 'XX000' } });
        h.reportError.mockImplementation(() => never());
      },
    ],
  ];

  it.each(steps)("%s hanging: the runbook's words by the deadline", async (_step, hang) => {
    vi.useFakeTimers();
    hang();
    let settled = false;
    const pending = POST(request()).then((res) => {
      settled = true;
      return res;
    });
    await vi.advanceTimersByTimeAsync(AUTO_RESPONSE_OFF_DEADLINE_MS);
    expect(settled).toBe(true);
    expect(await body(await pending)).toEqual({
      ok: false,
      reason: 'failed',
      message: W.failedOff,
    });
    h.reportError.mockImplementation(async () => undefined);
  });

  it('a slow gate leaves the setter only the time that is left', async () => {
    vi.useFakeTimers();
    // Each gate step answers just inside its own limit.
    const slow = <T>(value: T) =>
      new Promise<T>((resolve) => setTimeout(() => resolve(value), 2_400));
    h.consoleRead.mockImplementation(() => slow({ ok: true }));
    h.platformAdmin.mockImplementation(() =>
      slow({
        ok: true,
        session: { userId: USER },
        verifiedUserId: USER,
        verifiedEmail: 'a@example.test',
      }),
    );
    h.rpc.mockImplementation(() => never());
    let settled = false;
    const pending = POST(request()).then((res) => {
      settled = true;
      return res;
    });
    await vi.advanceTimersByTimeAsync(AUTO_RESPONSE_OFF_DEADLINE_MS);
    expect(settled).toBe(true);
    expect(await body(await pending)).toMatchObject({ reason: 'failed' });
  });
});
