import type { Metadata } from 'next';

import { PageHeader } from '@/components/patterns/page-header';
import { ItemThumbnailsPanel } from '@/components/platform/item-thumbnails-panel';
import { PlatformPage } from '@/components/platform/platform-page';
import { requirePlatformAdmin } from '@/lib/auth/platform-admin';
import { isNextControlFlowError, reportError } from '@/lib/error-reporter';
import {
  listThumbnailOrganizations,
  readMissingThumbnailCounts,
  THUMBNAIL_BATCH_DEFAULT,
} from '@/server/services/platform/item-thumbnails-backfill';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css), then the console's own frame (pages/platform.css): every
// rule is scoped to this area's [data-glass-page] root and to glass, so Classic
// never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';
import '@/styles/liquid-glass/pages/platform.css';

export const dynamic = 'force-dynamic';
// The press's Server Action runs under this page: one batch is up to 60
// photos, each up to two reads, one thumbnail, one upload and one update.
export const maxDuration = 300;
export const metadata: Metadata = { title: 'Maintenance · Platform' };

/** A read that fails is a warning and an unknown value, never the page down. */
async function readOrNull<T>(read: () => Promise<T>, tag: string): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    void reportError(err, { tag, level: 'warning' });
    return null;
  }
}

/**
 * MAINTENANCE: the console's one-off upkeep. For now "Make missing
 * thumbnails" (docket B31): item photos stored without a thumbnail get one,
 * one batch per press, behind the owner's own sign-in and a fresh code (the
 * press is server/actions/platform/item-thumbnails.ts). Reached from the
 * Security page's header; not in the console nav, whose Classic DOM is pinned
 * (app/(platform)/__classic__).
 *
 * requirePlatformAdmin() first, before anything is read: a refused gate is
 * Page not found.
 */
export default async function PlatformMaintenancePage() {
  await requirePlatformAdmin();

  const [counts, organizations] = await Promise.all([
    readOrNull(() => readMissingThumbnailCounts(null), 'platform.maintenance.thumbnail_count'),
    readOrNull(() => listThumbnailOrganizations(), 'platform.maintenance.organizations'),
  ]);

  return (
    <PlatformPage width="narrow">
      <PageHeader
        title="Maintenance"
        subline="One-off upkeep across every organization. Each press does one batch and is recorded in the platform audit."
      />
      <ItemThumbnailsPanel
        initialRemaining={counts?.all ?? null}
        organizations={organizations ?? []}
        batchSize={THUMBNAIL_BATCH_DEFAULT}
      />
    </PlatformPage>
  );
}
