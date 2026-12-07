import { describe, expect, it, vi } from 'vitest';

import {
  requestSyncBadgeRecount,
  setSyncBadgeRecount,
  syncBadgeState,
  type SyncBadgeInput,
} from './sync-badge';

const idle = (over: Partial<SyncBadgeInput> = {}): SyncBadgeInput => ({
  status: 'idle',
  pendingCount: 0,
  rejectedCount: 0,
  unconfirmedCount: 0,
  ...over,
});

describe('syncBadgeState — the header sync pill', () => {
  it('never says "All synced" over rejected work', () => {
    expect(syncBadgeState(idle())).toEqual({
      label: 'All synced',
      tone: 'success',
      spinner: false,
    });
    expect(syncBadgeState(idle({ rejectedCount: 2 }))).toEqual({
      label: '2 not sent',
      tone: 'destructive',
      spinner: false,
    });
  });

  it('never calls a not-confirmed stock adjustment "not sent": it left the phone and may have been applied', () => {
    expect(syncBadgeState(idle({ rejectedCount: 1, unconfirmedCount: 1 }))).toEqual({
      label: '1 not confirmed',
      tone: 'warning',
      spinner: false,
    });
    expect(syncBadgeState(idle({ rejectedCount: 3, unconfirmedCount: 1 }))).toEqual({
      label: '3 need checking',
      tone: 'destructive',
      spinner: false,
    });
    // Counts read a moment apart can disagree: clamped, never negative.
    expect(syncBadgeState(idle({ rejectedCount: 1, unconfirmedCount: 4 })).label).toBe(
      '1 not confirmed',
    );
  });

  it('the other states are unchanged', () => {
    expect(syncBadgeState(idle({ status: 'syncing' }))).toEqual({
      label: 'Syncing…',
      tone: 'primary',
      spinner: true,
    });
    expect(syncBadgeState(idle({ status: 'offline', pendingCount: 3 })).label).toBe(
      'Offline · 3 queued',
    );
    expect(syncBadgeState(idle({ status: 'offline' })).label).toBe('Offline');
    expect(syncBadgeState(idle({ status: 'failing' })).label).toBe('Sync issue · retrying');
    expect(syncBadgeState(idle({ pendingCount: 2, rejectedCount: 1 }))).toEqual({
      label: '2 pending',
      tone: 'warning',
      spinner: false,
    });
  });
});

describe('asking for a new count (the seam between the two drains)', () => {
  it('reaches the counter that is set, each time it is asked', () => {
    const recount = vi.fn();
    setSyncBadgeRecount(recount);
    try {
      requestSyncBadgeRecount();
      requestSyncBadgeRecount();
      expect(recount).toHaveBeenCalledTimes(2);
    } finally {
      setSyncBadgeRecount(null);
    }
  });

  it('does nothing with no counter set, and a counter that throws is not thrown to the asker', () => {
    expect(() => requestSyncBadgeRecount()).not.toThrow();
    setSyncBadgeRecount(() => {
      throw new Error('count failed');
    });
    try {
      expect(() => requestSyncBadgeRecount()).not.toThrow();
    } finally {
      setSyncBadgeRecount(null);
    }
  });

  it('a counter set to null is no longer asked', () => {
    const recount = vi.fn();
    setSyncBadgeRecount(recount);
    setSyncBadgeRecount(null);
    requestSyncBadgeRecount();
    expect(recount).not.toHaveBeenCalled();
  });
});
