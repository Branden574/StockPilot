import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MODULE_REGISTRY,
  ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
  RETURNS_COPY,
  formatMovementWhen,
  movementTitle,
} from '@stockpilot/core';
import { modulePlanRefusalMessage } from '@/lib/modules/module-plan';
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
// Re-pinned by release-notes/whats-new-phone-1209 (2026-12-09; was: every pinned position one place higher, the lists of newer releases and reads without the phone release of 2026-12-09, and the Liquid Glass placeholder minute 2026-12-09T12:00:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-09T19:38:00Z.
// Re-pinned by release-notes/whats-new-phone-1209b (2026-12-09; was: every pinned position one place higher, the lists of newer releases and reads without the phone release of the Grid racks update, and the Liquid Glass placeholder minute 2026-12-09T19:38:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-09T23:16:00Z, the minute the update was published (group b76bc9da).
// Re-pinned by release-notes/whats-new-1209b (2026-12-09; was: every pinned position one place higher, the lists of newer releases and reads without the sports size fields and stale-tab downloads release, and the Liquid Glass placeholder minute 2026-12-09T02:05:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-09T12:00:00Z.
// Re-pinned by release-notes/whats-new-1209 (2026-12-09; was: every pinned position one place higher, the lists of newer releases without the items, sites, returns and plain messages release, and the Liquid Glass placeholder minute 2026-12-08T22:57:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-09T02:05:00Z.
// Re-pinned by release-notes/whats-new-database-and-afternoon (2026-12-08; was: every pinned position one place higher, the lists of newer releases without the phone 1.5.0 release, and the Liquid Glass placeholder minute 2026-12-08T22:45:00Z): the phone 1.5.0 release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-08T22:57:00Z.
// Re-pinned by release-notes/whats-new-database-and-afternoon (2026-12-08; was: every pinned position one place higher, the lists of newer releases without the new one, and the Liquid Glass placeholder minute 2026-12-08T19:39:00Z): the database changes and afternoon fixes release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-08T22:45:00Z.

/**
 * Added by release-notes/web-drafts-1208 (2026-12-08): the two web releases the owner approved on 2026-12-08 as written
 * (WHATS-NEW-DRAFT-NIGHT-1208.md entries 1 to 17, and the customer portal plan rule worded on OWNER-LIST-2026-12-08.md).
 * Every sentence an entry quotes is pinned to the line of code that shows it.
 */
const A_ID = 'buttons-tiles-time-zones-and-keyboard-2026-12';
const B_ID = 'sign-in-search-and-reports-2026-12';
const PLAIN_ID = 'plain-refusals-and-warehouse-access-check-2026-12';
const A_AT = '2026-12-08T19:38:00Z';
const B_AT = '2026-12-08T19:39:00Z';
const releaseA = () => RELEASES.find((r) => r.id === A_ID)!;
const releaseB = () => RELEASES.find((r) => r.id === B_ID)!;
const entry = (rel: ReturnType<typeof releaseA>, id: string) =>
  rel.entries.find((e) => e.id === id)!;
const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const web = (path: string) => source(`../../${path}`);

const ITEMS_LINK = { href: '/dashboard/inventory', label: 'Open Items' };
const ITEMS_AUDIENCE = { anyPermission: ['items:read'] };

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
describe('the web drafts of 2026-12-08: the two releases', () => {
  it('are published once each, at revision 1, directly below the Liquid Glass draft and above the plain refusals release, the sign-in one on top', () => {
    expect(RELEASES.filter((r) => r.id === A_ID)).toHaveLength(1);
    expect(RELEASES.filter((r) => r.id === B_ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[14]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
    // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES[61]?.id).toBe(B_ID);
    expect(RELEASES[62]?.id).toBe(A_ID);
    expect(RELEASES[63]?.id).toBe(PLAIN_ID);
    for (const r of [releaseA(), releaseB()]) {
      expect(r.status).toBe('published');
      expect(r.revision).toBe(1);
      expect(r.audience).toBeUndefined();
    }
  });

  it('are dated whole minutes in the past, each after the release below, and the Liquid Glass placeholder takes the newest minute', () => {
    expect(releaseA().publishedAt).toBe(A_AT);
    expect(releaseB().publishedAt).toBe(B_AT);
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: '2026-12-10T10:05:00Z'): the PO import review release (N91) is published at 2026-12-10T11:02:00Z, so the Liquid Glass placeholder takes that minute.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(Date.parse(B_AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(B_AT)).toBeGreaterThan(Date.parse(A_AT));
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[16]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(A_AT)).toBeGreaterThan(Date.parse(RELEASES[63]!.publishedAt));
  });

  it('carry entries 1 to 9 in the first release and entries 10 to 17 and the portal plan rule in the second, in order', () => {
    expect(releaseA().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['new-book-and-new-rental-need-a-warehouse', 'improved', 'Books and Rentals'],
      ['return-sheet-shows-whole-item-name', 'fixed', 'Returns'],
      ['purchase-order-opens-with-receiving-off', 'fixed', 'Purchase orders'],
      ['settings-tiles-follow-the-pages-behind-them', 'improved', 'Settings'],
      ['movement-times-use-organization-time-zone', 'improved', 'Movements and item history'],
      ['portal-pricing-mode-saves', 'fixed', 'Customers'],
      ['escape-gives-focus-back', 'fixed', 'Keyboard'],
      ['items-and-books-keyboard', 'improved', 'Items and Books'],
      ['screen-reader-names-and-focus-rings', 'improved', 'Accessibility'],
    ]);
    expect(releaseB().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['recount-and-stock-adjust-sentences', 'fixed', 'Cycle counts and Items'],
      ['sign-in-pages-say-when-no-answer', 'fixed', 'Sign-in'],
      ['items-search-result-shows-its-rack', 'fixed', 'Items'],
      ['item-page-names-adjust-and-correction', 'fixed', 'Item page'],
      ['items-and-books-menus-named', 'improved', 'Items and Books'],
      ['rentals-list-pages-of-50', 'improved', 'Rentals'],
      ['reports-count-every-item-and-kit', 'fixed', 'Reports'],
      ['search-survives-browser-back', 'fixed', 'Items, Books and Rentals'],
      ['customer-portal-switch-follows-your-plan', 'improved', 'Customers'],
    ]);
  });

  it('address each linked entry to the page it opens, as the page gates it', () => {
    const linked = (rel: ReturnType<typeof releaseA>) =>
      rel.entries.filter((e) => e.link).map((e) => [e.id, e.link, e.audience]);
    expect(linked(releaseA())).toEqual([
      [
        'purchase-order-opens-with-receiving-off',
        { href: '/dashboard/purchase-orders', label: 'Open purchase orders' },
        { anyPermission: ['purchase_orders:read'], modules: ['purchase_orders'] },
      ],
      [
        'movement-times-use-organization-time-zone',
        { href: '/dashboard/movements', label: 'Open Movements' },
        { anyPermission: ['activity_logs:read'] },
      ],
      [
        'portal-pricing-mode-saves',
        { href: '/dashboard/customers', label: 'Open Customers' },
        { anyPermission: ['customers:manage'], modules: ['b2b_portal'] },
      ],
      ['items-and-books-keyboard', ITEMS_LINK, ITEMS_AUDIENCE],
    ]);
    expect(linked(releaseB())).toEqual([
      ['items-search-result-shows-its-rack', ITEMS_LINK, ITEMS_AUDIENCE],
      ['item-page-names-adjust-and-correction', ITEMS_LINK, ITEMS_AUDIENCE],
      ['items-and-books-menus-named', ITEMS_LINK, ITEMS_AUDIENCE],
      [
        'rentals-list-pages-of-50',
        { href: '/dashboard/rentals', label: 'Open Rentals' },
        { anyPermission: ['rentals:read', 'rentals:create'], modules: ['rentals'] },
      ],
      [
        'reports-count-every-item-and-kit',
        { href: '/dashboard/reports', label: 'Open Reports' },
        { anyPermission: ['reports:read'] },
      ],
      ['search-survives-browser-back', ITEMS_LINK, ITEMS_AUDIENCE],
      [
        'customer-portal-switch-follows-your-plan',
        { href: '/dashboard/customers', label: 'Open Customers' },
        { anyPermission: ['customers:manage'], modules: ['b2b_portal'] },
      ],
    ]);
    // The pages the three new links open: Customers checks the module and customers:manage, Rentals and Reports are
    // open to the permissions named.
    const customers = web('app/(dashboard)/dashboard/customers/page.tsx');
    expect(customers).toContain("checkModuleAccess('b2b_portal')");
    expect(customers).toContain("can(ctx, 'customers:manage')");
  });
});

describe('the web drafts of 2026-12-08: the words are pinned to the code', () => {
  it('entry 1: New book, Bulk ISBN import, Add your first book and New rental are offered by the pages, behind the warehouse rule', () => {
    const books = web('app/(dashboard)/dashboard/books/page.tsx');
    expect(books).toContain('<Link href="/dashboard/books/import">Bulk ISBN import</Link>');
    expect(books).toContain('<Link href="/dashboard/books/new">+ New book</Link>');
    expect(books).toContain(
      "cta={canCreate ? { label: 'Add your first book', href: '/dashboard/books/new' } : undefined}",
    );
    const rentals = web('app/(dashboard)/dashboard/rentals/page.tsx');
    expect(rentals).toContain('<Link href="/dashboard/rentals/new">+ New rental</Link>');
    expect(entry(releaseA(), 'new-book-and-new-rental-need-a-warehouse').whatChanged).toContain(
      '"Add your first book"',
    );
  });

  it('entry 2: the sheet is called Return or exchange, and the name under a size wraps', () => {
    expect(RETURNS_COPY.requesterReturnOrExchange).toBe('Return or exchange');
    expect(entry(releaseA(), 'return-sheet-shows-whole-item-name').whatChanged).toContain(
      `"${RETURNS_COPY.requesterReturnOrExchange}"`,
    );
    const sheet = web('components/returns/requester-return-sheet.tsx');
    expect(sheet).toContain(
      '<span className="text-muted-foreground block break-words text-[12px]">{option.name}</span>',
    );
  });

  it('entry 3: the purchase order page shows the quoted error words only through the boundary, and says Receive items and the Receipts section are for Receiving on', () => {
    const boundary = web('app/(dashboard)/error.tsx');
    expect(boundary).toContain('Something broke loading this page');
    const page = web('app/(dashboard)/dashboard/purchase-orders/[id]/page.tsx');
    expect(page).toContain(
      'no Receive items, no receiving note and no card asking for a warehouse to',
    );
    const text = entry(releaseA(), 'purchase-order-opens-with-receiving-off').whatChanged;
    expect(text).toContain('"Something broke loading this page"');
    expect(text).toContain('no Receive items, no receiving note beside Line items');
  });

  it('entry 4: the unchecked sentence is the one the Settings tiles show', () => {
    const nav = web('components/settings/settings-nav.tsx');
    expect(nav).toContain(
      `export const SETTINGS_ENTRY_UNCHECKED_NOTE = "We couldn't check whether this module is on.";`,
    );
    expect(entry(releaseA(), 'settings-tiles-follow-the-pages-behind-them').whatChanged).toContain(
      '"We couldn\'t check whether this module is on."',
    );
  });

  it('entry 5: a movement time reads like "Oct 4, 2026, 10:30 PM" in the organization zone, in US English', () => {
    expect(formatMovementWhen('2026-10-05T05:30:00Z', 'America/Los_Angeles')).toBe(
      'Oct 4, 2026, 10:30 PM',
    );
    expect(entry(releaseA(), 'movement-times-use-organization-time-zone').whatChanged).toContain(
      '"Oct 4, 2026, 10:30 PM"',
    );
    expect(web('components/movements/movements-table.tsx')).toContain('formatMovementWhen');
    expect(web('components/inventory/activity-feed.tsx')).toContain('movementTitle(');
  });

  it('entry 6: Save says Pricing mode saved., and below Business says what the plan rule says', () => {
    expect(web('components/customers/portal-pricing-mode-panel.tsx')).toContain(
      "toast.success('Pricing mode saved.');",
    );
    expect(MODULE_REGISTRY.b2b_portal.title).toBe('B2B customer accounts');
    expect(MODULE_REGISTRY.b2b_portal.minPlan).toBe('business');
    const sentence =
      'B2B customer accounts requires the business plan or higher. Upgrade to enable it.';
    expect(modulePlanRefusalMessage(MODULE_REGISTRY.b2b_portal.title, 'business')).toBe(sentence);
    const service = web('server/services/customers.ts');
    expect(service).toContain(
      'modulePlanRefusalMessage(MODULE_REGISTRY.b2b_portal.title, minPlan),',
    );
    const text = entry(releaseA(), 'portal-pricing-mode-saves').whatChanged;
    expect(text).toContain(`"${sentence}"`);
    expect(text).toContain('"Pricing mode saved."');
    expect(text).toContain('"An internal error occurred. Please try again."');
    expect(web('server/services/context.ts')).toContain(
      "const generic = 'An internal error occurred. Please try again.';",
    );
  });

  it('entry 7: the nine dialogs and drawers get their focus back from the shared dialog and sheet', () => {
    expect(web('components/ui/use-opener-focus.tsx').length).toBeGreaterThan(0);
    expect(web('components/ui/dialog-focus-return.guard.test.ts')).toContain('Invite member');
    const text = entry(releaseA(), 'escape-gives-focus-back').whatChanged;
    for (const name of [
      'Keyboard shortcuts',
      'Count this item',
      'Make this its own item',
      'Cancel request',
      'Approve partial',
      'Invite member',
    ]) {
      expect(text).toContain(name);
    }
    expect(web('components/team/team-manager.tsx')).toContain('Invite member');
    expect(web('components/orders/cancel-order-button.tsx')).toContain("label: 'Cancel request'");
  });

  it('entry 8: the open filter is named Filter by <name> and Jump to page and the page line read as quoted', () => {
    const table = web('components/inventory/inventory-table.tsx');
    expect(table).toContain('aria-label={`Filter by ${label}`}');
    for (const label of ['Category', 'Location', 'Charter'])
      expect(table).toContain(`label="${label}"`);
    expect(table).toContain('aria-label="Jump to page"');
    expect(table).toContain('Page {formatNumber(safePage)} of {formatNumber(totalPages)}');
    expect(entry(releaseA(), 'items-and-books-keyboard').whatChanged).toContain(
      '"Filter by Category"',
    );
  });

  it('entry 9: the chart, the columns, the card and the photo button carry the quoted names', () => {
    expect(web('components/dashboard/charts/inventory-value-widget.tsx')).toContain(
      'aria-label="Inventory value over time"',
    );
    expect(web('components/dashboard/widgets/recent-activity.tsx')).toContain(
      "const LOW_STOCK_COLUMNS = ['Item', 'On hand', 'Reorder', 'Coverage', '14-day', 'Status'] as const;",
    );
    expect(web('components/po/po-set-destination.tsx')).toContain('No destination set.');
    expect(web('components/inventory/image-uploader.tsx')).toContain(
      'aria-label="Open image full screen"',
    );
    expect(entry(releaseA(), 'screen-reader-names-and-focus-rings').whatChanged).toContain(
      '"Open image full screen"',
    );
  });

  it("entry 10: the recount sentence and the stock adjust access sentence are core's words", () => {
    const recount = source('../../../../../packages/core/src/warehouse/exception-recount.ts');
    expect(recount).toContain(
      "module_disabled: 'Cycle counts are turned off for this organization, so a recount cannot be started.',",
    );
    expect(ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY).toBe(
      "Your warehouse access couldn't be checked just now, so nothing was changed. Try again.",
    );
    const text = entry(releaseB(), 'recount-and-stock-adjust-sentences').whatChanged;
    expect(text).toContain(
      '"Cycle counts are turned off for this organization, so a recount cannot be started."',
    );
    expect(text).toContain(`"${ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY}"`);
  });

  it('entry 11: the three sign-in pages say Could not reach the server, and an old page says it was updated', () => {
    for (const form of ['sign-in-form', 'reset-complete-form', 'mfa-challenge-form']) {
      expect(web(`components/auth/${form}.tsx`)).toContain(
        "const NO_ANSWER_COPY = 'Could not reach the server. Try again.';",
      );
    }
    expect(web('lib/request-failure.ts')).toContain(
      "'StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again.'",
    );
    const entryB = entry(releaseB(), 'sign-in-pages-say-when-no-answer');
    expect(entryB.whatChanged).toContain('"Could not reach the server. Try again."');
    expect(entryB.whatChanged).toContain(
      '"StockPilot was updated since this page was opened, so nothing was changed. Reload the page, then try again."',
    );
    expect(web('components/auth/auth-stage.tsx')).toContain('Verifying');
  });

  it('entry 12: search results carry the rack, and the count line counts items', () => {
    expect(web('app/api/items/search/route.ts').length).toBeGreaterThan(0);
    expect(web('components/inventory/inventory-table.tsx')).toContain('Showing');
    expect(entry(releaseB(), 'items-search-result-shows-its-rack').whatChanged).toContain(
      'The count line over the results counts items, not rack lines.',
    );
  });

  it("entry 13: the nine movement names are core's, and a posted count reads Cycle count posted", () => {
    expect(
      [
        'initial',
        'add',
        'remove',
        'adjust',
        'correction',
        'transfer',
        'receive_po',
        'cycle_count',
        'return',
      ].map((t) => movementTitle(t)),
    ).toEqual([
      'Opening count',
      'Stock added',
      'Stock removed',
      'Stock adjusted',
      'Correction',
      'Stock transferred',
      'Stock received',
      'Cycle count posted',
      'Returned to stock',
    ]);
    expect(movementTitle('adjust', 'cycle_count')).toBe('Cycle count posted');
    const text = entry(releaseB(), 'item-page-names-adjust-and-correction').whatChanged;
    for (const name of [
      'Stock adjusted',
      'Correction',
      'Stock added',
      'Stock removed',
      'Opening count',
      'Returned to stock',
      'Stock transferred',
      'Stock received',
      'Cycle count posted',
    ]) {
      expect(text).toContain(`"${name}"`);
    }
  });

  it('entry 14: the five menus take the name of the button that opened them', () => {
    const table = web('components/inventory/inventory-table.tsx');
    expect(table).toContain(
      '<PopoverContent align="start" aria-label="Save view" className="w-[280px] p-3">',
    );
    expect(table).toContain(
      '<PopoverContent align="end" aria-label="Export" className="w-[240px] p-1.5">',
    );
    expect(table).toContain(
      '<PopoverContent align="start" aria-label={triggerName} className="w-[220px] p-1">',
    );
    expect(table).toContain(
      '<PopoverContent align="end" aria-label={triggerName} className="w-[200px] p-1">',
    );
    expect(table).toContain('aria-label="Jump to page"');
  });

  it('entry 15: the Rentals list is 50 a page', () => {
    expect(web('server/services/rentals.ts')).toContain('export const RENTALS_PAGE_SIZE = 50;');
    expect(entry(releaseB(), 'rentals-list-pages-of-50').whatChanged).toContain(
      '50 rentals a page',
    );
  });

  it('entry 16: the reports read every row page by page, and the entry says the figures can differ', () => {
    const reports = web('server/services/reports.ts');
    expect(reports).toContain('const AGGREGATE_MAX_PAGES = 100;');
    expect(reports).toContain('const from = n * PAGE_SIZE;');
    expect(entry(releaseB(), 'reports-count-every-item-and-kit').howItAffectsYou).toContain(
      "these reports' figures can differ from what you saw before",
    );
  });

  it('entry 17: a list seeds its search box from the address', () => {
    expect(web('components/inventory/inventory-table.tsx')).toContain(
      "React.useState(initialQuery || (params.get('q') ?? ''));",
    );
  });

  it("entry 18: the portal switch follows the plan, in the owner's words, and the module registry names the minimum", () => {
    expect(MODULE_REGISTRY.b2b_portal.minPlan).toBe('business');
    const e = entry(releaseB(), 'customer-portal-switch-follows-your-plan');
    expect(e.title).toBe('The customer portal switch follows your plan');
    expect(`${e.whatChanged} ${e.whyItMatters} ${e.howItAffectsYou}`).toBe(
      'B2B customer accounts can be switched on only on the Business plan or above, the plans the customer portal works on. On a lower plan the switch now says so instead of turning on a page where nothing could be done. If your organization already has it on, nothing is changed.',
    );
    expect(e.whatToDo).toBe('No action needed.');
    expect(web('server/actions/module-settings.ts')).toContain(
      'modulePlanRefusalMessage(MODULE_REGISTRY[blocked.id].title, blocked.minPlan),',
    );
  });
});
