import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));

import { toast } from 'sonner';

import { PoScanForm } from './po-scan-form';

/**
 * The scan card in the redesign (P4.C1, matrix W-PU-06):
 *
 * - The drop zone is reachable from the keyboard (it was a click-only div):
 *   Tab reaches it, Enter or Space opens the file picker, with its words kept.
 * - The "Separate POs" / "One multi-page PO" choice says which one is on
 *   (aria-pressed), and Separate stays the default.
 * - The limits and the file types keep their words, HEIC included.
 */

function pdf(name: string): File {
  return new File([new Uint8Array(16)], name, { type: 'application/pdf' });
}

describe('PoScanForm drop zone and choice (redesign)', () => {
  it('opens the file picker from the keyboard as a click does', async () => {
    const user = userEvent.setup();
    render(<PoScanForm />);
    const input = screen.getByTestId('po-scan-file-input') as HTMLInputElement;
    const pick = vi.spyOn(input, 'click').mockImplementation(() => {});

    const zone = screen.getByRole('button', { name: /drop a photo or pdf of your po/i });
    expect(zone).toHaveTextContent('Up to 5 files · 8 MB each · JPEG, PNG, WEBP, HEIC, or PDF');

    await user.tab(); // PO name
    await user.tab(); // PO number
    await user.tab();
    expect(zone).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(pick).toHaveBeenCalledTimes(1);
    await user.keyboard(' ');
    expect(pick).toHaveBeenCalledTimes(2);
  });

  it('marks which of the two ways is chosen, Separate POs by default', async () => {
    const user = userEvent.setup();
    render(<PoScanForm />);
    await user.upload(screen.getByTestId('po-scan-file-input'), [pdf('a.pdf'), pdf('b.pdf')]);

    const separate = screen.getByRole('button', { name: /separate pos/i });
    const combined = screen.getByRole('button', { name: /one multi-page po/i });
    expect(separate).toHaveAttribute('aria-pressed', 'true');
    expect(combined).toHaveAttribute('aria-pressed', 'false');

    await user.click(combined);
    expect(separate).toHaveAttribute('aria-pressed', 'false');
    expect(combined).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('PoScanForm PO number box', () => {
  it('sends a typed PO number with the scan, trimmed', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, id: 'imp-1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<PoScanForm />);
    await user.upload(screen.getByTestId('po-scan-file-input'), [pdf('a.pdf')]);
    await user.type(screen.getByLabelText('PO number'), '  ABC-000123 ');
    await user.click(screen.getByRole('button', { name: /extract/i }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = (fetchMock.mock.calls[0] as unknown as [string, { body: FormData }])[1].body;
    expect(body.get('poNumber')).toBe('ABC-000123');
    vi.unstubAllGlobals();
  });

  it('sends no poNumber field when the box is empty', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, id: 'imp-1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<PoScanForm />);
    await user.upload(screen.getByTestId('po-scan-file-input'), [pdf('a.pdf')]);
    await user.click(screen.getByRole('button', { name: /extract/i }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = (fetchMock.mock.calls[0] as unknown as [string, { body: FormData }])[1].body;
    expect(body.has('poNumber')).toBe(false);
    vi.unstubAllGlobals();
  });

  it('never sends the typed number when each file becomes its own import', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, imports: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<PoScanForm />);
    await user.type(screen.getByLabelText('PO number'), 'ABC-000123');
    await user.upload(screen.getByTestId('po-scan-file-input'), [pdf('a.pdf'), pdf('b.pdf')]);
    await user.click(screen.getByRole('button', { name: /extract/i }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = (fetchMock.mock.calls[0] as unknown as [string, { body: FormData }])[1].body;
    expect(body.get('mode')).toBe('separate');
    expect(body.has('poNumber')).toBe(false);
    vi.unstubAllGlobals();
  });
});

// B107: a scan that got no answer says so, never the browser's words.
describe('PoScanForm when the request gets no answer', () => {
  it("says the server couldn't be reached", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    render(<PoScanForm />);
    await user.upload(screen.getByTestId('po-scan-file-input'), [pdf('a.pdf')]);
    await user.click(screen.getByRole('button', { name: /extract/i }));
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't reach the server. Check your connection and try again.",
      ),
    );
    expect(toast.error).not.toHaveBeenCalledWith('Failed to fetch');
    vi.unstubAllGlobals();
  });
});
