import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A permission change reaches a tab the way a stock change does: a hidden tab
 * does nothing until it is visible again, then refreshes once and says so
 * once. A visible tab waits a small random time first, so a change to a whole
 * role does not render every open tab of the role in the same second. The
 * server decides what each request may do either way; only the picture waits.
 * Asking the server about an owed authenticator code is not a permission
 * change and is never held back.
 */

const h = vi.hoisted(() => ({
  refresh: vi.fn(),
  toast: vi.fn(),
  handlers: [] as Array<(msg: { payload: unknown }) => void>,
  status: vi.fn(),
  visibility: { value: 'visible' as DocumentVisibilityState },
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock('sonner', () => ({ toast: { message: h.toast } }));
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'token' } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    realtime: { setAuth: async () => {} },
    channel: () => {
      const ch: Record<string, unknown> = {
        on: (_t: string, _f: unknown, cb: (m: { payload: unknown }) => void) => {
          h.handlers.push(cb);
          return ch;
        },
        subscribe: (cb?: (s: string, e?: unknown) => void) => h.status(cb),
      };
      return ch;
    },
    removeChannel: () => {},
  }),
}));

import { forgetCodeAsked } from '@/lib/auth/code-owed-browser';
import { forgetNotedJoins } from '@/lib/realtime/private-join';

import {
  PERMISSION_REFRESH_DELAY_MIN_MS,
  PERMISSION_REFRESH_DELAY_SPREAD_MS,
  PermissionsRealtime,
} from './permissions-realtime';

Object.defineProperty(document, 'visibilityState', {
  configurable: true,
  get: () => h.visibility.value,
});
function setVisibility(value: DocumentVisibilityState) {
  h.visibility.value = value;
  document.dispatchEvent(new Event('visibilitychange'));
}

const ORG = 'org-1';
const ME = 'user-1';
const roleChange = (permission = 'movements:edit_notes', granted = true) => ({
  payload: { role: 'viewer', permission, granted, organizationId: ORG },
});

beforeEach(() => {
  h.refresh.mockClear();
  h.toast.mockClear();
  h.handlers.length = 0;
  h.status.mockReset();
  h.visibility.value = 'visible';
  forgetNotedJoins();
  forgetCodeAsked();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function mount() {
  const view = render(<PermissionsRealtime organizationId={ORG} userId={ME} role="viewer" />);
  await waitFor(() => expect(h.handlers).toHaveLength(1));
  vi.useFakeTimers();
  return { onChanged: h.handlers[0]!, ...view };
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('PermissionsRealtime while the tab is hidden', () => {
  it('refreshes and says nothing for any number of changes, then once, with one toast, when visible', async () => {
    const { onChanged } = await mount();
    setVisibility('hidden');
    for (let i = 0; i < 5; i += 1) {
      onChanged(roleChange('movements:edit_notes', i % 2 === 0));
      await advance(300);
    }
    await advance(10_000);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();

    await act(async () => {
      setVisibility('visible');
    });
    await advance(100);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledTimes(1);
    // The toast names the latest change (the fifth: i = 4, granted).
    expect(h.toast).toHaveBeenCalledWith('Access granted', expect.anything());

    await advance(10_000);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledTimes(1);
  });

  it('a change that arrives while hidden starts no timer', async () => {
    const { onChanged } = await mount();
    setVisibility('hidden');
    onChanged(roleChange());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a debounce that is running when the tab is hidden does not refresh until it is visible', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { onChanged } = await mount();
    onChanged(roleChange());
    await advance(PERMISSION_REFRESH_DELAY_MIN_MS);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    // A second change right after: it waits, then the 800 ms debounce holds it.
    onChanged(roleChange('movements:edit_notes', false));
    await advance(PERMISSION_REFRESH_DELAY_MIN_MS);
    setVisibility('hidden');
    await advance(10_000);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledTimes(1);
    await act(async () => {
      setVisibility('visible');
    });
    await advance(100);
    expect(h.refresh).toHaveBeenCalledTimes(2);
    expect(h.toast).toHaveBeenCalledTimes(2);
  });

  it('showing the tab again with no change in between does nothing', async () => {
    await mount();
    await act(async () => {
      setVisibility('hidden');
      setVisibility('visible');
    });
    await advance(5_000);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('a wait that is pending when the tab is hidden does not refresh until it is visible', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { onChanged } = await mount();
    onChanged(roleChange());
    await advance(100);
    setVisibility('hidden');
    await advance(10_000);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();
    await act(async () => {
      setVisibility('visible');
    });
    await advance(100);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledTimes(1);
  });

  it('a tab that was hidden and shown inside its own wait still refreshes once', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { onChanged } = await mount();
    onChanged(roleChange());
    await act(async () => {
      setVisibility('hidden');
      onChanged(roleChange());
      setVisibility('visible');
    });
    await advance(5_000);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledTimes(1);
  });

  it('asking the server about an owed authenticator code is not held back', async () => {
    h.status.mockImplementation((cb?: (s: string, e?: unknown) => void) => {
      cb?.('CHANNEL_ERROR', { code: '42501', message: 'aal2_required' });
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.visibility.value = 'hidden';
    await mount();
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('PermissionsRealtime while the tab is visible', () => {
  it('waits at least the shortest time, and refreshes by the longest', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const first = await mount();
    first.onChanged(roleChange());
    await advance(PERMISSION_REFRESH_DELAY_MIN_MS - 1);
    expect(h.refresh).not.toHaveBeenCalled();
    await advance(1);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledTimes(1);
    first.unmount();
    h.handlers.length = 0;
    h.refresh.mockClear();
    vi.useRealTimers();

    vi.spyOn(Math, 'random').mockReturnValue(0.999999);
    const second = await mount();
    second.onChanged(roleChange());
    const longest = PERMISSION_REFRESH_DELAY_MIN_MS + PERMISSION_REFRESH_DELAY_SPREAD_MS;
    await advance(longest - 50);
    expect(h.refresh).not.toHaveBeenCalled();
    await advance(50);
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it('the range is a few hundred milliseconds up to about two seconds', () => {
    expect(PERMISSION_REFRESH_DELAY_MIN_MS).toBeGreaterThanOrEqual(200);
    expect(PERMISSION_REFRESH_DELAY_MIN_MS).toBeLessThanOrEqual(500);
    expect(PERMISSION_REFRESH_DELAY_MIN_MS + PERMISSION_REFRESH_DELAY_SPREAD_MS).toBeLessThanOrEqual(2_000);
  });

  it('a burst inside the debounce makes one refresh and one toast naming the latest change', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { onChanged } = await mount();
    onChanged(roleChange('movements:edit_notes', true));
    await advance(100);
    onChanged(roleChange('movements:edit_notes', false));
    await advance(100);
    onChanged(roleChange('movements:edit_notes', true));
    await advance(10_000);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledWith('Access granted', expect.anything());
  });

  it('leaving the page with a wait pending refreshes nothing afterwards', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { onChanged, unmount } = await mount();
    onChanged(roleChange());
    await advance(100);
    unmount();
    await advance(10_000);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('a change for another role or organization starts no wait', async () => {
    const { onChanged } = await mount();
    onChanged({ payload: { role: 'manager', organizationId: ORG } });
    onChanged({ payload: { userId: ME, organizationId: 'org-2' } });
    await advance(10_000);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();
  });
});
