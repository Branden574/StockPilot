import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The platform console's support tickets (B55). The triage list stops at 500
 * tickets and the page said nothing when it was cut. Pinned: the gate runs
 * before the read, a cut list shows its first 500 and says so, screenshots
 * are signed for the tickets shown only, and a list that was not cut has no
 * such line.
 */

const h = vi.hoisted(() => ({
  order: [] as string[],
  list: vi.fn(),
  count: vi.fn(),
  sign: vi.fn(),
  triage: vi.fn(),
}));

vi.mock('@/lib/auth/platform-admin', () => ({
  requirePlatformAdmin: vi.fn(async () => {
    h.order.push('gate');
  }),
}));
vi.mock('@/server/services/support-tickets', () => ({
  SUPPORT_TICKETS_LIMIT: 500,
  countSupportTickets: (...a: unknown[]) => h.count(...a),
  listSupportTickets: (...a: unknown[]) => {
    h.order.push('read');
    return h.list(...a);
  },
  createAttachmentSignedUrls: (...a: unknown[]) => h.sign(...a),
}));
vi.mock('@/components/admin/support-triage', () => ({
  SupportTriage: (props: { tickets: unknown[] }) => {
    h.triage(props);
    return <div data-testid="triage">{props.tickets.length}</div>;
  },
}));

import PlatformSupportPage from './page';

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
  h.sign.mockResolvedValue({});
});

describe('platform support tickets', () => {
  it('gates before reading', async () => {
    h.list.mockResolvedValue([ticket(0)]);
    render(await PlatformSupportPage());
    expect(h.order).toEqual(['gate', 'read']);
    expect(screen.getByRole('heading', { level: 1, name: 'Support tickets' })).toBeInTheDocument();
  });

  it('past 500 tickets shows the newest 500 and says so', async () => {
    h.count.mockResolvedValue({ total: 501, open: 501 });
    h.list.mockResolvedValue(
      Array.from({ length: 501 }, (_, i) => ticket(i, { attachmentPath: `shots/${i}.png` })),
    );
    render(await PlatformSupportPage());
    // The ticket read past the limit is neither listed nor signed for.
    expect(screen.getByTestId('triage')).toHaveTextContent(/^500$/);
    const signed = h.sign.mock.calls[0]![0] as string[];
    expect(signed).toHaveLength(500);
    expect(signed).not.toContain('shots/500.png');
    expect(screen.getByText('Showing the first 500 support tickets.')).toBeInTheDocument();
  });

  it('exactly 500 tickets, or fewer, has no such line', async () => {
    h.list.mockResolvedValue(Array.from({ length: 500 }, (_, i) => ticket(i)));
    const { unmount } = render(await PlatformSupportPage());
    expect(screen.getByTestId('triage')).toHaveTextContent(/^500$/);
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    unmount();

    h.list.mockResolvedValue([ticket(0)]);
    render(await PlatformSupportPage());
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });

  // B55, the header: it printed the number of tickets shown ("500 total")
  // beside "Showing the first 500 support tickets."
  it('past 500 tickets the header says the real totals, not the number shown', async () => {
    h.list.mockResolvedValue(
      Array.from({ length: 501 }, (_, i) => ticket(i, { status: i < 20 ? 'open' : 'resolved' })),
    );
    h.count.mockResolvedValue({ total: 1234, open: 87 });
    render(await PlatformSupportPage());
    expect(
      screen.getByText('87 open · 1234 total — submitted from the public support page.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/500 total/)).toBeNull();
    expect(screen.getByText('Showing the first 500 support tickets.')).toBeInTheDocument();
  });

  it('a list that was not cut counts its own tickets and reads no count', async () => {
    h.list.mockResolvedValue([
      ticket(0),
      ticket(1, { status: 'in_progress' }),
      ticket(2, { status: 'resolved' }),
      ticket(3, { status: 'closed' }),
    ]);
    render(await PlatformSupportPage());
    expect(
      screen.getByText('2 open · 4 total — submitted from the public support page.'),
    ).toBeInTheDocument();
    expect(h.count).not.toHaveBeenCalled();
  });
});
