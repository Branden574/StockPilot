import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { offline } from '@/test/rejected-request';

// Task 18 review fixes, both visible here:
//   • variants load ON EXPAND, one group at a time — a collapsed page reads
//     none, so it can neither waste a query nor hit PostgREST's max_rows and
//     under-report an expansion;
//   • Unlink is wired into the linked-items view (the brief requires unlink
//     support in the tool, not only on the API).

const { routerMock, loadVariantsMock, unlinkMock, archiveMock, restoreMock, toastMock } =
  vi.hoisted(() => ({
    routerMock: { refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
    loadVariantsMock: vi.fn(),
    unlinkMock: vi.fn(),
    archiveMock: vi.fn(),
    restoreMock: vi.fn(),
    toastMock: { error: vi.fn(), success: vi.fn() },
  }));

vi.mock('next/navigation', () => ({ useRouter: () => routerMock }));
vi.mock('sonner', () => ({ toast: toastMock }));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    prefetch?: boolean;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/server/actions/product-groups', () => ({
  loadGroupVariantsAction: loadVariantsMock,
  archiveProductGroupAction: archiveMock,
  restoreProductGroupAction: restoreMock,
}));
vi.mock('@/server/actions/product-group-linking', () => ({
  unlinkItemsAction: unlinkMock,
}));

import {
  ProductGroupRollupList,
  type RollupGroup,
  type RollupVariant,
} from './product-group-rollup-list';

function group(over: Partial<RollupGroup> = {}): RollupGroup {
  return {
    id: 'grp-1',
    name: 'Nike Pegasus 41',
    brand: 'Nike',
    model: 'Pegasus 41',
    styleNumber: null,
    team: null,
    subcategoryKey: 'shoes',
    trackingMode: null,
    countingUnit: 'pair',
    variantCount: 2,
    totalQuantity: 52,
    ...over,
  };
}

function variant(over: Partial<RollupVariant> = {}): RollupVariant {
  return {
    id: 'itm-9',
    sku: 'PEG-9',
    name: 'Nike Pegasus 41 - 9',
    quantity: 32,
    variantSize: '9',
    variantSizeSystem: null,
    variantWidth: null,
    variantColor: null,
    jerseyNumber: null,
    trackingType: 'none',
    unitOfMeasure: 'pair',
    status: 'active',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  loadVariantsMock.mockResolvedValue({
    ok: true,
    data: {
      variants: [
        variant(),
        variant({ id: 'itm-10', sku: 'PEG-10', variantSize: '10', quantity: 20 }),
      ],
    },
  });
  unlinkMock.mockResolvedValue({ ok: true, data: { unlinked: 1, skuSiblingIds: [] } });
  archiveMock.mockResolvedValue({ ok: true, data: { id: 'grp-1' } });
  restoreMock.mockResolvedValue({ ok: true, data: { id: 'grp-1' } });
});

describe('ProductGroupRollupList — on-demand expansion', () => {
  it('reads NO variants until a group is expanded', () => {
    render(<ProductGroupRollupList groups={[group()]} />);
    // The header is fully rendered from the roll-up view alone.
    expect(screen.getByText('2 variants · 52 pairs total')).toBeInTheDocument();
    expect(loadVariantsMock).not.toHaveBeenCalled();
  });

  it('fetches that ONE group on expand, and does not re-fetch on a second open', async () => {
    const user = userEvent.setup();
    render(<ProductGroupRollupList groups={[group(), group({ id: 'grp-2', name: 'Other' })]} />);

    await user.click(screen.getByRole('button', { name: /expand nike pegasus 41/i }));
    await screen.findByText('PEG-9');
    expect(loadVariantsMock).toHaveBeenCalledTimes(1);
    expect(loadVariantsMock).toHaveBeenCalledWith('grp-1');

    await user.click(screen.getByRole('button', { name: /collapse nike pegasus 41/i }));
    await user.click(screen.getByRole('button', { name: /expand nike pegasus 41/i }));
    expect(loadVariantsMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces a failed read instead of rendering an empty group', async () => {
    const user = userEvent.setup();
    loadVariantsMock.mockResolvedValue({
      ok: false,
      error: { code: 'internal_error', message: 'Could not load variants.' },
    });
    render(<ProductGroupRollupList groups={[group()]} />);
    await user.click(screen.getByRole('button', { name: /expand/i }));

    expect(await screen.findByText('Could not load variants.')).toBeInTheDocument();
    expect(screen.queryByText('No items are linked to this group yet.')).not.toBeInTheDocument();
  });

  // Redesign (P4.A1): the two states the open group shows while it has no rows
  // are announced, so a screen reader hears the wait and the failure.
  it('announces the wait as a status and a failed read as an alert, with Try again', async () => {
    const user = userEvent.setup();
    let settle: (value: unknown) => void = () => {};
    loadVariantsMock.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
    render(<ProductGroupRollupList groups={[group()]} />);
    await user.click(screen.getByRole('button', { name: /expand/i }));

    expect(screen.getByRole('status')).toHaveTextContent('Loading variants…');
    settle({ ok: false, error: { code: 'internal_error', message: 'Could not load variants.' } });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load variants.');
    loadVariantsMock.mockClear();
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(loadVariantsMock).toHaveBeenCalledWith('grp-1');
    expect(await screen.findByText('PEG-9')).toBeInTheDocument();
  });
});

describe('ProductGroupRollupList — unlink', () => {
  it('requires a reason and sends the item id the reviewer chose', async () => {
    const user = userEvent.setup();
    render(<ProductGroupRollupList groups={[group()]} />);
    await user.click(screen.getByRole('button', { name: /expand/i }));
    await screen.findByText('PEG-9');

    await user.click(screen.getByRole('button', { name: /unlink size 9 from nike pegasus 41/i }));
    // Empty reason: the confirm stays disabled, exactly as the server demands.
    const confirm = screen.getByRole('button', { name: 'Confirm unlink' });
    expect(confirm).toBeDisabled();
    expect(unlinkMock).not.toHaveBeenCalled();

    await user.type(screen.getByRole('textbox', { name: /reason for unlinking/i }), 'Wrong style');
    await user.click(screen.getByRole('button', { name: 'Confirm unlink' }));

    await waitFor(() =>
      expect(unlinkMock).toHaveBeenCalledWith({ itemIds: ['itm-9'], reason: 'Wrong style' }),
    );
    // The row goes, and the header's figures are re-read from the server
    // rather than guessed at here.
    await waitFor(() => expect(screen.queryByText('PEG-9')).not.toBeInTheDocument());
    expect(screen.getByText('PEG-10')).toBeInTheDocument();
    expect(routerMock.refresh).toHaveBeenCalled();
  });

  // Owner 2026-10-12 ("Move them together"): the other racks' records of the
  // size's SKU leave the family with it; the toast says so and their rows go.
  it("says when the other racks' records of the size left with it, and drops their rows", async () => {
    const user = userEvent.setup();
    unlinkMock.mockResolvedValue({ ok: true, data: { unlinked: 1, skuSiblingIds: ['itm-10'] } });
    render(<ProductGroupRollupList groups={[group()]} />);
    await user.click(screen.getByRole('button', { name: /expand/i }));
    await screen.findByText('PEG-9');
    await user.click(screen.getByRole('button', { name: /unlink size 9 from nike pegasus 41/i }));
    await user.type(screen.getByRole('textbox', { name: /reason for unlinking/i }), 'Wrong style');
    await user.click(screen.getByRole('button', { name: 'Confirm unlink' }));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        'Item unlinked from this product group, with 1 other record of its SKU (the same size on another rack).',
      ),
    );
    expect(screen.queryByText('PEG-9')).not.toBeInTheDocument();
    expect(screen.queryByText('PEG-10')).not.toBeInTheDocument();
  });

  // PR #361 re-review: a conflict can follow a write (the item left, but its
  // SKU on another rack could not follow), so the rows and the header are
  // read again rather than left as they were.
  it('after a conflict it says so, then reads the rows and the header again', async () => {
    const user = userEvent.setup();
    unlinkMock.mockResolvedValue({
      ok: false,
      error: { code: 'conflict', message: 'Unlink that record too.' },
    });
    render(<ProductGroupRollupList groups={[group()]} />);
    await user.click(screen.getByRole('button', { name: /expand/i }));
    await screen.findByText('PEG-9');
    loadVariantsMock.mockResolvedValueOnce({
      ok: true,
      data: { variants: [variant({ id: 'itm-10', sku: 'PEG-10', variantSize: '10' })] },
    });
    await user.click(screen.getByRole('button', { name: /unlink size 9 from/i }));
    await user.type(screen.getByRole('textbox', { name: /reason for unlinking/i }), 'oops');
    await user.click(screen.getByRole('button', { name: 'Confirm unlink' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Unlink that record too.'));
    await waitFor(() => expect(screen.queryByText('PEG-9')).not.toBeInTheDocument());
    expect(screen.getByText('PEG-10')).toBeInTheDocument();
    expect(loadVariantsMock).toHaveBeenCalledTimes(2);
    expect(routerMock.refresh).toHaveBeenCalled();
  });

  it('keeps the row when the server refuses the unlink', async () => {
    const user = userEvent.setup();
    unlinkMock.mockResolvedValue({
      ok: false,
      error: { code: 'forbidden', message: 'Not allowed.' },
    });
    render(<ProductGroupRollupList groups={[group()]} />);
    await user.click(screen.getByRole('button', { name: /expand/i }));
    await screen.findByText('PEG-9');

    await user.click(screen.getByRole('button', { name: /unlink size 9 from/i }));
    await user.type(screen.getByRole('textbox', { name: /reason for unlinking/i }), 'oops');
    await user.click(screen.getByRole('button', { name: 'Confirm unlink' }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Not allowed.'));
    expect(screen.getByText('PEG-9')).toBeInTheDocument();
    expect(routerMock.refresh).not.toHaveBeenCalled();
  });
});

describe('ProductGroupRollupList — archive', () => {
  it('confirms first, then archives WITHOUT acknowledging the variant guard', async () => {
    const user = userEvent.setup();
    render(<ProductGroupRollupList groups={[group()]} />);

    // Opening the strip must not be the write.
    await user.click(screen.getByRole('button', { name: /^archive nike pegasus 41$/i }));
    expect(archiveMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /confirm archive of nike pegasus 41/i }));
    await waitFor(() => expect(archiveMock).toHaveBeenCalledWith('grp-1', {}));
    // The acknowledgement is never sent unprompted — the safe default is the
    // server's refusal, not a silent override.
    expect(archiveMock.mock.calls[0]?.[1]).not.toHaveProperty('acknowledgeActiveVariants');
    expect(routerMock.refresh).toHaveBeenCalled();
  });

  it('turns the guard refusal into an explicit "Archive anyway" carrying the acknowledgement', async () => {
    const user = userEvent.setup();
    archiveMock.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'validation_error',
        message: 'Cannot archive: 3 variants are still linked to this product group.',
      },
    });
    render(<ProductGroupRollupList groups={[group()]} />);

    await user.click(screen.getByRole('button', { name: /^archive nike pegasus 41$/i }));
    await user.click(screen.getByRole('button', { name: /confirm archive of nike pegasus 41/i }));

    // The server's own sentence — count included — is what the operator reads;
    // the client never paraphrases a number it did not compute.
    expect(
      await screen.findByText(/3 variants are still linked to this product group/),
    ).toBeInTheDocument();
    expect(routerMock.refresh).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /archive nike pegasus 41 anyway/i }));
    await waitFor(() =>
      expect(archiveMock).toHaveBeenLastCalledWith('grp-1', { acknowledgeActiveVariants: true }),
    );
    expect(routerMock.refresh).toHaveBeenCalled();
  });

  it('keeps the group and never refreshes when the archive is refused outright', async () => {
    const user = userEvent.setup();
    archiveMock.mockResolvedValue({
      ok: false,
      error: { code: 'forbidden', message: 'Missing permission: sports:manage' },
    });
    render(<ProductGroupRollupList groups={[group()]} />);

    await user.click(screen.getByRole('button', { name: /^archive nike pegasus 41$/i }));
    await user.click(screen.getByRole('button', { name: /confirm archive of nike pegasus 41/i }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Missing permission: sports:manage'),
    );
    // A forbidden is NOT the variant guard, so it must not be offered as an
    // overridable one.
    expect(screen.queryByRole('button', { name: /anyway/i })).not.toBeInTheDocument();
    expect(routerMock.refresh).not.toHaveBeenCalled();
  });

  it('offers Restore and no Archive in the archived view', async () => {
    const user = userEvent.setup();
    render(<ProductGroupRollupList groups={[group()]} archived />);

    expect(screen.queryByRole('button', { name: /^archive/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /restore nike pegasus 41/i }));

    await waitFor(() => expect(restoreMock).toHaveBeenCalledWith('grp-1'));
    expect(archiveMock).not.toHaveBeenCalled();
    expect(routerMock.refresh).toHaveBeenCalled();
  });

  it('offers Archive and no Restore in the active view', () => {
    render(<ProductGroupRollupList groups={[group()]} />);
    expect(screen.getByRole('button', { name: /^archive nike pegasus 41$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^restore/i })).not.toBeInTheDocument();
  });
});

describe('ProductGroupRollupList — layout follows the card, not the window', () => {
  // Redesign (P4.A1): beside the sidebar on a 768 px tablet the card is about
  // 476 px wide. A window breakpoint kept the roll-up and the action on the
  // name's line there and squeezed the name to a few letters; the row now
  // splits on the card's own width (the `groups` size container).
  it('makes the card the size container its rows and open groups measure', async () => {
    const user = userEvent.setup();
    const { container } = render(<ProductGroupRollupList groups={[group()]} />);
    const card = container.querySelector('[data-slot="product-group-list"]')!;
    expect(card).toHaveClass('@container/groups');
    const row = container.querySelector('[data-slot="product-group-row"]')!;
    expect(row).toHaveClass('flex-wrap', '@min-[560px]/groups:flex-nowrap');
    expect(row.className).not.toMatch(/(^|\s)sm:/);
    // On a phone the name holds its own line beside the chevron, so the roll-up
    // wraps under it instead of crushing the name to "Lab ..." (it shrank to
    // nothing while the roll-up sat beside it, and the mode chip ran under it).
    const name = row.querySelector('[data-slot="product-group-name"]')!;
    expect(name).toHaveClass('flex-1', 'basis-[calc(100%-36px)]', '@min-[560px]/groups:basis-0');

    await user.click(screen.getByRole('button', { name: /expand nike pegasus 41/i }));
    const variantHeader = await screen.findByRole('columnheader', { name: 'Variant' });
    expect(variantHeader).toHaveClass('pl-4', '@min-[560px]/groups:pl-[52px]');
  });
});

// B40: each of these awaited its action inside a transition with no catch. A
// call that got no answer (offline, a server error, a deploy) left "Loading
// variants…" or the Archive and Restore spinners up, and the rejection, thrown
// out of the transition, replaced the page with the error card.
describe('ProductGroupRollupList when a request gets no answer', () => {
  it('a variants read says so, with Try again, instead of loading forever', async () => {
    loadVariantsMock.mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<ProductGroupRollupList groups={[group()]} />);
    await user.click(screen.getByRole('button', { name: /expand/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      "We couldn't load the variants. Check your connection and try again.",
    );
    expect(screen.queryByText('Loading variants…')).toBeNull();
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('PEG-9')).toBeInTheDocument();
  });

  it('an unlink says the item was not unlinked and keeps its row', async () => {
    unlinkMock.mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<ProductGroupRollupList groups={[group()]} />);
    await user.click(screen.getByRole('button', { name: /expand/i }));
    await screen.findByText('PEG-9');
    await user.click(screen.getByRole('button', { name: /unlink size 9 from/i }));
    await user.type(screen.getByRole('textbox', { name: /reason for unlinking/i }), 'Wrong style');
    await user.click(screen.getByRole('button', { name: 'Confirm unlink' }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "We couldn't unlink the item. Check your connection and try again.",
      ),
    );
    expect(screen.getByText('PEG-9')).toBeInTheDocument();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it('an archive says the group was not archived and never refreshes', async () => {
    archiveMock.mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<ProductGroupRollupList groups={[group()]} />);
    await user.click(screen.getByRole('button', { name: /^archive nike pegasus 41$/i }));
    await user.click(screen.getByRole('button', { name: /confirm archive of nike pegasus 41/i }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "We couldn't archive the product group. Check your connection and try again.",
      ),
    );
    expect(routerMock.refresh).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: /confirm archive of nike pegasus 41/i }),
    ).toBeEnabled();
  });

  it('a restore says the group was not restored and Restore works again', async () => {
    restoreMock.mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<ProductGroupRollupList groups={[group()]} archived />);
    await user.click(screen.getByRole('button', { name: /restore nike pegasus 41/i }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "We couldn't restore the product group. Check your connection and try again.",
      ),
    );
    expect(routerMock.refresh).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /restore nike pegasus 41/i })).toBeEnabled();
  });
});
