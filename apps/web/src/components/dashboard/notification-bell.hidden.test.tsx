import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A hidden tab does no read for a notification event. The one read it owes
 * happens when the tab is visible again. A visible tab keeps the 500 ms
 * leading edge plus one trailing run, and the Notifications page is still
 * refreshed only where it is open.
 */

const h = vi.hoisted(() => ({
  refresh: vi.fn(),
  reads: vi.fn(),
  pathname: { value: '/dashboard/inventory' },
  visibility: { value: 'visible' as DocumentVisibilityState },
  handlers: [] as Array<(payload?: unknown) => void>,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: h.refresh }),
  usePathname: () => h.pathname.value,
}));
vi.mock('@/lib/notifications/live-toast', () => ({ queueLiveNotification: vi.fn() }));
vi.mock('@/lib/supabase/realtime-auth', () => ({ ensureRealtimeAuth: vi.fn(async () => () => {}) }));

function makeBuilder() {
  const builder = {
    select: () => builder,
    eq: () => builder,
    is: () => builder,
    order: () => builder,
    limit: async () => {
      h.reads();
      return { data: [], error: null, count: 0 };
    },
  };
  return builder;
}
const channelStub = {
  on: (_event: string, _cfg: unknown, cb: (payload?: unknown) => void) => {
    h.handlers.push(cb);
    return channelStub;
  },
  subscribe: () => channelStub,
};
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: () => makeBuilder(),
    channel: () => channelStub,
    removeChannel: () => undefined,
  }),
}));

import { NotificationBell } from './notification-bell';

Object.defineProperty(document, 'visibilityState', {
  configurable: true,
  get: () => h.visibility.value,
});
function setVisibility(value: DocumentVisibilityState) {
  h.visibility.value = value;
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.handlers.length = 0;
  h.pathname.value = '/dashboard/inventory';
  h.visibility.value = 'visible';
});
afterEach(() => {
  vi.useRealTimers();
});

async function mount() {
  render(<NotificationBell userId="u-1" organizationId="org-1" />);
  await waitFor(() => expect(h.handlers.length).toBeGreaterThan(0));
  // The mount read has landed; count from here.
  await waitFor(() => expect(h.reads).toHaveBeenCalled());
  h.reads.mockClear();
  return h.handlers[0]!;
}

describe('NotificationBell while the tab is hidden', () => {
  it('reads nothing for any number of events, and once when visible again', async () => {
    const onEvent = await mount();
    setVisibility('hidden');
    vi.useFakeTimers();
    await act(async () => {
      for (let i = 0; i < 5; i += 1) {
        onEvent({ eventType: 'INSERT' });
        await vi.advanceTimersByTimeAsync(200);
      }
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(h.reads).not.toHaveBeenCalled();

    await act(async () => {
      setVisibility('visible');
    });
    expect(h.reads).toHaveBeenCalledTimes(1);

    // Nothing is left over to read later.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(h.reads).toHaveBeenCalledTimes(1);
  });

  it('a trailing run that comes due while the tab is hidden reads nothing', async () => {
    const onEvent = await mount();
    vi.useFakeTimers();
    await act(async () => {
      onEvent({ eventType: 'INSERT' }); // leading read, visible
      await vi.advanceTimersByTimeAsync(100);
      onEvent({ eventType: 'UPDATE' }); // schedules the trailing run
    });
    expect(h.reads).toHaveBeenCalledTimes(1);
    await act(async () => {
      setVisibility('hidden'); // the trailing run falls due while hidden
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(h.reads).toHaveBeenCalledTimes(1);
    await act(async () => {
      setVisibility('visible');
    });
    expect(h.reads).toHaveBeenCalledTimes(2);
  });

  it('a hidden Notifications page is still refreshed once on return, not before', async () => {
    h.pathname.value = '/dashboard/notifications';
    const onEvent = await mount();
    setVisibility('hidden');
    vi.useFakeTimers();
    await act(async () => {
      onEvent({ eventType: 'INSERT' });
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(h.refresh).not.toHaveBeenCalled();
    await act(async () => {
      setVisibility('visible');
    });
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('NotificationBell while the tab is visible', () => {
  it('keeps the 500 ms leading edge and one trailing run', async () => {
    const onEvent = await mount();
    vi.useFakeTimers();
    await act(async () => {
      onEvent({ eventType: 'INSERT' });
      onEvent({ eventType: 'INSERT' });
      onEvent({ eventType: 'INSERT' });
    });
    expect(h.reads).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(h.reads).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2);
    });
    expect(h.reads).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(h.reads).toHaveBeenCalledTimes(2);
  });
});
