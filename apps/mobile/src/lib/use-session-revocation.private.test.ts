import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The sign-out listener joins the person's own private channel
 * `user:<id>:sessions`, only after their token is on the socket, never joins a
 * channel anyone can join, and says once when the join fails. React, the
 * Supabase client and the native modules are faked as in
 * use-session-revocation.test.ts. The channel registry stands in for the
 * server: a message reaches a channel only when the topic AND the private flag
 * both match.
 */

const MINE = '5f0c9a1e-7b2d-4c3e-9f10-aa55bb66cc77';

type Msg = { payload: unknown };
const h = vi.hoisted(() => ({
  joined: [] as Array<{
    name: string;
    isPrivate: boolean;
    handler?: (m: Msg) => void;
    status?: (s: string) => void;
    joinedAfterAuth: boolean;
  }>,
  authDone: false,
  releaseAuth: undefined as undefined | (() => void),
  stopAuth: vi.fn(),
  removeChannel: vi.fn(),
  signOut: vi.fn(),
  alert: vi.fn(),
  getSession: vi.fn(),
  sentry: { captureMessage: vi.fn(), withScope: vi.fn() },
  cleanups: [] as Array<() => void>,
}));

vi.mock('react', () => ({
  useRef: (v: unknown) => ({ current: v }),
  useEffect: (fn: () => unknown) => {
    const cleanup = fn();
    if (typeof cleanup === 'function') h.cleanups.push(cleanup as () => void);
  },
}));
vi.mock('react-native', () => ({ Alert: { alert: (...a: unknown[]) => h.alert(...a) } }));
vi.mock('./sentry', () => ({ Sentry: h.sentry }));
vi.mock('./realtime-auth', () => ({
  startRealtimeAuthSync: () =>
    new Promise<() => void>((resolve) => {
      h.releaseAuth = () => {
        h.authDone = true;
        resolve(h.stopAuth);
      };
    }),
}));
vi.mock('./session-check', () => ({ checkThisSession: async () => 'gone' }));
vi.mock('./supabase', () => ({
  supabase: {
    auth: { getSession: () => h.getSession(), signOut: (o: unknown) => h.signOut(o) },
    channel: (name: string, opts?: { config?: { private?: boolean } }) => {
      const rec: (typeof h.joined)[number] = {
        name,
        isPrivate: opts?.config?.private === true,
        joinedAfterAuth: h.authDone,
      };
      h.joined.push(rec);
      const ch = {
        on: (_t: string, _f: unknown, cb: (m: Msg) => void) => {
          rec.handler = cb;
          return ch;
        },
        subscribe: (cb?: (s: string) => void) => {
          rec.status = cb;
          return ch;
        },
      };
      return ch;
    },
    removeChannel: h.removeChannel,
  },
  readDeviceSessionTokens: async () => {
    const res = (await h.getSession()) as { data?: { session?: { access_token?: string } | null } };
    const token = res?.data?.session?.access_token;
    return token ? { userId: 'u1', accessToken: token, refreshToken: 'r' } : null;
  },
}));
vi.mock('./push-unbind', () => ({
  REVOKED_UNBIND_TIMEOUT_MS: 3_000,
  deviceSignOutSteps: () => ({
    beforeSessionEnds: async () => undefined,
    afterSessionEnd: async () => undefined,
    release: () => undefined,
  }),
  clearDeliveredNotifications: async () => undefined,
}));

import { forgetNotedJoins } from './private-channel-join';
import { useSessionRevocation as subscribeToRevocations } from './use-session-revocation';

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
const TOKEN = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ session_id: MINE, sub: 'u1' })}.sig`;
const tick = () => new Promise((r) => setTimeout(r, 0));

async function mount(releaseAuth = true) {
  const onSignedOut = vi.fn();
  const onTargeted = vi.fn(async () => false);
  subscribeToRevocations('u1', onSignedOut, { onTargeted });
  await tick();
  if (releaseAuth) {
    h.releaseAuth?.();
    await tick();
  }
  return { onSignedOut, onTargeted };
}
/** What the server does: a message reaches only the channels of that exact topic and kind. */
function deliver(topic: string, isPrivate: boolean, payload: unknown) {
  for (const c of h.joined) if (c.name === topic && c.isPrivate === isPrivate) c.handler?.({ payload });
}

beforeEach(() => {
  h.joined.length = 0;
  h.cleanups.length = 0;
  h.authDone = false;
  h.releaseAuth = undefined;
  h.stopAuth.mockReset();
  h.removeChannel.mockReset();
  h.signOut.mockReset().mockResolvedValue({ error: null });
  h.alert.mockReset();
  h.getSession.mockReset().mockResolvedValue({ data: { session: { access_token: TOKEN } } });
  h.sentry.captureMessage.mockReset();
  h.sentry.withScope.mockReset().mockImplementation((fn: (s: unknown) => void) =>
    fn({ addEventProcessor: vi.fn() }),
  );
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  forgetNotedJoins();
});

describe('the private session channel', () => {
  it('joins user:<id>:sessions as a private channel, after the token is on the socket', async () => {
    await mount(false);
    expect(h.joined).toHaveLength(0);
    h.releaseAuth?.();
    await tick();
    expect(h.joined).toHaveLength(1);
    expect(h.joined[0]).toMatchObject({
      name: 'user:u1:sessions',
      isPrivate: true,
      joinedAfterAuth: true,
    });
  });

  it('never joins a channel anyone can join', async () => {
    await mount();
    expect(h.joined.every((c) => c.isPrivate)).toBe(true);
  });

  it('a private message naming this session signs the phone out, with the whole payload (reason included) handed to the gate', async () => {
    const { onSignedOut, onTargeted } = await mount();
    const payload = { keepId: null, reason: 'account_disabled' };
    deliver('user:u1:sessions', true, payload);
    await tick();
    expect(onTargeted).toHaveBeenCalledWith(payload);
    expect(h.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it('a message that does not name this session does nothing', async () => {
    const { onSignedOut } = await mount();
    deliver('user:u1:sessions', true, { sessionIds: ['11111111-2222-4333-8444-555555555555'] });
    await tick();
    expect(h.signOut).not.toHaveBeenCalled();
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('says once when the join fails, and never falls back to a public channel', async () => {
    await mount();
    const status = h.joined[0]!.status!;
    status('CHANNEL_ERROR');
    status('TIMED_OUT');
    status('CHANNEL_ERROR');
    expect(h.sentry.captureMessage).toHaveBeenCalledTimes(1);
    expect(h.joined).toHaveLength(1);
    expect(h.joined.every((c) => c.isPrivate)).toBe(true);
  });

  it('cleanup removes the channel and stops following the token', async () => {
    await mount();
    h.cleanups.forEach((c) => c());
    expect(h.removeChannel).toHaveBeenCalledTimes(1);
    expect(h.stopAuth).toHaveBeenCalledTimes(1);
  });

  it('cleanup before the token is on the socket joins nothing and stops the token sync', async () => {
    await mount(false);
    h.cleanups.forEach((c) => c());
    h.releaseAuth?.();
    await tick();
    expect(h.joined).toHaveLength(0);
    expect(h.stopAuth).toHaveBeenCalledTimes(1);
  });
});

describe('mixed versions: the server sends both copies, or only the private one', () => {
  it('both copies sent: this phone hears the private one only, one sign-out', async () => {
    const { onSignedOut } = await mount();
    deliver('user:u1:sessions', true, { keepId: null, reason: 'account_disabled' });
    deliver('user:u1:sessions', false, { keepId: null });
    await tick();
    expect(h.signOut).toHaveBeenCalledTimes(1);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it('only the private copy sent: the same sign-out', async () => {
    const { onSignedOut } = await mount();
    deliver('user:u1:sessions', true, { sessionIds: [MINE] });
    await tick();
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it('a copy on the public name reaches this phone nowhere', async () => {
    const { onSignedOut } = await mount();
    deliver('user:u1:sessions', false, { keepId: null });
    deliver('user:u1:sessions', false, { sessionIds: [MINE] });
    await tick();
    expect(h.signOut).not.toHaveBeenCalled();
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});
