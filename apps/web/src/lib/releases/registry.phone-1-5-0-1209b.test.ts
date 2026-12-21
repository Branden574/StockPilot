import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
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
// Re-pinned by release-notes/tonight-1210b (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the release of printed PDF dates and count sheet parts, and the Liquid Glass placeholder minute 2026-12-10T05:03:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-10T06:28:00Z. Nothing is loosened.
// Re-pinned by release-notes/tonight-1210 (2026-12-10; was: every pinned position two places higher, the lists of newer releases, reads and drafts without the release of Edit item, Receive items, link removal and count sheet speed and the phone draft of Touch ID, lock, tour, Unsent work and rack rows, and the Liquid Glass placeholder minute 2026-12-10T03:17:00Z): the web release is published at the top, below the Liquid Glass draft, with the phone draft under it, so every position below them moves down by two, every list of newer releases takes the published one (a draft is in no list), and the placeholder takes 2026-12-10T05:03:00Z. Nothing is loosened.
// Re-pinned by release-notes/whats-new-f14-7 (2026-12-10; was: every pinned position two places higher, the lists of newer releases, reads and drafts without the filtered cycle counts release, and the Liquid Glass placeholder minute 2026-12-10T01:47:00Z): that release is published at the top, below the Liquid Glass draft, with the phone filtered counts draft between them, so every position below them moves down by two, every list of newer releases takes the published one (a draft is in no list), and the placeholder takes 2026-12-10T03:17:00Z.
// Re-pinned by release-notes/whats-new-n64 (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the rack grid release, and the Liquid Glass placeholder minute 2026-12-09T23:16:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-10T01:47:00Z.

/**
 * Added by release-notes/whats-new-phone-1209b (2026-12-09): the phone release for the phone update of 2026-12-09
 * (about 23:16Z, runtime 1.5.0, update group b76bc9da), built from main after #1011, #1012 and #1015. It carries the phone pull requests merged after main
 * b386cbee9 (update group fc1ac139): #996, #998, #1000, #1001, #1002, #1009, #1010, #1011, #1012 and #1015. Every
 * sentence an entry quotes is pinned to the phone or core file that shows it.
 *
 * AT is the whole minute the update was published; the Liquid Glass placeholder takes the same minute.
 */
const ID = 'phone-1-5-0-grid-racks-and-offline-order-2026-12';
const AT = '2026-12-09T23:16:00Z';
const PREVIOUS_ID = 'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;
const repo = (path: string) => readFileSync(resolve(__dirname, `../../../../../${path}`), 'utf8');
const mobile = (path: string) => repo(`apps/mobile/${path}`);
const core = (path: string) => repo(`packages/core/src/${path}`);

const GAVE_UP = '"It could not be sent after 50 tries. Nothing was changed. Adjust again if the change is still needed."';

/** Each quoted sentence: [entry, sentence as quoted in the entry, file, text the file holds]. */
const PINS: Array<[string, string, string, string]> = [
  ['phone-grid-cards-say-where-stock-sits', '"Rack A3 · North Warehouse"', mobile('src/lib/grid-location.test.ts'), "'Rack A3 · North Warehouse'"],
  ['phone-grid-cards-say-where-stock-sits', '"Unplaced"', mobile('src/lib/grid-location.ts'), "unplaced: 'Unplaced'"],
  ['phone-grid-cards-say-where-stock-sits', '"Racks A3, B1 +2"', mobile('src/lib/grid-location.test.ts'), ".toBe('Racks A3, B1 +2')"],
  ['phone-item-movements-use-the-website-words', '"Stock added"', core('inventory/movement-history.ts'), "add: 'Stock added'"],
  ['phone-item-movements-use-the-website-words', '"Stock removed"', core('inventory/movement-history.ts'), "remove: 'Stock removed'"],
  ['phone-item-movements-use-the-website-words', '"Stock received"', core('inventory/movement-history.ts'), "receive_po: 'Stock received'"],
  ['phone-item-movements-use-the-website-words', '"Damage / loss"', core('inventory/movement-history.ts'), "damage: 'Damage / loss'"],
  ['phone-item-movements-use-the-website-words', '"Cycle count posted"', core('inventory/movement-history.ts'), "cycle_count: 'Cycle count posted'"],
  ['phone-home-names-a-kit-hand-out', '"Bundle distribution"', mobile('src/lib/home-movement.test.ts'), "homeMovementVerb('bundle_distribution')).toBe('Bundle distribution')"],
  ['phone-offline-stock-changes-keep-their-order', GAVE_UP, mobile('src/lib/adjust-outbox.ts'), "'Nothing was changed. Adjust again if the change is still needed.'"],
  ['phone-offline-stock-changes-keep-their-order', '"Not confirmed"', mobile('src/lib/adjust-outbox.ts'), "UNCONFIRMED_ADJUST_PREFIX = 'Not confirmed: '"],
  ['phone-use-password-instead-clears-the-phone', '"Use password instead"', mobile('src/components/biometric-lock-screen.tsx'), 'Use password instead'],
  ['phone-use-password-instead-clears-the-phone', '"Use a different account"', mobile('src/components/mfa-challenge-screen.tsx'), 'Use a different account'],
];

// Re-pinned by release-notes/tonight-1210c (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the cost history, portal order and count alerts release, and, where pinned, the Liquid Glass placeholder minute 2026-12-10T06:28:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
// Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: the phone release a draft below the web release, and the lists of newer releases, reads and drafts without it): that release is published at 2026-12-10T10:05:00Z, directly below the Liquid Glass placeholder and above the cost history release, so every list of newer releases, reads or published ones takes it first, the lists of drafts lose it, and the Liquid Glass placeholder minute is 2026-12-10T10:05:00Z where pinned.
// Re-pinned by n97-n98-print-and-notice (2026-12-10): the draft release notice-print-and-label-sheet-pages-2026-12 is now RELEASES[1], so every literal RELEASES index and slice from 1 up is one higher, and the draft lists take its id.
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the phone release for the Grid racks update', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the previous phone release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[8]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
    // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES[55]?.id).toBe(ID);
    expect(RELEASES[56]?.id).toBe(PREVIOUS_ID);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().audience).toBeUndefined();
  });

  it('is dated after the previous phone release, in the past, and the Liquid Glass placeholder takes the same minute', () => {
    expect(release().publishedAt).toBe(AT);
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: '2026-12-10T10:05:00Z'): the PO import review release (N91) is published at 2026-12-10T11:02:00Z, so the Liquid Glass placeholder takes that minute.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[9]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[56]!.publishedAt));
  });

  it('says in its summary and in every entry that it is for version 1.5.0, and reaches older versions after the App Store update', () => {
    expect(mobile('app.config.ts')).toContain("STORE_VERSION = '1.5.0'");
    expect(release().summary).toContain('version 1.5.0 and later');
    expect(release().summary).toContain('after updating from the App Store');
    for (const e of release().entries) expect(e.whatChanged).toContain('version 1.5.0 and later');
  });

  it('carries eight entries in order, none with a web link', () => {
    expect(release().entries.map((e) => [e.id, e.category])).toEqual([
      ['phone-grid-cards-say-where-stock-sits', 'new'],
      ['phone-grid-group-photos-and-text-size', 'improved'],
      ['phone-item-movements-use-the-website-words', 'improved'],
      ['phone-home-names-a-kit-hand-out', 'fixed'],
      ['phone-new-count-follows-a-text-size-change', 'fixed'],
      ['phone-count-list-search-cleared-on-account-change', 'fixed'],
      ['phone-offline-stock-changes-keep-their-order', 'improved'],
      ['phone-use-password-instead-clears-the-phone', 'improved'],
    ]);
    expect(release().entries.length).toBeLessThanOrEqual(12);
    expect(release().entries.some((e) => e.link)).toBe(false);
  });

  it('names who is told: the permission, role or module the screen checks', () => {
    const aud = (id: string) => entry(id).audience;
    expect(aud('phone-grid-cards-say-where-stock-sits')).toEqual({ anyPermission: ['items:read'] });
    expect(aud('phone-grid-group-photos-and-text-size')).toEqual({ anyPermission: ['items:read'] });
    expect(aud('phone-item-movements-use-the-website-words')).toEqual({ anyPermission: ['items:read'] });
    expect(aud('phone-home-names-a-kit-hand-out')).toEqual({ modules: ['bundles'] });
    expect(aud('phone-new-count-follows-a-text-size-change')).toEqual({
      roles: ['owner', 'admin', 'manager'],
      anyPermission: ['cycle_counts:assign'],
      modules: ['cycle_counts'],
    });
    expect(aud('phone-count-list-search-cleared-on-account-change')).toEqual({
      anyPermission: ['cycle_counts:read', 'stock:adjust'],
      modules: ['cycle_counts'],
    });
    expect(aud('phone-offline-stock-changes-keep-their-order')).toEqual({ anyPermission: ['stock:adjust'] });
    expect(aud('phone-use-password-instead-clears-the-phone')).toBeUndefined();
  });

  it('says nothing about how access could be got round, and sign-in is told in outcome words only', () => {
    const all = JSON.stringify(release());
    expect(all).not.toMatch(/exploit|attack|bypass|leak|forge|spoof|raw JSON|gateway|token|session|vulnerab|weak|429|401|404|rate limit/i);
    expect(entry('phone-use-password-instead-clears-the-phone').howItAffectsYou).toContain(
      'Who can sign in, and how, has not changed.',
    );
  });

  it('keeps to the words: no "workspace" or "book" for a recorded quantity, and no emoji', () => {
    const all = JSON.stringify(release());
    expect(all).not.toMatch(/workspace/i);
    expect(all).not.toMatch(/\bbook (quantity|figure|count)\b|\bon the book\b/i);
    expect(all).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('the phone release for the Grid racks update: every quoted sentence is on screen, pinned to its source', () => {
  it('quotes each pinned sentence in its entry and finds it in the file that shows it', () => {
    for (const [id, quote, file, needle] of PINS) {
      const e = entry(id);
      const text = [e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo].join(' ');
      expect(text, `${id}: ${quote}`).toContain(quote);
      expect(file, `${id}: ${needle}`).toContain(needle);
    }
  });

  it('every double-quoted sentence in an entry is one of the pinned ones', () => {
    const pinned = new Set(PINS.map((p) => p[1]));
    for (const e of release().entries) {
      const text = [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo].join(' ');
      for (const m of text.match(/"[^"]+"/g) ?? []) {
        expect(pinned.has(m), `${e.id}: ${m}`).toBe(true);
      }
    }
  });

  it('Grid place line: the place and the site joined by a middle dot, two names shown, then "+N"', () => {
    const g = mobile('src/lib/grid-location.ts');
    expect(g).toContain(".join(' · ')");
    expect(g).toContain('const SHOWN = 2;');
    expect(g).toContain('`${text} +${more}`');
    expect(g).toContain("prefix = racks === 0 ? '' : racks === 1 ? 'Rack ' : 'Racks '");
    expect(mobile('src/lib/grid-location.test.ts')).toContain("'Unplaced · North Warehouse'");
  });

  it('Grid cells are keyed on the text size, and size-run and same-SKU group cards take a member photo', () => {
    expect(mobile('src/lib/dynamic-type-layout.ts')).toContain('export function gridCellKey(');
    expect(mobile('app/(drawer)/(tabs)/inventory.tsx')).toContain('gridKeyExtractor');
    expect(mobile('app/(drawer)/(tabs)/books.tsx')).toContain('gridKeyExtractor');
  });

  it('the item page titles a movement with core movementTitle; Home and the Movements list keep their own verbs', () => {
    expect(mobile('src/lib/movement-display.ts')).toContain('return movementTitle(movementType, referenceType);');
    expect(mobile('app/item/[id].tsx')).toContain('movementTitleForCard(');
    expect(mobile('src/lib/home-movement.ts')).toContain("add: 'Added'");
    expect(mobile('src/screens/movements.tsx')).toContain("add: 'Added'");
    expect(mobile('src/lib/home-movement.ts')).toContain('if (isInternalMovementReason(reason)) return null;');
  });

  it('the count list search is what #1001 newly clears on an account change; count picks are not claimed (cleared since #748)', () => {
    expect(mobile('src/lib/cycle-count-history.ts')).toContain('forgetOnAccountChange(forgetListViews);');
    const all = JSON.stringify(release());
    expect(all).not.toMatch(/picked for a count|count picks|last person's picks/i);
    expect(entry('phone-offline-stock-changes-keep-their-order').title).toContain('Stock adjustments');
    expect(all).not.toMatch(/Stock changes/);
  });

  it('the given-up line: 50 tries, Settings > Unsent work, and a wait of at most five minutes', () => {
    const outbox = mobile('src/lib/adjust-outbox.ts');
    expect(outbox).toContain('export const ADJUST_RETRY_CAP = 50;');
    expect(outbox).toContain('It could not be sent after ${ADJUST_RETRY_CAP} tries. ');
    expect(mobile('src/lib/drain-failure.ts')).toContain('KEPT_ROW_MAX_BACKOFF_MS = 5 * 60 * 1000');
    expect(mobile('app/(drawer)/settings.tsx')).toContain('title="Unsent work"');
  });
});
