import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The console's Maintenance page (docket B31). Pinned: requirePlatformAdmin()
 * runs before anything is read, and a refused gate (the console's Page not
 * found) reads nothing; the page reads the count of photos without a
 * thumbnail and the organizations for the picker, and hands them to the
 * panel. Made-up ids only.
 */

const ORG = '0b000000-0000-4000-8000-000000000001';

const h = vi.hoisted(() => ({
  order: [] as string[],
  gate: vi.fn(async () => undefined as unknown),
  counts: vi.fn(),
  orgs: vi.fn(),
  panel: vi.fn(),
}));

vi.mock('@/lib/auth/platform-admin', () => ({
  requirePlatformAdmin: async () => {
    h.order.push('gate');
    return h.gate();
  },
}));
vi.mock('@/server/services/platform/item-thumbnails-backfill', () => ({
  THUMBNAIL_BATCH_DEFAULT: 40,
  readMissingThumbnailCounts: (...a: unknown[]) => {
    h.order.push('counts');
    return h.counts(...a);
  },
  listThumbnailOrganizations: (...a: unknown[]) => {
    h.order.push('orgs');
    return h.orgs(...a);
  },
}));
vi.mock('@/components/platform/item-thumbnails-panel', () => ({
  ItemThumbnailsPanel: (props: Record<string, unknown>) => {
    h.panel(props);
    return <div data-testid="panel" />;
  },
}));

import MaintenancePage from './page';

beforeEach(() => {
  h.order = [];
  h.gate.mockReset();
  h.gate.mockResolvedValue({ userId: 'u' });
  h.counts.mockReset();
  h.counts.mockResolvedValue({ all: 93, organization: null });
  h.orgs.mockReset();
  h.orgs.mockResolvedValue([{ id: ORG, name: 'Example Co' }]);
  h.panel.mockReset();
});

describe('/platform/maintenance', () => {
  it('gates before anything is read', async () => {
    render(await MaintenancePage());
    expect(h.order[0]).toBe('gate');
    expect(h.order.slice(1).sort()).toEqual(['counts', 'orgs']);
  });

  it('a refused gate (Page not found) reads nothing', async () => {
    h.gate.mockRejectedValue(new Error('NEXT_HTTP_ERROR_FALLBACK;404'));
    await expect(MaintenancePage()).rejects.toThrow('404');
    expect(h.counts).not.toHaveBeenCalled();
    expect(h.orgs).not.toHaveBeenCalled();
  });

  it('hands the panel the count for every organization and the picker list', async () => {
    render(await MaintenancePage());
    expect(h.counts).toHaveBeenCalledWith(null);
    expect(h.panel).toHaveBeenCalledWith(
      expect.objectContaining({
        initialRemaining: 93,
        organizations: [{ id: ORG, name: 'Example Co' }],
        batchSize: 40,
      }),
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Maintenance' })).toBeInTheDocument();
  });

  it('a count that could not be read is handed as unknown, and the page is still drawn', async () => {
    h.counts.mockRejectedValue(new Error('db down'));
    render(await MaintenancePage());
    expect(h.panel).toHaveBeenCalledWith(expect.objectContaining({ initialRemaining: null }));
  });
});
