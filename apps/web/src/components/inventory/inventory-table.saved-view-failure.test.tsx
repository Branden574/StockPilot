import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * SAVE VIEW AND DELETE VIEW SAY WHEN THE REQUEST GOT NO ANSWER (B40, slice 1).
 *
 * Save view set its busy state, awaited the action and only then cleared it,
 * so a request that was rejected (offline, a dropped connection) left the
 * spinner on for good and said nothing. Delete view had the same shape. Both
 * now clear the busy state whatever happens and say what did not happen. A
 * rejection that is Next.js control flow (the redirect to sign-in after the
 * session ended) shows nothing: the browser is already on its way.
 */

const { routerMock } = vi.hoisted(() => ({
  routerMock: { replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() },
}));

// The real redirect() and unstable_rethrow, so isControlFlow() judges Next's
// own error; only the hooks are stand-ins.
vi.mock('next/navigation', async () => {
  const actual = await vi.importActual<typeof import('next/navigation')>('next/navigation');
  return {
    ...actual,
    useRouter: () => routerMock,
    useSearchParams: () => new URLSearchParams(''),
    usePathname: () => '/dashboard/inventory',
  };
});

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    scroll: _scroll,
    replace: _replace,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    prefetch?: boolean;
    scroll?: boolean;
    replace?: boolean;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('next/image', () => ({
  default: (props: Record<string, unknown>) => {
    const { src, alt } = props as { src: string; alt?: string };
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={alt ?? ''} />;
  },
}));

const { toastMock, actions } = vi.hoisted(() => ({
  toastMock: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
  actions: {
    createSavedViewAction: vi.fn(),
    deleteSavedViewAction: vi.fn(),
    setActiveWarehouseAction: vi.fn(),
    toggleSavedViewShareAction: vi.fn(),
  },
}));
vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('@/server/actions/saved-views', () => ({
  createSavedViewAction: actions.createSavedViewAction,
  deleteSavedViewAction: actions.deleteSavedViewAction,
  setActiveWarehouseAction: actions.setActiveWarehouseAction,
  toggleSavedViewShareAction: actions.toggleSavedViewShareAction,
}));
vi.mock('@/lib/download-export', () => ({ downloadInventoryExport: vi.fn() }));
vi.mock('@/components/inventory/bulk-actions', () => ({ BulkActions: () => null }));
vi.mock('@/components/ui/image-hover-preview', () => ({
  ImageHoverPreview: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  prewarmPreviewImages: vi.fn(),
}));
vi.mock('@/lib/cycle-counts/use-count-selection', () => ({
  useCountSelection: (selector: (s: { add: () => void }) => unknown) => selector({ add: vi.fn() }),
}));

import { redirect, RedirectType } from 'next/navigation';
import { InventoryTable, type InstantDatasetItem } from './inventory-table';

const SAVE_FAILED = "We couldn't save the view. Check your connection and try again.";
const DELETE_FAILED = "We couldn't delete the view. Check your connection and try again.";

const ITEMS: InstantDatasetItem[] = [
  {
    id: 'beaker',
    name: 'Beaker Set 250 mL',
    sku: 'SKU-beaker',
    status: 'active',
    quantity_on_hand: 10,
    reorder_point: 0,
    unit_cost: 2,
    category_id: null,
    charter_id: null,
    primary_location_id: null,
    barcode: null,
    model_number: null,
    custom_fields: null,
    created_at: '2026-01-01T00:00:00+00:00',
    updated_at: '2026-01-02T00:00:00+00:00',
  },
];

const BEAKERS = {
  id: 'view-beakers',
  name: 'Beakers',
  state: { q: 'Beaker', sort: 'name_asc' },
  isShared: false,
  ownerId: 'u-manager',
};

function table() {
  return (
    <InventoryTable
      items={ITEMS}
      lookups={{
        categories: new Map(),
        locations: new Map<string, { name: string }>(),
        charters: new Map<string, { name: string; code: string | null }>(),
      }}
      total={ITEMS.length}
      initialQuery=""
      pageSize={30}
      basePath="/dashboard/inventory"
      rowLinkPrefix="/dashboard/inventory"
      categories={[]}
      savedViews={[BEAKERS]}
      savedViewScope="inventory"
      activeWarehouseId={null}
      currentUserId="u-manager"
    />
  );
}

/** The redirect a Server Action rejects with when the session has ended. */
function signInRedirect(): unknown {
  try {
    redirect('/signin?redirect=%2Fdashboard%2Finventory', RedirectType.push);
  } catch (e) {
    return e;
  }
  throw new Error('redirect() did not throw');
}

async function openSaveView(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Save view' }));
  await user.type(await screen.findByPlaceholderText('Restock candidates'), 'Low stock');
}

async function openDeleteView(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Delete view Beakers' }));
  return screen.findByRole('button', { name: 'Delete view' });
}

beforeEach(() => {
  vi.clearAllMocks();
  actions.setActiveWarehouseAction.mockResolvedValue({ ok: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ items: [], total: 0 }) }) as Response),
  );
});

describe('Save view when the request gets no answer', () => {
  it('stops spinning and says the view was not saved', async () => {
    actions.createSavedViewAction.mockRejectedValue(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    render(table());
    await openSaveView(user);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(SAVE_FAILED));
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    expect(toastMock.success).not.toHaveBeenCalled();
    // The busy state is cleared: Save is a labelled, usable button again.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(routerMock.refresh).not.toHaveBeenCalled();
  });

  it('shows nothing when the rejection is the redirect to sign-in', async () => {
    actions.createSavedViewAction.mockRejectedValue(signInRedirect());
    const user = userEvent.setup();
    render(table());
    await openSaveView(user);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(actions.createSavedViewAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it('still shows the answer the server gave', async () => {
    actions.createSavedViewAction.mockResolvedValue({
      ok: false,
      error: { message: 'A view with that name already exists.' },
    });
    const user = userEvent.setup();
    render(table());
    await openSaveView(user);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('A view with that name already exists.'),
    );
  });
});

describe('Delete view when the request gets no answer', () => {
  it('stops spinning and says the view was not deleted', async () => {
    actions.deleteSavedViewAction.mockRejectedValue(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    render(table());
    await user.click(await openDeleteView(user));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(DELETE_FAILED));
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    expect(toastMock.success).not.toHaveBeenCalled();
    // The question stays open with a usable button, so the member can try again.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete view' })).toBeEnabled());
    expect(routerMock.refresh).not.toHaveBeenCalled();
  });

  it('shows nothing when the rejection is the redirect to sign-in', async () => {
    actions.deleteSavedViewAction.mockRejectedValue(signInRedirect());
    const user = userEvent.setup();
    render(table());
    await user.click(await openDeleteView(user));

    await waitFor(() => expect(actions.deleteSavedViewAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete view' })).toBeEnabled());
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it('still deletes when the server answers', async () => {
    actions.deleteSavedViewAction.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(table());
    await user.click(await openDeleteView(user));

    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith('Saved view "Beakers" deleted.'),
    );
    expect(routerMock.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('A page older than the server (B40, slice 2)', () => {
  /** What a Server Action call rejects with when a deploy no longer has it. */
  function outOfDate(): Error {
    return Object.assign(new Error('Server Action "7f00aa" was not found on the server.'), {
      name: 'UnrecognizedActionError',
    });
  }

  it('says to reload instead of to check the connection', async () => {
    actions.createSavedViewAction.mockRejectedValue(outOfDate());
    const user = userEvent.setup();
    render(table());
    await openSaveView(user);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "StockPilot was updated since this page was opened, so we couldn't save the view. Reload the page, then try again.",
      ),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  });
});

describe('Sharing a view when the request gets no answer (B40, slice 2)', () => {
  it('stops spinning and says the view was not shared', async () => {
    actions.toggleSavedViewShareAction.mockRejectedValue(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    render(table());
    const share = screen.getByRole('button', { name: /share.*Beakers|Beakers.*share/i });
    await user.click(share);

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "We couldn't share the view. Check your connection and try again.",
      ),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(routerMock.refresh).not.toHaveBeenCalled();
    await waitFor(() => expect(share).toBeEnabled());
  });

  it('shows nothing when the rejection is the redirect to sign-in', async () => {
    actions.toggleSavedViewShareAction.mockRejectedValue(signInRedirect());
    const user = userEvent.setup();
    render(table());
    const share = screen.getByRole('button', { name: /share.*Beakers|Beakers.*share/i });
    await user.click(share);

    await waitFor(() => expect(actions.toggleSavedViewShareAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(share).toBeEnabled());
    expect(toastMock.error).not.toHaveBeenCalled();
  });
});

describe('Applying a view when the warehouse switch gets no answer (B40, slice 2)', () => {
  it('says the view was not applied and leaves the page where it is', async () => {
    actions.setActiveWarehouseAction.mockRejectedValue(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    render(table());
    await user.click(screen.getByRole('button', { name: 'Apply view Beakers' }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "We couldn't apply the view. Check your connection and try again.",
      ),
    );
    expect(routerMock.replace).not.toHaveBeenCalled();
    expect(routerMock.refresh).not.toHaveBeenCalled();
  });
});
