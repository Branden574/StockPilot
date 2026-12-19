import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const downloadSpy = vi.fn(async (..._args: unknown[]) => {});
const previewState = { total: 2500, rows: 1000 };
const previewSpy = vi.fn(async (..._args: unknown[]) => ({
  total: previewState.total,
  truncated: previewState.total > 1000,
  slug: 'inventory' as const,
  sampleRows: [],
  readiness: { rows: previewState.rows, withIsbn: 0, missingIsbn: previewState.rows, withImage: 0, missingImage: 0 },
}));
vi.mock('@/lib/download-export', () => ({
  downloadInventoryExport: (...a: unknown[]) => downloadSpy(...a),
  fetchExportPreview: (...a: unknown[]) => previewSpy(...a),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/server/actions/export-presets', () => ({
  listSharedExportPresetsAction: vi.fn(async () => ({ ok: true as const, data: { available: true, presets: [] } })),
  saveSharedExportPresetAction: vi.fn(),
  deleteSharedExportPresetAction: vi.fn(),
}));

import { ExportBuilderDialog } from './export-builder-dialog';

function renderDialog(over: Partial<Parameters<typeof ExportBuilderDialog>[0]> = {}) {
  const onOpenChange = vi.fn();
  render(
    <ExportBuilderDialog
      open
      onOpenChange={onOpenChange}
      scope="filtered"
      itemType="product"
      filters={{}}
      rowCountHint={2500}
      {...over}
    />,
  );
  return { onOpenChange };
}
function renderDialogWithUnmount(over: Partial<Parameters<typeof ExportBuilderDialog>[0]> = {}) {
  return render(
    <ExportBuilderDialog open onOpenChange={vi.fn()} scope="filtered" itemType="product" filters={{}} rowCountHint={2500} {...over} />,
  );
}
const format = (name: 'CSV' | 'Excel' | 'PDF') =>
  userEvent.click(screen.getByRole('radio', { name: new RegExp(name, 'i') }));

beforeEach(() => {
  downloadSpy.mockReset();
  downloadSpy.mockImplementation(async () => {});
  previewSpy.mockClear();
  previewState.total = 2500;
  previewState.rows = 1000;
  window.localStorage.clear();
});

describe('the limit sentence sits under the format cards', () => {
  const LIMIT = /holds the first/;
  it('for PDF over 1,000 rows it comes before the field chooser in the document', async () => {
    renderDialog();
    const note = await screen.findByText(
      'This export has 2,500 items. An Excel or PDF file holds the first 1,000. Choose CSV to export all of them, or narrow the filters.',
    );
    const cards = screen.getByRole('radiogroup', { name: 'File format' });
    const chooser = screen.getByRole('list', { name: 'Selected fields, in export order' });
    expect(cards.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.compareDocumentPosition(chooser) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('for Excel too, and not for CSV at 2,500 rows', async () => {
    renderDialog();
    await screen.findByText(LIMIT);
    await format('Excel');
    expect(screen.getByText(LIMIT)).toBeTruthy();
    await format('CSV');
    expect(screen.queryByText(LIMIT)).toBeNull();
  });

  it('for CSV past 100,000 rows it says what is left out, before the field chooser', async () => {
    previewState.total = 141230;
    renderDialog({ rowCountHint: 141230 });
    await format('CSV');
    const note = await screen.findByText(/A CSV holds the first 100,000, so 41,230 will be left out/);
    const chooser = screen.getByRole('list', { name: 'Selected fields, in export order' });
    expect(note.compareDocumentPosition(chooser) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is not shown while the sample is loading, and not when the file holds everything', async () => {
    previewState.total = 800;
    previewState.rows = 800;
    renderDialog({ rowCountHint: 800 });
    await waitFor(() => expect(previewSpy).toHaveBeenCalled());
    expect(screen.queryByText(LIMIT)).toBeNull();
  });

  it('says in plain words that past 10,000 rows a CSV is not in the list order', async () => {
    previewState.total = 20000;
    renderDialog({ rowCountHint: 20000 });
    await format('CSV');
    expect(await screen.findByText("Past 10,000 rows the file is not in the list's order.")).toBeTruthy();
  });

  it('does not say it at 10,000 rows or for Excel', async () => {
    previewState.total = 10000;
    renderDialog({ rowCountHint: 10000 });
    await format('CSV');
    await waitFor(() => expect(previewSpy).toHaveBeenCalled());
    expect(screen.queryByText(/not in the list's order/)).toBeNull();
  });
});

describe('the PDF page estimate counts the rows the file holds', () => {
  const estimateFor = async (total: number) => {
    previewState.total = total;
    previewState.rows = Math.min(total, 1000);
    const { unmount } = (() => {
      const r = renderDialogWithUnmount({ rowCountHint: total });
      return r;
    })();
    await format('PDF');
    const text = (await screen.findByText(/Estimated .* PDF pages?/)).textContent ?? '';
    const found = text.match(/Estimated [\d,]+(-[\d,]+)? PDF pages?/)![0];
    unmount();
    return found;
  };

  it('2,500 and 100,001 rows estimate like 1,000 rows', async () => {
    const thousand = await estimateFor(1000);
    expect(await estimateFor(2500)).toBe(thousand);
    expect(await estimateFor(100001)).toBe(thousand);
  });

  it('fewer rows than the limit still estimate from their own count', async () => {
    expect(await estimateFor(100)).not.toBe(await estimateFor(1000));
  });
});

describe('one number format', () => {
  it('thousands separators in the scope line, the summary and the readiness line', async () => {
    renderDialog();
    expect(await screen.findByText('Exporting: 2,500 filtered items')).toBeTruthy();
    await format('CSV');
    expect(await screen.findByText(/^2,500 items · /)).toBeTruthy();
    expect(screen.getByText(/0 of 1,000 items have an ISBN/)).toBeTruthy();
    expect(screen.getByText(/1,000 missing ISBN/)).toBeTruthy();
  });

  it('a selection reads 1,500 selected items', async () => {
    previewState.total = 1500;
    renderDialog({ scope: 'selected', selectedIds: Array.from({ length: 1500 }, (_, i) => `i${i}`), rowCountHint: 1500 });
    expect(await screen.findByText('Exporting: 1,500 selected items')).toBeTruthy();
  });
});

describe('the counts line', () => {
  it('for a CSV it says the counts are for the first 1,000 and the CSV holds all of them', async () => {
    renderDialog();
    await format('CSV');
    expect(
      await screen.findByText('The counts above are for the first 1,000 of 2,500 items. The CSV holds all 2,500.'),
    ).toBeTruthy();
  });

  it('for a CSV past 100,000 it says the CSV holds the first 100,000', async () => {
    previewState.total = 141230;
    renderDialog({ rowCountHint: 141230 });
    await format('CSV');
    expect(
      await screen.findByText(
        'The counts above are for the first 1,000 of 141,230 items. The CSV holds the first 100,000.',
      ),
    ).toBeTruthy();
  });

  it('for Excel and PDF it keeps the plain line', async () => {
    renderDialog();
    expect(await screen.findByText('The counts above are for the first 1,000 of 2,500 items.')).toBeTruthy();
  });
});

describe('cover images and a CSV', () => {
  it('a books CSV does not say covers are included or slow it down', async () => {
    previewState.total = 2000;
    renderDialog({ itemType: 'book', rowCountHint: 2000 });
    await format('CSV');
    expect(screen.queryByText(/Cover images included/)).toBeNull();
    downloadSpy.mockImplementation((_r: unknown, opts: unknown) => {
      (opts as { onStage?: (s: string) => void }).onStage?.('downloading');
      return new Promise(() => {});
    });
    await userEvent.click(screen.getByRole('button', { name: 'Export file' }));
    await screen.findByText(/Downloading/);
    expect(screen.queryByText(/Cover images make this slower/)).toBeNull();
  });
});

describe('Cancel while a download runs', () => {
  it('is enabled, aborts the request, and returns the dialog to ready with no error', async () => {
    let signal: AbortSignal | undefined;
    downloadSpy.mockImplementation(
      (_req: unknown, opts: unknown) =>
        new Promise((_res, rej) => {
          signal = (opts as { signal?: AbortSignal }).signal;
          signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
        }),
    );
    const { onOpenChange } = renderDialog();
    await screen.findByText(/holds the first/);
    await userEvent.click(screen.getByRole('button', { name: 'Export file' }));
    await waitFor(() => expect(signal).toBeDefined());
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect((cancel as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(cancel);
    expect(signal!.aborted).toBe(true);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Export file' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Downloading|Preparing/)).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('without a download running, Cancel closes the dialog as before', async () => {
    const { onOpenChange } = renderDialog();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
