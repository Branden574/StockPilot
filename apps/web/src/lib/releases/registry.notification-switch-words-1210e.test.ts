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
// Re-pinned by whatsnew/phone-count-done-and-scan-back
// Re-pinned by whatsnew/phone-long-counts
// Re-pinned by docs/whats-new-phone-lists-and-retry
// Re-pinned by docs/whats-new-report-pdfs
// Re-pinned by docs/whats-new-reports-count-every-row
// Re-pinned by docs/whats-new-charter-lists
// Re-pinned by docs/whats-new-phone-reinstall-sign-in
// Re-pinned by docs/whats-new-long-lists-load-more (2026-12-20; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-19T18:32:00Z): the published release long-lists-load-more-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release below it is one place lower, the placeholder takes its minute 2026-12-20T18:25:00Z, and a reader without Items read keeps the public order lists release or an older one as the newest notice. Nothing is loosened.
// Re-pinned by docs/whats-new-public-order-lists-rentals (2026-12-19; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-19T09:00:00Z): the published release public-order-lists-and-rental-orders-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release below it is one place lower, the placeholder takes its stand-in minute 2026-12-19T09:30:00Z, and a reader who may neither approve orders nor manage public links keeps the purchase order status or an older release as the newest notice. Nothing is loosened.
// Re-pinned by docs/whats-new-purchase-order-status (2026-12-19; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T21:56:00Z): the published release purchase-order-received-line-by-line-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release below it is one place lower, the placeholder takes its stand-in minute 2026-12-19T09:00:00Z, and a reader without Purchase orders read keeps the authenticator change emails release as the newest notice. Nothing is loosened.
// Re-pinned by whatsnew/authenticator-change-emails (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T18:33:00Z): the published release authenticator-changes-are-emailed-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T21:56:00Z. Nothing is loosened.
// Re-pinned by whatsnew/tracking-page-return-button-2026-12 (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T17:56:00Z): the published release tracking-page-return-button-for-older-orders-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T18:33:00Z. Nothing is loosened.
// Re-pinned by whatsnew/assign-delivery-list-2026-12 (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T13:26:00Z): the published release assign-delivery-list-skips-disabled-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T17:56:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-order-load-error (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T11:17:00Z): the published release phone-order-load-error-try-again-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T13:26:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-receive-lines-and-scan-notice (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T10:56:00Z): the published release phone-receive-every-line-and-scan-notice-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T11:17:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-purchase-order-lines-and-import-re-parse (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T10:15:00Z): the published release purchase-order-lines-and-import-re-parse-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T10:56:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-photos-and-import-lines (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T09:49:00Z): the published release phone-order-photos-and-import-review-lines-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T10:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-long-lists-imports-order-form (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T07:44:00Z): the published release long-lists-imports-and-the-public-order-form-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T09:49:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-export-photos-counts-tabs (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T06:08:00Z): the published release exports-photos-accounts-counts-and-background-tabs-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T07:44:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-item-pickers (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T02:30:00Z): the published release item-boxes-on-five-screens-search-all-items-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T06:08:00Z. Nothing is loosened.

/**
 * Added by N85 (2026-12-10): the web DRAFT `notification-switches-stop-in-app-and-push-2026-12`. Wording only: the older
 * switches under Settings, Notifications said "In-app" but stop the phone push too. Its sentences are pinned to the form
 * and to the code that reads each switch.
 */
const ID = 'notification-switches-stop-in-app-and-push-2026-12';
const ENTRY = 'notification-switch-words-say-in-app-and-push';
// Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
const ENTRY2 = 'stock-transfers-switch-no-longer-shown';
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
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the N85 release: order, status and date', () => {
  it('is published directly below the rack counts release and above the portal access release, at its own minute, and validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES[43]?.id).toBe('rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12');
    expect(RELEASES[44]?.id).toBe(ID);
    expect(RELEASES[45]?.id).toBe('portal-says-when-access-could-not-be-checked-2026-12');
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe('2026-12-10T21:22:00Z');
    expect(rel().entries.map((e) => e.id)).toEqual([ENTRY, ENTRY2, ENTRY3]);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('is offered to every reader and is in the key /api/version serves', () => {
    for (const viewer of [everything, nothing]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).toContain(ID);
      const list = buildReleaseList(RELEASES, viewer, [], null);
      expect(list.releases.map((r) => r.id)).toContain(ID);
      // Only the viewer who holds Invite members is offered the sign-up code release.
      expect(list.latestUnread?.id).toBe(viewer === everything ? 'phone-count-done-and-scan-way-back-2026-12' : viewer === everything ? 'phone-long-counts-open-quickly-2026-12' : viewer === everything ? 'phone-long-lists-and-adjustments-2026-12' : 'report-pdfs-faster-2026-12');
      expect(legacyAnnouncementsFor(RELEASES, viewer, { 'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true }).map((a) => a.id)).toContain(ID);
    }
    expect(registryFingerprint(RELEASES)).toContain(ID);
    expect(registryFingerprint(RELEASES)).not.toBe(
      registryFingerprint(RELEASES.filter((r) => r.id !== ID)),
    );
  });

  it('says above the release that it is published, and why the Low / out of stock switch is not mentioned', () => {
    const t = source('registry.ts');
    const at = t.indexOf(`id: '${ID}'`);
    const block = t.slice(Math.max(0, at - 4000), at);
    expect(block).toContain('PUBLISHED 2026-12-10T21:22:00Z');
    expect(block).not.toContain("change `status: 'draft'`");
    expect(block).toContain('PR #1071');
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
    for (const label of ['Stock transfers']) {
      expect(entry2().whatChanged).toContain(label);
      expect(form()).not.toContain(`label: '${label}'`);
    }
    // Re-pinned by n96-low-stock-pref (2026-12-10): Low / out of stock is shown again (0537); the release says nothing about it.
    expect(form()).toContain("label: 'Low / out of stock'");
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

  it('Stock transfers is read by no code, so its switch is hidden, and the release says nothing about Low / out of stock', () => {
    expect(JSON.stringify(rel()).toLowerCase()).not.toContain(
      'low / out of stock',
    );
    const releaseText = JSON.stringify(rel()).toLowerCase();
    expect(
      releaseText,
    ).not.toContain('low stock');
    for (const file of [
      'server/services/inventory.ts',
      'server/services/notifications.ts',
      'server/services/order-requests.ts',
      'server/services/auto-archive.ts',
    ]) {
      expect(releaseText).not.toContain('push_low_stock');
      expect(webSrc(file)).not.toContain('push_stock_transfer');
    }
  });

  it('says what stays the same and that the phone has no such switches', () => {
    expect(entry().howItAffectsYou).toContain('Nothing about what is sent changes');
    expect(entry().howItAffectsYou).toContain('The phone app has no such switches.');
    expect(entry().whyItMatters).toContain('also stopped the push alert on your phone');
  });
});
