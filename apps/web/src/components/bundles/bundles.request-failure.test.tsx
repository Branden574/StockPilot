import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// B40: the bundle screens set a busy state, awaited the action and cleared
// the state only when it answered (or cleared it and said nothing). A call
// that got no answer (offline, a dropped connection, a server failure, a
// deploy) left the spinner on for good, or stopped with no message.

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/server/actions/bundles', () => ({
  archiveBundleAction: vi.fn(),
  assembleBundleAction: vi.fn(),
  createBundleAction: vi.fn(),
  distributeBundleAction: vi.fn(),
  previewBundleDistributionAction: vi.fn(),
  restoreBundleAction: vi.fn(),
  updateBundleAction: vi.fn(),
}));
// The search picker has its own suite; here one button adds a component.
vi.mock('./bundle-component-picker', () => ({
  COMPONENT_SEARCH_DEBOUNCE_MS: 0,
  BundleComponentPicker: ({ onAdd }: { onAdd: (item: unknown) => void }) => (
    <button type="button" onClick={() => onAdd({ id: 'i-1', sku: 'PEN-2', name: 'Pencil No. 2' })}>
      Add a pencil
    </button>
  ),
}));

import { toast } from 'sonner';

import {
  archiveBundleAction,
  assembleBundleAction,
  createBundleAction,
  distributeBundleAction,
  previewBundleDistributionAction,
  restoreBundleAction,
  updateBundleAction,
} from '@/server/actions/bundles';
import { offline, outOfDate } from '@/test/rejected-request';

import { ArchiveBundleButton } from './archive-bundle-button';
import { AssembleBundleModal } from './assemble-bundle-modal';
import { BundleForm } from './bundle-form';
import { DistributeBundleModal } from './distribute-bundle-modal';
import { RestoreBundleButton } from './restore-bundle-button';

const WAREHOUSES = [{ id: 'w1', name: 'Main' }];

beforeEach(() => vi.clearAllMocks());

describe('Archive and Restore when the request gets no answer', () => {
  it('Archive says to try again, keeps the question open, and works again', async () => {
    vi.mocked(archiveBundleAction).mockRejectedValueOnce(offline());
    render(<ArchiveBundleButton bundleId="b-1" bundleName="Science Kit" />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't archive the bundle. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Archive' })).toBeEnabled(),
    );
  });

  it('Restore says to try again, keeps the question open, and works again', async () => {
    vi.mocked(restoreBundleAction).mockRejectedValueOnce(offline());
    render(<RestoreBundleButton bundleId="b-1" bundleName="Science Kit" />);
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't restore the bundle. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeEnabled(),
    );
  });
});

describe('Assemble when the request gets no answer', () => {
  it("says to check the bundle's stock, stays open, and Assemble works again", async () => {
    vi.mocked(assembleBundleAction).mockRejectedValueOnce(offline());
    render(<AssembleBundleModal bundleId="b-1" bundleName="Science Kit" warehouses={WAREHOUSES} />);
    fireEvent.click(screen.getByRole('button', { name: 'Assemble more' }));
    fireEvent.click(screen.getByRole('button', { name: 'Assemble' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the kits were assembled. Check the bundle's stock before trying again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Assemble' })).toBeEnabled());
  });
});

describe('the bundle form when the request gets no answer', () => {
  const initial = {
    id: 'b-1',
    name: 'Kit',
    sku: 'KIT-1',
    description: null,
    preassemblyEnabled: false,
    components: [
      { itemId: 'i-1', itemName: 'Pencil No. 2', itemSku: 'PEN-2', quantity: 1, isOptional: false },
    ],
  };

  it('Save changes says to try again and stays on the form', async () => {
    vi.mocked(updateBundleAction).mockRejectedValueOnce(offline());
    render(<BundleForm initial={initial} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't save the bundle. Check your connection and try again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
  });

  it('Save changes on a page older than the server says to reload', async () => {
    vi.mocked(updateBundleAction).mockRejectedValueOnce(outOfDate());
    render(<BundleForm initial={initial} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "StockPilot was updated since this page was opened, so we couldn't save the bundle. Reload the page, then try again.",
      ),
    );
  });

  it('Create bundle says to check the list of bundles and stays on the form', async () => {
    vi.mocked(createBundleAction).mockRejectedValueOnce(offline());
    render(<BundleForm />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Kit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a pencil' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create bundle' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the bundle was created. Check the list of bundles before trying again.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create bundle' })).toBeEnabled(),
    );
  });
});

describe('Distribute when a request gets no answer', () => {
  const PREVIEW = {
    fromPhantom: 1,
    fromComponents: 0,
    components: [],
    hasShortage: false,
    totalShortageItems: 0,
    totalShortageUnits: 0,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(previewBundleDistributionAction).mockResolvedValue({
      ok: true,
      data: PREVIEW,
    } as never);
  });
  afterEach(() => vi.useRealTimers());

  /** Drain the 200ms debounce plus the awaited action. */
  async function settle() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
  }

  function open() {
    render(<DistributeBundleModal bundleId="b-1" bundleName="Field Kit" warehouses={WAREHOUSES} />);
    fireEvent.click(screen.getByRole('button', { name: /^distribute$/i }));
  }

  it('the preview stops calculating and says to try again', async () => {
    vi.mocked(previewBundleDistributionAction).mockReset();
    vi.mocked(previewBundleDistributionAction).mockRejectedValueOnce(offline());
    open();
    await settle();
    expect(toast.error).toHaveBeenCalledWith(
      "We couldn't calculate the preview. Check your connection and try again.",
    );
    expect(screen.queryByText(/Calculating preview/i)).toBeNull();
  });

  it("Distribute says to check the bundle's distributions, stays open, and works again", async () => {
    vi.mocked(distributeBundleAction).mockRejectedValueOnce(offline());
    open();
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Distribute 1 kit' }));
    });
    expect(toast.error).toHaveBeenCalledWith(
      "We couldn't confirm that the kits were distributed. Check the bundle's distributions before trying again.",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Distribute 1 kit' })).toBeEnabled();
  });
});
