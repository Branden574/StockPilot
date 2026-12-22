import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The permission-change listener joins this person's own private channel
 * (`user:<id>:perms`) after their token is on the socket, and reacts to what
 * the server sends there as it always reacted: a toast and a refresh when the
 * change is about this person or their role.
 */

const h = vi.hoisted(() => ({
  refresh: vi.fn(),
  toast: vi.fn(),
  order: [] as string[],
  channelName: vi.fn(),
  handlers: [] as Array<(msg: { payload: unknown }) => void>,
  unsubscribeAuth: vi.fn(),
  removeChannel: vi.fn(),
  status: vi.fn(),
  setAuth: vi.fn(async (_t: string) => {}),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock('sonner', () => ({ toast: { message: h.toast } }));
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'token' } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: h.unsubscribeAuth } } }),
    },
    realtime: {
      setAuth: async (t: string) => {
        h.order.push('setAuth');
        await h.setAuth(t);
      },
    },
    channel: (name: string, opts?: unknown) => {
      h.order.push('channel');
      h.channelName(name, opts);
      const ch: Record<string, unknown> = {
        on: (_t: string, _f: unknown, cb: (m: { payload: unknown }) => void) => {
          h.handlers.push(cb);
          return ch;
        },
        subscribe: (cb?: (s: string) => void) => h.status(cb),
      };
      return ch;
    },
    removeChannel: h.removeChannel,
  }),
}));

import { forgetNotedJoins } from '@/lib/realtime/private-join';

import { PermissionsRealtime } from './permissions-realtime';

const ORG = 'org-1';
const ME = 'user-1';

beforeEach(() => {
  h.refresh.mockClear();
  h.toast.mockClear();
  h.order.length = 0;
  h.channelName.mockClear();
  h.handlers.length = 0;
  h.unsubscribeAuth.mockClear();
  h.removeChannel.mockClear();
  h.status.mockReset();
  forgetNotedJoins();
  // Re-pinned by fix/hidden-tabs-wait-for-permission-and-bell-refreshes (2026-12-15; was: a visible tab refreshed the moment the message arrived)
  vi.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function mount() {
  const view = render(<PermissionsRealtime organizationId={ORG} userId={ME} role="viewer" />);
  await waitFor(() => expect(h.handlers).toHaveLength(1));
  return { onChanged: h.handlers[0]!, ...view };
}

describe('PermissionsRealtime (private channel)', () => {
  it('puts the token on the socket first, then joins only this person\'s private permission channel', async () => {
    await mount();
    expect(h.order.indexOf('setAuth')).toBeLessThan(h.order.indexOf('channel'));
    expect(h.channelName).toHaveBeenCalledTimes(1);
    expect(h.channelName).toHaveBeenCalledWith(`user:${ME}:perms`, { config: { private: true } });
  });

  it('a change about this person shows the toast naming it and refreshes', async () => {
    const { onChanged } = await mount();
    onChanged({ payload: { userId: ME, permission: 'movements:edit_notes', granted: true, organizationId: ORG } });
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
    expect(h.toast).toHaveBeenCalledWith('Access granted', expect.anything());
  });

  it('a change to this person\'s role refreshes; a change to another role does not', async () => {
    const { onChanged } = await mount();
    onChanged({ payload: { role: 'manager', granted: true, organizationId: ORG } });
    await Promise.resolve();
    expect(h.refresh).not.toHaveBeenCalled();
    onChanged({ payload: { role: 'viewer', granted: true, organizationId: ORG } });
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
  });

  it('a change that names another organization is not about this screen', async () => {
    const { onChanged } = await mount();
    onChanged({ payload: { userId: ME, granted: true, organizationId: 'org-2' } });
    await Promise.resolve();
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('a message that names no organization still works as before', async () => {
    const { onChanged } = await mount();
    onChanged({ payload: { userId: ME } });
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
  });

  it('leaving the page stops the token sync and removes the channel', async () => {
    const { unmount } = await mount();
    unmount();
    expect(h.unsubscribeAuth).toHaveBeenCalledTimes(1);
    expect(h.removeChannel).toHaveBeenCalledTimes(1);
  });

  it('a join that fails says so once and opens no other channel', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.status.mockImplementation((cb?: (s: string) => void) => {
      cb?.('CHANNEL_ERROR');
      cb?.('CHANNEL_ERROR');
    });
    await mount();
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('[realtime]'))).toHaveLength(1);
    expect(h.channelName).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
