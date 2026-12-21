import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MODULE_REGISTRY, PERMISSIONS, type ModuleId, type ReleaseViewer } from '@stockpilot/core';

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
// Re-pinned by release-notes/web-drafts-1208 (2026-12-08; was: every pinned position two places higher, the lists of newer releases without the two new ones, and the Liquid Glass placeholder minute 2026-12-08T05:19:00Z): the sign-in, search and reports release and the buttons, tiles, time zones and keyboard release are published at the top, below the Liquid Glass draft, so every position below them moves down by two, every list of newer releases takes both, and the placeholder takes 2026-12-08T19:39:00Z.

/**
 * fix/dates-in-org-and-utc (no migration, web and phone), told in the dates
 * fixes draft. Its own file so the release tests that other open branches edit
 * (registry.test.ts) change only where this draft moves the others.
 *
 * fix/overdue-by-org-day (no migration, web and phone) adds its lines to the
 * same draft: a purchase order is overdue, and a delivery late, only after
 * its expected date has passed in the organization's zone.
 *
 * Held as a DRAFT until the web deploy was live (#335 from 06:05Z, in
 * 7cbf73b4's build 7851fcefca49 and in 78fd7fb5eea3; #338 in f6e8be37b217)
 * and the over-the-air update with the phone part (OTA group e3111729, iOS
 * update 01a1111c) had launched on phones (1 launch, 0 failed, read
 * 2026-10-06 12:34Z).
 * docs/whats-new-dates-link-submit publishes it, between the public link and
 * PO-2 releases published with it. Each entry is told to whoever can open
 * the screen it is about.
 */
const ID = 'dates-fixes-2026-10';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;
const REPO = resolve(__dirname, '../../../../..');
const source = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');

// Re-pinned by docs/whats-new-dates-link-submit (2026-10-06; was: "the dates
// fixes release is held as a draft").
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
describe('the dates fixes release is published', () => {
  const everyone: ReleaseViewer = {
    role: 'owner',
    permissions: [...PERMISSIONS],
    enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
  };
  const member: ReleaseViewer = { role: 'viewer', permissions: [], enabledModules: [] };

  // Re-pinned by docs/whats-new-dates-link-submit (2026-10-06; was: "is a
  // draft, so no feed carries it, and preparing it changes nothing a client
  // can observe": a draft, in no feed, no legacy list and no fingerprint).
  it('is published after the web deploys and the phone update, so every feed carries it, and it is the notice for every member the public link release does not reach', () => {
    expect(release()).toBeDefined();
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    for (const viewer of [everyone, member]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).toContain(ID);
    }
    expect(buildReleaseList(RELEASES, everyone, [], null).releases.map((r) => r.id)).toContain(ID);
    // The public link release, published a minute later, is the notice for
    // whoever manages public links; every other member is told this one
    // first, since its digest line reaches every member.
    // Re-pinned by docs/whats-new-returns-exchange (2026-10-11; was:
    // public-link-sent-request-2026-10): returns RX-2's release is published
    // later still, and an owner with every module is told it first. Claim
    // kept: a member the public link release does not reach is told this one.
    // Re-pinned by docs/whats-new-returns-requester (2026-10-12; was:
    // returns-exchange-2026-10): returns RX-3's release is published later
    // still, and an owner with every module is told it first. Claim kept: a
    // member the public link release does not reach is told this one.
    // Re-pinned by docs/whats-new-returns-close-rest (2026-10-12; was:
    // returns-requester-exchange-2026-10): returns RX-4's release is
    // published later still, and an owner with every module is told it
    // first. Claim kept: a member the public link release does not reach is
    // told this one (RX-4's reaches no member without a permission).
    // Re-pinned by docs/whats-new-return-history-hand-over (2026-10-12; was:
    // returns-close-rest-2026-10): the return history hand-over release is
    // published later still, and an owner with every module is told it
    // first. Claim kept: a member the public link release does not reach is
    // told this one (the hand-over release reaches no member without a
    // returns permission).
    // Re-pinned by the What's New publish of ungroup-2026-10 and
    // group-selected-2026-10 (2026-10-12): was returns-history-hand-over-2026-10
    // for the owner, and ID for a member with no permission. Group selected's
    // release is published later still and reaches every member (its list
    // entries have no audience; Ungroup's reaches no member without
    // items:update or items:create), so both are told it first. Claim kept:
    // a member the public link release does not reach is told this one once
    // the newer releases that reach them are read.
    // Re-pinned by docs/whats-new-ungroup-follow-ups (2026-10-12): the Ungroup follow-ups release is published at the top and reaches this reader, so it is read or seen here too and the order this test checks holds.
    // Re-pinned by docs/whats-new-pages-keep-groups-whole (2026-10-12; was: ungroup-follow-ups-2026-10): the pages-keep-groups-whole release is published after it, at the top, and reaches this reader (items:read); it reaches no member without items:read, so the member's notices below are unchanged.
    // Re-pinned by docs/whats-new-redesign-2026-10 (2026-10-20; was: pages-keep-groups-whole-2026-10 for the owner,
    // group-selected-2026-10 for the member, and the member's reads and seen sets below without the redesign
    // releases): the three redesign releases are published at the top and reach every member, so both are told
    // redesign-2026-10 first; the parked ai-search-finds-every-item release (#367) reaches the owner only. Once the
    // three are read, the member is told Group selected's, then this one, as before. Claim kept: a member the
    // public link release does not reach is told this one once the newer releases that reach them are read.
    // Re-pinned by docs/whats-new-2026-10-25 (2026-10-25; was: redesign-2026-10 for both with nothing read, and the
    // member's reads and seen sets below without the newest release): the unsubscribe-rack-question-fixes release
    // is published at the top and reaches every member, so both are told it first, and the member reads or sees it
    // with the three redesign releases. Claim kept: a member the public link release does not reach is told this one
    // once the newer releases that reach them are read.
    // Re-pinned by docs/whats-new-2026-10-26 (2026-10-26; was: unsubscribe-rack-question-fixes-2026-10 for both
    // with nothing read, the reads and seen sets below without the release at the top, and the newest release's
    // read alone before redesign-2026-10): the ended-session-group-page-fixes release is published at the top and
    // reaches every member, so both are told it first, the unsubscribe-rack-question-fixes release once it is
    // read, and the member reads or sees it with the newer releases. Claim kept: a member the public link release
    // does not reach is told this one once the newer releases that reach them are read.
    // Re-pinned by docs/whats-new-2026-10-30 (2026-10-30; was: ended-session-group-page-fixes-2026-10 for both
    // with nothing read, the reads and seen sets below without the release at the top, and the reads before
    // unsubscribe-rack-question-fixes-2026-10 and redesign-2026-10 without it): the
    // manage-order-items-and-app-fixes release is published at the top and reaches every member, so both are told
    // it first, the ended-session-group-page-fixes release once it is read, and the member reads or sees it with
    // the newer releases. Claim kept: a member the public link release does not reach is told this one once the
    // newer releases that reach them are read.
    // Re-pinned by docs/whats-new-small-fixes-8 (2026-10-31; was: manage-order-items-and-app-fixes-2026-10 for both
    // with nothing read, the reads and seen sets below without the release at the top, and the reads before
    // ended-session-group-page-fixes-2026-10, unsubscribe-rack-question-fixes-2026-10 and redesign-2026-10 without
    // it): the small-fixes-8 release is published at the top and reaches every member, so both are told it first,
    // the manage-order-items-and-app-fixes release once it is read, and the member reads or sees it with the newer
    // releases. Claim kept: a member the public link release does not reach is told this one once the newer
    // releases that reach them are read.
    // Re-pinned by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: small-fixes-8-2026-10 for
    // both with nothing read, and the reads below without the release at the top): the export fixes release is
    // published at the top and reaches whoever can export, so the owner is told it first and the small-fixes-8
    // release once it is read; the member cannot export and is told the small-fixes-8 release first, as before. Its
    // read sits first in redesignRead (a read of a release the member is not told changes nothing), so every slice
    // below takes one more. Claim kept: a member the public link release does not reach is told this one once the
    // newer releases that reach them are read.
    // Re-pinned by docs/whats-new-2026-11-02b (2026-11-02; was: export-fixes-2026-10 for the owner and
    // small-fixes-8-2026-10 for the member with nothing read, and the reads and seen sets below without the release
    // at the top): the lists-delivery-sites-and-fixes release is published at the top of the published releases and
    // reaches every member, so both read it first and are then told what they were told before. Its read sits first
    // in redesignRead, so every slice below takes one more, and the member's seen sets below include it. Claim kept:
    // a member the public link release does not reach is told this one once the newer releases that reach them are
    // read.
    // Re-pinned by docs/whats-new-s43a-2026-11 (2026-11-02; was: the lists-delivery-sites-and-fixes release's read
    // alone before export-fixes-2026-10 and small-fixes-8-2026-10, the reads and seen sets below without the two
    // releases above it, and every slice below two shorter): the authenticator code release (every member) and the
    // integration retries release (whoever manages integrations with the Integrations module on: the owner here)
    // are published later, directly below the B44 phone update draft. Both are read first and are then told what
    // they were told before. Their reads sit first in redesignRead (a read of a release a reader is not told changes
    // nothing), so every slice below takes two more, and the member's seen sets below include them. Claim kept: a
    // member the public link release does not reach is told this one once the newer releases that reach them are
    // read.
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: export-fixes-2026-10 for the owner and
    // small-fixes-8-2026-10 for the member once the three newer releases are read, the reads and seen sets below
    // without the update-ready-and-fixes release, and every slice below from 4 on one shorter): the
    // update-ready-and-fixes release, which folds in the B44 phone update draft, is published directly below the
    // lists-delivery-sites-and-fixes release and reaches every member, so once the three newer releases are read both
    // are told it, and once it is read too they are told what they were told before. Its read sits fourth in
    // redesignRead, so every slice below that reaches past it takes one more, and the member's seen sets below
    // include it. Claim kept: a member the public link release does not reach is told this one once the newer
    // releases that reach them are read.
    const newerReads = [
      // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without them): the Export items, phone update, clearer web messages and QW1 releases are published later, at the top.
      // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: without it): the S2 release is published later, at the top, and reaches an owner, so it is read or seen with the newer releases.
      // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: without it): the count sheet release is published later, at the top, and reaches an owner with every permission and module, so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
      // Re-pinned by feat/order-add-all (2026-11-10; was: without it): the Add all release is published later, at the top, and reaches whoever may place orders where Orders is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: without it): the returns request and names release is published later, at the top, and reaches returns readers and requesters where Returns is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member (its Appearance entry has no audience), so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches owners and admins, managers for its location and category entries, and whoever manages the schedule or suppliers with those modules on, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: without it): the phone large text release is published later, at the top, and reaches every member (its one entry has no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: without it): the upload checks release is published later, at the top, and reaches every member (its first entry has no audience), so it is read, seen or listed with the newer releases.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the list takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: without it): the bundle component search release is published at the top, below the Liquid Glass draft, so the list takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-count-notes-and-maintenance (2026-12-02; was: without it): the count notes and maintenance release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: without them): the PO import review release is published at the top and the filtered counts phone release directly below the phone release, so a list of newer releases takes both.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: the list without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is the newest of the releases listed here.
      // Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
      // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
      // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
      // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
      // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
      // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
      'phone-count-done-and-scan-way-back-2026-12',
      'phone-long-counts-open-quickly-2026-12',
      'phone-long-lists-and-adjustments-2026-12',
      'report-pdfs-faster-2026-12',
      'reports-count-every-row-2026-12',
      'item-forms-offer-your-charters-2026-12',
      'phone-reinstall-asks-for-sign-in-2026-12',
      'long-lists-load-more-2026-12',
      'public-order-lists-and-rental-orders-2026-12',
      'purchase-order-received-line-by-line-2026-12',
      'authenticator-changes-are-emailed-2026-12',
      'tracking-page-return-button-for-older-orders-2026-12',
      'assign-delivery-list-skips-disabled-members-2026-12',
      'phone-order-load-error-try-again-2026-12',
      'phone-receive-every-line-and-scan-notice-2026-12',
      'purchase-order-lines-and-import-re-parse-2026-12',
      'phone-order-photos-and-import-review-lines-2026-12',
      'long-lists-imports-and-the-public-order-form-2026-12',
      'exports-photos-accounts-counts-and-background-tabs-2026-12',
      'item-boxes-on-five-screens-search-all-items-2026-12',
      'authenticator-set-up-list-on-team-page-and-phone-2026-12',
      'pending-invitations-shown-to-people-who-hold-invite-members-2026-12',
      'authenticator-code-asked-before-any-organization-data-2026-12',
      'phone-sign-in-notice-help-desk-view-and-export-files-2026-12',
      'joining-from-an-invitation-confirms-an-emailed-code-2026-12',
      'invitation-limits-photo-identification-limit-and-public-link-access-2026-12',
      'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12',
      'return-links-signature-photos-schedule-and-warehouse-limits-2026-12',
      'view-permission-and-charter-saves-2026-12',
      'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12',
      'procedure-video-and-delivery-map-fixes-2026-12',
      'items-and-books-preview-photos-follow-the-mouse-2026-12',
      'failed-page-reads-show-in-the-page-2026-12',
      'keyboard-focus-and-upload-boxes-2026-12',
      'po-import-picker-and-rack-grid-long-names-2026-12',
      'single-label-prints-at-the-avery-first-label-2026-12',
      'item-page-head-fits-narrow-windows-2026-12',
      'low-stock-alert-switch-works-2026-12',
      'avery-sheet-labels-print-in-the-sheet-positions-2026-12',
      'phone-select-bar-more-at-the-largest-text-sizes-2026-12',
      'notice-print-and-label-sheet-pages-2026-12',
      'phone-sign-out-ends-this-phone-only-2026-12',
      'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12',
      'notification-switches-stop-in-app-and-push-2026-12',
      'portal-says-when-access-could-not-be-checked-2026-12',
      'phone-grid-one-column-at-the-largest-text-sizes-2026-12',
      'po-import-long-descriptions-2026-12',
      'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12',
      'phone-filtered-counts-2026-12',
      'cost-history-days-portal-orders-and-count-alerts-2026-12',
      'printed-pdf-dates-and-count-sheet-parts-2026-12',
      'size-receive-headings-link-removal-and-count-sheet-speed-2026-12',
      'filtered-cycle-counts-2026-12',
      'rack-grid-2026-12',
      'phone-1-5-0-grid-racks-and-offline-order-2026-12',
      'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12',
      'sports-size-fields-and-stale-tab-downloads-2026-12',
      'items-sites-returns-and-plain-messages-2026-12',
      'phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12',
      'database-changes-and-afternoon-fixes-2026-12',
      'sign-in-search-and-reports-2026-12',
      'buttons-tiles-time-zones-and-keyboard-2026-12',
      'plain-refusals-and-warehouse-access-check-2026-12',
      'security-settings-messages-and-page-rules-2026-12',
      'messages-organization-and-permission-rules-2026-12',
      'menus-and-messages-follow-access-2026-12',
      'settings-ask-first-and-plainer-words-2026-12',
      'team-removal-and-resend-2026-12',
      'clearer-confirmations-and-messages-2026-12',
      'cycle-count-access-2026-12',
      'phone-delete-account-and-ipad-cards-2026-12',
      'email-change-own-record-2026-12',
      'ai-assistant-chat-on-screen-2026-11',
      'web-list-limits-2026-12',
      'web-small-fixes-b158-2026-12',
      'picking-permissions-and-messages-2026-12',
      'phone-tour-and-sign-out-2026-12',
      'phone-workspace-and-sign-in-2026-12',
      'phone-rack-choice-2026-12',
      'picking-racks-shown-first-2026-12',
      'picking-rack-choice-2026-12',
      'phone-workspaces-and-unsent-work-2026-12',
      'purchase-order-access-2026-12', 'phone-sync-label-2026-12',
      'clearer-refusals-and-audit-details-2026-12',
      'admin-screens-follow-permissions-2026-12',
      'picture-upload-limits-2026-12',
      'api-key-paused-by-stockpilot-2026-12',
      'phone-lists-text-size-2026-12',
      'clearer-error-messages-2026-12',
      'count-screen-large-text-2026-12',
      'sign-in-alert-network-mark-2026-12',
      'count-notes-and-maintenance-2026-12',
      // Re-pinned by docs/whats-new-crate-on-rack-and-assistant (2026-12-01; was: without it): the rack and crate release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      'crate-on-rack-and-assistant-2026-12',
      // Re-pinned by docs/whats-new-stock-guards (2026-12-01; was: without it): the stock entry guards release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      'stock-entry-guards-2026-12',
      'maintenance-photos-link-2026-12',
      'po-import-keeps-number-2026-11',
      'bundle-component-search-2026-11',
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: without it): the phone item photos release is published at the top, below the Liquid Glass draft, so the list takes it too.
      'phone-item-photos-2026-11',
      'upload-messages-2026-11',
      'policy-sign-off-phone-2026-11',
      'policy-sign-off-2026-11',
      'vendor-risk-reviews-2026-11',
      'upload-checks-2026-11',
      'recovery-code-signs-out-other-devices-2026-11',
      'phone-large-text-2026-11',
      'sign-in-alerts-2026-11',
      'blocked-activity-current-password-and-set-up-code-2026-11',
      'blocked-activity-2026-11',
      'phone-authenticator-set-up-2026-11',
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      'count-start-access-check-2026-11',
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      'export-receipt-access-fixes-2026-11',
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: without it): the receiving release is published later, at the top, and reaches whoever can open a purchase order where Receiving is on (owners, admins, managers, staff and viewers by default), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      'receiving-shown-to-managers-2026-11',
      'low-critical-pages-and-list-value-2026-11',
      'emptied-fields-and-schedule-completion-2026-11',
      'connection-and-schedule-messages-2026-11',
      'delete-account-confirm-2026-11',
      'authenticator-set-up-first-2026-11',
      'api-key-audit-2026-11',
      'invitation-audit-2026-11',
      'navigation-keeps-choices-2026-11',
      'settings-not-loaded-2026-11',
      'module-check-try-again-2026-11',
      'count-read-rule-2026-11',
      'email-change-expired-2026-11',
      'phone-screens-by-access-2026-11',
      'order-request-alerts-follow-approve-2026-11',
      'phone-authenticator-code-2026-11',
      'phone-access-check-retry-2026-11',
      'emailed-links-name-their-account-2026-11',
      'cycle-count-already-released-2026-11',
      'ai-assistant-plain-words-2026-11',
      'changes-that-did-not-happen-2026-11',
      'phone-appearance-returns-2026-11',
      'returns-request-email-names-2026-11',
      'order-add-all-2026-11',
      'count-sheet-long-names-2026-11',
      'approver-controls-own-warehouses-2026-11',
      'export-items-permission-2026-11',
      'mobile-app-fixes-2026-11-02',
      'clearer-web-messages-2026-11',
      'invites-calendar-record-pages-2026-11',
      'web-fixes-2026-11-02',
      'archived-charters-2026-11',
      'authenticator-code-requests-2026-11',
      'integration-retries-2026-11',
    ].map((id) => ({
      release_id: id,
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: revision 1): the API key audit release is re-announced as revision 2, so a read of it is recorded at revision 2.
      // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: id === 'api-key-audit-2026-11' ? 2 : 1): the emptied fields and schedule completion release is re-announced as revision 2, so a read of it is recorded at revision 2.
      revision: id === 'api-key-audit-2026-11' || id === 'emptied-fields-and-schedule-completion-2026-11' ? 2 : 1,
      dismissed_at: null,
      opened_at: '2026-11-02T15:50:00Z',
      read_at: '2026-11-02T15:50:00Z',
    }));
    const listsRead = {
      release_id: 'lists-delivery-sites-and-fixes-2026-11',
      revision: 1,
      dismissed_at: null,
      opened_at: '2026-11-02T06:10:00Z',
      read_at: '2026-11-02T06:10:00Z',
    };
    const updateReadyRead = {
      release_id: 'update-ready-and-fixes-2026-11',
      revision: 1,
      dismissed_at: null,
      opened_at: '2026-11-02T17:40:00Z',
      read_at: '2026-11-02T17:40:00Z',
    };
    expect(
      buildReleaseList(RELEASES, everyone, [...newerReads, listsRead], null).latestUnread?.id,
    ).toBe('update-ready-and-fixes-2026-11');
    expect(
      buildReleaseList(RELEASES, member, [...newerReads, listsRead], null).latestUnread?.id,
    ).toBe('update-ready-and-fixes-2026-11');
    expect(
      buildReleaseList(RELEASES, everyone, [...newerReads, listsRead, updateReadyRead], null)
        .latestUnread?.id,
    ).toBe('export-fixes-2026-10');
    expect(
      buildReleaseList(RELEASES, member, [...newerReads, listsRead, updateReadyRead], null)
        .latestUnread?.id,
    ).toBe('small-fixes-8-2026-10');
    // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: the reads from the authenticator code release): the web fixes and archived charters releases are published later, at the top, and reach an owner, so their reads sit first and every slice below takes two more.
    const redesignRead = [
      // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without them): the Export items, phone update, clearer web messages and QW1 releases are published later, at the top.
      // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: without it): the S2 release is published later, at the top, and reaches an owner, so it is read or seen with the newer releases.
      // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: without it): the count sheet release is published later, at the top, and reaches an owner with every permission and module, so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
      // Re-pinned by feat/order-add-all (2026-11-10; was: without it): the Add all release is published later, at the top, and reaches whoever may place orders where Orders is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: without it): the returns request and names release is published later, at the top, and reaches returns readers and requesters where Returns is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member (its Appearance entry has no audience), so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches owners and admins, managers for its location and category entries, and whoever manages the schedule or suppliers with those modules on, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: without it): the phone large text release is published later, at the top, and reaches every member (its one entry has no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: without it): the upload checks release is published later, at the top, and reaches every member (its first entry has no audience), so it is read, seen or listed with the newer releases.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the list takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: without it): the bundle component search release is published at the top, below the Liquid Glass draft, so the list takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-count-notes-and-maintenance (2026-12-02; was: without it): the count notes and maintenance release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: without them): the PO import review release is published at the top and the filtered counts phone release directly below the phone release, so a list of newer releases takes both.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: the list without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is the newest of the releases listed here.
      'phone-count-done-and-scan-way-back-2026-12',
      'phone-long-counts-open-quickly-2026-12',
      'phone-long-lists-and-adjustments-2026-12',
      'report-pdfs-faster-2026-12',
      'reports-count-every-row-2026-12',
      'item-forms-offer-your-charters-2026-12',
      'phone-reinstall-asks-for-sign-in-2026-12',
      'long-lists-load-more-2026-12',
      'public-order-lists-and-rental-orders-2026-12',
      'purchase-order-received-line-by-line-2026-12',
      'authenticator-changes-are-emailed-2026-12',
      'tracking-page-return-button-for-older-orders-2026-12',
      'assign-delivery-list-skips-disabled-members-2026-12',
      'phone-order-load-error-try-again-2026-12',
      'phone-receive-every-line-and-scan-notice-2026-12',
      'purchase-order-lines-and-import-re-parse-2026-12',
      'phone-order-photos-and-import-review-lines-2026-12',
      'long-lists-imports-and-the-public-order-form-2026-12',
      'exports-photos-accounts-counts-and-background-tabs-2026-12',
      'item-boxes-on-five-screens-search-all-items-2026-12',
      'authenticator-set-up-list-on-team-page-and-phone-2026-12',
      'pending-invitations-shown-to-people-who-hold-invite-members-2026-12',
      'authenticator-code-asked-before-any-organization-data-2026-12',
      'phone-sign-in-notice-help-desk-view-and-export-files-2026-12',
      'joining-from-an-invitation-confirms-an-emailed-code-2026-12',
      'invitation-limits-photo-identification-limit-and-public-link-access-2026-12',
      'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12',
      'return-links-signature-photos-schedule-and-warehouse-limits-2026-12',
      'view-permission-and-charter-saves-2026-12',
      'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12',
      'procedure-video-and-delivery-map-fixes-2026-12',
      'items-and-books-preview-photos-follow-the-mouse-2026-12',
      'failed-page-reads-show-in-the-page-2026-12',
      'keyboard-focus-and-upload-boxes-2026-12',
      'po-import-picker-and-rack-grid-long-names-2026-12',
      'single-label-prints-at-the-avery-first-label-2026-12',
      'item-page-head-fits-narrow-windows-2026-12',
      'low-stock-alert-switch-works-2026-12',
      'avery-sheet-labels-print-in-the-sheet-positions-2026-12',
      'phone-select-bar-more-at-the-largest-text-sizes-2026-12',
      'notice-print-and-label-sheet-pages-2026-12',
      'phone-sign-out-ends-this-phone-only-2026-12',
      'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12',
      'notification-switches-stop-in-app-and-push-2026-12',
      'portal-says-when-access-could-not-be-checked-2026-12',
      'phone-grid-one-column-at-the-largest-text-sizes-2026-12',
      'po-import-long-descriptions-2026-12',
      'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12',
      'phone-filtered-counts-2026-12',
      'cost-history-days-portal-orders-and-count-alerts-2026-12',
      'printed-pdf-dates-and-count-sheet-parts-2026-12',
      'size-receive-headings-link-removal-and-count-sheet-speed-2026-12',
      'filtered-cycle-counts-2026-12',
      'rack-grid-2026-12',
      'phone-1-5-0-grid-racks-and-offline-order-2026-12',
      'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12',
      'sports-size-fields-and-stale-tab-downloads-2026-12',
      'items-sites-returns-and-plain-messages-2026-12',
      'phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12',
      'database-changes-and-afternoon-fixes-2026-12',
      'sign-in-search-and-reports-2026-12',
      'buttons-tiles-time-zones-and-keyboard-2026-12',
      'plain-refusals-and-warehouse-access-check-2026-12',
      'security-settings-messages-and-page-rules-2026-12',
      'messages-organization-and-permission-rules-2026-12',
      'menus-and-messages-follow-access-2026-12',
      'settings-ask-first-and-plainer-words-2026-12',
      'team-removal-and-resend-2026-12',
      'clearer-confirmations-and-messages-2026-12',
      'cycle-count-access-2026-12',
      'phone-delete-account-and-ipad-cards-2026-12',
      'email-change-own-record-2026-12',
      'ai-assistant-chat-on-screen-2026-11',
      'web-list-limits-2026-12',
      'web-small-fixes-b158-2026-12',
      'picking-permissions-and-messages-2026-12',
      'phone-tour-and-sign-out-2026-12',
      'phone-workspace-and-sign-in-2026-12',
      'phone-rack-choice-2026-12',
      'picking-racks-shown-first-2026-12',
      'picking-rack-choice-2026-12',
      'phone-workspaces-and-unsent-work-2026-12',
      'purchase-order-access-2026-12', 'phone-sync-label-2026-12',
      'clearer-refusals-and-audit-details-2026-12',
      'admin-screens-follow-permissions-2026-12',
      'picture-upload-limits-2026-12',
      'api-key-paused-by-stockpilot-2026-12',
      'phone-lists-text-size-2026-12',
      'clearer-error-messages-2026-12',
      'count-screen-large-text-2026-12',
      'sign-in-alert-network-mark-2026-12',
      'count-notes-and-maintenance-2026-12',
      // Re-pinned by docs/whats-new-crate-on-rack-and-assistant (2026-12-01; was: without it): the rack and crate release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      'crate-on-rack-and-assistant-2026-12',
      // Re-pinned by docs/whats-new-stock-guards (2026-12-01; was: without it): the stock entry guards release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      'stock-entry-guards-2026-12',
      'maintenance-photos-link-2026-12',
      'po-import-keeps-number-2026-11',
      'bundle-component-search-2026-11',
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: without it): the phone item photos release is published at the top, below the Liquid Glass draft, so the list takes it too.
      'phone-item-photos-2026-11',
      'upload-messages-2026-11',
      'policy-sign-off-phone-2026-11',
      'policy-sign-off-2026-11',
      'vendor-risk-reviews-2026-11',
      'upload-checks-2026-11',
      'recovery-code-signs-out-other-devices-2026-11',
      'phone-large-text-2026-11',
      'sign-in-alerts-2026-11',
      'blocked-activity-current-password-and-set-up-code-2026-11',
      'blocked-activity-2026-11',
      'phone-authenticator-set-up-2026-11',
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      'count-start-access-check-2026-11',
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      'export-receipt-access-fixes-2026-11',
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: without it): the receiving release is published later, at the top, and reaches whoever can open a purchase order where Receiving is on (owners, admins, managers, staff and viewers by default), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      'receiving-shown-to-managers-2026-11',
      'low-critical-pages-and-list-value-2026-11',
      'emptied-fields-and-schedule-completion-2026-11',
      'connection-and-schedule-messages-2026-11',
      'delete-account-confirm-2026-11',
      'authenticator-set-up-first-2026-11',
      'api-key-audit-2026-11',
      'invitation-audit-2026-11',
      'navigation-keeps-choices-2026-11',
      'settings-not-loaded-2026-11',
      'module-check-try-again-2026-11',
      'count-read-rule-2026-11',
      'email-change-expired-2026-11',
      'phone-screens-by-access-2026-11',
      'order-request-alerts-follow-approve-2026-11',
      'phone-authenticator-code-2026-11',
      'phone-access-check-retry-2026-11',
      'emailed-links-name-their-account-2026-11',
      'cycle-count-already-released-2026-11',
      'ai-assistant-plain-words-2026-11',
      'changes-that-did-not-happen-2026-11',
      'phone-appearance-returns-2026-11',
      'returns-request-email-names-2026-11',
      'order-add-all-2026-11',
      'count-sheet-long-names-2026-11',
      'approver-controls-own-warehouses-2026-11',
      'export-items-permission-2026-11',
      'mobile-app-fixes-2026-11-02',
      'clearer-web-messages-2026-11',
      'invites-calendar-record-pages-2026-11',
      'web-fixes-2026-11-02',
      'archived-charters-2026-11',
      'authenticator-code-requests-2026-11',
      'integration-retries-2026-11',
      'lists-delivery-sites-and-fixes-2026-11',
      'update-ready-and-fixes-2026-11',
      'export-fixes-2026-10',
      'small-fixes-8-2026-10',
      'manage-order-items-and-app-fixes-2026-10',
      'ended-session-group-page-fixes-2026-10',
      'unsubscribe-rack-question-fixes-2026-10',
      'redesign-2026-10',
      'redesign-mobile-app-2026-10',
      'redesign-web-fixes-2026-10',
    ].map((id) => ({
      release_id: id,
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: revision 1): the API key audit release is re-announced as revision 2, so a read of it is recorded at revision 2.
      // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: id === 'api-key-audit-2026-11' ? 2 : 1): the emptied fields and schedule completion release is re-announced as revision 2, so a read of it is recorded at revision 2.
      revision: id === 'api-key-audit-2026-11' || id === 'emptied-fields-and-schedule-completion-2026-11' ? 2 : 1,
      dismissed_at: null,
      opened_at: '2026-10-20T13:00:00Z',
      read_at: '2026-10-20T13:00:00Z',
    }));
    const redesignSeen = Object.fromEntries(redesignRead.map((r) => [r.release_id, true]));
    // Added by docs/whats-new-2026-11-02 (2026-11-02): once the update-ready-and-fixes release (its read sits fourth
    // in redesignRead, below the three newer releases' reads) is read with them, the owner is told the export fixes
    // release and the member the small-fixes-8 release, the notices these two were told before it.
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 13)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 17)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 18)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 19)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 20)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 21)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: 15): the Release count, AI Assistant and not found releases are published later, at the top, and are first in redesignRead, so three more reads lead to the same notice.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 25)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 26)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 28)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 29)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 30)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 32)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 34)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 35)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 36)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 37)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 38)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 39)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 40)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 41)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 42)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 43)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 37)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 45)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 46)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 49)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 50)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 53)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 52)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 58)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 100)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 102)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, everyone, redesignRead.slice(0, 148), null).latestUnread?.id,
    ).toBe('export-fixes-2026-10');
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 13)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 17)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 18)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 19)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 20)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 21)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: redesignRead.slice(0, 22)): the reads of the Release count, AI Assistant and not found releases sit first, so the slice takes three more.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 25)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 26)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 28)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 29)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 30)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 32)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 34)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 35)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 36)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 37)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 38)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 39)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 40)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 41)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 42)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 43)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 37)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 45)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 46)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 49)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 50)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 52)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 54)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 59)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 100)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 102)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, member, redesignRead.slice(0, 148), null).latestUnread?.id,
    ).toBe('small-fixes-8-2026-10');
    // Added by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31): once the release at the top
    // (its read sits first in redesignRead) is read, the owner is told the small-fixes-8 release.
    // Re-pinned by docs/whats-new-2026-11-02b (2026-11-02; was: redesignRead.slice(0, 8)):
    // the lists-delivery-sites-and-fixes release's read now sits first in redesignRead, above it, and both are read.
    // Re-pinned by docs/whats-new-s43a-2026-11 (2026-11-02; was: redesignRead.slice(0, 9)): the reads of the
    // authenticator code and integration retries releases now sit first in redesignRead, above them, and all four are read.
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: redesignRead.slice(0, 11)): the read of the
    // update-ready-and-fixes release now sits fourth in redesignRead, among them, and all five are read.
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 14)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 18)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 19)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 20)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 21)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 22)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: redesignRead.slice(0, 23)): the reads of the Release count, AI Assistant and not found releases sit first, so the slice takes three more.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 26)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 27)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 29)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 30)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 31)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 33)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 35)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 36)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 37)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 38)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 39)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 40)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 41)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 42)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 43)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 44)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 38)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 46)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 47)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 50)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 51)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 53)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 54)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 59)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 101)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 103)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, everyone, redesignRead.slice(0, 149), null).latestUnread?.id,
    ).toBe('small-fixes-8-2026-10');
    // Added by docs/whats-new-small-fixes-8 (2026-10-31): once the release at the top (its read sits first in
    // redesignRead) is read, both are told the manage-order-items-and-app-fixes release.
    // Re-pinned by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: redesignRead.slice(0, 8)):
    // the export fixes release's read now sits first in redesignRead, above it, and both are read.
    // Re-pinned by docs/whats-new-2026-11-02b (2026-11-02; was: redesignRead.slice(0, 9)):
    // the lists-delivery-sites-and-fixes release's read now sits first in redesignRead, above them, and all three are read.
    // Re-pinned by docs/whats-new-s43a-2026-11 (2026-11-02; was: redesignRead.slice(0, 10)): the reads of the
    // authenticator code and integration retries releases now sit first in redesignRead, above them, and all five are read.
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: redesignRead.slice(0, 12)): the read of the
    // update-ready-and-fixes release now sits fourth in redesignRead, among them, and all six are read.
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 15)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 19)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 20)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 21)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 22)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 23)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: redesignRead.slice(0, 24)): the reads of the Release count, AI Assistant and not found releases sit first, so the slice takes three more.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 27)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 28)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 30)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 31)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 32)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 34)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 36)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 37)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 38)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 39)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 40)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 41)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 42)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 43)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 44)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 45)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 39)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 47)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 48)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 51)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 52)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 54)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 55)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 60)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 102)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 104)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, everyone, redesignRead.slice(0, 150), null).latestUnread?.id,
    ).toBe('manage-order-items-and-app-fixes-2026-10');
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 15)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 19)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 20)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 21)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 22)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 23)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: redesignRead.slice(0, 24)): the reads of the Release count, AI Assistant and not found releases sit first, so the slice takes three more.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 27)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 28)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 30)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 31)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 32)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 34)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 36)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 37)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 38)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 39)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 40)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 41)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 42)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 43)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 44)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 45)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 39)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 47)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 48)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 51)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 52)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 54)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 55)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 60)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 102)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 104)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, member, redesignRead.slice(0, 150), null).latestUnread?.id,
    ).toBe('manage-order-items-and-app-fixes-2026-10');
    // Added by docs/whats-new-2026-10-30 (2026-10-30): once the release at the top (its read sits first in
    // redesignRead) is read, both are told the ended-session-group-page-fixes release.
    // Re-pinned by docs/whats-new-small-fixes-8 (2026-10-31; was: redesignRead.slice(0, 8)): the small-fixes-8
    // release now sits first in redesignRead, above it, and both are read.
    // Re-pinned by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: redesignRead.slice(0, 9)):
    // the export fixes release's read now sits first in redesignRead, above them, and all three are read.
    // Re-pinned by docs/whats-new-2026-11-02b (2026-11-02; was: redesignRead.slice(0, 10)):
    // the lists-delivery-sites-and-fixes release's read now sits first in redesignRead, above them, and all four are read.
    // Re-pinned by docs/whats-new-s43a-2026-11 (2026-11-02; was: redesignRead.slice(0, 11)): the reads of the
    // authenticator code and integration retries releases now sit first in redesignRead, above them, and all six are read.
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: redesignRead.slice(0, 13)): the read of the
    // update-ready-and-fixes release now sits fourth in redesignRead, among them, and all seven are read.
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 16)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 20)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 21)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 22)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 23)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 24)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: redesignRead.slice(0, 25)): the reads of the Release count, AI Assistant and not found releases sit first, so the slice takes three more.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 28)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 29)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 31)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 32)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 33)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 35)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 37)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 38)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 39)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 40)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 41)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 42)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 43)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 44)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 45)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 46)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 40)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 48)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 49)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 52)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 53)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 55)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 56)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 61)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 103)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 105)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, everyone, redesignRead.slice(0, 151), null).latestUnread?.id,
    ).toBe('ended-session-group-page-fixes-2026-10');
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 16)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 20)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 21)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 22)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 23)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 24)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: redesignRead.slice(0, 25)): the reads of the Release count, AI Assistant and not found releases sit first, so the slice takes three more.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 28)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 29)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 31)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 32)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 33)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 35)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 37)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 38)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 39)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 40)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 41)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 42)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 43)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 44)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 45)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 46)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 40)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 48)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 49)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 52)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 53)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 55)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 56)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 61)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 103)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 105)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, member, redesignRead.slice(0, 151), null).latestUnread?.id,
    ).toBe('ended-session-group-page-fixes-2026-10');
    // Once the release at the top (its read sits first in redesignRead) is read, both are told
    // the unsubscribe-rack-question-fixes release.
    // Re-pinned by docs/whats-new-2026-10-30 (2026-10-30; was: redesignRead.slice(0, 8)): the
    // manage-order-items-and-app-fixes release now sits first in redesignRead, above it, and both are read.
    // Re-pinned by docs/whats-new-small-fixes-8 (2026-10-31; was: redesignRead.slice(0, 9)): the small-fixes-8
    // release now sits first in redesignRead, above them, and all three are read.
    // Re-pinned by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: redesignRead.slice(0, 10)):
    // the export fixes release's read now sits first in redesignRead, above them, and all four are read.
    // Re-pinned by docs/whats-new-2026-11-02b (2026-11-02; was: redesignRead.slice(0, 11)):
    // the lists-delivery-sites-and-fixes release's read now sits first in redesignRead, above them, and all five are read.
    // Re-pinned by docs/whats-new-s43a-2026-11 (2026-11-02; was: redesignRead.slice(0, 12)): the reads of the
    // authenticator code and integration retries releases now sit first in redesignRead, above them, and all seven are read.
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: redesignRead.slice(0, 14)): the read of the
    // update-ready-and-fixes release now sits fourth in redesignRead, among them, and all eight are read.
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 17)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 21)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 22)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 23)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 24)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 25)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: redesignRead.slice(0, 26)): the reads of the Release count, AI Assistant and not found releases sit first, so the slice takes three more.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 29)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 30)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 32)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 33)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 34)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 36)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 38)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 39)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 40)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 41)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 42)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 43)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 44)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 45)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 46)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 47)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 41)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 49)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 50)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 53)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 54)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 56)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 57)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 62)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 104)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 106)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, everyone, redesignRead.slice(0, 152), null).latestUnread?.id,
    ).toBe('unsubscribe-rack-question-fixes-2026-10');
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 17)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 21)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 22)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 23)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 24)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 25)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: redesignRead.slice(0, 26)): the reads of the Release count, AI Assistant and not found releases sit first, so the slice takes three more.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 29)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 30)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 32)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 33)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 34)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 36)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 38)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 39)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 40)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 41)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 42)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 43)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 44)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 45)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 46)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 47)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 41)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 49)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 50)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 53)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 54)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 56)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 57)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 62)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 104)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 106)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, member, redesignRead.slice(0, 152), null).latestUnread?.id,
    ).toBe('unsubscribe-rack-question-fixes-2026-10');
    // Once the newest release (its read sits first in redesignRead) is read, both are told
    // redesign-2026-10, as before.
    // Re-pinned by docs/whats-new-2026-10-26 (2026-10-26; was: redesignRead.slice(0, 8)): the two releases
    // above the redesign ones now sit first in redesignRead, and both are read.
    // Re-pinned by docs/whats-new-2026-10-30 (2026-10-30; was: redesignRead.slice(0, 9)): the three releases
    // above the redesign ones now sit first in redesignRead, and all three are read.
    // Re-pinned by docs/whats-new-small-fixes-8 (2026-10-31; was: redesignRead.slice(0, 10)): the four releases
    // above the redesign ones now sit first in redesignRead, and all four are read.
    // Re-pinned by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: redesignRead.slice(0, 11)):
    // the five releases above the redesign ones now sit first in redesignRead, and all five are read.
    // Re-pinned by docs/whats-new-2026-11-02b (2026-11-02; was: redesignRead.slice(0, 12)): the six releases
    // above the redesign ones now sit first in redesignRead, and all six are read.
    // Re-pinned by docs/whats-new-s43a-2026-11 (2026-11-02; was: redesignRead.slice(0, 13)): the eight releases
    // above the redesign ones now sit first in redesignRead, and all eight are read.
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: redesignRead.slice(0, 15)): the read of the
    // update-ready-and-fixes release now sits fourth in redesignRead, among them, and all nine are read.
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 18)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 22)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 23)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 24)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 25)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 26)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: redesignRead.slice(0, 27)): the reads of the Release count, AI Assistant and not found releases sit first, so the slice takes three more.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 30)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 31)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 33)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 34)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 35)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 37)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 39)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 40)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 41)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 42)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 43)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 44)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 45)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 46)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 47)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 48)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 42)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 50)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 51)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 54)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 55)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 57)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 58)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 63)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 105)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 107)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, everyone, redesignRead.slice(0, 153), null).latestUnread?.id,
    ).toBe('redesign-2026-10');
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: redesignRead.slice(0, 18)): the reads of the Export items, phone update, clearer web messages and QW1 releases sit first, so the slice takes four more.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: redesignRead.slice(0, 22)): the read of the S2 release sits first, so the slice takes one more.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: redesignRead.slice(0, 23)): the read of the count sheet release sits first, so the slice takes one more.
    expect(
      // Re-pinned by feat/order-add-all (2026-11-10; was: redesignRead.slice(0, 24)): the read of the Add all release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: redesignRead.slice(0, 25)): the read of the returns request and names release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: redesignRead.slice(0, 26)): the read of the phone appearance and returns release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: redesignRead.slice(0, 27)): the reads of the Release count, AI Assistant and not found releases sit first, so the slice takes three more.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: redesignRead.slice(0, 30)): the read of the emailed links release sits first, so the slice takes one more.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: redesignRead.slice(0, 31)): the reads of the phone authenticator code and access check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: redesignRead.slice(0, 33)): the read of the order request alerts release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: redesignRead.slice(0, 34)): the read of the phone screens by access release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: redesignRead.slice(0, 35)): the reads of the count read rule and email change releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: redesignRead.slice(0, 37)): the reads of the settings and module check releases sit first, so the slice takes two more.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: redesignRead.slice(0, 39)): the read of the navigation release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: redesignRead.slice(0, 40)): the read of the invitation audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: redesignRead.slice(0, 41)): the read of the API key audit release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: redesignRead.slice(0, 42)): the read of the authenticator set-up release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: redesignRead.slice(0, 43)): the read of the delete account release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: redesignRead.slice(0, 44)): the read of the Integrations and schedule event release sits first, so the slice takes one more.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: redesignRead.slice(0, 45)): the read of the emptied fields and schedule completion release sits first, so the slice takes one more.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: redesignRead.slice(0, 46)): the Low + critical pages and list value release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: redesignRead.slice(0, 47)): the receiving release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: redesignRead.slice(0, 48)): the export, receipt and access release is published later, at the top, and is read with the newer releases, so the read list takes one more, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(0, 42)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: redesignRead.slice(0, 50)): the phone authenticator set-up release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: redesignRead.slice(0, 51)): the Blocked activity release is published later, at the top, and its read is added to the list, so every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: redesignRead.slice(0, 54)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: redesignRead.slice(0, 55)): the recovery code release is published at the top, below the Liquid Glass draft, so the list takes one more.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: redesignRead.slice(0, 57)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: redesignRead.slice(0, 58)): the policy sign-off release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one fewer): the phone item photos release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: redesignRead.slice(0, 63)): the PO import number release is published at the top, below the Liquid Glass draft, so its read sits first and the slice takes one more.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: slice(0, 105)): the reads of the PO import review release and the filtered counts phone release sit first, so the slice takes two more.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(0, 107)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
      buildReleaseList(RELEASES, member, redesignRead.slice(0, 153), null).latestUnread?.id,
    ).toBe('redesign-2026-10');
    expect(buildReleaseList(RELEASES, member, redesignRead, null).latestUnread?.id).toBe(
      'group-selected-2026-10',
    );
    const groupSelectedRead = {
      release_id: 'group-selected-2026-10',
      revision: 1,
      dismissed_at: null,
      opened_at: '2026-10-12T13:48:00Z',
      read_at: '2026-10-12T13:48:00Z',
    };
    expect(
      buildReleaseList(RELEASES, member, [...redesignRead, groupSelectedRead], null).latestUnread
        ?.id,
    ).toBe(ID);
    // An old phone build lists it first for a member once Group selected's
    // release is seen, with the notification settings link (the one entry
    // of this release that member is told).
    // Re-pinned by the same publish (2026-10-12; was: first with nothing
    // seen): Group selected's release is first until it is seen.
    // Re-pinned by docs/whats-new-redesign-2026-10 (2026-10-20; was: group-selected-2026-10 first with nothing seen,
    // and this one once it is seen): the three redesign releases come first until they are seen too.
    // Re-pinned by docs/whats-new-2026-10-25 (2026-10-25; was: redesign-2026-10 first with nothing seen): the
    // unsubscribe-rack-question-fixes release, published at the top, comes first until it is seen too, and the seen
    // set below includes it.
    // Re-pinned by docs/whats-new-2026-10-26 (2026-10-26; was: unsubscribe-rack-question-fixes-2026-10 first with
    // nothing seen, and redesign-2026-10 once it is seen): the ended-session-group-page-fixes release, published at
    // the top, comes first until it is seen too, then the unsubscribe-rack-question-fixes release, and the seen sets
    // below include it.
    // Re-pinned by docs/whats-new-2026-10-30 (2026-10-30; was: ended-session-group-page-fixes-2026-10 first with
    // nothing seen, and the seen sets below without the release at the top): the manage-order-items-and-app-fixes
    // release, published at the top, comes first until it is seen too, then the ended-session-group-page-fixes
    // release, and the seen sets below include it.
    // Re-pinned by docs/whats-new-small-fixes-8 (2026-10-31; was: manage-order-items-and-app-fixes-2026-10 first
    // with nothing seen, and the seen sets below without the release at the top): the small-fixes-8 release,
    // published at the top, comes first until it is seen too, then the manage-order-items-and-app-fixes release,
    // and the seen sets below include it.
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: small-fixes-8-2026-10 first once the three newer
    // releases are seen, and the seen sets below without the update-ready-and-fixes release): the
    // update-ready-and-fixes release, published directly below the lists-delivery-sites-and-fixes release, comes
    // first once they are seen, until it is seen too, then the small-fixes-8 release, and the seen sets below
    // include it.
    expect(
      legacyAnnouncementsFor(RELEASES, member, {
        // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: without them): the web fixes and archived charters releases are published later, at the top.
        // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without them): the Export items, phone update, clearer web messages and QW1 releases are published later, at the top.
        // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member, so it is seen with the newer releases.
        // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches owners and admins, managers for its location and category entries, and whoever manages the schedule or suppliers with those modules on, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: without it): the upload checks release is published later, at the top, and reaches every member (its first entry has no audience), so it is read, seen or listed with the newer releases.
        // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
        // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-crate-on-rack-and-assistant (2026-12-01; was: without it): the rack and crate release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is read, seen or listed with the newer releases.
        'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true, 'phone-grid-one-column-at-the-largest-text-sizes-2026-12': true, 'po-import-long-descriptions-2026-12': true, 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12': true, 'phone-filtered-counts-2026-12': true, 'cost-history-days-portal-orders-and-count-alerts-2026-12': true, 'printed-pdf-dates-and-count-sheet-parts-2026-12': true, 'size-receive-headings-link-removal-and-count-sheet-speed-2026-12': true, 'filtered-cycle-counts-2026-12': true, 'rack-grid-2026-12': true, 'phone-1-5-0-grid-racks-and-offline-order-2026-12': true, 'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12': true, 'sports-size-fields-and-stale-tab-downloads-2026-12': true, 'items-sites-returns-and-plain-messages-2026-12': true, 'phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12': true, 'database-changes-and-afternoon-fixes-2026-12': true, 'sign-in-search-and-reports-2026-12': true, 'buttons-tiles-time-zones-and-keyboard-2026-12': true, 'plain-refusals-and-warehouse-access-check-2026-12': true, 'security-settings-messages-and-page-rules-2026-12': true, 'messages-organization-and-permission-rules-2026-12': true, 'menus-and-messages-follow-access-2026-12': true, 'settings-ask-first-and-plainer-words-2026-12': true, 'team-removal-and-resend-2026-12': true, 'clearer-confirmations-and-messages-2026-12': true, 'cycle-count-access-2026-12': true, 'phone-delete-account-and-ipad-cards-2026-12': true, 'email-change-own-record-2026-12': true, 'ai-assistant-chat-on-screen-2026-11': true, 'web-list-limits-2026-12': true, 'web-small-fixes-b158-2026-12': true, 'picking-permissions-and-messages-2026-12': true, 'phone-tour-and-sign-out-2026-12': true, 'phone-workspace-and-sign-in-2026-12': true, 'phone-rack-choice-2026-12': true, 'picking-racks-shown-first-2026-12': true, 'picking-rack-choice-2026-12': true, 'phone-workspaces-and-unsent-work-2026-12': true, 'purchase-order-access-2026-12': true, 'phone-sync-label-2026-12': true, 'clearer-refusals-and-audit-details-2026-12': true, 'admin-screens-follow-permissions-2026-12': true, 'picture-upload-limits-2026-12': true, 'api-key-paused-by-stockpilot-2026-12': true, 'phone-lists-text-size-2026-12': true, 'clearer-error-messages-2026-12': true, 'count-screen-large-text-2026-12': true, 'sign-in-alert-network-mark-2026-12': true, 'count-notes-and-maintenance-2026-12': true,
        'crate-on-rack-and-assistant-2026-12': true,
        // Re-pinned by docs/whats-new-stock-guards (2026-12-01; was: without it): the stock entry guards release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        'stock-entry-guards-2026-12': true,
        'maintenance-photos-link-2026-12': true,
        'po-import-keeps-number-2026-11': true,
        'bundle-component-search-2026-11': true,
        'phone-item-photos-2026-11': true,
        'upload-messages-2026-11': true,
        'policy-sign-off-phone-2026-11': true,
        'policy-sign-off-2026-11': true,
        'vendor-risk-reviews-2026-11': true,
        'upload-checks-2026-11': true,
        'recovery-code-signs-out-other-devices-2026-11': true,
        'phone-large-text-2026-11': true,
        'sign-in-alerts-2026-11': true,
        'blocked-activity-current-password-and-set-up-code-2026-11': true,
        'blocked-activity-2026-11': true,
        'phone-authenticator-set-up-2026-11': true,
        // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        'count-start-access-check-2026-11': true,
        // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is seen with the newer releases.
        'export-receipt-access-fixes-2026-11': true,
        'low-critical-pages-and-list-value-2026-11': true,
        'emptied-fields-and-schedule-completion-2026-11': true,
        'connection-and-schedule-messages-2026-11': true,
        'delete-account-confirm-2026-11': true,
        'authenticator-set-up-first-2026-11': true,
        'api-key-audit-2026-11': true,
        'invitation-audit-2026-11': true,
        'navigation-keeps-choices-2026-11': true,
        'settings-not-loaded-2026-11': true,
        'module-check-try-again-2026-11': true,
        'count-read-rule-2026-11': true,
        'email-change-expired-2026-11': true,
        'phone-screens-by-access-2026-11': true,
        'order-request-alerts-follow-approve-2026-11': true,
        'phone-authenticator-code-2026-11': true,
        'phone-access-check-retry-2026-11': true,
        'emailed-links-name-their-account-2026-11': true,
        'cycle-count-already-released-2026-11': true,
        'ai-assistant-plain-words-2026-11': true,
        'changes-that-did-not-happen-2026-11': true,
        'phone-appearance-returns-2026-11': true,
        'export-items-permission-2026-11': true,
        'mobile-app-fixes-2026-11-02': true,
        'clearer-web-messages-2026-11': true,
        'invites-calendar-record-pages-2026-11': true,
        'web-fixes-2026-11-02': true,
        'archived-charters-2026-11': true,
        'authenticator-code-requests-2026-11': true,
        'integration-retries-2026-11': true,
        'lists-delivery-sites-and-fixes-2026-11': true,
      })[0]?.id,
    ).toBe('update-ready-and-fixes-2026-11');
    expect(
      legacyAnnouncementsFor(RELEASES, member, {
        // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: without them): the web fixes and archived charters releases are published later, at the top.
        // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without them): the Export items, phone update, clearer web messages and QW1 releases are published later, at the top.
        // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member, so it is seen with the newer releases.
        // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches owners and admins, managers for its location and category entries, and whoever manages the schedule or suppliers with those modules on, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: without it): the upload checks release is published later, at the top, and reaches every member (its first entry has no audience), so it is read, seen or listed with the newer releases.
        // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
        // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-crate-on-rack-and-assistant (2026-12-01; was: without it): the rack and crate release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is read, seen or listed with the newer releases.
        'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true, 'phone-grid-one-column-at-the-largest-text-sizes-2026-12': true, 'po-import-long-descriptions-2026-12': true, 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12': true, 'phone-filtered-counts-2026-12': true, 'cost-history-days-portal-orders-and-count-alerts-2026-12': true, 'printed-pdf-dates-and-count-sheet-parts-2026-12': true, 'size-receive-headings-link-removal-and-count-sheet-speed-2026-12': true, 'filtered-cycle-counts-2026-12': true, 'rack-grid-2026-12': true, 'phone-1-5-0-grid-racks-and-offline-order-2026-12': true, 'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12': true, 'sports-size-fields-and-stale-tab-downloads-2026-12': true, 'items-sites-returns-and-plain-messages-2026-12': true, 'phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12': true, 'database-changes-and-afternoon-fixes-2026-12': true, 'sign-in-search-and-reports-2026-12': true, 'buttons-tiles-time-zones-and-keyboard-2026-12': true, 'plain-refusals-and-warehouse-access-check-2026-12': true, 'security-settings-messages-and-page-rules-2026-12': true, 'messages-organization-and-permission-rules-2026-12': true, 'menus-and-messages-follow-access-2026-12': true, 'settings-ask-first-and-plainer-words-2026-12': true, 'team-removal-and-resend-2026-12': true, 'clearer-confirmations-and-messages-2026-12': true, 'cycle-count-access-2026-12': true, 'phone-delete-account-and-ipad-cards-2026-12': true, 'email-change-own-record-2026-12': true, 'ai-assistant-chat-on-screen-2026-11': true, 'web-list-limits-2026-12': true, 'web-small-fixes-b158-2026-12': true, 'picking-permissions-and-messages-2026-12': true, 'phone-tour-and-sign-out-2026-12': true, 'phone-workspace-and-sign-in-2026-12': true, 'phone-rack-choice-2026-12': true, 'picking-racks-shown-first-2026-12': true, 'picking-rack-choice-2026-12': true, 'phone-workspaces-and-unsent-work-2026-12': true, 'purchase-order-access-2026-12': true, 'phone-sync-label-2026-12': true, 'clearer-refusals-and-audit-details-2026-12': true, 'admin-screens-follow-permissions-2026-12': true, 'picture-upload-limits-2026-12': true, 'api-key-paused-by-stockpilot-2026-12': true, 'phone-lists-text-size-2026-12': true, 'clearer-error-messages-2026-12': true, 'count-screen-large-text-2026-12': true, 'sign-in-alert-network-mark-2026-12': true, 'count-notes-and-maintenance-2026-12': true,
        'crate-on-rack-and-assistant-2026-12': true,
        // Re-pinned by docs/whats-new-stock-guards (2026-12-01; was: without it): the stock entry guards release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        'stock-entry-guards-2026-12': true,
        'maintenance-photos-link-2026-12': true,
        'po-import-keeps-number-2026-11': true,
        'bundle-component-search-2026-11': true,
        'phone-item-photos-2026-11': true,
        'upload-messages-2026-11': true,
        'policy-sign-off-phone-2026-11': true,
        'policy-sign-off-2026-11': true,
        'vendor-risk-reviews-2026-11': true,
        'upload-checks-2026-11': true,
        'recovery-code-signs-out-other-devices-2026-11': true,
        'phone-large-text-2026-11': true,
        'sign-in-alerts-2026-11': true,
        'blocked-activity-current-password-and-set-up-code-2026-11': true,
        'blocked-activity-2026-11': true,
        'phone-authenticator-set-up-2026-11': true,
        // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        'count-start-access-check-2026-11': true,
        // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is seen with the newer releases.
        'export-receipt-access-fixes-2026-11': true,
        'low-critical-pages-and-list-value-2026-11': true,
        'emptied-fields-and-schedule-completion-2026-11': true,
        'connection-and-schedule-messages-2026-11': true,
        'delete-account-confirm-2026-11': true,
        'authenticator-set-up-first-2026-11': true,
        'api-key-audit-2026-11': true,
        'invitation-audit-2026-11': true,
        'navigation-keeps-choices-2026-11': true,
        'settings-not-loaded-2026-11': true,
        'module-check-try-again-2026-11': true,
        'count-read-rule-2026-11': true,
        'email-change-expired-2026-11': true,
        'phone-screens-by-access-2026-11': true,
        'order-request-alerts-follow-approve-2026-11': true,
        'phone-authenticator-code-2026-11': true,
        'phone-access-check-retry-2026-11': true,
        'emailed-links-name-their-account-2026-11': true,
        'cycle-count-already-released-2026-11': true,
        'ai-assistant-plain-words-2026-11': true,
        'changes-that-did-not-happen-2026-11': true,
        'phone-appearance-returns-2026-11': true,
        'export-items-permission-2026-11': true,
        'mobile-app-fixes-2026-11-02': true,
        'clearer-web-messages-2026-11': true,
        'invites-calendar-record-pages-2026-11': true,
        'web-fixes-2026-11-02': true,
        'archived-charters-2026-11': true,
        'authenticator-code-requests-2026-11': true,
        'integration-retries-2026-11': true,
        'lists-delivery-sites-and-fixes-2026-11': true,
        'update-ready-and-fixes-2026-11': true,
      })[0]?.id,
    ).toBe('small-fixes-8-2026-10');
    expect(
      legacyAnnouncementsFor(RELEASES, member, {
        // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: without them): the web fixes and archived charters releases are published later, at the top.
        // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without them): the Export items, phone update, clearer web messages and QW1 releases are published later, at the top.
        // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member, so it is seen with the newer releases.
        // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches owners and admins, managers for its location and category entries, and whoever manages the schedule or suppliers with those modules on, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: without it): the upload checks release is published later, at the top, and reaches every member (its first entry has no audience), so it is read, seen or listed with the newer releases.
        // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
        // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-crate-on-rack-and-assistant (2026-12-01; was: without it): the rack and crate release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is read, seen or listed with the newer releases.
        'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true, 'phone-grid-one-column-at-the-largest-text-sizes-2026-12': true, 'po-import-long-descriptions-2026-12': true, 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12': true, 'phone-filtered-counts-2026-12': true, 'cost-history-days-portal-orders-and-count-alerts-2026-12': true, 'printed-pdf-dates-and-count-sheet-parts-2026-12': true, 'size-receive-headings-link-removal-and-count-sheet-speed-2026-12': true, 'filtered-cycle-counts-2026-12': true, 'rack-grid-2026-12': true, 'phone-1-5-0-grid-racks-and-offline-order-2026-12': true, 'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12': true, 'sports-size-fields-and-stale-tab-downloads-2026-12': true, 'items-sites-returns-and-plain-messages-2026-12': true, 'phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12': true, 'database-changes-and-afternoon-fixes-2026-12': true, 'sign-in-search-and-reports-2026-12': true, 'buttons-tiles-time-zones-and-keyboard-2026-12': true, 'plain-refusals-and-warehouse-access-check-2026-12': true, 'security-settings-messages-and-page-rules-2026-12': true, 'messages-organization-and-permission-rules-2026-12': true, 'menus-and-messages-follow-access-2026-12': true, 'settings-ask-first-and-plainer-words-2026-12': true, 'team-removal-and-resend-2026-12': true, 'clearer-confirmations-and-messages-2026-12': true, 'cycle-count-access-2026-12': true, 'phone-delete-account-and-ipad-cards-2026-12': true, 'email-change-own-record-2026-12': true, 'ai-assistant-chat-on-screen-2026-11': true, 'web-list-limits-2026-12': true, 'web-small-fixes-b158-2026-12': true, 'picking-permissions-and-messages-2026-12': true, 'phone-tour-and-sign-out-2026-12': true, 'phone-workspace-and-sign-in-2026-12': true, 'phone-rack-choice-2026-12': true, 'picking-racks-shown-first-2026-12': true, 'picking-rack-choice-2026-12': true, 'phone-workspaces-and-unsent-work-2026-12': true, 'purchase-order-access-2026-12': true, 'phone-sync-label-2026-12': true, 'clearer-refusals-and-audit-details-2026-12': true, 'admin-screens-follow-permissions-2026-12': true, 'picture-upload-limits-2026-12': true, 'api-key-paused-by-stockpilot-2026-12': true, 'phone-lists-text-size-2026-12': true, 'clearer-error-messages-2026-12': true, 'count-screen-large-text-2026-12': true, 'sign-in-alert-network-mark-2026-12': true, 'count-notes-and-maintenance-2026-12': true,
        'crate-on-rack-and-assistant-2026-12': true,
        // Re-pinned by docs/whats-new-stock-guards (2026-12-01; was: without it): the stock entry guards release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        'stock-entry-guards-2026-12': true,
        'maintenance-photos-link-2026-12': true,
        'po-import-keeps-number-2026-11': true,
        'bundle-component-search-2026-11': true,
        'phone-item-photos-2026-11': true,
        'upload-messages-2026-11': true,
        'policy-sign-off-phone-2026-11': true,
        'policy-sign-off-2026-11': true,
        'vendor-risk-reviews-2026-11': true,
        'upload-checks-2026-11': true,
        'recovery-code-signs-out-other-devices-2026-11': true,
        'phone-large-text-2026-11': true,
        'sign-in-alerts-2026-11': true,
        'blocked-activity-current-password-and-set-up-code-2026-11': true,
        'blocked-activity-2026-11': true,
        'phone-authenticator-set-up-2026-11': true,
        // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        'count-start-access-check-2026-11': true,
        // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is seen with the newer releases.
        'export-receipt-access-fixes-2026-11': true,
        'low-critical-pages-and-list-value-2026-11': true,
        'emptied-fields-and-schedule-completion-2026-11': true,
        'connection-and-schedule-messages-2026-11': true,
        'delete-account-confirm-2026-11': true,
        'authenticator-set-up-first-2026-11': true,
        'api-key-audit-2026-11': true,
        'invitation-audit-2026-11': true,
        'navigation-keeps-choices-2026-11': true,
        'settings-not-loaded-2026-11': true,
        'module-check-try-again-2026-11': true,
        'count-read-rule-2026-11': true,
        'email-change-expired-2026-11': true,
        'phone-screens-by-access-2026-11': true,
        'order-request-alerts-follow-approve-2026-11': true,
        'phone-authenticator-code-2026-11': true,
        'phone-access-check-retry-2026-11': true,
        'emailed-links-name-their-account-2026-11': true,
        'cycle-count-already-released-2026-11': true,
        'ai-assistant-plain-words-2026-11': true,
        'changes-that-did-not-happen-2026-11': true,
        'phone-appearance-returns-2026-11': true,
        'export-items-permission-2026-11': true,
        'mobile-app-fixes-2026-11-02': true,
        'clearer-web-messages-2026-11': true,
        'invites-calendar-record-pages-2026-11': true,
        'web-fixes-2026-11-02': true,
        'archived-charters-2026-11': true,
        'authenticator-code-requests-2026-11': true,
        'integration-retries-2026-11': true,
        'lists-delivery-sites-and-fixes-2026-11': true,
        'update-ready-and-fixes-2026-11': true,
        'small-fixes-8-2026-10': true,
      })[0]?.id,
    ).toBe('manage-order-items-and-app-fixes-2026-10');
    expect(
      legacyAnnouncementsFor(RELEASES, member, {
        // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: without them): the web fixes and archived charters releases are published later, at the top.
        // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without them): the Export items, phone update, clearer web messages and QW1 releases are published later, at the top.
        // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member, so it is seen with the newer releases.
        // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches owners and admins, managers for its location and category entries, and whoever manages the schedule or suppliers with those modules on, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: without it): the upload checks release is published later, at the top, and reaches every member (its first entry has no audience), so it is read, seen or listed with the newer releases.
        // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
        // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-crate-on-rack-and-assistant (2026-12-01; was: without it): the rack and crate release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is read, seen or listed with the newer releases.
        'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true, 'phone-grid-one-column-at-the-largest-text-sizes-2026-12': true, 'po-import-long-descriptions-2026-12': true, 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12': true, 'phone-filtered-counts-2026-12': true, 'cost-history-days-portal-orders-and-count-alerts-2026-12': true, 'printed-pdf-dates-and-count-sheet-parts-2026-12': true, 'size-receive-headings-link-removal-and-count-sheet-speed-2026-12': true, 'filtered-cycle-counts-2026-12': true, 'rack-grid-2026-12': true, 'phone-1-5-0-grid-racks-and-offline-order-2026-12': true, 'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12': true, 'sports-size-fields-and-stale-tab-downloads-2026-12': true, 'items-sites-returns-and-plain-messages-2026-12': true, 'phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12': true, 'database-changes-and-afternoon-fixes-2026-12': true, 'sign-in-search-and-reports-2026-12': true, 'buttons-tiles-time-zones-and-keyboard-2026-12': true, 'plain-refusals-and-warehouse-access-check-2026-12': true, 'security-settings-messages-and-page-rules-2026-12': true, 'messages-organization-and-permission-rules-2026-12': true, 'menus-and-messages-follow-access-2026-12': true, 'settings-ask-first-and-plainer-words-2026-12': true, 'team-removal-and-resend-2026-12': true, 'clearer-confirmations-and-messages-2026-12': true, 'cycle-count-access-2026-12': true, 'phone-delete-account-and-ipad-cards-2026-12': true, 'email-change-own-record-2026-12': true, 'ai-assistant-chat-on-screen-2026-11': true, 'web-list-limits-2026-12': true, 'web-small-fixes-b158-2026-12': true, 'picking-permissions-and-messages-2026-12': true, 'phone-tour-and-sign-out-2026-12': true, 'phone-workspace-and-sign-in-2026-12': true, 'phone-rack-choice-2026-12': true, 'picking-racks-shown-first-2026-12': true, 'picking-rack-choice-2026-12': true, 'phone-workspaces-and-unsent-work-2026-12': true, 'purchase-order-access-2026-12': true, 'phone-sync-label-2026-12': true, 'clearer-refusals-and-audit-details-2026-12': true, 'admin-screens-follow-permissions-2026-12': true, 'picture-upload-limits-2026-12': true, 'api-key-paused-by-stockpilot-2026-12': true, 'phone-lists-text-size-2026-12': true, 'clearer-error-messages-2026-12': true, 'count-screen-large-text-2026-12': true, 'sign-in-alert-network-mark-2026-12': true, 'count-notes-and-maintenance-2026-12': true,
        'crate-on-rack-and-assistant-2026-12': true,
        // Re-pinned by docs/whats-new-stock-guards (2026-12-01; was: without it): the stock entry guards release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        'stock-entry-guards-2026-12': true,
        'maintenance-photos-link-2026-12': true,
        'po-import-keeps-number-2026-11': true,
        'bundle-component-search-2026-11': true,
        'phone-item-photos-2026-11': true,
        'upload-messages-2026-11': true,
        'policy-sign-off-phone-2026-11': true,
        'policy-sign-off-2026-11': true,
        'vendor-risk-reviews-2026-11': true,
        'upload-checks-2026-11': true,
        'recovery-code-signs-out-other-devices-2026-11': true,
        'phone-large-text-2026-11': true,
        'sign-in-alerts-2026-11': true,
        'blocked-activity-current-password-and-set-up-code-2026-11': true,
        'blocked-activity-2026-11': true,
        'phone-authenticator-set-up-2026-11': true,
        // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        'count-start-access-check-2026-11': true,
        // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is seen with the newer releases.
        'export-receipt-access-fixes-2026-11': true,
        'low-critical-pages-and-list-value-2026-11': true,
        'emptied-fields-and-schedule-completion-2026-11': true,
        'connection-and-schedule-messages-2026-11': true,
        'delete-account-confirm-2026-11': true,
        'authenticator-set-up-first-2026-11': true,
        'api-key-audit-2026-11': true,
        'invitation-audit-2026-11': true,
        'navigation-keeps-choices-2026-11': true,
        'settings-not-loaded-2026-11': true,
        'module-check-try-again-2026-11': true,
        'count-read-rule-2026-11': true,
        'email-change-expired-2026-11': true,
        'phone-screens-by-access-2026-11': true,
        'order-request-alerts-follow-approve-2026-11': true,
        'phone-authenticator-code-2026-11': true,
        'phone-access-check-retry-2026-11': true,
        'emailed-links-name-their-account-2026-11': true,
        'cycle-count-already-released-2026-11': true,
        'ai-assistant-plain-words-2026-11': true,
        'changes-that-did-not-happen-2026-11': true,
        'phone-appearance-returns-2026-11': true,
        'export-items-permission-2026-11': true,
        'mobile-app-fixes-2026-11-02': true,
        'clearer-web-messages-2026-11': true,
        'invites-calendar-record-pages-2026-11': true,
        'web-fixes-2026-11-02': true,
        'archived-charters-2026-11': true,
        'authenticator-code-requests-2026-11': true,
        'integration-retries-2026-11': true,
        'lists-delivery-sites-and-fixes-2026-11': true,
        'update-ready-and-fixes-2026-11': true,
        'small-fixes-8-2026-10': true,
        'manage-order-items-and-app-fixes-2026-10': true,
      })[0]?.id,
    ).toBe('ended-session-group-page-fixes-2026-10');
    expect(
      legacyAnnouncementsFor(RELEASES, member, {
        // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: without them): the web fixes and archived charters releases are published later, at the top.
        // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without them): the Export items, phone update, clearer web messages and QW1 releases are published later, at the top.
        // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member, so it is seen with the newer releases.
        // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches owners and admins, managers for its location and category entries, and whoever manages the schedule or suppliers with those modules on, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: without it): the upload checks release is published later, at the top, and reaches every member (its first entry has no audience), so it is read, seen or listed with the newer releases.
        // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
        // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-crate-on-rack-and-assistant (2026-12-01; was: without it): the rack and crate release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is read, seen or listed with the newer releases.
        'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true, 'phone-grid-one-column-at-the-largest-text-sizes-2026-12': true, 'po-import-long-descriptions-2026-12': true, 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12': true, 'phone-filtered-counts-2026-12': true, 'cost-history-days-portal-orders-and-count-alerts-2026-12': true, 'printed-pdf-dates-and-count-sheet-parts-2026-12': true, 'size-receive-headings-link-removal-and-count-sheet-speed-2026-12': true, 'filtered-cycle-counts-2026-12': true, 'rack-grid-2026-12': true, 'phone-1-5-0-grid-racks-and-offline-order-2026-12': true, 'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12': true, 'sports-size-fields-and-stale-tab-downloads-2026-12': true, 'items-sites-returns-and-plain-messages-2026-12': true, 'phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12': true, 'database-changes-and-afternoon-fixes-2026-12': true, 'sign-in-search-and-reports-2026-12': true, 'buttons-tiles-time-zones-and-keyboard-2026-12': true, 'plain-refusals-and-warehouse-access-check-2026-12': true, 'security-settings-messages-and-page-rules-2026-12': true, 'messages-organization-and-permission-rules-2026-12': true, 'menus-and-messages-follow-access-2026-12': true, 'settings-ask-first-and-plainer-words-2026-12': true, 'team-removal-and-resend-2026-12': true, 'clearer-confirmations-and-messages-2026-12': true, 'cycle-count-access-2026-12': true, 'phone-delete-account-and-ipad-cards-2026-12': true, 'email-change-own-record-2026-12': true, 'ai-assistant-chat-on-screen-2026-11': true, 'web-list-limits-2026-12': true, 'web-small-fixes-b158-2026-12': true, 'picking-permissions-and-messages-2026-12': true, 'phone-tour-and-sign-out-2026-12': true, 'phone-workspace-and-sign-in-2026-12': true, 'phone-rack-choice-2026-12': true, 'picking-racks-shown-first-2026-12': true, 'picking-rack-choice-2026-12': true, 'phone-workspaces-and-unsent-work-2026-12': true, 'purchase-order-access-2026-12': true, 'phone-sync-label-2026-12': true, 'clearer-refusals-and-audit-details-2026-12': true, 'admin-screens-follow-permissions-2026-12': true, 'picture-upload-limits-2026-12': true, 'api-key-paused-by-stockpilot-2026-12': true, 'phone-lists-text-size-2026-12': true, 'clearer-error-messages-2026-12': true, 'count-screen-large-text-2026-12': true, 'sign-in-alert-network-mark-2026-12': true, 'count-notes-and-maintenance-2026-12': true,
        'crate-on-rack-and-assistant-2026-12': true,
        // Re-pinned by docs/whats-new-stock-guards (2026-12-01; was: without it): the stock entry guards release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        'stock-entry-guards-2026-12': true,
        'maintenance-photos-link-2026-12': true,
        'po-import-keeps-number-2026-11': true,
        'bundle-component-search-2026-11': true,
        'phone-item-photos-2026-11': true,
        'upload-messages-2026-11': true,
        'policy-sign-off-phone-2026-11': true,
        'policy-sign-off-2026-11': true,
        'vendor-risk-reviews-2026-11': true,
        'upload-checks-2026-11': true,
        'recovery-code-signs-out-other-devices-2026-11': true,
        'phone-large-text-2026-11': true,
        'sign-in-alerts-2026-11': true,
        'blocked-activity-current-password-and-set-up-code-2026-11': true,
        'blocked-activity-2026-11': true,
        'phone-authenticator-set-up-2026-11': true,
        // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        'count-start-access-check-2026-11': true,
        // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is seen with the newer releases.
        'export-receipt-access-fixes-2026-11': true,
        'low-critical-pages-and-list-value-2026-11': true,
        'emptied-fields-and-schedule-completion-2026-11': true,
        'connection-and-schedule-messages-2026-11': true,
        'delete-account-confirm-2026-11': true,
        'authenticator-set-up-first-2026-11': true,
        'api-key-audit-2026-11': true,
        'invitation-audit-2026-11': true,
        'navigation-keeps-choices-2026-11': true,
        'settings-not-loaded-2026-11': true,
        'module-check-try-again-2026-11': true,
        'count-read-rule-2026-11': true,
        'email-change-expired-2026-11': true,
        'phone-screens-by-access-2026-11': true,
        'order-request-alerts-follow-approve-2026-11': true,
        'phone-authenticator-code-2026-11': true,
        'phone-access-check-retry-2026-11': true,
        'emailed-links-name-their-account-2026-11': true,
        'cycle-count-already-released-2026-11': true,
        'ai-assistant-plain-words-2026-11': true,
        'changes-that-did-not-happen-2026-11': true,
        'phone-appearance-returns-2026-11': true,
        'export-items-permission-2026-11': true,
        'mobile-app-fixes-2026-11-02': true,
        'clearer-web-messages-2026-11': true,
        'invites-calendar-record-pages-2026-11': true,
        'web-fixes-2026-11-02': true,
        'archived-charters-2026-11': true,
        'authenticator-code-requests-2026-11': true,
        'integration-retries-2026-11': true,
        'lists-delivery-sites-and-fixes-2026-11': true,
        'update-ready-and-fixes-2026-11': true,
        'small-fixes-8-2026-10': true,
        'manage-order-items-and-app-fixes-2026-10': true,
        'ended-session-group-page-fixes-2026-10': true,
      })[0]?.id,
    ).toBe('unsubscribe-rack-question-fixes-2026-10');
    expect(
      legacyAnnouncementsFor(RELEASES, member, {
        // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: without them): the web fixes and archived charters releases are published later, at the top.
        // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without them): the Export items, phone update, clearer web messages and QW1 releases are published later, at the top.
        // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member, so it is seen with the newer releases.
        // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches owners and admins, managers for its location and category entries, and whoever manages the schedule or suppliers with those modules on, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
        // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: without it): the upload checks release is published later, at the top, and reaches every member (its first entry has no audience), so it is read, seen or listed with the newer releases.
        // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
        // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-crate-on-rack-and-assistant (2026-12-01; was: without it): the rack and crate release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is read, seen or listed with the newer releases.
        'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true, 'phone-grid-one-column-at-the-largest-text-sizes-2026-12': true, 'po-import-long-descriptions-2026-12': true, 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12': true, 'phone-filtered-counts-2026-12': true, 'cost-history-days-portal-orders-and-count-alerts-2026-12': true, 'printed-pdf-dates-and-count-sheet-parts-2026-12': true, 'size-receive-headings-link-removal-and-count-sheet-speed-2026-12': true, 'filtered-cycle-counts-2026-12': true, 'rack-grid-2026-12': true, 'phone-1-5-0-grid-racks-and-offline-order-2026-12': true, 'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12': true, 'sports-size-fields-and-stale-tab-downloads-2026-12': true, 'items-sites-returns-and-plain-messages-2026-12': true, 'phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12': true, 'database-changes-and-afternoon-fixes-2026-12': true, 'sign-in-search-and-reports-2026-12': true, 'buttons-tiles-time-zones-and-keyboard-2026-12': true, 'plain-refusals-and-warehouse-access-check-2026-12': true, 'security-settings-messages-and-page-rules-2026-12': true, 'messages-organization-and-permission-rules-2026-12': true, 'menus-and-messages-follow-access-2026-12': true, 'settings-ask-first-and-plainer-words-2026-12': true, 'team-removal-and-resend-2026-12': true, 'clearer-confirmations-and-messages-2026-12': true, 'cycle-count-access-2026-12': true, 'phone-delete-account-and-ipad-cards-2026-12': true, 'email-change-own-record-2026-12': true, 'ai-assistant-chat-on-screen-2026-11': true, 'web-list-limits-2026-12': true, 'web-small-fixes-b158-2026-12': true, 'picking-permissions-and-messages-2026-12': true, 'phone-tour-and-sign-out-2026-12': true, 'phone-workspace-and-sign-in-2026-12': true, 'phone-rack-choice-2026-12': true, 'picking-racks-shown-first-2026-12': true, 'picking-rack-choice-2026-12': true, 'phone-workspaces-and-unsent-work-2026-12': true, 'purchase-order-access-2026-12': true, 'phone-sync-label-2026-12': true, 'clearer-refusals-and-audit-details-2026-12': true, 'admin-screens-follow-permissions-2026-12': true, 'picture-upload-limits-2026-12': true, 'api-key-paused-by-stockpilot-2026-12': true, 'phone-lists-text-size-2026-12': true, 'clearer-error-messages-2026-12': true, 'count-screen-large-text-2026-12': true, 'sign-in-alert-network-mark-2026-12': true, 'count-notes-and-maintenance-2026-12': true,
        'crate-on-rack-and-assistant-2026-12': true,
        // Re-pinned by docs/whats-new-stock-guards (2026-12-01; was: without it): the stock entry guards release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        'stock-entry-guards-2026-12': true,
        'maintenance-photos-link-2026-12': true,
        'po-import-keeps-number-2026-11': true,
        'bundle-component-search-2026-11': true,
        'phone-item-photos-2026-11': true,
        'upload-messages-2026-11': true,
        'policy-sign-off-phone-2026-11': true,
        'policy-sign-off-2026-11': true,
        'vendor-risk-reviews-2026-11': true,
        'upload-checks-2026-11': true,
        'recovery-code-signs-out-other-devices-2026-11': true,
        'phone-large-text-2026-11': true,
        'sign-in-alerts-2026-11': true,
        'blocked-activity-current-password-and-set-up-code-2026-11': true,
        'blocked-activity-2026-11': true,
        'phone-authenticator-set-up-2026-11': true,
        // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
        'count-start-access-check-2026-11': true,
        // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is seen with the newer releases.
        'export-receipt-access-fixes-2026-11': true,
        'low-critical-pages-and-list-value-2026-11': true,
        'emptied-fields-and-schedule-completion-2026-11': true,
        'connection-and-schedule-messages-2026-11': true,
        'delete-account-confirm-2026-11': true,
        'authenticator-set-up-first-2026-11': true,
        'api-key-audit-2026-11': true,
        'invitation-audit-2026-11': true,
        'navigation-keeps-choices-2026-11': true,
        'settings-not-loaded-2026-11': true,
        'module-check-try-again-2026-11': true,
        'count-read-rule-2026-11': true,
        'email-change-expired-2026-11': true,
        'phone-screens-by-access-2026-11': true,
        'order-request-alerts-follow-approve-2026-11': true,
        'phone-authenticator-code-2026-11': true,
        'phone-access-check-retry-2026-11': true,
        'emailed-links-name-their-account-2026-11': true,
        'cycle-count-already-released-2026-11': true,
        'ai-assistant-plain-words-2026-11': true,
        'changes-that-did-not-happen-2026-11': true,
        'phone-appearance-returns-2026-11': true,
        'export-items-permission-2026-11': true,
        'mobile-app-fixes-2026-11-02': true,
        'clearer-web-messages-2026-11': true,
        'invites-calendar-record-pages-2026-11': true,
        'web-fixes-2026-11-02': true,
        'archived-charters-2026-11': true,
        'authenticator-code-requests-2026-11': true,
        'integration-retries-2026-11': true,
        'lists-delivery-sites-and-fixes-2026-11': true,
        'update-ready-and-fixes-2026-11': true,
        'small-fixes-8-2026-10': true,
        'manage-order-items-and-app-fixes-2026-10': true,
        'ended-session-group-page-fixes-2026-10': true,
        'unsubscribe-rack-question-fixes-2026-10': true,
      })[0]?.id,
    ).toBe('redesign-2026-10');
    expect(legacyAnnouncementsFor(RELEASES, member, redesignSeen)[0]?.id).toBe(
      'group-selected-2026-10',
    );
    expect(
      legacyAnnouncementsFor(RELEASES, member, {
        ...redesignSeen,
        'group-selected-2026-10': true,
      })[0],
    ).toEqual({
      id: ID,
      date: '2026-10-06',
      title: release().title,
      body: release().summary,
      cta: { href: '/dashboard/settings/notifications', label: 'Open notification settings' },
    });
    // Publishing it changes what clients observe.
    expect(registryFingerprint(RELEASES)).toContain(`${ID}@1:published`);
    expect(registryFingerprint(RELEASES)).not.toBe(
      registryFingerprint(RELEASES.filter((r) => r.id !== ID)),
    );
  });

  // Re-pinned by docs/whats-new-dates-link-submit (2026-10-06; was: "is a
  // draft just below the public link draft, dated after every other release
  // but that one"): both are published now, a minute apart.
  it('sits just below the public link release (published a minute later), dated after every other release, at a real time after the phone update launched', () => {
    // Re-pinned by docs/whats-new-s43a-2026-11 (2026-11-02; was: every pinned position two places higher, the lists-delivery-sites-and-fixes release at 1, the newest published release): the authenticator code and integration retries releases are published directly below the B44 phone update draft, above the lists-delivery-sites-and-fixes release, so every position below them moves down by two, and they are pinned at 1 and 2, the newest published releases.
    // Re-pinned by docs/whats-new-2026-11-02b (2026-11-02; was: every pinned position one place higher): the lists-delivery-sites-and-fixes release is published directly below the B44 phone update draft, above the export fixes release, so every position below it moves down by one, and it is pinned at 1, the newest published release.
    // Re-pinned by fix/b44-update-restart-prompt (2026-10-31; was: every pinned position one place higher): the B44 phone update draft (mobile-app-asks-before-restarting) is dated after every release, at the top, above the export fixes release, so every position below it moves down by one.
    // Re-pinned by the small fixes slice 8 draft (fix/small-fixes-8; was:
    // without it): dated after every release, it sits at the top, so every
    // position below it moves down by one, and it is the one draft.
    // Re-pinned by the public link draft (fix/placed-cart-draft; was: the
    // newest entry, at the top, dated after every other release): it is
    // dated later and sits above this one.
    // Re-pinned by returns RX-2 (2026-10-11; was: at 1, the public link
    // release at 0): RX-2's draft, dated later, sits at the top. Claim kept:
    // the public link release, published a minute later, sits directly above.
    // Re-pinned by docs/whats-new-returns-exchange (2026-10-11; was: RX-2's
    // release at the top as a draft): it is published, in the same place.
    // Re-pinned by returns RX-3 (2026-10-11; was: at 2, RX-2's published
    // release at 0 and the public link release at 1): RX-3's draft, dated
    // later still, sits at the top above RX-2's published release. Claim
    // kept: the public link release, published a minute later, sits directly
    // above.
    // Re-pinned by docs/whats-new-returns-requester (2026-10-12; was: RX-3's
    // release at the top as a draft): it is published, in the same place.
    // Re-pinned by returns RX-4 (2026-10-12; was: at 3, RX-3's published
    // release at 0, RX-2's at 1, the public link release at 2): RX-4's draft,
    // dated later still, sits at the top above RX-3's published release.
    // Claim kept: the public link release, published a minute later, sits
    // directly above.
    // Re-pinned by docs/whats-new-returns-close-rest (2026-10-12; was: RX-4's
    // release at the top as a draft): it is published, in the same place.
    // Re-pinned by the return history hand-over fix (D-H1, 2026-10-12; was:
    // at 4, RX-4's published release at 0, RX-3's at 1, RX-2's at 2, the
    // public link release at 3): its draft, dated later still, sits at the
    // top above RX-4's published release. Claim kept: the public link
    // release, published a minute later, sits directly above.
    // Re-pinned by docs/whats-new-return-history-hand-over (2026-10-12; was:
    // its release at the top as a draft): it is published, in the same place.
    // Re-pinned by Ungroup G1 (2026-10-12, rebased onto #354; was: at 5, the
    // return history hand-over release at 0): Ungroup's draft, dated later
    // still, sits at the top above it. Claim kept: the public link release,
    // published a minute later, sits directly above.
    // Re-pinned by Group selected G2 (2026-10-12, rebased onto #351; was: at
    // 6, Ungroup's draft at 0): Group selected's draft, dated later still,
    // sits at the top above Ungroup's draft. Claim kept: the public link
    // release, published a minute later, sits directly above.
    // Re-pinned by the What's New publish of ungroup-2026-10 and
    // group-selected-2026-10 (2026-10-12): was: both at the top as drafts.
    // They are published, in the same places. Claim kept: the public link
    // release, published a minute later, sits directly above.
    const at = RELEASES.findIndex((r) => r.id === ID);
    // Re-pinned by docs/whats-new-ungroup-follow-ups (2026-10-12; was: 7): the Ungroup follow-ups release is published after it, at the top.
    // Re-pinned by docs/whats-new-pages-keep-groups-whole (2026-10-12; was: 8): the pages-keep-groups-whole release is published after it, at the top.
    // Re-pinned by docs/whats-new-redesign-2026-10 (2026-10-20; was: 9): the three redesign releases and the parked ai-search-finds-every-item release (#367) are published after it, at the top, so it sits four places lower.
    // Re-pinned by docs/whats-new-2026-10-25 (2026-10-25; was: 13): the unsubscribe-rack-question-fixes release is published after it, at the top, so it sits one place lower.
    // Re-pinned by docs/whats-new-2026-10-26 (2026-10-26; was: 14): the ended-session-group-page-fixes release is published after it, at the top, so it sits one place lower.
    // Re-pinned by docs/whats-new-2026-10-30 (2026-10-30; was: 15): the manage-order-items-and-app-fixes release is published after it, at the top, so it sits one place lower.
    // Re-pinned by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: 17): the export fixes release is published after it, at the top, so it sits one place lower.
    // Re-pinned by docs/whats-new-2026-11-02b (2026-11-02; was: 19): the lists-delivery-sites-and-fixes release is published after it, directly below the B44 phone update draft, so it sits one place lower.
    // Re-pinned by docs/whats-new-s43a-2026-11 (2026-11-02; was: 20): the authenticator code and integration retries releases are published after it, directly below the B44 phone update draft, so it sits two places lower.
    // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: 22): the web fixes and archived charters releases are published after it, at the top, so it sits two places lower.
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: 24): the Export items, phone update, clearer web messages and QW1 releases are published after it, at the top, so it sits four places lower.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: every pinned position one place higher): the S2 release is published at the top, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: 29): the count sheet release is published after it, at the top, so it sits one place lower.
    // Re-pinned by feat/order-add-all (2026-11-10; was: every pinned position one place higher): the Add all release is published at the top, so every position below it moves down by one.
    // Re-pinned by lg/s5-flag-home (2026-11-09; was: every pinned position one place higher, and no draft): the Liquid Glass release is held as a draft at the top until G5, so every position below it moves down by one and it is the one draft.
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: every pinned position one place higher): the returns request and names release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: every pinned position one place higher): the phone appearance and returns release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: every pinned position three places higher): the Release count, AI Assistant and not found releases are published at the top, below the Liquid Glass draft, so every position below it moves down by three.
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: 46): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: 47): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: 48): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: 49): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: 50): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: 51): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: 52): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: 53): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: 54): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: 55): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: 56): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: 57): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: 58): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: 62): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: 64): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: 65): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: 68): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: 70): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
    // Re-pinned by docs/whats-new-paused-key-list (2026-12-02; was: 79): the paused key list release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-picture-limits (2026-12-03; was: 80): the photo uploads release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by release-notes/plain-refusals (2026-12-08; was: 104): the plain refusals and warehouse access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: 120): the PO import review release is published at the top, so every position below it moves down by two (with the N93 draft and the filtered counts phone release moved).
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    expect(at).toBe(167);
    // Re-pinned by docs/whats-new-ungroup-follow-ups (2026-10-12): the Ungroup follow-ups release is published at the top, above Group selected's, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-pages-keep-groups-whole (2026-10-12; was: the Ungroup follow-ups release at 0, the public link release at 7): the pages-keep-groups-whole release is published at the top, above the Ungroup follow-ups release, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-redesign-2026-10 (2026-10-20; was: the pages-keep-groups-whole release at 0, the public link release at 8): the three redesign releases and the parked ai-search-finds-every-item release (#367) are published at the top, above the pages-keep-groups-whole release, so every position below them moves down by four.
    // Re-pinned by docs/whats-new-2026-10-25 (2026-10-25; was: the redesign and ai-search-finds-every-item releases at 0 to 3, the public link release at 12): the unsubscribe-rack-question-fixes release is published at the top, above the redesign releases, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-10-26 (2026-10-26; was: the unsubscribe-rack-question-fixes release at 0, slice(1, 5), the public link release at 13): the ended-session-group-page-fixes release is published at the top, above it, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-10-30 (2026-10-30; was: the ended-session-group-page-fixes release at 0, slice(2, 6), the public link release at 14): the manage-order-items-and-app-fixes release is published at the top, above it, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-8 (2026-10-31; was: the slice 8 draft at 0): it is published in the same place, at the top, the newest release.
    // Re-pinned by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: the small-fixes-8 release at 0): the export fixes release is published at the top, the newest release, directly above it.
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: RELEASES[19] to [3], below the B44 phone update draft at 0): the draft is folded into the update-ready-and-fixes release, published directly below the lists-delivery-sites-and-fixes release, so these three move up one place and it takes [3]; every position from [4] down stays.
    // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: every pinned position two places higher, the authenticator code release at 0 and the public link release at 21): the web fixes and archived charters releases are published later, at 0 and 1, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: every pinned position four places higher): the Export items, phone update, clearer web messages and QW1 releases are published at the top, so every position below them moves down by four.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: every pinned position one place higher): the count sheet release is published at the top, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: every pinned position one place higher): the returns request and names release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: every pinned position one place higher): the phone appearance and returns release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: every pinned position three places higher): the Release count, AI Assistant and not found releases are published at the top, below the Liquid Glass draft, so every position below it moves down by three.
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[49]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[50]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[51]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[52]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[53]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[54]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[57]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[58]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[60]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[61]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[64]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[98]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[145]?.id).toBe('authenticator-code-requests-2026-11');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[49]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[50]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[51]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[52]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[53]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[54]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[57]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[58]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[60]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[61]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[64]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[97]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[144]?.status).toBe('published');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[50]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[51]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[52]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[53]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[54]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[55]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[58]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[59]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[61]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[62]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[65]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[99]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[146]?.id).toBe('integration-retries-2026-11');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[50]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[51]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[52]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[53]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[54]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[55]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[58]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[59]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[61]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[62]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[65]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[98]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[145]?.status).toBe('published');
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[51]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[52]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[53]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[54]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[55]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[56]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[59]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[60]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[62]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[63]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[66]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[100]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[147]?.id).toBe('lists-delivery-sites-and-fixes-2026-11');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[51]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[52]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[53]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[54]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[55]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[56]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[59]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[60]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[62]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[63]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[66]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[99]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[146]?.status).toBe('published');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[52]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[53]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[54]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[55]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[56]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[57]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[60]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[61]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[63]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[64]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[67]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[101]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[148]?.id).toBe('update-ready-and-fixes-2026-11');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[52]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[53]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[54]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[55]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[56]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[57]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[60]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[61]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[63]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[64]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[67]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[100]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[147]?.status).toBe('published');
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: every pinned position one place higher): the returns request and names release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: every pinned position three places higher): the Release count, AI Assistant and not found releases are published at the top, below the Liquid Glass draft, so every position below it moves down by three.
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[53]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[54]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[55]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[56]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[57]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[58]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[61]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[62]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[64]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[65]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[68]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[102]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[149]?.id).toBe('export-fixes-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[53]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[54]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[55]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[56]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[57]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[58]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[61]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[62]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[64]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[65]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[68]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[101]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[148]?.status).toBe('published');
    // Re-pinned by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: one place higher): the export fixes release is published at the top, above the small-fixes-8 release, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: every pinned position three places higher): the Release count, AI Assistant and not found releases are published at the top, below the Liquid Glass draft, so every position below it moves down by three.
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[54]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[55]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[56]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[57]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[58]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[59]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[62]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[63]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[65]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[66]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[69]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[103]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[150]?.id).toBe('small-fixes-8-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[54]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[55]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[56]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[57]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[58]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[59]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[62]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[63]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[65]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[66]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[69]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[102]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[149]?.status).toBe('published');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[55]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[56]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[57]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[58]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[59]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[60]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[63]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[64]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[66]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[67]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[70]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[104]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[151]?.id).toBe('manage-order-items-and-app-fixes-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[55]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[56]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[57]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[58]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[59]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[60]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[63]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[64]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[66]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[67]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[70]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[103]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[150]?.status).toBe('published');
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[56]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[57]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[58]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[59]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[60]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[61]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[64]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[65]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[67]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[68]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[71]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[105]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[152]?.id).toBe('ended-session-group-page-fixes-2026-10');
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: every pinned position one place higher): the returns request and names release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: every pinned position three places higher): the Release count, AI Assistant and not found releases are published at the top, below the Liquid Glass draft, so every position below it moves down by three.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[56]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[57]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[58]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[59]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[60]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[61]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[64]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[65]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[67]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[68]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[71]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[104]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[151]?.status).toBe('published');
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[57]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[58]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[59]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[60]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[61]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[62]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[65]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[66]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[68]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[69]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[72]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[106]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[153]?.id).toBe('unsubscribe-rack-question-fixes-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[57]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[58]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[59]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[60]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[61]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[62]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[65]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[66]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[68]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[69]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[72]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[105]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[152]?.status).toBe('published');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES.slice(54, 58)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(55, 59)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(56, 60)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(57, 61)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(58, 62)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: .slice(45, 49)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(62, 66)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(63, 67)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(65, 69)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(66, 70)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one place higher): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(107, 111)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES.slice(154, 158).map((r) => [r.id, r.status])).toEqual([
      ['redesign-2026-10', 'published'],
      ['redesign-mobile-app-2026-10', 'published'],
      ['redesign-web-fixes-2026-10', 'published'],
      ['ai-search-finds-every-item-2026-10', 'published'],
    ]);
    // Re-pinned by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: one place higher): the export fixes release is published at the top, above the small-fixes-8 release, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: every pinned position one place higher): the S2 release is published at the top, so every position below it moves down by one.
    // Re-pinned by feat/order-add-all (2026-11-10; was: every pinned position one place higher): the Add all release is published at the top, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: every pinned position one place higher): the returns request and names release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: every pinned position one place higher): the phone appearance and returns release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: every pinned position three places higher): the Release count, AI Assistant and not found releases are published at the top, below the Liquid Glass draft, so every position below it moves down by three.
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[62]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[63]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[64]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[65]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[66]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[67]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[70]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[71]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[73]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[74]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[77]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[111]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[158]?.id).toBe('pages-keep-groups-whole-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[62]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[63]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[64]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[65]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[66]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[67]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[70]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[71]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[73]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[74]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[77]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[110]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[157]?.status).toBe('published');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[63]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[64]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[65]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[66]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[67]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[68]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[71]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[72]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[74]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[75]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[78]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[112]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[159]?.id).toBe('ungroup-follow-ups-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[63]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[64]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[65]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[66]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[67]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[68]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[71]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[72]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[74]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[75]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[78]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[111]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[158]?.status).toBe('published');
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[64]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[65]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[66]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[67]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[68]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[69]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[72]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[73]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[75]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[76]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[79]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[113]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[160]?.id).toBe('group-selected-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[64]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[65]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[66]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[67]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[68]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[69]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[72]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[73]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[75]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[76]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[79]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[112]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[159]?.status).toBe('published');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[65]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[66]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[67]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[68]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[69]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[70]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[73]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[74]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[76]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[77]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[80]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[114]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[161]?.id).toBe('ungroup-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[65]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[66]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[67]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[68]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[69]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[70]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[73]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[74]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[76]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[77]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[80]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[113]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[160]?.status).toBe('published');
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: every pinned position one place higher): the returns request and names release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: every pinned position three places higher): the Release count, AI Assistant and not found releases are published at the top, below the Liquid Glass draft, so every position below it moves down by three.
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[66]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[67]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[68]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[69]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[70]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[71]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[74]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[75]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[77]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[78]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[81]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[115]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[162]?.id).toBe('returns-history-hand-over-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[66]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[67]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[68]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[69]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[70]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[71]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[74]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[75]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[77]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[78]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[81]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[114]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[161]?.status).toBe('published');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[67]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[68]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[69]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[70]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[71]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[72]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[75]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[76]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[78]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[79]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[82]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[116]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[163]?.id).toBe('returns-close-rest-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[67]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[68]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[69]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[70]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[71]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[72]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[75]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[76]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[78]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[79]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[82]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[115]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[162]?.status).toBe('published');
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[68]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[69]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[70]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[71]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[72]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[73]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[76]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[77]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[79]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[80]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[83]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[117]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[164]?.id).toBe('returns-requester-exchange-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[68]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[69]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[70]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[71]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[72]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[73]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[76]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[77]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[79]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[80]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[83]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[116]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[163]?.status).toBe('published');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[69]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[70]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[71]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[72]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[73]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[74]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[77]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[78]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[80]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[81]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[84]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[118]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[165]?.id).toBe('returns-exchange-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[69]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[70]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[71]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[72]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[73]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[74]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[77]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[78]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[80]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[81]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[84]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[117]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[164]?.status).toBe('published');
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: every pinned position one place higher): the returns request and names release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: every pinned position three places higher): the Release count, AI Assistant and not found releases are published at the top, below the Liquid Glass draft, so every position below it moves down by three.
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: every pinned position one place higher): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: every pinned position two places higher): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: every pinned position one place higher): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: every pinned position one place higher): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: every pinned position two places higher): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[70]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[71]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[72]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[73]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[74]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[75]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[78]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[79]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[81]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[82]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[85]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[119]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[166]?.id).toBe('public-link-sent-request-2026-10');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[70]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[71]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[72]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[73]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[74]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[75]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[78]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[79]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[81]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[82]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[85]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[118]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[165]?.status).toBe('published');
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[70]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[71]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[72]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[73]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[74]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[75]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[78]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[79]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[81]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[82]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[85]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[119]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(RELEASES[166]!.publishedAt) - Date.parse(release().publishedAt)).toBe(60_000);
    for (const r of RELEASES.slice(at + 1)) {
      expect(Date.parse(release().publishedAt), r.id).toBeGreaterThan(Date.parse(r.publishedAt));
    }
    // A real time on a whole minute, after EAS showed the phone update
    // launching on iOS (read 2026-10-06 12:34Z): never the draft's
    // placeholder date (2026-10-14T17:00Z).
    expect(release().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(Date.parse(release().publishedAt)).toBeGreaterThan(Date.parse('2026-10-06T12:34:00Z'));
    expect(Date.parse(release().publishedAt)).toBeLessThanOrEqual(
      Date.parse('2026-10-07T00:00:00Z'),
    );
  });
});

describe('the dates fixes release tells each change to whoever can see it', () => {
  // Re-pinned by docs/whats-new-dates-link-submit (2026-10-06; was: a copy
  // forced to published): the release itself is published now.
  const ids = (
    role: ReleaseViewer['role'],
    permissions: ReleaseViewer['permissions'],
    modules: ModuleId[],
  ) => {
    expect(release().status).toBe('published');
    return (
      visibleReleases([release()], { role, permissions, enabledModules: modules })[0]?.entries.map(
        (e) => e.id,
      ) ?? []
    );
  };

  it('has no release-wide audience: each entry carries its own', () => {
    expect(release().audience).toBeUndefined();
    // fix/overdue-by-org-day added the five overdue and on-time lines, after
    // the two expected-date lines they follow from.
    expect(release().entries.map((e) => e.id)).toEqual([
      'phone-po-list-expected-date',
      'phone-receive-expected-date',
      'phone-receive-overdue',
      'dashboard-overdue-purchase-orders',
      'briefing-overdue-purchase-orders',
      'digest-overdue-purchase-orders',
      'supplier-scorecard-on-time',
      'calendar-current-month',
      'digest-send-time',
    ]);
  });

  // Re-pinned by the claims review of #339 (2026-10-06; was: "Receiving on,
  // no permission, as the screen asks", audience { modules: ['receiving'] }):
  // the screen shows with Receiving on, but it lists purchase orders read
  // under row-level security, which needs purchase_orders:read, so without
  // it the screen is empty and its count has nothing to count.
  it("the phone's Receive POs overdue line: purchase_orders:read with Receiving on, as the screen's rows ask", () => {
    expect(ids('viewer', ['purchase_orders:read'], ['purchase_orders', 'receiving'])).toContain(
      'phone-receive-overdue',
    );
    expect(ids('viewer', [], ['purchase_orders', 'receiving'])).not.toContain(
      'phone-receive-overdue',
    );
    expect(ids('viewer', ['purchase_orders:read'], ['purchase_orders'])).not.toContain(
      'phone-receive-overdue',
    );
    expect(entry('phone-receive-overdue').audience).toEqual({
      anyPermission: ['purchase_orders:read'],
      modules: ['receiving'],
    });
  });

  it("the dashboard line: purchase_orders:read with Purchase orders on, as the count's rows and its link ask", () => {
    // The count reads only the purchase orders the member may read
    // (purchase_orders_select needs purchase_orders:read), and it links to
    // the purchase orders page (Purchase orders on).
    expect(ids('viewer', ['purchase_orders:read'], ['purchase_orders'])).toContain(
      'dashboard-overdue-purchase-orders',
    );
    expect(ids('viewer', [], ['purchase_orders'])).not.toContain('dashboard-overdue-purchase-orders');
    expect(ids('viewer', ['purchase_orders:read'], [])).not.toContain(
      'dashboard-overdue-purchase-orders',
    );
    expect(entry('dashboard-overdue-purchase-orders').audience).toEqual({
      anyPermission: ['purchase_orders:read'],
      modules: ['purchase_orders'],
    });
  });

  it("the briefing line: the briefing page's items:update with AI on", () => {
    expect(ids('manager', ['items:update'], ['ai'])).toContain('briefing-overdue-purchase-orders');
    expect(ids('manager', ['items:update'], [])).not.toContain('briefing-overdue-purchase-orders');
    expect(ids('viewer', [], ['ai'])).not.toContain('briefing-overdue-purchase-orders');
    expect(entry('briefing-overdue-purchase-orders').audience).toEqual({
      anyPermission: ['items:update'],
      modules: ['ai'],
    });
  });

  it("the digest's overdue line: whoever the digest sends purchase orders to (purchase_orders:read)", () => {
    // services/digest.ts canReadPo: the purchase order section needs
    // purchase_orders:read; the digest checks no module.
    expect(ids('viewer', ['purchase_orders:read'], [])).toContain('digest-overdue-purchase-orders');
    expect(ids('viewer', [], ['purchase_orders'])).not.toContain('digest-overdue-purchase-orders');
    expect(entry('digest-overdue-purchase-orders').audience).toEqual({
      anyPermission: ['purchase_orders:read'],
    });
  });

  it("the scorecard line: the report's reports:read with Purchase orders on, linked to it", () => {
    expect(ids('viewer', ['reports:read'], ['purchase_orders'])).toContain(
      'supplier-scorecard-on-time',
    );
    expect(ids('viewer', ['reports:read'], [])).not.toContain('supplier-scorecard-on-time');
    expect(ids('viewer', [], ['purchase_orders'])).not.toContain('supplier-scorecard-on-time');
    expect(entry('supplier-scorecard-on-time').audience).toEqual({
      anyPermission: ['reports:read'],
      modules: ['purchase_orders'],
    });
    expect(entry('supplier-scorecard-on-time').link).toEqual({
      href: '/dashboard/reports/supplier-scorecard',
      label: 'Open the supplier scorecard',
    });
    // The page's own gate: reports:read and the report's modules.
    const access = source('apps/web/src/lib/reports/report-access.ts');
    expect(access).toContain("'supplier-scorecard': ['purchase_orders'],");
  });

  it("the phone's Purchase orders line: purchase_orders:read with Purchase orders on, as the drawer's item asks", () => {
    expect(ids('viewer', ['purchase_orders:read'], ['purchase_orders'])).toContain(
      'phone-po-list-expected-date',
    );
    expect(ids('viewer', ['purchase_orders:read'], [])).not.toContain(
      'phone-po-list-expected-date',
    );
    expect(ids('viewer', [], ['purchase_orders'])).not.toContain('phone-po-list-expected-date');
    expect(entry('phone-po-list-expected-date').audience).toEqual({
      anyPermission: ['purchase_orders:read'],
      modules: ['purchase_orders'],
    });
  });

  // Re-pinned by the claims review of #339 (2026-10-06; was: "Receiving on,
  // no permission, as its drawer item and tab ask", audience { modules:
  // ['receiving'] }): the drawer item and tab ask only Receiving, but each
  // ETA is a purchase order the member may read, as slice 2's receiving line
  // already counts it.
  it("the phone's Receive POs line: purchase_orders:read with Receiving on, as the screen's rows ask", () => {
    expect(ids('viewer', ['purchase_orders:read'], ['purchase_orders', 'receiving'])).toContain(
      'phone-receive-expected-date',
    );
    expect(ids('viewer', [], ['purchase_orders', 'receiving'])).not.toContain(
      'phone-receive-expected-date',
    );
    expect(ids('viewer', ['purchase_orders:read'], ['purchase_orders'])).not.toContain(
      'phone-receive-expected-date',
    );
    expect(entry('phone-receive-expected-date').audience).toEqual({
      anyPermission: ['purchase_orders:read'],
      modules: ['receiving'],
    });
    // The screen reads purchase_orders with the member's own session, and
    // the drawer item asks no permission: the rows are what row-level
    // security lets the member read (purchase_orders_select, 0322).
    const receive = source('apps/mobile/app/(drawer)/(tabs)/receive.tsx');
    expect(receive).toContain(".from('purchase_orders')");
    const policy = source('supabase/migrations/0322_quantity_guards_avatar_scope_override_clears.sql');
    expect(policy).toContain("(select public.rls_orgs_with_permission('purchase_orders:read'))");
    const slice2 = RELEASES.find((r) => r.id === 'order-partial-approval-held-2026-10')!;
    expect(slice2.entries.find((e) => e.id === 'receiving-follows-permission')!.audience).toEqual(
      entry('phone-receive-expected-date').audience,
    );
  });

  it("the calendar line: the page's schedule:read or schedule:manage, Schedule on", () => {
    expect(ids('viewer', ['schedule:read'], ['schedule'])).toContain('calendar-current-month');
    expect(ids('manager', ['schedule:manage'], ['schedule'])).toContain('calendar-current-month');
    expect(ids('viewer', [], ['schedule'])).not.toContain('calendar-current-month');
    expect(ids('viewer', ['schedule:read'], [])).not.toContain('calendar-current-month');
  });

  it('the digest line: every member, linked to their notification settings', () => {
    expect(ids('viewer', [], [])).toEqual(['digest-send-time']);
    expect(entry('digest-send-time').audience).toBeUndefined();
    expect(entry('digest-send-time').link).toEqual({
      href: '/dashboard/settings/notifications',
      label: 'Open notification settings',
    });
  });
});

describe('the dates fixes release says only what shipped', () => {
  const all = () =>
    [
      release().title,
      release().summary,
      ...release().entries.flatMap((e) => [
        e.title,
        e.whatChanged,
        e.whyItMatters,
        e.howItAffectsYou,
        e.whatToDo,
      ]),
    ].join('\n');

  it('says the phone changes come with the latest update, and how to load it', () => {
    // Re-pinned by the review of #338 (2026-10-06; was: "... the Purchase
    // orders and Receive POs screens"): the summary also says the phone's
    // Receive POs overdue count comes with the update, within 500 characters.
    expect(release().summary).toContain(
      'In the mobile app, after the latest update, Purchase orders and Receive POs show each expected date as it was set, and Receive POs counts overdue ones as the web does.',
    );
    for (const id of ['phone-po-list-expected-date', 'phone-receive-expected-date']) {
      expect(entry(id).whatChanged, id).toContain(
        'In the mobile app, after the latest update, it shows the date that was set.',
      );
      expect(entry(id).whatToDo, id).toBe(
        'Close the app completely and open it again to load the latest update.',
      );
    }
    expect(entry('phone-receive-overdue').whatChanged).toContain(
      'In the mobile app, after the latest update, a purchase order counts as overdue once its expected date has passed',
    );
    expect(entry('phone-receive-overdue').whatToDo).toBe(
      'Close the app completely and open it again to load the latest update.',
    );
    // The web lines need no update.
    for (const id of [
      'dashboard-overdue-purchase-orders',
      'briefing-overdue-purchase-orders',
      'digest-overdue-purchase-orders',
      'supplier-scorecard-on-time',
    ]) {
      expect(entry(id).whatToDo, id).toBe('No action needed.');
      expect(entry(id).whatChanged, id).not.toContain('mobile app');
    }
  });

  it('states the rule once, as the code decides it: overdue or late only after the expected date, in the organization zone', () => {
    expect(release().summary).toContain(
      "A purchase order now counts as overdue only once its expected date has passed in your organization's time zone, and a delivery received on its expected date counts as on time.",
    );
    for (const id of [
      'phone-receive-overdue',
      'dashboard-overdue-purchase-orders',
      'briefing-overdue-purchase-orders',
      'digest-overdue-purchase-orders',
    ]) {
      expect(entry(id).whatChanged, id).toContain(
        "once its expected date has passed in your organization's time zone",
      );
    }
    expect(entry('supplier-scorecard-on-time').whatChanged).toContain(
      "only when it is received after its expected date, in your organization's time zone",
    );
    // Every surface decides it through core's one rule.
    const core = source('packages/core/src/time/calendar-date.ts');
    expect(core).toContain('export function isPastExpectedDay(');
    expect(core).toContain('export function pastExpectedDayCutoff(');
    expect(source('apps/web/src/server/services/purchase-orders.ts')).toContain(
      "lt('expected_at', cutoff)",
    );
    // Re-pinned by the review of #338 (2026-10-06; was: isPastExpectedDay per
    // row): the same rule, the organization's day worked out once per list.
    expect(source('apps/web/src/server/services/digest.ts')).toContain(
      'const isPast = pastExpectedDayTest(clock.now, clock.timeZone);',
    );
    expect(source('apps/web/src/server/services/digest.ts')).toContain('isOverdue: isPast(r.expected_at),');
    expect(source('apps/web/src/server/services/reports.ts')).toContain(
      'if (!isPastExpectedDay(po.expected_at, po.received_at, timeZone)) {',
    );
    // Re-pinned by the review of #338 (2026-10-06; was: isPastExpectedDay per
    // purchase order): the same rule, the organization's day worked out once.
    expect(source('apps/mobile/src/lib/receive-overdue.ts')).toContain(
      'const isPast = pastExpectedDayTest(now, timeZone);',
    );
    expect(source('packages/core/src/time/calendar-date.ts')).toContain(
      'return pastExpectedDayTest(at, timeZone)(expectedAt);',
    );
  });

  it('names the overdue counts the way each screen does', () => {
    const receive = source('apps/mobile/app/(drawer)/(tabs)/receive.tsx');
    expect(receive).toContain("` · ${overdueCount} OVERDUE`");
    expect(entry('phone-receive-overdue').whatChanged).toContain(
      "In US time zones, the mobile app's Receive POs screen counted a purchase order as overdue",
    );
    const dashboard = source('apps/web/src/app/(dashboard)/dashboard/page.tsx');
    expect(dashboard).toContain(
      "title: `${poOverdueCount} overdue purchase order${poOverdueCount === 1 ? '' : 's'}`,",
    );
    expect(entry('dashboard-overdue-purchase-orders').whatChanged).toContain(
      "In US time zones, the dashboard's list of what needs attention counted a purchase order as overdue",
    );
    const insights = source('apps/web/src/server/services/insights.ts');
    expect(insights).toContain("'overdue inbound PO'");
    const briefingPage = source('apps/web/src/app/(dashboard)/dashboard/insights/page.tsx');
    expect(briefingPage).toContain('Today&apos;s briefing');
    // Re-pinned by the review of #338 (2026-10-06; was: "Today's briefing and
    // the morning briefing notification" counted from the day before): the
    // notification runs at 13:00 UTC on weekdays, 6 AM Pacific, so it counted
    // a purchase order due that same day; only the Insights page, opened after
    // 5 PM, counted it from the evening before.
    // Re-pinned by the claims review of #339 (2026-10-06; was: "... from the
    // evening before its expected date, and ..."): midnight UTC is the
    // afternoon in Alaska and Hawaii, and 4 PM Pacific in winter, so the line
    // says "late in the day before" with the Pacific times.
    expect(entry('briefing-overdue-purchase-orders').whatChanged).toContain(
      "Today's briefing counted a purchase order as an overdue inbound PO from late in the day before its expected date (from 5 PM Pacific time, 4 PM in winter), and the morning briefing notification counted it on its expected date.",
    );
    const digest = source('apps/web/src/lib/email/es/families/digest.ts');
    expect(digest).toContain("`${plural(overdueTotal, 'purchase order')} overdue`");
    const scorecard = source('apps/web/src/app/(dashboard)/dashboard/reports/supplier-scorecard/page.tsx');
    expect(scorecard).toContain('<TableHead className="text-right">On-time</TableHead>');
    // The page's own note says the rule, not the old column comparison.
    expect(scorecard).not.toContain('received_at ≤ expected_at');
    expect(scorecard.replace(/\s+/g, ' ')).toContain(
      'On-time = received on or before the expected date (the day it was received, in your organization&apos;s time zone)',
    );
  });

  it('names the screens and the ETA the way the phone does', () => {
    const list = source('apps/mobile/src/screens/purchase-orders.tsx');
    expect(list).toContain('title="Purchase"');
    expect(list).toContain('`ETA ${formatCalendarDate(po.expected_at)}`');
    const receive = source('apps/mobile/app/(drawer)/(tabs)/receive.tsx');
    expect(receive).toContain('<SmallStat label="ETA" value={etaText} mono />');
    const registry = source('packages/core/src/modules/registry.ts');
    expect(registry).toContain("label: 'Receive POs', href: '/receive'");
  });

  it('describes the calendar as the page now works: the month in the organization zone, and Today drops the month', () => {
    const page = source('apps/web/src/app/(dashboard)/dashboard/schedule/page.tsx');
    expect(page).toContain('const today = zonedParts(new Date(), timeZone);');
    const calendar = source('apps/web/src/components/schedule/schedule-calendar.tsx');
    expect(calendar).toContain("params.delete('m');");
    expect(entry('calendar-current-month').whatChanged).toContain(
      'opening the team calendar or pressing Today showed the next month',
    );
  });

  it('quotes the card as it read, and says it now gives the footer time', () => {
    const controls = source('apps/web/src/components/settings/digest-controls.tsx');
    expect(controls).not.toContain('every Monday morning');
    expect(controls).toContain("Sent {scheduleLabel}, in your workspace's time zone.");
    expect(entry('digest-send-time').whatChanged).toContain('said it is sent every Monday morning');
    expect(entry('digest-send-time').whatChanged).toContain(
      "the same time the digest email's footer gives",
    );
  });

  it('claims nothing it cannot stand behind: no numbers, no promises, no word for a recorded quantity', () => {
    expect(all()).not.toMatch(/\bbooks?\b|%|guarantee|always|never|instantly|verified/i);
  });

  // Publish re-read (docs/whats-new-dates-link-submit, 2026-10-06), against
  // the code on main and what readers saw before the fixes.
  it('says only what happened: no weekly digest has been sent, the old ETA was a day early, and the calendar ran ahead in US zones', () => {
    // No weekly digest has been sent yet (each Monday run stopped before
    // sending until #326, and the first run with it is 2026-10-12, after
    // #338), so the line says what a preview counted and what the Monday
    // digest would have counted, never that a digest listed anything.
    const digest = entry('digest-overdue-purchase-orders');
    // Re-pinned by the claims review of #339 (2026-10-06; was: "... from the
    // evening before its expected date: a preview sent that evening counted
    // it, ..." and "..., or the evening before."): "late in the day before",
    // as the other lines say it.
    expect(digest.whatChanged).toContain(
      'counted a purchase order as overdue from late in the day before its expected date (from 5 PM Pacific time, 4 PM in winter): a preview sent then counted it, and the Monday digest would have counted one expected that Monday.',
    );
    expect(`${digest.whatChanged} ${digest.whyItMatters}`).not.toMatch(
      /Monday's digest listed|the Monday it was sent/,
    );
    expect(digest.whyItMatters).toBe(
      'A digest could count a purchase order as overdue on the day it was due, or late in the day before.',
    );
    const weekly = RELEASES.find((r) => r.id === 'weekly-digest-and-fixes-2026-10')!;
    expect(weekly.entries[0]!.whatChanged).toContain('so no weekly digest was ever sent');
    expect(source('apps/web/vercel.json')).toContain('"schedule": "0 14 * * 1"');
    // Before #335's update the Receive POs screen printed the ETA a day
    // early, so the why does not lean on the ETA a reader saw.
    // Re-pinned by the claims review of #339 (2026-10-06; was: "On the
    // evening before a purchase order was due, ..."): "Late in the day
    // before", true in every US zone.
    expect(entry('phone-receive-overdue').whyItMatters).toBe(
      'Late in the day before a purchase order was due, the screen could already count it as overdue.',
    );
    // The server's month ran ahead of the organization's only west of UTC.
    expect(entry('calendar-current-month').whatChanged).toMatch(
      /^In US time zones, late in the day on the last day of a month, /,
    );
  });
});

// Claims review of #339 (2026-10-06), against the code on main.
describe('the dates fixes release says what a reader saw, in every US zone', () => {
  it("the calendar line says only that the calendar opened on the next month: the next month's grid still showed today, unless that month began on a Sunday", () => {
    // The grid is 42 days from the Sunday on or before the 1st, events load
    // for the whole grid, and a day outside the month is only shaded, so on
    // a month's last day the next month's first row still held today and its
    // events. "today's events were a month away" was not true at most
    // month-ends (Sep 30 2026 opened October, whose grid starts Sun Sep 27).
    const calendar = source('apps/web/src/components/schedule/schedule-calendar.tsx');
    // Re-pinned by small fixes slice 8 (the calendar in the organization's time
    // zone): the grid is still the 42 days from the Sunday on or before the
    // 1st, now counted in UTC calendar days, and the page still reads events
    // for the whole grid (its range now padded two days each side), so the
    // claim this line was checked against still holds.
    expect(calendar).toContain('const d = new Date(Date.UTC(year, month - 1, 1 - firstWeekday + i));');
    expect(calendar).toContain('for (let i = 0; i < 42; i++) {');
    // The out-of-month shade moved to the redesign's sunk token (P4.F2, W-WS-04); the
    // day is still only shaded, never hidden, so its events still show.
    expect(calendar).toContain("!inMonth && 'bg-sunk',");
    const page = source('apps/web/src/app/(dashboard)/dashboard/schedule/page.tsx');
    expect(page).toContain('const events = await svc.listInRange(rangeFrom, rangeTo);');
    expect(entry('calendar-current-month').whyItMatters).toBe(
      'Late that day, the calendar opened on the next month instead of the current one.',
    );
    expect(entry('calendar-current-month').whyItMatters).not.toMatch(/a month away|events/);
  });

  it('no zone-generic line says "evening": midnight UTC is the afternoon in Alaska and Hawaii, and 4 PM Pacific in winter', () => {
    for (const e of release().entries) {
      const text = `${e.whatChanged} ${e.whyItMatters} ${e.howItAffectsYou}`;
      expect(text, e.id).not.toMatch(/evening/i);
    }
    for (const id of [
      'phone-receive-overdue',
      'dashboard-overdue-purchase-orders',
      'briefing-overdue-purchase-orders',
      'digest-overdue-purchase-orders',
    ]) {
      expect(entry(id).whatChanged, id).toContain('(from 5 PM Pacific time, 4 PM in winter)');
    }
  });

  it('the digest setting is matched to the footer of the next digest email, as the card and a Monday email compute them', () => {
    // The card names the NEXT run; a Monday email's footer names its own run
    // ('this-week') and a preview's the next. From the last Monday run before
    // a clock change until the first run after it, the card and the last
    // Monday email differ (Oct 26 2026: "7:00 AM PDT" in that email, "6:00 AM
    // PST" on the card from 14:00Z).
    const settings = source('apps/web/src/app/(dashboard)/dashboard/settings/notifications/page.tsx');
    expect(settings).toContain("digestScheduleLabel(org?.timezone, digestSendAt(new Date(), 'next'))");
    const email = source('apps/web/src/lib/email/es/families/digest.ts');
    expect(email).toContain("digestSendAt(now, preview ? 'next' : 'this-week')");
    expect(entry('digest-send-time').howItAffectsYou).toBe(
      'The setting gives the same day and time as the footer of the next digest email.',
    );
  });
});
