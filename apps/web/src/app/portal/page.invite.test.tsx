import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * /portal and the invitation pressed (docket S84): a signed-in person with
 * invitations waiting and none opened is told to open the invite they want
 * (no workspace is named, so the page is not a chooser); a person who pressed
 * an invite while another workspace is already theirs is told that invite was
 * not opened and which portal they are in. The page asks the resolver to read
 * the pass cookie; it never reads or echoes it itself.
 */

const portal = vi.hoisted(() => ({
  ctx: null as Record<string, unknown> | null,
  report: null as 'invite_needed' | 'pressed_not_opened' | null,
  asked: [] as unknown[],
}));
vi.mock('@/server/services/portal', () => ({
  resolvePortalContext: async (opts?: { report?: (o: string) => void }) => {
    portal.asked.push(opts);
    if (portal.report) opts?.report?.(portal.report);
    return portal.ctx;
  },
  portalCatalog: vi.fn(async () => []),
  portalOrders: vi.fn(async () => ({ orders: [], failed: false })),
  portalOrderCount: vi.fn(async () => null),
  portalReturnsEnabled: vi.fn(async () => false),
}));
vi.mock('@/lib/returns/exchange-switch', () => ({ exchangeCreateEnabled: () => true }));
vi.mock('@/components/portal/portal-shop', () => ({ PortalShop: () => null }));
vi.mock('@/components/theme/appearance-provider', () => ({ AppearanceAccountSync: () => null }));

import PortalPage from './page';

const CTX = {
  userId: 'user-1',
  email: 'buyer@example.test',
  customerId: 'cust-1',
  customerName: 'Example Customer',
  organizationId: 'org-1',
  orgName: 'Harbor Supply',
  orgLogoUrl: null,
  priceListId: null,
  pricingMode: 'no_charge',
};

beforeEach(() => {
  portal.ctx = null;
  portal.report = null;
  portal.asked = [];
});

describe('/portal with invitations waiting', () => {
  it('a signed-in person with invitations waiting is told to open the invite', async () => {
    portal.report = 'invite_needed';
    render(await PortalPage());
    expect(
      screen.getByRole('heading', { level: 1, name: 'Open your invite to continue' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/press its button/)).toBeInTheDocument();
    expect(screen.getByText(/ask that supplier to send it again/)).toBeInTheDocument();
    // No way in from here, and no workspace named.
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks the resolver to read the pass; the page holds none', async () => {
    portal.report = 'invite_needed';
    await PortalPage();
    expect(portal.asked[0]).toMatchObject({ readInvitePass: true });
  });

  it('a pressed invite that was not opened says so and names the portal the person is in', async () => {
    portal.ctx = CTX;
    portal.report = 'pressed_not_opened';
    render(await PortalPage());
    const note = screen.getByRole('status');
    expect(note).toHaveTextContent('The invite you pressed was not opened');
    expect(note).toHaveTextContent('already set up with Harbor Supply');
    expect(screen.getByRole('heading', { level: 1, name: 'Harbor Supply' })).toBeInTheDocument();
  });

  it('a person with nothing to say sees no note and no card', async () => {
    portal.ctx = CTX;
    render(await PortalPage());
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('Open your invite to continue')).toBeNull();
  });

  it('not a portal user, nothing waiting: the sign-in prompt, as before', async () => {
    render(await PortalPage());
    expect(
      screen.getByRole('heading', { level: 1, name: 'Supplier ordering portal' }),
    ).toBeInTheDocument();
  });
});
