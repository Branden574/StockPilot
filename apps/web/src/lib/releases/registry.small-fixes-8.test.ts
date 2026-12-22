import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  MODULE_REGISTRY,
  PERMISSIONS,
  SHORTFALL_PO_PHONE_REVIEW_COPY,
  type ModuleId,
  type Release,
  type ReleaseViewer,
} from '@stockpilot/core';

import { formatAuditEvent } from '@/lib/audit/format';
import { ANNOUNCEMENTS } from '@/lib/onboarding/announcements';
import {
  unofferedDestinationNote,
  unofferedSupplierNote,
} from '@/lib/purchase-orders/unoffered-choice';
import { OVERDUE_PO_ATTENTION_DETAIL, TAB_LABELS } from '@/lib/purchase-orders/tabs';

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
 * fix/small-fixes-8 (no migration, web and server only): the purchase orders
 * list's Overdue view, destinations and suppliers the purchase order and
 * recurring forms cannot offer, the recurring run saying why it created
 * nothing, the team calendar in the organization's zone and the weekly
 * digest's dates. Its own file, so the release tests other open branches edit
 * stay as they are; only the position pins that list the releases above them
 * moved, each with a note (six in registry.test.ts, one each in the public
 * link and dates fixes files).
 *
 * Held as a draft until web build 07ad9db5b89c was live (#374 merged
 * 2026-10-31 08:04:49Z; built 08:05:15Z, answering by 08:06Z) and walked in
 * Demo Co on production (08:18Z to 08:33Z, with a read-only check to
 * 08:44Z). docs/whats-new-small-fixes-8 publishes it at the top, the newest
 * release: each test that pinned it as a draft is re-pinned with a note, and
 * the tests marked "Added by docs/whats-new-small-fixes-8" pin what a
 * published release must hold (when it was published, who it reaches, the
 * notice and the old phone builds' list) and the code its re-read words rest
 * on.
 */
const ID = 'small-fixes-8-2026-10';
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
 * Added by docs/whats-new-s43a-2026-11 (2026-11-02): the authenticator code
 * release reaches every member and the integration retries release reaches
 * whoever manages integrations with the Integrations module on (the owner
 * here); both are published later, above the lists-delivery-sites-and-fixes
 * release. A test that expects this release in an old phone build's list of
 * three, or as a notice, sees or reads them first (a read of a release a
 * reader is not told changes nothing).
 */
// Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: the authenticator code and integration retries releases only): the web fixes and archived charters releases are published later, at the top, and reach an owner, so they are read or seen with the others.
const NEWER_IDS = [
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
  'export-items-permission-2026-11',
  'mobile-app-fixes-2026-11-02',
  'clearer-web-messages-2026-11',
  'invites-calendar-record-pages-2026-11',
  'web-fixes-2026-11-02',
  'archived-charters-2026-11',
  'authenticator-code-requests-2026-11',
  'integration-retries-2026-11',
];
const newerReads = NEWER_IDS.map((id) => ({
  release_id: id,
  // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: revision 1): the API key audit release is re-announced as revision 2, so a read of it is recorded at revision 2.
  // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: id === 'api-key-audit-2026-11' ? 2 : 1): the emptied fields and schedule completion release is re-announced as revision 2, so a read of it is recorded at revision 2.
  revision:
    id === 'api-key-audit-2026-11' || id === 'emptied-fields-and-schedule-completion-2026-11'
      ? 2
      : 1,
  dismissed_at: null,
  opened_at: '2026-11-02T15:50:00Z',
  read_at: '2026-11-02T15:50:00Z',
}));
const newerSeen: Record<string, boolean> = Object.fromEntries(NEWER_IDS.map((id) => [id, true]));

/** A file in the repository, as written. */
const REPO = resolve(__dirname, '../../../../..');
const repoFile = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
/** A source file under apps/web/src, as written. */
const source = (rel: string) => repoFile(`apps/web/src/${rel}`);
/** A dashboard page's source, by its path under app/(dashboard)/dashboard. */
const page = (rel: string) => source(`app/(dashboard)/dashboard/${rel}`);
/** A file in the mobile app, as written. */
const phone = (rel: string) => repoFile(`apps/mobile/${rel}`);

const OVERDUE_VIEW = '/dashboard/purchase-orders?status=overdue';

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
describe('the small fixes slice 8 release', () => {
  // Re-pinned by docs/whats-new-small-fixes-8 (2026-10-31; was: "is a draft,
  // so no feed carries it, and preparing it changes nothing a client can
  // observe": a draft, in no feed, no legacy list and no fingerprint).
  it('is published after the web deploy, so every feed carries it, and publishing it changes what clients observe', () => {
    expect(release()).toBeDefined();
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(visibleReleases(RELEASES, everyone).map((r) => r.id)).toContain(ID);
    expect(buildReleaseList(RELEASES, everyone, [], null).releases.map((r) => r.id)).toContain(ID);
    // Re-pinned by docs/whats-new-s43a-2026-11 (2026-11-02; was: nothing seen): an old phone build lists at most three unseen releases, and the authenticator code, integration retries, lists-delivery-sites-and-fixes and export fixes releases, all published later, reach the owner first; once the two newest are seen, this one is in the list again.
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: newerSeen alone): the update-ready-and-fixes release, which folds in the B44 phone update draft, is published later too, directly below the lists-delivery-sites-and-fixes release, and reaches every member, so with only the two newest seen the owner's list of three is the lists-delivery-sites-and-fixes, update-ready-and-fixes and export fixes releases; once the lists-delivery-sites-and-fixes release is seen too, this one is in the list again.
    expect(
      legacyAnnouncementsFor(RELEASES, everyone, {
        ...newerSeen,
        'lists-delivery-sites-and-fixes-2026-11': true,
      }).map((a) => a.id),
    ).toContain(ID);
    expect(ANNOUNCEMENTS.map((a) => a.id)).toContain(ID);
    expect(registryFingerprint(RELEASES)).toContain(`${ID}@1:published`);
    expect(registryFingerprint(RELEASES)).not.toBe(
      registryFingerprint(RELEASES.filter((r) => r.id !== ID)),
    );
  });

  // Renamed by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: "is the newest entry, at the top, dated after every other release", with ID at RELEASES[0] and every release from RELEASES[19] dated before it): the export fixes release (#414) is published later, at the top, directly above it, so it moves down by one. Claim kept: dated after every release below it, on a whole minute.
  it('sits directly below the export fixes release, published later, and is dated after every release below it', () => {
    // Re-pinned by docs/whats-new-s43a-2026-11 (2026-11-02; was: every pinned position two places higher): the authenticator code and integration retries releases are published directly below the B44 phone update draft, above the lists-delivery-sites-and-fixes release, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-2026-11-02b (2026-11-02; was: every pinned position one place higher): the lists-delivery-sites-and-fixes release is published directly below the B44 phone update draft, above the export fixes release, so every position below it moves down by one.
    // Re-pinned by fix/b44-update-restart-prompt (2026-10-31; was: every pinned position one place higher): the B44 phone update draft (mobile-app-asks-before-restarting) is dated after every release, at the top, above the export fixes release, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: every pinned position two places higher, the export fixes release at 4, ID at 5 and slice(6)): the web fixes and archived charters releases are published later, at 0 and 1, so every position below them moves down by two.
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
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    expect(RELEASES[149]?.id).toBe('export-fixes-2026-10');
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
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[101]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(RELEASES[148]!.publishedAt)).toBeGreaterThan(
      Date.parse(release().publishedAt),
    );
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
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: every pinned position one place higher): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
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
    expect(RELEASES[150]?.id).toBe(ID);
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: slice(37)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(53)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(54)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(55)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(56)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(57)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(60)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(61)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(63)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(64)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES.slice(67)): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(104)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    for (const r of RELEASES.slice(151)) {
      expect(Date.parse(release().publishedAt), r.id).toBeGreaterThan(Date.parse(r.publishedAt));
    }
    expect(release().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
  });

  // Added by docs/whats-new-small-fixes-8 (2026-10-31): published once #374
  // had merged (08:04:49Z), its web build answered on production (by 08:06Z)
  // and the Demo Co walk's read-only check had closed (08:44:54Z); the day it
  // was published (UTC) is the ceiling. That window holds the draft's
  // placeholder date, so it is ruled out by name (review of this publish).
  // Renamed by lg/s5-flag-home (2026-11-09; was: "is published as revision 1, not before its web build was live (08:06Z) and walked (to 08:44:54Z), on the day it went live, and no draft is left"): the Liquid Glass release is held as a draft at the top until G5. Claim kept: no other draft is left.
  it('is published as revision 1, not before its web build was live (08:06Z) and walked (to 08:44:54Z), on the day it went live, and no draft but the Liquid Glass release is left', () => {
    // Re-pinned by fix/b44-update-restart-prompt (2026-10-31; was: no draft): the B44 phone update draft (mobile-app-asks-before-restarting) is dated after every release, at the top, above the export fixes release, so every position below it moves down by one, and it is the one draft.
    const at = Date.parse(release().publishedAt);
    expect(at).toBeGreaterThanOrEqual(Date.parse('2026-10-31T08:04:49Z'));
    expect(at).toBeGreaterThanOrEqual(Date.parse('2026-10-31T08:06:00Z'));
    expect(at).toBeGreaterThanOrEqual(Date.parse('2026-10-31T08:44:54Z'));
    expect(at).toBeLessThanOrEqual(Date.parse('2026-11-01T00:00:00Z'));
    // A real time: never the draft's placeholder date (2026-10-31T17:00Z).
    expect(release().publishedAt).not.toBe('2026-10-31T17:00:00Z');
    expect(release().revision).toBe(1);
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: ['mobile-app-asks-before-restarting']): the B44 phone update draft is folded into the update-ready-and-fixes release, published directly below the lists-delivery-sites-and-fixes release, so no draft is left.
    // Re-pinned by lg/s5-flag-home (2026-11-09; was: every pinned position one place higher, and no draft): the Liquid Glass release is held as a draft at the top until G5, so every position below it moves down by one and it is the one draft.
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual([
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: the filtered counts phone release as the second draft): it is published, and the N93 phone draft is the one draft after the Liquid Glass placeholder.
      'liquid-glass-2026-11',
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: the N93 phone draft as the one draft after the Liquid Glass placeholder): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is published and only the placeholder is a draft.
    ]);
  });

  it('has a line for each user-visible change, in this order', () => {
    expect(release().entries.map((e) => e.id)).toEqual([
      'po-list-overdue-view',
      'po-edit-names-unoffered-choices',
      'recurring-template-names-unoffered-choices',
      'recurring-run-says-why',
      'calendar-last-evening-and-zone',
      'digest-dated-in-workspace-zone',
    ]);
    // Web only: no phone line, and the summary says so.
    expect(release().summary).toMatch(/^On the web, /);
    expect(readerText(release()).join(' ')).not.toMatch(/mobile app|phone/i);
  });

  it('tells each line to whoever can see that screen, and links where it leads', () => {
    expect(entry('po-list-overdue-view').audience).toEqual({
      anyPermission: ['purchase_orders:read'],
      modules: ['purchase_orders'],
    });
    // Labelled for both platforms: the phone opens its plain Purchase orders
    // list for this link (it has no Overdue view yet), so "overdue" in the
    // label would be false there; the web still opens the Overdue view.
    expect(entry('po-list-overdue-view').link).toEqual({
      href: OVERDUE_VIEW,
      label: 'Open purchase orders',
    });
    for (const id of [
      'po-edit-names-unoffered-choices',
      'recurring-template-names-unoffered-choices',
      'recurring-run-says-why',
    ]) {
      expect(entry(id).audience, id).toEqual({
        anyPermission: ['purchase_orders:manage'],
        modules: ['purchase_orders'],
      });
    }
    expect(entry('recurring-template-names-unoffered-choices').link?.href).toBe(
      '/dashboard/purchase-orders/recurring',
    );
    expect(entry('calendar-last-evening-and-zone').audience).toEqual({
      anyPermission: ['schedule:read', 'schedule:manage'],
      modules: ['schedule'],
    });
    // The notification settings are each member's own.
    expect(entry('digest-dated-in-workspace-zone').audience).toBeUndefined();
    expect(release().audience).toBeUndefined();

    // Re-pinned by docs/whats-new-small-fixes-8 (2026-10-31; was: a copy of
    // the release forced to published, as it was a draft): the release itself
    // is published now.
    const told = (permissions: ReleaseViewer['permissions'], modules: ModuleId[]) =>
      visibleReleases([release()], {
        role: 'staff',
        permissions,
        enabledModules: modules,
      })[0]?.entries.map((e) => e.id) ?? [];
    // A member who reads purchase orders but cannot edit them: the Overdue
    // view and the digest, not the edit lines.
    expect(told(['purchase_orders:read'], ['purchase_orders'])).toEqual([
      'po-list-overdue-view',
      'digest-dated-in-workspace-zone',
    ]);
    expect(told(['purchase_orders:read', 'purchase_orders:manage'], ['purchase_orders'])).toContain(
      'recurring-run-says-why',
    );
    expect(told(['schedule:read'], ['schedule'])).toEqual([
      'calendar-last-evening-and-zone',
      'digest-dated-in-workspace-zone',
    ]);
    expect(told(['purchase_orders:read', 'purchase_orders:manage'], [])).toEqual([
      'digest-dated-in-workspace-zone',
    ]);
  });

  // Added by docs/whats-new-small-fixes-8 (2026-10-31): every audience names
  // what its page checks, and the digest line, whose page checks only the
  // session, has none. Fails if a page's check changes.
  it('names in each audience the permission and the module its page checks', () => {
    // The purchase orders list and its Overdue view: the module (the rows are
    // what the reader may read).
    expect(page('purchase-orders/page.tsx')).toContain(
      "const moduleAccess = await checkModuleAccess('purchase_orders');",
    );
    // Edit purchase order and Recurring POs: purchase_orders:manage, and the
    // module on the Recurring page.
    expect(page('purchase-orders/[id]/edit/page.tsx')).toContain(
      "if (!can(ctx, 'purchase_orders:manage')) {",
    );
    const recurring = page('purchase-orders/recurring/page.tsx');
    expect(recurring).toContain("const moduleAccess = await checkModuleAccess('purchase_orders');");
    expect(recurring).toContain("if (!can(ctx, 'purchase_orders:manage')) {");
    // The team calendar: the module, and schedule:read or schedule:manage.
    const schedule = page('schedule/page.tsx');
    expect(schedule).toContain("const moduleAccess = await checkModuleAccess('schedule');");
    expect(schedule).toContain("if (!can(ctx, 'schedule:read') && !can(ctx, 'schedule:manage')) {");
    // Notification settings: the session only.
    const settings = page('settings/notifications/page.tsx');
    expect(settings).toContain('const session = await requireSession();');
    expect(settings).not.toMatch(/\bcan\(|assertPermission|assertModuleEnabled|checkModuleAccess/);
  });

  // Added by docs/whats-new-small-fixes-8 (2026-10-31): the digest line has no
  // audience, so the release reaches every member.
  it('reaches every member, and a member with no permission is told only the digest line', () => {
    const shown = (v: ReleaseViewer) =>
      visibleReleases(RELEASES, v)
        .find((r) => r.id === ID)
        ?.entries.map((e) => e.id);
    expect(shown(everyone)).toEqual(release().entries.map((e) => e.id));
    expect(shown(member)).toEqual(['digest-dated-in-workspace-zone']);
  });

  // Added by docs/whats-new-small-fixes-8 (2026-10-31). An old phone build
  // shows the title, the summary and the first linked line the reader can
  // reach as its button; the phone draws the button only when the link opens
  // one of its own screens (whats-new.tsx).
  // Renamed by docs/whats-new-small-fixes-8 for export-fixes-2026-10 (2026-10-31; was: "is the first notice for every member, and an old phone build ...", ID first for the owner with every permission and for a member with no permission, with nothing read or seen): the export fixes release is published later, at the top, and reaches whoever holds the items:export permission, so that owner is told it first and this one once it is read or seen. A member with no permission is not told it. Claim kept: it is the first notice for every member the export fixes release does not reach, and an old phone build shows its title and summary with the same buttons.
  // Renamed by docs/whats-new-2026-11-02b (2026-11-02; was: "is the first notice for every member the export fixes release does not reach, and the next for whoever it reaches, and an old phone build shows its title and summary, with Open purchase orders for whoever can open the list", with nothing read or seen before the export fixes release): the lists-delivery-sites-and-fixes release is published later, at the top of the published releases, and reaches every member, so every reader here reads or sees it first. Claim kept: once it is read or seen, this one is the first notice for every member the export fixes release does not reach and the next for whoever it reaches, and an old phone build shows its title and summary with the same buttons.
  // Renamed by docs/whats-new-s43a-2026-11 (2026-11-02; was: "is the first notice, once the lists-delivery-sites-and-fixes release is read, for every member the export fixes release does not reach, and the next for whoever it reaches, and an old phone build shows its title and summary once that release is seen, with Open purchase orders for whoever can open the list", with that release alone read or seen before the export fixes release): the authenticator code release (every member) and the integration retries release (the owner here) are published later, above it, so every reader here reads or sees them with it. Claim kept: once the newer releases that reach a reader are read or seen, this one is the first notice for every member the export fixes release does not reach and the next for whoever it reaches, and an old phone build shows its title and summary with the same buttons.
  // Renamed by docs/whats-new-2026-11-02 (2026-11-02; was: "is the first notice, once the lists-delivery-sites-and-fixes release and the newer releases are read, ...", with those releases read or seen): the update-ready-and-fixes release, which folds in the B44 phone update draft, is published later, directly below the lists-delivery-sites-and-fixes release, and reaches every member, so every reader here is told it once the newer releases are read and this one, or the export fixes release, once it is read too. Claim kept: the same notices, buttons and old phone build lists after it.
  it('is the first notice, once the update-ready-and-fixes release and the newer releases are read, for every member the export fixes release does not reach, and the next for whoever it reaches, and an old phone build shows its title and summary once those are seen, with Open purchase orders for whoever can open the list', () => {
    const exportRead = {
      release_id: 'export-fixes-2026-10',
      revision: 1,
      dismissed_at: null,
      opened_at: '2026-10-31T10:40:00Z',
      read_at: '2026-10-31T10:40:00Z',
    };
    const listsRead = {
      release_id: 'lists-delivery-sites-and-fixes-2026-11',
      revision: 1,
      dismissed_at: null,
      opened_at: '2026-11-02T06:10:00Z',
      read_at: '2026-11-02T06:10:00Z',
    };
    const listsSeen = { ...newerSeen, 'lists-delivery-sites-and-fixes-2026-11': true };
    // Added by docs/whats-new-2026-11-02 (2026-11-02): the update-ready-and-fixes release, read or seen with the
    // newer releases.
    const updateReadyRead = {
      ...listsRead,
      release_id: 'update-ready-and-fixes-2026-11',
      opened_at: '2026-11-02T17:40:00Z',
      read_at: '2026-11-02T17:40:00Z',
    };
    const updateReadySeen = { ...listsSeen, 'update-ready-and-fixes-2026-11': true };
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: the export fixes release for the owner and ID for the
    // member once the newer releases are read, ID for the owner once the export fixes release was read too, and the
    // seen sets below without the update-ready-and-fixes release): the update-ready-and-fixes release comes first for
    // every reader here until it is read or seen too, then each is told what they were told before.
    expect(
      buildReleaseList(RELEASES, everyone, [...newerReads, listsRead], null).latestUnread?.id,
    ).toBe('update-ready-and-fixes-2026-11');
    expect(
      buildReleaseList(RELEASES, everyone, [...newerReads, listsRead, updateReadyRead], null)
        .latestUnread?.id,
    ).toBe('export-fixes-2026-10');
    expect(
      buildReleaseList(
        RELEASES,
        everyone,
        [...newerReads, listsRead, updateReadyRead, exportRead],
        null,
      ).latestUnread?.id,
    ).toBe(ID);
    expect(
      buildReleaseList(RELEASES, member, [...newerReads, listsRead], null).latestUnread?.id,
    ).toBe('update-ready-and-fixes-2026-11');
    expect(
      buildReleaseList(RELEASES, member, [...newerReads, listsRead, updateReadyRead], null)
        .latestUnread?.id,
    ).toBe(ID);
    expect(legacyAnnouncementsFor(RELEASES, everyone, listsSeen)[0]?.id).toBe(
      'update-ready-and-fixes-2026-11',
    );
    expect(legacyAnnouncementsFor(RELEASES, everyone, updateReadySeen)[0]?.id).toBe(
      'export-fixes-2026-10',
    );
    expect(
      legacyAnnouncementsFor(RELEASES, everyone, {
        ...updateReadySeen,
        'export-fixes-2026-10': true,
      })[0],
    ).toEqual({
      id: ID,
      date: '2026-10-31',
      title: release().title,
      body: release().summary,
      cta: { href: OVERDUE_VIEW, label: 'Open purchase orders' },
    });
    // Whoever can open the team calendar, and not the purchase orders list.
    const scheduler: ReleaseViewer = {
      role: 'staff',
      permissions: ['schedule:read'],
      enabledModules: ['schedule'],
    };
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: ID first with listsSeen): the update-ready-and-fixes
    // release has no link, so it is first with no button until it is seen too.
    expect(legacyAnnouncementsFor(RELEASES, scheduler, listsSeen)[0]?.id).toBe(
      'update-ready-and-fixes-2026-11',
    );
    expect(legacyAnnouncementsFor(RELEASES, scheduler, listsSeen)[0]?.cta).toBeUndefined();
    expect(legacyAnnouncementsFor(RELEASES, scheduler, updateReadySeen)[0]?.id).toBe(ID);
    expect(legacyAnnouncementsFor(RELEASES, scheduler, updateReadySeen)[0]?.cta).toEqual({
      href: '/dashboard/schedule',
      label: 'Open the team calendar',
    });
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: ID first with listsSeen): the same, for a member with
    // no permission.
    expect(legacyAnnouncementsFor(RELEASES, member, listsSeen)[0]?.id).toBe(
      'update-ready-and-fixes-2026-11',
    );
    expect(legacyAnnouncementsFor(RELEASES, member, updateReadySeen)[0]).toEqual({
      id: ID,
      date: '2026-10-31',
      title: release().title,
      body: release().summary,
      cta: { href: '/dashboard/settings/notifications', label: 'Open notification settings' },
    });
    // On the phone, Open purchase orders opens its Purchase orders list (the
    // query dropped: no Overdue view there) and Open the team calendar its
    // Schedule; notification settings have no screen of their own there, so
    // a member told only the digest line gets the title and summary alone.
    expect(phone('src/components/onboarding/whats-new.tsx')).toContain(
      "const showCta = !!cta && rewriteWebPath(cta.href) !== '/';",
    );
    const rewrite = phone('src/lib/web-path-rewrite.ts');
    expect(rewrite).toContain(
      "{ re: /\\/dashboard\\/purchase-orders(\\?.*)?$/, to: () => '/purchase-orders' },",
    );
    expect(rewrite).toContain("{ re: /\\/dashboard\\/schedule(\\/.*)?$/, to: () => '/schedule' },");
    expect(rewrite).toContain("{ re: /^\\/dashboard(\\/.*)?$/, to: () => '/' },");
    expect(rewrite).not.toContain('\\/dashboard\\/settings');
  });

  it("uses the screens' own words", () => {
    const text = readerText(release()).join(' ');
    expect(text).toContain(TAB_LABELS.overdue);
    expect(text).toContain('None or No supplier');
    expect(text).toContain('Make recurring');
    // The button reads "Export" (CSV is only in its accessible name).
    expect(text).toContain('Search and Export work on it too.');
    expect(text).not.toContain('Export CSV');
    expect(text).toContain('Recurring POs');
    expect(text).toContain('Recurring purchase orders notification');
    expect(text).toContain('As of date');
    // The notes it describes say what the form had, and ask for a choice.
    expect(
      unofferedDestinationNote('purchase_order', { name: 'Staging', why: 'not_a_site' }),
    ).toMatch(/choose a destination\.$/);
    expect(unofferedSupplierNote('template', { name: 'Acme Paper', why: 'archived' })).toMatch(
      /was archived, so choose a supplier\.$/,
    );
  });

  it('claims nothing the product does not do, and never "book" for a quantity', () => {
    const text = readerText(release()).join(' ');
    expect(text).not.toMatch(/\bbook\b/i);
    expect(text).not.toMatch(/email sent|emailed|automatically sent|guarantee/i);
    // The run says why; it does not fix the template by itself.
    expect(entry('recurring-run-says-why').whatChanged).toContain('names the template and why');
    // A creator is told only while they hold purchase_orders:manage and
    // purchase_orders:read (the cron's
    // creatorsWhoManageAndReadPurchaseOrders, slice 8 review), and only of a
    // template whose purchase order could not be saved: the cron's creators
    // are templatesSkipped's, and the templates whose purchase order could
    // not be sent, or that had nothing to order, are names alone (review of
    // this publish; it said "the person who created the template" of every
    // line).
    expect(entry('recurring-run-says-why').howItAffectsYou).toContain(
      "The notification goes to your organization's owners and admins. For a template whose purchase order could not be saved, it also goes to the person who created the template, if they can still edit templates.",
    );
    const cron = source('app/api/cron/recurring-pos/route.ts');
    expect(cron).toContain('const creators = summary.templatesSkipped.map((s) => s.createdBy);');
    expect(cron.match(/createdBy/g)).toHaveLength(1);
    const run = source('server/services/recurring-pos.ts');
    expect(run).toContain('templatesSendFailed: string[];');
    expect(run).toContain('templatesWithNothingOrderable: string[];');
    expect(run).toContain(
      'templatesSkipped.push({ templateId: tpl.id, name: tpl.name, reason, createdBy: tpl.created_by ?? null });',
    );
    // The past is told as it was: a deleted destination's template DID create
    // purchase orders (the run line says so), so the template line does not
    // say it created none (slice 8 review).
    expect(entry('recurring-template-names-unoffered-choices').whyItMatters).not.toMatch(
      /creates no purchase orders/,
    );
    expect(entry('recurring-run-says-why').whatChanged).toContain(
      'still created purchase orders to that location',
    );
    // Make recurring already named a deleted destination (#334): only the
    // archived supplier is new there.
    expect(entry('recurring-template-names-unoffered-choices').whatChanged).toContain(
      'Make recurring names an archived supplier the same way',
    );
    // Saving with no choice keeps none, as the box shows: said plainly,
    // including a save made for something else, which removes an archived
    // supplier the purchase order and template saves would accept (slice 8
    // review; owner question 7).
    expect(entry('po-edit-names-unoffered-choices').howItAffectsYou).toContain(
      'If you save without choosing, even to change something else, the draft is saved with none, as the box shows.',
    );
    expect(entry('po-edit-names-unoffered-choices').howItAffectsYou).toContain(
      "An archived supplier isn't in the list, so saving the draft removes it.",
    );
    expect(entry('recurring-template-names-unoffered-choices').howItAffectsYou).toContain(
      'If you save it without choosing, even to change something else, it is saved with none.',
    );
    expect(entry('recurring-template-names-unoffered-choices').howItAffectsYou).toContain(
      "An archived supplier isn't in the list, so saving the template removes it.",
    );
  });

  // The redesign's published fixes told every web user on 2026-10-20 that
  // "the Placed date on Purchase orders now shows your own day". This branch
  // prints the organization's day in both lists (owner question 1), so its
  // line is worded as a change from that note, not as news (slice 8 review).
  it("words the Placed date as a change from the redesign's published note", () => {
    const published = RELEASES.find((r) => r.id === 'redesign-web-fixes-2026-10');
    expect(published?.status).toBe('published');
    expect(
      published?.entries.find((e) => e.id === 'web-times-in-your-time-zone')?.whatChanged,
    ).toContain('the Placed date on Purchase orders now shows your own day');
    expect(entry('po-list-overdue-view').whatChanged).toContain(
      "The list's Placed date now shows the day in your organization's time zone, not your own, so everyone sees the same date.",
    );
  });

  // Added by docs/whats-new-small-fixes-8 (2026-10-31, review of this
  // publish). The weekly digest and fixes release told whoever can open the
  // calendar on 2026-10-06 that "Today's mark and each event are now placed by
  // your own day." This branch places both on the organization's day, the
  // same for every viewer, so the calendar line is worded as a change from
  // that note, as the Placed line is.
  it("words the calendar's days as a change from the weekly digest release's published note", () => {
    const published = RELEASES.find((r) => r.id === 'weekly-digest-and-fixes-2026-10');
    expect(published?.status).toBe('published');
    const calendarToday = published?.entries.find((e) => e.id === 'calendar-today');
    expect(calendarToday?.whatChanged).toContain(
      "Today's mark and each event are now placed by your own day.",
    );
    // The same readers: whoever can open the calendar.
    expect(calendarToday?.audience).toEqual(entry('calendar-last-evening-and-zone').audience);
    expect(entry('calendar-last-evening-and-zone').whatChanged).toContain(
      "place each event on its date and print its time in your organization's time zone, not your own, and the calendar marks your organization's today.",
    );
    // Each event's cell and today come from the organization's zone, on the
    // server and in the browser alike.
    const calendar = source('components/schedule/schedule-calendar.tsx');
    expect(calendar).toContain('const key = orgDayOf(ev.startsAt, timeZone);');
    expect(calendar).toContain('const isToday = d.ymd === todayYmd;');
    expect(calendar).not.toContain('useHydrated');
    expect(page('schedule/page.tsx')).toContain('const today = zonedParts(new Date(), timeZone);');
  });

  // Edit event kept a wall clock and converted it back on every save, so an
  // event at the other occurrence of the repeated hour moved an hour
  // unchanged (production's form too). Told in the calendar line.
  it('says that an unchanged Edit event save no longer moves an event in the hour the clocks go back', () => {
    expect(entry('calendar-last-evening-and-zone').whatChanged).toContain(
      'In the hour the clocks go back, saving Edit event without changing its time no longer moves the event by an hour.',
    );
  });

  // Added by docs/whats-new-small-fixes-8 (2026-10-31): the words changed
  // when they were re-read against 919281a1c at publish, each with the code
  // it rests on.
  it('rests the words re-read at publish on the code', () => {
    // A phone shows only the title and the summary, and its own screens did
    // not change: the forms and the calendar are said to be on the web too.
    expect(release().summary).toContain(
      "Also on the web, editing a draft purchase order or a recurring template names a destination or supplier you can't pick there, instead of keeping it out of sight, and the team calendar shows events late on its last date.",
    );
    // The dashboard's overdue line leads to the Overdue view and no longer
    // suggests updating the ETA ("Chase your suppliers or update the ETA."):
    // only a draft can be edited, and no button moves an ordered purchase
    // order back to a draft.
    const dashboard = page('page.tsx');
    expect(dashboard).toContain('detail: OVERDUE_PO_ATTENTION_DETAIL,');
    expect(dashboard).toContain("href: '/dashboard/purchase-orders?status=overdue',");
    expect(OVERDUE_PO_ATTENTION_DETAIL).toBe(
      'Expected receipt date has passed. Chase your suppliers.',
    );
    expect(page('purchase-orders/[id]/edit/page.tsx')).toContain(
      "if ((po as { status?: string }).status !== 'draft') {",
    );
    expect(source('server/services/purchase-orders.ts')).toContain(
      "throw new ServiceError('forbidden', 'Only draft purchase orders can be edited.');",
    );
    expect(source('components/po/po-actions.tsx')).not.toContain("setStatus('draft')");
    expect(entry('po-list-overdue-view').howItAffectsYou).toContain(
      "The dashboard's line no longer suggests updating the expected date, which can't be changed once a purchase order is ordered.",
    );
    // The run's notification, and the audit log's System row for a template
    // whose purchase order could not be saved.
    const runs = source('server/services/recurring-pos.ts');
    // Re-pinned by fix/recurring-po-auto-order-words-b64-b105 (B64, B105, 2026-11-02; was: "created its purchase order as a draft, but it could not be sent. Open it in Purchase orders and send it."): the notice names Mark as ordered, on the web, as this release's line does, and says what the run did: it marks a purchase order as ordered and sends nothing to the supplier ("1 marked as ordered", was "1 sent"). A template is edited on the web, in Recurring POs (was: "Edit or disable it.").
    expect(runs).toContain(
      'created its purchase order as a draft, but it could not be marked as ordered. Open it in Purchase orders on the web and select Mark as ordered.',
    );
    expect(runs).not.toContain('and send it.');
    expect(runs).not.toContain('and send them.');
    expect(runs).not.toContain('Edit or disable');
    expect(runs).not.toMatch(/\$\{summary\.sent\} sent\b/);
    // Re-pinned in review of this publish (was: "open it in Purchase orders
    // and send it", the notification's own words): a draft's page has no
    // Send. Its button is Mark as ordered, the same status change the
    // auto-send makes, and the phone shows a draft read-only, so the line
    // names Mark as ordered, on the web.
    const actions = source('components/po/po-actions.tsx');
    expect(actions).toContain('<Pencil className="h-4 w-4" /> Edit');
    expect(actions).toContain('<Send className="h-4 w-4" /> Mark as ordered');
    expect(actions).toContain('<X className="h-4 w-4" /> Cancel PO');
    // B54: the button asks first; the question's own button makes the change.
    expect(actions).toContain("onClick={() => setAsking('ordered')}");
    expect(actions).toContain("onConfirm={() => setStatus('ordered')}");
    expect(runs).toContain(
      "await new PurchaseOrdersService(this.ctx).updateStatus(po.id, 'ordered');",
    );
    expect(SHORTFALL_PO_PHONE_REVIEW_COPY).toBe('Review and order this draft on the web.');
    expect(phone('src/lib/po-draft-review.ts')).toContain(
      'export const PO_DRAFT_REVIEW_COPY = SHORTFALL_PO_PHONE_REVIEW_COPY;',
    );
    expect(entry('recurring-run-says-why').howItAffectsYou).toContain(
      'If it says a purchase order could not be sent, open it in Purchase orders on the web and select Mark as ordered.',
    );
    expect(entry('recurring-run-says-why').howItAffectsYou).not.toContain('send it');
    // The template's mode was called Auto-send in its form and its list.
    // Re-pinned by fix/recurring-po-auto-order-words-b64-b105 (B105, 2026-11-02; was: '<SelectItem value="send">Auto-send to supplier</SelectItem>' and "{tpl.send_mode === 'send' ? 'Auto-send' : 'Draft'}"): the mode only marks the purchase order as ordered and sends nothing to the supplier, so the form and the list now name what it does. This published line keeps the name the mode had when it was published; the new name is told in its own What's New entry.
    const panel = source('components/po/recurring-templates-panel.tsx');
    expect(panel).toContain('<SelectItem value="send">Mark as ordered automatically</SelectItem>');
    expect(panel).toContain("{tpl.send_mode === 'send' ? 'Auto-order' : 'Draft'}");
    expect(panel).not.toContain('Auto-send');
    expect(entry('recurring-run-says-why').whatChanged).toContain(
      'It also names a template set to Auto-send whose purchase order could not be sent, kept as a draft.',
    );
    expect(runs).toContain("event: 'recurring_po_template.run_skipped',");
    expect(formatAuditEvent('recurring_po_template.run_skipped')).toBe(
      'Recurring PO template · Run Skipped',
    );
    expect(page('audit/page.tsx')).toContain("if (!can(ctx, 'activity_logs:read')) {");
    expect(entry('recurring-run-says-why').howItAffectsYou).toContain(
      'A template whose purchase order could not be saved is also recorded in the audit log, for people who can view it.',
    );
    // An event's page prints in the organization's zone, as the calendar
    // does, and New event and Edit event say their zone and refuse a time
    // the clocks skip, under its field, saving nothing.
    expect(page('schedule/[id]/page.tsx')).toContain(
      'subline={formatEventRange(event.startsAt, event.endsAt, event.allDay, timeZone)}',
    );
    const form = source('components/schedule/schedule-event-form.tsx');
    expect(form).toContain('Times are in {zone}.');
    expect(form).toContain("That start time doesn't exist in ");
    expect(form).toContain('(the clocks change). Pick another time.');
    expect(form).toContain('if (!startsAtIso || nextEndError) {');
    expect(entry('calendar-last-evening-and-zone').whatChanged).toContain(
      "The calendar and each event's page place each event on its date and print its time in your organization's time zone",
    );
    expect(entry('calendar-last-evening-and-zone').howItAffectsYou).toBe(
      "Every event that starts on a date the calendar shows is on it. If you enter a time that doesn't exist in your organization's time zone, in the hour the clocks go forward, New event and Edit event say so under the field and save nothing until you choose another time.",
    );
  });

  // Added by docs/whats-new-small-fixes-8 (2026-10-31, review of this
  // publish). Owner question 7 of #374 shipped as its default: an archived
  // supplier is named under the box and not offered, so Edit purchase order
  // and the recurring forms open on No supplier and a save that does not
  // choose one removes it, as two lines say. A later decision keeps an
  // archived supplier, shown as "Name (archived)"; it is not built. A change
  // that offers one fails here: reword both lines in place, and tell the
  // change in its own release.
  it('rests the archived supplier sentences on the code, so offering an archived supplier forces a rewording', () => {
    // Named, not offered: only an active supplier is folded into the select.
    expect(source('server/services/lib/unoffered-choices.ts')).toContain(
      "else if (row.deleted_at) unoffered.set(id, { name, why: 'archived' });",
    );
    expect(page('purchase-orders/[id]/edit/page.tsx')).toContain(
      'if (unofferedSuppliers) supplierOptions = [...supplierOptions, ...unofferedSuppliers.fold];',
    );
    expect(page('purchase-orders/recurring/page.tsx')).toContain('...unofferedSuppliers.fold,');
    // Both forms open on No supplier for a supplier the select does not offer.
    expect(source('components/po/po-form.tsx')).toContain(
      "const openingSupplierId = initialSupplierOffered ? (initial?.supplierId ?? '') : '';",
    );
    expect(source('components/po/recurring-templates-panel.tsx')).toContain(
      "supplierId: supplierOffered ? supplierId : '',",
    );
    expect(entry('po-edit-names-unoffered-choices').howItAffectsYou).toContain(
      "An archived supplier isn't in the list, so saving the draft removes it.",
    );
    expect(entry('recurring-template-names-unoffered-choices').howItAffectsYou).toContain(
      "An archived supplier isn't in the list, so saving the template removes it.",
    );
  });
});
