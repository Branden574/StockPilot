import { render } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// B11 part 4, the bulk bar: the table hands the page's canEditItems and
// canDraftPos on to the bulk bar, and tells it false when the page says
// nothing. The harness is inventory-table.export-permission.test.tsx's.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/dashboard/inventory',
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & Record<string, unknown>) => {
    const { prefetch: _p, scroll: _s, replace: _r, ...anchor } = rest;
    return (
      <a
        href={typeof href === 'string' ? href : '#'}
        {...(anchor as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
      >
        {children}
      </a>
    );
  },
}));
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (props: { src: string; alt?: string }) => <img src={props.src} alt={props.alt ?? ''} />,
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/saved-views', () => ({
  createSavedViewAction: vi.fn(),
  deleteSavedViewAction: vi.fn(),
  setActiveWarehouseAction: vi.fn(),
  toggleSavedViewShareAction: vi.fn(),
}));
vi.mock('@/lib/download-export', () => ({ downloadInventoryExport: vi.fn() }));
vi.mock('@/components/ui/image-hover-preview', () => ({
  ImageHoverPreview: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  prewarmPreviewImages: vi.fn(),
}));
vi.mock('@/lib/cycle-counts/use-count-selection', () => ({
  useCountSelection: (selector: (s: { add: () => void }) => unknown) => selector({ add: vi.fn() }),
}));
const { bulk } = vi.hoisted(() => ({ bulk: { props: null as null | Record<string, unknown> } }));
vi.mock('@/components/inventory/bulk-actions', () => ({
  BulkActions: (props: Record<string, unknown>) => {
    bulk.props = props;
    return <div data-testid="bulk-actions" />;
  },
}));

import { InventoryTable } from './inventory-table';

const LOOKUPS = {
  categories: new Map<string, { name: string; color: string | null }>(),
  locations: new Map<string, { name: string }>(),
  charters: new Map<string, { name: string; code: string | null }>(),
};

function row(id: string) {
  return {
    id,
    name: `Item ${id}`,
    sku: `SKU-${id}`,
    status: 'active' as const,
    quantity_on_hand: 4,
    reorder_point: 0,
    unit_cost: 2,
    retail_price: 5,
    category_id: null,
    charter_id: null,
    primary_location_id: null,
    barcode: null,
    model_number: null,
    custom_fields: null,
    created_at: '2026-01-01T00:00:00+00:00',
    updated_at: '2026-01-02T00:00:00+00:00',
  };
}

function renderTable(props: { canEditItems?: boolean; canDraftPos?: boolean } = {}) {
  return render(
    <InventoryTable
      items={[row('a'), row('b')] as never}
      lookups={LOOKUPS}
      total={2}
      initialQuery=""
      {...props}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  bulk.props = null;
  window.history.replaceState(null, '', '/dashboard/inventory');
});

describe('InventoryTable: the bulk bar is told what the page says (B11 part 4)', () => {
  it('with neither given: the bulk bar is told false for both', () => {
    renderTable();
    expect(bulk.props?.canEditItems).toBe(false);
    expect(bulk.props?.canDraftPos).toBe(false);
  });

  it('canEditItems alone', () => {
    renderTable({ canEditItems: true });
    expect(bulk.props?.canEditItems).toBe(true);
    expect(bulk.props?.canDraftPos).toBe(false);
  });

  it('canDraftPos alone', () => {
    renderTable({ canDraftPos: true });
    expect(bulk.props?.canEditItems).toBe(false);
    expect(bulk.props?.canDraftPos).toBe(true);
  });
});
