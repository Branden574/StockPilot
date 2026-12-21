import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { audienceIncludes, MODULE_REGISTRY, PERMISSIONS, releaseRegistrySchema, type ModuleId, type ReleaseViewer } from '@stockpilot/core';
import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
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
 * Added by wn/whats-new-1210f (2026-12-10): five releases are published directly below the Liquid Glass placeholder, newest first,
 * each at its own whole minute: the notice and label sheet release (N97, N103; 21:25), the phone Sign out release (N77; 21:24), the
 * rack counts and warehouses release (N101, N102; 21:23), the notification switches release (N85; 21:22) and the portal access
 * release (N87; 21:21). Their sentences are pinned to the code on main, and the notification switches release says nothing about the
 * Low / out of stock switch, which PR #1071 brings back (REVIEW-1071 S1).
 */
const NOTICE = 'notice-print-and-label-sheet-pages-2026-12';
const SIGNOUT = 'phone-sign-out-ends-this-phone-only-2026-12';
const RACKS = 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12';
const SWITCHES = 'notification-switches-stop-in-app-and-push-2026-12';
const PORTAL = 'portal-says-when-access-could-not-be-checked-2026-12';
const GRID = 'phone-grid-one-column-at-the-largest-text-sizes-2026-12';
const ORDER = [NOTICE, SIGNOUT, RACKS, SWITCHES, PORTAL];
const MINUTES = ['2026-12-10T21:25:00Z', '2026-12-10T21:24:00Z', '2026-12-10T21:23:00Z', '2026-12-10T21:22:00Z', '2026-12-10T21:21:00Z'];
const rel = (id: string) => RELEASES.find((r) => r.id === id)!;
const web = (p: string) => readFileSync(resolve(__dirname, '../../', p), 'utf8');
const mobile = (p: string) => readFileSync(resolve(__dirname, '../../../../mobile', p), 'utf8');
const everything: ReleaseViewer = { role: 'owner', permissions: [...PERMISSIONS], enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[] };
const nothing: ReleaseViewer = { role: 'staff', permissions: [], enabledModules: [] };
const allText = (id: string) => rel(id).entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]).concat([rel(id).title, rel(id).summary]);

// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the five releases published by wn/whats-new-1210f: order, status and minutes', () => {
  it('sit directly below the Liquid Glass placeholder, newest first, each published at its own whole minute, with the placeholder at the newest minute', () => {
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[0]?.status).toBe('draft');
    // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES.slice(41, 46).map((r) => r.id)).toEqual(ORDER);
    expect(RELEASES[46]?.id).toBe(GRID);
    expect(RELEASES.slice(41, 46).map((r) => r.publishedAt)).toEqual(MINUTES);
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    for (const id of ORDER) {
      expect(rel(id).status).toBe('published');
      expect(rel(id).revision).toBe(1);
      expect(Date.parse(rel(id).publishedAt) % 60_000).toBe(0);
    }
    expect(new Set(MINUTES).size).toBe(5);
    expect(Date.parse(MINUTES[4]!)).toBeGreaterThan(Date.parse(rel(GRID).publishedAt));
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('are in the list for a reader they reach and in the key /api/version serves, newest first', () => {
    const list = buildReleaseList(RELEASES, everything, [], null);
    expect(list.releases.slice(40, 45).map((r) => r.id)).toEqual(ORDER);
    expect(list.latestUnread?.id).toBe('phone-count-done-and-scan-way-back-2026-12');
    expect(registryFingerprint(RELEASES).startsWith(['phone-count-done-and-scan-way-back-2026-12', 'phone-long-counts-open-quickly-2026-12', 'phone-long-lists-and-adjustments-2026-12', 'report-pdfs-faster-2026-12', 'reports-count-every-row-2026-12', 'item-forms-offer-your-charters-2026-12', 'phone-reinstall-asks-for-sign-in-2026-12', 'long-lists-load-more-2026-12', 'public-order-lists-and-rental-orders-2026-12', 'purchase-order-received-line-by-line-2026-12', 'authenticator-changes-are-emailed-2026-12', 'tracking-page-return-button-for-older-orders-2026-12', 'assign-delivery-list-skips-disabled-members-2026-12', 'phone-order-load-error-try-again-2026-12', 'phone-receive-every-line-and-scan-notice-2026-12', 'purchase-order-lines-and-import-re-parse-2026-12', 'phone-order-photos-and-import-review-lines-2026-12', 'long-lists-imports-and-the-public-order-form-2026-12', 'exports-photos-accounts-counts-and-background-tabs-2026-12', 'item-boxes-on-five-screens-search-all-items-2026-12', 'authenticator-set-up-list-on-team-page-and-phone-2026-12', 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12', 'authenticator-code-asked-before-any-organization-data-2026-12', 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12', 'joining-from-an-invitation-confirms-an-emailed-code-2026-12', 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12', 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12', 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12', 'view-permission-and-charter-saves-2026-12', 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12', 'procedure-video-and-delivery-map-fixes-2026-12', 'items-and-books-preview-photos-follow-the-mouse-2026-12', 'failed-page-reads-show-in-the-page-2026-12', 'keyboard-focus-and-upload-boxes-2026-12', 'po-import-picker-and-rack-grid-long-names-2026-12', 'single-label-prints-at-the-avery-first-label-2026-12', 'item-page-head-fits-narrow-windows-2026-12', 'low-stock-alert-switch-works-2026-12', 'avery-sheet-labels-print-in-the-sheet-positions-2026-12', 'phone-select-bar-more-at-the-largest-text-sizes-2026-12', ...ORDER].map((id) => `${id}@1:published`).join('|'))).toBe(true);
    // The portal entry names customers:manage and the B2B portal; the Transfer stock entries name stock:transfer.
    expect(visibleReleases(RELEASES, nothing).map((r) => r.id)).toEqual(expect.arrayContaining([NOTICE, SIGNOUT, SWITCHES]));
    expect(visibleReleases(RELEASES, nothing).map((r) => r.id)).not.toContain(PORTAL);
    expect(visibleReleases(RELEASES, nothing).map((r) => r.id)).not.toContain(RACKS);
    expect(visibleReleases(RELEASES, everything).map((r) => r.id)).toEqual(expect.arrayContaining([PORTAL, RACKS]));
  });

  it('say nothing with a markup character, an exclamation mark or the recorded-quantity word', () => {
    for (const id of ORDER) {
      for (const t of allText(id)) {
        expect(t).not.toMatch(/[<>!]/);
        expect(t.toLowerCase()).not.toMatch(/\bbook\b/);
      }
    }
  });
});

describe('the phone Sign out release: the sentence about the other devices names the website and a path that exists', () => {
  const how = () => rel(SIGNOUT).entries[0]!.howItAffectsYou;
  it('says to open the website and use Settings, then Security, then Active sessions, then Sign out all other devices', () => {
    expect(how()).toContain(
      'If you want your other devices signed out too, open the website and use Settings, then Security, then Active sessions, then Sign out all other devices.',
    );
    expect(how()).not.toContain('on the website');
  });
  it('that path is in the web code: the Settings menu has Security, its page has Active sessions, and the button is Sign out all other devices', () => {
    expect(web('components/settings/settings-nav.tsx')).toContain("title: 'Security',");
    expect(web('app/(dashboard)/dashboard/settings/security/page.tsx')).toContain('title="Active sessions"');
    expect(web('components/settings/active-sessions.tsx')).toContain('Sign out all other devices');
  });
  it('the phone keeps no Active sessions screen, so the sentence cannot be read as a phone path', () => {
    expect(mobile('app/(drawer)/settings.tsx')).not.toContain('Active sessions');
  });
});

describe('the notification switches release says nothing about the Low / out of stock switch', () => {
  it('names the Stock transfers switch only: the second entry, its words and the summary', () => {
    const r = rel(SWITCHES);
    expect(r.entries.map((e) => e.id)).toEqual([
      'notification-switch-words-say-in-app-and-push',
      'stock-transfers-switch-no-longer-shown',
      'order-email-switches-say-they-stop-in-app-and-push',
    ]);
    expect(r.summary).toContain('The Stock transfers switch, which never stopped anything, is no longer shown.');
    const text = JSON.stringify(r).toLowerCase();
    expect(text).not.toContain('low / out of stock');
    expect(text).not.toContain('low stock');
    expect(text).not.toContain('out of stock');
    expect(text).not.toContain('nothing read these two');
    expect(text).not.toContain('you still get the low');
    const e = r.entries[1]!;
    expect(e.whatChanged).toBe('On the web, in Settings, Notifications, the Stock transfers switch under In-app and push notifications is no longer shown.');
    expect(e.whyItMatters).toBe('Nothing read this switch, so turning it off never stopped anything.');
    expect(e.howItAffectsYou).toBe('Nothing changes in what is sent. What you had saved for this switch is kept.');
  });
  it('is true today: the form has no Stock transfers switch, the group has its new name, and no code reads push_stock_transfer', () => {
    const form = web('components/settings/notification-preferences-form.tsx');
    expect(form).not.toContain("label: 'Stock transfers'");
    expect(form).toContain('title="In-app and push notifications"');
    for (const file of ['server/services/inventory.ts', 'server/services/notifications.ts', 'server/services/order-requests.ts', 'server/services/auto-archive.ts']) {
      expect(web(file)).not.toContain('push_stock_transfer');
    }
    // A switch is saved on its own key, so what was saved for a switch that is not shown is not rewritten.
    expect(form).toContain('updateNotificationPreferencesAction({ [key]: next })');
  });
});

describe('the portal access release (N87): every sentence is read against the portal code', () => {
  const e = () => rel(PORTAL).entries[0]!;
  it('is for whoever manages portal customers where the B2B portal is on, with no link', () => {
    expect(rel(PORTAL).entries).toHaveLength(1);
    expect(e().audience).toEqual({ anyPermission: ['customers:manage'], modules: ['b2b_portal'] });
    expect(e().link).toBeUndefined();
    expect(audienceIncludes(e().audience, everything)).toBe(true);
    expect(audienceIncludes(e().audience, nothing)).toBe(false);
  });
  it('quotes the card, the try-again sentence and the no-access sentence as the code has them', () => {
    expect(web('lib/known-error-states.ts')).toContain(`title: "This page couldn't be loaded"`);
    expect(web('lib/known-error-states.ts')).toContain(`body: "We couldn't check your access just now. This is usually temporary."`);
    expect(e().whatChanged).toContain(`"This page couldn't be loaded" and "We couldn't check your access just now. This is usually temporary." with Try again.`);
    expect(web('lib/modules/module-state.ts')).toContain("super('Your access could not be checked. Please try again.');");
    expect(e().whatChanged).toContain('Place order and the return form say "Your access could not be checked. Please try again."');
    expect(web('server/actions/portal.ts')).toContain("const NO_PORTAL_ACCESS_COPY = 'Your account does not have portal access.';");
    expect(e().whyItMatters).toContain('Place order answered "Your account does not have portal access."');
    expect(e().howItAffectsYou).toContain('Place order still answers "Your account does not have portal access."');
    expect(web('app/error.tsx')).toContain('Try again\n      </Button>');
  });
  it('a failed read throws the try-again error, a refusal places nothing, and the shop keeps the cart', () => {
    const service = web('server/services/portal.ts');
    expect((service.match(/throw new ModulesUnavailableError\(\)/g) ?? []).length).toBeGreaterThanOrEqual(4);
    const actions = web('server/actions/portal.ts');
    expect(actions).toContain('return { refusal: actionErrorResult(e, tag) };');
    expect(actions).toContain("if ('refusal' in resolved) return resolved.refusal;");
    for (const tag of ["'actions.portal.submit_portal_order'", "'portal.return.create'", "'portal.return.sheet'", "'portal.return.options'"]) {
      expect(actions).toContain(`portalContextFor(${tag})`);
    }
    expect(web('components/portal/portal-shop.tsx')).toContain('// else changes (an earlier unknown send stays unknown).');
    expect(web('components/portal/portal-return-sheet.tsx')).toContain('res.error.message || SHEET_FAILED');
  });
});

describe('the rack counts and warehouses release (N101, N102): every sentence is read against the code', () => {
  const place = () => rel(RACKS).entries[0]!;
  const transfer = () => rel(RACKS).entries[1]!;
  it('both entries are for those who can transfer stock, and link no page', () => {
    expect(rel(RACKS).entries.map((x) => x.id)).toEqual(['place-rack-tiles-show-how-many-are-there', 'transfer-stock-places-grouped-by-warehouse']);
    for (const x of rel(RACKS).entries) {
      expect(x.audience).toEqual({ anyPermission: ['stock:transfer'] });
      expect(x.link).toBeUndefined();
    }
  });
  it('a rack tile in Place on a Staging line says "N here" because every offered place is sent; the bulk Place has no counts', () => {
    expect(place().whatChanged).toContain('a rack tile now shows "12 here" when the item already has 12 on that rack');
    expect(place().whatChanged).toContain('Place selected, which covers several items, shows no numbers.');
    expect(web('components/inventory/location-grid-picker.tsx')).toContain('`${qty} here`');
    const section = web('components/inventory/staging-table-section.tsx');
    expect(section).toContain('if (!shownItemIds.has(h.itemId) || !offeredIds.has(h.locationId)) continue;');
    expect(section).toContain('Racks and crates are both sent (N101)');
    expect(web('components/inventory/place-from-staging-dialog.tsx')).toContain('quantities={quantitiesHere}');
    expect(web('components/inventory/bulk-place-dialog.tsx')).not.toContain('quantities=');
    expect(web('components/inventory/staging-table.tsx')).toContain('Place selected');
  });
  it('Transfer stock groups the places by warehouse only across two or more real warehouses, the move\'s own first, "No warehouse" last unless the stock you are moving is in one', () => {
    const grid = web('lib/locations/location-grid.ts');
    expect(transfer().whatChanged).toContain('when the places you can choose are in more than one warehouse, they are grouped under the name of their warehouse, the one you are moving from first and the others by name.');
    expect(grid).toContain('if (realWarehouses.size <= 1) return buildSections(options);');
    expect(grid).toContain('if (a === first) return -1;');
    expect(grid).toContain('return naturalCompare(titleOf(a), titleOf(b)) || naturalCompare(a, b);');
    expect(transfer().whatChanged).toContain('Places that belong to no warehouse are under "No warehouse", which comes last, or first when the stock you are moving is in one of them.');
    expect(grid).toContain("export const NO_WAREHOUSE_TITLE = 'No warehouse';");
    expect(grid).toContain('if (a === NO_WAREHOUSE_KEY) return 1;');
    expect(web('components/inventory/stock-transfer-dialog.tsx')).toContain('firstWarehouseId={fromLoc ? (fromLoc.warehouse_id ?? NO_WAREHOUSE_KEY) : null}');
    expect(transfer().howItAffectsYou).toContain('When the places are all in one warehouse, the grid looks as before, with no warehouse headings.');
  });
  it('each warehouse is laid out on its own, with its own Unplaced tile, racks, crates and Sites, and a screen reader reads the warehouse after the tile name', () => {
    const grid = web('lib/locations/location-grid.ts');
    expect(grid).toContain('buildSections(shown.filter((o) => keyOf(o) === key)).map((section) => ({');
    expect(grid).toContain('const named = warehouseTitle ? `${label}, ${warehouseTitle}` : label;');
    expect(web('components/inventory/location-grid-picker.tsx')).toContain('aria-label={locationTileName(option, qty, section.warehouseTitle)}');
    expect(transfer().whatChanged).toContain('Each warehouse is laid out on its own, with its own Unplaced tile, racks, crates and Sites.');
    expect(transfer().whatChanged).toContain("A screen reader reads a tile's warehouse after its name.");
  });
  it('moving stock to another warehouse still needs you to work in both', () => {
    expect(transfer().howItAffectsYou).toContain('moving stock to another warehouse still needs you to work in both');
    expect(web('components/inventory/stock-transfer-dialog.tsx')).toContain('This transfer crosses warehouses. Both warehouses must be in your access scope.');
    expect(web('server/services/inventory.ts')).toContain('You can only move stock between warehouses you work in.');
  });
});

describe('the rack grid release (#1022): the "12 here" sentence is true for racks in Place and says what the bulk Place shows', () => {
  it('names Place on a Staging line, Transfer stock and the bulk Place, at revision 1', () => {
    const r = rel('rack-grid-2026-12');
    expect(r.revision).toBe(1);
    const e = r.entries.find((x) => x.id === 'place-and-transfer-pick-the-rack-from-a-grid')!;
    expect(e.whatChanged).toContain('In Place on a Staging line and in Transfer stock, a tile shows "12 here" when the item already has 12 there. The bulk Place shows no numbers.');
    expect(e.whatChanged).not.toContain('In Place and Transfer stock, a tile shows "12 here"');
    expect(e.whatChanged.length).toBeLessThanOrEqual(600);
  });
});
