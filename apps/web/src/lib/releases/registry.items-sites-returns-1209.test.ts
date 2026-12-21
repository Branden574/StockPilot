import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  describeNewRackPlacement,
  MANUAL_STOCK_REASONS,
  ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
} from '@stockpilot/core';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { SERVER_UNREACHABLE_COPY } from '@/lib/request-failure-copy';
import { PAGE_ORGANIZATION_CHANGED_COPY } from '@/lib/page-organization/header';
import { WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE } from '@/lib/auth/page-warehouse';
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

/**
 * Added by release-notes/whats-new-1209 (2026-12-09): the release for the web pull requests merged after #953 that had no
 * entry (#944, #950, #951, #952, #954, #940, #941, #942, #943, #955, #956, #957, #959, #963, #964, #970, #972). Every sentence an entry
 * quotes is pinned to the file that shows it. Not merged when it was written, so not here: #973.
 */
const ID = 'items-sites-returns-and-plain-messages-2026-12';
const AT = '2026-12-09T02:05:00Z';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;
const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const web = (path: string) => source(`../../${path}`);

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
describe('the items, sites, returns and plain messages release', () => {
  it('is published once, at revision 1, directly below the sports size fields and stale-tab downloads release (published later) and above the phone 1.5.0 release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[11]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
    // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES[58]?.id).toBe(ID);
    expect(RELEASES[59]?.id).toBe('phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().audience).toBeUndefined();
  });

  it('is dated a whole minute in the past, after the release below it, and the Liquid Glass placeholder has since moved on to the newer release minute', () => {
    expect(release().publishedAt).toBe(AT);
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: '2026-12-10T10:05:00Z'): the PO import review release (N91) is published at 2026-12-10T11:02:00Z, so the Liquid Glass placeholder takes that minute.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[12]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[59]!.publishedAt));
  });

  it('carries twelve entries in order, and leaves out what is phone only or not merged', () => {
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['staged-stock-can-be-placed-onto-a-site', 'improved', 'Items'],
      ['item-form-says-what-did-not-happen', 'fixed', 'Items'],
      ['edit-item-and-set-rack-ask-before-a-new-rack', 'improved', 'Items'],
      ['item-page-says-warehouse-access-could-not-be-checked', 'fixed', 'Items'],
      ['a-page-left-on-another-organization-refuses-a-save', 'fixed', 'Organizations'],
      ['adjust-stock-return-has-its-own-reasons', 'improved', 'Items'],
      ['portal-your-orders-says-when-it-could-not-load', 'fixed', 'Customers'],
      ['side-panels-named-and-distribute-follows-the-kits', 'improved', 'Web'],
      ['reopen-picking-says-when-the-picker-is-released', 'improved', 'Orders'],
      ['post-this-count-lists-each-adjustment', 'improved', 'Cycle counts'],
      ['ai-shelf-scans-have-a-daily-limit', 'improved', 'Cycle counts'],
      ['overview-one-failed-read-no-longer-fails-the-page', 'fixed', 'Overview'],
    ]);
    for (const e of release().entries) {
      expect(`${e.whatChanged} ${e.whyItMatters} ${e.howItAffectsYou}`).not.toMatch(/workspace|\bbook(ed)?\b on hand/i);
    }
  });

  it('says nothing about how a page left on another organization could be misused', () => {
    const e = entry('a-page-left-on-another-organization-refuses-a-save');
    const all = `${e.whatChanged} ${e.whyItMatters} ${e.howItAffectsYou} ${e.whatToDo}`;
    expect(all).not.toMatch(/exploit|attack|bypass|leak|forge|spoof|header/i);
  });
});

describe('the items, sites, returns and plain messages release: the words are pinned to the code', () => {
  it('staging: the Site is listed after racks and crates, and the help line and label change with it', () => {
    const t = entry('staged-stock-can-be-placed-onto-a-site').whatChanged;
    // N64: the rack grid lists Sites last, in their own "Sites" section.
    const grid = web('lib/locations/location-grid.ts');
    expect(grid).toContain("sites: 'Sites'");
    expect(grid).toContain("['unplaced', 'racks', 'crates', 'sites']");
    for (const f of ['components/inventory/bulk-place-dialog.tsx', 'components/inventory/place-from-staging-dialog.tsx']) {
      const src = web(f);
      expect(src).toContain("', or onto a site'");
      expect(src).toContain("'Pick an existing rack, crate or site (optional)'");
    }
    expect(t).toContain('after its racks and crates, under a "Sites" heading');
    expect(t).toContain('", or onto a site"');
    expect(t).toContain('"Pick an existing rack, crate or site (optional)"');
  });

  it('item form: the lost-answer sentences are the ones the helpers build', () => {
    const e = entry('item-form-says-what-did-not-happen');
    const created = requestUnconfirmedMessage(new Error('x'), 'the item was created', 'the Items list');
    expect(created).toBe(
      "We couldn't confirm that the item was created. Check the Items list before trying again.",
    );
    expect(requestUnconfirmedMessage(new Error('x'), 'the sizes were created', 'the Items list')).toContain(
      'the sizes were created',
    );
    const save = requestUnconfirmedMessage(new Error('x'), 'the item was saved', 'the item');
    expect(save).toBe("We couldn't confirm that the item was saved. Check the item before trying again.");
    expect(requestUnconfirmedMessage(new Error('x'), 'this book was saved', 'this book')).toBe(
      "We couldn't confirm that this book was saved. Check this book before trying again.",
    );
    const form = web('components/inventory/item-form.tsx');
    expect(form).toContain("isBook ? 'this book was created' : 'the item was created'");
    expect(form).toContain("isBook ? 'the Books list' : 'the Items list'");
    expect(form).toContain("isBook ? 'this book was saved' : 'the item was saved'");
    expect(form).toContain(
      "return `Item saved, but we couldn't update ${what}. Check your connection and try again from the item's page.`;",
    );
    for (const what of ["'its tags'", "'its public visibility'", "'its public details'"]) {
      expect(form).toContain(`itemSavedButCopy(${what})`);
    }
    expect(SERVER_UNREACHABLE_COPY).toBe(
      "We couldn't reach the server. Check your connection and try again.",
    );
    expect(web('lib/request-failure-copy.ts')).toContain(
      '"We couldn\'t reach the server. Check your connection and try again."',
    );
    for (const quoted of [
      `"${created}"`,
      `"${save}"`,
      `"Item saved, but we couldn't update its tags. Check your connection and try again from the item's page."`,
      '"this book was created"',
      '"the sizes were created"',
      '"its public visibility"',
      '"its public details"',
    ]) {
      expect(e.whatChanged).toContain(quoted);
    }
    expect(e.howItAffectsYou).toContain(`"${SERVER_UNREACHABLE_COPY}"`);
    expect(web('components/inventory/add-sized-variants-button.tsx')).toContain(
      "'the sizes were created'",
    );
  });

  it('racks: the question and its buttons are the existing new-rack dialog', () => {
    const e = entry('edit-item-and-set-rack-ask-before-a-new-rack');
    const d = describeNewRackPlacement({ label: '99', quantity: 17, existingLabels: ['17-B'] });
    expect(d.title).toBe('Create new rack 99?');
    expect(web('components/inventory/new-rack-question.ts')).toContain(
      "NEW_RACK_CONFIRM_LABEL = 'Create rack and save'",
    );
    expect(web('components/inventory/placement-confirm-dialog.tsx')).toContain('Use {s} instead');
    expect(web('components/inventory/placement-confirm-dialog.tsx')).toContain('Go back');
    for (const quoted of ['"Create new rack 99?"', '"Use 17-B instead"', '"Go back"', '"Create rack and save"']) {
      expect(e.whatChanged).toContain(quoted);
    }
    expect(web('server/actions/inventory.ts')).toContain('askBeforeNewRack');
    expect(e.howItAffectsYou).toContain('relabelled without the question, since nothing is moved');
    expect(e.howItAffectsYou).toContain('the question names every warehouse the new rack is created in');
    expect(source('../../../../../packages/core/src/inventory/rack-near-match.ts')).toContain(
      'Continuing creates it and moves',
    );
  });

  it('access check: both sentences are the ones the pages and the service show', () => {
    const e = entry('item-page-says-warehouse-access-could-not-be-checked');
    expect(WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE).toBe(
      "We couldn't check your warehouse access. Try again in a moment.",
    );
    expect(ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY).toBe(
      "Your warehouse access couldn't be checked just now, so nothing was changed. Try again.",
    );
    expect(web('lib/auth/page-warehouse.ts')).toContain(
      '"We couldn\'t check your warehouse access. Try again in a moment."',
    );
    expect(source('../../../../../packages/core/src/guards/db-guard-copy.ts')).toContain(
      '"Your warehouse access couldn\'t be checked just now, so nothing was changed. Try again."',
    );
    expect(e.whatChanged).toContain(`"${WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE}"`);
    expect(e.whatChanged).toContain(`"${ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY}"`);
  });

  it('another organization: the refusal is the sentence the server answers', () => {
    expect(PAGE_ORGANIZATION_CHANGED_COPY).toBe(
      'You switched to another organization in another tab or window, so nothing was changed. Switch back, or reload the page.',
    );
    expect(web('lib/page-organization/header.ts')).toContain(
      "'You switched to another organization in another tab or window, so nothing was changed. Switch back, or reload the page.'",
    );
    expect(entry('a-page-left-on-another-organization-refuses-a-save').whatChanged).toContain(
      `"${PAGE_ORGANIZATION_CHANGED_COPY}"`,
    );
  });

  it('adjust stock: the five Return reasons and the Direction name', () => {
    const labels = MANUAL_STOCK_REASONS.filter(
      (r) => r.returnOnly || r.code === 'correction' || r.code === 'other',
    ).map((r) => r.label);
    for (const l of [
      'Returned by a customer',
      'Returned from an event',
      'Returned from a rental',
      'Correction of an earlier entry',
      'Other',
    ]) {
      expect(labels).toContain(l);
      expect(entry('adjust-stock-return-has-its-own-reasons').whatChanged).toContain(`"${l}"`);
    }
    const core = source('../../../../../packages/core/src/inventory/manual-stock-reason.ts');
    expect(core).toContain("label: 'Returned by a customer'");
    expect(core).toContain("label: 'Returned from an event'");
    expect(core).toContain("label: 'Returned from a rental'");
    expect(web('components/inventory/stock-adjust-dialog.tsx')).toContain('aria-label="Direction"');
    expect(entry('adjust-stock-return-has-its-own-reasons').whatChanged).toContain('"Direction"');
  });

  it('portal: the failed-read sentence, and the empty one stays for an empty list', () => {
    const shop = web('components/portal/portal-shop.tsx');
    const failed = "We couldn't load your orders just now. Reload the page to try again.";
    expect(shop).toContain(`title="${failed}"`);
    expect(shop).toContain('title="No orders yet — your history will appear here."');
    const e = entry('portal-your-orders-says-when-it-could-not-load');
    expect(e.whatChanged).toContain(`"${failed}"`);
    expect(e.whatChanged).toContain('"No orders yet"');
  });

  it('side panels and Distribute: the two names and the start that follows the page', () => {
    expect(web('app/(dashboard)/dashboard/bundles/[id]/page.tsx')).toContain(
      '<aside aria-label="Bundle details"',
    );
    expect(web('app/(dashboard)/dashboard/maintenance/[id]/page.tsx')).toContain(
      '<aside aria-label="Request details"',
    );
    const t = entry('side-panels-named-and-distribute-follows-the-kits').whatChanged;
    expect(t).toContain('"Bundle details"');
    expect(t).toContain('"Request details"');
    expect(web('components/bundles/distribute-bundle-modal.tsx')).toContain('preferredWarehouseId');
  });

  it('reopen picking, the count list, the scan limit, Overview and the tour card: the sentences are the ones the code shows', () => {
    const panel = web('components/orders/manager-actions-panel.tsx');
    const reopen =
      'The picked quantities are kept. The assigned picker is released, because that person is no longer in this organization.';
    expect(panel).toContain(`'${reopen}'`);
    expect(entry('reopen-picking-says-when-the-picker-is-released').whatChanged).toContain(`"${reopen}"`);

    const detail = web('components/cycle-counts/cycle-count-detail.tsx');
    expect(detail).toContain('aria-label="Where the adjustments land"');
    expect(detail).toContain("'Staging first, then racks'");
    expect(detail).toContain(": 'Staging'");
    expect(detail).toContain('not shown');
    const lands = entry('post-this-count-lists-each-adjustment').whatChanged;
    for (const q of ['a screen reader names "Where the adjustments land"', '"Staging"', '"Staging first, then racks"', '"and N more adjustments not shown"']) {
      expect(lands).toContain(q);
    }

    const limit =
      "Your organization has reached today's limit for AI shelf scans. Count by hand or try again tomorrow.";
    expect(web('app/api/cycle-counts/[id]/ai-scan/route.ts')).toContain(`"${limit}"`);
    expect(web('app/api/cycle-counts/[id]/ai-scan/route.ts')).toContain('AI_SCANS_PER_ORG_PER_DAY = 200');
    expect(entry('ai-shelf-scans-have-a-daily-limit').whatChanged).toContain(`"${limit}"`);

    const part = 'This part of the overview could not be loaded. Reload the page to try again.';
    expect(web('components/dashboard/widgets/parts.ts')).toContain(`'${part}'`);
    expect(entry('overview-one-failed-read-no-longer-fails-the-page').whatChanged).toContain(`"${part}"`);

    expect(web('styles/liquid-glass/materials.css')).toContain('data-tour-open');
  });

  it('addresses each linked entry to the page it opens, as the page gates it', () => {
    expect(
      release()
        .entries.filter((e) => e.link)
        .map((e) => [e.id, e.link, e.audience]),
    ).toEqual([
      [
        'item-form-says-what-did-not-happen',
        { href: '/dashboard/inventory', label: 'Open Items' },
        { anyPermission: ['items:create', 'items:update'] },
      ],
      [
        'edit-item-and-set-rack-ask-before-a-new-rack',
        { href: '/dashboard/inventory', label: 'Open Items' },
        { anyPermission: ['items:update'] },
      ],
      [
        'adjust-stock-return-has-its-own-reasons',
        { href: '/dashboard/inventory', label: 'Open Items' },
        { anyPermission: ['stock:adjust'] },
      ],
      [
        'portal-your-orders-says-when-it-could-not-load',
        { href: '/dashboard/customers', label: 'Open Customers' },
        { anyPermission: ['customers:manage'], modules: ['b2b_portal'] },
      ],
      [
        'reopen-picking-says-when-the-picker-is-released',
        { href: '/dashboard/orders', label: 'Open Orders' },
        { anyPermission: ['orders:approve'], modules: ['orders'] },
      ],
      [
        'post-this-count-lists-each-adjustment',
        { href: '/dashboard/cycle-counts', label: 'Open Cycle counts' },
        { roles: ['owner', 'admin', 'manager'], anyPermission: ['stock:adjust'], modules: ['cycle_counts'] },
      ],
      [
        'ai-shelf-scans-have-a-daily-limit',
        { href: '/dashboard/cycle-counts', label: 'Open Cycle counts' },
        { anyPermission: ['stock:adjust'], modules: ['ai_shelf_scan'] },
      ],
    ]);
  });
});
