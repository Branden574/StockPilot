import { describe, expect, it } from 'vitest';

import {
  MODULE_REGISTRY,
  PERMISSIONS,
  releaseSchema,
  ROLE_PERMISSIONS,
  type ModuleId,
  type ReleaseViewer,
} from '@stockpilot/core';

import { buildReleaseList } from './logic';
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
 * Added by docs/whats-new-sign-in-alerts-and-reader (2026-11-22): the What's
 * New for the two rows Blocked activity gained (a wrong current password and
 * a wrong authenticator set-up code), live since the refused sign-ins reader
 * (#634) at 2026-11-22T05:42:55Z. Published below the Liquid Glass draft and the
 * sign-in alerts release (published later) and above the Blocked activity
 * release. Owners and admins only, the page's own rule.
 *
 * Left out, checked against the code: a sign-in refused for another reason and
 * the rows read from the sign-in service's own log have no organization, so no
 * member could see them; the entry must not promise them.
 */
const ID = 'blocked-activity-current-password-and-set-up-code-2026-11';
const BLOCKED_ID = 'blocked-activity-2026-11';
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

const release = () => RELEASES.find((r) => r.id === ID)!;
const ALL_MODULES = Object.keys(MODULE_REGISTRY) as ModuleId[];
const viewer = (
  role: ReleaseViewer['role'],
  permissions: ReleaseViewer['permissions'],
): ReleaseViewer => ({ role, permissions, enabledModules: ALL_MODULES });
const owner = viewer('owner', [...PERMISSIONS]);
const admin = viewer('admin', ROLE_PERMISSIONS.admin);
const manager = viewer('manager', ROLE_PERMISSIONS.manager);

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
describe('the Blocked activity current password and set-up code release', () => {
  it('is published once, as revision 1, directly below the sign-in alerts release and above the Blocked activity release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(release().revision).toBe(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[0]?.status).toBe('draft');
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[19]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[20]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[22]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[23]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[26]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[60]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    expect(RELEASES[107]?.id).toBe(SIGNIN_ID);
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[20]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[21]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[23]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[24]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[27]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[61]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[108]?.id).toBe(ID);
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[20]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[21]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[23]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[24]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[27]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[60]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[107]?.status).toBe('published');
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[21]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[22]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[24]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[25]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[28]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[62]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(RELEASES[109]?.id).toBe(BLOCKED_ID);
    expect(releaseSchema.safeParse(release()).success).toBe(true);
  });

  it('is dated on the whole minute the reader went live, and every release below it is older', () => {
    expect(release().publishedAt).toBe('2026-11-22T05:42:00Z');
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(18)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(19)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(21)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(22)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES.slice(25)): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(62)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    for (const r of RELEASES.slice(109)) {
      expect(Date.parse(release().publishedAt), r.id).toBeGreaterThan(Date.parse(r.publishedAt));
    }
  });

  it('names the page it links to, for owners and admins only', () => {
    expect(release().entries.map((e) => e.id)).toEqual([
      'blocked-activity-wrong-current-password',
      'blocked-activity-wrong-set-up-code',
    ]);
    for (const e of release().entries) {
      expect(e.link?.href).toBe('/dashboard/settings/security/activity');
      expect(e.audience).toEqual({ roles: ['owner', 'admin'] });
    }
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
    expect(buildReleaseList(RELEASES, owner, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead], null).latestUnread?.id).toBe(ID);
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
    expect(buildReleaseList(RELEASES, admin, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead], null).latestUnread?.id).toBe(ID);
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
    expect(buildReleaseList(RELEASES, manager, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead], null).latestUnread?.id).not.toBe(ID);
  });

  it('promises nothing a member cannot see: no organization-less rows, nothing about how refusals are found', () => {
    const text = JSON.stringify(release()).toLowerCase();
    expect(text).not.toContain('another reason');
    expect(text).not.toContain('sign-in service');
    expect(text).not.toContain('platform console');
  });
});
