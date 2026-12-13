import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { PageHeader } from '@/components/patterns/page-header';
import { ArchiveCleanupPanel } from '@/components/settings/archive-cleanup-panel';
import { AutoArchivePanel } from '@/components/settings/auto-archive-panel';
import { SettingsPage } from '@/components/settings/settings-nav';
import { SettingsReadFailed } from '@/components/settings/settings-read-failed';
import { reportError } from '@/lib/error-reporter';
import { parseAutoDeleteArchivedSettings } from '@/server/services/archive-cleanup';
import {
  countEligibleForAutoArchive,
  parseAutoArchiveSettings,
} from '@/server/services/auto-archive';
import { withContext } from '@/server/services/context';

import { canEditAdminOnlySetting } from '@stockpilot/core';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css): every rule is scoped to this area's [data-glass-page] root
// and to glass, so Classic never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';

export const metadata: Metadata = { title: 'Archived item cleanup' };

export default async function InventoryCleanupSettingsPage() {
  // withContext() (not the lighter requireOrgContext()) because this page
  // now calls countEligibleForAutoArchive(ctx, ...), a ServiceContext-taking
  // service function — ctx.supabase below is the SAME client requireOrgContext's
  // callers would have created separately via createClient().
  const ctx = await withContext();
  // items:delete = same gate as Recovery, for the auto-DELETE panel below.
  // items:update = the (lighter) gate for the auto-ARCHIVE panel, which is
  // reversible. Reach the page with either; each panel is shown only to
  // callers who can actually save it.
  //
  // Both settings save to the inventory module row's settings, which the
  // database lets only an owner or admin write, so each panel asks the admin
  // role beside its permission, and a manager or staff member is sent back
  // to Settings (the actions ask the same).
  const canDelete = canEditAdminOnlySetting(ctx, 'items:delete');
  const canUpdate = canEditAdminOnlySetting(ctx, 'items:update');
  if (!canDelete && !canUpdate) redirect('/dashboard/settings');

  const supabase = ctx.supabase;

  const { data: mod, error: modError } = await supabase
    .from('organization_modules')
    .select('settings')
    .eq('organization_id', ctx.organizationId)
    .eq('module_id', 'inventory')
    .maybeSingle();

  const header = (
    <PageHeader
      title="Inventory cleanup"
      subline="Automate what happens to inactive inventory: archive items that stay out of stock, and (for admins) remove items that have been archived for a long time. Archiving is reversible; deletion only ever soft-deletes, so nothing is lost permanently."
    />
  );

  // A failed read is not "never configured". Each panel saves its whole
  // setting (on or off and its days), so panels seeded from the OFF defaults
  // here would write them over the stored settings once reads work again. Say
  // the page could not be read and offer Try again; no row still means OFF.
  if (modError) {
    void reportError(new Error('inventory cleanup settings page read failed'), {
      tag: 'settings.inventory_cleanup.read_failed',
      level: 'warning',
      organizationId: ctx.organizationId,
      extra: { code: modError.code || 'unknown' },
    });
    return (
      <SettingsPage>
        {header}
        <SettingsReadFailed />
      </SettingsPage>
    );
  }

  const autoArchiveBucket = (mod?.settings as Record<string, unknown> | null | undefined)
    ?.autoArchiveOnZeroStock;
  const autoArchiveSettings = parseAutoArchiveSettings(autoArchiveBucket);
  // Blast-radius preview for the auto-archive panel: how many items are
  // eligible RIGHT NOW under the configured (or default) dwell window — same
  // predicate the cron itself uses (see countEligibleForAutoArchive), so this
  // can never drift from what actually happens on the next run. Computed
  // regardless of `enabled` so the toggle-off state still previews impact.
  const eligibleCount = canUpdate
    ? await countEligibleForAutoArchive(ctx, autoArchiveSettings.dwellDays)
    : 0;

  let settings: { enabled: boolean; days: number } | null = null;
  let archivedCount = 0;
  const windowedCounts: Record<number, number> = {};

  if (canDelete) {
    const bucket = (mod?.settings as Record<string, unknown> | null | undefined)
      ?.autoDeleteArchived;
    settings = parseAutoDeleteArchivedSettings(bucket);

    // Total currently-archived (context) + a per-window "already past this
    // window, so would be removed on the next run" count for blast-radius
    // visibility. Computed for every selectable day option so the panel can show
    // the real impact live as the dropdown changes. head+count returns no rows.
    const totalArchived = supabase
      .from('inventory_items')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', ctx.organizationId)
      .eq('status', 'archived')
      .is('deleted_at', null);

    const dayOptions = Array.from(new Set([30, 60, 90, 180, 365, settings.days]));
    const now = Date.now();
    const [{ count }, ...windowed] = await Promise.all([
      totalArchived,
      ...dayOptions.map((d) =>
        supabase
          .from('inventory_items')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', ctx.organizationId)
          .eq('status', 'archived')
          .is('deleted_at', null)
          .not('archived_at', 'is', null)
          .lte('archived_at', new Date(now - d * 86_400_000).toISOString()),
      ),
    ]);
    archivedCount = count ?? 0;
    dayOptions.forEach((d, i) => {
      windowedCounts[d] = windowed[i]?.count ?? 0;
    });
  }

  return (
    <SettingsPage>
      {header}
      {canDelete && settings ? (
        <ArchiveCleanupPanel
          initial={settings}
          archivedCount={archivedCount}
          windowedCounts={windowedCounts}
        />
      ) : null}
      {canUpdate ? (
        <AutoArchivePanel initial={autoArchiveSettings} eligibleCount={eligibleCount} />
      ) : null}
    </SettingsPage>
  );
}
