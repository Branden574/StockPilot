import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  AUTHENTICATOR_SET_UP_HOLD_COPY,
  AUTHENTICATOR_SET_UP_OWED_COPY,
  AUTHENTICATOR_SET_UP_TITLE,
  AUTHENTICATOR_SET_UP_URL,
  authenticatorSetUpHoldBody,
  DELETE_ACCOUNT_CONFIRM_COPY,
  DELETE_ACCOUNT_NEWEST_CODE_ONLY_COPY,
  isManagerOrAbove,
  MODULE_REGISTRY,
  PERMISSIONS,
  policyRequiresAuthenticator,
  RECEIVE_MANAGER_ONLY_COPY,
  releaseSchema,
  ROLE_LABELS,
  ROLE_PERMISSIONS,
  roleCanHandOutKits,
  ROLES,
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
 * Added by docs/whats-new-2026-11-21-phone (2026-11-21): the What's New for the
 * phone update of 2026-11-21 (an over-the-air update for runtime 1.4.0) and
 * the web change released with it. Five entries, all about the mobile app:
 *
 *  - the set-up screen in place of the app when the organization requires an
 *    authenticator app the member has not set up, and the could-not-check
 *    screen (#604); with it, API reads refuse that member with the reason
 *    (#626), so the app shows none of that organization's records;
 *  - changes waiting on the phone kept until set-up (#601);
 *  - Delete my account on that screen, with the password or an emailed code
 *    (#599, opened from the screen by #604);
 *  - receiving on a purchase order offered only to people who can receive,
 *    the phone half of #617 that the receiving release said would follow;
 *  - archiving or restoring a customer account recorded in the Audit log
 *    (#598).
 *
 * Left out, each checked against the code: #620 (the phone has no Reverse),
 * #603 (the phone's Distribute already asked the manager role, and the phone
 * has no Mark complete), #586 (a 1.4.0 phone keeps its launch look), #573 (no
 * limit a screen meets), and #626 on the website (no page changes).
 *
 * publishedAt is the whole minute this release was dated, after the phone
 * update was launched on a phone (the integrator's record, not readable from
 * the code), and the Liquid Glass draft placeholder takes the same minute.
 *
 * "the app asks you to sign in again" rests on the lab walk of this update,
 * not on code in this repository: the sign-in service ends the account's other
 * sessions when its first authenticator is verified.
 */
const ID = 'phone-authenticator-set-up-2026-11';
const SET_UP = 'app-authenticator-set-up-screen';
const KEPT = 'app-changes-kept-until-set-up';
const DELETE = 'app-set-up-screen-delete-account';
const RECEIVE = 'app-receive-for-people-who-can-receive';
const ACCOUNTS = 'app-customer-account-change-recorded';
const COUNT_START_ACCESS_ID = 'count-start-access-check-2026-11';
// Added by docs/whats-new-blocked-activity (2026-11-21): the Blocked activity release (owners and Super Admins), published later, at the top, below the Liquid Glass draft, and the minute it is dated.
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
// Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
// Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
// Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
// Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
// Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
const MAINT_AT = RELEASES[30]!.publishedAt;
const EXPORT_RECEIPT_ACCESS_ID = 'export-receipt-access-fixes-2026-11';
const RECEIVING_ID = 'receiving-shown-to-managers-2026-11';
/** #604 (which carries #598 and #599), the last of this update's phone changes, merged at this instant. */
const MERGED_604 = '2026-11-21T01:56:16Z';
/** #626, the web change released with this update, merged at this instant. */
const MERGED_626 = '2026-11-21T02:19:12Z';
/** The minute this release is dated. */
const PUBLISHED_AT = '2026-11-21T02:31:00Z';
/** The words the reader is quoted, as the code has them. */
const SET_UP_TAIL = 'Set one up on the website, then come back to this app.';
const UNCHECKED_TITLE = 'Your access could not be checked';
const QUEUED_EXAMPLE =
  '2 changes have not synced. They stay on this phone and are sent after you set up your authenticator.';
const PARKED =
  'Not sent: your organization required an authenticator before this could be saved. If it is still needed, enter it again.';
const NOT_ALLOWED = 'You do not have access to do that in this workspace.';
const UPDATE_WORDS =
  'To load the latest update, tap Restart now when the app says Update ready, or close the app completely and open it again.';

const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;

const ALL_MODULES = Object.keys(MODULE_REGISTRY) as ModuleId[];
const viewer = (
  role: ReleaseViewer['role'],
  permissions: ReleaseViewer['permissions'],
  enabledModules: ReleaseViewer['enabledModules'] = ['receiving', 'b2b_portal'],
): ReleaseViewer => ({ role, permissions, enabledModules });
const owner = viewer('owner', [...PERMISSIONS], ALL_MODULES);
const admin = viewer('admin', ROLE_PERMISSIONS.admin);
const manager = viewer('manager', ROLE_PERMISSIONS.manager);
const staff = viewer('staff', ROLE_PERMISSIONS.staff);
const member = viewer('viewer', ROLE_PERMISSIONS.viewer);
const managerNoModules = viewer('manager', ROLE_PERMISSIONS.manager, []);
const staffNoPoRead = viewer(
  'staff',
  ROLE_PERMISSIONS.staff.filter((p) => p !== 'purchase_orders:read'),
);
const shownEntries = (v: ReleaseViewer) =>
  visibleReleases(RELEASES, v)
    .find((r) => r.id === ID)
    ?.entries.map((e) => e.id);
const EVERY_MEMBER = [SET_UP, KEPT, DELETE];

const REPO = resolve(__dirname, '../../../../..');
/** A source file in the repository, as written. */
const source = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');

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
describe('the phone authenticator set-up release: order, status and date', () => {
  it('is published once, as revision 1, directly below the Liquid Glass draft and above the count start access check release, the newest published release', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().withdrawnNote).toBeUndefined();
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(0, 20)): the Blocked activity release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(0, 23)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(0, 25)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and the list takes it too.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(0, 26)): the policy sign-off release is published at the top, below the Liquid Glass draft, so the list takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    expect(RELEASES.slice(0, 112).map((r) => [r.id, r.status])).toEqual([
      ['liquid-glass-2026-11', 'draft'], ['phone-count-done-and-scan-way-back-2026-12', 'published'], ['phone-long-counts-open-quickly-2026-12', 'published'], ['phone-long-lists-and-adjustments-2026-12', 'published'], ['report-pdfs-faster-2026-12', 'published'], ['reports-count-every-row-2026-12', 'published'], ['item-forms-offer-your-charters-2026-12', 'published'], ['phone-reinstall-asks-for-sign-in-2026-12', 'published'], ['long-lists-load-more-2026-12', 'published'], ['public-order-lists-and-rental-orders-2026-12', 'published'], ['purchase-order-received-line-by-line-2026-12', 'published'], ['authenticator-changes-are-emailed-2026-12', 'published'], ['tracking-page-return-button-for-older-orders-2026-12', 'published'], ['assign-delivery-list-skips-disabled-members-2026-12', 'published'], ['phone-order-load-error-try-again-2026-12', 'published'], ['phone-receive-every-line-and-scan-notice-2026-12', 'published'], ['purchase-order-lines-and-import-re-parse-2026-12', 'published'], ['phone-order-photos-and-import-review-lines-2026-12', 'published'], ['long-lists-imports-and-the-public-order-form-2026-12', 'published'], ['exports-photos-accounts-counts-and-background-tabs-2026-12', 'published'], ['item-boxes-on-five-screens-search-all-items-2026-12', 'published'], ['authenticator-set-up-list-on-team-page-and-phone-2026-12', 'published'], ['pending-invitations-shown-to-people-who-hold-invite-members-2026-12', 'published'], ['authenticator-code-asked-before-any-organization-data-2026-12', 'published'], ['phone-sign-in-notice-help-desk-view-and-export-files-2026-12', 'published'], ['joining-from-an-invitation-confirms-an-emailed-code-2026-12', 'published'], ['invitation-limits-photo-identification-limit-and-public-link-access-2026-12', 'published'], ['phone-email-status-workspace-removal-and-proof-of-delivery-2026-12', 'published'], ['return-links-signature-photos-schedule-and-warehouse-limits-2026-12', 'published'], ['view-permission-and-charter-saves-2026-12', 'published'], ['phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12', 'published'],
      ['procedure-video-and-delivery-map-fixes-2026-12', 'published'], ['items-and-books-preview-photos-follow-the-mouse-2026-12', 'published'], ['failed-page-reads-show-in-the-page-2026-12', 'published'], ['keyboard-focus-and-upload-boxes-2026-12', 'published'], ['po-import-picker-and-rack-grid-long-names-2026-12', 'published'], ['single-label-prints-at-the-avery-first-label-2026-12', 'published'],
      ['item-page-head-fits-narrow-windows-2026-12', 'published'],
      ['low-stock-alert-switch-works-2026-12', 'published'],
      ['avery-sheet-labels-print-in-the-sheet-positions-2026-12', 'published'],
      ['phone-select-bar-more-at-the-largest-text-sizes-2026-12', 'published'],
      ['notice-print-and-label-sheet-pages-2026-12', 'published'],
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
      [ID, 'published'],
      [COUNT_START_ACCESS_ID, 'published'],
    ]);
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: ID): the Blocked activity release is published after it, at the top, the newest published release.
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

  it('is dated on a whole minute, in the past, after #604 and #626 merged, with the draft placeholder at the same minute and every release below it older', () => {
    const at = Date.parse(release().publishedAt);
    expect(release().publishedAt).toBe(PUBLISHED_AT);
    expect(release().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(at).toBeGreaterThan(Date.parse(MERGED_604));
    expect(at).toBeGreaterThan(Date.parse(MERGED_626));
    expect(at).toBeLessThanOrEqual(Date.now());
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[0].publishedAt equal to this release's): the placeholder is the minute of the Blocked activity release, published later, above this one.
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
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(17)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(20)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(21)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(23)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(24)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES.slice(27)): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(64)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    for (const r of RELEASES.slice(111)) {
      expect(at, r.id).toBeGreaterThan(Date.parse(r.publishedAt));
    }
  });

  it('parses under the shared schema, in plain text, with its five entries', () => {
    expect(releaseSchema.safeParse(release()).success).toBe(true);
    for (const text of readerText(release())) expect(text).not.toMatch(/[<>!]/);
    expect(release().entries.map((e) => [e.id, e.category, e.area])).toEqual([
      [SET_UP, 'new', 'Mobile app'],
      [KEPT, 'fixed', 'Mobile app'],
      [DELETE, 'new', 'Account'],
      [RECEIVE, 'fixed', 'Receiving'],
      [ACCOUNTS, 'fixed', 'Accounts'],
    ]);
    for (const id of [SET_UP, KEPT, DELETE, RECEIVE, ACCOUNTS]) {
      expect(RELEASES.filter((r) => r.entries.some((x) => x.id === id)).map((r) => r.id)).toEqual([
        ID,
      ]);
    }
  });

  it('has no entry for reversing a receipt, handing out a kit, completing an event or the launch screen, which nobody sees change', () => {
    const words = readerText(release()).join(' ');
    expect(words).not.toMatch(/revers/i);
    expect(words).not.toMatch(/\bkits?\b|hand(ed|ing)? out|Mark complete|launch screen|splash/i);
  });

  it('announces the phone half of the receiving release, whose revision stays 1', () => {
    const receiving = RELEASES.find((r) => r.id === RECEIVING_ID)!;
    expect(receiving.revision).toBe(1);
    expect(receiving.summary).toContain('The mobile app does the same after its next update.');
  });
});

describe('the phone authenticator set-up release: the words', () => {
  it('has the title and summary as written', () => {
    expect(release().title).toBe(
      'The mobile app asks you to set up a required authenticator app first, and keeps your unsent changes',
    );
    expect(release().summary).toBe(
      'In the mobile app, after the latest update, if your organization requires an authenticator app and you have not set one up, the app shows Set up an authenticator to continue in its place, with a way to set one up on the website. Changes waiting on the phone stay there and are sent after set-up. Receiving on a purchase order shows only for people who can receive. Tap Restart now when the app says Update ready, or close the app completely and open it again.',
    );
  });

  it('has the set-up entry as written', () => {
    const e = entry(SET_UP);
    expect(e.title).toBe('The mobile app asks you to set up a required authenticator app first');
    expect(e.whatChanged).toBe(
      'In the mobile app, after the latest update, if your organization requires an authenticator app for you and you have not set one up, the app shows "Set up an authenticator to continue" in place of your workspace. It names your organization and asks you to "Set one up on the website, then come back to this app." The screen has Set up on the website, Check again, Switch workspace when you belong to another organization, Sign out and Delete my account.',
    );
    expect(e.whyItMatters).toBe(
      'Before, the app opened as usual and the changes you made there could be refused until you had set one up. Now the app tells you first, and what to do.',
    );
    expect(e.howItAffectsYou).toBe(
      "In organizations set to Required for admins this applies to owners and Super Admins, and in organizations set to Required for everyone to every member. Until you set one up, the app shows none of that organization's records. If you have none and the app can't read your organization's sign-in settings for a moment, it says \"Your access could not be checked\" and checks again every 30 seconds.",
    );
    expect(e.whatToDo).toBe(
      `If the app shows this screen, tap Set up on the website and follow the steps in Settings, Security. Back in the app, sign in again: setting up your first authenticator app signs you out everywhere else. Then enter the code from your authenticator app. ${UPDATE_WORDS}`,
    );
  });

  it('has the kept changes entry as written', () => {
    const e = entry(KEPT);
    expect(e.title).toBe(
      'Changes waiting on the phone are kept until you set up a required authenticator app',
    );
    expect(e.whatChanged).toBe(
      `In the mobile app, after the latest update, changes saved on the phone that have not been sent yet, such as counts, stock adjustments and receipts, stay on the phone while your organization asks you to set up an authenticator app, and are sent after you have set one up and signed in again. The set-up screen says how many are waiting, for example "${QUEUED_EXAMPLE}"`,
    );
    expect(e.whyItMatters).toBe(
      'Before, StockPilot refused those changes, and the app moved them to Unsent work in Settings, to be entered again by hand.',
    );
    expect(e.howItAffectsYou).toBe(
      `A change moved to Unsent work for this reason before the update now says "${PARKED}"`,
    );
    expect(e.whatToDo).toBe(
      'No action needed. If Unsent work in Settings lists a change with that sentence, enter it again if it is still needed.',
    );
  });

  it('has the delete entry as written', () => {
    const e = entry(DELETE);
    expect(e.title).toBe(
      'Delete my account on the set-up screen asks for your password or an emailed code',
    );
    expect(e.whatChanged).toBe(
      'In the mobile app, after the latest update, Delete my account on the screen that asks you to set up an authenticator app opens "Delete your account?". Type DELETE and enter your password, or choose "Email me a code instead" and enter the six-digit code we send to your sign-in email, as on the website.',
    );
    expect(e.whyItMatters).toBe(
      'Settings cannot be opened from that screen, and every member can delete their own account.',
    );
    expect(e.howItAffectsYou).toBe(
      'The code works for 10 minutes, and if you ask again, only the newest code works. Delete my account in Settings is unchanged.',
    );
    expect(e.whatToDo).toBe('No action needed.');
  });

  it('has the receiving entry as written', () => {
    const e = entry(RECEIVE);
    expect(e.title).toBe(
      'In the mobile app, receiving on a purchase order shows only for people who can receive',
    );
    expect(e.whatChanged).toBe(
      `In the mobile app, after the latest update, on a purchase order ready to receive, Scan, the quantities and Post receipt show only for managers, admins and owners with the Adjust on-hand permission, as on the website. Staff with Adjust on-hand see "${RECEIVE_MANAGER_ONLY_COPY}" in their place, and still see what was ordered and what has been received.`,
    );
    expect(e.whyItMatters).toBe(
      'Only managers, admins and owners can post a receipt. Before, the app offered staff Scan and Post receipt, and then refused the receipt.',
    );
    expect(e.howItAffectsYou).toBe(
      'Nothing changes in who can receive. If you are on staff, ask a manager to post the receipt. Without Adjust on-hand, a purchase order says what it said before.',
    );
    expect(e.whatToDo).toBe(`No action needed. ${UPDATE_WORDS}`);
  });

  it('has the Accounts entry as written', () => {
    const e = entry(ACCOUNTS);
    expect(e.title).toBe(
      'Archiving or restoring a customer account in the mobile app is recorded in the Audit log',
    );
    expect(e.whatChanged).toBe(
      `In the mobile app, after the latest update, archiving or restoring an account on the Accounts screen is recorded in your organization's Audit log, with who made the change. When a change cannot be made, "Could not update" now says why in plain words, such as "${NOT_ALLOWED}"`,
    );
    expect(e.whyItMatters).toBe(
      'Before, a change made in the app was not in the Audit log, and a refusal could show a technical error message.',
    );
    expect(e.howItAffectsYou).toBe('Nothing changes in how you archive or restore an account.');
    expect(e.whatToDo).toBe('No action needed.');
  });

  it('quotes the sentences people see', () => {
    expect(entry(SET_UP).whatChanged).toContain(`"${AUTHENTICATOR_SET_UP_TITLE}"`);
    expect(entry(SET_UP).whatChanged).toContain(`"${SET_UP_TAIL}"`);
    expect(entry(SET_UP).howItAffectsYou).toContain(`"${UNCHECKED_TITLE}"`);
    for (const button of [
      AUTHENTICATOR_SET_UP_HOLD_COPY.setUpOnWebsite,
      AUTHENTICATOR_SET_UP_HOLD_COPY.checkAgain,
      AUTHENTICATOR_SET_UP_HOLD_COPY.switchWorkspace,
      AUTHENTICATOR_SET_UP_HOLD_COPY.signOut,
      AUTHENTICATOR_SET_UP_HOLD_COPY.deleteAccount,
    ]) {
      expect(entry(SET_UP).whatChanged).toContain(button);
    }
    expect(entry(KEPT).whatChanged).toContain(`"${QUEUED_EXAMPLE}"`);
    expect(entry(KEPT).howItAffectsYou).toContain(`"${PARKED}"`);
    expect(entry(DELETE).whatChanged).toContain(`"${DELETE_ACCOUNT_CONFIRM_COPY.emailCode}"`);
    expect(entry(RECEIVE).whatChanged).toContain(`"${RECEIVE_MANAGER_ONLY_COPY}"`);
    expect(entry(ACCOUNTS).whatChanged).toContain(`"${NOT_ALLOWED}"`);
  });

  it('keeps to the wording rules: no emoji, no exclamation mark, no "book", no internal names, no jargon for an authenticator app, and no link', () => {
    for (const text of readerText(release())) {
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text).not.toMatch(/book/i);
      expect(text).not.toMatch(
        /\b[SB]\d{1,3}\b|docket|migration|database|\b04\d\d\b|Claude|\bAI\b|\bB2B\b/i,
      );
      expect(text).not.toMatch(/\bMFA\b|2FA|two-factor|multi-factor|\bTOTP\b|\baal[12]\b/i);
      expect(text).not.toMatch(
        /purchase_orders:read|customers:manage|stock:adjust|mfa_required|ServiceError|\b40[13]\b|\b50[03]\b|outbox|snapshot/,
      );
    }
    for (const e of release().entries) expect(e.link, e.id).toBeUndefined();
  });
});

describe('the phone authenticator set-up release: who is told', () => {
  it('names no audience on the release or on the set-up, kept changes and delete entries, and the receiving and Accounts entries their own', () => {
    expect(release().audience).toBeUndefined();
    for (const id of EVERY_MEMBER) expect(entry(id).audience, id).toBeUndefined();
    expect(entry(RECEIVE).audience).toEqual({
      anyPermission: ['purchase_orders:read'],
      modules: ['receiving'],
    });
    expect(entry(ACCOUNTS).audience).toEqual({
      anyPermission: ['customers:manage'],
      modules: ['b2b_portal'],
    });
  });

  it('tells every member the set-up entries, whoever can open a purchase order the receiving entry, and whoever manages customer accounts the Accounts entry', () => {
    expect(shownEntries(owner)).toEqual([...EVERY_MEMBER, RECEIVE, ACCOUNTS]);
    expect(shownEntries(admin)).toEqual([...EVERY_MEMBER, RECEIVE, ACCOUNTS]);
    expect(shownEntries(manager)).toEqual([...EVERY_MEMBER, RECEIVE, ACCOUNTS]);
    expect(shownEntries(staff)).toEqual([...EVERY_MEMBER, RECEIVE]);
    expect(shownEntries(member)).toEqual([...EVERY_MEMBER, RECEIVE]);
    expect(shownEntries(managerNoModules)).toEqual(EVERY_MEMBER);
    expect(shownEntries(staffNoPoRead)).toEqual(EVERY_MEMBER);
  });

  it('is the first notice for every member, the count start access check release is next for whoever that reaches and the export, receipt and access release for the rest, and an old phone build lists it first', () => {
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
    const read = {
      release_id: ID,
      revision: 1,
      dismissed_at: null,
      opened_at: '2026-11-21T02:32:00Z',
      read_at: '2026-11-21T02:32:00Z',
    };
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: every reader's first notice is this release): the Blocked activity release is published later, at the top, and its audience is the owner and admin roles, so for those two it is the first notice and a read of it brings back this one; every other reader's first notice is the one it was.
    const blockedFirst = (v: ReleaseViewer) => v === owner || v === admin;
    for (const v of [owner, admin, manager, staff, member, managerNoModules, staffNoPoRead]) {
      // Added by docs/whats-new-sign-in-alerts-and-reader (2026-11-22): the sign-in alerts release is published later, at the top; its first entry has no audience, so it is every member's first notice, and the checks below start with it read.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: toBe(UPLOAD_ID)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, and its audience is the owner and admin roles with the suppliers module, so it is the first notice for the owner (the only reader here with every module); every other reader is told the upload checks release first, as before.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: toBe(v === owner ? VENDOR_ID : UPLOAD_ID)): the policy sign-off release is published at the top, below the Liquid Glass draft, and its member entry reaches every role, so it is the first notice for all three.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: toBe(UPLOAD_MSG_*)): the phone item photos release is published at the top, below the Liquid Glass draft, so it is the first notice and the placeholder is its minute.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: toBe(UPLOAD_MSG_ID)): the phone item photos release reaches whoever can create or change items, so it is the first notice for every reader here except a viewer, who keeps the upload messages notice.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: [] with nothing read): the PO import number release is published at the top, below the Liquid Glass draft, so it is read here and the notice below is the one this test checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      expect(buildReleaseList(RELEASES, v, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead], null).latestUnread?.id, v.role).toBe(['owner', 'admin', 'manager'].includes(v.role) ? BUNDLE_ID : v.role === 'viewer' ? UPLOAD_MSG_ID : PHOTOS_ID);
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      expect(buildReleaseList(RELEASES, v, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead], null).latestUnread?.id, v.role).toBe(blockedFirst(v) ? BLOCKED_CURRENT_ID : ID);
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      expect(buildReleaseList(RELEASES, v, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead, blockedCurrentRead, blockedRead], null).latestUnread?.id, v.role).toBe(ID);
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      expect(legacyAnnouncementsFor(RELEASES, v, { ['phone-count-done-and-scan-way-back-2026-12']: true, ['phone-long-counts-open-quickly-2026-12']: true, ['phone-long-lists-and-adjustments-2026-12']: true, ['report-pdfs-faster-2026-12']: true, ['reports-count-every-row-2026-12']: true, ['item-forms-offer-your-charters-2026-12']: true, ['phone-reinstall-asks-for-sign-in-2026-12']: true, ['long-lists-load-more-2026-12']: true, ['public-order-lists-and-rental-orders-2026-12']: true, ['purchase-order-received-line-by-line-2026-12']: true, ['authenticator-changes-are-emailed-2026-12']: true, ['tracking-page-return-button-for-older-orders-2026-12']: true, ['assign-delivery-list-skips-disabled-members-2026-12']: true, ['phone-order-load-error-try-again-2026-12']: true, ['phone-receive-every-line-and-scan-notice-2026-12']: true, ['purchase-order-lines-and-import-re-parse-2026-12']: true, ['phone-order-photos-and-import-review-lines-2026-12']: true, ['long-lists-imports-and-the-public-order-form-2026-12']: true, ['exports-photos-accounts-counts-and-background-tabs-2026-12']: true, ['item-boxes-on-five-screens-search-all-items-2026-12']: true, ['authenticator-set-up-list-on-team-page-and-phone-2026-12']: true, ['pending-invitations-shown-to-people-who-hold-invite-members-2026-12']: true, ['authenticator-code-asked-before-any-organization-data-2026-12']: true, ['phone-sign-in-notice-help-desk-view-and-export-files-2026-12']: true, ['joining-from-an-invitation-confirms-an-emailed-code-2026-12']: true, ['invitation-limits-photo-identification-limit-and-public-link-access-2026-12']: true, ['phone-email-status-workspace-removal-and-proof-of-delivery-2026-12']: true, ['return-links-signature-photos-schedule-and-warehouse-limits-2026-12']: true, ['view-permission-and-charter-saves-2026-12']: true, ['phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12']: true, ['procedure-video-and-delivery-map-fixes-2026-12']: true, ['items-and-books-preview-photos-follow-the-mouse-2026-12']: true, ['failed-page-reads-show-in-the-page-2026-12']: true, ['keyboard-focus-and-upload-boxes-2026-12']: true, ['po-import-picker-and-rack-grid-long-names-2026-12']: true, ['single-label-prints-at-the-avery-first-label-2026-12']: true, ['item-page-head-fits-narrow-windows-2026-12']: true, ['low-stock-alert-switch-works-2026-12']: true, ['avery-sheet-labels-print-in-the-sheet-positions-2026-12']: true, ['phone-select-bar-more-at-the-largest-text-sizes-2026-12']: true, ['notice-print-and-label-sheet-pages-2026-12']: true, ['phone-sign-out-ends-this-phone-only-2026-12']: true, ['rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12']: true, ['notification-switches-stop-in-app-and-push-2026-12']: true, ['portal-says-when-access-could-not-be-checked-2026-12']: true, ['phone-grid-one-column-at-the-largest-text-sizes-2026-12']: true, ['po-import-long-descriptions-2026-12']: true, ['phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12']: true, ['phone-filtered-counts-2026-12']: true, ['cost-history-days-portal-orders-and-count-alerts-2026-12']: true, ['printed-pdf-dates-and-count-sheet-parts-2026-12']: true, ['size-receive-headings-link-removal-and-count-sheet-speed-2026-12']: true, ['filtered-cycle-counts-2026-12']: true, ['rack-grid-2026-12']: true, ['phone-1-5-0-grid-racks-and-offline-order-2026-12']: true, ['phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12']: true, ['sports-size-fields-and-stale-tab-downloads-2026-12']: true, ['items-sites-returns-and-plain-messages-2026-12']: true, ['phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12']: true, ['database-changes-and-afternoon-fixes-2026-12']: true, ['sign-in-search-and-reports-2026-12']: true, ['buttons-tiles-time-zones-and-keyboard-2026-12']: true, ['plain-refusals-and-warehouse-access-check-2026-12']: true, ['security-settings-messages-and-page-rules-2026-12']: true, ['messages-organization-and-permission-rules-2026-12']: true, ['menus-and-messages-follow-access-2026-12']: true, ['settings-ask-first-and-plainer-words-2026-12']: true, ['team-removal-and-resend-2026-12']: true, ['clearer-confirmations-and-messages-2026-12']: true, ['cycle-count-access-2026-12']: true, ['phone-delete-account-and-ipad-cards-2026-12']: true, ['email-change-own-record-2026-12']: true, ['ai-assistant-chat-on-screen-2026-11']: true, ['web-list-limits-2026-12']: true, ['web-small-fixes-b158-2026-12']: true, [PPM_ID]: true, [PHONE_TOUR_ID]: true, [PHONE_SI_ID]: true, [PHONE_RACKS_ID]: true, [RACKS_ID]: true, [PICK_ID]: true, [PHONE_WS_ID]: true, [PO_ACCESS_ID]: true, [SYNC_ID]: true, [REFUSALS_ID]: true, [ADMIN_ID]: true, [PICTURE_ID]: true, [PAUSEDKEY_ID]: true, [PHONELISTS_ID]: true, [CLEARER_ID]: true, [LARGE_TEXT_ID]: true, [SIGNIN_NET_ID]: true, [COUNT_NOTES_ID]: true, [CRATE_ID]: true, [STOCK_ID]: true, [MAINT_ID]: true, [PO_ID]: true, [BUNDLE_ID]: true, [PHOTOS_ID]: true, [UPLOAD_MSG_ID]: true, [POLICY_PHONE_ID]: true, [POLICY_ID]: true, [VENDOR_ID]: true, [UPLOAD_ID]: true, [RECOVERY_ID]: true, [PHONE_LARGE_ID]: true, [SIGNIN_ID]: true, [BLOCKED_CURRENT_ID]: true, [BLOCKED_ID]: true })[0], v.role).toEqual({
        id: ID,
        date: release().publishedAt.slice(0, 10),
        title: release().title,
        body: release().summary,
      });
    }
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is read first, so the notices after it are the ones this test checked before.
    // The count start release reaches a manager or above who can assign
    // counts where Cycle Counts is on: the owner here.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
    expect(buildReleaseList(RELEASES, owner, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead, blockedCurrentRead, blockedRead, read], null).latestUnread?.id).toBe(
      COUNT_START_ACCESS_ID,
    );
    for (const v of [admin, manager, staff, member, managerNoModules, staffNoPoRead]) {
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      expect(buildReleaseList(RELEASES, v, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead, settingsMsgRead, orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead, blockedCurrentRead, blockedRead, read], null).latestUnread?.id, v.role).toBe(
        EXPORT_RECEIPT_ACCESS_ID,
      );
    }
  });
});

describe('the phone authenticator set-up release: the code the words rest on', () => {
  it('who is held: everyone under Required for everyone, owners and admins under Required for admins, as the website labels them', () => {
    for (const role of ROLES) {
      expect(policyRequiresAuthenticator('all_required', role), role).toBe(true);
      expect(policyRequiresAuthenticator('optional', role), role).toBe(false);
      expect(policyRequiresAuthenticator('admins_required', role), role).toBe(
        role === 'owner' || role === 'admin',
      );
    }
    expect(ROLE_LABELS.admin.label).toBe('Super Admin');
    const editor = source('apps/web/src/components/settings/mfa-policy-editor.tsx');
    for (const label of ['Optional', 'Required for admins', 'Required for everyone']) {
      expect(editor).toContain(`label: '${label}',`);
    }
    const hold = source('apps/mobile/src/lib/set-up-hold.ts');
    expect(hold).toContain(
      'if (!policyRequiresAuthenticator(inputs.policy, inputs.role)) return null;',
    );
    expect(hold).toContain("return hasVerified ? null : 'owed';");
  });

  it('the app shows the set-up screen in place of everything else, after the code screen and the lock, and loads nothing for it', () => {
    const layout = source('apps/mobile/app/_layout.tsx');
    expect(layout).toContain(
      'const dataUser = session && !mfaRequired && !setUpHold ? session.user : null;',
    );
    expect(layout).toContain('  if (session && setUpHold) {');
    expect(layout).toContain('return <AuthenticatorSetUpScreen state={setUpHold} />;');
    expect(layout.indexOf('return <BiometricLockScreen />;')).toBeLessThan(
      layout.indexOf('return <AuthenticatorSetUpScreen state={setUpHold} />;'),
    );
    expect(source('apps/mobile/src/lib/sync.ts')).toContain(
      '  if (setUpHoldIn(liveUserId)) return null;',
    );
  });

  it('the screen has the quoted heading, the organization sentence and the five actions, with Set up on the website only when set-up is owed and Switch workspace only with another organization', () => {
    expect(AUTHENTICATOR_SET_UP_TITLE).toBe('Set up an authenticator to continue');
    expect(authenticatorSetUpHoldBody('North Depot', 'all_required')).toBe(
      `North Depot asks everyone to use an authenticator app. ${SET_UP_TAIL}`,
    );
    expect(authenticatorSetUpHoldBody('North Depot', 'admins_required')).toBe(
      `North Depot asks owners and admins to use an authenticator app. ${SET_UP_TAIL}`,
    );
    expect(AUTHENTICATOR_SET_UP_HOLD_COPY).toMatchObject({
      setUpOnWebsite: 'Set up on the website',
      checkAgain: 'Check again',
      switchWorkspace: 'Switch workspace',
      signOut: 'Sign out',
      deleteAccount: 'Delete my account',
    });
    expect(AUTHENTICATOR_SET_UP_URL).toBe('/dashboard/settings/security?enroll=1');
    const screen = source('apps/mobile/src/components/authenticator-set-up-screen.tsx');
    expect(screen).toContain('Linking.openURL(webLink(AUTHENTICATOR_SET_UP_URL))');
    const owedOnly = screen.indexOf("{state === 'owed' ? (");
    expect(owedOnly).toBeGreaterThan(0);
    expect(owedOnly).toBeLessThan(
      screen.indexOf('{AUTHENTICATOR_SET_UP_HOLD_COPY.setUpOnWebsite}'),
    );
    const others = screen.indexOf('{others.length > 0 ? (');
    expect(others).toBeGreaterThan(0);
    expect(others).toBeLessThan(screen.indexOf('{AUTHENTICATOR_SET_UP_HOLD_COPY.switchWorkspace}'));
    for (const key of ['checkAgain', 'signOut', 'deleteAccount']) {
      expect(screen).toContain(`{AUTHENTICATOR_SET_UP_HOLD_COPY.${key}}`);
    }
  });

  it('could not check: the heading, when it shows, and the check again every 30 seconds while it is up', () => {
    const copy = source('packages/core/src/auth/set-up-copy.ts');
    expect(copy).toContain(`title: '${UNCHECKED_TITLE}',`);
    const hold = source('apps/mobile/src/lib/set-up-hold.ts');
    expect(hold).toContain("return membershipsFrom === 'this-run' ? 'unknown' : null;");
    expect(hold).toContain('export const SET_UP_RECHECK_INTERVAL_MS = 30_000;');
    expect(hold).toContain("if (setUpHoldFor(sessionUser) === 'unknown') return true;");
    const auth = source('apps/mobile/src/lib/auth-context.tsx');
    expect(auth).toContain('}, SET_UP_RECHECK_INTERVAL_MS);');
    expect(auth).toContain("if (state === 'active') void readSetUpInputsForHold(setUpReadFor);");
  });

  it("the server sends that member none of the organization's records: every API read answers with the set-up reason first", () => {
    const reads = source('apps/web/src/server/lib/api-read-context.ts');
    expect(reads).toContain('message: AUTHENTICATOR_SET_UP_OWED_COPY,');
    expect(reads).toContain("details: { reason: 'mfa_required' },");
    expect(reads).toContain('status: 403,');
    expect(AUTHENTICATOR_SET_UP_OWED_COPY).toBe(
      'Your organization requires an authenticator for your account. Set one up on the website, then try again.',
    );
  });

  it('kept changes: a change for a workspace that owes set-up is held, the authenticator answer is never final, and the screen counts what waits', () => {
    expect(source('apps/mobile/src/lib/outbox-scope.ts')).toContain(
      "if (setUpOwedIn(live.userId, orgId) === 'owed') return { send: false, reason: 'set-up-owed' };",
    );
    const drain = source('apps/mobile/src/lib/drain-failure.ts');
    expect(drain).toContain(
      "if (reason !== null && AUTHENTICATOR_REASONS.has(reason)) return 'failed';",
    );
    expect(drain).toContain(
      'const DEFINITIVE_REFUSALS: ReadonlySet<number> = new Set([400, 409, 422]);',
    );
    const hold = source('apps/mobile/src/lib/set-up-hold.ts');
    expect(hold).toContain(
      "const head = `${count} ${one ? 'change has' : 'changes have'} not synced.`;",
    );
    expect(hold).toContain(
      ': `${head} They stay on this phone and are sent after you set up your authenticator.`;',
    );
    expect(source('apps/mobile/src/components/authenticator-set-up-screen.tsx')).toContain(
      'const queued = setUpHoldQueuedLine(state, waiting);',
    );
    const parked = source('apps/mobile/src/lib/parked-set-up-words.ts');
    expect(parked).toContain(`  '${PARKED}';`);
    expect(source('apps/mobile/src/lib/queue.ts')).toContain('lastError: shownLastError({');
  });

  it('delete: the screen opens the delete sheet, which asks an account with no authenticator for its password or an emailed code; Settings now opens the same sheet', () => {
    expect(source('apps/mobile/src/components/authenticator-set-up-screen.tsx')).toContain(
      'const deleteAccount = useDeleteAccountConfirm({ signOut });',
    );
    const sheet = source('apps/mobile/src/components/delete-account-confirm-sheet.tsx');
    expect(sheet).toContain('Delete your account?');
    expect(sheet).toContain('Type DELETE to confirm');
    expect(sheet).toContain('{CORE_DELETE_CONFIRM_WORDS.emailCode}');
    expect(source('apps/mobile/src/lib/account-delete.ts')).toContain(
      "const firstMethod: AccountDeleteMethod = opts.hasAuthenticator ? 'authenticator' : 'password';",
    );
    expect(DELETE_ACCOUNT_CONFIRM_COPY.emailCode).toBe('Email me a code instead');
    expect(DELETE_ACCOUNT_CONFIRM_COPY.codeSent).toContain('six-digit code to your sign-in email');
    expect(DELETE_ACCOUNT_CONFIRM_COPY.codeSent).toContain('It works for 10 minutes.');
    expect(DELETE_ACCOUNT_NEWEST_CODE_ONLY_COPY).toBe(
      'If you ask again, only the newest code works.',
    );
    // "Delete my account in Settings is unchanged" was true when this release
    // was published. Since fix/phone-delete-password-or-code, Settings opens the
    // same sheet; that change has its own phone release.
    expect(source('apps/mobile/app/(drawer)/settings.tsx')).toContain(
      "from '@/components/delete-account-confirm-sheet'",
    );
  });

  it('receiving: Scan, the quantities and Post receipt follow core canPostReceipt, and staff read the manager sentence', () => {
    const gate = source('apps/mobile/src/lib/cta-gating.ts');
    expect(gate).toContain(
      'return canPostReceipt(perms === undefined ? { role } : { role, permissions: perms });',
    );
    expect(gate).toContain('return RECEIVE_MANAGER_ONLY_COPY;');
    const po = source('apps/mobile/app/po/[id].tsx');
    expect(po).toContain('const canReceive = showReceiveCta(role, permissions);');
    expect(po).toContain('const readOnly = reviewOnly || !canReceive;');
    expect(po).toContain('<Metric label="Ordered" value={l.quantity_ordered} />');
    expect(po).toContain('<Metric label="Already" value={l.quantity_received} />');
    expect(RECEIVE_MANAGER_ONLY_COPY).toBe('Only a manager can receive purchase orders.');
  });

  it("Accounts: archive and restore go through the status route, whose service records the change, and the alert has the screen's own sentences", () => {
    const status = source('apps/mobile/src/lib/customer-status.ts');
    expect(status).toContain(
      'return `/api/v1/customers/${encodeURIComponent(customerId)}/status`;',
    );
    expect(status).toContain("method: 'PATCH',");
    expect(status).toContain("export const CUSTOMER_STATUS_FAILED_TITLE = 'Could not update';");
    expect(status).toContain(`notAllowed: '${NOT_ALLOWED}',`);
    const screen = source('apps/mobile/app/(drawer)/customers.tsx');
    expect(screen).toContain('outcome = await changeCustomerStatus(');
    expect(screen).not.toContain('.update({ status');
    expect(source('apps/web/src/server/services/customers.ts')).toContain(
      "action: status === 'archived' ? 'customer_archived' : 'customer_restored',",
    );
  });

  it('what was left out: a 1.4.0 phone keeps its launch look, the hand-out rule asks the same role as before, and the phone does not reverse receipts', () => {
    expect(source('apps/mobile/src/lib/launch-look.ts')).toContain(
      "export const LAST_ICON_LAUNCH_RUNTIME = '1.4.0';",
    );
    // Re-pinned by mobile/store-build-1.5.0 (2026-12-06; was: version: '1.4.0'): the store
    // build is 1.5.0 now, and phones on the 1.4.0 binary still get every update, published
    // for runtime 1.4.0 by pnpm release:ota, so on a 1.4.0 phone the launch look is unchanged.
    expect(source('apps/mobile/app.config.ts')).toContain("export const STORE_VERSION = '1.5.0';");
    expect(source('apps/mobile/scripts/release-ota.sh')).toContain('readonly LEGACY_RUNTIME="1.4.0"');
    for (const role of ROLES) expect(roleCanHandOutKits(role), role).toBe(isManagerOrAbove(role));
    expect(source('apps/mobile/app/po/[id].tsx')).not.toMatch(/revers/i);
  });
});
