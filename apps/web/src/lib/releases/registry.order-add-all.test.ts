import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  MODULE_REGISTRY,
  ORDER_MAX_UNITS,
  ORDER_MAX_UNITS_PER_LINE,
  PERMISSIONS,
  addAllButtonCopy,
  addAllState,
  type ModuleId,
  type Release,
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
 * Added by feat/order-add-all (2026-11-10): the Add all release, published at
 * the top, above the count sheet release, in the pull request that ships the
 * button (PUBLISHING.md step 5). A release is announced by the deployment
 * that holds it, so it is never announced before the button is live.
 *
 * On the website, Place an order has an Add all button on each item and book
 * with 2 or more available: one press sets the cart line to everything
 * available. The phone's code is in the same pull request and reaches phones
 * with the next phone update, so the words say "on the website" and that the
 * mobile app gets it with its next update.
 *
 * Its own file, so the release tests other open branches edit stay as they
 * are. These tests pin the release's id, status, revision, date and order,
 * who its entry reaches, and the code its words rest on.
 */
const ID = 'order-add-all-2026-11';
const ENTRY_ID = 'order-add-all';
const COUNT_SHEET_ID = 'count-sheet-long-names-2026-11';
// Added by docs/whats-new-2026-11-13 (2026-11-13): the Release count, AI Assistant and not found
// releases, published later, at the top, read. Each reaches an owner with every permission
// and module or nobody here, so a test that expects an older notice reads or sees them first, and
// the notice it checks is the one it checked before.
const NEWER_IDS_1113 = [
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
  // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers where those modules are on and whoever can manage the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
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
];
const NEWER_READS = NEWER_IDS_1113.map((id) => ({
  release_id: id,
  // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: revision 1): the API key audit release is re-announced as revision 2, so a read of it is recorded at revision 2.
  // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: id === 'api-key-audit-2026-11' ? 2 : 1): the emptied fields and schedule completion release is re-announced as revision 2, so a read of it is recorded at revision 2.
  revision:
    id === 'api-key-audit-2026-11' || id === 'emptied-fields-and-schedule-completion-2026-11'
      ? 2
      : 1,
  dismissed_at: null,
  opened_at: '2026-11-13T08:18:00Z',
  read_at: '2026-11-13T08:18:00Z',
}));
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = () => release().entries.find((e) => e.id === ENTRY_ID)!;

const ORDERS: ModuleId[] = ['orders'];
const everyone: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
/** A member who holds no permission and no module. */
const member: ReleaseViewer = { role: 'viewer', permissions: [], enabledModules: [] };
/** Staff who place orders, where Orders is on. */
const requester: ReleaseViewer = {
  role: 'staff',
  permissions: ['orders:request'],
  enabledModules: ORDERS,
};
/** Someone who may place orders, where Orders is off. */
const ordersOff: ReleaseViewer = {
  role: 'staff',
  permissions: ['orders:request'],
  enabledModules: [],
};
/** Orders on, but an approver who does not place orders. */
const approverOnly: ReleaseViewer = {
  role: 'staff',
  permissions: ['orders:approve'],
  enabledModules: ORDERS,
};

/** A source file under apps/web/src, as written. */
const source = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf8');

/** Every string a reader can see in a release. */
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

const told = (v: ReleaseViewer) =>
  visibleReleases(RELEASES, v)
    .find((r) => r.id === ID)
    ?.entries.map((e) => e.id);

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
describe('the Add all release: order, status and date', () => {
  // Renamed when main was merged into feat/liquid-glass after #493 and #494 (2026-11-10; was: "is published once, as revision 1, at the top, above the count sheet release, and no draft is left"): the Liquid Glass release is held as a draft at the top until G5. Claim kept: it is the newest published release, and no other draft is left.
  // Renamed by docs/whatsnew-returns-1112 (2026-11-12; was: "is published once, as revision 1, directly below the Liquid Glass draft at the top, above the count sheet release, and no draft but the Liquid Glass release is left"): the returns request and names release is published later, between the Liquid Glass draft and this one. Claim kept: published once, at revision 1, above the count sheet release, and no other draft is left.
  it('is published once, as revision 1, below the Liquid Glass draft and the returns request and names release at the top, above the count sheet release, and no draft but the Liquid Glass release is left', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().withdrawnNote).toBeUndefined();
    // Re-pinned when main was merged into feat/liquid-glass after #493 and #494 (2026-11-10; was: every pinned position one place higher, and no draft): the Liquid Glass release is held as a draft at the top until G5, so every position below it moves down by one and it is the one draft.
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
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[41]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[42]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[43]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[44]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[45]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[48]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[49]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[51]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[52]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[55]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[89]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    expect(RELEASES[136]?.id).toBe(ID);
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: every pinned position one place higher): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[42]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[43]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[44]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[45]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[46]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[49]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[50]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[52]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[53]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[56]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[90]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[137]?.id).toBe(COUNT_SHEET_ID);
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: ID, the newest published): the returns request and names release is published later, directly above this one.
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
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[40]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[41]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[42]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[43]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[44]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[47]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[48]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[50]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[51]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[54]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[88]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[135]?.id).toBe('returns-request-email-names-2026-11');
    expect(RELEASES.find((r) => r.status === 'published')?.id).toBe(
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: the returns request and names release, the newest published): the phone appearance and returns release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: the phone appearance and returns release): the Release count release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: the Release count release): the emailed links release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: the emailed links release): the phone authenticator code release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: the phone authenticator code release): the order request alerts release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: the order request alerts release): the phone screens by access release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: the phone screens by access release): the count read rule release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: the count read rule release): the settings release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: the settings release): the navigation release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: the navigation release): the invitation audit release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: the invitation audit release): the API key audit release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: the API key audit release): the authenticator set-up release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: the authenticator set-up release): the delete account release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: the delete account release): the Integrations and schedule event release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: the Integrations and schedule event release): the emptied fields and schedule completion release is published after it, at the top, the newest published release.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: the emptied fields and schedule completion release): the Low + critical pages and list value release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: the Low + critical pages and list value release): the receiving release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: the receiving release): the export, receipt and access release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: the export, receipt and access release): the count start access check release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: 'count-start-access-check-2026-11'): the phone authenticator set-up release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: 'phone-authenticator-set-up-2026-11'): the Blocked activity release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: without it): the phone large text release is published later, at the top, and reaches every member (its one entry has no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: the phone large text release): the recovery code release is published at the top, below the Liquid Glass draft, so it is the first published release.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: the recovery code release): the upload checks release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so it is the newest published release.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: 'upload-messages-2026-11'): the phone item photos release is published at the top, below the Liquid Glass draft, so it is the newest published release.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: the phone release as the newest published release): the PO import review release is published above it.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: the PO import review release as the newest): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is the newest here.
      'phone-count-done-and-scan-way-back-2026-12',
    );
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual([
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: the filtered counts phone release as the second draft): it is published, and the N93 phone draft is the one draft after the Liquid Glass placeholder.
      'liquid-glass-2026-11',
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: the N93 phone draft as the one draft after the Liquid Glass placeholder): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is published and only the placeholder is a draft.
    ]);
    // Permanent, unused anywhere else, and ends in the month it went out.
    expect(ID).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*-2026-11$/);
    expect(RELEASES.flatMap((r) => r.entries).filter((e) => e.id === ENTRY_ID)).toHaveLength(1);
    expect(RELEASES.some((r) => r.id === ENTRY_ID)).toBe(false);
  });

  it('is dated in the past on a whole minute, and after every release below it', () => {
    const at = Date.parse(release().publishedAt);
    expect(release().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(at).toBeLessThanOrEqual(Date.now());
    // Re-pinned when main was merged into feat/liquid-glass after #493 and #494 (2026-11-10; was: every pinned position one place higher, and no draft): the Liquid Glass release is held as a draft at the top until G5, so every position below it moves down by one and it is the one draft.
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
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: slice(23)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(39)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(40)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(41)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(42)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(43)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(46)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(47)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(49)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(50)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES.slice(53)): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(90)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    for (const r of RELEASES.slice(137)) {
      expect(at, r.id).toBeGreaterThan(Date.parse(r.publishedAt));
    }
  });

  it('is in the fingerprint, so publishing it changes what clients observe', () => {
    expect(registryFingerprint(RELEASES)).toContain(`${ID}@1:published`);
  });
});

describe('the Add all release: what it says', () => {
  it('has one entry that answers the four questions, linked to Place an order, with no draft words', () => {
    expect(release().entries.map((e) => e.id)).toEqual([ENTRY_ID]);
    expect(release().audience).toBeUndefined();
    const e = entry();
    expect([e.category, e.area]).toEqual(['new', 'Orders']);
    expect(e.link).toEqual({ href: '/dashboard/orders/new', label: 'Place an order' });
    for (const answer of [e.whatChanged, e.whyItMatters, e.howItAffectsYou]) {
      expect(answer.length).toBeGreaterThan(0);
    }
    expect(e.whatToDo).toBe('No action needed.');
    const text = readerText(release()).join(' ');
    // "book" is the product here ("each item and book"), never a quantity.
    expect(text).not.toMatch(/\bbook(ed)? (qty|quantity|quantities|value|count)\b|\bbooked\b/i);
    expect(text).not.toMatch(/!|%|guarantee|verified|instantly|faster|seamless|one click/i);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(text).not.toMatch(/\bemail(ed)?\b|\bnotif(y|ied)\b/i);
    expect(text).not.toMatch(/react|aria-|#\d+|\bbug\b|SfAddControl/i);
    expect(text).not.toMatch(/\bnever\b|\balways\b/i);
  });

  it('says where it is: on the website now, in the mobile app with its next update', () => {
    const summary = release().summary;
    // Old phone builds show only the title and the summary, so the summary
    // itself says the phone does not have the button yet.
    expect(summary).toMatch(/^On the website, Place an order now has an Add all button /);
    expect(summary).toMatch(/The mobile app gets the button with its next update\.$/);
    expect(entry().whatChanged).toMatch(/^On the website, in Place an order, /);
    expect(entry().howItAffectsYou).toContain(
      'The mobile app does not have the button yet; it comes with the app’s next update.',
    );
    // Nothing tells a phone to restart for it: no phone update carries it yet.
    expect(readerText(release()).join(' ')).not.toMatch(/Restart now|Update ready|close the app/i);
  });

  it('says what a press does: everything available, set and not added on top', () => {
    const e = entry();
    expect(e.whatChanged).toContain('each item and book with 2 or more available');
    expect(e.whatChanged).toContain('on the cards, in Compact view and in Quick view');
    expect(e.whatChanged).toContain('sets that item in your cart to everything available');
    expect(e.whatChanged).toContain('it does not add on top');
    expect(e.howItAffectsYou).toContain('dimmed once everything available is in your cart');
    expect(e.howItAffectsYou).toContain('Stock is held when the order is approved, as before.');
  });
});

describe('the Add all release: who is told', () => {
  it('reaches whoever may place orders where Orders is on, and nobody else', () => {
    expect(entry().audience).toEqual({ anyPermission: ['orders:request'], modules: ['orders'] });
    for (const v of [everyone, requester]) {
      expect(told(v), v.role).toEqual([ENTRY_ID]);
    }
    for (const [name, v] of [
      ['member', member],
      ['ordersOff', ordersOff],
      ['approverOnly', approverOnly],
    ] as const) {
      expect(told(v), name).toBeUndefined();
    }
  });

  it('is the first notice for whoever it reaches, and a member it does not reach keeps their notice', () => {
    // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top; an owner with every permission and module reads them first (NEWER_READS), and every notice this test checks is the one it checked before.
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: nothing read or seen): the returns request and names release is published later, at the top, and reaches an owner with every permission and module, so it is read or seen here first. It does not reach the requester here, where Returns is off, so its read changes nothing for them.
    const returnsRead = {
      release_id: 'returns-request-email-names-2026-11',
      revision: 1,
      dismissed_at: null,
      opened_at: '2026-11-12T09:00:00Z',
      read_at: '2026-11-12T09:00:00Z',
    };
    // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: the returns request and names release first for an owner with nothing read, and only its read or seen stamp below): the phone appearance and returns release is published later, at the top, and reaches every member, so it is every reader's first notice here and is read or seen with the returns release; for the requester here, whom the returns release does not reach, that read changes nothing.
    const phoneRead = { ...returnsRead, release_id: 'phone-appearance-returns-2026-11' };
    for (const v of [everyone, requester, member]) {
      expect(buildReleaseList(RELEASES, v, NEWER_READS, null).latestUnread?.id, v.role).toBe(
        'phone-appearance-returns-2026-11',
      );
    }
    expect(
      buildReleaseList(RELEASES, everyone, [...NEWER_READS, phoneRead], null).latestUnread?.id,
    ).toBe('returns-request-email-names-2026-11');
    for (const v of [everyone, requester]) {
      expect(
        buildReleaseList(RELEASES, v, [...NEWER_READS, phoneRead, returnsRead], null).latestUnread
          ?.id,
        v.role,
      ).toBe(ID);
      expect(
        legacyAnnouncementsFor(RELEASES, v, {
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
          // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers where those modules are on and whoever can manage the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (every role by default), so it is read or seen first, and the notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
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
          'export-receipt-access-fixes-2026-11': true,
          // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: without it): the receiving release is published later, at the top, and reaches whoever can open a purchase order where Receiving is on (owners, admins, managers, staff and viewers by default), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          'receiving-shown-to-managers-2026-11': true,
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
          'returns-request-email-names-2026-11': true,
        })[0],
        v.role,
      ).toEqual({
        id: ID,
        date: release().publishedAt.slice(0, 10),
        title: release().title,
        body: release().summary,
        cta: { href: '/dashboard/orders/new', label: 'Place an order' },
      });
    }
    expect(
      buildReleaseList(RELEASES, member, [...NEWER_READS, phoneRead], null).latestUnread?.id,
    ).not.toBe(ID);
    expect(legacyAnnouncementsFor(RELEASES, member, {}).map((a) => a.id)).not.toContain(ID);
  });
});

describe('the Add all release: the code its words rest on', () => {
  const cards = () => source('components/orders/storefront/storefront-cards.tsx');

  it('the button is on the cards, in Compact view and in Quick view, through one control', () => {
    expect(cards().split('<SfAddControl').length - 1).toBe(2);
    expect(
      source('components/orders/storefront/storefront-overlays.tsx').split('<SfAddControl').length -
        1,
    ).toBe(1);
    const page = source('components/orders/storefront/orders-storefront.tsx');
    expect(page).toContain('title="Compact view"');
    expect(cards()).toContain('title="Quick view"');
  });

  it('is drawn from 2 available up, and a press sets the line to the shared target', () => {
    expect(addAllState(1, 0)).toBe('hidden');
    expect(addAllState(2, 0)).toBe('offer');
    expect(addAllState(67, 67)).toBe('full');
    expect(cards()).toContain("if (state === 'hidden') return main;");
    expect(cards()).toContain('onSetQty(item.id, addAllTarget(available))');
    expect(cards()).toContain('aria-disabled={full || undefined}');
  });

  it('says Add 10,000 above the most one order can hold, the number the server refuses above', () => {
    expect(ORDER_MAX_UNITS_PER_LINE).toBe(10_000);
    expect(ORDER_MAX_UNITS).toBe(10_000);
    expect(addAllButtonCopy(ORDER_MAX_UNITS_PER_LINE + 1)).toBe('Add 10,000');
    expect(addAllButtonCopy(ORDER_MAX_UNITS_PER_LINE)).toBe('Add all');
    expect(entry().whatChanged).toContain(
      'An item with more than 10,000 available shows Add 10,000 in its place, the most one order can hold.',
    );
  });

  it('names the page and the buttons as the page shows them', () => {
    const copy = readFileSync(
      resolve(__dirname, '../../../../../packages/core/src/orders/storefront/copy.ts'),
      'utf8',
    );
    expect(copy).toContain("export const STOREFRONT_TITLE_COPY = 'Place an order';");
    expect(cards()).toContain('<Plus size={13} /> Add to cart');
  });

  it('is told to the people the page lets in', () => {
    const page = source('app/(dashboard)/dashboard/orders/new/page.tsx');
    expect(page).toContain("if (!can(ctx, 'orders:request')) {");
    expect(page).toContain("checkModuleAccess('orders')");
  });

  it('the phone part is in the same change, so the next phone update carries it', () => {
    const mobile = (rel: string) =>
      readFileSync(resolve(__dirname, '../../../../mobile/src', rel), 'utf8');
    expect(mobile('components/order-storefront/sheets.tsx')).toContain(
      'onPress={() => onSave(addAllTarget(available))}',
    );
    expect(mobile('components/order-storefront/catalog-screen.tsx')).toContain(
      'const target = addAllTarget(availableOf(sheetItem));',
    );
  });
});
