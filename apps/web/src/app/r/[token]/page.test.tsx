import { cleanup, render, screen, within } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * /r/<token>, the public order page (redesign P5.1 step B): what the server
 * page draws around the storefront, in its own words, and what it hands the
 * storefront. A closed link is the external pages' status card under the
 * brand row; an open link hands PublicOrdersV2 the eligible warehouses as
 * {id, name}, the active delivery sites as {id, name, code} and the
 * service's PublicCatalogItem list, and nothing else.
 */

const SUPABASE = 'https://lab.supabase.test';

// Re-pinned by fix/public-order-form-agrees-with-its-submit-check: the page reads the catalog view (items and the true total) instead of the bare item list.
const svc = vi.hoisted(() => ({
  resolvePublicRequestToken: vi.fn(),
  isLinkOpen: vi.fn(),
  getPublicCatalogViewForLink: vi.fn(),
}));
vi.mock('@/server/services/public-catalog', () => svc);

vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: 'https://lab.supabase.test' } }));

/**
 * The admin client's two reads: eligible warehouses and their delivery sites.
 * As PostgREST, a read answers at most 1000 rows (max_rows), and a ranged read
 * answers its window of them. `charterError` fails the delivery-site read.
 */
const db = vi.hoisted(() => ({
  warehouses: [] as Array<Record<string, unknown>>,
  charterPairs: [] as Array<Record<string, unknown>>,
  charterError: null as { message: string } | null,
  calls: [] as string[],
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      db.calls.push(table);
      const rows = table === 'warehouses' ? db.warehouses : db.charterPairs;
      let window: [number, number] = [0, 999];
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        range: (from: number, to: number) => {
          window = [from, Math.min(to, from + 999)];
          return chain;
        },
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) =>
          table !== 'warehouses' && db.charterError
            ? resolve({ data: null, error: db.charterError })
            : resolve({ data: rows.slice(window[0], window[1] + 1), error: null }),
      };
      return chain;
    },
  }),
}));

const reportError = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

class NotFound extends Error {}
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new NotFound('NEXT_NOT_FOUND');
  },
}));

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element -- a test double for next/image
  default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));

const captured = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('@/components/orders/public-v2/public-orders-v2', () => ({
  PublicOrdersV2: (props: Record<string, unknown>) => {
    captured.props = props;
    return <div data-testid="storefront" />;
  },
}));

import PublicOrderRequestPage from './page';

const TOKEN = 'tok_'.padEnd(32, 'x');

const ORG = {
  id: 'org-1',
  name: 'Lincoln Unified',
  logo_url: null as string | null,
  public_request_blurb: 'Order what your class needs.',
};
const LINK = {
  id: 'link-1',
  organizationId: 'org-1',
  name: 'General request link',
  instructions: 'Pickups are Tuesday afternoons.\nBring your badge.',
  active: true,
  expiresAt: null,
  availableFrom: null,
  availableUntil: null,
  availabilityDisplay: 'exact' as const,
  booksEnabled: true,
  itemsEnabled: true,
  includePublicPool: false,
  defaultMaxQty: null,
};

const ITEMS = [
  {
    id: 'i-1',
    displayName: 'Colored Pencils',
    publicDescription: null,
    itemType: null,
    categoryId: 'c-1',
    categoryLabel: 'Art',
    imageUrl: null,
    lqip: null,
    availability: { kind: 'exact', count: 12 },
    maxQty: 40,
  },
  {
    id: 'i-2',
    displayName: 'Safety Scissors',
    publicDescription: 'Blunt tip.',
    itemType: null,
    categoryId: null,
    categoryLabel: null,
    imageUrl: null,
    lqip: null,
    availability: { kind: 'exact', count: 0 },
    maxQty: null,
  },
];

async function renderPage(params: { token?: string; w?: string } = {}) {
  const ui = await PublicOrderRequestPage({
    params: Promise.resolve({ token: params.token ?? TOKEN }),
    searchParams: Promise.resolve(params.w ? { w: params.w } : {}),
  });
  return render(ui);
}

beforeEach(() => {
  captured.props = null;
  db.calls = [];
  db.warehouses = [
    // A row may carry more than the page needs; only id and name go on.
    { id: 'wh-n', name: 'North DC', address: '1 Dock Rd', internal_code: 'NDC' },
    { id: 'wh-s', name: 'South DC', address: '9 Yard Ln', internal_code: 'SDC' },
  ];
  db.charterError = null;
  reportError.mockClear();
  db.charterPairs = [
    { charter: { id: 'ch-1', name: 'Harbor Academy', code: 'HA', status: 'active' } },
    { charter: [{ id: 'ch-2', name: 'Old Campus', code: null, status: 'inactive' }] },
  ];
  svc.resolvePublicRequestToken.mockReset().mockResolvedValue({ org: ORG, link: LINK });
  svc.isLinkOpen.mockReset().mockReturnValue(true);
  svc.getPublicCatalogViewForLink.mockReset().mockResolvedValue({ items: ITEMS, total: ITEMS.length });
});

describe('/r/<token>: links that do not resolve', () => {
  it('a token shorter than 16 characters is not found, before any lookup', async () => {
    await expect(renderPage({ token: 'short' })).rejects.toBeInstanceOf(NotFound);
    expect(svc.resolvePublicRequestToken).not.toHaveBeenCalled();
  });

  it('an unknown token is not found', async () => {
    svc.resolvePublicRequestToken.mockResolvedValue(null);
    await expect(renderPage()).rejects.toBeInstanceOf(NotFound);
  });
});

describe('/r/<token>: a closed link', () => {
  it('is the status card under the brand row, in its own words, with the track link', async () => {
    svc.isLinkOpen.mockReturnValue(false);
    await renderPage();

    // The card is the page's only heading, and still announced.
    const status = screen.getByRole('status');
    expect(
      within(status).getByRole('heading', { level: 1, name: 'Not accepting requests' }),
    ).toBeInTheDocument();
    expect(status).toHaveTextContent(
      "This request link isn't currently open. Please check back later or reach out to the organization directly.",
    );
    expect(screen.getAllByRole('heading')).toHaveLength(1);

    // The brand row and the way to an order already sent.
    expect(screen.getByText('Lincoln Unified')).toBeInTheDocument();
    expect(screen.getByText('Supply Requests')).toBeInTheDocument();
    expect(screen.getByText('Powered by StockPilot')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: "Track an order you've already submitted" }),
    ).toHaveAttribute('href', '/r/track');

    // Nothing is read for a closed link and no catalog is drawn.
    expect(db.calls).toEqual([]);
    expect(svc.getPublicCatalogViewForLink).not.toHaveBeenCalled();
    expect(captured.props).toBeNull();
  });

  it('says the organization is not taking requests when no warehouse takes them', async () => {
    db.warehouses = [];
    await renderPage();
    expect(screen.getByRole('status')).toHaveTextContent(
      "This organization isn't currently accepting public order requests. Please check back later or reach out to them directly.",
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'Not accepting requests' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: "Track an order you've already submitted" }),
    ).toHaveAttribute('href', '/r/track');
    expect(captured.props).toBeNull();
  });
});

describe('/r/<token>: an open link', () => {
  it('draws the head in its own words: the link instructions and the Location, Catalog and Turnaround list', async () => {
    const { container } = await renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Place an order' })).toBeInTheDocument();
    // The link's instructions win over the org blurb, line breaks kept.
    expect(container.querySelector('.sf-sub')?.textContent).toBe(
      'Pickups are Tuesday afternoons.\nBring your badge.',
    );
    const meta = container.querySelector('dl.sfp-meta') as HTMLElement;
    expect(within(meta).getByText('Location')).toBeInTheDocument();
    expect(within(meta).getByText('North DC')).toBeInTheDocument();
    expect(within(meta).getByText('Catalog')).toBeInTheDocument();
    expect(within(meta).getByText('2 items available')).toBeInTheDocument();
    expect(within(meta).getByText('Turnaround')).toBeInTheDocument();
    expect(within(meta).getByText('Reviewed within 1 business day')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: "Track an order you've already submitted" }),
    ).toHaveAttribute('href', '/r/track');
  });

  it('says the page shows the first 500 of more only when the link holds more than 500', async () => {
    svc.getPublicCatalogViewForLink.mockResolvedValue({ items: ITEMS, total: 500 });
    await renderPage();
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    cleanup();
    svc.getPublicCatalogViewForLink.mockResolvedValue({ items: ITEMS, total: 501 });
    await renderPage();
    expect(screen.getByText('Showing the first 500 of 501 items.')).toBeInTheDocument();
  });

  it('hands the storefront only public fields: warehouses as id and name, active sites as id, name and code, and the service items', async () => {
    await renderPage();
    const props = captured.props!;
    expect(props.token).toBe(TOKEN);
    expect(props.orgName).toBe('Lincoln Unified');
    expect(props.warehouses).toEqual([
      { id: 'wh-n', name: 'North DC' },
      { id: 'wh-s', name: 'South DC' },
    ]);
    expect(props.initialWarehouseId).toBe('wh-n');
    expect(props.chartersForWarehouse).toEqual([
      { id: 'ch-1', name: 'Harbor Academy', code: 'HA' },
    ]);
    expect(props.items).toBe(ITEMS);
    expect(props.availabilityDisplay).toBe('exact');
    expect(Object.keys(props).sort()).toEqual(
      [
        'availabilityDisplay',
        'chartersForWarehouse',
        'initialWarehouseId',
        'items',
        'orgName',
        'token',
        'warehouses',
      ].sort(),
    );
  });

  it('keeps the warehouse a reload asked for (?w=) when it still takes requests', async () => {
    await renderPage({ w: 'wh-s' });
    expect(captured.props!.initialWarehouseId).toBe('wh-s');
    expect(svc.getPublicCatalogViewForLink).toHaveBeenCalledWith(LINK, 'wh-s');
  });

  it('draws the logo only from the public org-logos bucket, else the initial letter', async () => {
    svc.resolvePublicRequestToken.mockResolvedValue({
      org: { ...ORG, logo_url: 'https://tracker.example/pixel.png' },
      link: LINK,
    });
    const first = await renderPage();
    expect(first.container.querySelector('img')).toBeNull();
    expect(first.container.querySelector('.sfp-logo-fallback')?.textContent).toBe('L');
    first.unmount();

    const allowed = `${SUPABASE}/storage/v1/object/public/org-logos/org-1/logo.png`;
    svc.resolvePublicRequestToken.mockResolvedValue({
      org: { ...ORG, logo_url: allowed },
      link: LINK,
    });
    await renderPage();
    expect(screen.getByRole('img', { name: 'Lincoln Unified logo' })).toHaveAttribute(
      'src',
      allowed,
    );
  });
});

describe('/r/<token>: the delivery sites of the active warehouse', () => {
  it('lists every active site past 1000 links, by name then id', async () => {
    db.charterPairs = Array.from({ length: 1200 }, (_, i) => ({
      charter: {
        id: `ch-${String(i).padStart(4, '0')}`,
        name: `Site ${String(1199 - i).padStart(4, '0')}`,
        code: null,
        status: 'active',
      },
    }));
    await renderPage();
    const sites = captured.props!.chartersForWarehouse as Array<{ id: string; name: string }>;
    expect(sites).toHaveLength(1200);
    expect(sites[0]).toEqual({ id: 'ch-1199', name: 'Site 0000', code: null });
    expect(sites[1199]).toEqual({ id: 'ch-0000', name: 'Site 1199', code: null });
  });

  it('orders two sites of one name by id', async () => {
    db.charterPairs = [
      { charter: { id: 'ch-b', name: 'Harbor Academy', code: null, status: 'active' } },
      { charter: { id: 'ch-a', name: 'Harbor Academy', code: null, status: 'active' } },
    ];
    await renderPage();
    expect(
      (captured.props!.chartersForWarehouse as Array<{ id: string }>).map((c) => c.id),
    ).toEqual(['ch-a', 'ch-b']);
  });

  it('a failed read lists no sites, never part of them, and is reported', async () => {
    db.charterError = { message: 'canceling statement due to statement timeout' };
    await renderPage();
    expect(captured.props!.chartersForWarehouse).toEqual([]);
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'public_request.delivery_sites' }),
    );
  });
});
