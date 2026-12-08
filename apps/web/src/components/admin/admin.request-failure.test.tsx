import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// B40: the Admin managers (bins, unit conversions, vendor mappings, support
// triage, warehouses, charters) set a busy state, awaited the action with no
// catch and cleared the state only when the action answered. A call that got
// no answer (offline, a dropped connection) left the button spinning for good
// and said nothing; the dialogs' form submits sent the rejection to the error
// page. Each now clears its busy state and says one sentence.

// Radix Select needs pointer-capture APIs happy-dom doesn't implement.
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh }),
  usePathname: () => '/dashboard/admin',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/bins', () => ({
  createBinAction: vi.fn(),
  archiveBinAction: vi.fn(),
}));
vi.mock('@/server/actions/uom-conversions', () => ({
  upsertUomConversionAction: vi.fn(),
  deleteUomConversionAction: vi.fn(),
}));
vi.mock('@/server/actions/vendor-item-mappings', () => ({
  upsertVendorItemMappingAction: vi.fn(),
  deleteVendorItemMappingAction: vi.fn(),
}));
vi.mock('@/server/actions/support-tickets', () => ({ updateSupportTicketAction: vi.fn() }));
vi.mock('@/server/actions/warehouses', () => ({
  createWarehouseAction: vi.fn(),
  updateWarehouseAction: vi.fn(),
  archiveWarehouseAction: vi.fn(),
  restoreWarehouseAction: vi.fn(),
}));
vi.mock('@/server/actions/charters', () => ({
  createCharterAction: vi.fn(),
  updateCharterAction: vi.fn(),
  archiveCharterAction: vi.fn(),
  restoreCharterAction: vi.fn(),
}));

import { toast } from 'sonner';

import { archiveBinAction, createBinAction } from '@/server/actions/bins';
import {
  archiveCharterAction,
  createCharterAction,
  restoreCharterAction,
  updateCharterAction,
} from '@/server/actions/charters';
import { updateSupportTicketAction } from '@/server/actions/support-tickets';
import {
  deleteUomConversionAction,
  upsertUomConversionAction,
} from '@/server/actions/uom-conversions';
import {
  deleteVendorItemMappingAction,
  upsertVendorItemMappingAction,
} from '@/server/actions/vendor-item-mappings';
import {
  archiveWarehouseAction,
  createWarehouseAction,
  restoreWarehouseAction,
  updateWarehouseAction,
} from '@/server/actions/warehouses';
import { offline, outOfDate } from '@/test/rejected-request';

import { BinsManager } from './bins-manager';
import { ChartersManager } from './charters-manager';
import { SupportTriage } from './support-triage';
import { UomConversionsManager } from './uom-conversions-manager';
import { VendorMappingsManager } from './vendor-mappings-manager';
import { WarehousesManager } from './warehouses-manager';

import type { SupportTicketRow } from '@/server/services/support-tickets';

beforeEach(() => vi.clearAllMocks());

/** The toast said exactly this, nothing claimed success, and no refresh ran. */
async function expectSaid(sentence: string) {
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence));
  expect(toast.success).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
}

describe('BinsManager when the request gets no answer', () => {
  const WAREHOUSES = [{ id: 'w1', name: 'North DC' }];
  const BINS = [
    {
      id: 'b1',
      warehouse_id: 'w1',
      code: 'RCV',
      name: 'Receiving dock',
      bin_type: 'receiving',
      is_default: true,
    },
  ] as never;

  it('Save bin says to check the list before trying again, and can be pressed again', async () => {
    vi.mocked(createBinAction).mockRejectedValueOnce(offline());
    render(<BinsManager warehouses={WAREHOUSES} bins={BINS} />);
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'sto-1' } });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Shelf one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save bin' }));
    await expectSaid(
      "We couldn't confirm that the bin was created. Check the list of bins before trying again.",
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save bin' })).toBeEnabled());
    // What was typed is kept.
    expect(screen.getByLabelText('Code')).toHaveValue('sto-1');
  });

  it('Save bin on a page older than the server says to reload', async () => {
    vi.mocked(createBinAction).mockRejectedValueOnce(outOfDate());
    render(<BinsManager warehouses={WAREHOUSES} bins={BINS} />);
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'sto-1' } });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Shelf one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save bin' }));
    await expectSaid(
      'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.',
    );
  });

  it('Archive says so inside the confirm, which stays open and can be pressed again', async () => {
    vi.mocked(archiveBinAction).mockRejectedValueOnce(offline());
    render(<BinsManager warehouses={WAREHOUSES} bins={BINS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    const sentence = "We couldn't archive the bin. Check your connection and try again.";
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    await expectSaid(sentence);
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Archive' })).toBeEnabled(),
    );
  });
});

describe('UomConversionsManager when the request gets no answer', () => {
  const CONVERSION = {
    id: 'u1',
    item_id: 'i1',
    from_uom: 'CT',
    to_uom: 'EA',
    numerator: 24,
    denominator: 2,
    rounding_rule: 'floor',
  } as never;
  const ITEMS = [{ id: 'i1', sku: 'AA-24', name: 'AA batteries' }];

  it('Save conversion says to try again, and can be pressed again', async () => {
    vi.mocked(upsertUomConversionAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<UomConversionsManager conversions={[CONVERSION]} items={ITEMS} />);
    await user.click(screen.getByLabelText('Item'));
    await user.click(await screen.findByRole('option', { name: /AA-24/ }));
    await user.click(screen.getByRole('button', { name: 'Save conversion' }));
    await expectSaid("We couldn't save the conversion. Check your connection and try again.");
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save conversion' })).toBeEnabled(),
    );
  });

  it('Delete says so inside the confirm, which stays open and can be pressed again', async () => {
    vi.mocked(deleteUomConversionAction).mockRejectedValueOnce(offline());
    render(<UomConversionsManager conversions={[CONVERSION]} items={ITEMS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const sentence = "We couldn't delete the conversion. Check your connection and try again.";
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    await expectSaid(sentence);
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled(),
    );
  });
});

describe('VendorMappingsManager when the request gets no answer', () => {
  const MAPPING = {
    id: 'm1',
    vendor_id: 's1',
    item_id: 'i1',
    vendor_item_number: '867474',
    vendor_product_number: null,
    auxiliary_number: null,
    vendor_description: null,
  };
  const SUPPLIERS = [{ id: 's1', name: 'Example Supply' }];
  const ITEMS = [{ id: 'i1', sku: 'AA-24', name: 'AA batteries' }];

  it('Save mapping says to try again, and can be pressed again', async () => {
    vi.mocked(upsertVendorItemMappingAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<VendorMappingsManager mappings={[MAPPING]} suppliers={SUPPLIERS} items={ITEMS} />);
    await user.click(screen.getByLabelText('Vendor'));
    await user.click(await screen.findByRole('option', { name: 'Example Supply' }));
    await user.click(screen.getByLabelText('Internal item'));
    await user.click(await screen.findByRole('option', { name: /AA-24/ }));
    await user.type(screen.getByLabelText('Vendor item number'), '12345');
    await user.click(screen.getByRole('button', { name: 'Save mapping' }));
    await expectSaid("We couldn't save the mapping. Check your connection and try again.");
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save mapping' })).toBeEnabled());
    expect(screen.getByLabelText('Vendor item number')).toHaveValue('12345');
  });

  it('Delete says so inside the confirm, which stays open and can be pressed again', async () => {
    vi.mocked(deleteVendorItemMappingAction).mockRejectedValueOnce(offline());
    render(<VendorMappingsManager mappings={[MAPPING]} suppliers={SUPPLIERS} items={ITEMS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const sentence = "We couldn't delete the mapping. Check your connection and try again.";
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    await expectSaid(sentence);
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeEnabled(),
    );
  });
});

describe('SupportTriage when the request gets no answer', () => {
  const AT = '2026-10-06T02:30:00.000Z';
  const TICKET: SupportTicketRow = {
    id: 't1',
    organizationId: 'org-1',
    submittedBy: 'u-1',
    name: 'Dana Example',
    email: 'dana@example.com',
    category: 'bug',
    priority: 'normal',
    subject: 'Scanner stops after one scan',
    message: 'It stops.',
    status: 'open',
    pageUrl: null,
    adminNotes: null,
    attachmentPath: null,
    createdAt: AT,
    updatedAt: AT,
    resolvedAt: null,
  };

  it('Save says to try again, keeps the typed notes, and can be pressed again', async () => {
    vi.mocked(updateSupportTicketAction).mockRejectedValueOnce(offline());
    render(<SupportTriage tickets={[TICKET]} />);
    fireEvent.click(screen.getByRole('button', { name: /Scanner stops after one scan/ }));
    fireEvent.change(screen.getByLabelText('Internal notes'), {
      target: { value: 'Asked for a video.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expectSaid("We couldn't save the ticket. Check your connection and try again.");
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(screen.getByLabelText('Internal notes')).toHaveValue('Asked for a video.');
  });
});

describe('WarehousesManager when the request gets no answer', () => {
  const ROW = {
    id: 'w1',
    name: 'North DC',
    code: 'NDC',
    charters: [{ id: 'c1', name: 'Harbor' }],
    contact_name: null,
    contact_email: null,
    contact_phone: null,
    manager_user_id: null,
    manager_name: null,
    status: 'active' as const,
    notes: null,
    user_count: 4,
    item_count: 120,
  };

  function renderManager(view: 'active' | 'archived' = 'active') {
    return render(
      <WarehousesManager
        view={view}
        initial={[ROW]}
        charters={[{ id: 'c1', name: 'Harbor' }]}
        managers={[{ id: 'm1', name: 'Morgan Example' }]}
        termSingular="Depot"
        charterSingular="Region"
        canManage
        eyebrow="Admin"
        title="Depots"
        subline="Physical locations stock lives in."
      />,
    );
  }

  it('Archive says so inside the confirm, which stays open and can be pressed again', async () => {
    vi.mocked(archiveWarehouseAction).mockRejectedValueOnce(offline());
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    const sentence = 'We couldn\'t archive "North DC". Check your connection and try again.';
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    await expectSaid(sentence);
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Archive' })).toBeEnabled(),
    );
  });

  it('Restore says so inside the confirm, which stays open and can be pressed again', async () => {
    vi.mocked(restoreWarehouseAction).mockRejectedValueOnce(offline());
    renderManager('archived');
    fireEvent.click(screen.getByRole('button', { name: /Restore/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    const sentence = 'We couldn\'t restore "North DC". Check your connection and try again.';
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    await expectSaid(sentence);
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeEnabled(),
    );
  });

  it('Save changes says to try again, and the dialog stays open with its entries', async () => {
    vi.mocked(updateWarehouseAction).mockRejectedValueOnce(offline());
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'North DC 2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await expectSaid("We couldn't save the depot. Check your connection and try again.");
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('North DC 2');
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled(),
    );
  });

  it('Create says to check the list before trying again, and the dialog stays open', async () => {
    vi.mocked(createWarehouseAction).mockRejectedValueOnce(offline());
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: /New depot/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'South DC' } });
    fireEvent.change(within(dialog).getByLabelText('Code'), { target: { value: 'SDC' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create depot' }));
    await expectSaid(
      "We couldn't confirm that the depot was created. Check the list of depots before trying again.",
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Create depot' })).toBeEnabled(),
    );
  });
});

describe('ChartersManager when the request gets no answer', () => {
  const ROW = {
    id: 'c1',
    name: 'Harbor',
    code: null,
    description: null,
    notes: null,
    status: 'active' as const,
    contact_name: null,
    contact_email: null,
    contact_phone: null,
    warehouse_count: 2,
    user_count: 5,
    address: null,
  };

  function renderManager(view: 'active' | 'archived' = 'active') {
    return render(
      <ChartersManager
        view={view}
        initial={[ROW]}
        termSingular="Region"
        canManage
        eyebrow="Admin"
        title="Regions"
        subline="Top-level groupings for warehouses."
      />,
    );
  }

  it('Archive says so inside the confirm, which stays open and can be pressed again', async () => {
    vi.mocked(archiveCharterAction).mockRejectedValueOnce(offline());
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    const sentence = 'We couldn\'t archive "Harbor". Check your connection and try again.';
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    await expectSaid(sentence);
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Archive' })).toBeEnabled(),
    );
  });

  it('Restore says so inside the confirm, which stays open and can be pressed again', async () => {
    vi.mocked(restoreCharterAction).mockRejectedValueOnce(offline());
    renderManager('archived');
    fireEvent.click(screen.getByRole('button', { name: /Restore/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    const sentence = 'We couldn\'t restore "Harbor". Check your connection and try again.';
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    await expectSaid(sentence);
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeEnabled(),
    );
  });

  it('Save changes says to try again, and the dialog stays open', async () => {
    vi.mocked(updateCharterAction).mockRejectedValueOnce(offline());
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await expectSaid("We couldn't save the region. Check your connection and try again.");
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled(),
    );
  });

  it('Create says to check the list before trying again, and the dialog stays open', async () => {
    vi.mocked(createCharterAction).mockRejectedValueOnce(offline());
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'New region' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Harbor East' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create region' }));
    await expectSaid(
      "We couldn't confirm that the region was created. Check the list of regions before trying again.",
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Create region' })).toBeEnabled(),
    );
  });
});
