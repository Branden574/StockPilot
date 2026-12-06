import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Held files on the console's Security page (part 6, stage 6b). Pinned: each
 * held file's organization, what it was, its size, the verdict, the uploader
 * by name (or "(account deleted)"), and the days left counted from the time
 * the database answered; Remove on every held file and Release on a PO
 * import file only (and only when its place was kept); each press arms only
 * on its exact word, asks for the code in place when the step-up is stale
 * and presses again; after a press the list is read again. Nothing on the
 * panel can open a held file: no link, no picture, no download. Made-up ids
 * and names only.
 */

const ORG = '0b000000-0000-4000-8000-000000000001';
const UPLOADER = '0c000000-0000-4000-8000-000000000001';
const PO_FILE = '0d000000-0000-4000-8000-000000000001';
const PHOTO = '0d000000-0000-4000-8000-000000000002';

const h = vi.hoisted(() => ({
  read: vi.fn(),
  history: vi.fn(),
  release: vi.fn(),
  remove: vi.fn(),
  ensure: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: h.toast }));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: h.ensure, modal: null }),
}));
vi.mock('@/server/actions/platform/held-uploads', () => ({
  readHeldUploadsAction: (...a: unknown[]) => h.read(...a),
  readHeldUploadHistoryAction: (...a: unknown[]) => h.history(...a),
  releaseHeldUploadAction: (...a: unknown[]) => h.release(...a),
  removeHeldUploadAction: (...a: unknown[]) => h.remove(...a),
}));

import type { HeldUploadsView } from '@/server/services/platform/held-uploads';

import type { HeldUploadItem } from '@stockpilot/core';

import { HeldUploadsPanel } from './held-uploads-panel';

function item(over: Partial<HeldUploadItem>): HeldUploadItem {
  return {
    id: PO_FILE,
    organizationId: ORG,
    organizationName: 'Demo Co',
    organizationDeleted: false,
    surface: 'po_import_file',
    kind: 'text',
    sizeBytes: 2048,
    reason: 'upload_wrong_type',
    uploadedBy: UPLOADER,
    uploaderDeleted: false,
    heldAt: '2026-11-20T12:00:00.000Z',
    expiresAt: '2026-12-20T12:00:00.000Z',
    state: 'held',
    closedAt: null,
    closedBy: null,
    closerDeleted: false,
    expiredWhy: null,
    releasable: true,
    busy: false,
    busyAction: null,
    purgeDue: null,
    ...over,
  };
}

function view(items: HeldUploadItem[]): HeldUploadsView {
  return {
    counts: null,
    page: { generatedAt: '2026-11-28T12:00:00.000Z', state: 'held', items, nextCursor: null },
    names: { [UPLOADER]: 'Pat Example' },
  };
}

const START = view([
  item({}),
  item({
    id: PHOTO,
    surface: 'item_photo',
    kind: 'png',
    reason: 'upload_hidden_file',
    uploaderDeleted: true,
    uploadedBy: null,
  }),
]);

beforeEach(() => {
  vi.clearAllMocks();
  h.read.mockResolvedValue({ ok: true, view: view([]) });
  h.remove.mockResolvedValue({
    ok: true,
    data: {
      outcome: 'removed',
      message: 'Removed. The held copy is deleted and the file is closed.',
    },
  });
  h.release.mockResolvedValue({ ok: true, data: { outcome: 'released', message: 'Released.' } });
  h.ensure.mockResolvedValue(true);
});

describe('HeldUploadsPanel', () => {
  it('shows each held file in the console words, with no link, picture or download anywhere', () => {
    const { container } = render(<HeldUploadsPanel initial={START} timeZone={null} />);
    const table = screen.getByRole('region', { name: 'Held files' });
    expect(within(table).getAllByText('Demo Co')).toHaveLength(2);
    expect(within(table).getByText('PO import file', { exact: false })).toBeInTheDocument();
    expect(within(table).getByText('Pat Example')).toBeInTheDocument();
    expect(within(table).getByText('(account deleted)')).toBeInTheDocument();
    expect(within(table).getAllByText('2.0 KB')).toHaveLength(2);
    // 2026-12-20 is 22 days after the database's answer at 2026-11-28.
    expect(within(table).getAllByText('22 days')).toHaveLength(2);
    expect(
      container.querySelector('a, img, iframe, video, audio, object, embed, [download], [href]'),
    ).toBeNull();
  });

  it('Remove on every held file; Release on the PO import file only', () => {
    render(<HeldUploadsPanel initial={START} timeZone={null} />);
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Release' })).toHaveLength(1);
  });

  it('no Release for a PO import file whose place was not kept, nor for one being changed', () => {
    render(
      <HeldUploadsPanel
        initial={view([
          item({ releasable: false }),
          item({ id: PHOTO, busy: true, busyAction: 'remove' }),
        ])}
        timeZone={null}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Release' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(1);
    expect(screen.getByText('Being changed now')).toBeInTheDocument();
  });

  it('Remove arms only on the exact word, presses with it, then reads the list again', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<HeldUploadsPanel initial={START} timeZone={null} />);
    await user.click(screen.getAllByRole('button', { name: 'Remove' })[1]!);
    const box = screen.getByLabelText('Type REMOVE to confirm');
    const dialog = screen.getByRole('dialog');
    const go = within(dialog).getByRole('button', { name: 'Remove' });
    await user.type(box, 'remove');
    expect(go).toBeDisabled();
    await user.clear(box);
    await user.type(box, 'REMOVE');
    expect(go).toBeEnabled();
    await user.click(go);
    await waitFor(() => expect(h.remove).toHaveBeenCalledWith({ id: PHOTO, confirm: 'REMOVE' }));
    await waitFor(() => expect(h.read).toHaveBeenCalledWith({ state: 'held', cursor: null }));
    expect(h.toast.success).toHaveBeenCalledWith(
      'Removed. The held copy is deleted and the file is closed.',
    );
  });

  it('each dialog names the row by what the console shows, never a file name', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<HeldUploadsPanel initial={START} timeZone={null} />);
    await user.click(screen.getByRole('button', { name: 'Release' }));
    let named = within(screen.getByRole('dialog')).getByText(/Demo Co/);
    expect(named.textContent).toMatch(/Demo Co, .+, 2\.0 KB, held /);
    await user.keyboard('{Escape}');
    await user.click(screen.getAllByRole('button', { name: 'Remove' })[0]!);
    named = within(screen.getByRole('dialog')).getByText(/Demo Co/);
    expect(named.textContent).toMatch(/Demo Co, .+, held /);
  });

  it('the actions stay in reach on a phone: stacked and pinned to the box edge', () => {
    render(<HeldUploadsPanel initial={START} timeZone={null} />);
    const cell = screen.getAllByRole('button', { name: 'History' })[0]!.closest('td')!;
    expect(cell.className).toContain('max-sm:sticky');
    expect(cell.className).toContain('max-sm:right-0');
    expect(cell.firstElementChild!.className).toContain('max-sm:flex-col');
  });

  it('a stale step-up asks for the code in place and presses Release again', async () => {
    h.release
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'forbidden', message: 'x', details: { reason: 'aal2_required' } },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { outcome: 'still_fails', message: 'The file still fails the checks.' },
      });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<HeldUploadsPanel initial={START} timeZone={null} />);
    await user.click(screen.getByRole('button', { name: 'Release' }));
    await user.type(screen.getByLabelText('Type RELEASE to confirm'), 'RELEASE');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Release' }));
    await waitFor(() => expect(h.release).toHaveBeenCalledTimes(2));
    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.release.mock.calls).toEqual([
      [{ id: PO_FILE, confirm: 'RELEASE' }],
      [{ id: PO_FILE, confirm: 'RELEASE' }],
    ]);
    await waitFor(() =>
      expect(h.toast.warning).toHaveBeenCalledWith('The file still fails the checks.'),
    );
  });

  it('a list that could not be read says so, and shows no rows', () => {
    render(<HeldUploadsPanel initial={null} timeZone={null} />);
    expect(
      screen.getByText('Held files could not be loaded just now. Refresh to try again.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });
});
