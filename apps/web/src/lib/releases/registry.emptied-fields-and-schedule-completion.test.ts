import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  PERMISSIONS,
  releaseSchema,
  ROLE_PERMISSIONS,
  roleCanHandOutKits,
  type ModuleId,
  type Release,
  type ReleaseViewer,
} from '@stockpilot/core';

import { buildReleaseList, legacyAnnouncementsFor, visibleReleases } from './logic';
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
 * Added by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16):
 * the What's New for #595 (squash c05cf8ffa, live in production since
 * 2026-11-16 12:10:47Z) and #597 (squash 0a6215d57, live since 12:32:17Z),
 * published at the top, below the Liquid Glass draft and above the
 * Integrations and schedule event release. Web only: no phone update and no
 * migration. Its own file, so the release tests other open branches edit stay
 * as they are.
 */
const ID = 'emptied-fields-and-schedule-completion-2026-11';
const SCHEDULE_ENTRY = 'schedule-complete-kit-warehouse-refused';
const SUPPLIER_ENTRY = 'supplier-emptied-field-cleared';
const CHARTER_WAREHOUSE_ENTRY = 'charter-warehouse-emptied-field-cleared';
const LOCATION_ENTRY = 'location-emptied-notes-cleared';
const CATEGORY_ENTRY = 'category-emptied-description-cleared';
const ENTRY_IDS = [
  SCHEDULE_ENTRY,
  SUPPLIER_ENTRY,
  CHARTER_WAREHOUSE_ENTRY,
  LOCATION_ENTRY,
  CATEGORY_ENTRY,
];
const CONNECTION_SCHEDULE_ID = 'connection-and-schedule-messages-2026-11';
// Added by docs/releases-low-critical-pages (2026-11-18): the Low + critical pages and list value release (whoever can read items: every role by default), published later, at the top, below the Liquid Glass draft.
const LOW_CRITICAL_ID = 'low-critical-pages-and-list-value-2026-11';
const lowCriticalRead = {
  release_id: LOW_CRITICAL_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-18T10:01:00Z',
  read_at: '2026-11-18T10:01:00Z',
};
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
const blockedRead = {
  release_id: BLOCKED_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-21T18:20:00Z',
  read_at: '2026-11-21T18:20:00Z',
};
const blockedCurrentRead = {
  release_id: BLOCKED_CURRENT_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-22T05:43:00Z',
  read_at: '2026-11-22T05:43:00Z',
};
const signInRead = {
  release_id: SIGNIN_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-22T06:01:00Z',
  read_at: '2026-11-22T06:01:00Z',
};
const phoneLargeRead = {
  release_id: PHONE_LARGE_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-23T06:01:00Z',
  read_at: '2026-11-23T06:01:00Z',
};
const recoveryRead = {
  release_id: RECOVERY_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-23T06:31:00Z',
  read_at: '2026-11-23T06:31:00Z',
};
const policyRead = {
  release_id: POLICY_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-28T16:26:00Z',
  read_at: '2026-11-28T16:26:00Z',
};
// Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
const maintRead = {
  release_id: MAINT_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-01T11:13:00Z',
  read_at: '2026-12-01T11:13:00Z',
};
const crateRead = {
  release_id: CRATE_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-01T20:55:00Z',
  read_at: '2026-12-01T20:55:00Z',
};
const countNotesRead = {
  release_id: COUNT_NOTES_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-02T02:40:00Z',
  read_at: '2026-12-02T02:40:00Z',
};
const signInNetRead = {
  release_id: SIGNIN_NET_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-02T10:41:00Z',
  read_at: '2026-12-02T10:41:00Z',
};
const largeTextRead = {
  release_id: LARGE_TEXT_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-02T12:46:00Z',
  read_at: '2026-12-02T12:46:00Z',
};
const clearerRead = {
  release_id: CLEARER_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-02T20:16:00Z',
  read_at: '2026-12-02T20:16:00Z',
};
const refusalsRead = {
  release_id: REFUSALS_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-03T09:26:00Z',
  read_at: '2026-12-03T09:26:00Z',
};
const poAccessRead = {
  release_id: PO_ACCESS_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-04T02:01:00Z',
  read_at: '2026-12-04T02:01:00Z',
};
const phoneWsRead = {
  release_id: PHONE_WS_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-04T02:46:00Z',
  read_at: '2026-12-04T02:46:00Z',
};
const racksRead = {
  release_id: RACKS_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-04T04:48:00Z',
  read_at: '2026-12-04T04:48:00Z',
};
const phoneRacksRead = {
  release_id: PHONE_RACKS_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-04T09:46:00Z',
  read_at: '2026-12-04T09:46:00Z',
};
const phoneSignInRead = {
  release_id: PHONE_SI_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-04T17:46:00Z',
  read_at: '2026-12-04T17:46:00Z',
};
const ppmRead = {
  release_id: PPM_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-06T23:59:30Z',
  read_at: '2026-12-06T23:59:30Z',
};
const phoneDelRead = {
  release_id: 'phone-delete-account-and-ipad-cards-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const cycleRead = {
  release_id: 'cycle-count-access-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const phoneGridRead = {
  release_id: 'phone-1-5-0-grid-racks-and-offline-order-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-09T23:17:00Z',
  read_at: '2026-12-09T23:17:00Z',
};
const rackGridRead = {
  release_id: 'rack-grid-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-10T01:48:00Z',
  read_at: '2026-12-10T01:48:00Z',
};
const filteredRead = {
  release_id: 'filtered-cycle-counts-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-10T01:48:00Z',
  read_at: '2026-12-10T01:48:00Z',
};
const costHistoryRead = {
  release_id: 'cost-history-days-portal-orders-and-count-alerts-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-10T08:25:00Z',
  read_at: '2026-12-10T08:25:00Z',
};
const phoneTonightRead = {
  release_id: 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-10T10:06:00Z',
  read_at: '2026-12-10T10:06:00Z',
};
// Re-pinned by wn/whats-new-1210d (2026-12-10; was: the newest-notice read set without the filtered counts phone release): that release is published at 2026-12-10T10:05:00Z, directly below the phone release above it, so its read comes right after.
const poImportRead = { release_id: 'po-import-long-descriptions-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T11:03:00Z', read_at: '2026-12-10T11:03:00Z' };
// Re-pinned by wn/phone-n93-published (2026-12-10; was: the Grid one-column phone release a draft below the filtered counts release, and the lists of newer releases, reads and drafts without it): that release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder and above the PO import review release, so it is the newest published release and its read comes first.
// Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
const phoneOneColumnRead = { release_id: 'phone-grid-one-column-at-the-largest-text-sizes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T17:33:00Z', read_at: '2026-12-10T17:33:00Z' };
// Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
// Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
const wn1211Read0 = { release_id: 'single-label-prints-at-the-avery-first-label-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' };
const wn1211Read1 = { release_id: 'item-page-head-fits-narrow-windows-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' };
const wn1211Read2 = { release_id: 'low-stock-alert-switch-works-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' };
const wn1211Read3 = { release_id: 'avery-sheet-labels-print-in-the-sheet-positions-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' };
// Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
const wn1211bRead0 = { release_id: 'procedure-video-and-delivery-map-fixes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' };
const wn1211bRead1 = { release_id: 'items-and-books-preview-photos-follow-the-mouse-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' };
const wn1211bRead2 = { release_id: 'failed-page-reads-show-in-the-page-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' };
const wn1211bRead3 = { release_id: 'keyboard-focus-and-upload-boxes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' };
const wn1211bRead4 = { release_id: 'po-import-picker-and-rack-grid-long-names-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' };
// Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
const wn1211cRead = { release_id: 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-12T00:00:00Z', read_at: '2026-12-12T00:00:00Z' };
// Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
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
const phoneFilteredRead = { release_id: 'phone-filtered-counts-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T10:06:00Z', read_at: '2026-12-10T10:06:00Z' };
const printedPdfRead = {
  release_id: 'printed-pdf-dates-and-count-sheet-parts-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-10T06:29:00Z',
  read_at: '2026-12-10T06:29:00Z',
};
const sizeReceiveRead = {
  release_id: 'size-receive-headings-link-removal-and-count-sheet-speed-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-10T01:48:00Z',
  read_at: '2026-12-10T01:48:00Z',
};
const phoneRead = {
  release_id: 'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-09T19:39:00Z',
  read_at: '2026-12-09T19:39:00Z',
};
const sportsRead = {
  release_id: 'sports-size-fields-and-stale-tab-downloads-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-09T12:01:00Z',
  read_at: '2026-12-09T12:01:00Z',
};
const itemsSitesRead = {
  release_id: 'items-sites-returns-and-plain-messages-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-09T02:06:00Z',
  read_at: '2026-12-09T02:06:00Z',
};
const phone150Read = {
  release_id: 'phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-08T22:58:00Z',
  read_at: '2026-12-08T22:58:00Z',
};
const databaseAfternoonRead = {
  release_id: 'database-changes-and-afternoon-fixes-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-08T22:46:00Z',
  read_at: '2026-12-08T22:46:00Z',
};
const signInSearchRead = {
  release_id: 'sign-in-search-and-reports-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-08T19:40:00Z',
  read_at: '2026-12-08T19:40:00Z',
};
const buttonsRead = {
  release_id: 'buttons-tiles-time-zones-and-keyboard-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-08T19:40:00Z',
  read_at: '2026-12-08T19:40:00Z',
};
const plainRead = {
  release_id: 'plain-refusals-and-warehouse-access-check-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const settingsMsgRead = {
  release_id: 'security-settings-messages-and-page-rules-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const orgRulesRead = {
  release_id: 'messages-organization-and-permission-rules-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const menusAccessRead = {
  release_id: 'menus-and-messages-follow-access-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const wordsRead = {
  release_id: 'settings-ask-first-and-plainer-words-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const teamRead = {
  release_id: 'team-removal-and-resend-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const confirmationsRead = {
  release_id: 'clearer-confirmations-and-messages-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const emailRead = {
  release_id: 'email-change-own-record-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const b84Read = {
  release_id: 'ai-assistant-chat-on-screen-2026-11',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const b90Read = {
  release_id: 'web-list-limits-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const b158Read = {
  release_id: 'web-small-fixes-b158-2026-12',
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-07T00:00:30Z',
  read_at: '2026-12-07T00:00:30Z',
};
const phoneTourRead = {
  release_id: PHONE_TOUR_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-06T23:59:30Z',
  read_at: '2026-12-06T23:59:30Z',
};
const pickRead = {
  release_id: PICK_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-04T02:59:00Z',
  read_at: '2026-12-04T02:59:00Z',
};
const syncRead = {
  release_id: SYNC_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-03T10:36:00Z',
  read_at: '2026-12-03T10:36:00Z',
};
const adminRead = {
  release_id: ADMIN_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-03T06:54:00Z',
  read_at: '2026-12-03T06:54:00Z',
};
const pictureRead = {
  release_id: PICTURE_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-03T02:41:00Z',
  read_at: '2026-12-03T02:41:00Z',
};
const pausedKeyRead = {
  release_id: PAUSEDKEY_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-02T22:16:00Z',
  read_at: '2026-12-02T22:16:00Z',
};
const phoneListsRead = {
  release_id: PHONELISTS_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-02T21:36:00Z',
  read_at: '2026-12-02T21:36:00Z',
};
const stockRead = {
  release_id: STOCK_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-01T16:35:00Z',
  read_at: '2026-12-01T16:35:00Z',
};
const poRead = {
  release_id: PO_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-12-01T00:22:00Z',
  read_at: '2026-12-01T00:22:00Z',
};
const bundleRead = {
  release_id: BUNDLE_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-30T23:27:00Z',
  read_at: '2026-11-30T23:27:00Z',
};
const photosRead = {
  release_id: PHOTOS_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-30T11:28:00Z',
  read_at: '2026-11-30T11:28:00Z',
};
const uploadMsgRead = {
  release_id: UPLOAD_MSG_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-29T07:15:00Z',
  read_at: '2026-11-29T07:15:00Z',
};
const policyPhoneRead = {
  release_id: POLICY_PHONE_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-28T17:26:00Z',
  read_at: '2026-11-28T17:26:00Z',
};
const vendorRead = {
  release_id: VENDOR_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-28T11:36:00Z',
  read_at: '2026-11-28T11:36:00Z',
};
const uploadRead = {
  release_id: UPLOAD_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-28T06:58:00Z',
  read_at: '2026-11-28T06:58:00Z',
};
const PHONE_SET_UP_ID = 'phone-authenticator-set-up-2026-11';
// Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: PHONE_SET_UP_AT = '2026-11-21T02:31:00Z'): the Liquid Glass draft placeholder is now the minute of the Blocked activity release, published later, above the phone authenticator set-up release.
// Re-pinned by docs/whats-new-sign-in-alerts-and-reader (2026-11-22; was: BLOCKED_AT = '2026-11-21T18:19:00Z'): the Liquid Glass draft placeholder is now the minute of the Blocked activity current password and set-up code release, published later, above the Blocked activity release.
// Re-pinned by docs/whats-new-sign-in-alerts-and-reader (2026-11-22; was: BLOCKED_CURRENT_AT = '2026-11-22T05:42:00Z'): the Liquid Glass draft placeholder is now the minute of the sign-in alerts release, published later, above the Blocked activity current password and set-up code release.
// Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: SIGNIN_AT = '2026-11-22T06:08:00Z'): the Liquid Glass draft placeholder is now the minute of the phone large text release, published later, above this one.
// Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: VENDOR_AT = '2026-11-28T11:30:00Z'): the Liquid Glass draft placeholder is now the minute of the policy sign-off release, published later, above this one.
// Re-pinned by docs/whats-new-upload-messages (2026-11-29; was: POLICY_PHONE_AT = '2026-11-28T17:25:00Z'): the Liquid Glass draft placeholder is now the minute of the clearer upload messages release, published later, above this one.
// Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: PHOTOS_AT = '2026-11-30T11:23:00Z'): the Liquid Glass draft placeholder is now the minute of the bundle component search release, published later, at the top.
// Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: BUNDLE_AT = '2026-11-30T23:22:00Z'): the Liquid Glass draft placeholder is now the minute of the PO import number release, published at the top.
// Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
// Re-pinned by docs/whats-new-count-notes-and-maintenance (2026-12-02; was: '2026-12-01T20:50:00Z'): the count notes and maintenance release is published above the rack and crate release, so the Liquid Glass placeholder takes its minute, 2026-12-02T02:39:00Z.
// Re-pinned by release-notes/settings-messages-and-page-rules (2026-12-08; was: '2026-12-07T15:46:00Z'): the settings messages and page rules release is published at the top, so the Liquid Glass placeholder takes its minute.
// Re-pinned by wn/whats-new-1210d (2026-12-10; was: '2026-12-10T10:05:00Z'): the PO import review release (N91) is published at 2026-12-10T11:02:00Z, so the Liquid Glass placeholder takes that minute.
// Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
const MAINT_AT = RELEASES[30]!.publishedAt;
const phoneSetUpRead = {
  release_id: PHONE_SET_UP_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-21T02:32:00Z',
  read_at: '2026-11-21T02:32:00Z',
};
// Added by docs/whats-new-small-fixes-1119 (2026-11-19): the export, receipt and access release (every member: its access entry has no audience), published later, at the top, below the Liquid Glass draft.
const EXPORT_RECEIPT_ACCESS_ID = 'export-receipt-access-fixes-2026-11';
const exportReceiptAccessRead = {
  release_id: EXPORT_RECEIPT_ACCESS_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-19T15:31:00Z',
  read_at: '2026-11-19T15:31:00Z',
};
// Added by docs/whats-new-receiving-shown-to-managers (2026-11-19): the receiving release (whoever can open a purchase order where Receiving is on), published later, at the top, below the Liquid Glass draft.
const RECEIVING_ID = 'receiving-shown-to-managers-2026-11';
const DELETE_CONFIRM_ID = 'delete-account-confirm-2026-11';
const PUBLISHED_AT = '2026-11-16T12:33:00Z';
const LIVE_595 = '2026-11-16T12:10:47Z';
const LIVE_597 = '2026-11-16T12:32:17Z';
const SUPPLIERS_LINK = { href: '/dashboard/suppliers', label: 'Open Suppliers' };
const LOCATIONS_LINK = { href: '/dashboard/locations', label: 'Open Locations' };
const CATEGORIES_LINK = { href: '/dashboard/categories', label: 'Open Categories' };

/** The sentences server/services/schedule.ts answers, as the reader text quotes them. */
// Added by bundles/hand-out-follows-the-manager-rule (2026-11-16): revision 2 quotes the role refusal Mark complete answers.
const COMPLETE_ROLE_REFUSED =
  "You can't complete this event because its kit has to be handed out by a manager. Ask a manager to complete it.";
// Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: quoted by the reader text): the warehouse refusal of completing, which revision 2 does not quote (nobody reads it from Mark complete); the code still holds it, after the role check.
const COMPLETE_REFUSED =
  "You can't complete this event because you don't have write access to the warehouse its kit comes from. Ask a manager to complete it, or to give you access to that warehouse.";
const EVENT_WAREHOUSE_REFUSED =
  "You don't have write access to the warehouse set for this event, so nothing was saved. Choose a warehouse you work in, or ask a manager.";
const KIT_WAREHOUSE_REFUSED =
  "You don't have write access to the warehouse this event's kit comes from, so nothing was saved. Choose a warehouse you work in, or ask a manager.";
const UPDATE_REFUSED = "You can't change this event. Ask a manager.";

const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;

const viewer = (
  role: ReleaseViewer['role'],
  permissions: ReleaseViewer['permissions'],
  enabledModules: ModuleId[] = [],
): ReleaseViewer => ({ role, permissions, enabledModules });
const both: ModuleId[] = ['suppliers', 'schedule'];
const owner = viewer('owner', [...PERMISSIONS], both);
const admin = viewer('admin', ROLE_PERMISSIONS.admin, both);
const manager = viewer('manager', ROLE_PERMISSIONS.manager, both);
const staff = viewer('staff', ROLE_PERMISSIONS.staff, both);
const member = viewer('viewer', ROLE_PERMISSIONS.viewer, both);
const scheduleOnly = viewer('staff', ['schedule:manage'], ['schedule']);
const suppliersOnly = viewer('staff', ['suppliers:manage'], ['suppliers']);
const organizationOnly = viewer('staff', ['organization:update']);
const locationsOnly = viewer('staff', ['locations:manage']);
const categoriesOnly = viewer('staff', ['categories:manage']);
const shown = (v: ReleaseViewer) => visibleReleases(RELEASES, v).find((r) => r.id === ID);

const REPO = resolve(__dirname, '../../../../..');
/** A source file in the repository, as written. */
const source = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
const WEB = 'apps/web/src';
const DASHBOARD = `${WEB}/app/(dashboard)/dashboard`;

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
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the emptied fields and schedule completion release: order, status and date', () => {
  // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: as revision 1): the release is told again as revision 2; its place and date stay.
  // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: directly below the Liquid Glass draft, the newest published release): the Low + critical pages and list value release is published later, at the top, directly below the Liquid Glass draft.
  it('is published once, as revision 2, directly below the Low + critical pages and list value release (published later, below the Liquid Glass draft at the top) and above the Integrations and schedule event release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(2);
    expect(release().withdrawnNote).toBeUndefined();
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES.slice(0, 21)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(0, 22)): the receiving release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(0, 23)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(0, 24)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(0, 25)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(0, 26)): the Blocked activity release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(0, 29)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(0, 31)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and the list takes it too.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(0, 32)): the policy sign-off release is published at the top, below the Liquid Glass draft, so the list takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    expect(RELEASES.slice(0, 118).map((r) => [r.id, r.status])).toEqual([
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
      [ID, 'published'],
      [CONNECTION_SCHEDULE_ID, 'published'],
      [DELETE_CONFIRM_ID, 'published'],
    ]);
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: ID): the Low + critical pages and list value release is published after it, at the top, the newest published release.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: the Low + critical pages and list value release): the receiving release is published after it, at the top, the newest published release.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: the receiving release): the export, receipt and access release is published after it, at the top, the newest published release.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: the export, receipt and access release): the count start access check release is published after it, at the top, the newest published release.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: COUNT_START_ACCESS_ID): the phone authenticator set-up release is published after it, at the top, the newest published release.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: PHONE_SET_UP_ID): the Blocked activity release is published after it, at the top, the newest published release.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: toBe(UPLOAD_ID)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so it is the newest published release.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: toBe(UPLOAD_MSG_*)): the phone item photos release is published at the top, below the Liquid Glass draft, so it is the first notice and the placeholder is its minute.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: toBe(BUNDLE_ID)): the PO import number release is published at the top, below the Liquid Glass draft, so it is the newest published release.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: the phone release as the newest published): the PO import review release is published above it.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: the PO import review release as the newest published): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is the newest published release.
    expect(RELEASES.find((r) => r.status === 'published')?.id).toBe('phone-count-done-and-scan-way-back-2026-12');
  });

  // Added by bundles/hand-out-follows-the-manager-rule (2026-11-16): revision 2 is told again.
  it('is told again to whoever read revision 1, and a read of revision 2 counts as read', () => {
    const readAt = (revision: number) => ({
      release_id: ID,
      revision,
      dismissed_at: null,
      opened_at: '2026-11-16T12:34:00Z',
      read_at: '2026-11-16T12:34:00Z',
    });
    // Re-pinned at the merge of main (2026-11-18; was: only this release's read rows): the Low + critical pages
    // and list value release is newer, so it is marked read here, or it would be the latest unread.
    const newerRead = { ...readAt(1), release_id: LOW_CRITICAL_ID };
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is read or seen first, and the notice this test checks is the one it checked before.
    const newestRead = { ...readAt(1), release_id: EXPORT_RECEIPT_ACCESS_ID };
    for (const v of [owner, admin, manager, scheduleOnly, suppliersOnly]) {
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so its read comes with the newer reads.
      expect(buildReleaseList(RELEASES, v, [readAt(1), newerRead, newestRead, wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead, blockedCurrentRead, blockedRead, phoneSetUpRead], null).latestUnread?.id, v.role).toBe(ID);
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      expect(buildReleaseList(RELEASES, v, [readAt(2), newerRead, newestRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead, blockedCurrentRead, blockedRead, phoneSetUpRead], null).latestUnread?.id, v.role).not.toBe(
        ID,
      );
    }
    // Its place and its date are those of its first publication.
    expect(release().publishedAt).toBe(PUBLISHED_AT);
  });

  // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: with the draft placeholder at the same minute): the placeholder moved to the minute of the Low + critical pages and list value release, published later, above this one.
  it('is dated on a whole minute after #595 and #597 went live, in the past, with the draft placeholder at or after it and every release below it older', () => {
    expect(release().publishedAt).toBe(PUBLISHED_AT);
    const at = Date.parse(release().publishedAt);
    expect(at % 60_000).toBe(0);
    expect(at).toBeGreaterThan(Date.parse(LIVE_595));
    expect(at).toBeGreaterThan(Date.parse(LIVE_597));
    expect(at).toBeLessThanOrEqual(Date.now());
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES[0].publishedAt equal to this release's): the placeholder is the minute of the Low + critical pages and list value release, published later, above this one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: the minute of the Low + critical pages and list value release, '2026-11-18T10:00:00Z'): the placeholder is the minute of the receiving release, published later, above this one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: the minute of the receiving release, '2026-11-19T05:20:00Z'): the placeholder is the minute of the export, receipt and access release, published later, above this one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: the minute of the export, receipt and access release, '2026-11-19T16:00:00Z'): the placeholder is the minute of the count start access check release, published later, above this one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: COUNT_START_ACCESS_AT): the placeholder is the minute of the phone authenticator set-up release, published later, above this one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: PHONE_SET_UP_AT): the placeholder is the minute of the Blocked activity release, published later, above this one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: SIGNIN_AT): the placeholder is the minute of the phone large text release, published later, above this one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: RECOVERY_AT): the placeholder is the minute of the upload checks release, published later, below it.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: toBe(UPLOAD_AT)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the placeholder is its minute.
    // Re-pinned by docs/whats-new-upload-messages (2026-11-29; was: toBe(POLICY_PHONE_AT)): the clearer upload messages release is published at the top, below the Liquid Glass draft, so the placeholder is its minute.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: toBe(UPLOAD_MSG_*)): the phone item photos release is published at the top, below the Liquid Glass draft, so it is the first notice and the placeholder is its minute.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: toBe(BUNDLE_AT)): the Liquid Glass placeholder takes the minute of the PO import number release.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(Date.parse(MAINT_AT)).toBeLessThanOrEqual(Date.parse(RELEASES[0]!.publishedAt));
    expect(Date.parse(RELEASES[0]!.publishedAt)).toBeGreaterThanOrEqual(at);
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES.slice(17)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(18)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(19)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(20)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(21)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(22)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(25)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(26)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(28)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(29)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES.slice(32)): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(69)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    for (const r of RELEASES.slice(116)) {
      expect(at, r.id).toBeGreaterThan(Date.parse(r.publishedAt));
    }
  });

  it('parses under the shared schema, in plain text, with its five entries', () => {
    expect(releaseSchema.safeParse(release()).success).toBe(true);
    for (const text of readerText(release())) expect(text).not.toMatch(/[<>!]/);
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      [SCHEDULE_ENTRY, 'improved', 'Schedule'],
      [SUPPLIER_ENTRY, 'fixed', 'Suppliers'],
      [CHARTER_WAREHOUSE_ENTRY, 'fixed', 'Charters and warehouses'],
      [LOCATION_ENTRY, 'fixed', 'Locations'],
      [CATEGORY_ENTRY, 'fixed', 'Categories'],
    ]);
    for (const id of ENTRY_IDS) {
      expect(RELEASES.filter((r) => r.entries.some((x) => x.id === id)).map((r) => r.id)).toEqual([
        ID,
      ]);
    }
  });
});

describe('the emptied fields and schedule completion release: the words', () => {
  it('has the title and summary as written', () => {
    expect(release().title).toBe(
      'Emptying a field and saving clears it, and clearer messages when a schedule event is not saved',
    );
    // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: "Mark complete on a schedule event whose kits come from a warehouse you don't have write access to now says so before anything is saved, ..."): revision 2's schedule sentence; the field sentence is as it was.
    expect(release().summary).toBe(
      'On the website, emptying an optional field when you edit a supplier, charter, warehouse, location or category, and saving, now clears it. Mark complete on a schedule event whose kits have not been handed out yet says, before anything is saved, when the event has to be completed by a manager, and the event stays In progress. The mobile app is unchanged.',
    );
  });

  // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: 'says what Mark complete and the event form say when a warehouse is not yours to write to, as written', with the title "Mark complete says right away when an event's kits come from a warehouse you don't have write access to", whatChanged quoting COMPLETE_REFUSED for "a schedule event whose kits will be distributed from a warehouse you don't have write access to", "A change to an event you may not change" and whatToDo "... ask a manager to make the change or to give you access to that warehouse."): revision 2's words.
  it('says who completes an event whose kits have not been handed out yet, what anyone else reads, and what the event form says, as written', () => {
    const e = entry(SCHEDULE_ENTRY);
    expect(e.title).toBe(
      'Mark complete says right away when a schedule event has to be completed by a manager',
    );
    expect(e.whatChanged).toBe(
      `On the website, a schedule event whose kits have not been handed out yet is marked complete by a manager, an admin or an owner. When anyone else chooses Mark complete on it, the event is not completed and StockPilot says: ${COMPLETE_ROLE_REFUSED}`,
    );
    expect(readerText(release()).join(' ')).not.toContain(COMPLETE_REFUSED);
    expect(e.whyItMatters).toBe(
      'You find out before anything is saved, and the event stays In progress.',
    );
    expect(e.howItAffectsYou).toBe(
      `Saving an event on New event or Edit with a warehouse you don't have write access to now says: ${EVENT_WAREHOUSE_REFUSED} For the Distribute from warehouse, the message says the warehouse this event's kit comes from. Any other change to an event you may not change says: ${UPDATE_REFUSED} Nothing is saved in each case. The mobile app is unchanged.`,
    );
    expect(e.whatToDo).toBe(
      'If you see one of these messages, choose a warehouse you work in, or ask a manager to complete the event, to make the change or to give you access to that warehouse.',
    );
    expect(e.link).toBeUndefined();
  });

  // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: 'claims only the warehouse access case of completing: ...', with no "handed out" anywhere): revision 2 says whose kits "have not been handed out yet" and quotes the role refusal, which says the kit "has to be handed out by a manager". Neither says completing hands a kit out; outside those two, no "hand out" wording is allowed.
  it('claims only who completes an event whose kits have not been handed out yet: never that completing always hands a kit out, nor that a completed event always has its hand-out', () => {
    const text = readerText(release()).join(' ');
    expect(text).not.toMatch(/\b(always|never|every time)\b/i);
    const rest = text
      .split(COMPLETE_ROLE_REFUSED)
      .join(' ')
      .split('whose kits have not been handed out yet')
      .join(' ');
    expect(rest).not.toMatch(/\b(hands? out|handed out|hand it out)\b/i);
    expect(text).not.toMatch(/\bdistributed when\b/i);
    expect(text).not.toMatch(/\b(completing|Mark complete) (hands|distributes)\b/i);
  });

  it('says which supplier fields an emptied value clears, as written', () => {
    const e = entry(SUPPLIER_ENTRY);
    expect(e.title).toBe('Emptying a field on a supplier and saving clears it');
    expect(e.whatChanged).toBe(
      'On the website, when you edit a supplier, empty its Contact name, Phone, Email, Website or Notes and choose Save changes, that field is now cleared.',
    );
    expect(e.whyItMatters).toBe(
      'You can remove a contact detail or a note that is out of date without typing something in its place.',
    );
    expect(e.howItAffectsYou).toBe(
      'The fields you leave as they are keep what they hold. The mobile app is unchanged.',
    );
    expect(e.whatToDo).toBe('No action needed.');
    expect(e.link).toEqual(SUPPLIERS_LINK);
  });

  it('says which charter and warehouse fields an emptied value clears, as written', () => {
    const e = entry(CHARTER_WAREHOUSE_ENTRY);
    expect(e.title).toBe('Emptying a field on a charter or a warehouse and saving clears it');
    expect(e.whatChanged).toBe(
      'On the website, when you edit a charter and empty its Code, Description, contact name, email or phone, or Internal notes, or edit a warehouse and empty its contact name, email or phone, or Notes, then choose Save changes, that field is now cleared.',
    );
    expect(e.whyItMatters).toBe(
      'You can remove a contact detail or a note that is out of date without typing something in its place.',
    );
    expect(e.howItAffectsYou).toBe(
      'The fields you leave as they are keep what they hold. The mobile app is unchanged.',
    );
    expect(e.whatToDo).toBe('No action needed.');
    expect(e.link).toBeUndefined();
  });

  it("says a location's emptied notes and a category's emptied description are cleared, as written", () => {
    const loc = entry(LOCATION_ENTRY);
    expect(loc.title).toBe("Emptying a location's notes and saving clears them");
    expect(loc.whatChanged).toBe(
      'On the website, when you edit a location, empty its Notes and choose Save changes, the notes are now cleared.',
    );
    expect(loc.whyItMatters).toBe(
      'You can remove a note that is out of date without typing something in its place.',
    );
    expect(loc.howItAffectsYou).toBe(
      'The other fields keep what they hold. The mobile app is unchanged.',
    );
    expect(loc.whatToDo).toBe('No action needed.');
    expect(loc.link).toEqual(LOCATIONS_LINK);
    const cat = entry(CATEGORY_ENTRY);
    expect(cat.title).toBe("Emptying a category's description and saving clears it");
    expect(cat.whatChanged).toBe(
      'On the website, when you edit a category, empty its Description and choose Save changes, the description is now cleared.',
    );
    expect(cat.whyItMatters).toBe(
      'You can remove a description that is out of date without typing something in its place.',
    );
    expect(cat.howItAffectsYou).toBe(
      'The other fields keep what they hold. The mobile app is unchanged.',
    );
    expect(cat.whatToDo).toBe('No action needed.');
    expect(cat.link).toEqual(CATEGORIES_LINK);
  });

  it('keeps to the wording rules: no emoji, no exclamation mark, no "book", no claim that an email was sent, no sign-in jargon, and no reason given', () => {
    for (const text of readerText(release())) {
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text).not.toMatch(/\bbook/i);
      expect(text).not.toMatch(/\b(we|StockPilot) (sent|emailed|sends|emails)\b/i);
      expect(text).not.toMatch(/\b(MFA|2FA|two-factor|multi-factor)\b/i);
      expect(text).not.toMatch(/\b(gap|fix|fixed|protect|attack|exploit|bypass|vulnerab\w*)\b/i);
      expect(text).not.toMatch(/\b(phone app|mobile app) (now|gets)\b/i);
    }
  });
});

describe('the emptied fields and schedule completion release: who is told', () => {
  it('names the permission and module each page checks, on each entry, and none on the release', () => {
    expect(release().audience).toBeUndefined();
    expect(entry(SCHEDULE_ENTRY).audience).toEqual({
      anyPermission: ['schedule:manage'],
      modules: ['schedule'],
    });
    expect(entry(SUPPLIER_ENTRY).audience).toEqual({
      anyPermission: ['suppliers:manage'],
      modules: ['suppliers'],
    });
    expect(entry(CHARTER_WAREHOUSE_ENTRY).audience).toEqual({
      anyPermission: ['organization:update'],
    });
    expect(entry(LOCATION_ENTRY).audience).toEqual({ anyPermission: ['locations:manage'] });
    expect(entry(CATEGORY_ENTRY).audience).toEqual({ anyPermission: ['categories:manage'] });
  });

  it('tells each reader only the entries they can reach, and nobody else', () => {
    expect(shown(owner)?.entries.map((e) => e.id)).toEqual(ENTRY_IDS);
    expect(shown(admin)?.entries.map((e) => e.id)).toEqual(ENTRY_IDS);
    // A manager's defaults manage the schedule, suppliers, locations and
    // categories, and not the organization (charters and warehouses).
    expect(shown(manager)?.entries.map((e) => e.id)).toEqual([
      SCHEDULE_ENTRY,
      SUPPLIER_ENTRY,
      LOCATION_ENTRY,
      CATEGORY_ENTRY,
    ]);
    expect(shown(scheduleOnly)?.entries.map((e) => e.id)).toEqual([SCHEDULE_ENTRY]);
    expect(shown(suppliersOnly)?.entries.map((e) => e.id)).toEqual([SUPPLIER_ENTRY]);
    expect(shown(organizationOnly)?.entries.map((e) => e.id)).toEqual([CHARTER_WAREHOUSE_ENTRY]);
    expect(shown(locationsOnly)?.entries.map((e) => e.id)).toEqual([LOCATION_ENTRY]);
    expect(shown(categoriesOnly)?.entries.map((e) => e.id)).toEqual([CATEGORY_ENTRY]);
    expect(shown(staff)).toBeUndefined();
    expect(shown(member)).toBeUndefined();
    // With Schedule and Suppliers off, those two entries are not told, whatever the permissions.
    expect(shown(viewer('owner', [...PERMISSIONS], []))?.entries.map((e) => e.id)).toEqual([
      CHARTER_WAREHOUSE_ENTRY,
      LOCATION_ENTRY,
      CATEGORY_ENTRY,
    ]);
    expect(shown(viewer('staff', ['schedule:manage', 'suppliers:manage'], []))).toBeUndefined();
  });

  it('is the first notice for whoever it reaches, the next notice follows, and an old phone build lists it first with a link only where a linked entry is told', () => {
    const read = {
      release_id: ID,
      // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: revision 1): a read of revision 2.
      revision: 2,
      dismissed_at: null,
      opened_at: '2026-11-16T12:34:00Z',
      read_at: '2026-11-16T12:34:00Z',
    };
    const next: Array<[ReleaseViewer, string]> = [
      [owner, CONNECTION_SCHEDULE_ID],
      [admin, CONNECTION_SCHEDULE_ID],
      [manager, CONNECTION_SCHEDULE_ID],
      [scheduleOnly, CONNECTION_SCHEDULE_ID],
      [suppliersOnly, DELETE_CONFIRM_ID],
      [organizationOnly, DELETE_CONFIRM_ID],
      [locationsOnly, DELETE_CONFIRM_ID],
      [categoriesOnly, DELETE_CONFIRM_ID],
    ];
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: nothing read, and [read]): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so each reads it first, and every notice this test checks is the one it checked before.
    for (const [v, after] of next) {
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is read or seen first, and the notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      expect(buildReleaseList(RELEASES, v, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead, blockedCurrentRead, blockedRead, phoneSetUpRead, exportReceiptAccessRead, lowCriticalRead], null).latestUnread?.id, v.role).toBe(ID);
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is read or seen first, and the notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      expect(buildReleaseList(RELEASES, v, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead, blockedCurrentRead, blockedRead, phoneSetUpRead, exportReceiptAccessRead, lowCriticalRead, read], null).latestUnread?.id, v.role).toBe(after);
    }
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: nothing read): as above.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is read or seen first, and the notice this test checks is the one it checked before.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
    expect(buildReleaseList(RELEASES, member, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead, blockedCurrentRead, blockedRead, phoneSetUpRead, exportReceiptAccessRead, lowCriticalRead], null).latestUnread?.id).toBe(DELETE_CONFIRM_ID);
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: nothing seen): the Low + critical pages and list value release is published later and reaches whoever can read items, so the phone has seen it first.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is read or seen first, and the notice this test checks is the one it checked before.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
    const legacy = (v: ReleaseViewer) => legacyAnnouncementsFor(RELEASES, v, { ['phone-count-done-and-scan-way-back-2026-12']: true, ['phone-long-counts-open-quickly-2026-12']: true, ['phone-long-lists-and-adjustments-2026-12']: true, ['report-pdfs-faster-2026-12']: true, ['reports-count-every-row-2026-12']: true, ['item-forms-offer-your-charters-2026-12']: true, ['phone-reinstall-asks-for-sign-in-2026-12']: true, ['long-lists-load-more-2026-12']: true, ['public-order-lists-and-rental-orders-2026-12']: true, ['purchase-order-received-line-by-line-2026-12']: true, ['authenticator-changes-are-emailed-2026-12']: true, ['tracking-page-return-button-for-older-orders-2026-12']: true, ['assign-delivery-list-skips-disabled-members-2026-12']: true, ['phone-order-load-error-try-again-2026-12']: true, ['phone-receive-every-line-and-scan-notice-2026-12']: true, ['purchase-order-lines-and-import-re-parse-2026-12']: true, ['phone-order-photos-and-import-review-lines-2026-12']: true, ['long-lists-imports-and-the-public-order-form-2026-12']: true, ['exports-photos-accounts-counts-and-background-tabs-2026-12']: true, ['item-boxes-on-five-screens-search-all-items-2026-12']: true, ['authenticator-set-up-list-on-team-page-and-phone-2026-12']: true, ['pending-invitations-shown-to-people-who-hold-invite-members-2026-12']: true, ['authenticator-code-asked-before-any-organization-data-2026-12']: true, ['phone-sign-in-notice-help-desk-view-and-export-files-2026-12']: true, ['joining-from-an-invitation-confirms-an-emailed-code-2026-12']: true, ['invitation-limits-photo-identification-limit-and-public-link-access-2026-12']: true, ['phone-email-status-workspace-removal-and-proof-of-delivery-2026-12']: true, ['return-links-signature-photos-schedule-and-warehouse-limits-2026-12']: true, ['view-permission-and-charter-saves-2026-12']: true, ['phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12']: true, ['procedure-video-and-delivery-map-fixes-2026-12']: true, ['items-and-books-preview-photos-follow-the-mouse-2026-12']: true, ['failed-page-reads-show-in-the-page-2026-12']: true, ['keyboard-focus-and-upload-boxes-2026-12']: true, ['po-import-picker-and-rack-grid-long-names-2026-12']: true, ['single-label-prints-at-the-avery-first-label-2026-12']: true, ['item-page-head-fits-narrow-windows-2026-12']: true, ['low-stock-alert-switch-works-2026-12']: true, ['avery-sheet-labels-print-in-the-sheet-positions-2026-12']: true, ['phone-select-bar-more-at-the-largest-text-sizes-2026-12']: true, ['notice-print-and-label-sheet-pages-2026-12']: true, ['phone-sign-out-ends-this-phone-only-2026-12']: true, ['rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12']: true, ['notification-switches-stop-in-app-and-push-2026-12']: true, ['portal-says-when-access-could-not-be-checked-2026-12']: true, ['phone-grid-one-column-at-the-largest-text-sizes-2026-12']: true, ['po-import-long-descriptions-2026-12']: true, ['phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12']: true, ['phone-filtered-counts-2026-12']: true, ['cost-history-days-portal-orders-and-count-alerts-2026-12']: true, ['printed-pdf-dates-and-count-sheet-parts-2026-12']: true, ['size-receive-headings-link-removal-and-count-sheet-speed-2026-12']: true, ['filtered-cycle-counts-2026-12']: true, ['rack-grid-2026-12']: true, ['phone-1-5-0-grid-racks-and-offline-order-2026-12']: true, ['phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12']: true, ['sports-size-fields-and-stale-tab-downloads-2026-12']: true, ['items-sites-returns-and-plain-messages-2026-12']: true, ['phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12']: true, ['database-changes-and-afternoon-fixes-2026-12']: true, ['sign-in-search-and-reports-2026-12']: true, ['buttons-tiles-time-zones-and-keyboard-2026-12']: true, ['plain-refusals-and-warehouse-access-check-2026-12']: true, ['security-settings-messages-and-page-rules-2026-12']: true, ['messages-organization-and-permission-rules-2026-12']: true, ['menus-and-messages-follow-access-2026-12']: true, ['settings-ask-first-and-plainer-words-2026-12']: true, ['team-removal-and-resend-2026-12']: true, ['clearer-confirmations-and-messages-2026-12']: true, ['cycle-count-access-2026-12']: true, ['phone-delete-account-and-ipad-cards-2026-12']: true, ['email-change-own-record-2026-12']: true, ['ai-assistant-chat-on-screen-2026-11']: true, ['web-list-limits-2026-12']: true, ['web-small-fixes-b158-2026-12']: true, [PPM_ID]: true, [PHONE_TOUR_ID]: true, [PHONE_SI_ID]: true, [PHONE_RACKS_ID]: true, [RACKS_ID]: true, [PICK_ID]: true, [PHONE_WS_ID]: true, [PO_ACCESS_ID]: true, [SYNC_ID]: true, [REFUSALS_ID]: true, [ADMIN_ID]: true, [PICTURE_ID]: true, [PAUSEDKEY_ID]: true, [PHONELISTS_ID]: true, [CLEARER_ID]: true, [LARGE_TEXT_ID]: true, [SIGNIN_NET_ID]: true, [COUNT_NOTES_ID]: true, [CRATE_ID]: true, [STOCK_ID]: true, [MAINT_ID]: true, [PO_ID]: true, [BUNDLE_ID]: true, [PHOTOS_ID]: true, [UPLOAD_MSG_ID]: true, [POLICY_PHONE_ID]: true, [POLICY_ID]: true, [VENDOR_ID]: true, [UPLOAD_ID]: true, [RECOVERY_ID]: true, [PHONE_LARGE_ID]: true, [SIGNIN_ID]: true, [BLOCKED_CURRENT_ID]: true, [BLOCKED_ID]: true, [PHONE_SET_UP_ID]: true, [EXPORT_RECEIPT_ACCESS_ID]: true, [LOW_CRITICAL_ID]: true })[0];
    const base = { id: ID, date: '2026-11-16', title: release().title, body: release().summary };
    expect(legacy(owner)).toEqual({ ...base, cta: SUPPLIERS_LINK });
    expect(legacy(manager)).toEqual({ ...base, cta: SUPPLIERS_LINK });
    expect(legacy(suppliersOnly)).toEqual({ ...base, cta: SUPPLIERS_LINK });
    expect(legacy(locationsOnly)).toEqual({ ...base, cta: LOCATIONS_LINK });
    expect(legacy(categoriesOnly)).toEqual({ ...base, cta: CATEGORIES_LINK });
    expect(legacy(scheduleOnly)).toEqual(base);
    expect(legacy(organizationOnly)).toEqual(base);
  });
});

describe('the emptied fields and schedule completion release: the code the words rest on', () => {
  it('an emptied field whose record had text is sent as an empty value, and an empty field with nothing before is left out', () => {
    const helper = source(`${WEB}/lib/edited-optional-text.ts`);
    expect(helper).toContain('export function editedOptionalText(');
    expect(helper).toContain('if (value) return value;');
    expect(helper).toContain("return before ? '' : undefined;");
  });

  it('the supplier dialog sends Contact name, Phone, Email, Website and Notes through it, and update() stores an empty one as null', () => {
    const form = source(`${WEB}/components/suppliers/suppliers-manager.tsx`);
    for (const line of [
      'contactName: editedOptionalText(values.contactName, editing?.contact_name),',
      'email: editedOptionalText(values.email, editing?.email),',
      'phone: editedOptionalText(values.phone, editing?.phone),',
      'website: editedOptionalText(values.website, editing?.website),',
      'notes: editedOptionalText(values.notes, editing?.notes),',
    ]) {
      expect(form, line).toContain(line);
    }
    for (const label of ['Contact name', 'Phone', 'Email', 'Website', 'Notes', "'Save changes'"]) {
      expect(form, label).toContain(label);
    }
    const service = source(`${WEB}/server/services/suppliers.ts`);
    for (const line of [
      'updates.contact_name = patch.contactName || null;',
      'updates.email = patch.email ? patch.email.toLowerCase() : null;',
      'updates.phone = patch.phone || null;',
      'updates.website = patch.website || null;',
      'updates.notes = patch.notes || null;',
    ]) {
      expect(service, line).toContain(line);
    }
  });

  it('the charter dialog sends Code, Description, the contact boxes and Internal notes through it, not the address, and update() stores an empty one as null', () => {
    const form = source(`${WEB}/components/admin/charters-manager.tsx`);
    for (const line of [
      'code: editedOptionalText(values.code, editing?.code),',
      'description: editedOptionalText(values.description, editing?.description),',
      'notes: editedOptionalText(values.notes, editing?.notes),',
      'contactName: editedOptionalText(values.contactName, editing?.contact_name),',
      'contactEmail: editedOptionalText(values.contactEmail, editing?.contact_email),',
      'contactPhone: editedOptionalText(values.contactPhone, editing?.contact_phone),',
      'line1: values.addressLine1 || undefined,',
    ]) {
      expect(form, line).toContain(line);
    }
    for (const label of [
      'Code',
      'Description',
      'aria-label="Contact name"',
      'aria-label="Contact email"',
      'aria-label="Contact phone"',
      'Internal notes',
      "{editing ? 'Save changes'",
    ]) {
      expect(form, label).toContain(label);
    }
    const service = source(`${WEB}/server/services/charters.ts`);
    for (const line of [
      'updates.code = patch.code || null;',
      'updates.description = patch.description || null;',
      'updates.notes = patch.notes || null;',
      'updates.contact_name = patch.contactName || null;',
      'updates.contact_email = patch.contactEmail ? patch.contactEmail.toLowerCase() : null;',
      'updates.contact_phone = patch.contactPhone || null;',
    ]) {
      expect(service, line).toContain(line);
    }
  });

  it('the warehouse dialog sends the contact boxes and Notes through it, and update() stores an empty one as null', () => {
    const form = source(`${WEB}/components/admin/warehouses-manager.tsx`);
    for (const line of [
      'contactName: editedOptionalText(values.contactName, editing?.contact_name),',
      'contactEmail: editedOptionalText(values.contactEmail, editing?.contact_email),',
      'contactPhone: editedOptionalText(values.contactPhone, editing?.contact_phone),',
      'notes: editedOptionalText(values.notes, editing?.notes),',
    ]) {
      expect(form, line).toContain(line);
    }
    for (const label of [
      'aria-label="Contact name"',
      'aria-label="Contact email"',
      'aria-label="Contact phone"',
      'Notes',
      "{editing ? 'Save changes'",
    ]) {
      expect(form, label).toContain(label);
    }
    const service = source(`${WEB}/server/services/warehouses.ts`);
    for (const line of [
      'updates.contact_name = patch.contactName || null;',
      'updates.contact_email = patch.contactEmail ? patch.contactEmail.toLowerCase() : null;',
      'updates.contact_phone = patch.contactPhone || null;',
      'updates.notes = patch.notes || null;',
    ]) {
      expect(service, line).toContain(line);
    }
  });

  it('the location dialog sends Notes and the category dialog Description through it, not the colour, and update() stores an empty one as null', () => {
    const locations = source(`${WEB}/components/locations/locations-manager.tsx`);
    expect(locations).toContain('notes: editedOptionalText(values.notes, editing?.notes),');
    expect(locations).toContain("'Save changes'");
    expect(source(`${WEB}/server/services/locations.ts`)).toContain(
      'updates.notes = patch.notes || null;',
    );
    const categories = source(`${WEB}/components/categories/categories-manager.tsx`);
    expect(categories).toContain(
      'description: editedOptionalText(values.description, editing?.description),',
    );
    expect(categories).toContain('color: values.color || undefined,');
    expect(categories).toContain("'Save changes'");
    expect(source(`${WEB}/server/services/categories.ts`)).toContain(
      'updates.description = patch.description || null;',
    );
  });

  it('each field entry is told to the permission and module its page and service check', () => {
    const suppliersPage = source(`${DASHBOARD}/suppliers/page.tsx`);
    expect(suppliersPage).toContain("const moduleAccess = await checkModuleAccess('suppliers');");
    expect(suppliersPage).toContain("const canManage = can(ctx, 'suppliers:manage');");
    const suppliers = source(`${WEB}/server/services/suppliers.ts`);
    expect(suppliers).toContain("assertModuleEnabled(this.ctx, 'suppliers');");
    expect(suppliers).toContain("assertPermission(this.ctx, 'suppliers:manage');");
    expect(source(`${DASHBOARD}/admin/layout.tsx`)).toContain(
      "if (!can(ctx, 'organization:update')) redirect('/dashboard');",
    );
    // Re-pinned by fix/warehouses-admin-only-b99 (2026-12-07; was: each service contains assertPermission(this.ctx, 'organization:update')): the two services now ask the owner or admin role as well, through one gate that still ends on the permission.
    for (const name of ['charters', 'warehouses']) {
      expect(source(`${WEB}/server/services/${name}.ts`), name).toContain(
        'assertCanEditOrganizationSetup(this.ctx, WAREHOUSE_SETUP_OWNER_ADMIN_ONLY_COPY);',
      );
    }
    expect(source(`${WEB}/server/services/lib/organization-setup-gate.ts`)).toContain(
      "assertPermission(ctx, 'organization:update');",
    );
    expect(source(`${DASHBOARD}/locations/page.tsx`)).toContain(
      "const canManage = can(ctx, 'locations:manage');",
    );
    expect(source(`${WEB}/server/services/locations.ts`)).toContain(
      "assertPermission(this.ctx, 'locations:manage');",
    );
    expect(source(`${DASHBOARD}/categories/page.tsx`)).toContain(
      "const canManage = can(ctx, 'categories:manage');",
    );
    expect(source(`${WEB}/server/services/categories.ts`)).toContain(
      "assertPermission(this.ctx, 'categories:manage');",
    );
  });

  // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: 'completing an in progress event checks the kit warehouse before the row is written, and refuses with the sentence quoted'): the role check comes first and its sentence is the one quoted; the warehouse check follows it, before the row is written.
  it('completing an in progress event checks the role, then the kit warehouse, before the row is written, and refuses with the sentence quoted', () => {
    const service = source(`${WEB}/server/services/schedule.ts`);
    const update = service.slice(
      service.indexOf('async update(id: string, patch: UpdateScheduleEventInput)'),
    );
    expect(service).toContain(
      `const SCHEDULE_COMPLETE_KIT_HAND_OUT_REFUSED =\n  ${JSON.stringify(COMPLETE_ROLE_REFUSED)};`,
    );
    const roleCheck = update.indexOf(
      'if (kitId && kitQuantity && kitWarehouseId && !roleCanHandOutKits(this.ctx.role)) {',
    );
    expect(roleCheck).toBeGreaterThan(0);
    expect(update.slice(roleCheck)).toMatch(
      /^[^\n]*\n\s*throw new ServiceError\('forbidden', SCHEDULE_COMPLETE_KIT_HAND_OUT_REFUSED\);/,
    );
    expect(roleCheck).toBeGreaterThan(
      update.indexOf('if (completing && !distributedBefore.has(id)) {'),
    );
    expect(roleCheck).toBeLessThan(
      update.indexOf(
        'await this.assertWarehouseWrite(kitWarehouseId, SCHEDULE_COMPLETE_KIT_WAREHOUSE_REFUSED);',
      ),
    );
    // The floor the entry names: a manager, an admin or an owner.
    expect(
      (['owner', 'admin', 'manager', 'staff', 'viewer'] as const).filter(roleCanHandOutKits),
    ).toEqual(['owner', 'admin', 'manager']);
    expect(service).toContain(
      `const SCHEDULE_COMPLETE_KIT_WAREHOUSE_REFUSED =\n  ${JSON.stringify(COMPLETE_REFUSED)};`,
    );
    expect(update).toContain(
      "const completing = patch.status === 'completed' && beforeStatus === 'in_progress';",
    );
    expect(update).toContain('if (completing && !distributedBefore.has(id)) {');
    expect(update).toContain(
      'if (kitId && kitQuantity && kitWarehouseId && kitWarehouseId !== patch.bundleWarehouseId) {',
    );
    const check = update.indexOf(
      'await this.assertWarehouseWrite(kitWarehouseId, SCHEDULE_COMPLETE_KIT_WAREHOUSE_REFUSED);',
    );
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(update.indexOf('.update(updates)'));
    expect(service).toContain("throw new ServiceError('forbidden', refusal);");
  });

  it('Mark complete sends only the status, for an in progress event, and shows the refusal as written', () => {
    const actions = source(`${WEB}/components/schedule/schedule-status-actions.tsx`);
    // B158 (n, q, r): the buttons follow the status a "marked complete, but"
    // answer saved, and Mark complete may ask first when the kit was already
    // handed out without the event; both paths still send the status alone.
    expect(actions).toContain(
      'const status = saved && saved.from === currentStatus ? saved.to : currentStatus;',
    );
    expect(actions).toContain("if (status === 'in_progress') {");
    expect(actions).toContain(": flip('completed', 'Event marked complete.')");
    expect(actions).toContain("await flip('completed', 'Event marked complete.');");
    expect(actions).toContain(
      'const res = await updateScheduleEventAction(eventId, { status: next });',
    );
    expect(actions).toContain('toast.error(res.error.message);');
    expect(actions).toContain('Mark complete');
    const serverActions = source(`${WEB}/server/actions/schedule.ts`);
    expect(serverActions).toContain('await svc.update(id, parsed.data);');
    expect(serverActions).toContain("return actionErrorResult(error, 'actions.schedule');");
    expect(source(`${WEB}/server/lib/action-error-result.ts`)).toContain(
      'return err(e.code, e.message, details);',
    );
    const page = source(`${DASHBOARD}/schedule/[id]/page.tsx`);
    expect(page).toContain("const moduleAccess = await checkModuleAccess('schedule');");
    expect(page).toContain("const canManage = can(ctx, 'schedule:manage');");
    // B158 (r) added kitHandedOutWithoutEvent to the same element.
    expect(page).toMatch(
      /<ScheduleStatusActions\s+eventId=\{id\}\s+currentStatus=\{event\.status\}\s/,
    );
    expect(page).toContain("in_progress: 'In progress',");
    expect(page).toContain('be distributed from {bundleWarehouseName ?? ');
    expect(page).toContain('when this event is marked');
  });

  it('New event and Edit send the event warehouse and the Distribute from warehouse, and their refusals and an update with no row back read as quoted', () => {
    const service = source(`${WEB}/server/services/schedule.ts`);
    expect(service).toContain(
      `const SCHEDULE_EVENT_WAREHOUSE_REFUSED =\n  ${JSON.stringify(EVENT_WAREHOUSE_REFUSED)};`,
    );
    expect(service).toContain(
      `const SCHEDULE_KIT_WAREHOUSE_REFUSED =\n  ${JSON.stringify(KIT_WAREHOUSE_REFUSED)};`,
    );
    expect(service).toContain(
      `const SCHEDULE_EVENT_UPDATE_REFUSED = ${JSON.stringify(UPDATE_REFUSED)};`,
    );
    for (const line of [
      'await this.assertWarehouseWrite(input.warehouseId, SCHEDULE_EVENT_WAREHOUSE_REFUSED);',
      'await this.assertWarehouseWrite(input.bundleWarehouseId, SCHEDULE_KIT_WAREHOUSE_REFUSED);',
      'await this.assertWarehouseWrite(patch.warehouseId, SCHEDULE_EVENT_WAREHOUSE_REFUSED);',
      'await this.assertWarehouseWrite(patch.bundleWarehouseId, SCHEDULE_KIT_WAREHOUSE_REFUSED);',
      "if (!data) throw new ServiceError('forbidden', SCHEDULE_EVENT_UPDATE_REFUSED);",
    ]) {
      expect(service, line).toContain(line);
    }
    const form = source(`${WEB}/components/schedule/schedule-event-form.tsx`);
    expect(form).toContain('warehouseId: warehouseId || null,');
    expect(form).toContain('bundleWarehouseId: wantsBundle ? bundleWarehouseId : null,');
    expect(form).toContain('Distribute from warehouse');
    expect(form).toContain('toast.error(res.error.message);');
    expect(form).toContain("{isEdit ? 'Save changes' : 'Create event'}");
    expect(source(`${DASHBOARD}/schedule/new/page.tsx`)).toContain(
      "if (!can(ctx, 'schedule:manage')) notFound();",
    );
    const edit = source(`${DASHBOARD}/schedule/[id]/edit/page.tsx`);
    expect(edit).toContain("const moduleAccess = await checkModuleAccess('schedule');");
    expect(edit).toContain("if (!can(ctx, 'schedule:manage')) notFound();");
  });

  it('the mobile app has no Mark complete and does not change events, so it is unchanged', () => {
    const list = source('apps/mobile/app/(drawer)/schedule.tsx');
    expect(list).not.toContain('Mark complete');
    expect(list).not.toContain('.update(');
    const phoneNew = source('apps/mobile/app/schedule/new.tsx');
    expect(phoneNew).toContain('outcome = await createScheduleEvent(');
    expect(phoneNew).not.toContain('Mark complete');
  });
});
