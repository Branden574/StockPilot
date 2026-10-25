import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Add more sizes dialog from an edit page (P4.A1, matrix W-IT-03): its
// size chips are the form's chips, 44 px on a phone and with the shared chip's
// touch area on a coarse pointer (P2.2 hand-off), and picking a size still
// adds its own On hand box.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/server/actions/inventory', () => ({
  bulkCreateSizedVariantsAction: vi.fn(),
}));

import { APPAREL_ALPHA_SIZES } from '@stockpilot/core';

import { AddSizedVariantsButton } from './add-sized-variants-button';

const SOURCE = {
  name: 'Team Jersey - M',
  sku: 'JER-M',
  barcode: null,
  description: null,
  categoryId: 'cat-1',
  supplierId: null,
  warehouseId: 'wh-1',
  charterId: null,
  primaryLocationId: null,
  binLocation: null,
  retailPrice: 0,
  unitCost: 0,
  reorderPoint: 0,
  reorderQuantity: 0,
};

beforeEach(() => vi.clearAllMocks());

describe('AddSizedVariantsButton: the size chips on a touch screen', () => {
  it('are 44 px on a phone, carry the shared touch area on a coarse pointer, and still pick a size', async () => {
    const user = userEvent.setup();
    render(<AddSizedVariantsButton source={SOURCE} />);
    await user.click(screen.getByRole('button', { name: 'Add more sizes' }));
    const dialog = await screen.findByRole('dialog');
    const group = within(dialog).getByRole('group', { name: 'Sizes' });
    expect((group.getAttribute('class') ?? '').split(/\s+/)).toContain('gap-2');
    const large = within(group).getByRole('button', { name: 'L' });
    expect((large.getAttribute('class') ?? '').split(/\s+/)).toEqual(
      expect.arrayContaining([
        'relative',
        'before:min-h-11',
        'before:min-w-11',
        "max-sm:before:content-['']",
        "pointer-coarse:before:content-['']",
        'max-sm:h-11',
        'max-sm:min-w-11',
      ]),
    );
    expect(large).toHaveAttribute('aria-pressed', 'false');
    await user.click(large);
    expect(large).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(dialog).getByRole('spinbutton', { name: 'On hand for size L' }),
    ).toBeInTheDocument();
  });
});

// B27: the dialog offered the nine apparel letters whatever the item, so every
// size of a Shoe was refused by the server as not a size in its scale, and a
// new size of a grouped item landed ungrouped (a sized row with no group).
describe('AddSizedVariantsButton: the sizes of the scale, and the same group', () => {
  async function openAndCreate(
    props: Partial<Parameters<typeof AddSizedVariantsButton>[0]>,
    pickSize: string,
  ) {
    const { bulkCreateSizedVariantsAction } = await import('@/server/actions/inventory');
    vi.mocked(bulkCreateSizedVariantsAction).mockResolvedValue({
      ok: true,
      data: { created: 1, ids: ['new-1'] },
    } as never);
    const user = userEvent.setup();
    render(<AddSizedVariantsButton source={SOURCE} {...props} />);
    await user.click(screen.getByRole('button', { name: 'Add more sizes' }));
    const dialog = await screen.findByRole('dialog');
    const group = within(dialog).getByRole('group', { name: 'Sizes' });
    // The chips on offer, read while the dialog is open (a save closes it).
    const offered = within(group)
      .getAllByRole('button')
      .map((b) => b.textContent);
    await user.click(within(group).getByRole('button', { name: pickSize }));
    await user.click(within(dialog).getByRole('button', { name: 'Create variants' }));
    expect(bulkCreateSizedVariantsAction).toHaveBeenCalledTimes(1);
    return {
      offered,
      payload: vi.mocked(bulkCreateSizedVariantsAction).mock.calls[0]![0] as Record<
        string,
        unknown
      >,
    };
  }

  it("offers the sizes it is given (the item's shoe scale) instead of the apparel letters", async () => {
    const { offered, payload } = await openAndCreate({ sizes: ['9', '9.5', '10'] }, '9.5');
    expect(offered).toEqual(['9', '9.5', '10']);
    expect(payload.variants).toEqual([{ size: '9.5', quantity: 0 }]);
  });

  it('falls back to the apparel letters when it is given no sizes', async () => {
    const { offered } = await openAndCreate({ sizes: [] }, 'XL');
    expect(offered).toEqual([...APPAREL_ALPHA_SIZES]);
  });

  it('puts a new size of a grouped item in the same group', async () => {
    const grouped = await openAndCreate(
      { source: { ...SOURCE, groupId: '7a1f0c3e-0000-4000-8000-000000000001' } },
      'L',
    );
    expect(grouped.payload.groupId).toBe('7a1f0c3e-0000-4000-8000-000000000001');
  });

  it('sends no group for an ungrouped item', async () => {
    const plain = await openAndCreate({}, 'L');
    expect('groupId' in plain.payload).toBe(false);
  });
});
