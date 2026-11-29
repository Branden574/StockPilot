import { render, screen, within } from '@testing-library/react';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The security view of an organization's console page (S5-R2a, T1):
 * ?tab=security shows the organization's security details and
 * ?tab=security&member=<id> one member's. It is a view, not a tab: the tab
 * strip stays the five tabs (page.layout.test.tsx and the Classic pins hold
 * it), none of them shown as current. The page writes no viewed_org row for
 * it (the section's read records the view itself); a malformed member id is
 * Page not found before anything is read. On the Users tab each member's
 * actions menu is handed the view's address. Made-up people only.
 */

const ORG = '11111111-1111-1111-1111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({
  sectionProps: [] as Array<Record<string, unknown>>,
  menuProps: [] as Array<Record<string, unknown>>,
  record: vi.fn(async () => true),
  overview: vi.fn(),
  members: [] as unknown[],
}));

vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({
      href,
      prefetch,
      children,
      ...rest
    }: {
      href: string;
      prefetch?: boolean | null;
      children?: ReactNode;
    } & AnchorHTMLAttributes<HTMLAnchorElement>) =>
      React.createElement('a', { href, 'data-prefetch': String(prefetch), ...rest }, children),
    useLinkStatus: () => ({ pending: false }),
  };
});
vi.mock('next/navigation', () => ({
  usePathname: () => null,
  useSearchParams: () => null,
  notFound: vi.fn(() => {
    throw new Error('notFound');
  }),
}));
vi.mock('@/lib/auth/platform-admin', () => ({
  requirePlatformAdmin: vi.fn(async () => {}),
  isPlatformAdmin: () => false,
}));
vi.mock('@/lib/auth/session', () => ({
  requireSession: vi.fn(async () => ({ userId: 'god', email: 'operator@example.test' })),
}));
vi.mock('@/server/services/platform/audit', () => ({ recordPlatformAudit: h.record }));
vi.mock('@/server/services/platform/orgs', () => ({
  DETAIL_PREVIEW_LIMIT: 2,
  getOrgOverview: (...a: unknown[]) => h.overview(...a),
  getOrgInventory: vi.fn(async () => []),
  getOrgOrders: vi.fn(async () => []),
  getOrgMembers: vi.fn(async () => ({
    members: h.members,
    total: h.members.length,
    page: 1,
    pageSize: 50,
    pageCount: 1,
    search: null,
    activityAvailable: true,
  })),
  getOrgMembersOrderItemsAccess: vi.fn(async () => new Map()),
  getOrgBillingState: vi.fn(async () => null),
}));
vi.mock('@/components/platform/act-as-button', () => ({
  ActAsButton: () => <button>Act as this org</button>,
}));
vi.mock('@/components/platform/billing-panel', () => ({ BillingPanel: () => null }));
vi.mock('@/components/platform/remove-org-dialog', () => ({
  RemoveOrgDialog: () => <button>Remove organization</button>,
}));
vi.mock('@/components/platform/user-actions-menu', () => ({
  UserActionsMenu: (props: Record<string, unknown>) => {
    h.menuProps.push(props);
    return <button>actions {String(props.userId)}</button>;
  },
}));
vi.mock('@/components/platform/platform-security-details-section', () => ({
  PlatformSecurityDetailsSection: (props: Record<string, unknown>) => {
    h.sectionProps.push(props);
    return <div data-testid="security-details">security details</div>;
  },
}));

import PlatformOrgDetailPage from './page';

beforeEach(() => {
  vi.clearAllMocks();
  h.sectionProps = [];
  h.menuProps = [];
  h.members = [];
  h.overview.mockResolvedValue({
    id: ORG,
    name: 'Example Learning Co',
    slug: 'example-learning',
    industry: 'Education',
    size: '11-50',
    timezone: 'America/Los_Angeles',
    currency: 'USD',
    createdAt: '2026-01-01T00:00:00Z',
    ownerEmail: 'owner@example.test',
    effective: { tier: 'business', source: 'trial', trialDaysRemaining: 6 },
    billingArrangement: 'trial',
    counts: { members: 4, items: 12, orders: 3, warehouses: 2 },
  });
});

async function renderPage(query: Record<string, string>) {
  const tree = await PlatformOrgDetailPage({
    params: Promise.resolve({ id: ORG }),
    searchParams: Promise.resolve(query),
  });
  return render(tree);
}

describe('the security view of an organization page', () => {
  it("?tab=security: the organization's details; the page writes no viewed_org row of its own", async () => {
    await renderPage({ tab: 'security' });
    expect(screen.getByTestId('security-details')).toBeInTheDocument();
    expect(h.sectionProps).toEqual([{ organizationId: ORG, memberId: null }]);
    expect(h.record).not.toHaveBeenCalled();
    // Not the Overview: its figures are not drawn.
    expect(screen.queryByRole('group', { name: 'Organization totals' })).toBeNull();
    // The danger zone stays, as on every view of the page.
    expect(screen.getByRole('heading', { name: 'Danger zone' })).toBeInTheDocument();
  });

  it('the tab strip is the five tabs as before, none of them current', async () => {
    await renderPage({ tab: 'security' });
    const strip = screen.getByRole('tablist', { name: 'Organization' });
    const tabs = within(strip).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      'Overview',
      'Inventory',
      'Users',
      'Orders',
      'Billing',
    ]);
    expect(tabs.filter((t) => t.getAttribute('aria-selected') === 'true')).toEqual([]);
  });

  it('?tab=security&member=<id>: that member, in this organization', async () => {
    await renderPage({ tab: 'security', member: MEMBER });
    expect(h.sectionProps).toEqual([{ organizationId: ORG, memberId: MEMBER }]);
    expect(h.record).not.toHaveBeenCalled();
  });

  it('a malformed member id is Page not found, before anything is read', async () => {
    await expect(renderPage({ tab: 'security', member: 'not-an-id' })).rejects.toThrow('notFound');
    expect(h.overview).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(h.sectionProps).toEqual([]);
  });

  it('another tab ignores ?member= and never draws the view', async () => {
    await renderPage({ tab: 'users', member: 'not-an-id' });
    expect(h.sectionProps).toEqual([]);
    expect(screen.queryByTestId('security-details')).toBeNull();
    // The Users tab still records its own view, once, as it always has.
    expect(h.record).toHaveBeenCalledTimes(1);
  });

  it("the Users tab hands each member's actions menu the address of their security details", async () => {
    h.members = [
      {
        userId: MEMBER,
        email: 'riley@example.test',
        fullName: 'Riley Example',
        role: 'staff',
        joinedAt: '2026-01-01T00:00:00Z',
        disabledAt: null,
        lastSignInAt: null,
        lastSessionAt: null,
        lastActionAt: null,
        lastSeenAt: null,
      },
    ];
    await renderPage({ tab: 'users' });
    expect(h.menuProps).toHaveLength(1);
    expect(h.menuProps[0]?.securityDetailsHref).toBe(
      `/platform/orgs/${ORG}?tab=security&member=${MEMBER}`,
    );
  });
});
