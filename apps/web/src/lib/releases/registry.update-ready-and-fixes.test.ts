import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  MODULE_REGISTRY,
  PERMISSIONS,
  type ModuleId,
  type Release,
  type ReleaseViewer,
} from '@stockpilot/core';

import { computeSeenViewedMap } from '@/lib/onboarding/announcement-logic';
import { ANNOUNCEMENTS } from '@/lib/onboarding/announcements';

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
 * docs/whats-new-2026-11-02: one release for the phone update of 2026-11-02
 * (EAS update group c5b4d663, runtime 1.4.0) and the web changes live since
 * the last What's New (web build 66b26fd665c1). The phone app asks before it
 * restarts for an update (B44 #418, whose draft release,
 * mobile-app-asks-before-restarting, is folded into this one and removed), the
 * phone fixes of B10 #403 and B60 #420, Overview's approvals row (B11 Part 1
 * #422), the plain sentences of S16 #421 on the web, and #431's fallback entry
 * for S27a's Integrations page (due with this batch, as its part b has not
 * deployed). It needs a web deploy only.
 *
 * Its own file, so the release tests other open branches edit stay as they
 * are. These tests pin what a published release must hold (when it was
 * published, who it reaches, the notice and the old phone builds' list), the
 * phone's own words for the update message, and the audiences as written,
 * with the checks they rest on.
 */
const ID = 'update-ready-and-fixes-2026-11';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;

const everyone: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
/** A member who holds no permission and no module. */
const member: ReleaseViewer = { role: 'viewer', permissions: [], enabledModules: [] };
/**
 * Added when main was merged in after #461 and #471 (2026-11-02): three
 * releases published that day are dated later than this one (04:21Z) and sit
 * above it: authenticator-code-requests-2026-11 (15:43Z, every member),
 * integration-retries-2026-11 (15:42Z, whoever manages integrations with the
 * Integrations module on) and lists-delivery-sites-and-fixes-2026-11 (05:53Z,
 * every member). releaseRegistrySchema keeps dates from increasing down the
 * list, so this release is fourth, directly above the export fixes release. A
 * test that expects it to be a reader's notice, or first in an old phone
 * build's list, reads or sees those three first (a read of a release a reader
 * is not told changes nothing).
 */
const NEWER_IDS = [
  'authenticator-code-requests-2026-11',
  'integration-retries-2026-11',
  'lists-delivery-sites-and-fixes-2026-11',
];
/**
 * Added by docs/whats-new-2026-11-02d (2026-11-02): the Export items, phone
 * update, clearer web messages and QW1 releases, published later still, at
 * the top. All four reach every member (each has an entry with no
 * audience), so they are read or seen with the releases below them.
 */
const NIGHT_IDS = [
  'export-items-permission-2026-11',
  'mobile-app-fixes-2026-11-02',
  'clearer-web-messages-2026-11',
  'invites-calendar-record-pages-2026-11',
];
/**
 * Added by docs/whats-new-2026-11-02c (2026-11-02): the web fixes and archived
 * charters releases, published later that evening, sit above NEWER_IDS and
 * reach an owner. They are read with NEWER_IDS (newerReads), so the web notice
 * these tests check is the one it checked before. On the phone, only
 * closedAfterLater has seen them: each earlier phone state closed before they
 * were published (changed in the review round of this branch; was: stamped
 * seen in every phone state).
 */
const LATER_IDS = ['web-fixes-2026-11-02', 'archived-charters-2026-11'];
/**
 * Added by docs/whats-new-2026-11-05 (2026-11-05): the S2 release, published
 * later still, at the top, above NIGHT_IDS. It reaches whoever approves
 * orders or picks where Orders is on (an owner with every permission and
 * module here), not a member with no permission, so it is kept apart from
 * NIGHT_IDS, which reach both readers.
 */
// Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: the S2 release alone): the count sheet release (#492) is published later still, at the top. Like the S2 release it reaches an owner with every permission and module and not a member with no permission, so it is kept in this list, read by the owner and stamped seen on each phone with it.
// Re-pinned by feat/order-add-all (2026-11-10; was: the count sheet and S2 releases): the Add all release is published later still, at the top. It reaches an owner with every permission and module, not a member with no permission, so it is kept with these two.
const S2_IDS = [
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
  // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations or schedule events with those modules on (owners and admins, and managers for its schedule entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
  // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers with those modules on, or the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
  // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (every role by default; not a member with no permission), an owner with every permission included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
  // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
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
];
// Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: LATER_IDS and NEWER_IDS): the releases in NIGHT_IDS are published later still, at the top, reach both readers here, and are read with them.
// Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: without S2_IDS): the S2 release is published later, at the top, reaches an owner, and is read with them.
const newerReads = [...S2_IDS, ...NIGHT_IDS, ...LATER_IDS, ...NEWER_IDS].map((id) => ({
  release_id: id,
  // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: revision 1): the API key audit release is re-announced as revision 2, so a read of it is recorded at revision 2.
  // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: id === 'api-key-audit-2026-11' ? 2 : 1): the emptied fields and schedule completion release is re-announced as revision 2, so a read of it is recorded at revision 2.
  revision:
    id === 'api-key-audit-2026-11' || id === 'emptied-fields-and-schedule-completion-2026-11'
      ? 2
      : 1,
  dismissed_at: null,
  opened_at: '2026-11-02T17:40:00Z',
  read_at: '2026-11-02T17:40:00Z',
}));

/**
 * Added in the review round after that merge (2026-11-02). Every phone build's
 * What's New is the old list (GET /api/v1/me/announcements): at most three
 * unseen releases, newest first, and every way of closing it posts all:true,
 * which stamps every published release as seen. So what a phone shows depends
 * on when it last closed What's New, as each close stamped the releases
 * published then.
 */
const PUBLISHED_IDS = RELEASES.filter((r) => r.status === 'published').map((r) => r.id);
/** A phone's seen map after a close, with these releases stamped. */
const phoneSeen = (ids: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(ids.map((id) => [id, { at: '2026-11-02T00:00:00Z', outcome: 'seen' }]));
/** The published releases below this one. */
const OLDER_IDS = PUBLISHED_IDS.filter(
  // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without NIGHT_IDS): the releases in NIGHT_IDS are published later, at the top.
  // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: without S2_IDS): the S2 release is published later, at the top.
  (id) =>
    id !== ID &&
    !NEWER_IDS.includes(id) &&
    !LATER_IDS.includes(id) &&
    !NIGHT_IDS.includes(id) &&
    !S2_IDS.includes(id),
);
// Re-pinned in the review round of docs/whats-new-2026-11-02d (2026-11-02; was: without NIGHT_IDS): each phone state below also has the releases in NIGHT_IDS stamped, so its list shows where this release falls among the releases published before them, as it did before they were published. unseenNight() takes them out again for the phone that has not yet seen them.
// Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: without S2_IDS): each phone state below also has the S2 release stamped, so its list shows where this release falls among the releases published before it, as it did before it was published. unseenNight() leaves it stamped, so the phone that has not yet seen NIGHT_IDS lists what it listed before.
/** Closed What's New before #461 went live (about 15:33Z): only the older releases. */
const closedBefore461 = phoneSeen([...OLDER_IDS, ...NIGHT_IDS, ...S2_IDS]);
/** Closed it between #461 and #471 (about 17:33Z): the lists release too. */
const closedBefore471 = phoneSeen([
  ...OLDER_IDS,
  'lists-delivery-sites-and-fixes-2026-11',
  ...NIGHT_IDS,
  ...S2_IDS,
]);
// Re-pinned in the review round of docs/whats-new-2026-11-02c (2026-11-02; was: every published release but this one): the two releases in LATER_IDS were published after this phone closed, so they are unseen; closedAfterLater is the phone that has seen every release but this one.
/** Closed it after #471 went live, before the releases in LATER_IDS: NEWER_IDS too. */
const closedAfter471 = phoneSeen([...OLDER_IDS, ...NEWER_IDS, ...NIGHT_IDS, ...S2_IDS]);
/**
 * Added in the review round of docs/whats-new-2026-11-02c (2026-11-02): closed
 * it after the releases in LATER_IDS were published (20:42Z): every published
 * release but this one.
 */
const closedAfterLater = phoneSeen(PUBLISHED_IDS.filter((id) => id !== ID));
/**
 * Added in the review round of docs/whats-new-2026-11-02d (2026-11-02): the
 * same phone state before the releases in NIGHT_IDS were seen (they were
 * published from 22:29Z).
 */
const unseenNight = (seen: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(seen).filter(([id]) => !NIGHT_IDS.includes(id)));

/** A file in the repository, as written. */
const REPO = resolve(__dirname, '../../../../..');
const repoFile = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
/** A source file under apps/web/src, as written. */
const source = (rel: string) => repoFile(`apps/web/src/${rel}`);
/** A file in the mobile app, as written. */
const phone = (rel: string) => repoFile(`apps/mobile/${rel}`);

const DASHBOARD_APP_DIR = resolve(__dirname, '../../app/(dashboard)');
/** '/dashboard/orders?status=x' -> does app/(dashboard)/dashboard/orders/page.tsx exist? */
function pageExistsFor(href: string): boolean {
  const path = href.split('?')[0]!.replace(/\/+$/, '');
  return existsSync(resolve(DASHBOARD_APP_DIR, `.${path}`, 'page.tsx'));
}

/** A string constant a source file exports, as written there. */
function exportedString(file: string, name: string): string {
  const m = file.match(new RegExp(`export const ${name} =\\s*'([^']*)';`));
  if (!m) throw new Error(`${name} is not exported as a string`);
  return m[1]!;
}

/** Every string a reader can see in the release. */
function readerText(r: Release): string[] {
  return [
    r.title,
    r.summary,
    ...r.entries.flatMap((e) => [
      e.title,
      e.area ?? '',
      e.whatChanged,
      e.whyItMatters,
      e.howItAffectsYou,
      e.whatToDo,
      e.link?.label ?? '',
    ]),
  ];
}

/** The lines about the mobile app, and the lines about the web. */
const PHONE_ENTRIES = [
  'update-ready-message',
  'app-text-size-tabs-lists-buttons',
  'app-po-received-cancelled-words',
  'app-order-current-after-refusal',
  'app-says-why-a-save-failed',
  'app-integrations-access-denied',
  'app-clears-other-workspace-again',
];
const WEB_ENTRIES = [
  'overview-approvals-follow-permission',
  'web-unexpected-failure-plain-sentence',
  'bulk-isbn-unreadable-file',
  'ai-assistant-web-message-too-long',
  'integrations-unsaved-changes-say-so',
];
/** The one line with a link, and where it goes. */
const INTEGRATIONS_LINK = { href: '/dashboard/settings/integrations', label: 'Open Integrations' };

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
describe('the update-ready-and-fixes release', () => {
  // Renamed when main was merged in after #461 and #471 (2026-11-02; was: "is published once, at the top, ...", with ID at RELEASES[0]): the three releases in NEWER_IDS are dated later and sit above it. Claim kept: published once, at revision 1, with the B44 draft folded in and no draft left.
  it('is published once, directly below the lists-delivery-sites-and-fixes release and above the export fixes release, at revision 1, with the B44 draft folded in and no draft left', () => {
    // Re-pinned when main was merged in after #461 and #471 (2026-11-02; was: RELEASES[0]): the three newer releases take 0 to 2, so this one is at 3.
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: every pinned position four places higher): the Export items, phone update, clearer web messages and QW1 releases are published at the top, so every position below them moves down by four.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: every pinned position one place higher): the S2 release is published at the top, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: every pinned position one place higher): the count sheet release is published at the top, so every position below it moves down by one.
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
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: every pinned position one place higher): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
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
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    expect(RELEASES[148]?.id).toBe(ID);
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: slice(31, 34)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(46, 49)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(47, 50)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(48, 51)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(49, 52)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: .slice(36, 39)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(53, 56)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(54, 57)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(56, 59)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(57, 60)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one place higher): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(98, 101)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES.slice(145, 148).map((r) => r.id)).toEqual(NEWER_IDS);
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: every pinned position one place higher): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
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
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().audience).toBeUndefined();
    // The draft's id is gone and is not reused; a draft never left the
    // server, so no reader's state names it.
    expect(RELEASES.map((r) => r.id)).not.toContain('mobile-app-asks-before-restarting');
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual([
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: the filtered counts phone release as the second draft): it is published, and the N93 phone draft is the one draft after the Liquid Glass placeholder.
      'liquid-glass-2026-11',
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: the N93 phone draft as the one draft after the Liquid Glass placeholder): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is published and only the placeholder is a draft.
    ]);
  });

  it('is dated on a whole minute in the past, after the web build was live and the phone update was published, and after every release below it', () => {
    const at = Date.parse(release().publishedAt);
    expect(release().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    // Web build 66b26fd665c1 went live at 02:52:02Z; the update group was
    // published at 04:02Z.
    expect(at).toBeGreaterThan(Date.parse('2026-11-02T02:52:02Z'));
    expect(at).toBeGreaterThan(Date.parse('2026-11-02T04:02:00Z'));
    expect(at).toBeLessThanOrEqual(Date.now());
    // Re-pinned when main was merged in after #461 and #471 (2026-11-02; was: RELEASES.slice(15)): this release is at 3, so the releases below it start at 4; the three above it are dated later.
    // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: every pinned position four places higher): the Export items, phone update, clearer web messages and QW1 releases are published at the top, so every position below them moves down by four.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: every pinned position one place higher): the S2 release is published at the top, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: every pinned position one place higher): the count sheet release is published at the top, so every position below it moves down by one.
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
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: slice(35)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(51)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(52)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(53)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(54)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(55)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(58)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(59)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(61)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(62)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES.slice(65)): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(102)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    for (const r of RELEASES.slice(149)) {
      expect(at, r.id).toBeGreaterThan(Date.parse(r.publishedAt));
    }
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: every pinned position one place higher): the S2 release is published at the top, so every position below it moves down by one.
    // Re-pinned by feat/order-add-all (2026-11-10; was: every pinned position one place higher): the Add all release is published at the top, so every position below it moves down by one.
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
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: slice(31, 34)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(46, 49)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(47, 50)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(48, 51)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(49, 52)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: .slice(36, 39)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(53, 56)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(54, 57)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(56, 59)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(57, 60)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one place higher): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(97, 100)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    for (const r of RELEASES.slice(144, 147)) {
      expect(Date.parse(r.publishedAt), r.id).toBeGreaterThan(at);
    }
  });

  it('has a line for each change, most widely noticed first, with unique ids, at most twelve, and every link opening a page that exists for an audience', () => {
    const ids = release().entries.map((e) => e.id);
    expect(ids).toEqual([
      'update-ready-message',
      'app-text-size-tabs-lists-buttons',
      'overview-approvals-follow-permission',
      'app-po-received-cancelled-words',
      'app-order-current-after-refusal',
      'app-says-why-a-save-failed',
      'web-unexpected-failure-plain-sentence',
      'bulk-isbn-unreadable-file',
      'ai-assistant-web-message-too-long',
      'app-integrations-access-denied',
      'app-clears-other-workspace-again',
      'integrations-unsaved-changes-say-so',
    ]);
    expect([...PHONE_ENTRIES, ...WEB_ENTRIES].sort()).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeLessThanOrEqual(12);
    for (const e of release().entries) {
      if (!e.link) continue;
      expect(pageExistsFor(e.link.href), e.id).toBe(true);
      expect(e.audience, e.id).toBeDefined();
    }
    // One line links: #431's fallback entry, to the Integrations page.
    expect(
      release()
        .entries.filter((e) => e.link)
        .map((e) => [e.id, e.link]),
    ).toEqual([['integrations-unsaved-changes-say-so', INTEGRATIONS_LINK]]);
    expect(pageExistsFor(INTEGRATIONS_LINK.href)).toBe(true);
    // S4's line (bundle-required-component) is held until its lab walk.
    expect(ids).not.toContain('bundle-required-component');
  });

  // Renamed when main was merged in after #461 and #471 (2026-11-02; was: "reaches every member and is the first notice for each with nothing read; an old phone build shows ...", with nothing read or seen): the authenticator code and lists-delivery-sites-and-fixes releases, dated later, reach every member and come first. Claim kept: every member is told it, and an old phone build shows its title and summary, with the Integrations button only for a reader that line reaches.
  // Renamed again in the review round after that merge (2026-11-02; was: "...; an old phone build shows its title and summary once they are seen, ...", with only the three newer releases seen): only a phone that closed What's New after #471 went live has every newer release seen, so the phone half now says so and uses that phone's seen map. The phone list of every other phone is pinned in the next test.
  it("reaches every member and is the notice for each once the newer releases are read; a phone that closed What's New after they were published lists only it, with its title and summary, and the Integrations button only for a reader that line reaches", () => {
    const told = (v: ReleaseViewer) =>
      visibleReleases(RELEASES, v)
        .find((r) => r.id === ID)
        ?.entries.map((e) => e.id) ?? [];
    expect(told(everyone)).toEqual(release().entries.map((e) => e.id));
    // The two lines with no audience reach a member with no permission.
    expect(told(member)).toEqual(['update-ready-message', 'app-text-size-tabs-lists-buttons']);
    // Re-pinned when main was merged in after #461 and #471 (2026-11-02; was: ID with nothing read, and ID first on an old phone build with nothing seen): the three newer releases come first; once they are read or seen, this one is the notice and first in the list.
    for (const v of [everyone, member]) {
      expect(buildReleaseList(RELEASES, v, newerReads, null).latestUnread?.id, v.role).toBe(ID);
    }
    // The phone's list takes its button from the first line with a link that
    // the reader is told.
    // Re-pinned in the review round of docs/whats-new-2026-11-02c (2026-11-02; was: closedAfter471): the phone that has seen every newer release is now closedAfterLater.
    expect(legacyAnnouncementsFor(RELEASES, everyone, closedAfterLater)).toEqual([
      {
        id: ID,
        date: '2026-11-02',
        title: release().title,
        body: release().summary,
        cta: INTEGRATIONS_LINK,
      },
    ]);
    expect(legacyAnnouncementsFor(RELEASES, member, closedAfterLater)).toEqual([
      {
        id: ID,
        date: '2026-11-02',
        title: release().title,
        body: release().summary,
      },
    ]);
    // Every phone build with What's New hides that button: the Integrations
    // page has no phone screen of its own, so the rewrite sends it home.
    expect(phone('src/components/onboarding/whats-new.tsx')).toContain(
      "const showCta = !!cta && rewriteWebPath(cta.href) !== '/';",
    );
    const rewrite = phone('src/lib/web-path-rewrite.ts');
    expect(rewrite).not.toMatch(/settings/);
    expect(rewrite).toContain("{ re: /^\\/dashboard(\\/.*)?$/, to: () => '/' },");
    // Publishing it changes what clients observe.
    expect(ANNOUNCEMENTS.map((a) => a.id)).toContain(ID);
    expect(registryFingerprint(RELEASES)).toContain(`${ID}@1:published`);
    expect(registryFingerprint(RELEASES)).not.toBe(
      registryFingerprint(RELEASES.filter((r) => r.id !== ID)),
    );
  });

  // Added in the review round after the merge with main (2026-11-02). Dated
  // 04:21Z, this release is fourth, and a phone lists at most three unseen
  // releases, so a phone that has seen none of the three newer ones never
  // shows it to a member all three reach, and any close stamps it seen. This
  // pins that cost of keeping the date, and where it is a later slide.
  it('on a phone, is never shown to a member all three newer releases reach whose phone has seen none of them, is a later slide for the others, and is stamped seen by any close', () => {
    // Every phone build reads and closes the old list, never /api/v1/me/releases,
    // and every close posts all:true, which the route answers by stamping every
    // published release.
    const whatsNew = phone('src/components/onboarding/whats-new.tsx');
    expect(whatsNew).toMatch(
      /void recordAnnouncementsSeen\(\s*items\.map\(\(i\) => i\.id\),\s*outcome,\s*true,\s*\);/,
    );
    const transport = phone('src/lib/announcements.ts');
    expect(transport).toContain("api<{ items: AnnouncementItem[] }>('/api/v1/me/announcements')");
    expect(transport).toContain(
      "await api('/api/v1/me/announcements', { method: 'POST', body: { ids, outcome, all } });",
    );
    expect(transport).not.toContain('/me/releases');
    const route = source('app/api/v1/me/announcements/route.ts');
    expect(route).toContain(
      '{ items: legacyAnnouncementsFor(RELEASES, releaseViewerFor(ctx), viewed) },',
    );
    expect(route).toContain("RELEASES.filter((r) => r.status === 'published').map((r) => r.id),");

    const listed = (v: ReleaseViewer, seen: Record<string, unknown>) =>
      legacyAnnouncementsFor(RELEASES, v, seen).map((a) => a.id);
    /** The seen map after the phone shows this list and is closed in any way. */
    const close = (v: ReleaseViewer, seen: Record<string, unknown>) =>
      computeSeenViewedMap(
        seen,
        listed(v, seen),
        'seen',
        true,
        PUBLISHED_IDS,
        '2026-11-02T19:00:00Z',
      );
    const [authenticator, retries, lists] = NEWER_IDS as [string, string, string];

    // A member all three reach (whoever manages integrations with the
    // Integrations module on, here an owner with every permission and module).
    // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: slice(0, 4)): the web fixes and archived charters releases are published later, at the top.
    expect(
      visibleReleases(RELEASES, everyone)
        .map((r) => r.id)
        // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: slice(2, 6)): the releases in NIGHT_IDS are published later, at the top.
        // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: slice(6, 10)): the S2 release is published later, at the top, and reaches this member.
        // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: slice(7, 11)): the count sheet release is published later, at the top, and reaches this member.
        // Re-pinned by feat/order-add-all (2026-11-10; was: slice(8, 12)): the Add all release is published later, at the top, and reaches this member.
        // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: slice(9, 13)): the returns request and names release is published later, at the top, and reaches this member.
        // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: slice(10, 14)): the phone appearance and returns release is published later, at the top, and reaches every member.
        // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: .slice(11, 15)): the AI Assistant and not found releases are published later, at the top, and reach an owner (the Release count release reaches staff and viewers only), so these move down by two.
        // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: .slice(13, 17)): the emailed links release is published later, at the top, and reaches every member, so these move down by one.
        // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: .slice(14, 18)): the phone authenticator code release reaches every member and the access check release reaches this owner, so these move down by two.
        // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: .slice(16, 20)): the order request alerts release is published later, at the top, and reaches this owner, so these move down by one.
        // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: .slice(17, 21)): the phone screens by access release is published later, at the top, and reaches every member, so these move down by one.
        // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: .slice(18, 22)): the count read rule and email change releases are published later, at the top, and both reach this owner, so these move down by two.
        // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: .slice(20, 24)): the settings and module check releases are published later, at the top, and both reach this owner, so these move down by two.
        // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: .slice(22, 26)): the navigation release is published later, at the top, so these move down by one.
        // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: .slice(23, 27) of the visible releases): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: .slice(24, 28) of the visible releases): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: .slice(25, 29) of the visible releases): the authenticator set-up release is published at the top, below the Liquid Glass draft, and reaches every member, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: .slice(26, 30) of the visible releases): the delete account release is published at the top, below the Liquid Glass draft, and reaches every member, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: .slice(28, 32) of the visible releases): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, and reaches this owner, so every position below it moves down by one.
        // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: slice(29, 33)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: .slice(30, 34) of the visible releases): the receiving release is published at the top, below the Liquid Glass draft, and reaches this owner, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: .slice(31, 35) of the visible releases): the export, receipt and access release is published at the top, below the Liquid Glass draft, and reaches this owner, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(32, 36) of the visible releases): the count start access check release is published at the top, below the Liquid Glass draft, and reaches this owner, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: .slice(33, 37)): the phone authenticator set-up release is published at the top of the list every member is shown, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: .slice(34, 38)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: .slice(37, 41)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: .slice(38, 42)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: .slice(40, 44)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: .slice(41, 45)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
        // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: .slice(46, 50)): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
        // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: .slice(47, 51): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-count-screen-large-text (2026-12-02; was: .slice(52, 56)): the open cycle count at the largest text sizes release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-paused-key-list (2026-12-02; was: .slice(55, 59)): the paused key list release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by wn/whats-new-1210d (2026-12-10; was: .slice(95, 99)): two more releases are published above these (the PO import review release and the filtered counts phone release), so the slice moves down by two.
        // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(97, 101)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
        .slice(143, 147),
    ).toEqual([...NEWER_IDS, ID]);
    // Re-pinned in the review round of docs/whats-new-2026-11-02c (2026-11-02; was: NEWER_IDS before #461, [authenticator, retries, ID] before #471, [ID] after #471): the two releases in LATER_IDS, published later and unseen on each of these phones, reach this member and come first.
    const [webFixes, charters] = LATER_IDS as [string, string];
    // Phone last closed before #461 went live (about 15:33Z): the two later
    // releases and the authenticator code release fill the list, and the
    // close stamps this one, never shown.
    expect(listed(everyone, closedBefore461)).toEqual([webFixes, charters, authenticator]);
    expect(close(everyone, closedBefore461)[ID]).toBeTruthy();
    expect(listed(everyone, close(everyone, closedBefore461))).toEqual([]);
    // Last closed between #461 and #471 (about 17:33Z): never shown either.
    expect(listed(everyone, closedBefore471)).toEqual([webFixes, charters, authenticator]);
    // Last closed after #471 went live, before 20:42Z: the third slide.
    expect(listed(everyone, closedAfter471)).toEqual([webFixes, charters, ID]);
    // Last closed after the two later releases: the only slide (the test above).
    expect(listed(everyone, closedAfterLater)).toEqual([ID]);

    // A member the retries release does not reach (here a viewer with no
    // permission and no module): the third slide, then the second.
    expect(visibleReleases(RELEASES, member).map((r) => r.id)).not.toContain(retries);
    expect(listed(member, closedBefore461)).toEqual([authenticator, lists, ID]);
    expect(listed(member, closedBefore471)).toEqual([authenticator, ID]);
    expect(listed(member, closedAfter471)).toEqual([ID]);
    // Added in the review round of docs/whats-new-2026-11-02c (2026-11-02): neither release in LATER_IDS reaches this member, so seeing them changes nothing.
    expect(visibleReleases(RELEASES, member).map((r) => r.id)).not.toContain(webFixes);
    expect(visibleReleases(RELEASES, member).map((r) => r.id)).not.toContain(charters);
    expect(listed(member, closedAfterLater)).toEqual([ID]);

    // Added in the review round of docs/whats-new-2026-11-02d (2026-11-02): a phone that has not yet seen the releases in NIGHT_IDS (published from 22:29Z). All four reach both readers, so the first three fill the list ahead of this release, whichever older state the phone is in, and the close stamps this one too.
    for (const v of [everyone, member]) {
      expect(
        NIGHT_IDS.every((id) => visibleReleases(RELEASES, v).some((r) => r.id === id)),
        v.role,
      ).toBe(true);
      for (const seen of [closedBefore461, closedBefore471, closedAfter471, closedAfterLater]) {
        const before = unseenNight(seen);
        expect(listed(v, before), v.role).toEqual(NIGHT_IDS.slice(0, 3));
        expect(close(v, before)[ID], v.role).toBeTruthy();
      }
    }

    // Whichever slide is open when the phone closes What's New, the close
    // stamps this release, so a phone that closes before reaching it does not
    // show it again.
    for (const v of [everyone, member]) {
      for (const seen of [closedBefore461, closedBefore471, closedAfter471, closedAfterLater]) {
        const after = close(v, seen);
        expect(after[ID], v.role).toBeTruthy();
        expect(listed(v, after), v.role).toEqual([]);
      }
    }
  });

  // The quoted message, its title and its buttons are the phone's own words,
  // so the line changes when they do.
  it("quotes the phone's update message, its title and its two buttons word for word", () => {
    const prompt = phone('src/lib/ota-update-prompt.ts');
    const title = exportedString(prompt, 'UPDATE_PROMPT_TITLE');
    const message = exportedString(prompt, 'UPDATE_PROMPT_MESSAGE');
    const restart = exportedString(prompt, 'UPDATE_PROMPT_RESTART');
    const later = exportedString(prompt, 'UPDATE_PROMPT_LATER');
    expect([title, restart, later]).toEqual(['Update ready', 'Restart now', 'Later']);
    const e = entry('update-ready-message');
    expect(e.whatChanged).toContain(
      `a message titled ${title} says “${message}” with two buttons, ${restart} and ${later}.`,
    );
    expect(e.howItAffectsYou).toContain(`Tap ${restart} and the app restarts once`);
    expect(e.howItAffectsYou).toContain(`Tap ${later} to carry on`);
    expect(e.whatToDo).toContain(
      `when ${title} appears, tap ${restart}, or ${later} if you are busy.`,
    );
    // A phone still on the older bundle restarts by itself once when it loads
    // this update, so the message is first shown with the update after it.
    expect(e.howItAffectsYou).toMatch(/You first see it with the update after this one\.$/);
    expect(e.whatToDo).toContain('This one time the app may restart by itself once.');
  });

  it('says on each line whether it is the mobile app or the web, and the summary says both', () => {
    for (const id of PHONE_ENTRIES) {
      expect(entry(id).whatChanged, id).toMatch(/^In the mobile app, /);
      expect(entry(id).whatToDo, id).toContain('Close the app completely and open it again');
    }
    for (const id of WEB_ENTRIES) {
      expect(entry(id).whatChanged, id).toMatch(/^(On the web, |In the AI Assistant on the web, )/);
    }
    // Older phones show only the title and the summary.
    expect(release().summary).toContain('In the app, ');
    expect(release().summary).toContain('On the web, ');
    expect(release().summary).toContain(
      'Close the app completely and open it again with a connection to load the update',
    );
    // The AI line is on the web only: the phone's AI chat changes later.
    const ai = entry('ai-assistant-web-message-too-long');
    expect(ai.title).toContain('on the web');
    expect(ai.howItAffectsYou).toContain('On the web, ');
    // The phone has an Overview screen and an Integrations screen of its own,
    // so the titles about the web's say so, and so does the release title,
    // which an old phone build shows (2026-11-02 review).
    expect(entry('overview-approvals-follow-permission').title).toMatch(/^On the web, /);
    expect(entry('integrations-unsaved-changes-say-so').title).toMatch(/^On the web, /);
    expect(release().title).toMatch(/; web Overview counts approvals$/);
    // The open tab's rows can keep the old text size (B61, not fixed), said as
    // a limit.
    expect(entry('app-text-size-tabs-lists-buttons').howItAffectsYou).toContain(
      'may keep the old size until you open another tab or pull down to refresh',
    );
    // No App Store promise and no crash claim.
    expect(readerText(release()).join(' ')).not.toMatch(/App Store|TestFlight|crash/i);
  });

  it('names in each audience the permission, role or module its screen or action checks', () => {
    expect(entry('update-ready-message').audience).toBeUndefined();
    expect(entry('app-text-size-tabs-lists-buttons').audience).toBeUndefined();
    expect(entry('overview-approvals-follow-permission').audience).toEqual({
      roles: ['owner', 'admin', 'manager', 'staff'],
      anyPermission: ['orders:approve'],
      modules: ['orders'],
    });
    expect(entry('app-po-received-cancelled-words').audience).toEqual({
      anyPermission: ['purchase_orders:read'],
      modules: ['purchase_orders'],
    });
    expect(entry('app-order-current-after-refusal').audience).toEqual({ modules: ['orders'] });
    expect(entry('app-says-why-a-save-failed').audience).toEqual({
      anyPermission: ['stock:adjust', 'bundles:distribute'],
    });
    expect(entry('web-unexpected-failure-plain-sentence').audience).toEqual({
      anyPermission: ['items:export', 'purchase_orders:manage'],
    });
    expect(entry('bulk-isbn-unreadable-file').audience).toEqual({
      anyPermission: ['items:import'],
      modules: ['books'],
    });
    expect(entry('ai-assistant-web-message-too-long').audience).toEqual({
      anyPermission: ['items:update'],
      modules: ['ai'],
    });
    expect(entry('app-integrations-access-denied').audience).toEqual({
      roles: ['owner', 'admin'],
      modules: ['integrations'],
    });
    expect(entry('app-clears-other-workspace-again').audience).toEqual({
      anyPermission: ['bundles:read', 'bundles:distribute'],
      modules: ['bundles'],
    });
    expect(entry('integrations-unsaved-changes-say-so').audience).toEqual({
      anyPermission: ['integrations:manage', 'shipping:manage'],
      modules: ['integrations', 'shipping'],
    });

    const shown = (v: ReleaseViewer) =>
      visibleReleases(RELEASES, v)
        .find((r) => r.id === ID)
        ?.entries.map((e) => e.id) ?? [];
    // Overview's row follows the permission and is never a viewer's.
    const overview = source('app/(dashboard)/dashboard/page.tsx');
    expect(overview).toContain("const canApproveOrders = can(ctx, 'orders:approve');");
    expect(overview).toContain("const approvesOrders = canApproveOrders && ctx.role !== 'viewer';");
    expect(
      shown({ role: 'staff', permissions: ['orders:approve'], enabledModules: ['orders'] }),
    ).toContain('overview-approvals-follow-permission');
    expect(
      shown({ role: 'viewer', permissions: ['orders:approve'], enabledModules: ['orders'] }),
    ).not.toContain('overview-approvals-follow-permission');
    // When this release was published the phone's Integrations screen was for
    // owners and admins where the module is on, so its audience is those
    // roles; that audience stays as published.
    // Re-pinned by fix/admin-screens-follow-permissions (2026-12-03; was: the
    // screen read `enabled.has('integrations') && isAdmin`): the screen now
    // opens on Manage integrations where the module is on, as the web page
    // does, with the owner's yes for the phone file. Not synced yet is said
    // before the module is looked at.
    expect(phone('app/(drawer)/settings/integrations.tsx')).toContain(
      "const access = useModulePermissionAccess('integrations', 'integrations:manage');",
    );
    expect(phone('app/(drawer)/settings/integrations.tsx')).toContain(
      "const gate = useAccessGate(access, 'refresh');",
    );
    expect(phone('app/(drawer)/settings/integrations.tsx')).toContain(
      "const allowed = gate.view.kind === 'open';",
    );
    expect(shown({ role: 'admin', permissions: [], enabledModules: ['integrations'] })).toContain(
      'app-integrations-access-denied',
    );
    expect(
      shown({
        role: 'manager',
        permissions: ['integrations:manage'],
        enabledModules: ['integrations'],
      }),
    ).not.toContain('app-integrations-access-denied');
    // The web's Integrations page opens for Manage integrations or Manage
    // shipping, and shows its module-off notice unless the integrations or the
    // shipping module is on (or API access, for owners and admins only).
    const integrationsPage = source('app/(dashboard)/dashboard/settings/integrations/page.tsx');
    expect(integrationsPage).toContain(
      "if (!can(ctx, 'integrations:manage') && !can(ctx, 'shipping:manage') && !showApiKeys) {",
    );
    expect(integrationsPage).toContain(
      'if (!integrationsAccess.enabled && !shippingAccess.enabled && !apiAccessAccess.enabled) {',
    );
    expect(integrationsPage).toContain(
      'const showApiKeys = apiAccessAccess.enabled && isAdminRole(ctx.role);',
    );
    // A manager given only Manage shipping, with both modules on, is told.
    expect(
      shown({
        role: 'manager',
        permissions: ['shipping:manage'],
        enabledModules: ['integrations', 'shipping'],
      }),
    ).toContain('integrations-unsaved-changes-say-so');
    // A member with neither key, or with neither module on, is not.
    expect(
      shown({ role: 'staff', permissions: ['items:read'], enabledModules: ['integrations'] }),
    ).not.toContain('integrations-unsaved-changes-say-so');
    expect(
      shown({ role: 'admin', permissions: ['integrations:manage'], enabledModules: ['orders'] }),
    ).not.toContain('integrations-unsaved-changes-say-so');
  });

  // #431's fallback entry quotes the services' own refusal, and each change
  // it names is one the web's cards offer and the services refuse with it.
  it("quotes the Integrations page's refusal word for word, for the changes that used to show as done", () => {
    const e = entry('integrations-unsaved-changes-say-so');
    const refused = exportedString(
      source('server/services/integration-events.ts'),
      'INTEGRATION_WRITE_REFUSED',
    );
    expect(refused).toBe(
      'This change was not saved: your access does not allow it. Ask an owner or an admin.',
    );
    expect(e.whatChanged).toContain(
      `the Integrations page now says “${refused}” Before, it showed as done.`,
    );
    // A disconnect, the QuickBooks account mapping and the Sage Intacct
    // settings each ask for the row they changed and refuse when there is none.
    const connections = source('server/services/connections.ts');
    expect(
      connections.match(
        /if \(!updated\) throw new ServiceError\('forbidden', INTEGRATION_WRITE_REFUSED\);/g,
      ),
    ).toHaveLength(3);
    // The cards call these actions, which pass a ServiceError's own words on.
    const panel = source('components/settings/integrations-panel.tsx');
    const intacct = source('components/settings/sage-intacct-card.tsx');
    expect(panel).toContain("const res = await disconnectAction({ provider: 'quickbooks' });");
    expect(panel).toContain('const res = await saveAccountMappingAction({');
    expect(panel).toContain('const res = await disconnectEasyPostAction();');
    expect(intacct).toContain("const res = await disconnectAction({ provider: 'sage_intacct' });");
    expect(intacct).toContain('const res = await saveIntacctSettingsAction({');
    // S31: through actionErrorResult, which answers a ServiceError other than
    // internal_error with its own code and words.
    expect(source('server/actions/connections.ts')).toContain(
      "return actionErrorResult(e, 'actions.connections');",
    );
    expect(source('server/lib/action-error-result.ts')).toContain(
      'return err(e.code, e.message, details);',
    );
    // The plan's other example, rotating a webhook secret, has no button.
    expect(e.whatChanged).not.toMatch(/webhook|rotat/i);
    expect(source('components/settings/webhooks-panel.tsx')).not.toContain(
      'rotateIntegrationEndpointSecretAction',
    );
    // With both modules on, the page's failed-sync list takes the manage key
    // of each module that is on, so a member who holds only Manage shipping
    // opens the page.
    expect(connections).toContain(
      "if (this.ctx.enabledModules.has('shipping')) keys.push('shipping:manage');",
    );
    expect(connections).toContain('assertAnyPermission(this.ctx, keys);');
    expect(e.whatChanged).toContain(
      'A member who can manage only shipping can now open the Integrations page when Integrations is also switched on.',
    );
  });
});
