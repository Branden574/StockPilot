import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Admin > Support tickets (B55). The triage list stops at 500 tickets and the
 * page said nothing when it was cut. Pinned: the member's context and the
 * platform-admin check run before the read, a cut list shows its first 500
 * and says so, and a list that was not cut has no such line.
 */

const h = vi.hoisted(() => ({
  order: [] as string[],
  list: vi.fn(),
  isAdmin: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));

vi.mock('next/navigation', () => ({ redirect: h.redirect }));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => {
    h.order.push('context');
    return { userId: 'user-1', organizationId: 'org-1' };
  }),
}));
vi.mock('@/lib/auth/platform-admin', () => ({
  currentUserIsPlatformAdmin: () => {
    h.order.push('admin-check');
    return h.isAdmin();
  },
}));
vi.mock('@/server/services/support-tickets', () => ({
  SUPPORT_TICKETS_LIMIT: 500,
  listSupportTickets: (...a: unknown[]) => {
    h.order.push('read');
    return h.list(...a);
  },
}));
vi.mock('@/components/admin/support-triage', () => ({
  SupportTriage: (props: { tickets: unknown[] }) => (
    <div data-testid="triage">{props.tickets.length}</div>
  ),
}));

import AdminSupportPage from './page';

function ticket(n: number, over: Record<string, unknown> = {}) {
  return {
    id: `made-up-${n}`,
    organizationId: 'org-1',
    submittedBy: 'member-1',
    name: 'Test Member',
    email: 'member@example.com',
    category: 'bug',
    priority: 'normal',
    subject: `Made-up ticket ${n}`,
    message: 'Made-up details.',
    status: 'open',
    pageUrl: null,
    adminNotes: null,
    attachmentPath: null,
    createdAt: '2026-10-06T02:30:00.000Z',
    updatedAt: '2026-10-06T02:30:00.000Z',
    resolvedAt: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.order = [];
  h.isAdmin.mockResolvedValue(true);
});

describe('Admin support tickets', () => {
  it('checks the member and the platform admin before reading', async () => {
    h.list.mockResolvedValue([ticket(0)]);
    render(await AdminSupportPage());
    expect(h.order).toEqual(['context', 'admin-check', 'read']);
    expect(screen.getByRole('heading', { level: 1, name: 'Support tickets' })).toBeInTheDocument();
  });

  it('reads nothing for a member who is not a platform admin', async () => {
    h.isAdmin.mockResolvedValue(false);
    await expect(AdminSupportPage()).rejects.toThrow('redirect:/dashboard');
    expect(h.list).not.toHaveBeenCalled();
  });

  it('past 500 tickets shows the newest 500 and says so', async () => {
    h.list.mockResolvedValue(Array.from({ length: 501 }, (_, i) => ticket(i)));
    render(await AdminSupportPage());
    // The ticket read past the limit is not listed.
    expect(screen.getByTestId('triage')).toHaveTextContent(/^500$/);
    expect(screen.getByText('Showing the first 500 support tickets.')).toBeInTheDocument();
  });

  it('exactly 500 tickets, or fewer, has no such line', async () => {
    h.list.mockResolvedValue(Array.from({ length: 500 }, (_, i) => ticket(i)));
    const { unmount } = render(await AdminSupportPage());
    expect(screen.getByTestId('triage')).toHaveTextContent(/^500$/);
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    unmount();

    h.list.mockResolvedValue([ticket(0)]);
    render(await AdminSupportPage());
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });
});
