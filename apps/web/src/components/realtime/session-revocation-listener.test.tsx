// Re-pinned by feat/private-realtime-channels-web: the listener joins a private channel after the token is on the socket.
/**
 * "Sign out this device" must sign a web tab out LIVE.
 *
 * The listener matches a "revoked" broadcast against the session_id claim of
 * this tab's own access token. It used to decode that claim with
 * Buffer.from(seg, 'base64url'), which Node supports but the client bundle's
 * `buffer` polyfill (next/dist/compiled/buffer) does not: isEncoding() has no
 * 'base64url', so it threw, the id stayed null and no broadcast ever matched.
 * The realtime socket kept streaming to the revoked tab until token expiry.
 *
 * The rendered tests install that same polyfill as the global Buffer, so they
 * run against what the browser actually has, not against Node's Buffer.
 */
import { render, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  interruptedRunKeys,
  seedInterruptedRuns,
  UNRELATED_KEY,
} from '@/test/interrupted-run-fixtures';

import { decodeBase64UrlUtf8, sessionIdFromAccessToken } from './session-id-from-token';

const MY_SESSION = '5f0c9a1e-7b2d-4c3e-9f10-aa55bb66cc77';
// The name is chosen so the encoded payload contains BOTH URL-safe characters
// ('-' and '_') and needs padding that the JWT form leaves off.
const PAYLOAD = { session_id: MY_SESSION, name: 'þÿûé' };

function b64url(value: unknown): string {
  // Test-side encoding only (Node); the code under test never uses Buffer.
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
const PAYLOAD_SEGMENT = b64url(PAYLOAD);
const FAKE_JWT = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${PAYLOAD_SEGMENT}.signature`;

describe('decodeBase64UrlUtf8', () => {
  it('the fixture really exercises the URL-safe alphabet and missing padding', () => {
    expect(PAYLOAD_SEGMENT).toContain('-');
    expect(PAYLOAD_SEGMENT).toContain('_');
    expect(PAYLOAD_SEGMENT.length % 4).not.toBe(0);
    expect(PAYLOAD_SEGMENT).not.toContain('=');
  });

  it("decodes a base64url segment with '-', '_' and no padding, as UTF-8", () => {
    expect(JSON.parse(decodeBase64UrlUtf8(PAYLOAD_SEGMENT))).toEqual(PAYLOAD);
  });

  it('reads the session_id claim from a token', () => {
    expect(sessionIdFromAccessToken(FAKE_JWT)).toBe(MY_SESSION);
  });

  it('returns null for anything it cannot read', () => {
    expect(sessionIdFromAccessToken(undefined)).toBeNull();
    expect(sessionIdFromAccessToken('')).toBeNull();
    expect(sessionIdFromAccessToken('only-one-part')).toBeNull();
    expect(sessionIdFromAccessToken('a.!!!notbase64!!!.c')).toBeNull();
    expect(sessionIdFromAccessToken(`a.${b64url({ sub: 'u1' })}.c`)).toBeNull();
    expect(sessionIdFromAccessToken(`a.${b64url({ session_id: 42 })}.c`)).toBeNull();
  });
});

const h = vi.hoisted(() => ({
  replace: vi.fn(),
  signOut: vi.fn(async (_opts?: unknown) => ({ error: null })),
  getSession: vi.fn(),
  // GoTrue's answer about THIS session when a message arrives. A real
  // revocation deletes the session first, so getUser fails.
  getUser: vi.fn(),
  handlers: [] as Array<(msg: { payload: unknown }) => void>,
  channelName: vi.fn(),
  order: [] as string[],
  setAuth: vi.fn(async (_token: string) => {}),
  unsubscribeAuth: vi.fn(),
  removeChannel: vi.fn(),
  status: vi.fn(),
  forgetTourState: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('next/navigation', () => {
  const router = { replace: h.replace, push: vi.fn(), refresh: vi.fn() };
  return { useRouter: () => router };
});

vi.mock('sonner', () => ({ toast: { message: h.toast } }));

vi.mock('@/lib/onboarding/tour-state-cache', () => ({
  forgetTourState: h.forgetTourState,
}));

vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    auth: {
      getSession: h.getSession,
      getUser: h.getUser,
      signOut: h.signOut,
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: h.unsubscribeAuth } } }),
    },
    realtime: {
      setAuth: async (token: string) => {
        h.order.push('setAuth');
        await h.setAuth(token);
      },
    },
    channel: (name: string, opts?: unknown) => {
      h.order.push('channel');
      h.channelName(name, opts);
      const ch: Record<string, unknown> = {
        on: (_type: string, _filter: unknown, cb: (msg: { payload: unknown }) => void) => {
          h.handlers.push(cb);
          return ch;
        },
        subscribe: (cb?: (status: string) => void) => h.status(cb),
      };
      return ch;
    },
    removeChannel: h.removeChannel,
  }),
}));

import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js';

import { forgetNotedJoins } from '@/lib/realtime/private-join';

import { SessionRevocationListener } from './session-revocation-listener';

const nodeBuffer = globalThis.Buffer;

describe('SessionRevocationListener (browser Buffer polyfill installed)', () => {
  beforeAll(async () => {
    // What the client bundle actually gets for `Buffer`. Next ships no type
    // declarations for its compiled polyfill; the shape is asserted below.
    // @ts-expect-error -- untyped module, cast on the next line
    const polyfill = (await import('next/dist/compiled/buffer/index.js')) as unknown as {
      Buffer: typeof Buffer;
    };
    expect(polyfill.Buffer.isEncoding('base64url')).toBe(false);
    globalThis.Buffer = polyfill.Buffer;
  });

  afterAll(() => {
    globalThis.Buffer = nodeBuffer;
  });

  beforeEach(() => {
    h.replace.mockClear();
    h.signOut.mockClear();
    h.forgetTourState.mockClear();
    h.toast.mockClear();
    h.channelName.mockClear();
    h.order.length = 0;
    h.setAuth.mockClear();
    h.unsubscribeAuth.mockClear();
    h.removeChannel.mockClear();
    h.status.mockReset();
    forgetNotedJoins();
    h.handlers.length = 0;
    h.getSession.mockResolvedValue({ data: { session: { access_token: FAKE_JWT } } });
    // Default: the session really was revoked (GoTrue no longer knows it).
    h.getUser.mockReset();
    h.getUser.mockResolvedValue({
      data: { user: null },
      error: new AuthApiError('Session from session_id claim in JWT does not exist', 403, 'session_not_found'),
    });
  });

  async function mount() {
    render(<SessionRevocationListener userId="user-1" />);
    await waitFor(() => expect(h.handlers).toHaveLength(1));
    expect(h.channelName).toHaveBeenCalledWith('user:user-1:sessions', { config: { private: true } });
    return h.handlers[0]!;
  }

  it('a broadcast naming this session signs this tab out locally and goes to /signin', async () => {
    const onRevoked = await mount();

    onRevoked({ payload: { sessionIds: ['someone-else', MY_SESSION] } });

    await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/signin'));
    expect(h.signOut).toHaveBeenCalledTimes(1);
    expect(h.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(h.forgetTourState).toHaveBeenCalledTimes(1);
  });

  it('"sign out everywhere else" (keepId is another session) signs this tab out', async () => {
    const onRevoked = await mount();

    onRevoked({ payload: { keepId: 'the-device-that-asked' } });

    await waitFor(() => expect(h.signOut).toHaveBeenCalledWith({ scope: 'local' }));
  });

  it('a FORGED message (the session is still live at GoTrue) signs nothing out', async () => {
    // The channel is public: anyone with the anon key and this user's id can
    // send one. Before signing out, the tab asks GoTrue; a session it still
    // accepts means the message is not a real revocation.
    h.getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null });
    const onRevoked = await mount();

    onRevoked({ payload: { sessionIds: [MY_SESSION] } });
    onRevoked({ payload: { keepId: 'someone-else' } });
    await waitFor(() => expect(h.getUser).toHaveBeenCalledTimes(2));
    await Promise.resolve();

    expect(h.signOut).not.toHaveBeenCalled();
    expect(h.replace).not.toHaveBeenCalled();
    expect(h.forgetTourState).not.toHaveBeenCalled();
  });

  it('a check that could not be made (network) signs nothing out; token expiry still applies', async () => {
    h.getUser.mockResolvedValue({
      data: { user: null },
      error: new AuthRetryableFetchError('Failed to fetch', 0),
    });
    const onRevoked = await mount();

    onRevoked({ payload: { sessionIds: [MY_SESSION] } });
    await waitFor(() => expect(h.getUser).toHaveBeenCalledTimes(1));
    await Promise.resolve();

    expect(h.signOut).not.toHaveBeenCalled();
  });

  it('a tab whose own session id is unknown ignores a keepId message', async () => {
    h.getSession.mockResolvedValue({ data: { session: { access_token: 'not-a-jwt' } } });
    const onRevoked = await mount();

    onRevoked({ payload: { keepId: 'x' } });
    await Promise.resolve();
    await Promise.resolve();

    expect(h.getUser).not.toHaveBeenCalled();
    expect(h.signOut).not.toHaveBeenCalled();
  });

  // S5 (integrator decision 2026-11-01): "Sign out all other devices", Change
  // password and the phone's sign-out (POST /api/v1/auth/signed-out) now name
  // the sessions they ended instead of the one they kept (`keepId` put a live
  // session id on this public channel). The listener needed no change: these
  // pass against it as it was before S5.
  describe('the payload the session-ending paths now send: { sessionIds: the ended sessions }', () => {
    const KEPT = '0a0b0c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d';
    const ENDED = 'f0e0d0c0-b0a0-4090-8080-706050403020';
    // Encoded while the describe is collected, before beforeAll swaps in the
    // browser polyfill (which has no 'base64url').
    const KEPT_JWT = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ session_id: KEPT })}.signature`;

    it('a tab whose session was ended (named) signs out', async () => {
      const onRevoked = await mount();
      onRevoked({ payload: { sessionIds: [ENDED, MY_SESSION] } });
      await waitFor(() => expect(h.signOut).toHaveBeenCalledWith({ scope: 'local' }));
      await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/signin'));
    });

    it('the tab that made the change (its session is the kept one, never named) stays signed in, and GoTrue is not even asked', async () => {
      h.getSession.mockResolvedValue({ data: { session: { access_token: KEPT_JWT } } });
      const onRevoked = await mount();
      onRevoked({ payload: { sessionIds: [ENDED, MY_SESSION] } });
      await Promise.resolve();
      await Promise.resolve();
      expect(h.getUser).not.toHaveBeenCalled();
      expect(h.signOut).not.toHaveBeenCalled();
      expect(h.replace).not.toHaveBeenCalled();

      // Control: this tab did read KEPT as its own session (the pass above is
      // not a tab that knows no session): named, it signs out.
      onRevoked({ payload: { sessionIds: [KEPT] } });
      await waitFor(() => expect(h.signOut).toHaveBeenCalledWith({ scope: 'local' }));
    });
  });

  it('a broadcast about other sessions leaves this tab signed in', async () => {
    const onRevoked = await mount();

    onRevoked({ payload: { sessionIds: ['someone-else'] } });
    onRevoked({ payload: { keepId: MY_SESSION } });
    onRevoked({ payload: {} });
    await Promise.resolve();
    await Promise.resolve();

    expect(h.signOut).not.toHaveBeenCalled();
    expect(h.replace).not.toHaveBeenCalled();
  });

  // A revoke ends the session on purpose (the account did it on another device
  // or tab, or an admin did), so what an interrupted run kept in this tab
  // (lib/interrupted-run) goes before the local sign-out.
  describe('what an interrupted run kept in this tab', () => {
    afterEach(() => sessionStorage.clear());

    it('a confirmed revocation removes every record before it signs this tab out', async () => {
      sessionStorage.clear();
      seedInterruptedRuns();
      let keysAtSignOut: string[] | null = null;
      h.signOut.mockImplementationOnce(async () => {
        keysAtSignOut = interruptedRunKeys();
        return { error: null };
      });
      const onRevoked = await mount();

      onRevoked({ payload: { keepId: null } });

      await waitFor(() => expect(h.signOut).toHaveBeenCalledTimes(1));
      expect(keysAtSignOut).toEqual([]);
      expect(sessionStorage.getItem(UNRELATED_KEY)).toBe('kept');
      await waitFor(() => expect(h.replace).toHaveBeenCalledWith('/signin'));
    });

    it('a forged or unconfirmed message removes nothing', async () => {
      sessionStorage.clear();
      seedInterruptedRuns();
      // The session is still live at GoTrue, then the check cannot be made.
      h.getUser
        .mockResolvedValueOnce({ data: { user: { id: 'user-1' } }, error: null })
        .mockResolvedValueOnce({
          data: { user: null },
          error: new AuthRetryableFetchError('Failed to fetch', 0),
        });
      const onRevoked = await mount();

      onRevoked({ payload: { sessionIds: [MY_SESSION] } });
      onRevoked({ payload: { keepId: 'someone-else' } });
      await waitFor(() => expect(h.getUser).toHaveBeenCalledTimes(2));
      await Promise.resolve();

      expect(h.signOut).not.toHaveBeenCalled();
      expect(interruptedRunKeys()).toHaveLength(2);
    });
  });
  describe('the channel is private and joined with this person\'s token', () => {
    it('puts the token on the socket before it opens the channel, and only opens the private one', async () => {
      await mount();
      expect(h.order.indexOf('setAuth')).toBeGreaterThanOrEqual(0);
      expect(h.order.indexOf('setAuth')).toBeLessThan(h.order.indexOf('channel'));
      expect(h.channelName.mock.calls.every((c) => (c[1] as { config?: { private?: boolean } })?.config?.private === true)).toBe(true);
    });

    it('leaving the page stops the token sync and removes the channel', async () => {
      const { unmount } = render(<SessionRevocationListener userId="user-1" />);
      await waitFor(() => expect(h.handlers).toHaveLength(1));
      unmount();
      expect(h.unsubscribeAuth).toHaveBeenCalledTimes(1);
      expect(h.removeChannel).toHaveBeenCalledTimes(1);
    });

    it('leaving before the token is on the socket opens no channel and stops the token sync', async () => {
      let release: () => void = () => {};
      h.setAuth.mockImplementationOnce(() => new Promise<void>((r) => (release = r)));
      const { unmount } = render(<SessionRevocationListener userId="user-1" />);
      await waitFor(() => expect(h.order).toContain('setAuth'));
      unmount();
      release();
      await new Promise((r) => setTimeout(r, 20));
      expect(h.channelName).not.toHaveBeenCalled();
      expect(h.unsubscribeAuth).toHaveBeenCalledTimes(1);
    });

    it('a join that fails says so once, however often the socket retries, and never opens another channel', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      h.status.mockImplementation((cb?: (status: string) => void) => {
        cb?.('CHANNEL_ERROR');
        cb?.('CHANNEL_ERROR');
        cb?.('TIMED_OUT');
      });
      await mount();
      expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('[realtime]'))).toHaveLength(1);
      expect(h.channelName).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });
  });
});
