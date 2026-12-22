import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePermissionsRealtime } from './use-permissions-realtime';

/**
 * The permission listener joins the person's own private channel
 * `user:<id>:perms`, only after their token is on the socket, ignores a message
 * about another organization, never joins a channel anyone can join, and says
 * once when the join fails. React is replaced so a call is a mount; the
 * channel registry stands in for the server: a message reaches a channel only
 * when the topic AND the private flag both match (public and private
 * subscribers of one name are kept apart).
 */

const react = vi.hoisted(() => ({ cleanup: undefined as undefined | (() => void) }));
vi.mock('react', () => ({
  useEffect: (effect: () => undefined | (() => void)) => {
    react.cleanup = effect() ?? undefined;
  },
}));

type Msg = { payload?: unknown };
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
  fetchEffectivePermissions: vi.fn<() => Promise<void>>(),
  sentry: { captureMessage: vi.fn(), withScope: vi.fn() },
}));

vi.mock('./sentry', () => ({ Sentry: h.sentry }));
vi.mock('./use-effective-permissions', () => ({
  fetchEffectivePermissions: h.fetchEffectivePermissions,
}));
vi.mock('./realtime-auth', () => ({
  startRealtimeAuthSync: () =>
    new Promise<() => void>((resolve) => {
      h.releaseAuth = () => {
        h.authDone = true;
        resolve(h.stopAuth);
      };
    }),
}));
vi.mock('./supabase', () => ({
  supabase: {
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
}));

import { forgetNotedJoins } from './private-channel-join';

const ME = { organizationId: 'org-1', userId: 'user-1', role: 'staff' };
function useMounted(params = ME) {
  usePermissionsRealtime(params);
}
async function mount(params = ME) {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- React is replaced in this file: the hook is a plain call
  useMounted(params);
  await vi.advanceTimersByTimeAsync(0);
  h.releaseAuth?.();
  await vi.advanceTimersByTimeAsync(0);
}
/** What the server does: a message reaches only the channels of that exact topic and kind. */
function deliver(topic: string, isPrivate: boolean, payload: unknown) {
  for (const c of h.joined) if (c.name === topic && c.isPrivate === isPrivate) c.handler?.({ payload });
}

beforeEach(() => {
  h.joined.length = 0;
  h.authDone = false;
  h.releaseAuth = undefined;
  h.stopAuth.mockReset();
  h.removeChannel.mockReset();
  h.fetchEffectivePermissions.mockReset().mockResolvedValue(undefined);
  h.sentry.captureMessage.mockReset();
  h.sentry.withScope.mockReset().mockImplementation((fn: (s: unknown) => void) =>
    fn({ addEventProcessor: vi.fn() }),
  );
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  forgetNotedJoins();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  react.cleanup?.();
  react.cleanup = undefined;
  vi.useRealTimers();
});

describe('the private permission channel', () => {
  it('joins user:<id>:perms as a private channel, after the token is on the socket', async () => {
    useMounted(ME);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.joined).toHaveLength(0); // auth not done yet: no join
    h.releaseAuth?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.joined).toHaveLength(1);
    expect(h.joined[0]).toMatchObject({
      name: 'user:user-1:perms',
      isPrivate: true,
      joinedAfterAuth: true,
    });
  });

  it('never joins a channel anyone can join', async () => {
    await mount();
    expect(h.joined.every((c) => c.isPrivate)).toBe(true);
    expect(h.joined.some((c) => c.name.startsWith('perms:'))).toBe(false);
  });

  it('a message for this person refreshes the permissions', async () => {
    await mount();
    deliver('user:user-1:perms', true, {
      userId: 'user-1',
      permission: 'items.edit',
      granted: true,
      organizationId: 'org-1',
    });
    expect(h.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
  });

  it('a role-wide message for this role refreshes; another role does not', async () => {
    await mount();
    deliver('user:user-1:perms', true, { role: 'manager', organizationId: 'org-1' });
    expect(h.fetchEffectivePermissions).not.toHaveBeenCalled();
    deliver('user:user-1:perms', true, { role: 'staff', organizationId: 'org-1' });
    expect(h.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
  });

  it('a message that names another organization is ignored', async () => {
    await mount();
    deliver('user:user-1:perms', true, {
      userId: 'user-1',
      permission: 'items.edit',
      granted: false,
      organizationId: 'org-2',
    });
    deliver('user:user-1:perms', true, { role: 'staff', organizationId: 'org-2' });
    expect(h.fetchEffectivePermissions).not.toHaveBeenCalled();
  });

  it('a message without a usable payload does nothing and does not throw', async () => {
    await mount();
    expect(() => {
      deliver('user:user-1:perms', true, undefined);
      deliver('user:user-1:perms', true, null);
      deliver('user:user-1:perms', true, {});
      deliver('user:user-1:perms', true, { userId: 'someone-else' });
    }).not.toThrow();
    expect(h.fetchEffectivePermissions).not.toHaveBeenCalled();
  });

  it('keeps the refresh pacing on the private channel', async () => {
    await mount();
    for (let i = 0; i < 20; i++) {
      deliver('user:user-1:perms', true, { userId: 'user-1', organizationId: 'org-1' });
    }
    expect(h.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
  });

  it('says once when the join fails, and never falls back to a public channel', async () => {
    await mount();
    const status = h.joined[0]!.status!;
    status('CHANNEL_ERROR');
    status('CHANNEL_ERROR');
    status('TIMED_OUT');
    expect(h.sentry.captureMessage).toHaveBeenCalledTimes(1);
    expect(h.joined).toHaveLength(1);
    expect(h.joined.every((c) => c.isPrivate)).toBe(true);
  });

  it('a good join reports nothing', async () => {
    await mount();
    h.joined[0]!.status!('SUBSCRIBED');
    expect(h.sentry.captureMessage).not.toHaveBeenCalled();
  });

  it('cleanup removes the channel and stops following the token', async () => {
    await mount();
    react.cleanup?.();
    react.cleanup = undefined;
    expect(h.removeChannel).toHaveBeenCalledTimes(1);
    expect(h.stopAuth).toHaveBeenCalledTimes(1);
  });

  it('cleanup before the token is on the socket joins nothing and stops the token sync', async () => {
    useMounted(ME);
    await vi.advanceTimersByTimeAsync(0);
    react.cleanup?.();
    react.cleanup = undefined;
    h.releaseAuth?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.joined).toHaveLength(0);
    expect(h.stopAuth).toHaveBeenCalledTimes(1);
  });
});

describe('mixed versions: the server sends both copies, or only the private one', () => {
  const privateCopy = {
    userId: 'user-1',
    permission: 'items.edit',
    granted: true,
    organizationId: 'org-1',
  };
  const publicCopy = { userId: 'user-1' };

  it('both copies sent: this phone hears the private one only, one refresh', async () => {
    await mount();
    deliver('user:user-1:perms', true, privateCopy);
    deliver('perms:org-1', false, publicCopy);
    expect(h.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
  });

  it('only the private copy sent: the same refresh', async () => {
    await mount();
    deliver('user:user-1:perms', true, privateCopy);
    expect(h.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
  });

  it('a copy on a public channel reaches this phone nowhere', async () => {
    await mount();
    deliver('perms:org-1', false, publicCopy);
    deliver('user:user-1:perms', false, publicCopy);
    expect(h.fetchEffectivePermissions).not.toHaveBeenCalled();
  });
});
