import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/movements', () => ({
  editMovementNoteAction: vi.fn(async () => ({ ok: true as const, data: { note: null } })),
}));

import { ActivityFeed } from './activity-feed';

import type { ActivityEvent } from '@/server/services/activity';

// The feed's exact time is formatted on the server and again in the browser.
// A browser that does not know the organization's zone falls back to core's
// default zone, while the server printed the real one. The server's text is
// the right one: it stays, and React is told not to report the difference.
// Stood in for here by handing the browser render another zone.
const EVENT: ActivityEvent = {
  id: 'e1',
  kind: 'movement',
  type: 'adjustment',
  createdAt: '2026-10-05T05:30:00.000Z',
  delta: 3,
  previousQuantity: 1,
  quantityAfter: 4,
  movedQuantity: null,
  fromLocationId: null,
  toLocationId: null,
  referenceType: null,
  referenceId: null,
  referenceLabel: null,
  reason: null,
  notes: null,
  noteEditable: false,
  actor: 'Pat Lee',
  actorEmail: null,
  metadata: null,
};

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('ActivityFeed: the exact time when the browser formats it differently', () => {
  it("keeps the server's text and reports no hydration mismatch", async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    container.innerHTML = renderToString(<ActivityFeed events={[EVENT]} timeZone="Asia/Tokyo" />);
    expect(container.textContent).toContain('Oct 5, 2026, 2:30 PM');

    const errors: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    const recovered: unknown[] = [];
    await act(async () => {
      hydrateRoot(container, <ActivityFeed events={[EVENT]} timeZone="America/Los_Angeles" />, {
        onRecoverableError: (e) => recovered.push(e),
      });
    });
    expect(recovered).toEqual([]);
    expect(errors.filter((args) => /hydrat/i.test(String(args[0])))).toEqual([]);
    expect(container.textContent).toContain('Oct 5, 2026, 2:30 PM');
    expect(container.textContent).not.toContain('Oct 4, 2026, 10:30 PM');
  });
});
