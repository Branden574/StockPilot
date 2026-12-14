import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { forgetCodeAsked } from '@/lib/auth/code-owed-browser';

import { NotificationBell } from './notification-bell';

/**
 * A read or a live channel of the bell that the database refuses because the
 * session owes its authenticator code asks the server (a refresh of the page,
 * which the server answers with the code page) instead of failing in silence.
 * Any other failure stays quiet, as before.
 */

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh }),
  usePathname: () => '/dashboard',
}));
vi.mock('@/lib/notifications/live-toast', () => ({ queueLiveNotification: vi.fn() }));

let readAnswer: { data: unknown; error: unknown; status?: number; count?: number | null } = {
  data: [],
  error: null,
};
let subscribeCallback: ((status: string, err?: Error) => void) | null = null;

function makeBuilder() {
  const builder = {
    select: () => builder,
    eq: () => builder,
    is: () => builder,
    order: () => builder,
    limit: async () => readAnswer,
  };
  return builder;
}
const channelStub = {
  on: () => channelStub,
  subscribe: (cb?: (status: string, err?: Error) => void) => {
    subscribeCallback = cb ?? null;
    return channelStub;
  },
};
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: () => makeBuilder(),
    channel: () => channelStub,
    removeChannel: () => undefined,
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
    realtime: { setAuth: async () => undefined },
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  forgetCodeAsked();
  subscribeCallback = null;
  readAnswer = { data: [], error: null };
});

describe('NotificationBell: a refusal that owes the authenticator code', () => {
  it('a read refused with aal2_required asks the server', async () => {
    readAnswer = {
      data: null,
      error: { code: '42501', hint: 'aal2_required', message: 'Enter your authenticator code to continue.' },
      status: 403,
    };
    render(<NotificationBell userId="u1" organizationId="org-1" />);
    await waitFor(() => expect(subscribeCallback).not.toBeNull());
    subscribeCallback?.('SUBSCRIBED');
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it('a read that failed for another reason stays quiet', async () => {
    readAnswer = { data: null, error: { code: '57014', message: 'statement timeout' }, status: 500 };
    render(<NotificationBell userId="u1" organizationId="org-1" />);
    await waitFor(() => expect(subscribeCallback).not.toBeNull());
    subscribeCallback?.('SUBSCRIBED');
    await new Promise((r) => setTimeout(r, 20));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('a channel that cannot join because the code is owed asks the server', async () => {
    render(<NotificationBell userId="u1" organizationId="org-1" />);
    await waitFor(() => expect(subscribeCallback).not.toBeNull());
    subscribeCallback?.('CHANNEL_ERROR', Object.assign(new Error('aal2_required'), { status: 403 }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it('a channel error with no such word stays quiet', async () => {
    render(<NotificationBell userId="u1" organizationId="org-1" />);
    await waitFor(() => expect(subscribeCallback).not.toBeNull());
    subscribeCallback?.('CHANNEL_ERROR', new Error('socket closed'));
    await new Promise((r) => setTimeout(r, 20));
    expect(refresh).not.toHaveBeenCalled();
  });
});
