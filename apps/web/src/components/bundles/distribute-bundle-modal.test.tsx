import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const { mockPreviewAction, mockDistributeAction, mockToast } = vi.hoisted(() => ({
  mockPreviewAction: vi.fn(),
  mockDistributeAction: vi.fn(),
  mockToast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock('@/server/actions/bundles', () => ({
  previewBundleDistributionAction: mockPreviewAction,
  distributeBundleAction: mockDistributeAction,
}));
vi.mock('sonner', () => ({ toast: mockToast }));

import { DistributeBundleModal } from './distribute-bundle-modal';

const PREVIEW = {
  fromPhantom: 1,
  fromComponents: 0,
  components: [],
  hasShortage: false,
  totalShortageItems: 0,
  totalShortageUnits: 0,
};

const CALCULATING = /Calculating preview/i;

function renderModal() {
  return render(
    <DistributeBundleModal
      bundleId="b-1"
      bundleName="Field Kit"
      warehouses={[{ id: 'w1', name: 'Main' }]}
    />,
  );
}

/** Drain the 200ms debounce plus the awaited action. */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
}

/** Open the dialog and let the initial (quantity=1) preview land. */
async function openAndSettle() {
  fireEvent.click(screen.getByRole('button', { name: /^distribute$/i }));
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  mockPreviewAction.mockReset();
  mockPreviewAction.mockResolvedValue({ ok: true, data: PREVIEW });
  mockDistributeAction.mockReset();
  mockToast.error.mockReset();
  mockToast.success.mockReset();
});

describe('DistributeBundleModal — preview spinner lifecycle', () => {
  it('clears the spinner when the quantity goes invalid mid-debounce', async () => {
    renderModal();
    await openAndSettle();
    expect(screen.getByText(/from pre-assembled stock/i)).toBeInTheDocument();

    const qty = screen.getByLabelText(/quantity/i);

    // Typing a new quantity arms a fresh 200ms debounce and flips `previewing`
    // on. The last good preview is still on screen, so the spinner stays hidden
    // (PreviewBlock only spins when previewing AND there is nothing to show).
    fireEvent.change(qty, { target: { value: '5' } });
    expect(screen.queryByText(CALCULATING)).not.toBeInTheDocument();

    // Now clear the box BEFORE that timer fires. The effect cleanup aborts the
    // debounce, so the callback that would have switched `previewing` back off
    // never runs — and the invalid branch nulls the preview. That combination is
    // exactly what left "Calculating preview…" spinning on an empty box forever.
    fireEvent.change(qty, { target: { value: '' } });
    await settle();

    expect(screen.queryByText(CALCULATING)).not.toBeInTheDocument();
    // No stale preview either, and nothing submittable.
    expect(screen.queryByText(/from pre-assembled stock/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Distribute .* kits?$/i })).toBeDisabled();

    // The valid path still works afterwards — the reset must not have wedged it.
    fireEvent.change(qty, { target: { value: '3' } });
    await settle();
    expect(mockPreviewAction).toHaveBeenLastCalledWith({
      id: 'b-1',
      quantity: 3,
      warehouseId: 'w1',
    });
    expect(screen.getByText(/from pre-assembled stock/i)).toBeInTheDocument();
  });

  it('still spins while a genuinely in-flight preview has nothing to show yet', async () => {
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: /^distribute$/i }));

    // Debounce armed, no preview yet: this is the state the spinner exists for,
    // so a fix that simply stopped setting `previewing` would fail here.
    expect(screen.getByText(CALCULATING)).toBeInTheDocument();

    await settle();

    expect(mockPreviewAction).toHaveBeenCalledWith({
      id: 'b-1',
      quantity: 1,
      warehouseId: 'w1',
    });
    expect(screen.queryByText(CALCULATING)).not.toBeInTheDocument();
    expect(screen.getByText(/from pre-assembled stock/i)).toBeInTheDocument();
  });
});

describe('DistributeBundleModal — fields and the shortage confirmation (redesign P4.D2)', () => {
  const SHORT = {
    fromPhantom: 0,
    fromComponents: 2,
    components: [
      {
        itemId: 'i-1',
        itemName: 'Goggles',
        itemSku: 'GOG',
        perBundleQty: 1,
        isOptional: false,
        needed: 2,
        available: 1,
        drawnFromComponents: 1,
        shortage: 1,
      },
    ],
    hasShortage: true,
    totalShortageItems: 1,
    totalShortageUnits: 1,
  };

  it('names the Warehouse and Linked event pickers by their labels', async () => {
    render(
      <DistributeBundleModal
        bundleId="b-1"
        bundleName="Field Kit"
        warehouses={[{ id: 'w1', name: 'Main' }]}
        upcomingEvents={[{ id: 'e1', title: 'Science fair', startsAt: '2026-10-20T15:00:00Z' }]}
      />,
    );
    await openAndSettle();
    expect(screen.getByLabelText('Warehouse')).toHaveTextContent('Main');
    expect(screen.getByLabelText('Linked event (optional)')).toHaveTextContent('None');
    expect(screen.getByLabelText('Quantity')).toHaveValue(1);
    expect(screen.getByLabelText('Notes (optional)')).toBeInTheDocument();
  });

  it('a shortage turns the button into Distribute with shortage, marks the line with words, and sends allowShortage', async () => {
    mockPreviewAction.mockResolvedValue({ ok: true, data: SHORT });
    mockDistributeAction.mockResolvedValue({ ok: true, data: {} });
    renderModal();
    await openAndSettle();

    expect(screen.getByText('2 kits from individual components')).toBeInTheDocument();
    const short = screen.getByText('1 short');
    // An icon and the words, never the old warning-sign glyph.
    expect(short.querySelector('svg')).not.toBeNull();
    expect(short.textContent).not.toContain('⚠');
    expect(
      screen.getByText(
        /Distribution will record 1 missing unit as a shortage marker\. Confirm to proceed\./,
      ),
    ).toBeInTheDocument();

    const submit = screen.getByRole('button', { name: 'Distribute with shortage' });
    expect(submit).toBeEnabled();
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(mockDistributeAction).toHaveBeenCalledWith({
      id: 'b-1',
      quantity: 1,
      warehouseId: 'w1',
      scheduleEventId: null,
      notes: null,
      allowShortage: true,
    });
    expect(mockToast.success).toHaveBeenCalledWith(
      'Distributed 1 Field Kit kit (with shortage logged).',
    );
  });

  it('without a shortage the button reads Distribute N kit(s) and sends allowShortage false', async () => {
    mockDistributeAction.mockResolvedValue({ ok: true, data: {} });
    renderModal();
    await openAndSettle();
    const submit = screen.getByRole('button', { name: 'Distribute 1 kit' });
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(mockDistributeAction).toHaveBeenCalledWith(
      expect.objectContaining({ allowShortage: false }),
    );
    expect(mockToast.success).toHaveBeenCalledWith('Distributed 1 Field Kit kit.');
  });
});

describe('DistributeBundleModal: the warehouse it starts on', () => {
  const WAREHOUSES = [
    { id: 'w0', name: 'East Annex' },
    { id: 'w1', name: 'Main' },
  ];

  async function openOn(preferredWarehouseId?: string | null) {
    render(
      <DistributeBundleModal
        bundleId="b-1"
        bundleName="Field Kit"
        warehouses={WAREHOUSES}
        preferredWarehouseId={preferredWarehouseId}
      />,
    );
    await openAndSettle();
  }

  it('starts on the warehouse that holds the finished kits', async () => {
    await openOn('w1');
    expect(screen.getByRole('combobox', { name: /warehouse/i })).toHaveTextContent('Main');
    expect(mockPreviewAction).toHaveBeenLastCalledWith(expect.objectContaining({ warehouseId: 'w1' }));
  });

  it('starts on the first warehouse when the kit has no finished stock', async () => {
    await openOn(null);
    expect(screen.getByRole('combobox', { name: /warehouse/i })).toHaveTextContent('East Annex');
  });

  it('starts on the first warehouse when the kit sits where this member has no access', async () => {
    await openOn('w-not-listed');
    expect(screen.getByRole('combobox', { name: /warehouse/i })).toHaveTextContent('East Annex');
  });

  function modal(preferredWarehouseId: string | null) {
    return (
      <DistributeBundleModal
        bundleId="b-1"
        bundleName="Field Kit"
        warehouses={WAREHOUSES}
        preferredWarehouseId={preferredWarehouseId}
      />
    );
  }

  it('follows the page when kits are assembled after it loaded (same visit, no reload)', async () => {
    const { rerender } = render(modal(null));
    rerender(modal('w1'));
    await openAndSettle();
    expect(screen.getByRole('combobox', { name: /warehouse/i })).toHaveTextContent('Main');
    expect(mockPreviewAction).toHaveBeenLastCalledWith(expect.objectContaining({ warehouseId: 'w1' }));
  });

  it('keeps a warehouse the person picked when the page then refreshes', async () => {
    const { rerender } = render(modal(null));
    await openAndSettle();
    const select = screen.getByRole('combobox', { name: /warehouse/i });
    fireEvent.keyDown(select, { key: 'ArrowDown' });
    await settle();
    fireEvent.click(screen.getByRole('option', { name: 'Main' }));
    await settle();
    rerender(modal('w0'));
    expect(screen.getByRole('combobox', { name: /warehouse/i })).toHaveTextContent('Main');
  });
});
