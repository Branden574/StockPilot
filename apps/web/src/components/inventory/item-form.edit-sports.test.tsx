import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// B27: an EDIT asks for what a Sports category requires, as a create does.
//
// InventoryService.update() now refuses an edit that leaves a required size,
// size system or jersey number missing (only what the edit itself introduces:
// a row saved before the rule keeps saving an unrelated edit). The Edit item
// and Books pages now pass the sports columns, and the form shows the boxes
// that answer the rule, checks it before sending, and puts a server refusal
// under the box it names. Books New/Edit get the same boxes, without the size
// chips or the product group (the sized path makes products, never books).
// ---------------------------------------------------------------------------

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), message: vi.fn() },
}));

vi.mock('@/server/actions/inventory', () => ({
  createItemAction: vi.fn(),
  updateItemAction: vi.fn(),
  bulkCreateSizedVariantsAction: vi.fn(),
  findGroupCandidatesAction: vi.fn(async () => ({ ok: true, data: [] })),
}));

vi.mock('@/server/actions/item-images', () => ({
  createImageUploadAction: vi.fn(),
  recordImageAction: vi.fn(),
}));

vi.mock('@/server/actions/tags', () => ({
  setItemTagsAction: vi.fn(async () => ({ ok: true, data: null })),
}));

import { DEFAULT_SUBCATEGORY_PROFILES } from '@stockpilot/core';

import { createItemAction, updateItemAction } from '@/server/actions/inventory';
import { toast } from 'sonner';

import { ItemForm, type ItemFormDefaults } from './item-form';

type Category = Parameters<typeof ItemForm>[0]['categories'][number];

const ITEM_ID = '99999999-9999-9999-9999-999999999999';
const PLAIN_ID = '00000000-0000-0000-0000-00000000000a';
const JERSEYS_ID = '22222222-2222-2222-2222-222222222222';
const SHOES_ID = '11111111-1111-1111-1111-111111111111';
const SINGLETS_ID = '33333333-3333-3333-3333-333333333333';
const WAREHOUSE_ID = '66666666-6666-6666-6666-666666666666';
const APPAREL_SCALE = '5ca1e000-0000-0000-0000-000000000001';
const SHOE_SCALE = '5ca1e000-0000-0000-0000-000000000002';

const PLAIN: Category = { id: PLAIN_ID, name: 'Paper', supports_sizes: true };

const JERSEYS: Category = {
  id: JERSEYS_ID,
  name: 'Jerseys',
  supports_sizes: true,
  sports_subcategory_key: 'jerseys',
  tracking_mode: 'NUMBERED_VARIANT',
  size_scale_id: APPAREL_SCALE,
};

/** A shoe category on a scale that sets NO size system: one must be picked. */
const SHOES: Category = {
  id: SHOES_ID,
  name: 'Shoes',
  supports_sizes: true,
  sports_subcategory_key: 'shoes',
  size_scale_id: SHOE_SCALE,
};

/** A second category that requires a size, on the same letter scale. */
const UNIFORMS: Category = {
  id: '44444444-4444-4444-4444-444444444444',
  name: 'Uniforms',
  supports_sizes: true,
  sports_subcategory_key: 'uniforms',
  size_scale_id: APPAREL_SCALE,
};

/** A subcategory with no scale of its own: it takes its parent's (the server's rule). */
const RUNNING_ID = '55555555-5555-5555-5555-555555555555';
const RUNNING: Category = {
  id: RUNNING_ID,
  name: 'Running shoes',
  supports_sizes: true,
  parent_id: SHOES_ID,
  sports_subcategory_key: 'shoes',
};

/** A custom subcategory that requires a jersey number. */
const SINGLETS: Category = {
  id: SINGLETS_ID,
  name: 'Singlets',
  sports_subcategory_key: 'custom_singlets',
  tracking_profile: {
    ...DEFAULT_SUBCATEGORY_PROFILES.jerseys,
    key: 'custom_singlets',
    label: 'Singlets',
    requiredAttributes: ['jersey_number'],
  },
};

const SIZE_SCALES = {
  [APPAREL_SCALE]: ['S', 'M', 'L'].map((value) => ({ value, isHalf: false })),
  [SHOE_SCALE]: ['9', '10', '11'].map((value) => ({ value, isHalf: false })),
};

function renderForm(opts: {
  defaults?: ItemFormDefaults;
  categories?: Category[];
  sportsEnabled?: boolean;
  itemType?: 'product' | 'book';
  edit?: boolean;
}) {
  const edit = opts.edit ?? true;
  return render(
    <ItemForm
      defaults={{
        ...(edit ? { id: ITEM_ID } : {}),
        name: 'Wildcats home',
        warehouseId: WAREHOUSE_ID,
        ...opts.defaults,
      }}
      categories={opts.categories ?? [PLAIN, JERSEYS, SHOES, SINGLETS, UNIFORMS, RUNNING]}
      itemType={opts.itemType}
      sportsEnabled={opts.sportsEnabled ?? true}
      sizeScales={SIZE_SCALES}
      sizeScaleSystems={{ [APPAREL_SCALE]: null, [SHOE_SCALE]: null }}
      locations={[]}
      suppliers={[]}
      warehouses={[{ id: WAREHOUSE_ID, name: 'Main' }]}
      warehouseCharters={[]}
      charters={[]}
      warehouseLabel="Warehouse"
      charterLabel="Charter"
    />,
  );
}

async function pick(user: ReturnType<typeof userEvent.setup>, trigger: RegExp, option: string) {
  await user.click(screen.getByRole('combobox', { name: trigger }));
  await user.click(
    within(await screen.findByRole('listbox')).getByRole('option', { name: option }),
  );
}

function sentPatch(): Record<string, unknown> {
  expect(updateItemAction).toHaveBeenCalledTimes(1);
  const [id, patch] = vi.mocked(updateItemAction).mock.calls[0] as [
    string,
    Record<string, unknown>,
  ];
  expect(id).toBe(ITEM_ID);
  return patch;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(updateItemAction).mockResolvedValue({ ok: true, data: { id: ITEM_ID } } as never);
});

describe('ItemForm edit: the boxes a Sports category asks for', () => {
  it('shows an older Jersey without a size a required Size box, and still saves an unrelated edit', async () => {
    renderForm({ defaults: { categoryId: JERSEYS_ID } });
    // Required (no "(optional)"), beside the size system and the number.
    expect(screen.getByLabelText('Size')).toHaveValue('');
    expect(screen.getByRole('combobox', { name: /^Size system/ })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Jersey number/)).toBeInTheDocument();

    // The row predates the rule: its missing size was already missing, so the
    // edit is not refused, here or on the server.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    expect(sentPatch().variantSize).toBeUndefined();
  });

  it('refuses a move into Jerseys without a size, under the Size box, before any request', async () => {
    renderForm({ defaults: { categoryId: PLAIN_ID } });
    expect(screen.queryByLabelText(/^Size$/)).not.toBeInTheDocument();

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await pick(user, /^Category/, 'Jerseys');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Enter a size.')).toBeInTheDocument();
    expect(screen.getByLabelText('Size')).toHaveAttribute('aria-invalid', 'true');
    expect(updateItemAction).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('Size'), 'M');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    expect(sentPatch()).toMatchObject({ categoryId: JERSEYS_ID, variantSize: 'M' });
  });

  it('clears the stored size when the Size box is emptied and the category does not require one (N42)', async () => {
    renderForm({ defaults: { categoryId: PLAIN_ID, variantSize: 'M' } });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.clear(screen.getByLabelText(/^Size\s*(\(optional\))?$/));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    // Sent as null, so "Item updated." is true: the size is gone.
    expect(sentPatch().variantSize).toBeNull();
  });

  it('does not let an emptied Size box pass as saved when the category requires a size (N42)', async () => {
    renderForm({ defaults: { categoryId: JERSEYS_ID, variantSize: 'M' } });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.clear(screen.getByLabelText('Size'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Enter a size.')).toBeInTheDocument();
    expect(updateItemAction).not.toHaveBeenCalled();
  });

  it('sends nothing for the size when the box was empty and stays empty', async () => {
    renderForm({ defaults: { categoryId: PLAIN_ID, variantSize: 'M' } });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    expect(sentPatch().variantSize).toBe('M');
  });

  it('asks for a size system when a sized item moves into Shoes on a scale that sets none', async () => {
    renderForm({ defaults: { categoryId: PLAIN_ID, variantSize: '10' } });
    expect(screen.queryByRole('combobox', { name: /^Size system/ })).not.toBeInTheDocument();

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await pick(user, /^Category/, 'Shoes');
    // Required here: the scale sets no system, so no "(optional)".
    const systemBox = screen.getByRole('combobox', { name: 'Size system' });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(
      await screen.findByText("Pick a size system, such as US Men's, UK or EU."),
    ).toBeInTheDocument();
    expect(systemBox).toHaveAttribute('aria-invalid', 'true');
    expect(updateItemAction).not.toHaveBeenCalled();

    await pick(user, /^Size system/, "US Men's");
    await waitFor(() =>
      expect(
        screen.queryByText("Pick a size system, such as US Men's, UK or EU."),
      ).not.toBeInTheDocument(),
    );
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    expect(sentPatch()).toMatchObject({ categoryId: SHOES_ID, variantSizeSystem: 'US_MENS' });
  });

  it('shows the size system the row carries, and offers no way to clear it (the server never does)', async () => {
    renderForm({
      defaults: { categoryId: SHOES_ID, variantSize: '10', variantSizeSystem: 'US_WOMENS' },
    });
    const systemBox = screen.getByRole('combobox', { name: 'Size system' });
    expect(systemBox).toHaveTextContent("US Women's");

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(systemBox);
    const options = within(await screen.findByRole('listbox'))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).not.toContain('—');
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    expect(sentPatch().variantSizeSystem).toBe('US_WOMENS');
  });

  it('shows the jersey number the row carries and sends a changed one', async () => {
    renderForm({ defaults: { categoryId: JERSEYS_ID, variantSize: 'M', jerseyNumber: '07' } });
    const number = screen.getByLabelText(/^Jersey number/);
    expect(number).toHaveValue('07');

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.clear(number);
    await user.type(number, '#23');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    expect(sentPatch().jerseyNumber).toBe('23');
  });

  it('asks for the number a custom subcategory requires when an item moves into it', async () => {
    renderForm({ defaults: { categoryId: PLAIN_ID } });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await pick(user, /^Category/, 'Singlets');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Enter a jersey number, 1 to 4 digits.')).toBeInTheDocument();
    expect(screen.getByLabelText('Jersey number')).toHaveAttribute('aria-invalid', 'true');
    expect(updateItemAction).not.toHaveBeenCalled();
  });

  it("puts the server's refusal under the box it names", async () => {
    const message = 'Size is required for Jerseys: enter a size.';
    vi.mocked(updateItemAction).mockResolvedValue({
      ok: false,
      error: {
        code: 'validation_error',
        message,
        details: { code: 'SHOE_SIZE_REQUIRED', field: 'variantSize', reason: 'required_attribute' },
      },
    } as never);
    renderForm({ defaults: { categoryId: JERSEYS_ID, variantSize: 'M' } });

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByLabelText('Size')).toHaveAttribute('aria-invalid', 'true');
  });

  it('adds no box and refuses nothing while the Sports module is off', async () => {
    renderForm({ defaults: { categoryId: JERSEYS_ID }, sportsEnabled: false });
    expect(screen.queryByLabelText(/^Size$/)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /^Size system/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Jersey number/)).not.toBeInTheDocument();

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
  });

  it("leaves a plain item's edit form as it was: no size, size system or number boxes", () => {
    renderForm({ defaults: { categoryId: PLAIN_ID } });
    expect(screen.queryByLabelText(/^Size/)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /^Size system/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Jersey number/)).not.toBeInTheDocument();
  });
});

// The integrator decision (2026-10-25) the server applies: each value is
// checked when it changed OR the row moves to another category.
describe('ItemForm edit: a move is judged by the landing category', () => {
  const NUMBERED = {
    categoryId: JERSEYS_ID,
    variantSize: '10',
    variantSizeSystem: 'US_MENS' as const,
    jerseyNumber: '07',
  };

  it('refuses a numbered item moved into Shoes under the number box, and saves it once the number is cleared', async () => {
    renderForm({ defaults: NUMBERED });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await pick(user, /^Category/, 'Shoes');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(
      await screen.findByText(
        'This product type does not use numbers. Clear the number to save the item here.',
      ),
    ).toBeInTheDocument();
    const number = screen.getByLabelText(/^Jersey number/);
    expect(number).toHaveAttribute('aria-invalid', 'true');
    expect(updateItemAction).not.toHaveBeenCalled();

    await user.clear(number);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    // The emptied box CLEARS the number (an empty box otherwise sends nothing).
    expect(sentPatch()).toMatchObject({ categoryId: SHOES_ID, jerseyNumber: null });
  });

  it('keeps a number the row already carries when it stays in its category', async () => {
    renderForm({ defaults: { ...NUMBERED, categoryId: SHOES_ID } });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    expect(sentPatch().jerseyNumber).toBe('07');
  });

  it('asks a sizeless item moved between two categories that both require a size for one', async () => {
    renderForm({ defaults: { categoryId: JERSEYS_ID } });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await pick(user, /^Category/, 'Uniforms');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Enter a size.')).toBeInTheDocument();
    expect(updateItemAction).not.toHaveBeenCalled();
  });

  it('clears the number when its box is emptied, and sends nothing for an empty box on a row without one', async () => {
    const { unmount } = renderForm({
      defaults: { categoryId: JERSEYS_ID, variantSize: 'M', jerseyNumber: '07' },
    });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.clear(screen.getByLabelText(/^Jersey number/));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    expect(sentPatch().jerseyNumber).toBeNull();
    unmount();
    vi.mocked(updateItemAction).mockClear();

    renderForm({ defaults: { categoryId: JERSEYS_ID, variantSize: 'M' } });
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateItemAction).toHaveBeenCalledTimes(1));
    expect(sentPatch().jerseyNumber).toBeUndefined();
  });
});

// B27: the size chips read the scale the server checks a size run against,
// the category's own ELSE its parent's. They read the category's own only, so
// a subcategory under Shoes offered apparel letters the server refused.
describe("ItemForm size chips: the scale the server checks, the parent's too", () => {
  it("offers the parent's shoe sizes on a new item in a subcategory with no scale of its own", () => {
    renderForm({ edit: false, defaults: { categoryId: RUNNING_ID } });
    expect(screen.getByRole('button', { name: '10' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'M' })).not.toBeInTheDocument();
  });

  it('offers the same sizes in "Add more sizes", and puts a new size of a grouped item in its group', async () => {
    const { bulkCreateSizedVariantsAction } = await import('@/server/actions/inventory');
    vi.mocked(bulkCreateSizedVariantsAction).mockResolvedValue({
      ok: true,
      data: { created: 1, ids: ['new-1'] },
    } as never);
    const GROUP_ID = '7a1f0c3e-0000-4000-8000-000000000001';
    renderForm({
      defaults: {
        categoryId: RUNNING_ID,
        variantSize: '10',
        variantSizeSystem: 'US_MENS',
        groupId: GROUP_ID,
      },
    });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: 'Add more sizes' }));
    const dialog = await screen.findByRole('dialog');
    const sizes = within(dialog).getByRole('group', { name: 'Sizes' });
    expect(
      within(sizes)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['9', '10', '11']);
    await user.click(within(sizes).getByRole('button', { name: '11' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create variants' }));
    await waitFor(() => expect(bulkCreateSizedVariantsAction).toHaveBeenCalledTimes(1));
    expect(vi.mocked(bulkCreateSizedVariantsAction).mock.calls[0]![0]).toMatchObject({
      categoryId: RUNNING_ID,
      groupId: GROUP_ID,
      variants: [{ size: '11', quantity: 0 }],
    });
  });
});

describe('ItemForm books in a Sports category', () => {
  it('asks a new book for the size the category requires, with no size chips or product group', async () => {
    renderForm({ edit: false, itemType: 'book', defaults: { categoryId: JERSEYS_ID } });
    const panel = screen.getByTestId('sports-fields');
    expect(within(panel).getByLabelText('Size')).toBeInTheDocument();
    expect(within(panel).queryByLabelText(/^Team/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'M' })).not.toBeInTheDocument();

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByRole('button', { name: /create item/i }));
    expect(await within(panel).findByText('Enter a size.')).toBeInTheDocument();
    expect(createItemAction).not.toHaveBeenCalled();
  });

  it('offers no "Add sibling sizes" on a book: the sized path makes products, never books', () => {
    renderForm({ itemType: 'book', defaults: { categoryId: JERSEYS_ID, variantSize: 'M' } });
    expect(screen.getByLabelText('Size')).toHaveValue('M');
    expect(screen.queryByText('Add sibling sizes from this item')).not.toBeInTheDocument();
  });
});
