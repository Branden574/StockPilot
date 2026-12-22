import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  hasPermission,
  isManagerOrAbove,
  MODULE_REGISTRY,
  PERMISSIONS,
  releaseSchema,
  ROLE_PERMISSIONS,
  type ModuleId,
  type Release,
  type ReleaseViewer,
} from '@stockpilot/core';

import { countReadScope, mayReadCount } from '@/lib/auth/count-read-scope';

import { buildReleaseList, visibleReleases } from './logic';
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

// Added by docs/releases-low-critical-pages (2026-11-18): the Low + critical pages and list value release (whoever can read items: every role by default), published later, at the top, below the Liquid Glass draft.
const LOW_CRITICAL_ID = 'low-critical-pages-and-list-value-2026-11';
// Added by docs/whats-new-2026-11-19-errors (2026-11-19): the count start access check release (a manager or above who can assign counts, where Cycle Counts is on), published later, at the top, below the Liquid Glass draft.
const COUNT_START_ACCESS_ID = 'count-start-access-check-2026-11';
// Added by docs/whats-new-2026-11-21-phone (2026-11-21): the phone authenticator set-up release (every member: three of its five entries have no audience), published later, at the top, below the Liquid Glass draft.
// Added by docs/whats-new-blocked-activity (2026-11-21): the Blocked activity release (owners and Super Admins), published later, at the top, below the Liquid Glass draft.
const BLOCKED_ID = 'blocked-activity-2026-11';
const BLOCKED_CURRENT_ID = 'blocked-activity-current-password-and-set-up-code-2026-11';
const SIGNIN_ID = 'sign-in-alerts-2026-11';
const PHONE_LARGE_ID = 'phone-large-text-2026-11';
const RECOVERY_ID = 'recovery-code-signs-out-other-devices-2026-11';
const UPLOAD_ID = 'upload-checks-2026-11';
const POLICY_ID = 'policy-sign-off-2026-11';
const UPLOAD_MSG_ID = 'upload-messages-2026-11';
// Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
const MAINT_ID = 'maintenance-photos-link-2026-12';
const CRATE_ID = 'crate-on-rack-and-assistant-2026-12';
// Added by docs/whats-new-count-notes-and-maintenance (2026-12-02): the count notes and maintenance release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
const COUNT_NOTES_ID = 'count-notes-and-maintenance-2026-12';
// Added by docs/whats-new-sign-in-alert-network-mark (2026-12-02): the sign-in alert network mark release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
const SIGNIN_NET_ID = 'sign-in-alert-network-mark-2026-12';
// Added by docs/whats-new-count-screen-large-text (2026-12-02): the open cycle count at the largest text sizes release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
const LARGE_TEXT_ID = 'count-screen-large-text-2026-12';
// Added by docs/whats-new-clearer-messages (2026-12-02): the clearer messages release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
const CLEARER_ID = 'clearer-error-messages-2026-12';
// Added by docs/whats-new-lists-text-size (2026-12-02): the phone lists release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
const PHONELISTS_ID = 'phone-lists-text-size-2026-12';
const REFUSALS_ID = 'clearer-refusals-and-audit-details-2026-12';
const PO_ACCESS_ID = 'purchase-order-access-2026-12';
const PHONE_WS_ID = 'phone-workspaces-and-unsent-work-2026-12';
const RACKS_ID = 'picking-racks-shown-first-2026-12';
const PHONE_RACKS_ID = 'phone-rack-choice-2026-12';
const PHONE_SI_ID = 'phone-workspace-and-sign-in-2026-12';
const PPM_ID = 'picking-permissions-and-messages-2026-12';
const PHONE_TOUR_ID = 'phone-tour-and-sign-out-2026-12';
const PICK_ID = 'picking-rack-choice-2026-12';
const SYNC_ID = 'phone-sync-label-2026-12';
const ADMIN_ID = 'admin-screens-follow-permissions-2026-12';
const PICTURE_ID = 'picture-upload-limits-2026-12';
const PAUSEDKEY_ID = 'api-key-paused-by-stockpilot-2026-12';
const STOCK_ID = 'stock-entry-guards-2026-12';
const PO_ID = 'po-import-keeps-number-2026-11';
const BUNDLE_ID = 'bundle-component-search-2026-11';
const PHOTOS_ID = 'phone-item-photos-2026-11';
const POLICY_PHONE_ID = 'policy-sign-off-phone-2026-11';
const VENDOR_ID = 'vendor-risk-reviews-2026-11';
const PHONE_SET_UP_ID = 'phone-authenticator-set-up-2026-11';
// Added by docs/whats-new-small-fixes-1119 (2026-11-19): the export, receipt and access release (every member: its access entry has no audience), published later, at the top, below the Liquid Glass draft.
const EXPORT_RECEIPT_ACCESS_ID = 'export-receipt-access-fixes-2026-11';
// Added by docs/whats-new-receiving-shown-to-managers (2026-11-19): the receiving release (whoever can open a purchase order where Receiving is on), published later, at the top, below the Liquid Glass draft.
const RECEIVING_ID = 'receiving-shown-to-managers-2026-11';

/**
 * Added by docs/whats-new-count-read-rule (2026-11-15): the cycle counts
 * release for #558 (squash 29cb97190, web only, no phone update, no
 * migration), published at the top, directly below the Liquid Glass draft.
 * Two entries, for organizations with Cycle counts on:
 *
 *  - a viewer who can open Cycle counts sees their warehouses' counts in the
 *    count list (whoever can open Cycle counts);
 *  - a count with no warehouse of its own shows to the person it is assigned
 *    to (whoever can open Cycle counts or assigns counts).
 *
 * The other change of #558, the Email card in Settings, Profile, is its own
 * release for every organization (email-change-expired-2026-11,
 * registry.email-change-expired.test.ts). Both share one minute; this one is
 * the newer of the two, so it is the notice for a reader both reach. Its own
 * file, so the release tests other open branches edit stay as they are.
 *
 * Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15): the
 * settings and module check releases are published later, directly above this
 * release and below the Liquid Glass draft. Each changed line has its own note.
 *
 * Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15): the
 * navigation release is published later still, directly below the draft and
 * above the settings release. Each changed line has its own note.
 */
const ID = 'count-read-rule-2026-11';
const LIST_ID = 'count-list-shows-readable-warehouses';
const ASSIGNEE_ID = 'count-without-warehouse-follows-assignee';
const EMAIL_RELEASE_ID = 'email-change-expired-2026-11';
const PHONE_SCREENS_ID = 'phone-screens-by-access-2026-11';
// Added by docs/whats-new-unreadable-access-and-settings (2026-11-15): the settings release (whoever can open the settings pages and panels it names) and the module check release (every member), published later, directly above this one.
const SETTINGS_ID = 'settings-not-loaded-2026-11';
const MODULE_CHECK_ID = 'module-check-try-again-2026-11';
// Added by docs/whats-new-navigation-keeps-choices (2026-11-15): the navigation release (owners and admins who can open Settings, Navigation), published later, directly above the settings release.
const NAVIGATION_ID = 'navigation-keeps-choices-2026-11';
// Added by docs/whats-new-invitation-audit (2026-11-15): the invitation audit release (whoever can view the audit log), published later, directly above the navigation release.
// Added by docs/whats-new-api-key-audit (2026-11-15): the API key audit release (whoever can view the audit log), published later, directly above the invitation audit release.
const API_KEY_AUDIT_ID = 'api-key-audit-2026-11';
// Added by docs/whats-new-authenticator-set-up-first (2026-11-15): the authenticator set-up release (every member: its entry has no audience), published later, at the top, below the Liquid Glass draft.
const AUTH_SET_UP_ID = 'authenticator-set-up-first-2026-11';
// Added by docs/whats-new-delete-account-confirm (2026-11-16): the delete account release (every member: its entry has no audience), published later, at the top, below the Liquid Glass draft.
const DELETE_CONFIRM_ID = 'delete-account-confirm-2026-11';
// Added by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16): the Integrations and schedule event release (whoever can manage integrations where Integrations is on, and whoever can manage the schedule where Schedule is on), published later, at the top, below the Liquid Glass draft.
const CONNECTION_SCHEDULE_ID = 'connection-and-schedule-messages-2026-11';
// Added by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16): the emptied fields and schedule completion release (owners and admins, managers for its location and category entries, and whoever manages the schedule or suppliers with those modules on), published later, at the top, below the Liquid Glass draft.
const EMPTIED_FIELDS_ID = 'emptied-fields-and-schedule-completion-2026-11';
const INVITATION_AUDIT_ID = 'invitation-audit-2026-11';
// Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, so it is read with the newer releases.
// Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), so it is read or seen with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
// Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches the same readers as the invitation audit release, so it is read or seen with it, and the notice this test checks is the one it checked before.
const newerRead = [
  // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
  // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
  // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
  // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches owners and admins, managers for its location and category entries, and whoever manages the schedule or suppliers with those modules on, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
  // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
  // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
  // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
  // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: without it): the phone large text release is published later, at the top, and reaches every member (its one entry has no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
  // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
  // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
  // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the list takes it too.
  // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: without it): the bundle component search release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
  // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
  // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
  // Re-pinned by docs/whats-new-crate-on-rack-and-assistant (2026-12-01; was: without it): the rack and crate release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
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
  PPM_ID,
  PHONE_TOUR_ID,
  PHONE_SI_ID,
  PHONE_RACKS_ID,
  RACKS_ID,
  PICK_ID,
  PHONE_WS_ID,
  PO_ACCESS_ID,
  SYNC_ID,
  REFUSALS_ID,
  ADMIN_ID,
  PICTURE_ID,
  PAUSEDKEY_ID,
  PHONELISTS_ID,
  CLEARER_ID,
  LARGE_TEXT_ID,
  SIGNIN_NET_ID,
  COUNT_NOTES_ID,
  CRATE_ID,
  // Re-pinned by docs/whats-new-stock-guards (2026-12-01; was: without it): the stock entry guards release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
  STOCK_ID,
  MAINT_ID,
  PO_ID,
  BUNDLE_ID,
  // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: without it): the phone item photos release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
  PHOTOS_ID,
  UPLOAD_MSG_ID,
  POLICY_PHONE_ID,
  POLICY_ID,
  VENDOR_ID,
  UPLOAD_ID,
  RECOVERY_ID,
  PHONE_LARGE_ID,
  SIGNIN_ID,
  BLOCKED_CURRENT_ID,
  BLOCKED_ID,
  PHONE_SET_UP_ID,
  // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
  COUNT_START_ACCESS_ID,
  // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
  EXPORT_RECEIPT_ACCESS_ID,
  // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: without it): the receiving release is published later, at the top, and reaches whoever can open a purchase order where Receiving is on (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
  RECEIVING_ID,
  LOW_CRITICAL_ID,
  EMPTIED_FIELDS_ID,
  CONNECTION_SCHEDULE_ID,
  DELETE_CONFIRM_ID,
  AUTH_SET_UP_ID,
  API_KEY_AUDIT_ID,
  INVITATION_AUDIT_ID,
  NAVIGATION_ID,
  SETTINGS_ID,
  MODULE_CHECK_ID,
].map((releaseId) => ({
  release_id: releaseId,
  // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: revision 1): the API key audit release is re-announced as revision 2, so a read of it is recorded at revision 2.
  // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: releaseId === 'api-key-audit-2026-11' ? 2 : 1): the emptied fields and schedule completion release is re-announced as revision 2, so a read of it is recorded at revision 2.
  revision: releaseId === 'api-key-audit-2026-11' || releaseId === EMPTIED_FIELDS_ID ? 2 : 1,
  dismissed_at: null,
  opened_at: '2026-11-15T04:30:00Z',
  read_at: '2026-11-15T04:30:00Z',
}));

const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (entryId: string) => release().entries.find((e) => e.id === entryId)!;

const viewer = (
  role: ReleaseViewer['role'],
  permissions: ReleaseViewer['permissions'],
  enabledModules: ReleaseViewer['enabledModules'],
): ReleaseViewer => ({ role, permissions, enabledModules });
const EVERY_MODULE = Object.keys(MODULE_REGISTRY) as ModuleId[];
const NO_CYCLE_COUNTS = EVERY_MODULE.filter((m) => m !== 'cycle_counts');
const owner = viewer('owner', [...PERMISSIONS], EVERY_MODULE);
const admin = viewer('admin', ROLE_PERMISSIONS.admin, EVERY_MODULE);
const staff = viewer('staff', ROLE_PERMISSIONS.staff, ['cycle_counts']);
const defaultViewer = viewer('viewer', ROLE_PERMISSIONS.viewer, ['cycle_counts']);
const member = viewer('viewer', [], []);
const entriesFor = (v: ReleaseViewer) =>
  visibleReleases(RELEASES, v)
    .find((r) => r.id === ID)
    ?.entries.map((e) => e.id) ?? [];

const REPO = resolve(__dirname, '../../../../..');
const repoFile = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
/** A source file under apps/web/src, as written. */
const source = (rel: string) => repoFile(`apps/web/src/${rel}`);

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
describe('the count read rule release: order, status and date', () => {
  // Renamed by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: "is published once, as revision 1, directly below the Liquid Glass draft and above the email change release of the same minute, the newest published release"): the settings and module check releases are published later, directly below the draft and above this one, and the settings release is the newest published. Claim kept: published once, as revision 1, directly above the email change release of the same minute.
  // Renamed by docs/whats-new-navigation-keeps-choices (2026-11-15; was: "is published once, as revision 1, directly below the settings and module check releases (published later, below the Liquid Glass draft at the top) and above the email change release of the same minute"): the navigation release is published later still, above the settings release. Claim kept: published once, as revision 1, directly above the email change release of the same minute.
  it('is published once, as revision 1, directly below the navigation, settings and module check releases (published later, below the Liquid Glass draft at the top) and above the email change release of the same minute', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().withdrawnNote).toBeUndefined();
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: RELEASES.slice(0, 21), without them): the settings and module check releases are published later, at the top, directly below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: RELEASES.slice(0, 23), without it): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: RELEASES.slice(0, 24), without it): the invitation audit release is published later, at the top, directly below the Liquid Glass draft.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: RELEASES.slice(0, 25), without it): the API key audit release is published later, at the top, directly below the Liquid Glass draft.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: RELEASES.slice(0, 28)): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: RELEASES.slice(0, 29)): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES.slice(0, 30)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(0, 31)): the receiving release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(0, 32)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(0, 33)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(0, 34)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(0, 35)): the Blocked activity release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(0, 38)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(0, 40)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and the list takes it too.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(0, 41)): the policy sign-off release is published at the top, below the Liquid Glass draft, so the list takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    expect(RELEASES.slice(0, 127).map((r) => [r.id, r.status])).toEqual([
      ['liquid-glass-2026-11', 'draft'], ['phone-count-done-and-scan-way-back-2026-12', 'published'], ['phone-long-counts-open-quickly-2026-12', 'published'], ['phone-long-lists-and-adjustments-2026-12', 'published'], ['report-pdfs-faster-2026-12', 'published'], ['reports-count-every-row-2026-12', 'published'], ['item-forms-offer-your-charters-2026-12', 'published'], ['phone-reinstall-asks-for-sign-in-2026-12', 'published'], ['long-lists-load-more-2026-12', 'published'], ['public-order-lists-and-rental-orders-2026-12', 'published'], ['purchase-order-received-line-by-line-2026-12', 'published'], ['authenticator-changes-are-emailed-2026-12', 'published'], ['tracking-page-return-button-for-older-orders-2026-12', 'published'], ['assign-delivery-list-skips-disabled-members-2026-12', 'published'], ['phone-order-load-error-try-again-2026-12', 'published'], ['phone-receive-every-line-and-scan-notice-2026-12', 'published'], ['purchase-order-lines-and-import-re-parse-2026-12', 'published'], ['phone-order-photos-and-import-review-lines-2026-12', 'published'], ['long-lists-imports-and-the-public-order-form-2026-12', 'published'], ['exports-photos-accounts-counts-and-background-tabs-2026-12', 'published'], ['item-boxes-on-five-screens-search-all-items-2026-12', 'published'], ['authenticator-set-up-list-on-team-page-and-phone-2026-12', 'published'], ['pending-invitations-shown-to-people-who-hold-invite-members-2026-12', 'published'], ['authenticator-code-asked-before-any-organization-data-2026-12', 'published'], ['phone-sign-in-notice-help-desk-view-and-export-files-2026-12', 'published'], ['joining-from-an-invitation-confirms-an-emailed-code-2026-12', 'published'], ['invitation-limits-photo-identification-limit-and-public-link-access-2026-12', 'published'], ['phone-email-status-workspace-removal-and-proof-of-delivery-2026-12', 'published'], ['return-links-signature-photos-schedule-and-warehouse-limits-2026-12', 'published'], ['view-permission-and-charter-saves-2026-12', 'published'], ['phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12', 'published'],
      ['procedure-video-and-delivery-map-fixes-2026-12', 'published'], ['items-and-books-preview-photos-follow-the-mouse-2026-12', 'published'], ['failed-page-reads-show-in-the-page-2026-12', 'published'], ['keyboard-focus-and-upload-boxes-2026-12', 'published'], ['po-import-picker-and-rack-grid-long-names-2026-12', 'published'], ['single-label-prints-at-the-avery-first-label-2026-12', 'published'],
      ['item-page-head-fits-narrow-windows-2026-12', 'published'],
      ['low-stock-alert-switch-works-2026-12', 'published'],
      ['avery-sheet-labels-print-in-the-sheet-positions-2026-12', 'published'],
      ['phone-select-bar-more-at-the-largest-text-sizes-2026-12', 'published'],
      ['notice-print-and-label-sheet-pages-2026-12', 'published'],
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the list takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: without it): the bundle component search release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-crate-on-rack-and-assistant (2026-12-01; was: without it): the rack and crate release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      ['phone-sign-out-ends-this-phone-only-2026-12', 'published'], ['rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12', 'published'], ['notification-switches-stop-in-app-and-push-2026-12', 'published'], ['portal-says-when-access-could-not-be-checked-2026-12', 'published'], ['phone-grid-one-column-at-the-largest-text-sizes-2026-12', 'published'], ['po-import-long-descriptions-2026-12', 'published'], ['phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12', 'published'], ['phone-filtered-counts-2026-12', 'published'], ['cost-history-days-portal-orders-and-count-alerts-2026-12', 'published'], ['printed-pdf-dates-and-count-sheet-parts-2026-12', 'published'], ['size-receive-headings-link-removal-and-count-sheet-speed-2026-12', 'published'], ['filtered-cycle-counts-2026-12', 'published'], ['rack-grid-2026-12', 'published'], ['phone-1-5-0-grid-racks-and-offline-order-2026-12', 'published'], ['phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12', 'published'], ['sports-size-fields-and-stale-tab-downloads-2026-12', 'published'], ['items-sites-returns-and-plain-messages-2026-12', 'published'], ['phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12', 'published'], ['database-changes-and-afternoon-fixes-2026-12', 'published'], ['sign-in-search-and-reports-2026-12', 'published'], ['buttons-tiles-time-zones-and-keyboard-2026-12', 'published'], ['plain-refusals-and-warehouse-access-check-2026-12', 'published'], ['security-settings-messages-and-page-rules-2026-12', 'published'], ['messages-organization-and-permission-rules-2026-12', 'published'], ['menus-and-messages-follow-access-2026-12', 'published'], ['settings-ask-first-and-plainer-words-2026-12', 'published'], ['team-removal-and-resend-2026-12', 'published'], ['clearer-confirmations-and-messages-2026-12', 'published'], ['cycle-count-access-2026-12', 'published'], ['phone-delete-account-and-ipad-cards-2026-12', 'published'], ['email-change-own-record-2026-12', 'published'], ['ai-assistant-chat-on-screen-2026-11', 'published'], ['web-list-limits-2026-12', 'published'], ['web-small-fixes-b158-2026-12', 'published'], [PPM_ID, 'published'], [PHONE_TOUR_ID, 'published'], [PHONE_SI_ID, 'published'], [PHONE_RACKS_ID, 'published'], [RACKS_ID, 'published'], [PICK_ID, 'published'], [PHONE_WS_ID, 'published'], [PO_ACCESS_ID, 'published'], [SYNC_ID, 'published'],
      [REFUSALS_ID, 'published'],
      [ADMIN_ID, 'published'],
      [PICTURE_ID, 'published'],
      [PAUSEDKEY_ID, 'published'],
      [PHONELISTS_ID, 'published'],
      [CLEARER_ID, 'published'],
      [LARGE_TEXT_ID, 'published'],
      [SIGNIN_NET_ID, 'published'],
      [COUNT_NOTES_ID, 'published'],
      [CRATE_ID, 'published'],
      // Re-pinned by docs/whats-new-stock-guards (2026-12-01; was: without it): the stock entry guards release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      [STOCK_ID, 'published'],
      [MAINT_ID, 'published'],
      [PO_ID, 'published'],
      [BUNDLE_ID, 'published'],
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: without it): the phone item photos release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      [PHOTOS_ID, 'published'],
      [UPLOAD_MSG_ID, 'published'],
      [POLICY_PHONE_ID, 'published'],
      [POLICY_ID, 'published'],
      [VENDOR_ID, 'published'],
      [UPLOAD_ID, 'published'],
      [RECOVERY_ID, 'published'],
      [PHONE_LARGE_ID, 'published'],
      [SIGNIN_ID, 'published'],
      [BLOCKED_CURRENT_ID, 'published'],
      [BLOCKED_ID, 'published'],
      [PHONE_SET_UP_ID, 'published'],
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, directly below the Liquid Glass draft.
      [COUNT_START_ACCESS_ID, 'published'],
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, directly below the Liquid Glass draft.
      [EXPORT_RECEIPT_ACCESS_ID, 'published'],
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: without it): the receiving release is published later, at the top, directly below the Liquid Glass draft.
      [RECEIVING_ID, 'published'],
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, directly below the Liquid Glass draft.
      [LOW_CRITICAL_ID, 'published'],
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, directly below the Liquid Glass draft.
      [EMPTIED_FIELDS_ID, 'published'],
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, directly below the Liquid Glass draft.
      ['connection-and-schedule-messages-2026-11', 'published'],
      ['delete-account-confirm-2026-11', 'published'],
      ['authenticator-set-up-first-2026-11', 'published'],
      ['api-key-audit-2026-11', 'published'],
      ['invitation-audit-2026-11', 'published'],
      [NAVIGATION_ID, 'published'],
      [SETTINGS_ID, 'published'],
      [MODULE_CHECK_ID, 'published'],
      [ID, 'published'],
      [EMAIL_RELEASE_ID, 'published'],
      [PHONE_SCREENS_ID, 'published'],
    ]);
    expect(RELEASES.find((r) => r.status === 'published')?.id).toBe(
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: ID): the settings release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: SETTINGS_ID): the navigation release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: NAVIGATION_ID): the invitation audit release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: the invitation audit release): the API key audit release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: the API key audit release): the authenticator set-up release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: the authenticator set-up release): the delete account release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: DELETE_CONFIRM_ID): the Integrations and schedule event release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: CONNECTION_SCHEDULE_ID): the emptied fields and schedule completion release is published after it, at the top, the newest published release.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: EMPTIED_FIELDS_ID): the Low + critical pages and list value release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: the Low + critical pages and list value release): the receiving release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: the receiving release): the export, receipt and access release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: the export, receipt and access release): the count start access check release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: the count start access check release): the phone authenticator set-up release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: PHONE_SET_UP_ID): the Blocked activity release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: without it): the phone large text release is published later, at the top, and reaches every member (its one entry has no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: the phone large text release): the recovery code release is published at the top, below the Liquid Glass draft, so it is the first published release.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: the recovery code release): the upload checks release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so it is the newest published release.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: without it): the phone item photos release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: the phone release as the newest published release): the PO import review release is published above it.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: the PO import review release as the newest): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is the newest here.
      'phone-count-done-and-scan-way-back-2026-12',
    );
  });

  it('is dated the whole minute after #558 went live, in the past, the minute of the email change release, with the draft placeholder at or after it and no later release below', () => {
    // #558 is live in production since 2026-11-15 00:02Z.
    expect(release().publishedAt).toBe('2026-11-15T00:03:00Z');
    const at = Date.parse(release().publishedAt);
    expect(at).toBeGreaterThan(Date.parse('2026-11-15T00:02:00Z'));
    expect(at).toBeLessThanOrEqual(Date.now());
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[29]): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[30]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[31]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[32]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[33]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[34]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[37]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[38]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[40]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[41]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[44]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[77]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[124]!.publishedAt).toBe(release().publishedAt);
    expect(Date.parse(RELEASES[0]!.publishedAt)).toBeGreaterThanOrEqual(at);
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES.slice(27)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(28)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(29)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(30)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(31)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(32)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(35)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(36)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(38)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(39)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES.slice(42)): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(79)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    for (const r of RELEASES.slice(126)) {
      expect(at, r.id).toBeGreaterThan(Date.parse(r.publishedAt));
    }
  });

  it('parses under the shared schema, in plain text, with its two entries in order and no email entry', () => {
    expect(releaseSchema.safeParse(release()).success).toBe(true);
    for (const text of readerText(release())) expect(text).not.toMatch(/[<>]/);
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      [LIST_ID, 'fixed', 'Cycle counts'],
      [ASSIGNEE_ID, 'improved', 'Cycle counts'],
    ]);
    expect(readerText(release()).join(' ')).not.toMatch(/email|password/i);
  });
});

describe('the count read rule release: the words', () => {
  it('has a title and a summary that stand on their own', () => {
    expect(release().title).toBe('Who sees a cycle count is now the same everywhere');
    expect(release().summary).toBe(
      "The cycle count list, a count's page and count sheet, and the mobile app's list now follow one rule. A viewer who can open Cycle counts sees the counts of their warehouses, a count with no warehouse of its own shows to the person it is assigned to, and owners, admins, managers and members with access to every warehouse see every count, as before. No app update is needed.",
    );
  });

  it("says a viewer sees their warehouses' counts in the list, and that the web list is unchanged for everyone else", () => {
    const e = entry(LIST_ID);
    expect(e.title).toBe("Viewers see their warehouses' counts in the count list");
    expect(e.whatChanged).toBe(
      'A viewer who can open Cycle counts now sees the counts of the warehouses they are assigned to in the count list, on the web and in the mobile app.',
    );
    expect(e.whyItMatters).toBe(
      "The list showed only counts in warehouses a member can change, so a viewer's list was empty, although each of those counts opened from a link.",
    );
    // Only the web list: the mobile app's downloaded list follows the second entry.
    expect(e.howItAffectsYou).toBe(
      'Staff, managers and admins see the same counts in the web list as before. Who can enter numbers in a count is unchanged.',
    );
    expect(e.whatToDo).toBe('No action needed.');
  });

  it('says a count with no warehouse of its own shows to the person it is assigned to, and what the assigner and the counter do', () => {
    const e = entry(ASSIGNEE_ID);
    expect(e.title).toBe(
      'A count with no warehouse of its own shows to the person it is assigned to',
    );
    expect(e.whatChanged).toBe(
      "A count started for All warehouses, or for a selection of items in more than one warehouse, has no warehouse of its own. It now shows only to the person it is assigned to, and to owners, admins, managers and members with access to every warehouse. The count list, the count's page, its count sheet and variance report, and the mobile app's list after its next sync all follow this.",
    );
    expect(e.whyItMatters).toBe(
      "The count list, the count's page and the mobile app each decided this in their own way, so the same count could show in one place and not in another.",
    );
    expect(e.howItAffectsYou).toBe(
      'A count of this kind that is not assigned shows only to owners, admins, managers and members with access to every warehouse. For anyone else it is not in the list and its link opens Page not found. A member with no warehouse sees no counts, including one assigned to them. A count in one warehouse shows to members who can see that warehouse, assigned or not.',
    );
    expect(e.whatToDo).toBe(
      'If you assign counts, assign such a count to the person who will count it: open the count and choose them under Assigned to. If a count you were asked to do is missing from your list or opens Page not found, ask a manager to assign it to you.',
    );
  });

  it('says what such a count shows to now, never who it showed to before', () => {
    const text = readerText(release()).join(' ');
    expect(text).not.toMatch(/no longer/i);
    expect(text).not.toMatch(/\bbook(s|ed)?\b/i);
    expect(text).not.toMatch(/secur|vulnerab|exploit|leak|expos|attack|breach|unauthori/i);
    expect(text).not.toMatch(/[!\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  });
});

describe('the count read rule release: who is told', () => {
  it('is addressed to organizations with Cycle counts on, each entry to the people it is for', () => {
    expect(release().audience).toEqual({ modules: ['cycle_counts'] });
    // The count pages' gate: the module, and cycle_counts:read or stock:adjust.
    expect(entry(LIST_ID).audience).toEqual({
      anyPermission: ['cycle_counts:read', 'stock:adjust'],
      modules: ['cycle_counts'],
    });
    // Whoever can open Cycle counts (the counter) and whoever assigns counts.
    expect(entry(ASSIGNEE_ID).audience).toEqual({
      anyPermission: ['cycle_counts:read', 'stock:adjust', 'cycle_counts:assign'],
      modules: ['cycle_counts'],
    });
    for (const e of release().entries) {
      expect(e.link, e.id).toEqual({ href: '/dashboard/cycle-counts', label: 'Open Cycle counts' });
    }
  });

  it('reaches each reader with the entries that are theirs, and nobody where Cycle counts is off', () => {
    expect(entriesFor(owner)).toEqual([LIST_ID, ASSIGNEE_ID]);
    expect(entriesFor(admin)).toEqual([LIST_ID, ASSIGNEE_ID]);
    expect(entriesFor(viewer('manager', ROLE_PERMISSIONS.manager, ['cycle_counts']))).toEqual([
      LIST_ID,
      ASSIGNEE_ID,
    ]);
    // Staff count: the second entry tells them what to do when a count is missing.
    expect(entriesFor(staff)).toEqual([LIST_ID, ASSIGNEE_ID]);
    // A viewer given "View cycle counts" is the reader the first entry is about.
    expect(entriesFor(viewer('viewer', ['cycle_counts:read'], ['cycle_counts']))).toEqual([
      LIST_ID,
      ASSIGNEE_ID,
    ]);
    // Someone who assigns counts and cannot open the list is told the second entry.
    expect(entriesFor(viewer('manager', ['cycle_counts:assign'], ['cycle_counts']))).toEqual([
      ASSIGNEE_ID,
    ]);
    // A viewer by default cannot open Cycle counts: nothing of this release.
    expect(entriesFor(defaultViewer)).toEqual([]);
    expect(entriesFor(viewer('owner', [...PERMISSIONS], NO_CYCLE_COUNTS))).toEqual([]);
    expect(entriesFor(viewer('admin', ROLE_PERMISSIONS.admin, NO_CYCLE_COUNTS))).toEqual([]);
    expect(entriesFor(member)).toEqual([]);
  });

  // Renamed by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: "is the newest notice for a reader it reaches, and a reader it does not reach is told the email change release"): the settings and module check releases are published later and are read first. Claim kept: the notice for a reader it reaches, and the email change release for a reader it does not reach.
  it('is the notice for a reader it reaches once the later releases are read, and a reader it does not reach is told the email change release', () => {
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: nothing read): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches each reader here but the viewers, so each reader reads them first, and the notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
    for (const v of [owner, admin, staff]) {
      expect(buildReleaseList(RELEASES, v, newerRead, null).latestUnread?.id, v.role).toBe(ID);
    }
    for (const v of [defaultViewer, member, viewer('owner', [...PERMISSIONS], NO_CYCLE_COUNTS)]) {
      expect(buildReleaseList(RELEASES, v, newerRead, null).latestUnread?.id, v.role).toBe(
        EMAIL_RELEASE_ID,
      );
    }
  });
});

describe('the count read rule release: the code the words rest on', () => {
  const all = { hasAllAccess: true, readableIds: [] };
  const some = { hasAllAccess: false, readableIds: ['w1'] };
  const noWarehouse = { hasAllAccess: false, readableIds: [] };

  it('one rule: every count for managers and members with every warehouse, else readable warehouses and a count with no warehouse only for its assignee', () => {
    // Managers and above pass no access (their role sees every warehouse).
    expect(countReadScope(null, 'u1')).toEqual({ kind: 'every' });
    expect(countReadScope(all, 'u1')).toEqual({ kind: 'every' });
    for (const role of ['owner', 'admin', 'manager'] as const) {
      expect(isManagerOrAbove(role), role).toBe(true);
    }
    const scoped = countReadScope(some, 'u1');
    expect(mayReadCount(scoped, { warehouse_id: 'w1', assigned_to: null })).toBe(true);
    expect(mayReadCount(scoped, { warehouse_id: 'w1', assigned_to: 'u2' })).toBe(true);
    expect(mayReadCount(scoped, { warehouse_id: 'w2', assigned_to: 'u1' })).toBe(false);
    expect(mayReadCount(scoped, { warehouse_id: null, assigned_to: 'u1' })).toBe(true);
    expect(mayReadCount(scoped, { warehouse_id: null, assigned_to: null })).toBe(false);
    expect(mayReadCount(scoped, { warehouse_id: null, assigned_to: 'u2' })).toBe(false);
    // A member with no warehouse sees no count, an assigned one included.
    const none = countReadScope(noWarehouse, 'u1');
    expect(none).toEqual({ kind: 'none' });
    expect(mayReadCount(none, { warehouse_id: null, assigned_to: 'u1' })).toBe(false);
  });

  it('the web list, the phone list, the count page and the phone sync all ask that rule, by the warehouses a member can read', () => {
    const service = source('server/services/cycle-counts.ts');
    expect(service).toContain('const scope = await readCountScope(this.ctx);');
    // get, getDetailPage, and addNote (a note is added to a finished count only by a
    // member who may read it; the same refusal as a count that does not exist).
    expect(service.split('await this.assertMayRead(h);').length - 1).toBe(3);
    expect(service).toContain("throw new ServiceError('not_found', 'Cycle count not found');");
    expect(source('server/services/lib/count-read-scope.ts')).toContain(
      'return countReadScope(access, ctx.userId);',
    );
    // The mobile app's online list is the same list read.
    expect(source('app/api/v1/cycle-counts/route.ts')).toContain(
      'const result = await svc.listPage(',
    );
    // Its downloaded list is what the sync is sent.
    expect(source('app/api/v1/mobile/snapshot/route.ts')).toContain(
      'const countScope = countReadScope(access, ctx.userId);',
    );
    // A viewer reads their assigned warehouses and can change none; for staff
    // the two sets are the same, so the web list is unchanged for them.
    expect(source('lib/auth/warehouse.ts')).toContain(
      "const writableIds = c.role === 'viewer' ? [] : readableIds;",
    );
    // A viewer opens Cycle counts only when given the permission.
    expect(hasPermission('viewer', 'cycle_counts:read')).toBe(false);
    expect(hasPermission('viewer', 'stock:adjust')).toBe(false);
    expect(hasPermission('staff', 'cycle_counts:read')).toBe(true);
    expect(source('lib/verification/count-page-access.ts')).toContain(
      "return can(ctx, 'cycle_counts:read') || can(ctx, 'stock:adjust');",
    );
  });

  it('the words on screen: All warehouses, Assigned to, Page not found', () => {
    expect(source('components/cycle-counts/start-cycle-count-form.tsx')).toContain(
      '<SelectItem value={ALL}>All warehouses</SelectItem>',
    );
    expect(source('components/cycle-counts/cycle-count-detail.tsx')).toContain('Assigned to:');
    expect(source('app/(dashboard)/dashboard/cycle-counts/[id]/page.tsx')).toContain(
      "if (e instanceof ServiceError && e.code === 'not_found') notFound();",
    );
    expect(source('app/not-found.tsx')).toContain('Page not found');
    // Assigning is a manager's default permission, and staff do not hold it.
    expect(hasPermission('manager', 'cycle_counts:assign')).toBe(true);
    expect(hasPermission('staff', 'cycle_counts:assign')).toBe(false);
  });
});
