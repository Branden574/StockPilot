import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  audienceIncludes,
  MODULE_REGISTRY,
  PERMISSIONS,
  releaseRegistrySchema,
  type ModuleId,
  type ReleaseViewer,
} from '@stockpilot/core';
import { registryFingerprint, visibleReleases, buildReleaseList, legacyAnnouncementsFor } from './logic';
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
 * Added by release-notes/tonight-1210 (2026-12-10): the What's New for the docket items N42, N59, N60 and N63 (web, published)
 * and N65, N67, N68, N69, N70 and N71 (phone, DRAFT until the next phone update). N41 (the "(Edit item)" movement note, the
 * other half of #986) is a stored note and has no entry. Every sentence the entries quote is pinned to the file that shows it.
 *
 * Re-pinned by release-notes/tonight-1210b (2026-12-10; was: the phone draft held N65, N67 to N71 only, N66 was "NOT in
 * this update and not mentioned", and the web release was directly below the Liquid Glass draft): the draft now also has
 * N66 (#1028), N79 (#1042) and the changed Move stock entry (N78, #1041), so it has eight entries and the test that said
 * N66 is not mentioned says each of the three is; the newer web release (registry.printed-pdf-dates-1210b.test.ts) is
 * published above this web release, so every position moves down by one and the placeholder takes 2026-12-10T06:28:00Z.
 *
 * Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: the N79 entry named Items only and the Move stock entry said a book's boxes keep what a place filled in): the N79 entry now also covers Books (N83, #1054, merged) and the Move stock entry says a book's boxes are emptied (N89, #1055, merged c483ec2a5, so the N89 source pins read its code on main). The review (REVIEW-1058) then changed the Move stock sentence again (a book whose boxes were never picked keeps them), the summary clause, the release title and the publish checklist, and N75 (#1040) got its own phone entry, so the draft now has nine entries.
 *
 * Published by wn/phone-1210-n83-n89 (2026-12-10): the phone update went out at 2026-12-10T10:04:20.967Z (runtime 1.5.0, group a325cf4c, update 01a25f69, built from c483ec2a5), so the phone release is status 'published' at 2026-12-10T10:05:00Z, the Liquid Glass placeholder holds the same minute, and the tests below that said "draft" now say published.
 */
const WEB_ID = 'size-receive-headings-link-removal-and-count-sheet-speed-2026-12';
const PHONE_ID = 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12';
const AT = '2026-12-10T05:03:00Z';
const PHONE_AT = '2026-12-10T10:05:00Z';
const NEWEST_ID = 'printed-pdf-dates-and-count-sheet-parts-2026-12';
const web_ = () => RELEASES.find((r) => r.id === WEB_ID)!;
const phone_ = () => RELEASES.find((r) => r.id === PHONE_ID)!;
const w = (id: string) => web_().entries.find((e) => e.id === id)!;
const p = (id: string) => phone_().entries.find((e) => e.id === id)!;

const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const webSrc = (path: string) => source(`../../${path}`);
const mobileSrc = (path: string) => source(`../../../../mobile/${path}`);
const coreSrc = (path: string) => source(`../../../../../packages/core/src/${path}`);

const text = (r: { summary: string; entries: { whatChanged: string; whyItMatters: string; howItAffectsYou: string; whatToDo: string; title: string }[] }) =>
  [r.summary, ...r.entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo])].join(' ');

const everything: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
const noModule: ReleaseViewer = { ...everything, enabledModules: [] };
const staffNoPermission: ReleaseViewer = { role: 'staff', permissions: [], enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[] };

// Re-pinned by release-notes/tonight-1210c (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the cost history, portal order and count alerts release, and, where pinned, the Liquid Glass placeholder minute 2026-12-10T06:28:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
// Re-pinned by n97-n98-print-and-notice (2026-12-10): the draft release notice-print-and-label-sheet-pages-2026-12 is now RELEASES[1], so every literal RELEASES index and slice from 1 up is one higher, and the draft lists take its id.
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the web release and the phone release: order, status and date', () => {
  it('sit below the Liquid Glass draft: the phone release first, then the two newer web releases and this web release, above the filtered counts draft, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === WEB_ID)).toHaveLength(1);
    expect(RELEASES.filter((r) => r.id === PHONE_ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: RELEASES[1] the cost history release, [2] NEWEST_ID, [3] WEB_ID, [4] PHONE_ID): the phone release is published, directly below the Liquid Glass placeholder.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[1]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: RELEASES[2]): the Grid one-column phone release is published at index 1, directly below the Liquid Glass placeholder, so the PO import review release is at 2, the phone release at 3, the filtered counts phone release at 4 and the releases from index 5 are where they were.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: RELEASES[3]): the Grid one-column phone release is published at index 1, directly below the Liquid Glass placeholder, so the PO import review release is at 2, the phone release at 3, the filtered counts phone release at 4 and the releases from index 5 are where they were.
    // Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
    // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES[48]?.id).toBe(PHONE_ID);
    expect(RELEASES[50]?.id).toBe('cost-history-days-portal-orders-and-count-alerts-2026-12');
    expect(RELEASES[51]?.id).toBe(NEWEST_ID);
    expect(RELEASES[52]?.id).toBe(WEB_ID);
    expect(RELEASES[49]?.id).toBe('phone-filtered-counts-2026-12');
    expect(RELEASES[53]?.id).toBe('filtered-cycle-counts-2026-12');
    expect(web_().revision).toBe(1);
    expect(phone_().revision).toBe(1);
    expect(web_().audience).toBeUndefined();
    expect(phone_().audience).toBeUndefined();
    expect(web_().entries.length).toBeLessThanOrEqual(12);
    expect(phone_().entries.length).toBeLessThanOrEqual(12);
    expect(web_().entries.map((e) => e.id)).toEqual([
      'edit-item-emptied-size-clears-the-size',
      'receive-items-size-run-headings-fit',
      'public-link-removal-counts-what-was-on-the-link',
      'count-sheet-is-made-in-step-with-its-lines',
    ]);
    expect(phone_().entries.map((e) => e.id)).toEqual([
      'phone-touch-id-iphones-are-told-about-touch-id',
      'phone-lock-sheet-use-password-instead-goes-to-sign-in',
      'phone-tour-stays-answered-after-a-restart',
      'phone-unsent-work-lists-only-your-own-changes',
      'phone-grid-size-run-cards-list-their-racks',
      'phone-move-stock-places-in-rows-by-aisle',
      'phone-items-and-books-grid-keep-their-place-at-a-new-text-size',
      'phone-items-heading-and-note-scroll-away-at-the-largest-text-sizes',
      'phone-assign-help-line-says-the-assignee-may-have-turned-alerts-off',
    ]);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('the web release is published on a whole minute in the past, after the filtered cycle counts release, and the Liquid Glass placeholder takes the same minute', () => {
    expect(web_().status).toBe('published');
    expect(web_().publishedAt).toBe(AT);
    expect(Date.parse(AT) % 60_000).toBe(0);
    // #1021 (N63), the last of the four web pull requests, merged at 2026-12-10T01:47:27Z.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse('2026-12-10T01:47:27Z'));
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[6]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[53]!.publishedAt));
    // Re-pinned by release-notes/tonight-1210b (2026-12-10; was: RELEASES[0]!.publishedAt toBe AT, '2026-12-10T05:03:00Z'): the newer web release is dated 2026-12-10T06:28:00Z, so the placeholder takes that minute.
    // Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: toBe('2026-12-10T08:24:00Z')): the phone release is published at 2026-12-10T10:05:00Z, so the placeholder takes that minute.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: toBe(PHONE_AT), '2026-12-10T10:05:00Z'): the PO import review release (N91) is published at 2026-12-10T11:02:00Z, so the placeholder takes that minute.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
  });

  it('the phone release is PUBLISHED at the first whole minute after its update was created, in the past, and sits directly below the PO import review release', () => {
    // Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: the phone release a DRAFT, status 'draft', publishedAt AT, held at the web release minute): the phone update (update id 01a25f69-3867-7c06-bee1-f985ed99b327, group a325cf4c-5bdb-4752-a2e4-b5fc200d1973, built from c483ec2a5) was created at 2026-12-10T10:04:20.967Z.
    expect(phone_().status).toBe('published');
    expect(phone_().publishedAt).toBe(PHONE_AT);
    expect(Date.parse(PHONE_AT) % 60_000).toBe(0);
    expect(Date.parse(PHONE_AT)).toBeGreaterThan(Date.parse('2026-12-10T10:04:20.967Z'));
    expect(Date.parse(PHONE_AT) - Date.parse('2026-12-10T10:04:20.967Z')).toBeLessThan(60_000);
    expect(Date.parse(PHONE_AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[2]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(phone_().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[50]!.publishedAt));
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: the newest published release is the phone release): the PO import review release is the newest published release, and the phone release is the next one.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: the PO import review release as the newest published): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is the newest published release.
    expect(RELEASES.find((r) => r.status === 'published')?.id).toBe('phone-count-done-and-scan-way-back-2026-12');
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: RELEASES[2]): the Grid one-column phone release is published at index 1, directly below the Liquid Glass placeholder, so the PO import review release is at 2, the phone release at 3, the filtered counts phone release at 4 and the releases from index 5 are where they were.
    expect(RELEASES[48]?.id).toBe(PHONE_ID);
  });

  it('the registry says, above the phone release, which update it went out with and which pull requests it holds', () => {
    // Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: the flip written in words above the draft, "change `status: 'draft'` to `status: 'published'`", "set `publishedAt` to the whole minute at or after the update went live" and "Liquid Glass placeholder's `publishedAt`"): the release is published, and the comment records the update and the minute.
    const t = source('registry.ts');
    const at = t.indexOf(`id: '${PHONE_ID}'`);
    const block = t.slice(Math.max(0, at - 3000), at);
    expect(block).toContain('PUBLISHED 2026-12-10T10:05:00Z');
    expect(block).toContain('update group a325cf4c-5bdb-4752-a2e4-b5fc200d1973');
    expect(block).toContain('01a25f69-3867-7c06-bee1-f985ed99b327');
    expect(block).toContain('created 2026-12-10T10:04:20.967Z');
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: 'the Liquid Glass placeholder, which holds the same minute'): the PO import review release (11:02Z) is above this one now, so the comment says the placeholder held the minute then.
    expect(block).toContain('the Liquid Glass placeholder, which held the same minute (the PO import review release of\n  // 11:02Z is above it since)');
    expect(block).toContain('N66');
    expect(block).toContain('N78');
    expect(block).toContain('N79');
    expect(block).toContain('built from c483ec2a5, which\n  // has all of #1028, #1041, #1042, #1054 and #1055');
    expect(phone_().title).toBe('Phone: Touch ID wording, lock sheet, tour, Unsent work, Grid, Move stock, and Items and Books at large text sizes');
  });
});

describe('the phone release is offered to the readers its entries reach, and is in the key /api/version serves', () => {
  // Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: describe 'the phone draft never leaves the server', an assertion that the draft is offered to no reader, in no list, notice or old phone announcement, and not in registryFingerprint): the release is published, so a draft's rule no longer applies; the same four surfaces are checked the other way round for the same three readers (four entries name no audience, so every member is offered the release), and the key /api/version hashes holds it first.
  it('is offered to each of the three readers, in the list, as the newest notice and in the old phone announcements, and is first in the fingerprint', () => {
    for (const viewer of [everything, noModule, staffNoPermission]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).toContain(PHONE_ID);
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: buildReleaseList(RELEASES, viewer, [], null)): the PO import review release is published above this one and reaches a reader with Manage purchase orders and PO imports, so its read comes first; the phone release is then the newest notice for all three.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: only the PO import review release read): the Grid one-column phone release is published above the PO import review release and reaches a reader with items:read, so a reader reads it first too.
      const list = buildReleaseList(RELEASES, viewer, [{ release_id: 'phone-count-done-and-scan-way-back-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T07:23:00Z', read_at: '2026-12-21T07:23:00Z' }, { release_id: 'phone-long-counts-open-quickly-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T07:23:00Z', read_at: '2026-12-21T07:23:00Z' }, { release_id: 'phone-long-lists-and-adjustments-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T07:23:00Z', read_at: '2026-12-21T07:23:00Z' }, { release_id: 'report-pdfs-faster-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T07:23:00Z', read_at: '2026-12-21T07:23:00Z' }, { release_id: 'reports-count-every-row-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T06:46:00Z', read_at: '2026-12-21T06:46:00Z' }, { release_id: 'item-forms-offer-your-charters-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T00:14:00Z', read_at: '2026-12-21T00:14:00Z' }, { release_id: 'phone-reinstall-asks-for-sign-in-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-20T20:52:00Z', read_at: '2026-12-20T20:52:00Z' }, { release_id: 'long-lists-load-more-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-20T18:25:00Z', read_at: '2026-12-20T18:25:00Z' }, { release_id: 'public-order-lists-and-rental-orders-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-19T18:32:00Z', read_at: '2026-12-19T18:32:00Z' }, { release_id: 'purchase-order-received-line-by-line-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-19T18:10:00Z', read_at: '2026-12-19T18:10:00Z' }, { release_id: 'authenticator-changes-are-emailed-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T21:56:00Z', read_at: '2026-12-15T21:56:00Z' }, { release_id: 'tracking-page-return-button-for-older-orders-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T18:33:00Z', read_at: '2026-12-15T18:33:00Z' }, { release_id: 'assign-delivery-list-skips-disabled-members-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T17:56:00Z', read_at: '2026-12-15T17:56:00Z' }, { release_id: 'phone-order-load-error-try-again-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T13:26:00Z', read_at: '2026-12-15T13:26:00Z' }, { release_id: 'phone-receive-every-line-and-scan-notice-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T11:17:00Z', read_at: '2026-12-15T11:17:00Z' }, { release_id: 'purchase-order-lines-and-import-re-parse-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T10:56:00Z', read_at: '2026-12-15T10:56:00Z' }, { release_id: 'phone-order-photos-and-import-review-lines-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T10:15:00Z', read_at: '2026-12-15T10:15:00Z' }, { release_id: 'long-lists-imports-and-the-public-order-form-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T09:49:00Z', read_at: '2026-12-15T09:49:00Z' }, { release_id: 'exports-photos-accounts-counts-and-background-tabs-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T07:44:00Z', read_at: '2026-12-15T07:44:00Z' }, { release_id: 'item-boxes-on-five-screens-search-all-items-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T06:08:00Z', read_at: '2026-12-15T06:08:00Z' }, { release_id: 'authenticator-set-up-list-on-team-page-and-phone-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T02:30:00Z', read_at: '2026-12-15T02:30:00Z' }, { release_id: 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T22:17:00Z', read_at: '2026-12-14T22:17:00Z' }, { release_id: 'authenticator-code-asked-before-any-organization-data-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T19:32:00Z', read_at: '2026-12-14T19:32:00Z' }, { release_id: 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T13:45:00Z', read_at: '2026-12-14T13:45:00Z' }, { release_id: 'joining-from-an-invitation-confirms-an-emailed-code-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T06:39:00Z', read_at: '2026-12-14T06:39:00Z' }, { release_id: 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T04:19:00Z', read_at: '2026-12-14T04:19:00Z' }, { release_id: 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T02:38:00Z', read_at: '2026-12-14T02:38:00Z' }, { release_id: 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-13T19:00:00Z', read_at: '2026-12-13T19:00:00Z' }, { release_id: 'view-permission-and-charter-saves-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-12T03:15:00Z', read_at: '2026-12-12T03:15:00Z' }, { release_id: 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-12T00:00:00Z', read_at: '2026-12-12T00:00:00Z' }, { release_id: 'procedure-video-and-delivery-map-fixes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' }, { release_id: 'items-and-books-preview-photos-follow-the-mouse-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' }, { release_id: 'failed-page-reads-show-in-the-page-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' }, { release_id: 'keyboard-focus-and-upload-boxes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' }, { release_id: 'po-import-picker-and-rack-grid-long-names-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' }, { release_id: 'single-label-prints-at-the-avery-first-label-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' }, { release_id: 'item-page-head-fits-narrow-windows-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' }, { release_id: 'low-stock-alert-switch-works-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' }, { release_id: 'avery-sheet-labels-print-in-the-sheet-positions-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' }, { release_id: 'phone-select-bar-more-at-the-largest-text-sizes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T22:38:00Z', read_at: '2026-12-10T22:38:00Z' }, { release_id: 'notice-print-and-label-sheet-pages-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T21:26:00Z', read_at: '2026-12-10T21:26:00Z' }, { release_id: 'phone-sign-out-ends-this-phone-only-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T21:26:00Z', read_at: '2026-12-10T21:26:00Z' }, { release_id: 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T21:26:00Z', read_at: '2026-12-10T21:26:00Z' }, { release_id: 'notification-switches-stop-in-app-and-push-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T21:26:00Z', read_at: '2026-12-10T21:26:00Z' }, { release_id: 'portal-says-when-access-could-not-be-checked-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T21:26:00Z', read_at: '2026-12-10T21:26:00Z' }, { release_id: 'phone-grid-one-column-at-the-largest-text-sizes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T17:33:00Z', read_at: '2026-12-10T17:33:00Z' }, { release_id: 'po-import-long-descriptions-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T11:03:00Z', read_at: '2026-12-10T11:03:00Z' }], null);
      expect(list.releases.map((r) => r.id)).toContain(PHONE_ID);
      expect(list.latestUnread?.id).toBe(PHONE_ID);
      expect(legacyAnnouncementsFor(RELEASES, viewer, { 'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true }).map((x) => x.id)).toContain(PHONE_ID);
    }
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: the fingerprint starting with the PO import review release): the Grid one-column phone release is published above it, so the fingerprint starts with that release, then the PO import review release, then this one.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: startsWith(PHONE_ID@1:published|)): the fingerprint starts with the PO import review release, then this one, then the filtered counts phone release.
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|authenticator-set-up-list-on-team-page-and-phone-2026-12@1:published|pending-invitations-shown-to-people-who-hold-invite-members-2026-12@1:published|authenticator-code-asked-before-any-organization-data-2026-12@1:published|phone-sign-in-notice-help-desk-view-and-export-files-2026-12@1:published|joining-from-an-invitation-confirms-an-emailed-code-2026-12@1:published|invitation-limits-photo-identification-limit-and-public-link-access-2026-12@1:published|phone-email-status-workspace-removal-and-proof-of-delivery-2026-12@1:published|return-links-signature-photos-schedule-and-warehouse-limits-2026-12@1:published|view-permission-and-charter-saves-2026-12@1:published|phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12@1:published|procedure-video-and-delivery-map-fixes-2026-12@1:published|items-and-books-preview-photos-follow-the-mouse-2026-12@1:published|failed-page-reads-show-in-the-page-2026-12@1:published|keyboard-focus-and-upload-boxes-2026-12@1:published|po-import-picker-and-rack-grid-long-names-2026-12@1:published|single-label-prints-at-the-avery-first-label-2026-12@1:published|item-page-head-fits-narrow-windows-2026-12@1:published|low-stock-alert-switch-works-2026-12@1:published|avery-sheet-labels-print-in-the-sheet-positions-2026-12@1:published|phone-select-bar-more-at-the-largest-text-sizes-2026-12@1:published|notice-print-and-label-sheet-pages-2026-12@1:published|phone-sign-out-ends-this-phone-only-2026-12@1:published|rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12@1:published|notification-switches-stop-in-app-and-push-2026-12@1:published|portal-says-when-access-could-not-be-checked-2026-12@1:published|phone-grid-one-column-at-the-largest-text-sizes-2026-12@1:published|po-import-long-descriptions-2026-12@1:published|${PHONE_ID}@1:published|phone-filtered-counts-2026-12@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== PHONE_ID)));
  });

  it('shows a reader with no module only the entries that name no module, and a reader with no permission the entries that name none', () => {
    const ids = (v: ReleaseViewer) => visibleReleases(RELEASES, v).find((r) => r.id === PHONE_ID)?.entries.map((e) => e.id) ?? [];
    expect(ids(everything)).toEqual(phone_().entries.map((e) => e.id));
    const noAudience = phone_().entries.filter((e) => e.audience === undefined).map((e) => e.id);
    expect(noAudience).toEqual([
      'phone-touch-id-iphones-are-told-about-touch-id',
      'phone-lock-sheet-use-password-instead-goes-to-sign-in',
      'phone-tour-stays-answered-after-a-restart',
      'phone-unsent-work-lists-only-your-own-changes',
    ]);
    expect(ids(staffNoPermission)).toEqual(noAudience);
    expect(ids(noModule)).toEqual(phone_().entries.map((e) => e.id).filter((id) => id !== 'phone-assign-help-line-says-the-assignee-may-have-turned-alerts-off'));
  });
});

  // The filtered counts phone release reached phones with the same update (group a325cf4c) and was published by wn/whats-new-1210d; the N93 phone release is published by wn/phone-n93-published.
// Re-pinned by wn/phone-n93-published (2026-12-10; was: describe 'the filtered counts phone release is published, and the N93 phone draft stays out'): the N93 phone release is published too (update 01a26102-c336-7297-8ebb-d3a14a6c45b2, 2026-12-10T17:32:00Z), so it is offered to the readers its entry reaches (items:read) and is in the fingerprint.
describe('the filtered counts phone release and the N93 phone release are published', () => {
  // Re-pinned by wn/whats-new-1210d (2026-12-10; was: describe 'the older phone drafts stay out', the filtered counts phone release a draft offered to nobody and not in registryFingerprint): it is published at 2026-12-10T10:05:00Z, directly below this release, so it is offered to the readers its entries reach and is in the fingerprint; the draft left is the N93 phone release.
  it('the filtered counts phone release is published and offered, and the N93 phone release is published, offered to a reader with items:read and in the key /api/version serves', () => {
    const FILTERED = 'phone-filtered-counts-2026-12';
    const N93 = 'phone-grid-one-column-at-the-largest-text-sizes-2026-12';
    expect(RELEASES.find((r) => r.id === FILTERED)?.status).toBe('published');
    expect(RELEASES.find((r) => r.id === N93)?.status).toBe('published');
    for (const viewer of [everything, noModule]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).toContain(N93);
      expect(legacyAnnouncementsFor(RELEASES, viewer, { 'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true }).map((x) => x.id)).toContain(N93);
    }
    // The N93 entry names items:read, so a reader with no permission is not offered it.
    expect(visibleReleases(RELEASES, staffNoPermission).map((r) => r.id)).not.toContain(N93);
    // The filtered counts entries name cycle_counts permissions and the Cycle counts module, so only a reader with both is offered it.
    expect(visibleReleases(RELEASES, everything).map((r) => r.id)).toContain(FILTERED);
    expect(registryFingerprint(RELEASES)).toContain(FILTERED);
    expect(registryFingerprint(RELEASES)).toContain(N93);
  });
});

describe('the web release is the newest notice once the newer releases are read', () => {
  it('the web release is the newest notice for an owner once the newer web release is read, and reaches the right readers', () => {
    // Re-pinned by release-notes/tonight-1210b (2026-12-10; was: buildReleaseList(RELEASES, everything, [], null)): the newer web release is the newest notice, so this one is the newest once that one is read.
    const costHistoryRead = { release_id: 'cost-history-days-portal-orders-and-count-alerts-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T08:25:00Z', read_at: '2026-12-10T08:25:00Z' };
    const newestRead = { release_id: NEWEST_ID, revision: 1, dismissed_at: null, opened_at: '2026-12-10T06:29:00Z', read_at: '2026-12-10T06:29:00Z' };
    // Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: [costHistoryRead] and [costHistoryRead, newestRead] only): the phone release is published above them, so its read comes first.
    const poImportRead = { release_id: 'po-import-long-descriptions-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T11:03:00Z', read_at: '2026-12-10T11:03:00Z' };
    const phoneOneColumnRead = { release_id: 'phone-grid-one-column-at-the-largest-text-sizes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T17:33:00Z', read_at: '2026-12-10T17:33:00Z' };
    const wn1211Read0 = { release_id: 'single-label-prints-at-the-avery-first-label-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' };
    const wn1211Read1 = { release_id: 'item-page-head-fits-narrow-windows-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' };
    const wn1211Read2 = { release_id: 'low-stock-alert-switch-works-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' };
    const wn1211Read3 = { release_id: 'avery-sheet-labels-print-in-the-sheet-positions-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' };
    const wn1211bRead0 = { release_id: 'procedure-video-and-delivery-map-fixes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' };
    const wn1211bRead1 = { release_id: 'items-and-books-preview-photos-follow-the-mouse-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' };
    const wn1211bRead2 = { release_id: 'failed-page-reads-show-in-the-page-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' };
    const wn1211bRead3 = { release_id: 'keyboard-focus-and-upload-boxes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' };
    const wn1211bRead4 = { release_id: 'po-import-picker-and-rack-grid-long-names-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' };
    const wn1211cRead = { release_id: 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-12T00:00:00Z', read_at: '2026-12-12T00:00:00Z' };
const wn1212Read = { release_id: 'view-permission-and-charter-saves-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-12T03:15:00Z', read_at: '2026-12-12T03:15:00Z' };
const wn1213Read = { release_id: 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-13T19:00:00Z', read_at: '2026-12-13T19:00:00Z' };
const wn1214Read = { release_id: 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T02:38:00Z', read_at: '2026-12-14T02:38:00Z' };
const wnGateRead = { release_id: 'authenticator-code-asked-before-any-organization-data-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T19:32:00Z', read_at: '2026-12-14T19:32:00Z' };
const wnInvRead = { release_id: 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T22:17:00Z', read_at: '2026-12-14T22:17:00Z' };
const wnSetRead = { release_id: 'authenticator-set-up-list-on-team-page-and-phone-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T02:30:00Z', read_at: '2026-12-15T02:30:00Z' };
const wnPickRead = { release_id: 'item-boxes-on-five-screens-search-all-items-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T06:08:00Z', read_at: '2026-12-15T06:08:00Z' };
const wnExpRead = { release_id: 'exports-photos-accounts-counts-and-background-tabs-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T07:44:00Z', read_at: '2026-12-15T07:44:00Z' };
const wnLongRead = { release_id: 'long-lists-imports-and-the-public-order-form-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T09:49:00Z', read_at: '2026-12-15T09:49:00Z' };
const wnPhoneRead = { release_id: 'phone-order-photos-and-import-review-lines-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T10:15:00Z', read_at: '2026-12-15T10:15:00Z' };
const wnLinesRead = { release_id: 'purchase-order-lines-and-import-re-parse-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T10:56:00Z', read_at: '2026-12-15T10:56:00Z' };
const wnReceiveRead = { release_id: 'phone-receive-every-line-and-scan-notice-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T11:17:00Z', read_at: '2026-12-15T11:17:00Z' };
const wnLoadRead = { release_id: 'phone-order-load-error-try-again-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T13:26:00Z', read_at: '2026-12-15T13:26:00Z' };
const wnAssignRead = { release_id: 'assign-delivery-list-skips-disabled-members-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T17:56:00Z', read_at: '2026-12-15T17:56:00Z' };
const wnReturnRead = { release_id: 'tracking-page-return-button-for-older-orders-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T18:33:00Z', read_at: '2026-12-15T18:33:00Z' };
const wnMailsRead = { release_id: 'authenticator-changes-are-emailed-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T21:56:00Z', read_at: '2026-12-15T21:56:00Z' };
const wnPoStatusRead = { release_id: 'purchase-order-received-line-by-line-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-19T18:10:00Z', read_at: '2026-12-19T18:10:00Z' };
const wnPublicRentalRead = { release_id: 'public-order-lists-and-rental-orders-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-19T18:32:00Z', read_at: '2026-12-19T18:32:00Z' };
const wnLongListsRead = { release_id: 'long-lists-load-more-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-20T18:25:00Z', read_at: '2026-12-20T18:25:00Z' };
const wnLongCountsRead = { release_id: 'phone-long-counts-open-quickly-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T17:22:00Z', read_at: '2026-12-21T17:22:00Z' };
const wnCountDoneRead = { release_id: 'phone-count-done-and-scan-way-back-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T20:59:00Z', read_at: '2026-12-21T20:59:00Z' };
const wnPhoneListsRead = { release_id: 'phone-long-lists-and-adjustments-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T10:51:00Z', read_at: '2026-12-21T10:51:00Z' };
const wnPdfsRead = { release_id: 'report-pdfs-faster-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T07:23:00Z', read_at: '2026-12-21T07:23:00Z' };
const wnReportsRead = { release_id: 'reports-count-every-row-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T06:46:00Z', read_at: '2026-12-21T06:46:00Z' };
const wnItemFormsRead = { release_id: 'item-forms-offer-your-charters-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T00:14:00Z', read_at: '2026-12-21T00:14:00Z' };
const wnPhoneReinstallRead = { release_id: 'phone-reinstall-asks-for-sign-in-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-20T20:52:00Z', read_at: '2026-12-20T20:52:00Z' };
const wn1214dRead = { release_id: 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T13:45:00Z', read_at: '2026-12-14T13:45:00Z' };
const wn1214cRead = { release_id: 'joining-from-an-invitation-confirms-an-emailed-code-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T06:39:00Z', read_at: '2026-12-14T06:39:00Z' };
const wn1214bRead = { release_id: 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T04:19:00Z', read_at: '2026-12-14T04:19:00Z' };
    const selectBarRead = { release_id: 'phone-select-bar-more-at-the-largest-text-sizes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T22:38:00Z', read_at: '2026-12-10T22:38:00Z' };
    const noticePrintRead = { release_id: 'notice-print-and-label-sheet-pages-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T21:26:00Z', read_at: '2026-12-10T21:26:00Z' };
    const phoneSignOutRead = { release_id: 'phone-sign-out-ends-this-phone-only-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T21:26:00Z', read_at: '2026-12-10T21:26:00Z' };
    const rackCountsRead = { release_id: 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T21:26:00Z', read_at: '2026-12-10T21:26:00Z' };
    const notificationSwitchesRead = { release_id: 'notification-switches-stop-in-app-and-push-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T21:26:00Z', read_at: '2026-12-10T21:26:00Z' };
    const portalAccessRead = { release_id: 'portal-says-when-access-could-not-be-checked-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T21:26:00Z', read_at: '2026-12-10T21:26:00Z' };
    const phoneFilteredRead = { release_id: 'phone-filtered-counts-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T11:03:00Z', read_at: '2026-12-10T11:03:00Z' };
    const phoneRead = { release_id: PHONE_ID, revision: 1, dismissed_at: null, opened_at: '2026-12-10T10:06:00Z', read_at: '2026-12-10T10:06:00Z' };
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: [phoneRead, costHistoryRead]): the PO import review release and the filtered counts phone release are published above these, so their reads come first.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so a reader reads it first too.
    expect(buildReleaseList(RELEASES, everything, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneFilteredRead, phoneRead, costHistoryRead], null).latestUnread?.id).toBe(NEWEST_ID);
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so a reader reads it first too.
    expect(buildReleaseList(RELEASES, everything, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneFilteredRead, phoneRead, costHistoryRead, newestRead], null).latestUnread?.id).toBe(WEB_ID);
    const ids = (v: ReleaseViewer) => visibleReleases(RELEASES, v).find((r) => r.id === WEB_ID)?.entries.map((e) => e.id) ?? [];
    expect(ids(everything)).toEqual(web_().entries.map((e) => e.id));
    expect(ids(noModule)).toEqual(['edit-item-emptied-size-clears-the-size']);
    expect(ids(staffNoPermission)).toEqual([]);
  });
});

describe('who is told', () => {
  it('Edit item: whoever may edit an item, the permission the Edit item page checks', () => {
    expect(w('edit-item-emptied-size-clears-the-size').audience).toEqual({ anyPermission: ['items:update'] });
    expect(PERMISSIONS).toContain('items:update');
    expect(webSrc('app/(dashboard)/dashboard/inventory/[id]/edit/page.tsx')).toContain("if (!can(ctx, 'items:update'))");
  });

  it('Receive items: a manager or above with the permission to adjust stock and Receiving on, as canPostReceipt and the page check', () => {
    expect(w('receive-items-size-run-headings-fit').audience).toEqual({
      roles: ['owner', 'admin', 'manager'],
      anyPermission: ['stock:adjust'],
      modules: ['receiving'],
    });
    expect(PERMISSIONS).toContain('stock:adjust');
    const page = webSrc('app/(dashboard)/dashboard/purchase-orders/[id]/page.tsx');
    expect(page).toContain('const canReceive = receivableHere && canPostReceipt(ctx);');
    expect(page).toContain("const canAdjustStock = can(ctx, 'stock:adjust');");
    expect(audienceIncludes(w('receive-items-size-run-headings-fit').audience, { role: 'manager', permissions: ['stock:adjust'], enabledModules: ['receiving'] })).toBe(true);
    expect(audienceIncludes(w('receive-items-size-run-headings-fit').audience, { role: 'staff', permissions: ['stock:adjust'], enabledModules: ['receiving'] })).toBe(false);
    expect(audienceIncludes(w('receive-items-size-run-headings-fit').audience, noModule)).toBe(false);
  });

  it('the public link editor: public_links:manage with Public requests on, as the link page checks', () => {
    expect(w('public-link-removal-counts-what-was-on-the-link').audience).toEqual({ anyPermission: ['public_links:manage'], modules: ['public_requests'] });
    expect(PERMISSIONS).toContain('public_links:manage');
    expect(Object.keys(MODULE_REGISTRY)).toContain('public_requests');
    const page = webSrc('app/(dashboard)/dashboard/settings/public-requests/[linkId]/page.tsx');
    expect(page).toContain("checkModuleAccess('public_requests')");
    expect(page).toContain("if (!can(ctx, 'public_links:manage'))");
  });

  it('the count sheet: whoever can open a count (read or adjust) with Cycle counts on, as the count page checks', () => {
    expect(w('count-sheet-is-made-in-step-with-its-lines').audience).toEqual({ anyPermission: ['cycle_counts:read', 'stock:adjust'], modules: ['cycle_counts'] });
    expect(webSrc('app/(dashboard)/dashboard/cycle-counts/[id]/page.tsx')).toContain("if (!can(ctx, 'cycle_counts:read') && !can(ctx, 'stock:adjust'))");
  });

  it('the phone entries: sign-in, lock, tour and Unsent work reach every member; the Grid, the Grid keeping its place and the Items heading name items:read; Move stock names stock:transfer', () => {
    for (const id of [
      'phone-touch-id-iphones-are-told-about-touch-id',
      'phone-lock-sheet-use-password-instead-goes-to-sign-in',
      'phone-tour-stays-answered-after-a-restart',
      'phone-unsent-work-lists-only-your-own-changes',
    ]) {
      expect(p(id).audience).toBeUndefined();
      expect(p(id).link).toBeUndefined();
    }
    expect(p('phone-grid-size-run-cards-list-their-racks').audience).toEqual({ anyPermission: ['items:read'] });
    expect(p('phone-move-stock-places-in-rows-by-aisle').audience).toEqual({ anyPermission: ['stock:transfer'] });
    expect(p('phone-items-and-books-grid-keep-their-place-at-a-new-text-size').audience).toEqual({ anyPermission: ['items:read'] });
    expect(p('phone-items-heading-and-note-scroll-away-at-the-largest-text-sizes').audience).toEqual({ anyPermission: ['items:read'] });
    expect(PERMISSIONS).toContain('items:read');
    expect(PERMISSIONS).toContain('stock:transfer');
    expect(mobileSrc('app/item/[id].tsx')).toContain("const canTransfer = showWriteCtaForRole(role, permissions, 'stock:transfer');");
  });
});

describe('the web words are pinned to the code', () => {
  it('Edit item: an emptied Size box that held a size sends null, and a category that requires a size says "Enter a size."', () => {
    const form = webSrc('components/inventory/item-form.tsx');
    expect(form).toContain("...(clearsStoredSize(defaults?.variantSize, getValues('variantSize'))");
    expect(form).toContain('? { variantSize: null }');
    expect(form).toContain('const editValues = isEdit');
    expect(coreSrc('sports/required-attributes.ts')).toContain(": 'Enter a size.',");
    expect(w('edit-item-emptied-size-clears-the-size').whatChanged).toContain('"Enter a size." shows under the box');
    expect(w('edit-item-emptied-size-clears-the-size').whyItMatters).toContain('"Item updated."');
    // The number box already cleared its number.
    expect(form).toContain("clearsStoredJerseyNumber(defaults?.jerseyNumber, getValues('jerseyNumber'))");
    expect(w('edit-item-emptied-size-clears-the-size').howItAffectsYou).toContain('Emptying the Jersey number box already cleared the number');
  });

  it('Receive items: the seven headings, an equal share for each figure, a heading that is cut keeps its full text as a tooltip, and a narrow window stacks', () => {
    const grid = webSrc('components/po/size-run-receive-grid.tsx');
    for (const label of ['Size', 'Ordered', 'Already', 'Receiving', 'Accepted', 'Rejected', 'Variance']) {
      expect(grid).toContain(`{ label: '${label}',`);
    }
    expect(w('receive-items-size-run-headings-fit').whatChanged).toContain('(Size, Ordered, Already, Receiving, Accepted, Rejected and Variance)');
    expect(grid).toContain("className={cn('min-w-0 truncate', h.numeric && 'text-right')}");
    expect(grid).toContain('title={h.label}');
    expect(grid).toContain('sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]');
    expect(grid).toContain('Receive all ordered');
    expect(w('receive-items-size-run-headings-fit').whatChanged).toContain('1280 pixels wide or narrower');
  });

  it('the public link editor: the sentence is the editor\'s, and the service counts the rows it deleted', () => {
    const editor = webSrc('components/settings/public-link-editor.tsx');
    expect(editor).toContain('`Removed ${removed} item${removed === 1 ? \'\' : \'s\'}. ${failed} item${');
    expect(editor).toContain('} not removed because of an error. Run it again to finish.`');
    expect(w('public-link-removal-counts-what-was-on-the-link').howItAffectsYou).toContain('"Removed N items. M items were not removed because of an error. Run it again to finish."');
    const service = webSrc('server/services/public-links.ts');
    expect(service).toContain(".select('item_id')");
    expect(service).toContain('async removeEntries(');
    expect(service).toContain('`failed` counts what was left on the link');
  });

  it('the count sheet: a page layout, the three caps, and the footer that says "Page N of M" on every page', () => {
    const sheet = webSrc('lib/pdf/cycle-count.tsx');
    expect(sheet).toContain('layout={({ children, pageNumber, totalPages }) => (');
    expect(sheet).toContain('export const CC_DESCRIPTION_MAX_CHARS = 500;');
    expect(sheet).toContain('export const CC_LOCATION_MAX_CHARS = 300;');
    expect(sheet).toContain('export const CC_SKU_MAX_CHARS = 100;');
    expect(w('count-sheet-is-made-in-step-with-its-lines').whatChanged).toContain('longer than 500 characters, a location longer than 300 or a SKU longer than 100');
    expect(sheet).toContain('Page ');
    expect(sheet).toContain('totalPages');
  });
});

describe('the phone words are pinned to the code', () => {
  it('Touch ID: the lock sentence, the buttons, Settings, and the two Sign in sentences', () => {
    const wording = mobileSrc('src/lib/biometric-wording.ts');
    expect(wording).toContain("return 'Use Touch ID to';");
    expect(wording).toContain("return 'Look at your screen to';");
    expect(wording).toContain("return 'Confirm it’s you to';");
    expect(wording).toContain('`Sign in with your password first, then enable ${biometricName(label) ?? \'biometric unlock\'} in Settings.`');
    expect(wording).toContain('`Enable ${biometricName(label) ?? \'biometric unlock\'} for this account in Settings · Security first.`');
    expect(mobileSrc('src/lib/biometric.ts')).toContain("label = Platform.OS === 'ios' ? 'Touch ID' : 'Fingerprint';");
    const lock = mobileSrc('src/components/biometric-lock-screen.tsx');
    expect(lock).toContain('{lockSentenceLead(cap?.label)} <Em>unlock.</Em>');
    expect(lock).toContain('Unlock with {labelText}');
    expect(mobileSrc('app/(auth)/sign-in.tsx')).toContain('`Sign in with ${bioLabel}`');
    expect(mobileSrc('app/(drawer)/settings.tsx')).toContain('title={`${biometricLabel} unlock`}');
    const e = p('phone-touch-id-iphones-are-told-about-touch-id');
    expect(e.whatChanged).toContain('"Use Touch ID to unlock." with the button "Unlock with Touch ID"');
    expect(e.whatChanged).toContain('"Sign in with Touch ID"');
    expect(e.whatChanged).toContain('"Touch ID unlock"');
    expect(e.whatChanged).toContain('"Sign in with your password first, then enable Touch ID in Settings."');
    expect(e.whatChanged).toContain('"Enable Touch ID for this account in Settings · Security first."');
    expect(e.whyItMatters).toContain('"Look at your screen to unlock."');
    expect(e.howItAffectsYou).toContain('"Confirm it’s you to unlock."');
  });

  it('the lock sheet: the sheet\'s own "Use password instead" takes the screen\'s way out, and a failed check keeps its words', () => {
    const lock = mobileSrc('src/components/biometric-lock-screen.tsx');
    expect(lock).toContain("if (outcome === 'use_password') {");
    expect(lock).toContain('await signOutToFallback();');
    expect(lock).toContain('Use password instead');
    expect(lock).toContain("That didn&apos;t verify. <Em>Try again.</Em>");
    const e = p('phone-lock-sheet-use-password-instead-goes-to-sign-in');
    expect(e.whatChanged).toContain('"Use password instead"');
    expect(e.whyItMatters).toContain('"That didn\'t verify. Try again."');
    expect(mobileSrc('src/lib/biometric.ts')).toContain("'user_fallback'");
  });

  it('the tour: the answer is kept per account on the phone, and the prompt is the tour\'s own', () => {
    expect(mobileSrc('src/lib/onboarding.ts')).toContain('return `stockpilot.tour-seen.${userId}.v1`;');
    const tour = mobileSrc('src/components/onboarding/mobile-tour.tsx');
    expect(tour).toContain('New here? Take a quick tour.');
    expect(tour).toContain('No thanks');
    const e = p('phone-tour-stays-answered-after-a-restart');
    expect(e.whatChanged).toContain('"No thanks"');
    expect(e.whyItMatters).toContain('"New here? Take a quick tour."');
  });

  it('Unsent work: the one line, the empty line, and the count that leads there', () => {
    expect(mobileSrc('src/lib/rejected-work.ts')).toContain("'Changes saved by another account on this phone are waiting for that account.';");
    expect(mobileSrc('src/lib/rejected-work.ts')).toContain('`${counts.held} from another account`');
    const screen = mobileSrc('app/(drawer)/settings/rejected-work.tsx');
    expect(screen).toContain('{HELD_FOR_ANOTHER_ACCOUNT_LINE}');
    expect(screen).toContain('Nothing was left unsent.');
    expect(screen).toContain('await countHeld()');
    const e = p('phone-unsent-work-lists-only-your-own-changes');
    expect(e.whatChanged).toContain('"Changes saved by another account on this phone are waiting for that account."');
    expect(e.whyItMatters).toContain('"Queued by another account"');
    expect(e.howItAffectsYou).toContain('"Nothing was left unsent."');
    expect(e.howItAffectsYou).toContain('"from another account"');
  });

  it('the Grid: size-run cards take the same racks line as the other group cards, and its examples are the line\'s own', () => {
    const grid = mobileSrc('src/lib/grid-location.ts');
    expect(grid).toContain("const prefix = racks === 0 ? '' : racks === 1 ? 'Rack ' : 'Racks ';");
    expect(grid).toContain('const SHOWN = 2;');
    expect(grid).toContain('return more > 0 ? `${text} +${more}` : text;');
    expect(mobileSrc('src/lib/inventory-grouping.ts')).toContain('places');
    expect(mobileSrc('app/(drawer)/(tabs)/inventory.tsx')).toContain('places={row.places}');
    const e = p('phone-grid-size-run-cards-list-their-racks');
    expect(e.whatChanged).toContain('"Racks A3, B1", or "Racks A3, B1 +2" when there are four');
  });

  it('Move stock: one warehouse\'s places (N78), Unplaced first, rows by aisle, Other, Crates, and "+ New rack…" last', () => {
    const rows = mobileSrc('src/lib/location-chip-rows.ts');
    expect(rows).toContain("export const OTHER_ROW_HEADER = 'Other';");
    expect(rows).toContain("export const CRATES_ROW_HEADER = 'Crates';");
    const modal = mobileSrc('src/components/move-stock-modal.tsx');
    expect(modal).toContain('const destChipRows = buildLocationChipRows(destChoices);');
    expect(modal).toContain('"+ New rack…"');
    // N78 (#1041): free-form Move stock narrows to the warehouse of the holding chosen under FROM, and a pick outside it is cleared.
    expect(modal).toContain('scope: source ? moveDestinationScope(source, selected) : { kind: \'none\' },');
    expect(modal).toContain('moveDestinationScope(source, h),');
    // Re-pinned by fix/n89-book-move-from-switch (2026-12-10; was: toContain('if (stale) setToId(\'\');')): N89 also clears a book's chip-filled boxes in the same block.
    expect(modal).toContain('if (stale) {\n                              setToId(\'\');');
    expect(modal).toContain('FROM');
    const form = mobileSrc('src/lib/move-stock-form.ts');
    expect(form).toContain("if (source.mode === 'choice') return { kind: 'all' };");
    expect(form).toContain("case 'warehouse':\n      return destination.warehouseId === scope.warehouseId;");
    // Unplaced is not offered off Staging or Unplaced (SP-053), and only those two.
    expect(mobileSrc('src/components/move-stock-destinations.ts')).toContain("if (opts.fixedPutAway || awaitingPutAway(source)) return [...PLACEMENT_ONLY];");
    const e = p('phone-move-stock-places-in-rows-by-aisle');
    expect(e.whatChanged).toContain('Move stock from an item now offers only the places in the warehouse of the holding chosen under FROM.');
    expect(e.whatChanged).toContain('"+ New rack…" comes last on its own');
    expect(e.whatChanged).toContain('In Move stock, Unplaced is first, with no heading, unless the stock chosen under FROM is in Staging or Unplaced (put-away has no Unplaced).');
    expect(e.whatChanged).toContain('"3" with 3-A and 3-B comes before "28"');
    expect(e.howItAffectsYou).toContain('switches the list to that holding\'s warehouse');
    // A book (N89, #1055): switching FROM un-selects the chip and empties the rack and crate boxes that chip filled in, only while they still equal it; hand-typed boxes are kept.
    expect(e.howItAffectsYou).toContain('is no longer selected');
    // Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: toContain('For a book, the rack and crate boxes keep what that place filled in, so check them before you move.')): N89 empties them.
    expect(e.howItAffectsYou).not.toContain('keep what that place filled in');
    expect(e.howItAffectsYou).toContain('For a book, the rack and crate boxes that the place filled in are emptied too, and Move stock stays off until you pick or type a place in the new warehouse. If you had picked no place, or had typed or changed a box yourself, the boxes are kept, so check them before you move.');
    expect(modal).toContain('const seeded = seedDestinationFromStorage(recorded);');
    expect(modal).toContain('fieldsAfterFromSwitch({ isBook, fields: prev, picked, stale }),');
    expect(form).toContain('export function fieldsAfterFromSwitch(args: {');
    expect(form).toContain('if (!isBook || !stale || !picked) return fields;');
    expect(form).toContain('return destinationMatchesOption(fields, picked) ? { ...EMPTY_DESTINATION_FIELDS } : fields;');
    expect(modal).toContain('const canSubmit = !!fromId && destChosen && qtyValid && !submitting && !destinationsUnreadable;');
    expect(e.howItAffectsYou).toContain('Put-away is unchanged');
    // The sentence that said the places offered are unchanged is gone: N78 changes them.
    expect(text({ summary: '', entries: [e] })).not.toMatch(/so are the places offered|places offered are unchanged/i);
  });

  it('the Grid keeps its place at a new text size (N66): the Grid list is keyed by the text size, the Table is not, and a failed jump goes by the average card height', () => {
    expect(mobileSrc('app/(drawer)/(tabs)/inventory.tsx')).toContain("`list-${gridMode ? `grid-${gridColumns}-${scaleKey}` : 'list'}`");
    expect(mobileSrc('app/(drawer)/(tabs)/books.tsx')).toContain("`list-${gridMode ? `grid-${gridColumns}-${scaleKey}` : 'list'}`");
    const anchor = mobileSrc('src/lib/grid-place-anchor.ts');
    expect(anchor).toContain('const offset = info.averageItemLength * info.index;');
    expect(anchor).toContain('return row !== null && row > 0;');
    const hook = mobileSrc('src/lib/use-keep-grid-place.ts');
    expect(hook).toContain("scrollToIndex({ index: next.row, animated: false, viewPosition: 0 })");
    expect(hook).toContain('enabled: boolean;');
    const e = p('phone-items-and-books-grid-keep-their-place-at-a-new-text-size');
    expect(e.whatChanged).toContain('goes back to the row of cards that was first on screen');
    expect(e.whatChanged).toContain('This includes the last rows of a page.');
    expect(e.whyItMatters).toBe('Before, after a text size change the Grid showed other cards.');
    expect(text({ summary: '', entries: [e] })).not.toMatch(/six to nine|long page/i);
    expect(e.howItAffectsYou).toContain('The Table is unchanged, and so is a Grid at the top of its list.');
  });

  it('Items at the largest text sizes (N79): the heading, the title and the note are the list\'s header; the search, Table and Grid, the filter pill and the tour stay pinned', () => {
    const inv = mobileSrc('app/(drawer)/(tabs)/inventory.tsx');
    expect(inv).toContain('const headScrolls = stackRows;');
    expect(inv).toContain('ListHeaderComponent={headScrolls ? scrollingHead : listHeader}');
    expect(inv).toContain('`INVENTORY · ${datasetRowCount.toLocaleString()} ITEMS`');
    expect(inv).toContain('Items\n            <Em>.</Em>');
    expect(inv).toContain('`Showing the first ${loadedRowCount.toLocaleString()} of ${(serverRowCount ?? loadedRowCount).toLocaleString()} items.');
    expect(inv).toContain('{lg ? null : headScrolls ? null : (');
    expect(inv).toContain('{truncated && !headScrolls ? (');
    expect(inv).toContain('{inventoryTour ? <MobileTour tour={inventoryTour} /> : null}');
    expect(inv).toContain('{loading && !noWorkspace ? (');
    expect(mobileSrc('src/lib/dynamic-type-layout.ts')).toContain('export const ROW_STACK_FONT_SCALE = 1.4;');
    const e = p('phone-items-heading-and-note-scroll-away-at-the-largest-text-sizes');
    expect(e.whatChanged).toContain('"INVENTORY · 1,306 ITEMS"');
    expect(e.whatChanged).toContain('the title "Items."');
    expect(e.whatChanged).toContain('"Showing the first 1,000 of 1,306 items."');
    expect(e.whyItMatters).toContain('Before, at the very largest text size with more than 1,000 items,');
  });

  it('Books at the largest text sizes (N83, #1054): the heading, the title and the note are the list\'s header; the search, Table and Grid and the filter pill stay pinned; Books is a module tab', () => {
    const books = mobileSrc('app/(drawer)/(tabs)/books.tsx');
    expect(books).toContain('const headScrolls = stackRows;');
    expect(books).toContain('const stackRows = shouldStackRow(fontScale);');
    expect(books).toContain('ListHeaderComponent={headScrolls ? scrollingHead : undefined}');
    expect(books).toContain('{headScrolls ? null : (');
    expect(books).toContain('{truncated && !headScrolls ? (');
    expect(books).toContain('`INVENTORY · ${datasetRowCount.toLocaleString()} PLACEMENTS`');
    expect(books).toContain('Book {lg ? \'catalog\' : <Em>catalog.</Em>}');
    expect(books).toContain('`Showing the first ${loadedRowCount.toLocaleString()} of ${(serverRowCount ?? loadedRowCount).toLocaleString()} placements. Search or filter to narrow');
    // With Liquid Glass the heading line is not drawn, and the title and the note are in the scrolling head.
    expect(books).toContain('{lg ? null : (\n          <Eyebrow key={`eyebrow-${scaleKey}`}>');
    expect(books).toContain('{truncated ? <TruncatedNote loadedRowCount={loadedRowCount} serverRowCount={serverRowCount} /> : null}');
    expect(books).toContain('{loading && !noWorkspace ? (\n        <BookListSkeleton count={6} />');
    expect(mobileSrc('src/lib/dynamic-type-layout.ts')).toContain('export const ROW_STACK_FONT_SCALE = 1.4;');
    expect(mobileSrc('src/lib/tab-config.ts')).toContain("{ id: 'books', title: 'Books', settingsLabel: 'Books', gate: { kind: 'module', moduleId: 'books' } },");
    const e = p('phone-items-heading-and-note-scroll-away-at-the-largest-text-sizes');
    expect(e.whatChanged).toContain('"INVENTORY · 1,180 PLACEMENTS"');
    expect(e.whatChanged).toContain('the title "Book catalog."');
    expect(e.whatChanged).toContain('"Showing the first 1,000 of 1,180 placements."');
    expect(e.howItAffectsYou).toContain('the title, "Book catalog", moves with the note and there is no heading line');
    expect(e.howItAffectsYou).toContain('On Books the search field, Table and Grid and the filter pill stay where they are');
    expect(e.whyItMatters).toContain('or more than 1,000 placements on Books');
    expect(e.howItAffectsYou).toContain('Books is a tab only where Books is turned on.');
    // The entry stays one entry, named for both lists, with the Items audience (Books is a tab of the same list screens).
    expect(e.title).toBe('At the largest text sizes, the Items and Books heading, title and note scroll away with the list');
    expect(e.area).toBe('Items and Books');
    expect(e.audience).toEqual({ anyPermission: ['items:read'] });
    expect(phone_().summary).toContain('Items and Books headings and notes scroll away at the largest sizes');
    expect(phone_().entries).toHaveLength(9);
  });
});

describe('N75 (#1040): the help line under Counter and Assign to', () => {
  const E = 'phone-assign-help-line-says-the-assignee-may-have-turned-alerts-off';
  const LINE = 'The assignee is notified to start the count, unless they turned off cycle count notifications.';
  it('both phone screens show the words the entry quotes, only the Counter row for someone else, and the old words are gone from the entry\'s present tense', () => {
    expect(mobileSrc('app/cycle-count/new.tsx')).toContain(LINE);
    expect(mobileSrc('app/cycle-count/new.tsx')).toContain('{value !== null && value !== COUNTER_NONE ? (');
    expect(mobileSrc('src/components/exception-recount-sheet.tsx')).toContain(LINE);
    expect(mobileSrc('src/components/exception-recount-sheet.tsx')).toContain('ASSIGN TO (OPTIONAL)');
    expect(mobileSrc('app/cycle-count/new.tsx')).not.toContain('gets a notification to start the count');
    expect(mobileSrc('src/components/exception-recount-sheet.tsx')).not.toContain('gets a notification to start the count');
    const e = p(E);
    expect(e.whatChanged).toContain(`"${LINE}"`);
    expect(e.whyItMatters).toContain('"The assignee gets a notification to start the count."');
    expect(e.whatChanged.startsWith('In the iPhone app')).toBe(true);
  });

  it('is told to who can reach either screen: a manager or above with Cycle counts on and cycle_counts:assign, as the Counter entry and the code say', () => {
    expect(p(E).audience).toEqual({ roles: ['owner', 'admin', 'manager'], anyPermission: ['cycle_counts:assign'], modules: ['cycle_counts'] });
    expect(RELEASES.flatMap((r) => r.entries).find((x) => x.id === 'phone-new-count-counter-and-large-text')?.audience).toEqual(p(E).audience);
    // New count draws the Counter only for someone who may start a count; the Recount sheet opens only when the server says canRecount.
    expect(mobileSrc('app/cycle-count/new.tsx')).toContain('{managerOnly ? null : (\n          <CounterPicker');
    expect(mobileSrc('app/cycle-count/new.tsx')).toContain('const managerOnly = countStartManagerOnly({ role, permissions });');
    const rule = coreSrc('warehouse/exception-recount.ts');
    expect(rule).toContain("return isManagerOrAbove(input.role) && can(ctx, 'cycle_counts:assign') && can(ctx, 'stock:adjust');");
    expect(rule).toContain('if (!input.role || !input.cycleCountsEnabled) return false;');
    expect(webSrc('server/services/verification.ts')).toContain('canRecount: block === null,');
    expect(webSrc('server/services/lib/count-start-preflight.ts')).toContain('assertCountStartFloors(ctx);');
    expect(PERMISSIONS).toContain('cycle_counts:assign');
    const ok = { role: 'manager' as const, permissions: ['cycle_counts:assign'] as never, enabledModules: ['cycle_counts'] as ModuleId[] };
    expect(audienceIncludes(p(E).audience, ok)).toBe(true);
    expect(audienceIncludes(p(E).audience, { ...ok, role: 'staff' })).toBe(false);
    expect(audienceIncludes(p(E).audience, { ...ok, enabledModules: [] })).toBe(false);
    expect(audienceIncludes(p(E).audience, { ...ok, permissions: [] })).toBe(false);
  });
});

describe('the wording rules', () => {
  const banned = /\bbook(ed)? (on hand|quantity)|\bbook quantity|workspace|[\u{1F300}-\u{1FAFF}]/u;

  it('no emoji, no "workspace", and never "book" for a recorded quantity', () => {
    expect(text(web_())).not.toMatch(banned);
    expect(text(phone_())).not.toMatch(banned);
  });

  it('every phone entry says it is the iPhone app, and the Grid keeping its place (N66) and the Items heading scrolling away (N79) are in the update', () => {
    // Re-pinned by release-notes/tonight-1210b (2026-12-10; was: none of the entries mentions the Grid keeping its place or scrolling, N66 not being in this update): N66 and N79 are in this update now.
    for (const e of phone_().entries) {
      expect(e.whatChanged.startsWith('In the iPhone app')).toBe(true);
    }
    expect(text(phone_())).toMatch(/keep their place/i);
    expect(text(phone_())).toMatch(/scroll away/i);
    expect(phone_().entries).toHaveLength(9);
    expect(phone_().summary.startsWith('In the iPhone app')).toBe(true);
  });

  it('every entry has plain sentences, and the web ones say nothing about the phone', () => {
    for (const e of [...web_().entries, ...phone_().entries]) {
      for (const field of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) {
        expect(field.trim().length).toBeGreaterThan(0);
      }
    }
    expect(text(web_())).not.toMatch(/iPhone|phone app/);
  });
});
