import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PoAttachment } from '@/server/services/po-attachments';
import type { ReceiptLineRow, ReceiptRow } from '@/server/services/receiving';
import { offline, recordEscapedRejections, signInRedirect } from '@/test/rejected-request';

// ---------------------------------------------------------------------------
// B40: the purchase order page's controls (Make recurring, Mark as ordered,
// Cancel PO, Attach file, Delete file, Notes, Edit PO number, Set destination,
// Reverse a receipt) each set a busy flag, awaited the action with no catch
// and cleared the flag only when it answered. A call that got no answer
// (offline, a server error, a deploy) left the control spinning or disabled
// for good, with no message.
// ---------------------------------------------------------------------------

const { push, refresh } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
// The real unstable_rethrow stays, so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push, refresh }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), message: vi.fn() },
}));
vi.mock('@/lib/analytics', () => ({ capture: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createClient: vi.fn() }));
vi.mock('@/server/actions/recurring-pos', () => ({ seedRecurringTemplateFromPoAction: vi.fn() }));
vi.mock('@/server/actions/purchase-orders', () => ({
  updatePoStatusAction: vi.fn(),
  updatePoNotesAction: vi.fn(),
  renamePoNumberAction: vi.fn(),
  setPoDestinationWarehouseAction: vi.fn(),
}));
vi.mock('@/server/actions/po-attachments', () => ({
  addPoAttachmentAction: vi.fn(),
  deletePoAttachmentAction: vi.fn(),
}));
vi.mock('@/server/actions/receiving', () => ({ reverseReceiptAction: vi.fn() }));

import { toast } from 'sonner';

import { createClient } from '@/lib/supabase/client';
import { addPoAttachmentAction, deletePoAttachmentAction } from '@/server/actions/po-attachments';
import {
  renamePoNumberAction,
  setPoDestinationWarehouseAction,
  updatePoNotesAction,
  updatePoStatusAction,
} from '@/server/actions/purchase-orders';
import { reverseReceiptAction } from '@/server/actions/receiving';
import { seedRecurringTemplateFromPoAction } from '@/server/actions/recurring-pos';

import { MakeRecurringButton } from './make-recurring-button';
import { PoActions } from './po-actions';
import { PoAttachmentsList, PoFileActions } from './po-attachments-panel';
import { PoNotesEditor } from './po-notes-editor';
import { PoRenameButton } from './po-rename-button';
import { PoSetDestination } from './po-set-destination';
import { ReceiptHistory } from './receipt-history';

beforeAll(() => {
  // Radix Select needs pointer-capture APIs happy-dom doesn't implement.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

// A redirect handled by the page leaves nothing behind (see recordEscapedRejections).
const escaped = recordEscapedRejections();

beforeEach(() => {
  vi.clearAllMocks();
});

const RECEIVED_AT = '2026-10-05T20:56:30.000Z';
const RECEIPT: ReceiptRow = {
  id: 'rcpt-1',
  organization_id: 'org-1',
  purchase_order_id: 'po-1',
  warehouse_id: 'wh-1',
  receipt_number: 'RCV-000123',
  status: 'posted',
  reversed_receipt_id: null,
  reversal_reason: null,
  notes: null,
  received_by: 'u-1',
  received_at: RECEIVED_AT,
  received_by_name: 'Receiver One',
  idempotency_key: null,
  created_at: RECEIVED_AT,
  updated_at: RECEIVED_AT,
};
const LINE: ReceiptLineRow = {
  id: 'rl-1',
  receipt_id: 'rcpt-1',
  purchase_order_line_id: 'pol-1',
  item_id: 'item-1',
  qty_received_base: 4,
  qty_accepted_base: 4,
  qty_rejected_base: 0,
  base_uom: 'each',
  unit_cost: 2,
  notes: null,
  created_at: RECEIVED_AT,
};

describe('purchase order controls when the request gets no answer', () => {
  it('Make recurring says it did not happen, stays put and works again', async () => {
    vi.mocked(seedRecurringTemplateFromPoAction).mockRejectedValueOnce(offline());
    render(<MakeRecurringButton poId="po-1" />);
    fireEvent.click(screen.getByRole('button', { name: /Make recurring/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't make the purchase order recurring. Check your connection and try again.",
      ),
    );
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Make recurring/ })).toBeEnabled();
  });

  it('Make recurring says nothing on the way to sign-in', async () => {
    vi.mocked(seedRecurringTemplateFromPoAction).mockRejectedValueOnce(signInRedirect());
    render(<MakeRecurringButton poId="po-1" />);
    fireEvent.click(screen.getByRole('button', { name: /Make recurring/ }));
    await waitFor(() => expect(seedRecurringTemplateFromPoAction).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the redirect is handled, never left to escape').toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('Mark as ordered and Cancel PO say the status did not change, close the question, and work again', async () => {
    vi.mocked(updatePoStatusAction)
      .mockRejectedValueOnce(offline())
      .mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<PoActions poId="po-1" status="draft" />);
    await user.click(screen.getByRole('button', { name: 'Mark as ordered' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Mark as ordered' }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't mark the purchase order as ordered. Check your connection and try again.",
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Mark as ordered' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Cancel PO' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel PO' }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't cancel the purchase order. Check your connection and try again.",
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Cancel PO' })).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("Attach file says to check the purchase order's attachments, keeps the uploaded file, and works again", async () => {
    const remove = vi.fn(async () => ({ error: null }));
    vi.mocked(createClient).mockReturnValue({
      storage: {
        from: () => ({
          upload: vi.fn(async () => ({ data: { path: 'p' }, error: null })),
          remove,
        }),
      },
    } as never);
    vi.mocked(addPoAttachmentAction).mockRejectedValueOnce(offline());
    const { container } = render(
      <PoFileActions
        purchaseOrderId="po-1"
        organizationId="org-1"
        canManage
        hasAttachments={false}
      />,
    );
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: {
        files: [
          new File(['%PDF'], 'invoice.pdf', { type: 'application/pdf' }),
          new File(['%PDF'], 'slip.pdf', { type: 'application/pdf' }),
        ],
      },
    });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the file was attached. Check the purchase order's attachments before trying again.",
      ),
    );
    // The record may exist, so its file is kept; the rest are not sent.
    expect(remove).not.toHaveBeenCalled();
    expect(addPoAttachmentAction).toHaveBeenCalledTimes(1);
    // A refresh with no connection becomes a full page load.
    expect(refresh).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: /Attach file/ })).toBeEnabled());
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('Delete says the file was not deleted, closes the question, and its Delete works again', async () => {
    vi.mocked(deletePoAttachmentAction).mockRejectedValueOnce(offline());
    const files = [
      { id: 'a1', fileName: 'packing-slip.pdf', url: 'https://files.test/a1' },
    ] as unknown as PoAttachment[];
    render(<PoAttachmentsList purchaseOrderId="po-1" attachments={files} canManage />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete packing-slip.pdf' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't delete the file. Check your connection and try again.",
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Delete packing-slip.pdf' })).toBeEnabled(),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('Notes Save says the notes were not saved and keeps the dialog open', async () => {
    vi.mocked(updatePoNotesAction).mockRejectedValueOnce(offline());
    render(<PoNotesEditor poId="po-1" currentNotes="Dock 2" />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit notes' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't save the notes. Check your connection and try again.",
      ),
    );
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(within(dialog).getByRole('textbox')).toHaveValue('Dock 2');
  });

  it('Edit PO number says the number was not saved and keeps the dialog and what was typed', async () => {
    vi.mocked(renamePoNumberAction).mockRejectedValueOnce(offline());
    render(<PoRenameButton poId="po-1" currentNumber="PO-0001" />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit PO number' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('PO number'), { target: { value: 'PO-0002' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't save the PO number. Check your connection and try again.",
      ),
    );
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(within(dialog).getByLabelText('PO number')).toHaveValue('PO-0002');
  });

  it('Set destination says the destination was not set, and works again', async () => {
    vi.mocked(setPoDestinationWarehouseAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(<PoSetDestination poId="po-1" warehouses={[{ id: 'wh-1', name: 'Main DC' }]} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'Main DC' }));
    await user.click(screen.getByRole('button', { name: /Set destination/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't set the destination. Check your connection and try again.",
      ),
    );
    expect(screen.getByRole('button', { name: /Set destination/ })).toBeEnabled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('Confirm reversal says the receipt was not reversed and keeps the dialog open', async () => {
    vi.mocked(reverseReceiptAction).mockRejectedValueOnce(offline());
    render(
      <ReceiptHistory
        receipts={[RECEIPT]}
        lines={[LINE]}
        items={{ 'item-1': { name: 'Laptop stand', sku: 'LS-1' } }}
        canReverse
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Reverse/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Miscount' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Confirm reversal/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't reverse the receipt. Check your connection and try again.",
      ),
    );
    expect(within(dialog).getByRole('button', { name: /Confirm reversal/ })).toBeEnabled();
    expect(within(dialog).getByLabelText('Reason')).toHaveValue('Miscount');
    expect(refresh).not.toHaveBeenCalled();
  });
});
