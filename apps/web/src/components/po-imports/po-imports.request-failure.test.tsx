import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { offline, recordEscapedRejections, signInRedirect } from '@/test/rejected-request';

// ---------------------------------------------------------------------------
// B40: PO imports. Upload & parse, Edit import name, Confirm mappings,
// Re-parse, Cancel import and Create items set a busy flag, awaited the action
// with no catch and cleared the flag only when it answered. A request that
// got no answer (offline, a server error, a deploy) left the button spinning,
// and the Cancel import question and the Create items window could not be
// closed, with nothing said.
// ---------------------------------------------------------------------------

beforeAll(() => {
  // Radix Select needs pointer-capture APIs happy-dom does not implement.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
});

const { push, refresh } = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
// The real unstable_rethrow stays, so isControlFlow recognises a redirect.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ push, refresh }),
}));
// sonner's real toast blows the stack under happy-dom (po-upload-form tests).
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));
vi.mock('@/server/actions/po-imports', () => ({
  presignPoUploadAction: vi.fn(),
  recordPoUploadAction: vi.fn(),
  parsePoImportAction: vi.fn(),
  renamePoImportAction: vi.fn(),
  confirmPoImportMappingsAction: vi.fn(),
  approvePoImportAction: vi.fn(),
  cancelPoImportAction: vi.fn(),
  createItemsFromPoLinesAction: vi.fn(),
  findDuplicatesForPoLinesAction: vi.fn(),
  resolvePoImportLineResultsAction: vi.fn(),
}));

import { toast } from 'sonner';

import {
  cancelPoImportAction,
  confirmPoImportMappingsAction,
  createItemsFromPoLinesAction,
  findDuplicatesForPoLinesAction,
  parsePoImportAction,
  presignPoUploadAction,
  recordPoUploadAction,
  renamePoImportAction,
  resolvePoImportLineResultsAction,
} from '@/server/actions/po-imports';

import type { PoImportLineRow, PoImportRow } from '@/server/services/po-imports';

import { CreateItemsModal } from './create-items-modal';
import { MappingConfirmation } from './mapping-confirmation';
import { PoImportDetail } from './po-import-detail';
import { PoImportRenameButton } from './po-import-rename-button';
import { PoUploadForm } from './po-upload-form';

// A redirect handled by the page leaves nothing behind (see recordEscapedRejections).
const escaped = recordEscapedRejections();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolvePoImportLineResultsAction).mockResolvedValue({ ok: true, data: {} } as never);
  vi.mocked(findDuplicatesForPoLinesAction).mockResolvedValue({
    ok: true,
    data: { matches: {} },
  } as never);
});

describe('Upload & parse when a step gets no answer', () => {
  beforeEach(() => {
    vi.mocked(presignPoUploadAction).mockResolvedValue({
      ok: true,
      data: { uploadUrl: 'https://storage.test/put', storagePath: 'org-1/po-imports/x.csv' },
    } as never);
    vi.mocked(recordPoUploadAction).mockResolvedValue({
      ok: true,
      data: { id: 'imp-1', duplicateOf: null, reimportOfCancelled: null },
    } as never);
    vi.mocked(parsePoImportAction).mockResolvedValue({ ok: true, data: undefined } as never);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })) as never);
    // happy-dom has no SubtleCrypto; only getting past the digest matters.
    vi.stubGlobal('crypto', {
      ...globalThis.crypto,
      subtle: { digest: vi.fn(async () => new ArrayBuffer(32)) },
    });
  });

  async function upload() {
    const user = userEvent.setup();
    render(<PoUploadForm />);
    await user.upload(
      screen.getByLabelText('PO file (PDF or CSV)'),
      new File(['sku,qty\nA,1\n'], 'order.csv', { type: 'text/csv' }),
    );
    await user.click(screen.getByRole('button', { name: /Upload & parse/i }));
  }

  // Before the upload is recorded, the same file sent again is safe: it is
  // recorded by its checksum, so a file that did land opens its import.
  it('says the file was not uploaded, and Upload & parse works again', async () => {
    vi.mocked(presignPoUploadAction).mockRejectedValueOnce(offline());
    await upload();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't upload the file. Check your connection and try again.",
      ),
    );
    expect(screen.getByRole('button', { name: /Upload & parse/i })).toBeEnabled();
    expect(push).not.toHaveBeenCalled();
  });

  it('says the same when the file itself or the record step gets no answer', async () => {
    vi.mocked(recordPoUploadAction).mockRejectedValueOnce(offline());
    await upload();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't upload the file. Check your connection and try again.",
      ),
    );
    expect(parsePoImportAction).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Upload & parse/i })).toBeEnabled();
  });

  // After it is recorded, only the read got no answer: the file is there, and
  // the page stays put rather than opening the import with no connection.
  it('says the file was uploaded but not read, without leaving the page', async () => {
    vi.mocked(parsePoImportAction).mockRejectedValueOnce(offline());
    await upload();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "The file was uploaded, but we couldn't start reading it.",
      ),
    );
    expect(recordPoUploadAction).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Upload & parse/i })).toBeEnabled();
  });

  it('says nothing on the way to sign-in', async () => {
    vi.mocked(recordPoUploadAction).mockRejectedValueOnce(signInRedirect());
    await upload();
    await waitFor(() => expect(recordPoUploadAction).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'the redirect is handled, never left to escape').toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('Edit import name when the save gets no answer', () => {
  it('says the name was not saved, keeps the dialog and the typed name, and Save works again', async () => {
    vi.mocked(renamePoImportAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    render(
      <PoImportRenameButton poImportId="imp-1" currentName="August order" fileName="po.csv" />,
    );
    await user.click(screen.getByRole('button', { name: 'Edit import name' }));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText('PO name');
    await user.clear(field);
    await user.type(field, 'September order');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't save the import name. Check your connection and try again.",
      ),
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('PO name')).toHaveValue('September order');
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(refresh).not.toHaveBeenCalled();
  });
});

const MAPPING_LINE = {
  id: 'l1',
  po_import_id: 'imp-1',
  line_number: 1,
  line_type: 'inventory',
  qty_ordered_original: 3,
  uom_original: 'EA',
  description: 'Home Jersey',
  unit_cost: 40,
  line_total: 120,
  vendor_item_number: null,
  vendor_product_number: null,
  auxiliary_number: null,
  coa_code: null,
  item_id: null,
  suggested_item_id: null,
  match_status: 'needs_review',
  match_confidence: null,
  extraction_confidence: 0.95,
  exception_reason: null,
  variant_size: 'M',
  variant_size_original: 'M',
  variant_size_system: null,
  variant_width: null,
  variant_fit: null,
  variant_color: 'Red',
  jersey_number: null,
  player_name: null,
  group_hint: 'Home Jersey',
  serial_hint: null,
  suggested_group_id: null,
  mapping_confidence: 0.4,
} as PoImportLineRow;

describe('Confirm mappings when the save gets no answer', () => {
  it('says the mappings were not confirmed, keeps the answer, and Confirm mappings works again', async () => {
    vi.mocked(confirmPoImportMappingsAction).mockRejectedValueOnce(offline());
    const onConfirmed = vi.fn();
    const user = userEvent.setup();
    render(
      <MappingConfirmation
        poImportId="11111111-1111-4111-8111-111111111111"
        lines={[MAPPING_LINE]}
        editable
        onConfirmed={onConfirmed}
      />,
    );
    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'Ignore — clear these values' }));
    await user.click(screen.getByRole('button', { name: /confirm mappings/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm the mappings. Check your connection and try again.",
      ),
    );
    expect(screen.getByRole('button', { name: /confirm mappings/i })).toBeEnabled();
    expect(onConfirmed).not.toHaveBeenCalled();
  });
});

const HEADER = {
  id: 'imp-1',
  organization_id: 'org-1',
  uploaded_by: 'user-1',
  source_type: 'csv',
  extraction_confidence: null,
  extraction_model: null,
  vendor_id: null,
  warehouse_id: null,
  file_name: 'po.csv',
  file_mime_type: 'text/csv',
  file_size: 2048,
  storage_path: 'imports/po.csv',
  sha256: 'abc',
  status: 'parsed',
  parse_error: null,
  approved_po_id: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
} as PoImportRow;

const DETAIL_LINE = {
  id: 'line-1',
  po_import_id: 'imp-1',
  line_number: 1,
  line_type: 'inventory',
  qty_ordered_original: 10,
  uom_original: 'EA',
  description: 'Blue Widget carton',
  unit_cost: 2,
  line_total: 20,
  vendor_item_number: 'V-BW-1',
  vendor_product_number: null,
  auxiliary_number: null,
  coa_code: null,
  item_id: null,
  match_status: 'needs_review',
  match_confidence: null,
  extraction_confidence: null,
  exception_reason: null,
} as PoImportLineRow;

function renderDetail() {
  return render(
    <PoImportDetail
      header={HEADER}
      lines={[DETAIL_LINE]}
      suppliers={[{ id: 'sup-1', name: 'Acme' }]}
      warehouses={[{ id: 'wh-1', name: 'Main' }]}
      charters={[]}
      locations={[]}
      items={[]}
    />,
  );
}

describe('the PO import page when a request gets no answer', () => {
  it('Re-parse says the import was not parsed again, and works again', async () => {
    vi.mocked(parsePoImportAction).mockRejectedValueOnce(offline());
    renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Re-parse' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't parse the import again. Check your connection and try again.",
      ),
    );
    expect(screen.getByRole('button', { name: 'Re-parse' })).toBeEnabled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('Cancel import says it did not happen, and the question stays and closes with Keep import', async () => {
    vi.mocked(cancelPoImportAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    renderDetail();
    await user.click(screen.getByRole('button', { name: 'Cancel import' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel import' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't cancel the import. Check your connection and try again.",
      ),
    );
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Cancel import' })).toBeEnabled(),
    );

    await user.click(within(dialog).getByRole('button', { name: 'Keep import' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(refresh).not.toHaveBeenCalled();
  });
});

function renderCreateItems() {
  const onOpenChange = vi.fn();
  const onSuccess = vi.fn();
  render(
    <CreateItemsModal
      open
      onOpenChange={onOpenChange}
      poImportId="imp-1"
      vendorId="sup-1"
      warehouseId="wh-1"
      charterId={null}
      locationId={null}
      itemType="product"
      lines={[DETAIL_LINE]}
      categories={[]}
      onSuccess={onSuccess}
    />,
  );
  return { onOpenChange, onSuccess };
}

describe('Create items when a request gets no answer', () => {
  it("says to check the import's lines before trying again, and the window works and closes again", async () => {
    vi.mocked(createItemsFromPoLinesAction).mockRejectedValueOnce(offline());
    const user = userEvent.setup();
    const { onOpenChange, onSuccess } = renderCreateItems();
    await user.click(screen.getByRole('button', { name: /^confirm$/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm that the items were created. Check the import's lines before trying again.",
      ),
    );
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: /^confirm$/i })).toBeEnabled());
    // The window is free again: Cancel closes it.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  // The two reads the window starts when it opens are advisory: a refused one
  // is passed over without a word, and so is one that gets no answer. Before,
  // the rejected call escaped as an unhandled rejection.
  it('opens without the duplicate hints or the line verdicts when their reads get no answer', async () => {
    vi.mocked(findDuplicatesForPoLinesAction).mockRejectedValueOnce(offline());
    vi.mocked(resolvePoImportLineResultsAction).mockRejectedValueOnce(offline());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderCreateItems();
    await waitFor(() => expect(findDuplicatesForPoLinesAction).toHaveBeenCalled());
    await waitFor(() => expect(resolvePoImportLineResultsAction).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(escaped, 'neither read is left to escape').toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
    // Both progress notes are gone and Confirm is offered.
    expect(screen.queryByText(/scanning for matches/)).toBeNull();
    expect(screen.queryByText(/checking what each line will do/)).toBeNull();
    expect(screen.getByRole('button', { name: /^confirm$/i })).toBeEnabled();
    warn.mockRestore();
  });
});
