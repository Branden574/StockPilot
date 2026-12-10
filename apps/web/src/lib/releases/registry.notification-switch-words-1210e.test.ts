import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MODULE_REGISTRY,
  PERMISSIONS,
  releaseRegistrySchema,
  type ModuleId,
  type ReleaseViewer,
} from '@stockpilot/core';
import {
  buildReleaseList,
  legacyAnnouncementsFor,
  registryFingerprint,
  visibleReleases,
} from './logic';
import { RELEASES } from './registry';

/**
 * Added by N85 (2026-12-10): the web DRAFT `notification-switches-stop-in-app-and-push-2026-12`. Wording only: the older
 * switches under Settings, Notifications said "In-app" but stop the phone push too. Its sentences are pinned to the form
 * and to the code that reads each switch.
 */
const ID = 'notification-switches-stop-in-app-and-push-2026-12';
const ENTRY = 'notification-switch-words-say-in-app-and-push';
const ENTRY2 = 'low-stock-and-transfer-switches-no-longer-shown';
const ENTRY3 = 'order-email-switches-say-they-stop-in-app-and-push';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = () => rel().entries.find((e) => e.id === ENTRY)!;
const entry2 = () => rel().entries.find((e) => e.id === ENTRY2)!;
const entry3 = () => rel().entries.find((e) => e.id === ENTRY3)!;
const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const webSrc = (path: string) => source(`../../${path}`);
const root = (path: string) => source(`../../../../../${path}`);

const everything: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
const nothing: ReleaseViewer = { role: 'staff', permissions: [], enabledModules: [] };

// Re-pinned by n97-n98-print-and-notice (2026-12-10): the draft release notice-print-and-label-sheet-pages-2026-12 is now RELEASES[1], so every literal RELEASES index and slice from 1 up is one higher, and the draft lists take its id.
describe('the N85 draft: order, status and date', () => {
  it('is a draft below the filtered counts phone release, held at a published minute, and validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[5]?.id).toBe('phone-filtered-counts-2026-12');
    expect(RELEASES[6]?.id).toBe(ID);
    expect(rel().status).toBe('draft');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe('2026-12-10T10:05:00Z');
    expect(rel().entries.map((e) => e.id)).toEqual([ENTRY, ENTRY2, ENTRY3]);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('is offered to no reader and is not in the key /api/version serves', () => {
    for (const viewer of [everything, nothing]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).not.toContain(ID);
      const list = buildReleaseList(RELEASES, viewer, [], null);
      expect(list.releases.map((r) => r.id)).not.toContain(ID);
      expect(list.latestUnread?.id).not.toBe(ID);
      expect(legacyAnnouncementsFor(RELEASES, viewer, {}).map((a) => a.id)).not.toContain(ID);
    }
    expect(registryFingerprint(RELEASES)).not.toContain(ID);
    expect(registryFingerprint(RELEASES)).toBe(
      registryFingerprint(RELEASES.filter((r) => r.id !== ID)),
    );
  });

  it('carries the publish steps, in words, above the draft', () => {
    const t = source('registry.ts');
    const at = t.indexOf(`id: '${ID}'`);
    const block = t.slice(Math.max(0, at - 4000), at);
    expect(block).toContain('TO PUBLISH');
    expect(block).toContain("change `status: 'draft'` to `status: 'published'`");
    expect(block).toContain('Liquid Glass placeholder');
  });
});

describe('the N85 entry: the words are pinned to the form and to the code that reads each switch', () => {
  const form = () => webSrc('components/settings/notification-preferences-form.tsx');

  it('says fixed, Settings, with a link to the Notifications page and no audience (the page checks only the session)', () => {
    expect(entry().category).toBe('fixed');
    expect(entry().area).toBe('Settings');
    expect(entry().link).toEqual({
      href: '/dashboard/settings/notifications',
      label: 'Open notification settings',
    });
    expect(entry().audience).toBeUndefined();
    expect(entry2().category).toBe('fixed');
    expect(entry2().link).toEqual({
      href: '/dashboard/settings/notifications',
      label: 'Open notification settings',
    });
    expect(entry2().audience).toBeUndefined();
    expect(entry3().category).toBe('fixed');
    expect(entry3().area).toBe('Settings');
    expect(entry3().link).toEqual({
      href: '/dashboard/settings/notifications',
      label: 'Open notification settings',
    });
    expect(entry3().audience).toBeUndefined();
    expect(rel().summary).not.toMatch(/\bbooks?\b/i);
  });

  it('quotes the heading line, the closing words and the two Email hints as the form has them', () => {
    expect(form()).toContain('title="In-app and push notifications"');
    expect(form()).toContain(
      'subtitle="Shown in the bell menu on the dashboard and sent to your phone as a push alert. Turning one off stops both."',
    );
    expect(entry().whatChanged).toContain(
      '"Shown in the bell menu on the dashboard and sent to your phone as a push alert. Turning one off stops both."',
    );
    expect(entry().whatChanged).toContain('end with a sentence that starts "Turn off to stop".');
    expect(form()).toContain('Turn off to stop these alerts.');
    for (const hint of [
      'Turning this off also stops the in-app and push alerts that your order or replacement is ready, that part of a replacement was handed over, and the alerts about a return you asked for.',
      'Turning this off also stops the in-app and push alert that your order or replacement is on the way.',
    ]) {
      expect(form()).toContain(hint);
      expect(entry3().whatChanged).toContain(`"${hint}"`);
    }
    expect(entry3().whatChanged).toContain('Order status changes');
    expect(entry3().whatChanged).toContain('Order in transit');
  });

  it('every label the entries name is a label in the form', () => {
    for (const label of [
      'Purchase order status',
      'Order assigned to me',
      'Schedule reminders',
      'Items auto-archived',
      'New return and exchange requests',
    ]) {
      expect(entry().whatChanged).toContain(label);
      expect(form()).toContain(`label: '${label}'`);
    }
    for (const label of ['Low / out of stock', 'Stock transfers']) {
      expect(entry2().whatChanged).toContain(label);
      expect(form()).not.toContain(`label: '${label}'`);
    }
    // The five maintenance switches are named as a group.
    expect(entry().whatChanged).toContain('the five Maintenance switches');
    expect((form().match(/key: 'push_maintenance_\w+',/g) ?? []).length).toBe(5);
  });

  it('the switches stop both because they are read before the row is written, and the push goes out for every row written', () => {
    expect(root('supabase/migrations/0028_push_dispatch.sql')).toContain(
      'after insert on public.notifications',
    );
    expect(root('supabase/migrations/0313_stop_notifying_disabled_accounts.sql')).toContain(
      'create or replace function public._dispatch_push_for_notification()',
    );
    expect(root('supabase/migrations/0492_purchase_order_notices_follow_permission.sql')).toContain(
      'where user_id = uid and push_po_status = true',
    );
    expect(webSrc('server/services/order-requests.ts')).toContain(
      ".select('push_order_assigned_to_me')",
    );
    expect(webSrc('server/services/auto-archive.ts')).toContain(
      'if (prefById.get(uid) === false) continue;',
    );
    expect(webSrc('server/services/returns-notify.ts')).toContain(
      "prefFlags(admin, eligible, 'push_return_requested')",
    );
    expect(webSrc('app/api/cron/schedule-reminders/route.ts')).toContain(
      'const wantsPush = pref?.push_schedule_reminders !== false;',
    );
    expect(webSrc('app/api/cron/maintenance-draft-reminders/route.ts')).toContain(
      'if (!wantsPush) continue;',
    );
    expect(webSrc('server/services/maintenance-notify.ts')).toContain(
      "new_request: 'push_maintenance_new_request',",
    );
  });

  it('Low / out of stock and Stock transfers are read by no code, so their switches are hidden', () => {
    expect(root('supabase/migrations/0520_kit_stock_item_no_stock_notice.sql')).toContain(
      'for rec in select user_id from public._notify_recipients(new.organization_id) loop',
    );
    const lowStockFn = root('supabase/migrations/0520_kit_stock_item_no_stock_notice.sql');
    expect(
      lowStockFn.slice(lowStockFn.indexOf('create or replace function public._notify_low_stock()')),
    ).not.toContain('push_low_stock');
    for (const file of [
      'server/services/inventory.ts',
      'server/services/notifications.ts',
      'server/services/order-requests.ts',
      'server/services/auto-archive.ts',
    ]) {
      expect(webSrc(file)).not.toContain('push_low_stock');
      expect(webSrc(file)).not.toContain('push_stock_transfer');
    }
  });

  it('says what stays the same and that the phone has no such switches', () => {
    expect(entry().howItAffectsYou).toContain('Nothing about what is sent changes');
    expect(entry().howItAffectsYou).toContain('The phone app has no such switches.');
    expect(entry().whyItMatters).toContain('also stopped the push alert on your phone');
  });
});
