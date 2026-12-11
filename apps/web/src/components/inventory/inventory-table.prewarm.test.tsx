import { act, fireEvent, render } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * THE HOVER-PREVIEW PREWARM (N150). The list used to fetch every row's 640 px
 * master through the image optimizer on EVERY load, for a preview that a phone
 * (no hover) can never open and that a mouse user may never reach. It now
 * waits for a hover-capable pointer (mouse or trackpad) to come into the
 * list, in the Table and in the Grid (both open the preview on hover), and
 * asks once per set of rows.
 */

const { routerMock, prewarm } = vi.hoisted(() => ({
  prewarm: vi.fn(),
  routerMock: { replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => routerMock,
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/dashboard/inventory',
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch: _p,
    scroll: _s,
    replace: _r,
    ...rest
  }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a
      href={typeof href === 'string' ? href : '#'}
      {...(rest as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
    >
      {children}
    </a>
  ),
}));
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (props: { src: string; alt?: string }) => <img src={props.src} alt={props.alt ?? ''} />,
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));
vi.mock('@/server/actions/saved-views', () => ({
  createSavedViewAction: vi.fn(),
  deleteSavedViewAction: vi.fn(),
  setActiveWarehouseAction: vi.fn(),
  toggleSavedViewShareAction: vi.fn(),
}));
vi.mock('@/lib/download-export', () => ({ downloadInventoryExport: vi.fn() }));
vi.mock('@/components/inventory/bulk-actions', () => ({ BulkActions: () => null }));
vi.mock('@/components/ui/image-hover-preview', () => ({
  ImageHoverPreview: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  prewarmPreviewImages: prewarm,
}));
vi.mock('@/lib/cycle-counts/use-count-selection', () => ({
  useCountSelection: (selector: (s: { add: () => void }) => unknown) => selector({ add: vi.fn() }),
}));

import { InventoryTable } from './inventory-table';
import { INVENTORY_VIEW_COOKIES } from './inventory-grid';

const LOOKUPS = {
  categories: new Map<string, { name: string; color: string | null }>(),
  locations: new Map<string, { name: string }>(),
  charters: new Map<string, { name: string; code: string | null }>(),
};

const ITEMS = ['a', 'b', 'c'].map((id) => ({
  id,
  name: `Beaker ${id}`,
  sku: `SKU-${id}`,
  status: 'active' as const,
  quantity_on_hand: 10,
  reorder_point: 0,
  unit_cost: 2,
  retail_price: 5,
  category_id: null,
  charter_id: null,
  primary_location_id: null,
  barcode: null,
  model_number: null,
  custom_fields: null,
  item_type: 'product',
  display_group_id: null,
  display_group_name: null,
  display_group_version: null,
  image_url: `https://img.test/master-${id}.jpg`,
  image_thumb_url: `https://img.test/master-${id}-thumb.jpg`,
  created_at: '2026-01-01T00:00:00+00:00',
  updated_at: '2026-01-02T00:00:00+00:00',
}));

function stubPointer(hoverCapable: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((q: string) => ({
      matches: hoverCapable && q === '(hover: hover) and (pointer: fine)',
      media: q,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

async function mount(view: 'table' | 'grid') {
  let utils!: ReturnType<typeof render>;
  await act(async () => {
    utils = render(
      <InventoryTable
        items={ITEMS as never}
        lookups={LOOKUPS}
        total={ITEMS.length}
        initialQuery=""
        pageSize={30}
        basePath="/dashboard/inventory"
        rowLinkPrefix="/dashboard/inventory"
        initialView={view}
      />,
    );
  });
  return utils;
}
const list = (c: HTMLElement) => c.querySelector('[data-glass="items-card"]') as HTMLElement;
const clearCookies = () => {
  for (const name of Object.values(INVENTORY_VIEW_COOKIES)) {
    document.cookie = `${name}=; path=/; max-age=0`;
  }
};

beforeEach(() => {
  prewarm.mockClear();
  clearCookies();
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearCookies();
});

describe.each(['table', 'grid'] as const)('%s: the preview prewarm', (view) => {
  it('asks for nothing on load, even where a mouse could hover', async () => {
    stubPointer(true);
    await mount(view);
    expect(prewarm).not.toHaveBeenCalled();
  });

  it('a mouse coming into the list warms the rows once', async () => {
    stubPointer(true);
    const { container } = await mount(view);
    await act(async () => {
      fireEvent.pointerEnter(list(container));
    });
    expect(prewarm).toHaveBeenCalledTimes(1);
    expect(prewarm.mock.calls[0]![0]).toEqual(ITEMS.map((i) => i.image_url));
    await act(async () => {
      fireEvent.pointerEnter(list(container));
    });
    expect(prewarm).toHaveBeenCalledTimes(1);
  });

  it('a touch browser never warms anything, whatever touches the list', async () => {
    stubPointer(false);
    const { container } = await mount(view);
    await act(async () => {
      fireEvent.pointerEnter(list(container), { pointerType: 'touch' });
    });
    expect(prewarm).not.toHaveBeenCalled();
  });

  it('a touch pointer on a hover-capable machine does not start it either', async () => {
    stubPointer(true);
    const { container } = await mount(view);
    await act(async () => {
      fireEvent.pointerEnter(list(container), { pointerType: 'touch' });
    });
    expect(prewarm).not.toHaveBeenCalled();
  });
});

describe('the preview prewarm after the dataset lands', () => {
  it('a pointer arriving after the rows turned thumb-only still warms the first page', async () => {
    stubPointer(true);
    const thumbOnly = ITEMS.map((i) => ({ ...i, image_url: null }));
    let utils!: ReturnType<typeof render>;
    const props = {
      lookups: LOOKUPS,
      total: ITEMS.length,
      initialQuery: '',
      pageSize: 30,
      basePath: '/dashboard/inventory',
      rowLinkPrefix: '/dashboard/inventory',
      initialView: 'table' as const,
    };
    await act(async () => {
      utils = render(<InventoryTable items={ITEMS as never} {...props} />);
    });
    await act(async () => {
      utils.rerender(<InventoryTable items={thumbOnly as never} {...props} />);
    });
    expect(prewarm).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.pointerEnter(list(utils.container));
    });
    expect(prewarm).toHaveBeenCalledTimes(1);
    expect(prewarm.mock.calls[0]![0]).toEqual(ITEMS.map((i) => i.image_url));
  });
  it('a pointer arriving after the rows changed does not warm rows that left the screen', async () => {
    stubPointer(true);
    const others = ['x', 'y', 'z'].map((id) => ({
      ...ITEMS[0]!,
      id,
      name: `Flask ${id}`,
      sku: `SKU-${id}`,
      image_url: null,
      image_thumb_url: `https://img.test/master-${id}-thumb.jpg`,
    }));
    let utils!: ReturnType<typeof render>;
    const props = {
      lookups: LOOKUPS,
      total: ITEMS.length,
      initialQuery: '',
      pageSize: 30,
      basePath: '/dashboard/inventory',
      rowLinkPrefix: '/dashboard/inventory',
      initialView: 'table' as const,
    };
    await act(async () => {
      utils = render(<InventoryTable items={ITEMS as never} {...props} />);
    });
    await act(async () => {
      utils.rerender(<InventoryTable items={others as never} {...props} />);
    });
    await act(async () => {
      fireEvent.pointerEnter(list(utils.container));
    });
    const asked = prewarm.mock.calls.flatMap((c) => c[0] as Array<string | null>).filter(Boolean);
    expect(asked).toEqual([]);
  });
});
