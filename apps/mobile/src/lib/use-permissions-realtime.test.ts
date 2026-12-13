import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_REFRESH_WINDOW_MS, usePermissionsRealtime } from './use-permissions-realtime';

/**
 * The permission refresh the drawer makes on a matching message is paced: the
 * first message of a quiet period refreshes at once, and messages inside the
 * following window make exactly one more refresh when the window ends.
 * Sign-out and a workspace or role change stop the listener and any pending
 * refresh. React is replaced so a call is a mount; the channel and the fetch
 * are faked; time is faked.
 */

const react = vi.hoisted(() => ({
  cleanup: undefined as undefined | (() => void),
}));
vi.mock('react', () => ({
  useEffect: (effect: () => undefined | (() => void)) => {
    react.cleanup = effect() ?? undefined;
  },
}));

const mocks = vi.hoisted(() => ({
  fetchEffectivePermissions: vi.fn<() => Promise<void>>(),
  handler: undefined as undefined | ((msg: { payload?: unknown }) => void),
  removeChannel: vi.fn(),
  channel: vi.fn(),
  subscribe: vi.fn(),
}));
vi.mock('./use-effective-permissions', () => ({
  fetchEffectivePermissions: mocks.fetchEffectivePermissions,
}));
// Re-pinned by feat/private-realtime-channels-phone: the listener joins after the token sync (async), so tests flush it.
vi.mock('./sentry', () => ({ Sentry: {} }));
vi.mock('./realtime-auth', () => ({ startRealtimeAuthSync: async () => () => undefined }));
vi.mock('./supabase', () => ({
  supabase: { channel: mocks.channel, removeChannel: mocks.removeChannel },
}));

const ME = { organizationId: 'org-1', userId: 'user-1', role: 'staff' };

function useMounted(params = ME) {
  usePermissionsRealtime(params);
}
const settle = () => vi.advanceTimersByTimeAsync(0);
const send = (payload: unknown) => mocks.handler?.({ payload });

beforeEach(() => {
  vi.useFakeTimers();
  react.cleanup = undefined;
  mocks.handler = undefined;
  mocks.fetchEffectivePermissions.mockReset().mockResolvedValue(undefined);
  mocks.removeChannel.mockReset();
  mocks.subscribe.mockReset();
  mocks.channel.mockReset().mockImplementation(() => {
    const ch = {
      on: (_type: string, _filter: unknown, cb: (msg: { payload?: unknown }) => void) => {
        mocks.handler = cb;
        return ch;
      },
      subscribe: mocks.subscribe,
    };
    return ch;
  });
});

afterEach(() => {
  react.cleanup?.();
  vi.useRealTimers();
});

describe('permission refresh pacing', () => {
  it('the first matching message of a quiet period refreshes at once', async () => {
    useMounted();
    await settle();
    send({ userId: 'user-1' });
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
  });

  it('a burst makes one refresh now and one more when the window ends', async () => {
    useMounted();
    await settle();
    for (let i = 0; i < 50; i++) send({ userId: 'user-1' });
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(PERMISSIONS_REFRESH_WINDOW_MS - 1);
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(PERMISSIONS_REFRESH_WINDOW_MS * 5);
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(2);
  });

  it('a change that arrives inside the window is applied no later than the window end', async () => {
    useMounted();
    await settle();
    send({ role: 'staff' });
    vi.advanceTimersByTime(PERMISSIONS_REFRESH_WINDOW_MS - 10);
    send({ role: 'staff' });
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10);
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(2);
  });

  it('a message after a quiet window refreshes at once again', async () => {
    useMounted();
    await settle();
    send({ userId: 'user-1' });
    vi.advanceTimersByTime(PERMISSIONS_REFRESH_WINDOW_MS * 2);
    send({ userId: 'user-1' });
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(2);
  });

  it('a message for another person or role refreshes nothing', async () => {
    useMounted();
    await settle();
    send({ userId: 'user-2' });
    send({ role: 'viewer' });
    send({});
    send(undefined);
    vi.advanceTimersByTime(PERMISSIONS_REFRESH_WINDOW_MS * 2);
    expect(mocks.fetchEffectivePermissions).not.toHaveBeenCalled();
  });

  it('a phone that receives no message never refreshes and holds no timer', async () => {
    useMounted();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(PERMISSIONS_REFRESH_WINDOW_MS * 10);
    expect(mocks.fetchEffectivePermissions).not.toHaveBeenCalled();
  });

  it('the listener is removed on cleanup and the pending refresh never runs', async () => {
    useMounted();
    await settle();
    send({ userId: 'user-1' });
    send({ userId: 'user-1' });
    expect(vi.getTimerCount()).toBe(1);
    react.cleanup?.();
    expect(mocks.removeChannel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(PERMISSIONS_REFRESH_WINDOW_MS * 2);
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
    // A message delivered after cleanup refreshes nothing and starts no timer.
    send({ userId: 'user-1' });
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('without a workspace or user it joins nothing and holds no timer', async () => {
    useMounted({ organizationId: '', userId: 'user-1', role: 'staff' });
    await settle();
    expect(mocks.channel).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a refresh that fails does not stop the pacing', async () => {
    mocks.fetchEffectivePermissions.mockRejectedValue(new Error('offline'));
    useMounted();
    await settle();
    send({ userId: 'user-1' });
    send({ userId: 'user-1' });
    vi.advanceTimersByTime(PERMISSIONS_REFRESH_WINDOW_MS);
    expect(mocks.fetchEffectivePermissions).toHaveBeenCalledTimes(2);
  });
});
