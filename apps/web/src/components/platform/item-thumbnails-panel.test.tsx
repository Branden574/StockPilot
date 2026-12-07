import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The console's "Make missing thumbnails" panel (docket B31). Pinned: the
 * remaining count, the organization picker (default all organizations), "Check
 * first" ticked by default, one batch per press with the result counts and a
 * plain line, the next press continuing after the last row, a stale step-up
 * asking for the code in place and pressing once more, and a refusal shown in
 * the action's own words. Made-up ids only.
 */

const ORG = '0b000000-0000-4000-8000-000000000001';
const ROW = '0c000000-0000-4000-8000-000000000009';

const h = vi.hoisted(() => ({
  make: vi.fn(),
  read: vi.fn(),
  ensure: vi.fn(async () => true),
}));
vi.mock('@/server/actions/platform/item-thumbnails', () => ({
  makeMissingThumbnailsAction: (...a: unknown[]) => h.make(...a),
  readMissingThumbnailsAction: (...a: unknown[]) => h.read(...a),
}));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: h.ensure, modal: null }),
}));

import { ItemThumbnailsPanel } from './item-thumbnails-panel';

function done(over: Record<string, unknown> = {}) {
  return {
    ok: true,
    data: {
      dryRun: false,
      organizationId: null,
      processed: 12,
      counts: { created: 12, linked: 0, wouldCreate: 0, wouldLink: 0, skipped: 0, failed: 0 },
      remaining: 110,
      remainingAll: 110,
      lastId: ROW,
      ...over,
    },
  };
}

function renderPanel() {
  return render(
    <ItemThumbnailsPanel
      initialRemaining={122}
      organizations={[{ id: ORG, name: 'Example Co' }]}
      batchSize={40}
    />,
  );
}

async function press() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Make missing thumbnails' }));
  });
}

beforeEach(() => {
  h.make.mockReset();
  h.read.mockReset();
  h.ensure.mockReset();
  h.ensure.mockResolvedValue(true);
  h.read.mockResolvedValue({ ok: true, data: { all: 122, organization: 7 } });
});

describe('ItemThumbnailsPanel', () => {
  it('shows the count, the picker on all organizations, and Check first ticked', () => {
    renderPanel();
    expect(screen.getByText('Photos without a thumbnail: 122')).toBeInTheDocument();
    const picker = screen.getByLabelText('Organization') as HTMLSelectElement;
    expect(picker.value).toBe('');
    expect(screen.getByRole('option', { name: 'All organizations' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Example Co' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Check first' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('a press with Check first ticked runs a dry run of one batch for all organizations', async () => {
    h.make.mockResolvedValue(
      done({
        dryRun: true,
        counts: { created: 0, linked: 0, wouldCreate: 12, wouldLink: 1, skipped: 0, failed: 0 },
        remaining: 122,
        remainingAll: 122,
      }),
    );
    renderPanel();
    await press();
    expect(h.make).toHaveBeenCalledWith({ dryRun: true, limit: 40 });
    expect(
      screen.getByText(
        'Checked: 12 would create, 1 would link, 0 failed. Nothing was changed. 122 photos still have no thumbnail.',
      ),
    ).toBeInTheDocument();
    // Fewer rows than a batch: that was the end, and the next press starts over.
    expect(
      screen.getByText('That was the last batch. The next press starts from the beginning.'),
    ).toBeInTheDocument();
  });

  it('after the last batch the next press starts from the beginning', async () => {
    h.make.mockResolvedValue(done({ processed: 12 }));
    renderPanel();
    await press();
    await press();
    expect(h.make).toHaveBeenLastCalledWith({ dryRun: true, limit: 40 });
  });

  it('unticked: makes them, shows every count and the plain line, and the new count', async () => {
    h.make.mockResolvedValue(done());
    renderPanel();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check first' }));
    await press();
    expect(h.make).toHaveBeenCalledWith({ dryRun: false, limit: 40 });
    expect(
      screen.getByText('Done: 12 created, 0 failed. 110 photos still have no thumbnail.'),
    ).toBeInTheDocument();
    for (const label of ['Created', 'Linked', 'Would create', 'Would link', 'Skipped', 'Failed']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByText('Photos without a thumbnail: 110')).toBeInTheDocument();
  });

  it('the next press continues after the last row of the batch before', async () => {
    h.make.mockResolvedValue(done({ processed: 40 }));
    renderPanel();
    await press();
    await press();
    expect(h.make).toHaveBeenLastCalledWith({ dryRun: true, limit: 40, afterId: ROW });
  });

  it('choosing an organization reads its count and runs only for it, from its start', async () => {
    h.make.mockResolvedValue(done({ processed: 40 }));
    renderPanel();
    await press();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Organization'), { target: { value: ORG } });
    });
    expect(h.read).toHaveBeenCalledWith({ organizationId: ORG });
    expect(screen.getByText('Photos without a thumbnail: 7')).toBeInTheDocument();
    await press();
    expect(h.make).toHaveBeenLastCalledWith({ dryRun: true, limit: 40, organizationId: ORG });
  });

  it('a stale step-up asks for the code in place and presses once more', async () => {
    h.make
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'forbidden', message: 'x', details: { reason: 'aal2_required' } },
      })
      .mockResolvedValueOnce(done());
    renderPanel();
    await press();
    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.make).toHaveBeenCalledTimes(2);
  });

  it("a refusal is shown in the action's own words", async () => {
    h.make.mockResolvedValue({
      ok: false,
      error: { code: 'forbidden', message: 'Not authorized.' },
    });
    renderPanel();
    await press();
    expect(screen.getByRole('alert')).toHaveTextContent('Not authorized.');
  });
});
