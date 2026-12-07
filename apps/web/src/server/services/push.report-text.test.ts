import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The push service's reports carry no push token.
 *
 * WHAT WAS THERE: a refused request to Expo (`push.expo_http`) put Expo's
 * whole answer text into the report's message, and that text can quote the
 * request's push tokens. Error and ticket messages (`push.expo_response`,
 * `push.ticket`) were reported as Expo wrote them, and a ticket's message
 * names the token it is about.
 *
 * NOW: `push.expo_http` reports the HTTP status and Expo's short error code
 * only; the other two keep Expo's message with every push token in it
 * replaced. All data here is made up.
 */

const { reportError } = vi.hoisted(() => ({ reportError: vi.fn(async () => {}) }));

vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/server/services/lib/defer', () => ({ keepAlive: () => {} }));

const USER = '00000000-0000-4000-8000-00000000abcd';
const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const TOKEN_B = 'ExpoPushToken[bbbbbbbbbbbbbbbbbbbbbb]';

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: async () => ({
          data: [
            { id: 't1', token: TOKEN_A, platform: 'ios' },
            { id: 't2', token: TOKEN_B, platform: 'ios' },
          ],
          error: null,
        }),
      }),
      delete: () => ({ eq: () => ({ then: () => {} }) }),
    }),
  }),
}));

import { notifyUser } from './push';

const fetchMock = vi.fn();

beforeEach(() => {
  reportError.mockClear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function reports(): Array<{ message: string; ctx: Record<string, unknown> }> {
  return (reportError.mock.calls as unknown as Array<[Error, Record<string, unknown>]>).map(([e, ctx]) => ({
    message: e.message,
    ctx,
  }));
}

describe('push reports carry no push token', () => {
  it('a refused request: the status and Expo error code, never the answer text', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          errors: [
            {
              code: 'PUSH_TOO_MANY_EXPERIENCE_IDS',
              message: `Messages for more than one project: ${TOKEN_A}, ${TOKEN_B}`,
            },
          ],
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ),
    );

    expect(await notifyUser({ userId: USER, title: 'Hello' })).toBe(0);

    const all = reports();
    expect(all).toHaveLength(1);
    expect(all[0]!.message).toBe('Expo push 400');
    expect(all[0]!.ctx).toMatchObject({
      tag: 'push.expo_http',
      userIdHash: createHash('sha256').update(USER).digest('hex').slice(0, 16),
      extra: { count: 2, status: 400, code: 'PUSH_TOO_MANY_EXPERIENCE_IDS' },
    });
    const text = JSON.stringify(all);
    expect(text).not.toContain('aaaaaaaaaa');
    expect(text).not.toContain('bbbbbbbbbb');
    expect(text).not.toContain(USER);
  });

  it('a refused request whose answer is not JSON: code unknown, no text', async () => {
    fetchMock.mockResolvedValue(new Response(`upstream said ${TOKEN_A}`, { status: 502 }));

    await notifyUser({ userId: USER, title: 'Hello' });

    const all = reports();
    expect(all).toHaveLength(1);
    expect(all[0]!.message).toBe('Expo push 502');
    expect(all[0]!.ctx).toMatchObject({ tag: 'push.expo_http', extra: { status: 502, code: 'unknown' } });
    expect(JSON.stringify(all)).not.toContain('aaaaaaaaaa');
  });

  it('a code that is not a short upper-case code is not reported as one', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ errors: [{ code: TOKEN_A, message: 'x' }] }), { status: 400 }),
    );

    await notifyUser({ userId: USER, title: 'Hello' });

    expect(reports()[0]!.ctx).toMatchObject({ extra: { code: 'unknown' } });
    expect(JSON.stringify(reports())).not.toContain('aaaaaaaaaa');
  });

  it('error and ticket messages keep their words, with the push tokens replaced', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          errors: [{ code: 'INTERNAL_SERVER_ERROR', message: `Could not send to ${TOKEN_B}` }],
          data: [
            { status: 'ok', id: 'r1' },
            {
              status: 'error',
              message: `"${TOKEN_B}" could not be delivered just now`,
              details: { error: 'MessageRateExceeded' },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    expect(await notifyUser({ userId: USER, title: 'Hello' })).toBe(1);

    const all = reports();
    expect(all.map((r) => [r.ctx.tag, r.message])).toEqual([
      ['push.expo_response', 'Could not send to ExpoPushToken[redacted]'],
      ['push.ticket', '"ExpoPushToken[redacted]" could not be delivered just now'],
    ]);
    expect(JSON.stringify(all)).not.toContain('bbbbbbbbbb');
  });
});
