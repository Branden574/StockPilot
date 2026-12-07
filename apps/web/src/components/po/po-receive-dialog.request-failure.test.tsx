// @vitest-environment happy-dom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  offline,
  outOfDate,
  recordEscapedRejections,
  signInRedirect,
} from '@/test/rejected-request';

// ---------------------------------------------------------------------------
// B40: Post receipt set `submitting`, awaited the action with no catch and
// cleared it only when it answered. A post that got no answer (offline, a
// server error, a deploy) left the button spinning for good with nothing
// said, and the receiver could not tell whether the stock had landed.
//
// The dialog now says so in its own sentence and keeps the request's key, so
// pressing Post receipt again can only be answered with the same receipt.
// ---------------------------------------------------------------------------

const postReceiptAction = vi.fn();
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock('@/server/actions/receiving', () => ({
  postReceiptAction: (...args: unknown[]) => postReceiptAction(...args),
}));
// The real unstable_rethrow stays, so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { toast } from 'sonner';

import { PoReceiveDialog } from './po-receive-dialog';

const SENTENCE =
  "We couldn't confirm that the receipt was posted. Press Post receipt again: a receipt is never posted twice.";

const LINES = [
  {
    id: 'a',
    name: 'Copy paper',
    sku: 'CP-1',
    quantityOrdered: 5,
    quantityReceived: 0,
    trackingType: 'none' as const,
  },
];

async function openDialog() {
  const user = userEvent.setup();
  render(<PoReceiveDialog poId="po-1" poNumber="PO-0001" warehouseId="wh-1" lines={LINES} />);
  await user.click(screen.getByRole('button', { name: /receive items/i }));
  return user;
}

const keyOf = (call: number) =>
  (postReceiptAction.mock.calls[call]![0] as { idempotencyKey: string }).idempotencyKey;

// A redirect handled by the dialog leaves nothing behind (see recordEscapedRejections).
const escaped = recordEscapedRejections();

beforeEach(() => {
  vi.clearAllMocks();
  postReceiptAction.mockReset();
  postReceiptAction.mockResolvedValue({ ok: true, data: { receiptNumber: 'RC-1' } });
});

describe('PoReceiveDialog when the post gets no answer', () => {
  it('says so inside the dialog, keeps what was entered, and Post receipt sends the same key again', async () => {
    postReceiptAction.mockRejectedValueOnce(offline());
    const user = await openDialog();
    await user.click(screen.getByRole('button', { name: /^all$/i }));
    await user.click(screen.getByRole('button', { name: /post receipt/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(SENTENCE);
    expect(toast.error).toHaveBeenCalledWith(SENTENCE);
    expect(toast.success).not.toHaveBeenCalled();
    // Nothing is reloaded: a refresh with no connection is a full page load.
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByRole('spinbutton')[0]!).toHaveValue(5);

    const again = screen.getByRole('button', { name: /post receipt/i });
    await waitFor(() => expect(again).toBeEnabled());
    await user.click(again);
    await waitFor(() => expect(postReceiptAction).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).toBe(keyOf(0));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('Receipt RC-1 posted against PO-0001.');
  });

  // The dialog can be closed after an unanswered post. Opening it again used
  // to mint a new key, and the same count posted under a new key is a second
  // receipt of the same delivery.
  it('keeps the key across a close and reopen, and takes a new one once a post is answered', async () => {
    postReceiptAction.mockRejectedValueOnce(offline());
    const user = await openDialog();
    await user.click(screen.getByRole('button', { name: /^all$/i }));
    await user.click(screen.getByRole('button', { name: /post receipt/i }));
    await screen.findByRole('alert');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: /receive items/i }));
    await user.click(screen.getByRole('button', { name: /^all$/i }));
    await user.click(screen.getByRole('button', { name: /post receipt/i }));
    await waitFor(() => expect(postReceiptAction).toHaveBeenCalledTimes(2));
    expect(keyOf(1)).toBe(keyOf(0));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // That post was answered, so the next receipt is a new one.
    await user.click(screen.getByRole('button', { name: /receive items/i }));
    await user.click(screen.getByRole('button', { name: /^all$/i }));
    await user.click(screen.getByRole('button', { name: /post receipt/i }));
    await waitFor(() => expect(postReceiptAction).toHaveBeenCalledTimes(3));
    expect(keyOf(2)).not.toBe(keyOf(0));
  });

  it('a refusal spends the key too: the next open takes a new one', async () => {
    postReceiptAction
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce({ ok: false, error: { code: 'conflict', message: 'Refused.' } });
    const user = await openDialog();
    await user.click(screen.getByRole('button', { name: /^all$/i }));
    await user.click(screen.getByRole('button', { name: /post receipt/i }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: /post receipt/i }));
    await waitFor(() => expect(postReceiptAction).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('alert')).toHaveTextContent('Refused.');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: /receive items/i }));
    await user.click(screen.getByRole('button', { name: /^all$/i }));
    await user.click(screen.getByRole('button', { name: /post receipt/i }));
    await waitFor(() => expect(postReceiptAction).toHaveBeenCalledTimes(3));
    expect(keyOf(2)).not.toBe(keyOf(0));
  });

  it('a page older than the server says nothing was changed and to reload', async () => {
    postReceiptAction.mockRejectedValueOnce(outOfDate());
    const user = await openDialog();
    await user.click(screen.getByRole('button', { name: /^all$/i }));
    await user.click(screen.getByRole('button', { name: /post receipt/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.',
    );
    expect(screen.getByRole('button', { name: /post receipt/i })).toBeEnabled();
  });

  it('says nothing on the way to sign-in', async () => {
    postReceiptAction.mockRejectedValueOnce(signInRedirect());
    const user = await openDialog();
    await user.click(screen.getByRole('button', { name: /^all$/i }));
    await user.click(screen.getByRole('button', { name: /post receipt/i }));
    await waitFor(() => expect(postReceiptAction).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the redirect is handled, never left to escape').toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
