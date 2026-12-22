import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * startRealtimeAuthSync puts the person's token on the realtime socket before
 * it resolves, and keeps it in step on a sign-in or a refresh until stopped.
 */

const h = vi.hoisted(() => ({
  getSession: vi.fn(),
  setAuth: vi.fn(),
  unsubscribe: vi.fn(),
  listener: undefined as undefined | ((event: string, session: unknown) => void),
  order: [] as string[],
}));
vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      getSession: () => h.getSession(),
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        h.listener = cb;
        h.order.push('listen');
        return { data: { subscription: { unsubscribe: h.unsubscribe } } };
      },
    },
    realtime: {
      setAuth: async (t: string) => {
        h.order.push(`setAuth:${t}`);
        h.setAuth(t);
      },
    },
  },
}));

import { startRealtimeAuthSync } from './realtime-auth';

beforeEach(() => {
  h.listener = undefined;
  h.order.length = 0;
  h.setAuth.mockReset();
  h.unsubscribe.mockReset();
  h.getSession.mockReset().mockResolvedValue({ data: { session: { access_token: 'tok-1' } } });
});

describe('startRealtimeAuthSync', () => {
  it('has pushed the token to the socket when it resolves', async () => {
    await startRealtimeAuthSync();
    expect(h.order[0]).toBe('setAuth:tok-1');
  });

  it('pushes a refreshed or new token, and nothing for other events', async () => {
    await startRealtimeAuthSync();
    h.setAuth.mockClear();
    h.listener?.('TOKEN_REFRESHED', { access_token: 'tok-2' });
    h.listener?.('SIGNED_IN', { access_token: 'tok-3' });
    h.listener?.('INITIAL_SESSION', { access_token: 'tok-4' });
    h.listener?.('SIGNED_OUT', null);
    h.listener?.('TOKEN_REFRESHED', null);
    expect(h.setAuth.mock.calls.map((c) => c[0])).toEqual(['tok-2', 'tok-3']);
  });

  it('stops following the token once stopped', async () => {
    const stop = await startRealtimeAuthSync();
    stop();
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('never throws and returns a stop function when the session cannot be read', async () => {
    h.getSession.mockRejectedValue(new Error('store'));
    const stop = await startRealtimeAuthSync();
    expect(typeof stop).toBe('function');
    expect(() => stop()).not.toThrow();
  });
});
