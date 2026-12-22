import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatRentalDateTime, movementTitle } from '@stockpilot/core';
import {
  HAND_OUT_EVENT_PLACEHOLDER,
  HAND_OUT_NOT_FOR_AN_EVENT,
} from '@/lib/bundles/hand-out-event-words';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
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

/**
 * Added by release-notes/whats-new-database-and-afternoon (2026-12-08): the release for the database changes that went
 * live on 2026-12-08 (0519, 0520, 0521, 0524, 0527) and the afternoon's web pull requests. Every sentence an entry quotes
 * is pinned to the line of code that shows it. Held on purpose: 0525 (staff kit hand-out; the apps do not offer it yet).
 */
const ID = 'database-changes-and-afternoon-fixes-2026-12';
const AT = '2026-12-08T22:45:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;
const text = (id: string) => {
  const e = entry(id);
  return `${e.whatChanged} ${e.whyItMatters} ${e.howItAffectsYou}`;
};
const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const web = (path: string) => source(`../../${path}`);
const root = (path: string) => source(`../../../../../${path}`);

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
describe('the database changes and afternoon fixes release', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the sign-in, search and reports release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[13]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
    // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES[60]?.id).toBe(ID);
    expect(RELEASES[61]?.id).toBe('sign-in-search-and-reports-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().audience).toBeUndefined();
  });

  it('is dated a whole minute in the past, after the release below it, and the Liquid Glass placeholder takes the same minute', () => {
    expect(release().publishedAt).toBe(AT);
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: '2026-12-10T10:05:00Z'): the PO import review release (N91) is published at 2026-12-10T11:02:00Z, so the Liquid Glass placeholder takes that minute.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[14]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[61]!.publishedAt));
  });

  it('carries twelve entries in order', () => {
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['overview-value-and-counts-leave-rentals-out', 'fixed', 'Overview'],
      ['kits-no-last-kit-notice-and-event-question', 'improved', 'Kits'],
      ['orders-released-picking-cancel-words-and-notice-name', 'fixed', 'Orders'],
      ['cycle-count-assigned-only-to-someone-who-can-count', 'improved', 'Cycle counts'],
      ['new-item-opening-stock-without-adjust-stock', 'improved', 'Items'],
      ['invite-sign-up-and-create-organization-say-when-no-answer', 'fixed', 'Sign-up'],
      ['purchase-order-destination-label-and-receipts-message', 'improved', 'Purchase orders'],
      ['portal-your-orders-says-when-list-is-partial', 'improved', 'Customers'],
      ['adjust-stock-can-go-down-and-damage-loss-title', 'improved', 'Items'],
      ['rental-details-dates-and-pager-address', 'improved', 'Rentals'],
      ['sage-50-import-after-an-ended-session', 'fixed', 'Settings'],
      ['small-fixes-keyboard-tour-grid-and-notice', 'fixed', 'Web'],
    ]);
  });

  it('addresses each linked entry to the page it opens, as the page gates it', () => {
    expect(
      release()
        .entries.filter((e) => e.link)
        .map((e) => [e.id, e.link, e.audience]),
    ).toEqual([
      [
        'kits-no-last-kit-notice-and-event-question',
        { href: '/dashboard/bundles', label: 'Open Kits' },
        { anyPermission: ['bundles:distribute'], modules: ['bundles'] },
      ],
      [
        'orders-released-picking-cancel-words-and-notice-name',
        { href: '/dashboard/orders', label: 'Open Orders' },
        { anyPermission: ['orders:approve'], modules: ['orders'] },
      ],
      [
        'cycle-count-assigned-only-to-someone-who-can-count',
        { href: '/dashboard/cycle-counts', label: 'Open Cycle counts' },
        { anyPermission: ['cycle_counts:assign'], modules: ['cycle_counts'] },
      ],
      [
        'new-item-opening-stock-without-adjust-stock',
        { href: '/dashboard/inventory', label: 'Open Items' },
        { anyPermission: ['items:create'] },
      ],
      [
        'purchase-order-destination-label-and-receipts-message',
        { href: '/dashboard/purchase-orders', label: 'Open purchase orders' },
        { anyPermission: ['purchase_orders:read'], modules: ['purchase_orders'] },
      ],
      [
        'portal-your-orders-says-when-list-is-partial',
        { href: '/dashboard/customers', label: 'Open Customers' },
        { anyPermission: ['customers:manage'], modules: ['b2b_portal'] },
      ],
      [
        'adjust-stock-can-go-down-and-damage-loss-title',
        { href: '/dashboard/inventory', label: 'Open Items' },
        { anyPermission: ['stock:adjust'] },
      ],
      [
        'rental-details-dates-and-pager-address',
        { href: '/dashboard/rentals', label: 'Open Rentals' },
        { anyPermission: ['rentals:read', 'rentals:create'], modules: ['rentals'] },
      ],
      [
        'sage-50-import-after-an-ended-session',
        { href: '/dashboard/settings/migrate/sage50', label: 'Open Sage 50 import' },
        { anyPermission: ['items:import'] },
      ],
    ]);
    // The Sage 50 page is gated by items:import, the Kits page by its module.
    expect(web('app/(dashboard)/dashboard/settings/migrate/sage50/page.tsx')).toContain(
      "can(ctx, 'items:import')",
    );
    expect(web('app/(dashboard)/dashboard/bundles/page.tsx')).toContain(
      "checkModuleAccess('bundles')",
    );
  });
});

describe('the database changes and afternoon fixes: the words are pinned to the code', () => {
  it('overview: the migration leaves rental items out of the value and the counts', () => {
    const m = root('supabase/migrations/0519_overview_value_and_counts_leave_rentals_out.sql');
    expect(m).toContain('Inventory value and the stock counts leave rental items out');
    expect(m).toContain('refresh_org_daily_stats is not changed');
    expect(text('overview-value-and-counts-leave-rentals-out')).toContain(
      'Days already stored were corrected once',
    );
  });

  it('kits: the last-kit notice stops, the event question and the start warehouse', () => {
    expect(root('supabase/migrations/0520_kit_stock_item_no_stock_notice.sql')).toContain(
      'Handing out the last pre-assembled kit no longer sends an out-of-stock',
    );
    expect(HAND_OUT_EVENT_PLACEHOLDER).toBe('Pick an event');
    expect(HAND_OUT_NOT_FOR_AN_EVENT).toBe('Not for an event');
    const t = entry('kits-no-last-kit-notice-and-event-question').whatChanged;
    expect(t).toContain(`"${HAND_OUT_EVENT_PLACEHOLDER}"`);
    expect(t).toContain(`"${HAND_OUT_NOT_FOR_AN_EVENT}"`);
    expect(web('components/bundles/distribute-bundle-modal.tsx')).toContain(
      "The warehouse that holds this kit's finished (pre-assembled) stock",
    );
  });

  it('orders: Unassigned and Claim picking, the history sentence, the cancel words and the notice title', () => {
    const panel = web('components/orders/manager-actions-panel.tsx');
    expect(panel).toContain("? 'Unassigned'");
    expect(panel).toContain('Claim picking');
    const timeline = web('components/orders/order-timeline.tsx');
    const history =
      'Released when picking was reopened, because the picker is no longer in this workspace.';
    expect(timeline).toContain(history);
    const cancel = web('components/orders/cancel-order-button.tsx');
    expect(cancel).toContain(
      'Already-delivered items are NOT restocked. The order stays on the record.',
    );
    expect(cancel).toContain("? 'Order cancelled.'");
    expect(cancel).toContain('Order request cancelled.');
    expect(root('supabase/migrations/0527_new_order_request_notice_names_requester.sql')).toContain(
      '"New order request from <name>"',
    );
    const t = entry('orders-released-picking-cancel-words-and-notice-name').whatChanged;
    for (const quoted of [
      '"Unassigned"',
      `"${history}"`,
      '"Already-delivered items are NOT restocked. The order stays on the record."',
      '"Order cancelled."',
      '"New order request from"',
    ]) {
      expect(t).toContain(quoted);
    }
  });

  it('cycle counts: the quoted refusal and the unassigned-start sentence are the ones the app shows', () => {
    const refusal = web('server/services/lib/count-assignee-refusal.ts');
    const view =
      "That member is view-only, so they can't count. Choose someone else, or ask an admin to change their role.";
    expect(refusal).toContain(`view_only: "${view}"`);
    const start = source('../../../../../packages/core/src/cycle-counts/start-summary.ts');
    const unassigned =
      'It was started unassigned and nobody was notified. Assign it from the count.';
    expect(start).toContain(unassigned);
    const e = entry('cycle-count-assigned-only-to-someone-who-can-count');
    expect(e.whatChanged).toContain(`"${view}"`);
    expect(e.howItAffectsYou).toContain(`"${unassigned}"`);
  });

  it('items: a member without Adjust stock reads the saved-with-zero sentence', () => {
    const opening = web('server/services/opening-stock.ts');
    expect(opening).toContain(
      '`${w.subject} saved with zero on hand: you do not have permission to add stock. Someone who can adjust stock must set its quantity.`',
    );
    expect(web('server/services/inventory.ts')).toContain("subject: 'This item was'");
    expect(entry('new-item-opening-stock-without-adjust-stock').whatChanged).toContain(
      '"This item was saved with zero on hand: you do not have permission to add stock. Someone who can adjust stock must set its quantity."',
    );
  });

  it('sign-up: the two lost-answer sentences are the ones the pages show', () => {
    const account =
      "We couldn't confirm that your account was created. Try signing in before trying again.";
    expect(web('app/invite/[token]/signup-form.tsx')).toContain(account);
    const org =
      "We couldn't confirm that the organization was created. Check your organizations before trying again.";
    expect(
      requestUnconfirmedMessage(
        new Error('x'),
        'the organization was created',
        'your organizations',
      ),
    ).toBe(org);
    expect(web('components/onboarding/create-organization-form.tsx')).toContain(
      "requestUnconfirmedMessage(e, 'the organization was created', 'your organizations')",
    );
    const t = entry('invite-sign-up-and-create-organization-say-when-no-answer').whatChanged;
    expect(t).toContain(`"${account}"`);
    expect(t).toContain(`"${org}"`);
  });

  it('purchase orders: the label and the receipts sentence', () => {
    expect(web('components/po/po-set-destination.tsx')).toContain(
      '<Label htmlFor={pickerId}>Destination warehouse</Label>',
    );
    expect(web('app/(dashboard)/dashboard/purchase-orders/[id]/page.tsx')).toContain(
      'Receipts could not be loaded. Reload the page to try again.',
    );
    const t = entry('purchase-order-destination-label-and-receipts-message').whatChanged;
    expect(t).toContain('"Destination warehouse"');
    expect(t).toContain('"Receipts could not be loaded. Reload the page to try again."');
  });

  it('portal: the Your orders line', () => {
    expect(web('components/portal/portal-shop.tsx')).toContain(
      "Showing your {orders.length} most recent orders of {totalOrders.toLocaleString('en-US')}",
    );
    expect(entry('portal-your-orders-says-when-list-is-partial').whatChanged).toContain(
      '"Showing your 50 most recent orders of N"',
    );
  });

  it('adjust stock: the two directions, the type names, the title and the report it counts in', () => {
    const dialog = web('components/inventory/stock-adjust-dialog.tsx');
    expect(dialog).toContain("{ value: 1, label: 'Stock added', Icon: Plus }");
    expect(dialog).toContain("{ value: -1, label: 'Stock removed', Icon: Minus }");
    expect(dialog).toContain("{ type: 'adjust', label: 'Manual adjustment', sign: 1 }");
    expect(dialog).toContain("{ type: 'correction', label: 'Correction', sign: 1 }");
    expect(movementTitle('damage')).toBe('Damage / loss');
    expect(movementTitle('loss')).toBe('Damage / loss');
    expect(web('app/(dashboard)/dashboard/reports/shrinkage/page.tsx')).toContain(
      'title="Shrinkage & adjustments"',
    );
    expect(web('app/(dashboard)/dashboard/reports/shrinkage/page.tsx')).toContain(
      'Negative inventory adjustments over the last',
    );
    expect(web('server/services/reports.ts')).toContain(".eq('movement_type', 'adjust')");
    const t = entry('adjust-stock-can-go-down-and-damage-loss-title');
    expect(t.whatChanged).toContain('"Damage / loss"');
    expect(t.howItAffectsYou).toContain('Shrinkage & adjustments');
  });

  it('rentals: the header shows the date and time in the organization zone', () => {
    expect(
      formatRentalDateTime('2026-09-20T17:00:00Z', 'America/Los_Angeles', { withYear: true }),
    ).toBe('Sep 20, 2026, 10:00 AM');
    const header = web('components/rentals/rental-detail-header.tsx');
    for (const label of ['Checked out', 'Returned', 'Cancelled', 'Expected return']) {
      expect(header).toContain(`label="${label}"`);
    }
    expect(entry('rental-details-dates-and-pager-address').whatChanged).toContain(
      '"Sep 20, 2026, 10:00 AM"',
    );
  });

  it('Sage 50: the stopped sentence, and a redirect leaves the run unfinished', () => {
    const wizard = web('components/settings/sage50-import-wizard.tsx');
    expect(wizard).toContain(
      "The last import stopped when your session ended, after {stopped.processed} of{' '}",
    );
    expect(wizard).toContain('if (isControlFlow(e)) return leaveRunUnfinished(run);');
    expect(entry('sage-50-import-after-an-ended-session').whatChanged).toContain(
      '"The last import stopped when your session ended, after 250 of 260 items."',
    );
  });

  it('small fixes: the names, the tour steps and the notice buttons are the ones on screen', () => {
    expect(web('components/dashboard/widgets/shift-command.tsx')).toContain(
      'title="Shift command"',
    );
    expect(web('components/dashboard/widgets/shift-command.tsx')).toContain(
      'aria-labelledby="shift-command-heading"',
    );
    expect(web('components/books/books-glass-columns.tsx')).toContain(
      'aria-label="Choose more columns"',
    );
    const tours = web('lib/onboarding/tours.ts');
    for (const step of ['Your home base', 'Everything lives here', 'Getting started']) {
      expect(tours).toContain(`title: '${step}'`);
    }
    const t = entry('small-fixes-keyboard-tour-grid-and-notice').whatChanged;
    for (const quoted of ['"Shift command"', '"Choose more columns"']) expect(t).toContain(quoted);
    const provider = web('components/theme/appearance-provider.tsx');
    expect(provider).toContain("export const KEEP_GLASS_LABEL = 'Keep Liquid Glass';");
  });
});
