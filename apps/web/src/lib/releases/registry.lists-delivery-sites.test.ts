import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  MODULE_REGISTRY,
  PERMISSIONS,
  type ModuleId,
  type Release,
  type ReleaseViewer,
} from '@stockpilot/core';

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
 * Added by docs/whats-new-2026-11-02b (2026-11-02): the web changes merged on
 * 2026-11-02 (the last, #437, at 05:28:31Z; its web build answered from
 * 05:29:49Z) and S4 (#379, merged 02:00Z), in one release. No phone update
 * ships with it. It is the newest published release and sits directly below
 * the B44 phone update draft, which is dated later and stays a draft.
 * Re-pinned by docs/whats-new-2026-11-02 (2026-11-02): the B44 draft is folded
 * into update-ready-and-fixes-2026-11, published at 04:21Z, so that release
 * sits directly below this one, above the export fixes release, and no draft
 * is left.
 *
 * Its own file, so the release tests other open branches edit stay as they
 * are. These tests pin what a published release must hold: its id, status,
 * revision and date, its entries, its links and who they reach, the notice
 * and the old phone builds' list.
 */
const ID = 'lists-delivery-sites-and-fixes-2026-11';
const release = () => RELEASES.find((r) => r.id === ID)!;

const everyone: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
/** A member who holds no permission and no module. */
const member: ReleaseViewer = { role: 'viewer', permissions: [], enabledModules: [] };

/** '/dashboard/orders?x=y' -> does app/(dashboard)/dashboard/orders/page.tsx exist? */
const DASHBOARD_APP_DIR = resolve(__dirname, '../../app/(dashboard)');
function pageExistsFor(href: string): boolean {
  const path = href.split('?')[0]!.replace(/\/+$/, '');
  return existsSync(resolve(DASHBOARD_APP_DIR, `.${path}`, 'page.tsx'));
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

/**
 * Added by docs/whats-new-s43a-2026-11 (2026-11-02): the two releases
 * published after this one, directly below the B44 phone update draft and
 * above this release. The authenticator code release reaches every member (no
 * entry has an audience); the integration retries release reaches whoever
 * manages integrations with the Integrations module on, the owner here among
 * them. A test that expects this release to be a reader's notice, or first in
 * an old phone build's list, reads or sees both first (a read of a release a
 * reader is not told changes nothing).
 */
const AUTH_CODE_ID = 'authenticator-code-requests-2026-11';
const RETRIES_ID = 'integration-retries-2026-11';
/**
 * Added by docs/whats-new-2026-11-02d (2026-11-02): the Export items, phone
 * update, clearer web messages and QW1 releases, published later still, at
 * the top. All four reach every member (each has an entry with no
 * audience), so they are read or seen with the releases below them.
 */
const NIGHT_IDS = [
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
  // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers where those modules are on and whoever can manage the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
  // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (every role by default; not a member with no permission), an owner with every permission included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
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
];
// Added by docs/whats-new-2026-11-02c (2026-11-02): the web fixes and archived charters releases, published later, at the top; read and seen with the newer releases below.
const WEB_FIXES_ID = 'web-fixes-2026-11-02';
const CHARTERS_ID = 'archived-charters-2026-11';
// Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without NIGHT_IDS): the releases in NIGHT_IDS are published later, at the top.
const newerReads = [...NIGHT_IDS, WEB_FIXES_ID, CHARTERS_ID, AUTH_CODE_ID, RETRIES_ID].map(
  (id) => ({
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
  }),
);
const newerSeen: Record<string, boolean> = {
  // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: without NIGHT_IDS): the releases in NIGHT_IDS are published later, at the top.
  ...Object.fromEntries(NIGHT_IDS.map((id) => [id, true])),
  [WEB_FIXES_ID]: true,
  [CHARTERS_ID]: true,
  [AUTH_CODE_ID]: true,
  [RETRIES_ID]: true,
};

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
describe('the lists, delivery sites and fixes release (2026-11-02)', () => {
  // Renamed by docs/whats-new-s43a-2026-11 (2026-11-02; was: "is published once, as revision 1, directly below the B44 phone update draft and above the export fixes release", with ID at RELEASES[19], the export fixes release at RELEASES[20] and ID the first published release): the authenticator code and integration retries releases are published later, directly below the B44 phone update draft and above this one, so it and the export fixes release move down by two, and it is the third published release. Claim kept: published once, as revision 1, below the B44 phone update draft and directly above the export fixes release.
  // Renamed by docs/whats-new-2026-11-02 (2026-11-02; was: "... (published later, below the B44 phone update draft) and above the export fixes release", with the draft at RELEASES[0], ID at RELEASES[21] and the export fixes release at RELEASES[22]): the draft is folded into the update-ready-and-fixes release, published at 04:21Z, directly below this one and above the export fixes release. Claim kept: directly below the authenticator code and integration retries releases.
  it('is published once, as revision 1, directly below the authenticator code and integration retries releases (published later, at the top) and above the update-ready-and-fixes release, which is above the export fixes release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    // Re-pinned by docs/whats-new-2026-11-02 (2026-11-02; was: the B44 phone update draft at 0, a draft, the two newer releases at 1 and 2, ID at 3 and the export fixes release at 4): the two newer releases and ID each move up one place, the update-ready-and-fixes release takes 3, and the export fixes release stays at 4.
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
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    expect(RELEASES[145]?.id).toBe(AUTH_CODE_ID);
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: every pinned position one place higher): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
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
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: every pinned position one place higher): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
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
    expect(RELEASES[146]?.id).toBe(RETRIES_ID);
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: every pinned position one place higher): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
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
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: every pinned position one place higher): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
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
    expect(RELEASES[147]?.id).toBe(ID);
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: every pinned position one place higher): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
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
    expect(RELEASES[148]?.id).toBe('update-ready-and-fixes-2026-11');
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
    expect(
      // Re-pinned by docs/whats-new-2026-11-02c (2026-11-02; was: slice(0, 3)): the web fixes and archived charters releases are published later, at the top.
      // Re-pinned by docs/whats-new-2026-11-02d (2026-11-02; was: slice(2, 5)): the Export items, phone update, clearer web messages and QW1 releases are published later, at the top.
      // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: slice(6, 9)): the S2 release is published later, at the top.
      // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: slice(7, 10)): the count sheet release is published later, at the top.
      RELEASES.filter((r) => r.status === 'published')
        // Re-pinned by feat/order-add-all (2026-11-10; was: slice(8, 11)): the Add all release is published later, at the top.
        // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: slice(9, 12)): the returns request and names release is published later, at the top.
        // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: slice(10, 13)): the phone appearance and returns release is published later, at the top, and reaches every member.
        // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: .slice(11, 14)): the Release count, AI Assistant and not found releases are published later, at the top, so these move down by three.
        // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: .slice(14, 17)): the emailed links release is published later, at the top, so these move down by one.
        // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: .slice(15, 18)): the phone authenticator code and access check releases are published later, at the top, so these move down by two.
        // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: .slice(17, 20)): the order request alerts release is published later, at the top, so these move down by one.
        // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: .slice(18, 21)): the phone screens by access release is published later, at the top, so these move down by one.
        // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: .slice(19, 22)): the count read rule and email change releases are published later, at the top, so these move down by two.
        // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: .slice(21, 24)): the settings and module check releases are published later, at the top, so these move down by two.
        // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: .slice(23, 26)): the navigation release is published later, at the top, so these move down by one.
        // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: .slice(24, 27) of the published releases): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: .slice(25, 28) of the published releases): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: .slice(26, 29) of the published releases): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: .slice(27, 30) of the published releases): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: .slice(28, 31) of the published releases): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: .slice(29, 32) of the published releases): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: .slice(30, 33) of the published releases): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: .slice(31, 34) of the published releases): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: .slice(32, 35) of the published releases): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: .slice(33, 36) of the published releases): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: .slice(34, 37)): the phone authenticator set-up release is published at the top of the published list, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: .slice(35, 38)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: .slice(38, 41)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: .slice(39, 42)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: .slice(41, 44)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: .slice(42, 45)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
        // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: .slice(47, 50)): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
        // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: .slice(48, 51): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
        // Re-pinned by docs/whats-new-count-screen-large-text (2026-12-02; was: .slice(53, 56)): the open cycle count at the largest text sizes release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by docs/whats-new-paused-key-list (2026-12-02; was: .slice(56, 59)): the paused key list release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
        // Re-pinned by wn/whats-new-1210d (2026-12-10; was: .slice(96, 99)): two more releases are published above these (the PO import review release and the filtered counts phone release), so the slice moves down by two.
        // Re-pinned by wn/phone-n93-published (2026-12-10; was: slice(98, 101)): the Grid one-column phone release is published above these (its read comes first in a list of newer reads), so the slice takes one more.
        .slice(144, 147)
        .map((r) => r.id),
    ).toEqual([AUTH_CODE_ID, RETRIES_ID, ID]);
  });

  it('is dated in the past on a whole minute, after its last change went live, and after every release below it', () => {
    const at = Date.parse(release().publishedAt);
    expect(release().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(at).toBeLessThanOrEqual(Date.now());
    // #437 merged at 05:28:31Z and its web build answered from 05:29:49Z.
    expect(at).toBeGreaterThanOrEqual(Date.parse('2026-11-02T05:28:31Z'));
    expect(at).toBeGreaterThanOrEqual(Date.parse('2026-11-02T05:29:49Z'));
    expect(at).toBeLessThanOrEqual(Date.parse('2026-11-03T00:00:00Z'));
    const index = RELEASES.findIndex((r) => r.id === ID);
    for (const r of RELEASES.slice(index + 7)) {
      expect(at, r.id).toBeGreaterThan(Date.parse(r.publishedAt));
    }
  });

  it('has at most twelve entries, each with its own id and an answer to all four questions', () => {
    const entries = release().entries;
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.length).toBeLessThanOrEqual(12);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
    for (const e of entries) {
      expect(e.whatChanged.length, e.id).toBeGreaterThan(0);
      expect(e.whyItMatters.length, e.id).toBeGreaterThan(0);
      expect(e.howItAffectsYou.length, e.id).toBeGreaterThan(0);
      expect(e.whatToDo.length, e.id).toBeGreaterThan(0);
    }
  });

  it('links only to dashboard pages that exist, and every linked entry says who can reach it, with real permission and module names', () => {
    const linked = release().entries.filter((e) => e.link);
    expect(linked.map((e) => e.id)).toEqual([
      'lists-keep-search-and-filters',
      'delivery-sites-by-name-and-deleted-driver',
      'calendar-more-lists-the-day',
      'maintenance-draft-reminder-setting-words',
    ]);
    const known = new Set<string>(PERMISSIONS);
    for (const e of linked) {
      expect(e.link!.href, e.id).toMatch(/^\/dashboard(\/|$)/);
      expect(pageExistsFor(e.link!.href), `${e.id} -> ${e.link!.href}`).toBe(true);
      expect(e.audience, e.id).toBeDefined();
      for (const p of e.audience?.anyPermission ?? []) {
        expect(known.has(p), `${e.id}: ${p}`).toBe(true);
      }
      for (const m of e.audience?.modules ?? []) {
        expect(Object.keys(MODULE_REGISTRY), `${e.id}: ${m}`).toContain(m);
      }
    }
    expect(release().audience).toBeUndefined();
  });

  // Renamed by docs/whats-new-s43a-2026-11 (2026-11-02; was: "reaches every member, so it is the first notice for an owner and for a member with no permission, and an old phone build lists it first", with nothing read or seen): the authenticator code release, published later above it, reaches every member, and the integration retries release, published later too, reaches the owner, so every reader here reads or sees both first. Claim kept: it reaches every member, it is the first notice for an owner and for a member with no permission once those newer releases are read, and an old phone build lists it first once they are seen.
  it('reaches every member, so it is the first notice for an owner and for a member with no permission once the newer releases are read, and an old phone build lists it first once they are seen', () => {
    expect(
      visibleReleases(RELEASES, member)
        .find((r) => r.id === ID)
        ?.entries.map((e) => e.id),
    ).toEqual([
      'pdf-photos-on-white',
      'mistyped-link-not-found',
      'password-reset-asks-for-authenticator-code',
    ]);
    expect(
      visibleReleases(RELEASES, everyone)
        .find((r) => r.id === ID)
        ?.entries.map((e) => e.id),
    ).toEqual(release().entries.map((e) => e.id));
    for (const v of [everyone, member]) {
      expect(buildReleaseList(RELEASES, v, newerReads, null).latestUnread?.id, v.role).toBe(ID);
    }
    expect(legacyAnnouncementsFor(RELEASES, everyone, newerSeen)[0]).toEqual({
      id: ID,
      date: '2026-11-02',
      title: release().title,
      body: release().summary,
      cta: { href: '/dashboard/inventory', label: 'Open Items' },
    });
    // A member reaches no linked entry, so an old phone build shows the title
    // and the summary alone.
    expect(legacyAnnouncementsFor(RELEASES, member, newerSeen)[0]).toEqual({
      id: ID,
      date: '2026-11-02',
      title: release().title,
      body: release().summary,
    });
  });

  it('is in every feed and in the fingerprint, so publishing it changes what clients observe', () => {
    expect(buildReleaseList(RELEASES, everyone, [], null).releases.map((r) => r.id)).toContain(ID);
    expect(ANNOUNCEMENTS.map((a) => a.id)).toContain(ID);
    expect(registryFingerprint(RELEASES)).toContain(`${ID}@1:published`);
    expect(registryFingerprint(RELEASES)).not.toBe(
      registryFingerprint(RELEASES.filter((r) => r.id !== ID)),
    );
  });

  it('promises no phone update, and says which lines are on the web and which in the mobile app', () => {
    const text = readerText(release()).join(' ');
    expect(text).not.toMatch(
      /App Store|TestFlight|update the (mobile )?app|after the latest update/i,
    );
    expect(release().summary).toMatch(/^On the web, /);
    expect(release().summary).toContain('On the web and in the mobile app, delivery sites');
    expect(release().summary).toContain('In the mobile app, long AI Assistant chats');
  });
});
