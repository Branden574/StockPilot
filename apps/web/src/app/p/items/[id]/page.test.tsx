import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * /p/items/[id], the page a printed label's QR opens (P5.1). It keeps the
 * strict public projection (CONFLICTS E2), says the on-hand state in words
 * as well as colour, and each state's colours read in both themes.
 */

const getPublicItem = vi.fn();
vi.mock('@/server/services/public-items', () => ({
  getPublicItem: (id: string) => getPublicItem(id),
}));

const { headersRef } = vi.hoisted(() => ({
  headersRef: { value: new Headers({ 'x-real-ip': '203.0.113.7' }) },
}));
vi.mock('next/headers', () => ({ headers: async () => headersRef.value }));

const checkRateLimit = vi.fn();
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimit(...args),
}));

class NotFound extends Error {}
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new NotFound('notFound');
  },
}));

vi.mock('next/image', async () => {
  const React = await import('react');
  return {
    default: ({ src, alt }: { src: string; alt: string }) =>
      React.createElement('img', { src, alt }),
  };
});

import PublicItemPage, { generateMetadata } from './page';

const ID = '5eed0000-0010-4000-8000-000000002001';

function item(extra: Record<string, unknown> = {}) {
  return {
    id: ID,
    name: 'Traffic Cones 18 in',
    itemType: 'product',
    imageUrl: null,
    quantityOnHand: 12,
    category: 'Athletics',
    bookAuthor: null,
    bookPublisher: null,
    bookPublishedDate: null,
    bookGrade: null,
    ...extra,
  };
}

async function open() {
  return render(await PublicItemPage({ params: Promise.resolve({ id: ID }) }));
}

beforeEach(() => {
  getPublicItem.mockReset();
  checkRateLimit.mockReset();
  checkRateLimit.mockResolvedValue({ allowed: true, count: 1, resetAt: Date.now() + 60_000 });
  headersRef.value = new Headers({ 'x-real-ip': '203.0.113.7' });
});

describe('/p/items/[id]', () => {
  it('shows the name, type, category and On hand with its word, and nothing internal', async () => {
    getPublicItem.mockResolvedValue(item());
    const { container } = await open();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Traffic Cones 18 in' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Product')).toBeInTheDocument();
    expect(screen.getByText('Athletics')).toBeInTheDocument();
    expect(screen.getByText('On hand')).toBeInTheDocument();
    expect(screen.getByText('In stock')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\bSKU\b|supplier:|\bcost\b|\$|rack/i);
    expect(screen.getByRole('link', { name: 'sign in' })).toHaveAttribute('href', '/signin');
  });

  it.each([
    [0, 'Out of stock', 'out', 'bg-destructive-wash', 'text-destructive'],
    [1, 'Last one', 'last', 'bg-warning-wash', 'text-warning'],
    [7, 'In stock', 'in', 'bg-success-wash', 'text-success'],
  ])(
    'on hand %i reads "%s" on its own wash (never colour alone)',
    async (qty, word, state, wash, ink) => {
      getPublicItem.mockResolvedValue(item({ quantityOnHand: qty }));
      const { container } = await open();
      const panel = container.querySelector('[data-slot="public-on-hand"]') as HTMLElement;
      expect(panel.dataset.stock).toBe(state);
      expect(panel.textContent).toContain(word);
      expect(panel.textContent).toContain(String(qty));
      expect(panel.className).toContain(wash);
      expect(panel.className.split(/\s+/)).toContain(ink);
    },
  );

  it('Last one no longer uses text-warning-foreground on a 5% wash (1.06:1 in dark mode; P2.1 hand-off)', async () => {
    getPublicItem.mockResolvedValue(item({ quantityOnHand: 1 }));
    const { container } = await open();
    const panel = container.querySelector('[data-slot="public-on-hand"]') as HTMLElement;
    expect(panel.className).not.toMatch(/text-warning-foreground|bg-warning\/5/);
  });

  it('a 120-character category wraps inside the column instead of pushing a phone page sideways (the Badge never wraps by default)', async () => {
    // categories.ts allows names up to 120 characters.
    const long =
      'Athletics and outdoor field equipment for the north campus gym, spare kit room A, shelves 1 to 4 and the overflow cage B';
    expect(long).toHaveLength(120);
    getPublicItem.mockResolvedValue(item({ category: long }));
    await open();
    const badge = screen.getByText(long);
    const classes = badge.className.split(/\s+/);
    expect(classes).toEqual(
      expect.arrayContaining([
        'whitespace-normal',
        'max-w-full',
        '[overflow-wrap:anywhere]',
        'rounded-[11px]',
      ]),
    );
    expect(classes).not.toContain('whitespace-nowrap');
    expect(classes).not.toContain('rounded-full');
    // The type label keeps the plain pill.
    expect(screen.getByText('Product').className.split(/\s+/)).toContain('whitespace-nowrap');
  });

  it('lists the four book fields as label and value pairs, for books only', async () => {
    getPublicItem.mockResolvedValue(
      item({
        itemType: 'book',
        bookAuthor: 'Ada Brook',
        bookPublisher: 'Brindlewick Press',
        bookPublishedDate: '2019',
        bookGrade: '4',
      }),
    );
    const { container } = await open();
    const terms = Array.from(container.querySelectorAll('dt')).map((dt) => dt.textContent);
    expect(terms).toEqual(['Author', 'Publisher', 'Published', 'Grade']);
    expect(screen.getByText('Ada Brook')).toBeInTheDocument();
    expect(screen.getByText('Book')).toBeInTheDocument();
  });

  it('an unknown or inactive item is the generic not-found', async () => {
    getPublicItem.mockResolvedValue(null);
    await expect(open()).rejects.toBeInstanceOf(NotFound);
  });

  it('titles carry no hand-written " · StockPilot" (the root template adds it; CONFLICTS D15)', async () => {
    getPublicItem.mockResolvedValue(item());
    const meta = await generateMetadata({ params: Promise.resolve({ id: ID }) });
    expect(meta.title).toBe('Traffic Cones 18 in');
    expect(meta.robots).toEqual({ index: false, follow: false });
    getPublicItem.mockResolvedValue(null);
    const missing = await generateMetadata({ params: Promise.resolve({ id: ID }) });
    expect(missing.title).toBe('Item not found');
  });
});

// B63: a QR or link whose id was mistyped or cut short read the item with it
// (getPublicItem answered null and cached that null for 60 s under the bad
// id). The page and its title now refuse such an id before any read.
describe('/p/items/[id]: an id that is not a uuid', () => {
  it('is the generic not-found page, with no read', async () => {
    for (const id of ['not-a-uuid', ID.slice(0, -1)]) {
      await expect(PublicItemPage({ params: Promise.resolve({ id }) }), id).rejects.toBeInstanceOf(
        NotFound,
      );
    }
    expect(getPublicItem).not.toHaveBeenCalled();
  });

  it('titles the page "Item not found", with no read', async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ id: 'not-a-uuid' }) });
    expect(meta.title).toBe('Item not found');
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(getPublicItem).not.toHaveBeenCalled();
  });
});

describe('/p/items/[id]: the per-address limit', () => {
  it('counts a page by address, closed, before the item is read', async () => {
    getPublicItem.mockResolvedValue(item());
    await open();
    expect(checkRateLimit).toHaveBeenCalledWith(
      'public-item:ip:203.0.113.7',
      1200,
      60 * 60 * 1000,
      'closed',
    );
  });

  it('over the limit (or a limiter that could not count): the busy card, and no read', async () => {
    checkRateLimit.mockResolvedValue({ allowed: false, count: 1200, resetAt: Date.now() + 1000 });
    getPublicItem.mockResolvedValue(item());
    const { container } = await open();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Too many requests' }),
    ).toBeInTheDocument();
    expect(container.textContent).toContain(
      'This page was opened too many times from your network in the last hour.',
    );
    expect(container.textContent).not.toContain('Traffic Cones');
    expect(getPublicItem).not.toHaveBeenCalled();
  });

  it('the page title is no read either when the address is over the limit', async () => {
    checkRateLimit.mockResolvedValue({ allowed: false, count: 1200, resetAt: Date.now() + 1000 });
    const meta = await generateMetadata({ params: Promise.resolve({ id: ID }) });
    expect(meta).toMatchObject({ title: 'Too many requests', robots: { index: false } });
    expect(getPublicItem).not.toHaveBeenCalled();
  });

  it('an address that cannot be resolved is not counted on a shared bucket', async () => {
    headersRef.value = new Headers();
    getPublicItem.mockResolvedValue(item());
    await open();
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(getPublicItem).toHaveBeenCalledWith(ID);
  });

  it('a malformed id is the not-found page before any count is spent', async () => {
    await expect(
      PublicItemPage({ params: Promise.resolve({ id: 'not-a-uuid' }) }),
    ).rejects.toThrow();
    expect(checkRateLimit).not.toHaveBeenCalled();
  });
});
