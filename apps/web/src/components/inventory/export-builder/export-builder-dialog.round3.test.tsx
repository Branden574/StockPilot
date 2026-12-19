import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const downloadSpy = vi.fn(async (..._args: unknown[]) => {});
const previewState = { total: 2500 };
const previewSpy = vi.fn(async (..._args: unknown[]) => ({
  total: previewState.total,
  truncated: previewState.total > 1000,
  slug: 'inventory' as const,
  sampleRows: [],
  readiness: { rows: 1000, withIsbn: 0, missingIsbn: 1000, withImage: 0, missingImage: 0 },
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
const format = (name: 'CSV' | 'Excel' | 'PDF') =>
  userEvent.click(screen.getByRole('radio', { name: new RegExp(name, 'i') }));

/** A download that reports "preparing", then waits until aborted. */
function hangingDownload() {
  const seen: { signal?: AbortSignal; reads: number } = { reads: 0 };
  downloadSpy.mockImplementation(
    (_req: unknown, opts: unknown) =>
      new Promise((_res, rej) => {
        const o = opts as { signal?: AbortSignal; onStage?: (s: string) => void };
        seen.signal = o.signal;
        o.onStage?.('preparing');
        const timer = setInterval(() => {
          seen.reads += 1;
        }, 5);
        o.signal?.addEventListener('abort', () => {
          clearInterval(timer);
          rej(new DOMException('aborted', 'AbortError'));
        });
      }),
  );
  return seen;
}

beforeEach(() => {
  downloadSpy.mockReset();
  downloadSpy.mockImplementation(async () => {});
  previewSpy.mockClear();
  previewState.total = 2500;
  window.localStorage.clear();
});

describe('the progress line names the rows the file holds, with separators', () => {
  const cases: Array<[string, 'CSV' | 'Excel' | 'PDF', number, 'product' | 'book', string]> = [
    ['Excel, 2,500 view', 'Excel', 2500, 'product', 'Preparing 1,000 items…'],
    ['PDF, 2,500 view', 'PDF', 2500, 'product', 'Preparing 1,000 items…'],
    ['CSV, 2,500 view', 'CSV', 2500, 'product', 'Preparing 2,500 items…'],
    ['CSV, 100,001 books', 'CSV', 100001, 'book', 'Preparing 100,000 books…'],
    ['Excel, 800 items', 'Excel', 800, 'product', 'Preparing 800 items…'],
  ];
  for (const [label, fmt, total, itemType, text] of cases) {
    it(label, async () => {
      previewState.total = total;
      hangingDownload();
      renderDialog({ rowCountHint: total, itemType });
      await screen.findByText(/^Exporting:/);
      await format(fmt);
      await userEvent.click(screen.getByRole('button', { name: 'Export file' }));
      expect(await screen.findByText(new RegExp(`^${text}`))).toBeTruthy();
    });
  }
});

describe('the on-screen count line', () => {
  it('uses separators when the sample is missing', async () => {
    previewSpy.mockImplementation(async () => {
      throw new Error('no sample');
    });
    renderDialog({ rowCountHint: 2500 });
    expect(await screen.findByText('2,500 items on screen.')).toBeTruthy();
  });
});

describe('X, Escape and a click outside while a download runs', () => {
  async function start() {
    const seen = hangingDownload();
    const { onOpenChange } = renderDialog();
    await screen.findByText(/holds the first/);
    await userEvent.click(screen.getByRole('button', { name: 'Export file' }));
    await waitFor(() => expect(seen.signal).toBeDefined());
    return { seen, onOpenChange };
  }
  async function expectCancelled(seen: { signal?: AbortSignal; reads: number }, onOpenChange: ReturnType<typeof vi.fn>) {
    expect(seen.signal!.aborted).toBe(true);
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Export file' }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Downloading|Preparing/)).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    const after = seen.reads;
    await new Promise((r) => setTimeout(r, 40));
    expect(seen.reads).toBe(after);
  }

  it('the X cancels the download and the dialog stays open', async () => {
    const { seen, onOpenChange } = await start();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await expectCancelled(seen, onOpenChange);
  });

  it('Escape cancels the download and the dialog stays open', async () => {
    const { seen, onOpenChange } = await start();
    await userEvent.keyboard('{Escape}');
    await expectCancelled(seen, onOpenChange);
  });

  it('a click outside cancels the download and the dialog stays open', async () => {
    const { seen, onOpenChange } = await start();
    const overlay = document.querySelector('[data-state="open"].fixed.inset-0, [data-slot="dialog-overlay"]') as HTMLElement | null;
    expect(overlay).not.toBeNull();
    await userEvent.click(overlay!);
    await expectCancelled(seen, onOpenChange);
  });

  it('with nothing running, the X and Escape close the dialog', async () => {
    const a = renderDialog();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(a.onOpenChange).toHaveBeenCalledWith(false);
    a.onOpenChange.mockClear();
    await userEvent.keyboard('{Escape}');
    expect(a.onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('starting a download does not move the dialog', () => {
  it('calls no scrollIntoView and moves focus to no status line', async () => {
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    hangingDownload();
    renderDialog();
    await screen.findByText(/holds the first/);
    await userEvent.click(screen.getByRole('button', { name: 'Export file' }));
    await screen.findByText(/^Preparing/);
    expect(spy).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute('role')).not.toBe('status');
  });
});
