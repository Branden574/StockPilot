/**
 * Settings > Public requests server-renders the links, and each prints its
 * expiry and creation day with toLocaleDateString(): the server's zone (UTC
 * on Vercel) while it renders, the viewer's while the browser hydrates. An
 * evening in Los Angeles is the next day in UTC, so React threw error #418.
 * The days are printed once the page has hydrated.
 */
import { render, screen, within } from '@testing-library/react';
import type * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { hydrateAcrossClockShift, inZone, BROWSER_ZONE } from '@/test/hydration';

import type { PublicLinkRow } from '@/server/services/public-links';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});
vi.mock('@/server/actions/public-links', () => ({
  createPublicLinkAction: vi.fn(),
  duplicatePublicLinkAction: vi.fn(),
  setPublicLinkActiveAction: vi.fn(),
}));

import { PublicLinksManager } from './public-links-manager';

import { act, fireEvent } from '@testing-library/react';

import { offline } from '@/test/rejected-request';

const T0 = Date.parse('2026-10-06T03:00:00.000Z');
// Evenings in Los Angeles: Nov 30 and Oct 5 there, Dec 1 and Oct 6 in UTC.
const EXPIRES_AT = '2026-12-01T02:30:00.000Z';
const CREATED_AT = '2026-10-06T02:30:00.000Z';

const LINK: PublicLinkRow = {
  id: 'l1',
  name: 'Fall supplies',
  purpose: null,
  instructions: null,
  active: true,
  expires_at: EXPIRES_AT,
  available_from: null,
  available_until: null,
  availability_display: 'exact',
  books_enabled: true,
  items_enabled: true,
  include_public_pool: false,
  default_max_qty: null,
  created_at: CREATED_AT,
  updated_at: CREATED_AT,
  entry_count: 3,
};

describe('PublicLinksManager table', () => {
  it('lists the card title once: the card is the region, and the table scrolls inside it unnamed', () => {
    render(<PublicLinksManager appUrl="https://stockpilotusa.com" links={[LINK]} />);
    const regions = screen.getAllByRole('region', { name: 'Public request links' });
    expect(regions).toHaveLength(1);
    expect(regions[0]!.tagName).toBe('SECTION');
    const table = screen.getByRole('table');
    expect(regions[0]).toContainElement(table);
    // Every row holds its name link and Edit, so the scroll area never
    // becomes a Tab stop and takes no name of its own.
    const scroll = table.parentElement;
    expect(scroll).not.toHaveAttribute('role');
    expect(scroll).not.toHaveAttribute('aria-labelledby');
    const [, row] = within(table).getAllByRole('row');
    expect(within(row!).getByRole('link', { name: 'Fall supplies' })).toHaveAttribute(
      'href',
      '/dashboard/settings/public-requests/l1',
    );
    expect(within(row!).getByRole('link', { name: 'Edit' })).toHaveAttribute(
      'href',
      '/dashboard/settings/public-requests/l1',
    );
  });
});

describe('PublicLinksManager hydrates with the server in UTC and the browser in Los Angeles', () => {
  it("prints the viewer's expiry and creation days once hydrated, never the server's, with no hydration error", async () => {
    const day = (zone: string, iso: string) =>
      inZone(zone, () => new Date(iso).toLocaleDateString());
    const run = await hydrateAcrossClockShift(
      () => <PublicLinksManager appUrl="https://stockpilotusa.com" links={[LINK]} />,
      { serverNow: T0, browserNow: T0 + 60_000 },
    );
    try {
      expect(run.errors).toEqual([]);
      expect(run.html).toContain('Fall supplies');
      expect(run.html).not.toContain(day('UTC', EXPIRES_AT));
      expect(run.html).not.toContain(day('UTC', CREATED_AT));
      const page = within(run.container);
      expect(page.getByText(day(BROWSER_ZONE, EXPIRES_AT))).toBeInTheDocument();
      expect(page.getByText(day(BROWSER_ZONE, CREATED_AT))).toBeInTheDocument();
    } finally {
      run.unmount();
    }
  });
});

// B40: Enable/Disable, Duplicate and Create link each set a busy state,
// awaited the action with no catch and cleared it only when it answered. A
// call that got no answer left the button spinning for good with no message.
describe('PublicLinksManager when a request gets no answer', () => {
  async function actions() {
    return vi.mocked(await import('@/server/actions/public-links'));
  }

  it('Enable says so and works again', async () => {
    const { setPublicLinkActiveAction } = await actions();
    setPublicLinkActiveAction.mockRejectedValueOnce(offline());
    render(
      <PublicLinksManager
        appUrl="https://stockpilotusa.com"
        links={[{ ...LINK, active: false }]}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Enable' }));
    });
    expect(
      await screen.findByText("We couldn't enable the link. Check your connection and try again."),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable' })).toBeEnabled();
  });

  it('Duplicate may have made the copy: it says to check the list first', async () => {
    const { duplicatePublicLinkAction } = await actions();
    duplicatePublicLinkAction.mockRejectedValueOnce(offline());
    render(<PublicLinksManager appUrl="https://stockpilotusa.com" links={[LINK]} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    });
    expect(
      await screen.findByText(
        "We couldn't confirm that the link was duplicated. Check the list of links before trying again.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Duplicate' })).toBeEnabled();
  });

  it('Create link may have made the link: it says to check the list first, and keeps the name', async () => {
    const { createPublicLinkAction } = await actions();
    createPublicLinkAction.mockRejectedValueOnce(offline());
    render(<PublicLinksManager appUrl="https://stockpilotusa.com" links={[LINK]} />);
    fireEvent.click(screen.getByRole('button', { name: /New link/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Link name'), {
      target: { value: 'Spring book fair' },
    });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create link' }));
    });
    expect(
      await within(dialog).findByText(
        "We couldn't confirm that the link was created. Check the list of links before trying again.",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Link name')).toHaveValue('Spring book fair');
    expect(within(dialog).getByRole('button', { name: 'Create link' })).toBeEnabled();
  });
});
