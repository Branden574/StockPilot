import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The admin Charters list and dialog in the redesign (W-AD-02, W-AD-02a):
 * terminology in the header and buttons, the shipping-address warning as a
 * worded status label, a bounded address cell, the archive confirm, and every
 * dialog field with its limits.
 */

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh }),
  usePathname: () => '/dashboard/admin/charters',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
const actions = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  restore: vi.fn(),
}));
vi.mock('@/server/actions/charters', () => ({
  createCharterAction: actions.create,
  updateCharterAction: actions.update,
  archiveCharterAction: actions.archive,
  restoreCharterAction: actions.restore,
}));

import { ChartersManager } from './charters-manager';

const BASE = {
  code: null,
  description: null,
  notes: null,
  status: 'active' as const,
  contact_name: null,
  contact_email: null,
  contact_phone: null,
  warehouse_count: 2,
  user_count: 5,
};
const NO_ADDRESS = { ...BASE, id: 'c1', name: 'Harbor', address: null };
const WITH_ADDRESS = {
  ...BASE,
  id: 'c2',
  name: 'Ridge',
  code: 'RDG',
  address: {
    line1: '1200 A Very Long Industrial Parkway Building 7',
    city: 'Fresno',
    region: 'CA',
    postalCode: '93706',
    country: 'USA',
  },
};

function renderManager(
  rows: Parameters<typeof ChartersManager>[0]['initial'] = [NO_ADDRESS, WITH_ADDRESS],
  { canManage = true, view = 'active' }: { canManage?: boolean; view?: 'active' | 'archived' } = {},
) {
  return render(
    <ChartersManager
      view={view}
      initial={rows}
      termSingular="Region"
      canManage={canManage}
      eyebrow="Admin"
      title="Regions"
      subline="Top-level groupings for warehouses."
    />,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('ChartersManager', () => {
  it('uses the org terminology in the heading and the New button', () => {
    renderManager();
    expect(screen.getByRole('heading', { level: 1, name: 'Regions' })).toBeInTheDocument();
    // The page title names the table's scroll region.
    expect(screen.getByRole('region', { name: 'Regions' })).toContainElement(
      screen.getByRole('table'),
    );
    expect(screen.getByRole('button', { name: 'New region' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Active' })).toHaveAttribute('aria-selected', 'true');
  });

  it('says a missing address is needed for shipping labels in words, and wraps a long address in a bounded cell', () => {
    renderManager();
    expect(screen.getByText('Needed for shipping labels')).toBeInTheDocument();
    const address = screen.getByText(
      /1200 A Very Long Industrial Parkway Building 7, Fresno, CA 93706, USA/,
    );
    const cell = address.closest('td')!;
    expect(cell.className).toMatch(/max-w-\[280px\]/);
    expect(address.className).toMatch(/break-words/);
    expect(cell.className).not.toMatch(/whitespace-nowrap/);
  });

  it('opens the archive confirm with its words and archives on confirm', async () => {
    actions.archive.mockResolvedValue({ ok: true });
    renderManager([NO_ADDRESS]);
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Archive "Harbor"?')).toBeInTheDocument();
    expect(within(dialog).getByText(/Existing warehouses keep working/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(actions.archive).toHaveBeenCalledWith('c1'));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("suggests a generic name and code in the organization's own word (S17)", async () => {
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'New region' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Name')).toHaveAttribute('placeholder', 'Region A');
    expect(within(dialog).getByLabelText(/Code/)).toHaveAttribute('placeholder', 'A');
  });

  it('keeps every dialog field, and its limits and the name rule stop a save', async () => {
    renderManager([NO_ADDRESS]);
    fireEvent.click(screen.getByRole('button', { name: 'New region' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'New region' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Code/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Description/)).toBeInTheDocument();
    for (const name of [
      'Address line 1',
      'Address line 2',
      'City',
      'State or region',
      'Postal code',
      'Country',
      'Contact name',
      'Contact email',
      'Contact phone',
    ]) {
      expect(within(dialog).getByRole('textbox', { name })).toBeInTheDocument();
    }
    expect(within(dialog).getByLabelText(/Internal notes/)).toBeInTheDocument();
    const create = within(dialog).getByRole('button', { name: 'Create region' });

    // Empty name: the rule's words, and nothing is sent.
    fireEvent.click(create);
    expect(await within(dialog).findByText('Name is required.')).toBeInTheDocument();

    // A name over 120 characters is refused the same way (react-hook-form
    // checks the limit on submit; it never reaches the server).
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'x'.repeat(121) },
    });
    fireEvent.click(create);
    expect(await within(dialog).findByText('Name is required.')).toBeInTheDocument();

    // A code over 32 characters stops the save too.
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Harbor' } });
    fireEvent.change(within(dialog).getByLabelText(/Code/), { target: { value: 'C'.repeat(33) } });
    fireEvent.click(create);
    await new Promise((r) => setTimeout(r, 50));
    expect(actions.create).not.toHaveBeenCalled();
  });

  const FILLED = {
    ...WITH_ADDRESS,
    description: 'East side campus',
    notes: 'Gate code at the desk',
    contact_name: 'Dana Example',
    contact_email: 'dana@example.com',
    contact_phone: '555-010-0123',
  };

  it('Edit sends emptied fields as cleared, keeps the others, and drops an emptied address line', async () => {
    actions.update.mockResolvedValue({ ok: true });
    renderManager([FILLED]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Code/), { target: { value: '' } });
    fireEvent.change(within(dialog).getByLabelText(/Internal notes/), { target: { value: '' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Contact name' }), {
      target: { value: '' },
    });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Postal code' }), {
      target: { value: '' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(actions.update).toHaveBeenCalledTimes(1));
    expect(actions.update).toHaveBeenCalledWith('c2', {
      name: 'Ridge',
      code: '',
      description: 'East side campus',
      notes: '',
      address: {
        line1: '1200 A Very Long Industrial Parkway Building 7',
        line2: undefined,
        city: 'Fresno',
        region: 'CA',
        postalCode: undefined,
        country: 'USA',
      },
      contactName: '',
      contactEmail: 'dana@example.com',
      contactPhone: '555-010-0123',
    });
    // An edit never sets the record's status.
    expect('status' in actions.update.mock.calls[0]![1]).toBe(false);
  });

  it('Edit leaves out an optional field that was empty and stayed empty', async () => {
    actions.update.mockResolvedValue({ ok: true });
    renderManager([NO_ADDRESS]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(actions.update).toHaveBeenCalledTimes(1));
    const [, payload] = actions.update.mock.calls[0]!;
    for (const key of [
      'code',
      'description',
      'notes',
      'contactName',
      'contactEmail',
      'contactPhone',
    ]) {
      expect(payload[key]).toBeUndefined();
    }
  });

  it('New sends an empty optional field as left out', async () => {
    actions.create.mockResolvedValue({ ok: true, data: { id: 'c9' } });
    renderManager([NO_ADDRESS]);
    fireEvent.click(screen.getByRole('button', { name: 'New region' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Harbor East' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create region' }));
    await waitFor(() => expect(actions.create).toHaveBeenCalledTimes(1));
    const [payload] = actions.create.mock.calls[0]!;
    expect(payload.name).toBe('Harbor East');
    expect(payload.status).toBe('active');
    for (const key of [
      'code',
      'description',
      'notes',
      'contactName',
      'contactEmail',
      'contactPhone',
    ]) {
      expect(payload[key]).toBeUndefined();
    }
  });
});

/**
 * B99: only an owner's or an admin's change to a charter is saved (the write
 * policy asks the admin role), so for anyone else the list is read-only: no
 * New, no Edit, Archive or Restore, no Actions column and no dialog.
 */
describe('ChartersManager for someone who cannot change charters', () => {
  it('shows the list with no New, no Actions column and no row actions', () => {
    renderManager(undefined, { canManage: false });
    expect(screen.getByRole('heading', { level: 1, name: 'Regions' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Active' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('button', { name: 'New region' })).toBeNull();
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Name',
      'Code',
      'Warehouses',
      'Users',
      'Shipping address',
    ]);
    expect(screen.getByText('Harbor')).toBeInTheDocument();
    expect(screen.getByText('Needed for shipping labels')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers no Restore in the archived view', () => {
    renderManager([NO_ADDRESS], { canManage: false, view: 'archived' });
    expect(screen.getByText('Harbor')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Restore/ })).toBeNull();
  });

  it('an empty list does not point at New, or at archiving and restoring', () => {
    const { unmount } = renderManager([], { canManage: false });
    expect(screen.getByText('No regions yet')).toBeInTheDocument();
    expect(screen.queryByText(/New region/)).toBeNull();
    expect(screen.queryByText(/Create your first/)).toBeNull();
    unmount();

    renderManager([], { canManage: false, view: 'archived' });
    expect(screen.getByText('No archived regions')).toBeInTheDocument();
    expect(screen.queryByText(/you archive|restore them/i)).toBeNull();
  });
});
