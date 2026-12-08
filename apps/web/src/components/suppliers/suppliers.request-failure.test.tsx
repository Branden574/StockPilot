import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { vendorRiskQuestionsFor, type VendorRiskAnswers } from '@stockpilot/core';

import type { SupplierRiskItem } from '@/server/services/supplier-risk';
import { offline, recordEscapedRejections, signInRedirect } from '@/test/rejected-request';

// ---------------------------------------------------------------------------
// B40: Suppliers. Archive, Restore, the supplier form, and the vendor review's
// Save draft, Finish the review, Discard draft, Save the item and Show the
// other version awaited their action with no catch. A request that got no
// answer (offline, a server error, a deploy) left the button spinning (the
// Archive and Restore questions could not be closed) or reached the error
// page, with nothing said about what did or did not happen.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  refresh: vi.fn(),
  archive: vi.fn(),
  restore: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  save: vi.fn(),
  finish: vi.fn(),
  discard: vi.fn(),
  item: vi.fn(),
  latest: vi.fn(),
}));

// The real unstable_rethrow stays, so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push: vi.fn(), refresh: h.refresh }),
  usePathname: () => '/dashboard/suppliers',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href, ...rest }, children),
  };
});
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: vi.fn(async () => true), modal: null }),
}));
vi.mock('@/server/actions/suppliers', () => ({
  archiveSupplierAction: (...a: unknown[]) => h.archive(...a),
  restoreSupplierAction: (...a: unknown[]) => h.restore(...a),
  createSupplierAction: (...a: unknown[]) => h.create(...a),
  updateSupplierAction: (...a: unknown[]) => h.update(...a),
}));
vi.mock('@/server/actions/supplier-risk', () => ({
  saveSupplierRiskDraftAction: (...a: unknown[]) => h.save(...a),
  finishSupplierRiskReviewAction: (...a: unknown[]) => h.finish(...a),
  discardSupplierRiskDraftAction: (...a: unknown[]) => h.discard(...a),
  updateSupplierRiskItemAction: (...a: unknown[]) => h.item(...a),
  loadSupplierRiskLatestAction: (...a: unknown[]) => h.latest(...a),
}));

import { toast } from 'sonner';

import { SupplierRiskReviewForm } from './risk/review-form';
import { SupplierRiskItems } from './risk/review-items';
import { SuppliersManager } from './suppliers-manager';

const ROW = {
  id: 's1',
  name: 'Acme Supplies',
  contact_name: 'Ana',
  email: 'orders@acme.test',
  phone: '555-010-0100',
  website: null,
  notes: null,
};

// A redirect handled by the page leaves nothing behind (see recordEscapedRejections).
const escaped = recordEscapedRejections();

beforeEach(() => {
  vi.clearAllMocks();
  for (const f of Object.values(h)) f.mockReset();
});

describe('Suppliers when a request gets no answer', () => {
  it('Archive says it did not happen, and the question stays and can be closed', async () => {
    h.archive.mockRejectedValueOnce(offline());
    render(<SuppliersManager initial={[ROW]} canManage />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive Acme Supplies' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't archive the supplier. Check your connection and try again.",
      ),
    );
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Archive' })).toBeEnabled(),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Restore says it did not happen, and works again', async () => {
    h.restore.mockRejectedValueOnce(offline());
    render(<SuppliersManager initial={[ROW]} view="archived" canManage />);
    fireEvent.click(screen.getByRole('button', { name: /Restore/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't restore the supplier. Check your connection and try again.",
      ),
    );
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Restore' })).toBeEnabled(),
    );
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('Create supplier says to check the suppliers list before trying again, and keeps the form', async () => {
    h.create.mockRejectedValueOnce(offline());
    render(<SuppliersManager initial={[]} canManage />);
    fireEvent.click(screen.getByRole('button', { name: /New supplier/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Harbor Paper' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create supplier' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the supplier was created. Check the suppliers list before trying again.",
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the rejected call is handled, never left to escape').toEqual([]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Harbor Paper');
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Create supplier' })).toBeEnabled(),
    );
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('Save changes says the supplier was not saved, and keeps the form', async () => {
    h.update.mockRejectedValueOnce(offline());
    render(<SuppliersManager initial={[ROW]} canManage />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't save the supplier. Check your connection and try again.",
      ),
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('the supplier form says nothing on the way to sign-in', async () => {
    h.create.mockRejectedValueOnce(signInRedirect());
    render(<SuppliersManager initial={[]} canManage />);
    fireEvent.click(screen.getByRole('button', { name: /New supplier/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Harbor Paper' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create supplier' }));
    await waitFor(() => expect(h.create).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the redirect is handled, never left to escape').toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

const SUPPLIER = '5a5a5a5a-0000-4000-8000-000000000001';
const ME = '11111111-1111-4111-8111-111111111111';
const DRAFT_AT = '2026-11-27T10:00:00.123456+00:00';
const asked = vendorRiskQuestionsFor('staff');

function staffAllYes(): VendorRiskAnswers {
  const out: VendorRiskAnswers = {};
  for (const q of asked)
    out[q.key] = q.date ? { answer: 'yes', date: '2026-10-01' } : { answer: 'yes' };
  return out;
}

function renderForm(over: Partial<React.ComponentProps<typeof SupplierRiskReviewForm>> = {}) {
  return render(
    <SupplierRiskReviewForm
      supplierId={SUPPLIER}
      supplierName="Example Supply Co"
      orgToday="2026-11-27"
      utcToday="2026-11-28"
      start={{ dataLevel: 'staff', answers: staffAllYes(), from: 'draft' }}
      draftUpdatedAt={DRAFT_AT}
      canWrite
      canDiscard
      people={[{ userId: ME, name: 'Avery Example' }]}
      timeZone="America/Los_Angeles"
      {...over}
    />,
  );
}

const RISK_ITEM: SupplierRiskItem = {
  id: '17e17e17-0000-4000-8000-000000000001',
  reviewId: 'e1e1e1e1-0000-4000-8000-000000000001',
  questionKey: 'breach_notice',
  answer: 'no',
  severity: 'high',
  finding: 'No clause in the contract.',
  action: 'Ask for a clause.',
  ownerUserId: ME,
  ownerName: 'Avery Example',
  ownerIsAdmin: true,
  dueOn: '2026-12-31',
  status: 'open',
  closedAt: null,
  changedByName: 'Blake Example',
  changedByDeleted: false,
  changedAt: '2026-11-27T10:00:00Z',
  acceptedByName: null,
  acceptedByDeleted: false,
  acceptedReason: null,
};

describe('the vendor review when a request gets no answer', () => {
  it('Save draft says the draft was not saved where a refusal is said, and works again', async () => {
    h.save.mockRejectedValueOnce(offline());
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      "We couldn't save the draft. Check your connection and try again.",
    );
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled();
    expect(h.refresh).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('Finish the review says to check the vendor review before trying again, and keeps the panel', async () => {
    h.finish.mockRejectedValueOnce(offline());
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Finish the review…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish the review' }));
    await waitFor(() => expect(h.finish).toHaveBeenCalledTimes(1));
    expect((await screen.findByRole('alert')).textContent).toContain(
      "We couldn't confirm that the review was finished. Check the vendor review before trying again.",
    );
    expect(document.querySelector('[data-slot="supplier-risk-finish"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Finish the review' })).toBeEnabled();
    expect(h.refresh).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('Discard draft says the draft was not discarded, and closes the question', async () => {
    h.discard.mockRejectedValueOnce(offline());
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard draft' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await screen.findByRole('alert')).textContent).toContain(
      "We couldn't discard the draft. Check your connection and try again.",
    );
    expect(screen.getByRole('button', { name: 'Discard draft' })).toBeEnabled();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('Show the other version says it could not be read, and works again', async () => {
    h.finish.mockResolvedValueOnce({
      ok: false,
      error: {
        code: 'conflict',
        message: 'This draft was changed in another window, or by another admin.',
        details: { reason: 'draft_moved' },
      },
    });
    h.latest.mockRejectedValueOnce(offline());
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Finish the review…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish the review' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show the other version' }));
    await waitFor(() => expect(h.latest).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText(/The other version could not be read just now/),
    ).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the rejected read is handled, never left to escape').toEqual([]);
    expect(screen.getByRole('button', { name: 'Show the other version' })).toBeEnabled();
  });

  it('Save the item says the item was not saved, and keeps the form', async () => {
    h.item.mockRejectedValueOnce(offline());
    render(
      <SupplierRiskItems
        reviewId="r"
        items={[RISK_ITEM]}
        people={[{ userId: ME, name: 'Avery Example' }]}
        canWrite
        orgToday="2026-11-27"
        timeZone="America/Los_Angeles"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Change the item/ }));
    const form = screen.getByRole('form', { name: 'Change this item' });
    fireEvent.click(within(form).getByRole('button', { name: 'Save the item' }));
    await waitFor(() => expect(h.item).toHaveBeenCalledTimes(1));
    expect((await screen.findByRole('alert')).textContent).toContain(
      "We couldn't save the item. Check your connection and try again.",
    );
    expect(screen.getByRole('form', { name: 'Change this item' })).toBeInTheDocument();
    expect(within(form).getByRole('button', { name: 'Save the item' })).toBeEnabled();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('says nothing on the way to sign-in', async () => {
    h.save.mockRejectedValueOnce(signInRedirect());
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(h.save).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the redirect is handled, never left to escape').toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
