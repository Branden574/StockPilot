import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  audienceIncludes,
  MODULE_REGISTRY,
  releaseRegistrySchema,
  type ModuleId,
  type ReleaseViewer,
} from '@stockpilot/core';
import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';
import { TEMPLATES } from '@/components/inventory/label-templates';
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
 * Added by wn/whats-new-1211a (2026-12-11): four web releases published below the Liquid Glass placeholder, each sentence pinned to
 * the code it describes (PR #1071 N96, #1077 N99/N104/N106, #1076 N107/N108, #1078 N109), and the wording-only correction of the published label
 * sheet entry. The print advice here is for the LABEL SHEET (Margins Default); a single label from an item's Label button is another
 * window with its own advice (Margins: None); its release names it as the single label from an item's Label button.
 */
const SINGLE = 'single-label-prints-at-the-avery-first-label-2026-12';
const HEAD = 'item-page-head-fits-narrow-windows-2026-12';
const SWITCH = 'low-stock-alert-switch-works-2026-12';
const SHEETS = 'avery-sheet-labels-print-in-the-sheet-positions-2026-12';
const NOTICE = 'notice-print-and-label-sheet-pages-2026-12';
const SELECT_BAR = 'phone-select-bar-more-at-the-largest-text-sizes-2026-12';
const rel = (id: string) => RELEASES.find((r) => r.id === id)!;
const entry = (id: string, eid: string) => rel(id).entries.find((e) => e.id === eid)!;
const web = (p: string) => readFileSync(resolve(__dirname, '../../', p), 'utf8');
const repo = (p: string) => readFileSync(resolve(__dirname, '../../../../../', p), 'utf8');
const texts = (id: string) => [
  rel(id).title,
  rel(id).summary,
  ...rel(id).entries.flatMap((e) => [
    e.title,
    e.whatChanged,
    e.whyItMatters,
    e.howItAffectsYou,
    e.whatToDo,
  ]),
];

const everything: ReleaseViewer = {
  role: 'owner',
  permissions: ['items:read', 'items:update'],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
const noItems: ReleaseViewer = { ...everything, permissions: [] };

// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the four releases: order, status, minutes and offering', () => {
  // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
  it('are published, newest first, below the five releases of wn/whats-new-1211b and above the select bar release', () => {
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[0]!.status).toBe('draft');
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES.slice(36, 41).map((r) => r.id)).toEqual([
      SINGLE,
      HEAD,
      SWITCH,
      SHEETS,
      SELECT_BAR,
    ]);
    expect(RELEASES[41]!.id).toBe(NOTICE);
    for (const id of [SINGLE, HEAD, SWITCH, SHEETS]) {
      expect(RELEASES.filter((r) => r.id === id)).toHaveLength(1);
      expect(rel(id).status).toBe('published');
      expect(rel(id).revision).toBe(1);
    }
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('have distinct whole minutes in the past, newest first, and the placeholder takes the newest minute of the five releases above them', () => {
    expect(rel(SINGLE).publishedAt).toBe('2026-12-11T03:36:00Z');
    expect(rel(HEAD).publishedAt).toBe('2026-12-11T03:13:00Z');
    expect(rel(SWITCH).publishedAt).toBe('2026-12-11T03:12:00Z');
    expect(rel(SHEETS).publishedAt).toBe('2026-12-11T03:11:00Z');
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    const minutes = [SINGLE, HEAD, SWITCH, SHEETS, SELECT_BAR].map((id) => rel(id).publishedAt);
    expect(new Set(minutes).size).toBe(5);
    expect([...minutes].sort().reverse()).toEqual(minutes);
    for (const m of minutes) {
      expect(m).toMatch(/:00Z$/);
      expect(Date.parse(m)).toBeLessThanOrEqual(Date.now());
    }
  });

  it('are offered, are in the key /api/version serves, and the newest one is unread first', () => {
    for (const id of [SINGLE, HEAD, SWITCH, SHEETS]) {
      expect(visibleReleases(RELEASES, everything).map((r) => r.id)).toContain(id);
    }
    expect(
      registryFingerprint(RELEASES).startsWith(
        `phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|authenticator-set-up-list-on-team-page-and-phone-2026-12@1:published|pending-invitations-shown-to-people-who-hold-invite-members-2026-12@1:published|authenticator-code-asked-before-any-organization-data-2026-12@1:published|phone-sign-in-notice-help-desk-view-and-export-files-2026-12@1:published|joining-from-an-invitation-confirms-an-emailed-code-2026-12@1:published|invitation-limits-photo-identification-limit-and-public-link-access-2026-12@1:published|phone-email-status-workspace-removal-and-proof-of-delivery-2026-12@1:published|return-links-signature-photos-schedule-and-warehouse-limits-2026-12@1:published|view-permission-and-charter-saves-2026-12@1:published|phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12@1:published|procedure-video-and-delivery-map-fixes-2026-12@1:published|items-and-books-preview-photos-follow-the-mouse-2026-12@1:published|failed-page-reads-show-in-the-page-2026-12@1:published|keyboard-focus-and-upload-boxes-2026-12@1:published|po-import-picker-and-rack-grid-long-names-2026-12@1:published|${SINGLE}@1:published|${HEAD}@1:published|${SWITCH}@1:published|${SHEETS}@1:published|${SELECT_BAR}@1:published`,
      ),
    ).toBe(true);
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe('phone-long-lists-and-adjustments-2026-12');
  });

  it('the Low / out of stock release reaches a member with no item permission; the other three do not', () => {
    const ids = visibleReleases(RELEASES, noItems).map((r) => r.id);
    expect(ids).toContain(SWITCH);
    expect(ids).not.toContain(SINGLE);
    expect(ids).not.toContain(HEAD);
    expect(ids).not.toContain(SHEETS);
    expect(buildReleaseList(RELEASES, noItems, [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
  });

  it('the entries name items:read, but the switch entry names nobody: the settings page checks only the session', () => {
    for (const [id, eid] of [
      [SINGLE, 'item-label-button-avery-size-prints-at-the-sheets-first-label'],
      [HEAD, 'item-page-head-name-uses-the-full-width-in-narrow-windows'],
      [HEAD, 'item-more-actions-opens-on-the-first-press'],
      [SHEETS, 'avery-sheet-labels-print-in-the-sheet-size-and-positions'],
      [SHEETS, 'label-sheet-dark-theme-prints-no-dark-border'],
    ] as const) {
      const e = entry(id, eid);
      expect(e.audience).toEqual({ anyPermission: ['items:read'] });
      expect(audienceIncludes(e.audience, everything)).toBe(true);
      expect(audienceIncludes(e.audience, noItems)).toBe(false);
    }
    const sw = entry(SWITCH, 'low-stock-switch-shown-again-and-stops-the-alert');
    expect(sw.audience).toBeUndefined();
    expect(sw.link).toEqual({
      href: '/dashboard/settings/notifications',
      label: 'Open notification settings',
    });
    const page = web('app/(dashboard)/dashboard/settings/notifications/page.tsx');
    expect(page).toContain('requireSession()');
    expect(page).not.toMatch(/items:read|can\(ctx|requirePermission/);
    expect(web('app/(dashboard)/dashboard/inventory/[id]/page.tsx')).toContain(
      "if (!can(await requireOrgContext(), 'items:read'))",
    );
  });

  it('plain text, no markup characters, no em dash, and never the recorded-quantity word', () => {
    for (const id of [SINGLE, HEAD, SWITCH, SHEETS]) {
      for (const t of texts(id)) {
        expect(t).not.toMatch(/[<>!—]/);
        expect(t.toLowerCase()).not.toMatch(/\bbook\b/);
      }
    }
  });
});

describe('the Low / out of stock release (N96) is read against the form and the migration', () => {
  const E = () => entry(SWITCH, 'low-stock-switch-shown-again-and-stops-the-alert');
  const form = () => web('components/settings/notification-preferences-form.tsx');
  const mig = () => repo('supabase/migrations/0537_low_stock_notice_follows_preference.sql');

  it('the switch is shown, under In-app and push notifications, with the words the entry quotes', () => {
    expect(E().whatChanged).toContain(
      'under In-app and push notifications, the Low / out of stock switch is shown again',
    );
    expect(form()).toMatch(/key: 'push_low_stock',\s+label: 'Low \/ out of stock',/);
    expect(form()).toMatch(/key: 'push_low_stock',[\s\S]{0,400}group: 'push',/);
    expect(form()).toContain('title="In-app and push notifications"');
  });

  it('turned off, it skips the notice and so the push: a notification row is written only for the opted-in or the member with no row', () => {
    expect(E().whatChanged).toContain('you no longer get the in-app notice or the phone push');
    expect(mig()).toMatch(/where user_id = rec\.user_id and push_low_stock = true/);
    expect(mig()).toMatch(
      /not exists \(\s+select 1 from public\.notification_preferences where user_id = rec\.user_id\s+\)/,
    );
    // The push is sent by the trigger on every row written (0313), so no row is no push.
    expect(repo('supabase/migrations/0313_stop_notifying_disabled_accounts.sql')).toContain(
      '_dispatch_push_for_notification',
    );
  });

  it('when an item falls below its reorder point or runs out of stock: the two arms of the function', () => {
    expect(E().whatChanged).toContain('falls below its reorder point or runs out of stock');
    expect(mig()).toMatch(/new\.quantity_on_hand <\s+new\.reorder_point/);
    expect(mig()).toContain('old.quantity_on_hand > 0');
    expect(mig()).toContain("notif_type  := 'inventory.out_of_stock'");
    expect(form()).toContain(
      'when an item falls below its reorder point or runs out of stock. Turn off to stop these alerts.',
    );
  });

  it('it is on until turned off: the column defaults to true and a member with no row is told', () => {
    expect(E().whatChanged).toContain('The switch is on until you turn it off.');
    expect(rel(SWITCH).summary).toContain('It is on until you turn it off.');
    expect(repo('supabase/migrations/0002_inventory.sql')).toMatch(
      /push_low_stock\s+boolean not null default true/,
    );
  });

  it('only owners, admins and managers get this alert, so the switch changes nothing for other members', () => {
    expect(rel(SWITCH).summary).toContain('Only owners, admins and managers get this alert.');
    expect(E().howItAffectsYou).toContain(
      'Only owners, admins and managers get this alert, so for other members the switch changes nothing.',
    );
    expect(mig()).toContain(
      'for rec in select user_id from public._notify_recipients(new.organization_id) loop',
    );
    expect(repo('supabase/migrations/0422_notice_audience_follows_permission.sql')).toContain(
      "and om.role in ('owner', 'admin', 'manager')",
    );
    expect(form()).toContain('alert to owners, admins and managers when an item falls below');
  });

  it('the in-app notice and the push stop together; the weekly digest has its own setting on the same page that this switch does not change', () => {
    expect(E().howItAffectsYou).toContain('The in-app notice and the phone push stop together.');
    expect(E().howItAffectsYou).toContain(
      'The weekly email digest has its own Low / out of stock setting on the same page, which this switch does not change.',
    );
    const digest = web('components/settings/digest-controls.tsx');
    expect(digest).toMatch(/key: 'lowStock',\s+label: 'Low \/ out of stock',/);
    expect(web('app/(dashboard)/dashboard/settings/notifications/page.tsx')).toContain(
      '<DigestControls',
    );
    expect(mig()).not.toMatch(/digest_section_low_stock/);
  });

  it('says nothing about anyone whose alerts stopped: nobody had the switch off', () => {
    const all = texts(SWITCH).join(' ').toLowerCase();
    expect(all).not.toContain('already turned');
    expect(all).not.toContain('in the past');
    expect(all).not.toContain('stopped for');
  });

  it('before, the switch did nothing: the previous function read no preference (0520)', () => {
    expect(E().whyItMatters).toBe(
      'Before, the switch did nothing: these alerts came whatever it said.',
    );
    const before = repo('supabase/migrations/0520_kit_stock_item_no_stock_notice.sql');
    expect(
      before.slice(before.indexOf('create or replace function public._notify_low_stock()')),
    ).not.toContain('push_low_stock');
  });

  it('is web only: the phone has no notification switches and the entry names none', () => {
    const all = texts(SWITCH).join(' ');
    expect(rel(SWITCH).summary.startsWith('On the web,')).toBe(true);
    expect(all).not.toMatch(/iPhone|Android/);
  });
});

describe('the Avery sheet release (N99, N104, N106) is read against the label templates and the sheet', () => {
  const SIZE = 'avery-sheet-labels-print-in-the-sheet-size-and-positions';
  const DARK = 'label-sheet-dark-theme-prints-no-dark-border';
  const E1 = () => entry(SHEETS, SIZE);
  const E2 = () => entry(SHEETS, DARK);
  const sheet = () => web('components/inventory/label-sheet.tsx');

  it('Avery 5160, 5163 and 5164 are the Small, Medium and Large sheets, on US Letter', () => {
    expect(E1().whatChanged).toContain('Avery 5160, 5163 or 5164 labels');
    expect(TEMPLATES.small.label).toContain('Avery 5160');
    expect(TEMPLATES.medium.label).toContain('Avery 5163');
    expect(TEMPLATES.large.label).toContain('Avery 5164');
    for (const t of [TEMPLATES.small, TEMPLATES.medium, TEMPLATES.large]) {
      expect(t.kind).toBe('sheet');
      expect(t.pageSize).toBe('letter');
    }
    expect(E1().whatChanged).toContain('on US Letter paper');
    expect(E1().howItAffectsYou).toContain('The page is always US Letter');
    expect(sheet()).toContain('size: ${tpl.pageSize};');
  });

  it('30, 10 or 6 labels on a page', () => {
    expect(rel(SHEETS).summary).toContain('30, 10 or 6 labels on a page');
    expect(E1().whatChanged).toContain('30, 10 or 6 labels on a page');
    expect(TEMPLATES.small.perRow * TEMPLATES.small.rowsPerPage).toBe(30);
    expect(TEMPLATES.medium.perRow * TEMPLATES.medium.rowsPerPage).toBe(10);
    expect(TEMPLATES.large.perRow * TEMPLATES.large.rowsPerPage).toBe(6);
  });

  it('the sheet margins and the space between labels are Avery numbers; a full row fits Letter at 100 percent', () => {
    expect(E1().whatChanged).toContain("with the sheet's margins and the space between labels");
    expect(
      [TEMPLATES.small, TEMPLATES.medium, TEMPLATES.large].map((t) => [
        t.topIn,
        t.sideIn,
        t.columnGapIn,
        t.rowGapIn,
      ]),
    ).toEqual([
      [0.5, 0.1875, 0.125, 0],
      [0.5, 0.156, 0.188, 0],
      [0.5, 0.156, 0.188, 0],
    ]);
    // The margin is the page's own, the side margin is on the grid: a sheet is narrower than 8.5 in with no page side margin.
    expect(sheet()).toContain("margin: ${tpl.kind === 'thermal' ? '0' : `${tpl.topIn}in 0 0`};");
    expect(sheet()).toContain("margin-left: ${tpl.kind === 'thermal' ? 0 : tpl.sideIn}in;");
    for (const t of [TEMPLATES.small, TEMPLATES.medium, TEMPLATES.large]) {
      const width = t.sideIn + t.perRow * t.widthIn + (t.perRow - 1) * t.columnGapIn;
      expect(width).toBeLessThan(8.5);
      expect(t.topIn + t.rowsPerPage * (t.heightIn + t.rowGapIn)).toBeLessThanOrEqual(11);
    }
  });

  it('the preview on the screen: the rows touch and the Medium and Large column gap is 0.188 in', () => {
    expect(E1().whatChanged).toContain(
      'the rows touch, and the space between the two columns of Medium and Large is a little wider',
    );
    expect(sheet()).toContain('gap: `${tpl.rowGapIn}in ${tpl.columnGapIn}in`,');
    expect(TEMPLATES.small.rowGapIn).toBe(0);
    expect(TEMPLATES.medium.columnGapIn).toBe(0.188);
    expect(TEMPLATES.large.columnGapIn).toBe(0.188);
    expect(TEMPLATES.medium.perRow).toBe(2);
    expect(TEMPLATES.large.perRow).toBe(2);
    // The gap is not inside the print block, so it is the screen's too (the side margin is print only).
    expect(sheet().indexOf('gap: `${tpl.rowGapIn}in')).toBeLessThan(
      sheet().indexOf('@media print'),
    );
  });

  it('roll labels are unchanged: a roll is the page, with no margin, no side margin and one label a page', () => {
    expect(E1().howItAffectsYou).toContain('Roll labels are unchanged.');
    for (const t of [
      TEMPLATES['thermal-40x30'],
      TEMPLATES['thermal-50x30'],
      TEMPLATES['thermal-50x80'],
    ]) {
      expect(t.kind).toBe('thermal');
      expect([t.topIn, t.sideIn, t.columnGapIn, t.rowGapIn]).toEqual([0, 0, 0, 0]);
    }
    expect(sheet()).toContain("margin: ${tpl.kind === 'thermal' ? '0' : `${tpl.topIn}in 0 0`};");
  });

  it('the margin advice is for the sheet: its top margin is the page margin, so Margins must be Default and Scale 100, and Chrome keeps the last choice', () => {
    expect(E1().howItAffectsYou).toContain(
      'For a sheet, Margins must be on Default and Scale on 100 in the print dialog',
    );
    expect(E1().howItAffectsYou).toContain("the sheet's top margin is the page's own margin");
    expect(E1().whatToDo).toBe(
      "When you print a sheet from the labels page, set Margins to Default and Scale to 100 in Chrome's print dialog, each time: Chrome keeps the choices you made last. If a sheet is off, tell us which one.",
    );
    expect(sheet()).toMatch(
      /@page \{\s+size: \$\{tpl\.pageSize\};\s+margin: \$\{tpl\.kind === 'thermal' \? '0' : `\$\{tpl\.topIn\}in 0 0`\};/,
    );
  });

  it('does not mention the single label print, whose own advice is Margins None', () => {
    const all = texts(SHEETS).join(' ');
    expect(all).not.toContain('Margins: None');
    expect(all).not.toContain('Print label');
    expect(all).not.toMatch(/Margins on None\b(?! or)/);
  });

  it('in the Dark theme, with Background graphics on, the margin round the sheet is white: the print rule sets the root colour scheme to light', () => {
    expect(E2().whatChanged).toContain(
      'Dark theme with Background graphics switched on in the print dialog',
    );
    expect(E2().whatChanged).toContain('the margin round a sheet of labels now comes out white');
    expect(sheet()).toMatch(/html \{\s+color-scheme: light !important;\s+\}/);
    expect(sheet()).toMatch(/html,\s+body \{\s+background: #fff !important;/);
    expect(rel(SHEETS).summary).toContain(
      'with Background graphics switched on no longer leaves a dark border round the sheet',
    );
    expect(E2().howItAffectsYou).toContain('With Background graphics off');
    expect(E2().howItAffectsYou).toContain("which is how Chrome's print dialog is until you switch it on");
  });

  it('is Chrome only and not tried on real Avery stock, as the summary and the entry say', () => {
    expect(rel(SHEETS).summary).toContain(
      'Checked in Chrome only, and not on real Avery stock yet.',
    );
    expect(E1().howItAffectsYou).toContain(
      'Checked in Chrome only, and not on real Avery stock yet.',
    );
    expect(web('components/inventory/label-templates.ts')).toContain('Not checked on real stock.');
  });
});

describe('the corrected published entry: wording only, revision kept, ids untouched', () => {
  const LABEL_ENTRY = 'label-sheet-prints-every-page';
  const E = () => entry(NOTICE, LABEL_ENTRY);

  it('no longer says the labels come out smaller, and says a sheet prints at the size of the sheet', () => {
    expect(E().howItAffectsYou).toBe(
      'A sheet of Avery labels now prints at the size of the sheet. A roll label comes out at the size of the roll. Otherwise only how many come out changes: a long sheet now comes out as several pages, and a roll comes out as one label for each label on the roll.',
    );
    expect(E().howItAffectsYou).not.toContain('smaller');
    expect(E().howItAffectsYou).not.toContain('Nothing changes on the screen');
    expect(E().howItAffectsYou).not.toContain('cut off');
  });

  it('keeps the release at revision 1 with the same ids, minute and other sentences', () => {
    expect(rel(NOTICE).revision).toBe(1);
    expect(rel(NOTICE).publishedAt).toBe('2026-12-10T21:25:00Z');
    expect(rel(NOTICE).entries.map((e) => e.id)).toEqual([
      'update-notice-not-printed-and-fits-small-windows',
      LABEL_ENTRY,
    ]);
    expect(E().whatChanged).toContain('a label is no longer split between two pages');
    expect(E().whatToDo).toBe(
      'No action needed. If you printed a long sheet or a roll before this change, check that every label came out.',
    );
    expect(E().audience).toEqual({ anyPermission: ['items:read'] });
  });

  it('the sentence is true: a sheet prints at 100 percent of Letter, and a roll is the page', () => {
    for (const t of [TEMPLATES.small, TEMPLATES.medium, TEMPLATES.large]) {
      expect(t.sideIn + t.perRow * t.widthIn + (t.perRow - 1) * t.columnGapIn).toBeLessThan(8.5);
    }
    expect(web('components/inventory/label-sheet.tsx')).toContain(
      "margin: ${tpl.kind === 'thermal' ? '0' : `${tpl.topIn}in 0 0`};",
    );
  });

  it('the registry carries the correction: a Corrected comment with the old words, and the 92.3 percent comment is marked', () => {
    const registry = readFileSync(resolve(__dirname, 'registry.ts'), 'utf8');
    expect(registry).toContain(
      '// Corrected (wording only, revision kept) by wn/whats-new-1211a (2026-12-11) when #1077 (N104, 5abb3cedd)',
    );
    expect(registry).toContain(
      '(was: "On a sheet with a full row of labels across the page, the labels come out slightly smaller',
    );
    expect(registry).toContain(
      'the 92.3 percent above (7.5 in of page for 8.125 in of sheet) was true until #1077',
    );
  });
});

describe('the item page head release (N107, N108) is read against the stylesheet and the control', () => {
  const FIT = 'item-page-head-name-uses-the-full-width-in-narrow-windows';
  const MORE = 'item-more-actions-opens-on-the-first-press';
  const css = () => web('styles/liquid-glass/pages/item-detail.css');
  const more = () => web('components/inventory/item-more-actions.tsx');

  it('every head template names the tabs row: the one at 760 px and under, the open one at any width, and the closed one', () => {
    expect(entry(HEAD, FIT).whatChanged).toContain('in a window 760 pixels wide or narrower');
    const c = css();
    expect(c).toContain('@media (max-width: 760px) {');
    expect(c).toMatch(
      /grid-template-columns: minmax\(0, 1fr\) auto;\s+grid-template-areas:\s+'back back'\s+'title title'\s+'acts more'\s+'tabs tabs';/,
    );
    expect(c).toMatch(
      /details\[open\]\) \{\s+grid-template-areas:\s+'back back'\s+'title title'\s+'acts more'\s+'tabs tabs';/,
    );
    expect(c).toMatch(
      /details\[open\]\) \{\s+grid-template-areas:\s+'back back back'\s+'title title title'\s+'acts acts more'\s+'tabs tabs tabs';/,
    );
    expect(c).toMatch(
      /grid-template-areas:\s+'back back back'\s+'title acts more'\s+'tabs tabs tabs';/,
    );
  });

  it('the title is on its own row with the actions and More under it, and the tabs are the last row', () => {
    expect(entry(HEAD, FIT).whatChanged).toContain(
      'the item name now has the full width of the head, with the actions and the More actions button (the three dots) on the row under it',
    );
    const c = css();
    const phone = c.slice(c.indexOf('@media (max-width: 760px) {'));
    expect(phone).toContain("'title title'");
    expect(phone).toContain("'acts more'");
    expect(phone.indexOf("'acts more'")).toBeLessThan(phone.indexOf("'tabs tabs'"));
  });

  it('is the Liquid Glass design only: the rules are under the glass root, and the control is glass-only', () => {
    for (const id of [FIT, MORE])
      expect(entry(HEAD, id).whatChanged).toContain('in the Liquid Glass design');
    expect(rel(HEAD).summary).toContain('in the Liquid Glass design');
    expect(entry(HEAD, FIT).howItAffectsYou).toContain('The Classic design is as it was');
    expect(css()).toContain(
      ":root[data-appearance='liquid-glass']\n      [data-glass-page='item-detail']\n      [data-item-detail-header]",
    );
    expect(more()).toContain('<span data-glass-only="" data-glass="item-more">');
  });

  it('More actions is a native details with a summary button, so the first press opens it before the page has loaded', () => {
    expect(entry(HEAD, MORE).whatChanged).toContain(
      'opens on the first press, also while the page is still loading',
    );
    expect(more()).toContain('<details');
    expect(more()).toContain('<summary');
    expect(more()).toContain('role="button"');
    expect(more()).toContain('const [open, setOpen] = React.useState(false);');
    expect(more()).toContain("export const ITEM_MORE_ACTIONS_NAME = 'More actions';");
    expect(css()).toContain('details[open]');
    expect(css()).toContain('details:not([open])');
  });

  it('Enter and Space toggle it natively, and no open prop is written, so each visit starts closed', () => {
    expect(entry(HEAD, MORE).howItAffectsYou).toBe(
      'Enter and Space on the button still open and close it, and the item page starts with More actions closed each time you open it. The button is on the page only when you can use Edit, Adjust stock or Transfer on the item.',
    );
    expect(more()).toContain('Enter and Space on the focused summary');
    expect(more()).toContain('A reload or a new visit starts closed (no `open` prop).');
    expect(more()).not.toMatch(/<details[^>]*\sopen[=\s>]/);
  });

  it('the summary names the button as the three dots and Edit as the button it sat on', () => {
    expect(rel(HEAD).summary).toContain(
      'the More actions button (the three dots) no longer sits on top of Edit',
    );
    expect(more()).toContain('<MoreHorizontal');
    expect(web('components/inventory/item-more-actions.tsx')).toContain(
      'aria-label={ITEM_MORE_ACTIONS_NAME}',
    );
  });

  it('is web only: the phone item screen is native and has no such head', () => {
    for (const t of texts(HEAD)) expect(t).not.toMatch(/iPhone|Android|app update/);
    expect(repo('apps/mobile/app/item/[id].tsx')).not.toMatch(
      /<details|<summary|gridTemplate|grid-template/,
    );
  });
});

describe('the single label release (N109) is read against the Label button, the dialog and the print document', () => {
  const E = () => entry(SINGLE, 'item-label-button-avery-size-prints-at-the-sheets-first-label');
  const bd = () => web('components/inventory/barcode-display.tsx');
  const doc = () => web('components/inventory/label-print-document.ts');

  it('names the button Label, the dialog Print label and its button Print, never Print barcode', () => {
    expect(E().whatChanged).toContain(
      'press Label, choose the size Small, Medium or Large (Avery 5160, 5163 or 5164) in the Print label dialog and press Print',
    );
    expect(bd()).toMatch(/<QrCode className="h-4 w-4" \/> Label\n/);
    expect(bd()).toContain('<DialogTitle>Print label</DialogTitle>');
    expect(bd()).toMatch(/<Printer className="h-4 w-4" \/> Print\n/);
    for (const t of texts(SINGLE)) expect(t.toLowerCase()).not.toContain('print barcode');
    expect(TEMPLATES.small.label).toContain('Avery 5160');
    expect(TEMPLATES.medium.label).toContain('Avery 5163');
    expect(TEMPLATES.large.label).toContain('Avery 5164');
  });

  it('prints at the first label on US Letter: the box carries the template offsets, the page rule is letter with margin 0', () => {
    expect(E().whatChanged).toContain(
      "the label now prints where the sheet's first label is, on US Letter paper, instead of in the paper's top left corner",
    );
    expect(doc()).toContain('@page { size: ${pageSize}; margin: 0; }');
    expect(doc()).toContain('margin:${topIn}in 0 0 ${sideIn}in;');
    expect(bd()).toMatch(
      /if \(tpl\.kind === 'sheet'\) \{\s+topIn = tpl\.topIn;\s+sideIn = tpl\.sideIn;/,
    );
    expect(bd()).toContain('pageSize = tpl.pageSize;');
    for (const t of [TEMPLATES.small, TEMPLATES.medium, TEMPLATES.large])
      expect(t.pageSize).toBe('letter');
    expect(
      [TEMPLATES.small, TEMPLATES.medium, TEMPLATES.large].map((t) => [t.topIn, t.sideIn]),
    ).toEqual([
      [0.5, 0.1875],
      [0.5, 0.156],
      [0.5, 0.156],
    ]);
    expect(E().whyItMatters).toContain(
      '0.5 in above and about 0.19 in (5160) or 0.16 in (5163 and 5164) left',
    );
  });

  it('holds for barcode and QR code labels: one document, the picture differs', () => {
    expect(E().whatChanged).toContain('This holds for barcode and QR code labels.');
    expect(bd()).toContain('Generate a barcode or QR code label for this item.');
  });

  it('roll sizes, Custom and Fit to printer start at the corner as before: no offset is set for them', () => {
    expect(E().howItAffectsYou).toContain('Roll sizes, Custom and Fit to printer print as before.');
    expect(bd()).toContain('let topIn = 0;');
    expect(bd()).toContain('let sideIn = 0;');
    expect(bd()).toContain("let pageSize = 'auto';");
    for (const t of [
      TEMPLATES['thermal-40x30'],
      TEMPLATES['thermal-50x30'],
      TEMPLATES['thermal-50x80'],
    ])
      expect(t.kind).toBe('thermal');
  });

  it("the advice is the dialog's own, Scale 100% and Margins: None, for the single label; the sheet from the labels page needs Margins Default, set back each time", () => {
    expect(bd()).toContain('<strong>Scale 100%</strong> (not &ldquo;Fit&rdquo;)');
    expect(bd()).toContain('<strong>Margins: None</strong>');
    expect(E().howItAffectsYou).toContain(
      "For this single label, set Scale 100% and Margins: None in Chrome's print dialog, as the Print label dialog says. The sheet printed from the labels page needs Margins on Default instead. Chrome keeps the Margins you chose last, so set it back to Default before you print a sheet.",
    );
    expect(E().whatToDo).toBe(
      "For a single label from an item's Label button, set Scale 100% and Margins: None in Chrome's print dialog, as the Print label dialog says. Before you print a sheet from the labels page, set Margins back to Default: Chrome keeps the choice you made last.",
    );
    expect(E().whatChanged).toContain(
      'which is where the Print label button beside it takes you.',
    );
    expect(rel(SINGLE).summary).toContain(
      'This is the Label button on the item page, not the labels page.',
    );
    expect(E().whatChanged).toContain(
      "It is the single label from the item's Label button, not the sheet printed from the labels page, which is where the Print label button beside it takes you.",
    );
    // The sheet release gives Margins Default for the sheet and never the single label's None.
    expect(texts(SHEETS).join(' ')).not.toContain('Margins: None');
  });

  it('is Chrome only and not tried on real Avery stock; web only', () => {
    expect(rel(SINGLE).summary).toContain(
      'Checked in Chrome only, and not on real Avery stock yet.',
    );
    expect(E().howItAffectsYou).toContain(
      'Checked in Chrome only, and not on real Avery stock yet.',
    );
    expect(rel(SINGLE).summary.startsWith('On the web,')).toBe(true);
    expect(texts(SINGLE).join(' ')).not.toMatch(/iPhone|Android/);
  });

  it('says nothing about the order print page (N110): it has no link in the app', () => {
    expect(texts(SINGLE).join(' ').toLowerCase()).not.toMatch(/packing slip|order print|stray/);
  });
});
