import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  audienceIncludes,
  COUNT_FILTER_PREVIEW_PAGE_SIZE,
  COUNT_FILTER_THRESHOLD_DEFAULT,
  COUNT_SHEET_PART_SIZE,
  COUNT_SHEET_PRINT_TOGETHER_COPY,
  countFilterLabel,
  countFilterMatchSentence,
  countSheetPartLabel,
  countSheetPartLinesLabel,
  countSheetPartRange,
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
 * Added by release-notes/whats-new-f14-7 (2026-12-10): the What's New for filtered cycle counts (F14).
 *
 * - WEB release, published: the web form (#1031, F14-5, live 2026-12-10T03:16:22Z) and the count sheet (#1020, F14-4, live earlier).
 * - PHONE release, PUBLISHED by wn/whats-new-1210d (2026-12-10): the phone half (#1032, F14-6) reached phones with the update of
 *   2026-12-10T10:04:20.967Z (runtime 1.5.0, group a325cf4c, built from c483ec2a5), so it is status 'published' at 2026-12-10T10:05:00Z,
 *   directly below the phone release of the same update, and the tests below that said "draft" now say published.
 *
 * Every sentence the entries quote is pinned to the file that shows it.
 */
const WEB_ID = 'filtered-cycle-counts-2026-12';
const PHONE_ID = 'phone-filtered-counts-2026-12';
const WEB_AT = '2026-12-10T03:17:00Z';
// Re-pinned by release-notes/tonight-1210b (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the release of printed PDF dates and count sheet parts, and the Liquid Glass placeholder minute 2026-12-10T05:03:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-10T06:28:00Z. Nothing is loosened.
// Re-pinned by release-notes/tonight-1210: the placeholder and the newest published release now carry the later release written that night.
const TONIGHT_ID = 'size-receive-headings-link-removal-and-count-sheet-speed-2026-12';
const TONIGHT_AT = '2026-12-10T08:24:00Z';
const phoneTonightRead = { release_id: 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T10:06:00Z', read_at: '2026-12-10T10:06:00Z' };
// Re-pinned by wn/whats-new-1210d (2026-12-10; was: the newest-notice read set without the filtered counts phone release): that release is published at 2026-12-10T10:05:00Z, directly below the phone release above it, so its read comes right after.
const poImportRead = { release_id: 'po-import-long-descriptions-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T11:03:00Z', read_at: '2026-12-10T11:03:00Z' };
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
// Re-pinned by wn/phone-n93-published (2026-12-10; was: the Grid one-column phone release a draft below the filtered counts release, and the lists of newer releases, reads and drafts without it): that release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder and above the PO import review release, so it is the newest published release and its read comes first.
const phoneFilteredRead = { release_id: 'phone-filtered-counts-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T10:06:00Z', read_at: '2026-12-10T10:06:00Z' };
const costHistoryRead = { release_id: 'cost-history-days-portal-orders-and-count-alerts-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T08:25:00Z', read_at: '2026-12-10T08:25:00Z' };
const printedRead = { release_id: 'printed-pdf-dates-and-count-sheet-parts-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T06:29:00Z', read_at: '2026-12-10T06:29:00Z' };
const tonightRead = { release_id: TONIGHT_ID, revision: 1, dismissed_at: null, opened_at: '2026-12-10T04:01:00Z', read_at: '2026-12-10T04:01:00Z' };
const web_ = () => RELEASES.find((r) => r.id === WEB_ID)!;
const phone_ = () => RELEASES.find((r) => r.id === PHONE_ID)!;
const startEntry = () => web_().entries.find((e) => e.id === 'start-a-count-from-a-filter')!;
const sheetEntry = () => web_().entries.find((e) => e.id === 'count-sheet-names-its-filter-and-prints-in-parts')!;
const phoneStart = () => phone_().entries.find((e) => e.id === 'phone-start-a-count-from-a-filter')!;
const phonePrint = () => phone_().entries.find((e) => e.id === 'phone-count-names-its-filter-and-prints')!;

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
const staff: ReleaseViewer = { role: 'staff', permissions: ['stock:adjust'], enabledModules: ['cycle_counts'] };
const viewerWithRead: ReleaseViewer = { role: 'viewer', permissions: ['cycle_counts:read'], enabledModules: ['cycle_counts'] };

// Re-pinned by release-notes/tonight-1210c (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the cost history, portal order and count alerts release, and, where pinned, the Liquid Glass placeholder minute 2026-12-10T06:28:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
// Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: the newest-notice read set without the phone release): the phone release is published at 2026-12-10T10:05:00Z, directly below the Liquid Glass placeholder, so its read comes first.
// Re-pinned by n97-n98-print-and-notice (2026-12-10): the draft release notice-print-and-label-sheet-pages-2026-12 is now RELEASES[1], so every literal RELEASES index and slice from 1 up is one higher, and the draft lists take its id.
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the two filtered cycle counts releases: order, status and date', () => {
  it('sit below the Liquid Glass draft, the published phone release and the three newer web releases, the phone one first and the web one under it, above the rack grid release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === WEB_ID)).toHaveLength(1);
    expect(RELEASES.filter((r) => r.id === PHONE_ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[5]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: RELEASES[3]): the Grid one-column phone release is published at index 1, directly below the Liquid Glass placeholder, so the PO import review release is at 2, the phone release at 3, the filtered counts phone release at 4 and the releases from index 5 are where they were.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    expect(RELEASES[49]?.id).toBe(PHONE_ID);
    expect(RELEASES[53]?.id).toBe(WEB_ID);
    expect(RELEASES[54]?.id).toBe('rack-grid-2026-12');
    expect(web_().revision).toBe(1);
    expect(phone_().revision).toBe(1);
    expect(web_().audience).toBeUndefined();
    expect(phone_().audience).toBeUndefined();
    expect(web_().entries.length).toBeLessThanOrEqual(12);
    expect(phone_().entries.length).toBeLessThanOrEqual(12);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('the web release is published on the whole minute after #1031 went live (2026-12-10T03:16:22Z), in the past, and the Liquid Glass placeholder takes the later minute of the newest release', () => {
    expect(web_().status).toBe('published');
    expect(web_().publishedAt).toBe(WEB_AT);
    expect(Date.parse(WEB_AT)).toBeGreaterThan(Date.parse('2026-12-10T03:16:22Z'));
    expect(Date.parse(WEB_AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[7]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(WEB_AT)).toBeGreaterThan(Date.parse(RELEASES[54]!.publishedAt));
    // Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: toBe(TONIGHT_AT), '2026-12-10T08:24:00Z'): the phone release is published at 2026-12-10T10:05:00Z, so the placeholder takes that minute.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: toBe('2026-12-10T10:05:00Z')): the PO import review release (N91) is published at 2026-12-10T11:02:00Z, so the placeholder takes that minute.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(Date.parse(RELEASES[0]!.publishedAt)).toBeGreaterThan(Date.parse(TONIGHT_AT));
  });

    // DRAFT TEST: the update carrying #1032 is out (group a325cf4c); when the next What's New pull request publishes this release, it says 'published' and the date is that pull request's minute.
  it('the phone release is PUBLISHED at the whole minute after its update was created (2026-12-10T10:04:20.967Z), in the past, so the dates still run newest first', () => {
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: 'DRAFT TEST', status 'draft', publishedAt WEB_AT, held at the web release minute): the update carrying #1032 is out (group a325cf4c, update 01a25f69-3867-7c06-bee1-f985ed99b327, created 2026-12-10T10:04:20.967Z).
    expect(phone_().status).toBe('published');
    expect(phone_().publishedAt).toBe('2026-12-10T10:05:00Z');
    expect(Date.parse(phone_().publishedAt) % 60_000).toBe(0);
    expect(Date.parse(phone_().publishedAt)).toBeGreaterThan(Date.parse('2026-12-10T10:04:20.967Z'));
    expect(Date.parse(phone_().publishedAt) - Date.parse('2026-12-10T10:04:20.967Z')).toBeLessThan(60_000);
    expect(Date.parse(phone_().publishedAt)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(phone_().publishedAt)).toBeGreaterThan(Date.parse(web_().publishedAt));
  });

  it('the registry says, above the phone release, which update it went out with and that its sentences were read against the code', () => {
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: the flip written in words above the draft, "change `status: 'draft'` to `status: 'published'`", "set `publishedAt` to the whole minute at or after the update went live" and "Liquid Glass placeholder's `publishedAt`"): the release is published, and the comment records the update and the minute.
    const t = source('registry.ts');
    const at = t.indexOf(`id: '${PHONE_ID}'`);
    const block = t.slice(Math.max(0, at - 2600), at).replace(/\n\s*\/\/ /g, ' ');
    expect(block).toContain('PUBLISHED 2026-12-10T10:05:00Z');
    expect(block).toContain('update group a325cf4c-5bdb-4752-a2e4-b5fc200d1973');
    expect(block).toContain('01a25f69-3867-7c06-bee1-f985ed99b327');
    expect(block).toContain('created 2026-12-10T10:04:20.967Z');
    expect(block).toContain('read again against apps/mobile at');
  });
});

describe('the phone release is offered to the readers its entries reach, and is in the key /api/version serves', () => {
  // Re-pinned by wn/whats-new-1210d (2026-12-10; was: describe 'the phone draft never leaves the server', an assertion that the draft is offered to no reader, in no list, notice or old phone announcement, and not in registryFingerprint): it is published, so the same surfaces are checked the other way round.
  it('is offered to a reader its entries reach, in the list, as the newest notice once the newer releases are read, and in the key /api/version serves', () => {
    for (const viewer of [everything, staff, viewerWithRead]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).toContain(PHONE_ID);
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so a reader reads it first too.
      const list = buildReleaseList(RELEASES, viewer, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead], null);
      expect(list.releases.map((r) => r.id)).toContain(PHONE_ID);
      expect(list.latestUnread?.id).toBe(PHONE_ID);
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: legacyAnnouncementsFor(RELEASES, viewer, {})): an old phone lists at most three unread releases, newest first, and the Grid one-column phone release now comes before the PO import review release, the phone release and this one, so it is marked as seen.
      expect(legacyAnnouncementsFor(RELEASES, viewer, { 'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true, 'phone-grid-one-column-at-the-largest-text-sizes-2026-12': true }).map((a) => a.id)).toContain(PHONE_ID);
    }
    // A reader without the Cycle counts module is offered it nowhere: both entries name the module.
    expect(visibleReleases(RELEASES, noModule).map((r) => r.id)).not.toContain(PHONE_ID);
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so a reader reads it first too.
    const noModuleList = buildReleaseList(RELEASES, noModule, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead], null);
    expect(noModuleList.releases.map((r) => r.id)).not.toContain(PHONE_ID);
    expect(noModuleList.latestUnread?.id).not.toBe(PHONE_ID);
    expect(legacyAnnouncementsFor(RELEASES, noModule, {}).map((a) => a.id)).not.toContain(PHONE_ID);
    const phoneIds = (v: ReleaseViewer) => visibleReleases(RELEASES, v).find((r) => r.id === PHONE_ID)?.entries.map((e) => e.id) ?? [];
    expect(phoneIds(everything)).toEqual([phoneStart().id, phonePrint().id]);
    expect(phoneIds(staff)).toEqual([phonePrint().id]);
    expect(phoneIds(viewerWithRead)).toEqual([phonePrint().id]);
    expect(phoneIds(noModule)).toEqual([]);
    expect(registryFingerprint(RELEASES)).toContain(`${PHONE_ID}@1:published|`);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== PHONE_ID)));
  });

  it('the web release is the newest notice for a manager and reaches the right readers', () => {
    expect(buildReleaseList(RELEASES, everything, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedRead, tonightRead], null).latestUnread?.id).toBe(WEB_ID);
    const ids = (v: ReleaseViewer) => visibleReleases(RELEASES, v).find((r) => r.id === WEB_ID)?.entries.map((e) => e.id) ?? [];
    expect(ids(everything)).toEqual([startEntry().id, sheetEntry().id]);
    expect(ids(noModule)).toEqual([]);
    expect(ids(staff)).toEqual([sheetEntry().id]);
    expect(ids(viewerWithRead)).toEqual([sheetEntry().id]);
  });
});

describe('who is told', () => {
  it('the start entries go to a manager with the permission to assign counts and the Cycle counts module, and the Start a count page checks the same', () => {
    for (const a of [startEntry().audience, phoneStart().audience]) {
      expect(a).toEqual({ roles: ['owner', 'admin', 'manager'], anyPermission: ['cycle_counts:assign'], modules: ['cycle_counts'] });
    }
    expect(PERMISSIONS).toContain('cycle_counts:assign');
    const page = webSrc('app/(dashboard)/dashboard/cycle-counts/new/page.tsx');
    expect(page).toContain("if (!can(ctx, 'stock:adjust'))");
    expect(page).toContain('countStartManagerOnly({ role: ctx.role, permissions: ctx.permissions })');
    expect(page).toContain("const canAssign = can(ctx, 'cycle_counts:assign');");
    const core = coreSrc('warehouse/exception-recount.ts');
    expect(core).toContain("isManagerOrAbove(input.role) && can(ctx, 'cycle_counts:assign') && can(ctx, 'stock:adjust')");
    expect(audienceIncludes(startEntry().audience, { role: 'manager', permissions: ['cycle_counts:assign'], enabledModules: ['cycle_counts'] })).toBe(true);
    expect(audienceIncludes(startEntry().audience, staff)).toBe(false);
    expect(audienceIncludes(startEntry().audience, noModule)).toBe(false);
    expect(startEntry().link).toBeUndefined();
  });

  it('the count sheet and print entries go to whoever can open a count (read or adjust) with the module on, as the count page and the sheet route check', () => {
    for (const a of [sheetEntry().audience, phonePrint().audience]) {
      expect(a).toEqual({ anyPermission: ['cycle_counts:read', 'stock:adjust'], modules: ['cycle_counts'] });
    }
    expect(webSrc('app/(dashboard)/dashboard/cycle-counts/[id]/page.tsx')).toContain("if (!can(ctx, 'cycle_counts:read') && !can(ctx, 'stock:adjust'))");
    expect(webSrc('app/api/cycle-counts/[id]/pdf/route.tsx')).toContain("can(ctx, 'cycle_counts:read') ? 'cycle_counts:read' : 'stock:adjust'");
    expect(MODULE_REGISTRY.cycle_counts.permissions).toEqual(['cycle_counts:read', 'stock:adjust']);
    expect(sheetEntry().link).toBeUndefined();
    expect(phonePrint().link).toBeUndefined();
  });
});

describe('the web entries: the words are pinned to the code', () => {
  const form = () => webSrc('components/cycle-counts/filtered-count-form.tsx');

  it('Start a count has Filter inventory beside Selected items and Whole warehouse, and the list page leads to it with "+ Start a count"', () => {
    expect(startEntry().whatChanged).toContain('Start a count has a third choice, Filter inventory, beside Selected items and Whole warehouse.');
    const scopes = webSrc('components/cycle-counts/new-cycle-count.tsx');
    expect(scopes).toContain('label: `Selected items${picks.length > 0');
    expect(scopes).toContain("{ id: 'warehouse', label: 'Whole warehouse' }");
    expect(scopes).toContain("{ id: 'filter', label: 'Filter inventory' }");
    expect(startEntry().whatToDo).toBe('Go to Cycle counts, choose + Start a count, then Filter inventory.');
    expect(webSrc('app/(dashboard)/dashboard/cycle-counts/page.tsx')).toContain('+ Start a count</Link>');
  });

  it('the choices are the warehouse, Items and books, Items only, Books only, Any quantity and Less than a number, 10 to start with, 25 to a page', () => {
    expect(startEntry().whatChanged).toContain('what to count (Items and books, Items only or Books only)');
    for (const label of ['Items and books', 'Items only', 'Books only']) expect(form()).toContain(`label="${label}"`);
    expect(startEntry().whatChanged).toContain('the quantity on hand (Any quantity, or Less than a number, 10 to start with)');
    expect(form()).toContain('label="Any quantity"');
    expect(form()).toContain('label="Less than"');
    expect(form()).toContain('COUNT_FILTER_THRESHOLD_DEFAULT');
    expect(COUNT_FILTER_THRESHOLD_DEFAULT).toBe(10);
    expect(startEntry().whatChanged).toContain('lists them 25 at a time');
    expect(COUNT_FILTER_PREVIEW_PAGE_SIZE).toBe(25);
    expect(form()).toContain('page.pageSize || COUNT_FILTER_PREVIEW_PAGE_SIZE');
  });

  it('the preview line is the one the form shows, and Start count sends the filter, not the records', () => {
    expect(startEntry().whatChanged).toContain('"18 records to count · 7 books and 11 items."');
    expect(countFilterMatchSentence(18, 7, 11, true)).toBe('18 records to count · 7 books and 11 items.');
    expect(form()).toContain('countFilterMatchSentence(page.total, page.books, page.items, booksEnabled)');
    expect(startEntry().whatChanged).toContain('Start count then saves every matching record, not only the ones shown.');
    expect(form()).toContain("scope: 'filter' as const");
    expect(form()).toContain('startCycleCountAction(body)');
  });

  it('what is left out, the Books choices, and the panel after a start', () => {
    expect(startEntry().howItAffectsYou).toContain('A record at exactly the number, archived items and items still waiting for their first delivery are left out.');
    expect(form()).toContain('A record at exactly this number is left out. Archived items are left out, including items archived automatically after they ran out. Items still waiting for their first delivery are left out too;');
    expect(startEntry().howItAffectsYou).toContain('The Books choices appear only where Books is turned on.');
    expect(form()).toContain('{booksEnabled ? (');
    expect(webSrc('app/(dashboard)/dashboard/cycle-counts/new/page.tsx')).toContain("const booksEnabled = enabledModules.has('books');");
    const f = form();
    expect(startEntry().howItAffectsYou).toContain('a panel shows the count number, the filter, how many records were saved and who holds the count, with Print count sheet, Open count and Start another count.');
    for (const s of ["`Count ${reference} started`", 'records were saved', 'Start another count', '>Open count</Link>', 'CountSheetPrintButton']) {
      expect(f).toContain(s);
    }
    expect(f).toContain('{plural(saved, ');
    expect(startEntry().howItAffectsYou).toContain('If stock changed between the preview and the start, it gives both numbers.');
    expect(f).toContain('The preview showed ${fmt.format(started.previewTotal)}. Stock changed before the count started,');
    expect(startEntry().howItAffectsYou).toContain('If the count was made but could not be assigned, it says so and offers Try assigning again.');
    expect(f).toContain('Try assigning again');
  });

  it('the count sheet and the variance report say Assigned to, Lines and, for a filtered count, Filters; the count page shows the filter', () => {
    const pdf = webSrc('lib/pdf/cycle-count.tsx');
    expect(sheetEntry().whatChanged).toContain('the count sheet and the variance report now say "Assigned to:" (or Unassigned) and "Lines:", and for a count started from a filter, "Filters:"');
    expect(pdf).toContain('`Filters: ${cycle.filterLabel}`');
    expect(pdf).toContain('`Assigned to: ${');
    expect(pdf).toContain("'Unassigned'");
    expect(pdf).toContain('`Lines: ${COUNT_FMT.format(lineTotal)}`');
    expect(pdf).toContain("isVarianceReport ? 'variance_report' : 'count_sheet'");
    expect(countFilterLabel({ v: 1, kind: 'filter', warehouseId: 'w1', warehouseName: 'Warehouse A', types: 'books', below: 10 }, () => null)).toBe(
      'Warehouse A · Books only · Under 10 units at start',
    );
    expect(sheetEntry().whatChanged).toContain('"Warehouse A · Books only · Under 10 units at start". The count page shows the same filter under its title.');
    expect(webSrc('app/(dashboard)/dashboard/cycle-counts/[id]/page.tsx')).toContain('{scopeLabel}');
    expect(webSrc('app/(dashboard)/dashboard/cycle-counts/[id]/page.tsx')).toContain('? countFilterLabel(');
  });

  it('a count of more than 1,000 lines prints in numbered parts from one menu, every line in exactly one part', () => {
    expect(COUNT_SHEET_PART_SIZE).toBe(1000);
    expect(sheetEntry().whatChanged).toContain('A count of more than 1,000 lines prints in numbered parts of 1,000 lines');
    expect(sheetEntry().whatChanged).toContain('"Print part 2 of 3" and "Lines 1,001 to 2,000"');
    const r = countSheetPartRange(2, 2512)!;
    expect(`Print ${countSheetPartLabel(r.part, r.parts).toLowerCase()}`).toBe('Print part 2 of 3');
    expect(countSheetPartLinesLabel(r)).toBe('Lines 1,001 to 2,000');
    const button = webSrc('components/cycle-counts/count-sheet-print-button.tsx');
    expect(button).toContain('<span>Print {countSheetPartLabel(r.part, r.parts).toLowerCase()}</span>');
    expect(button).toContain('{countSheetPartLinesLabel(r)}');
    expect(button).toContain("const label = kind === 'count_sheet' ? 'Print count sheet' : 'Variance report PDF';");
    expect(sheetEntry().whatToDo).toBe('Open a count and choose Print count sheet. On a long count, print every part.');
    expect(sheetEntry().howItAffectsYou).toContain(`The menu says "${COUNT_SHEET_PRINT_TOGETHER_COPY}"`);
    expect(button).toContain('{COUNT_SHEET_PRINT_TOGETHER_COPY}');
    expect(sheetEntry().howItAffectsYou).toContain('A count of 1,000 lines or fewer keeps the one button.');
    expect(sheetEntry().howItAffectsYou).toContain('Every line is in exactly one part, in one fixed order');
    expect(webSrc('lib/pdf/cycle-count.tsx')).toContain('orderCountSheetLines(lines,');
    expect(sheetEntry().howItAffectsYou).toContain('and every page shows when it was made.');
    expect(webSrc('lib/pdf/cycle-count.tsx')).toContain('· {madeLabel}');
    expect(sheetEntry().whyItMatters).toContain('A count over 10,000 lines used to print only its first 10,000');
    expect(webSrc('lib/pdf/count-sheet-cap.ts')).toContain('Was 10,000 until F14-4');
    expect(webSrc('lib/pdf/count-sheet-cap.ts')).toContain('export const PDF_MAX_LINES = 1_000;');
    expect(sheetEntry().howItAffectsYou).toContain('The Lines figure and the number of parts count the lines you can see.');
    expect(webSrc('app/(dashboard)/dashboard/cycle-counts/[id]/page.tsx')).toContain('lineCount={summary.total}');
  });
});

describe('the phone entries: the words are pinned to the code', () => {
  const lib = () => mobileSrc('src/lib/count-filter.ts');
  const print = () => mobileSrc('src/lib/count-sheet-print.ts');
  const screen = () => mobileSrc('app/cycle-count/[id].tsx');
  const create = () => mobileSrc('app/cycle-count/new.tsx');

  it('say version 1.5.0 and later, and the update reaches older phones after the App Store update, as the other phone releases do', () => {
    expect(mobileSrc('app.config.ts')).toContain("export const STORE_VERSION = '1.5.0';");
    expect(phone_().summary).toContain('version 1.5.0 and later (people on an older version get it after updating from the App Store)');
    for (const e of phone_().entries) expect(e.whatChanged).toContain('In the iPhone app, version 1.5.0 and later,');
    expect(phone_().summary).toContain('The website already has both.');
  });

  it('New count has a switch with Selected items and Filter inventory, with the same choices as the website and the same preview line', () => {
    expect(phoneStart().whatChanged).toContain('New count has a switch with Selected items and Filter inventory.');
    expect(lib()).toContain("export const COUNT_MODE_SELECTION_LABEL = 'Selected items';");
    expect(lib()).toContain("export const COUNT_MODE_FILTER_LABEL = 'Filter inventory';");
    expect(create()).toContain('label={COUNT_MODE_SELECTION_LABEL}');
    expect(create()).toContain('label={COUNT_MODE_FILTER_LABEL}');
    expect(create()).toContain('<CountFilterForm filter={filter} />');
    expect(phoneStart().whatChanged).toContain('Items and books, Items only or Books only, and Any quantity or Less than a number of units (10 to start with)');
    expect(lib()).toContain("export const COUNT_FILTER_ANY_QUANTITY_LABEL = 'Any quantity';");
    expect(lib()).toContain("export const COUNT_FILTER_LESS_THAN_LABEL = 'Less than';");
    expect(lib()).toContain("export const COUNT_FILTER_UNITS_LABEL = 'units';");
    expect(mobileSrc('src/components/count-filter-form.tsx')).toContain("const TYPE_CHOICES: CountFilterTypes[] = ['both', 'items', 'books'];");
    expect(lib()).toContain('COUNT_FILTER_THRESHOLD_DEFAULT');
    expect(phoneStart().whatChanged).toContain('"18 records to count · 7 books and 11 items." and lists them 25 at a time with Show more');
    expect(lib()).toContain('countFilterMatchSentence(total, books, items, ctx.booksOffered)');
    expect(lib()).toContain("export const COUNT_FILTER_SHOW_MORE_LABEL = 'Show more';");
    expect(phoneStart().whatChanged).toContain('Start count then saves every matching record, not only the ones shown.');
    expect(lib()).toContain("scope: 'filter'");
  });

  it('after the start the phone opens the count and says what was saved, and Start count needs a connection', () => {
    expect(phoneStart().howItAffectsYou).toContain('the phone opens the count and says "Count CC-000123 started"');
    expect(lib()).toContain("title: reference ? `Count ${reference} started` : 'Count started'");
    expect(lib()).toContain('`${saved} · ${countFilterLabel(res.criteria, ctx.warehouseNameById)}.`');
    expect(lib()).toContain('const saved = `${records(res.lineCount)} saved`;');
    expect(mobileSrc('src/components/count-filter-form.tsx')).toContain('rememberFilterStartNotice(');
    expect(screen()).toContain('const notice = takeFilterStartNotice(id);');
    expect(phoneStart().howItAffectsYou).toContain('If stock changed between the preview and the start, it says so.');
    expect(lib()).toContain('The preview showed ${fmt.format(ctx.previewTotal)}. Stock changed before the count started,');
    expect(phoneStart().howItAffectsYou).toContain('Start count needs a connection.');
    expect(lib()).toContain("export const COUNT_FILTER_NEEDS_CONNECTION_COPY = 'Starting a count needs a connection.';");
    expect(phoneStart().howItAffectsYou).toContain('A record at exactly the number, archived items and items still waiting for their first delivery are left out.');
    expect(phoneStart().howItAffectsYou).toContain('The Books choices appear only where Books is turned on.');
    expect(mobileSrc('src/components/count-filter-form.tsx')).toContain("const booksOffered = modules.modules.has('books');");
    expect(phoneStart().whatToDo).toBe('To use it, open New count and tap Filter inventory. Selected items works as before.');
  });

  it('the count screen shows the filter, prints the sheet or the variance report through the share sheet, offers parts, and on Android says to print from the web', () => {
    expect(phonePrint().whatChanged).toContain('shows the filter under its title, for example "Warehouse A · Books only · Under 10 units at start"');
    expect(screen()).toContain('{countFilterLabel(criteria, warehouseNameById)}');
    expect(screen()).toContain('filter_criteria');
    expect(phonePrint().whatChanged).toContain('An open count has a Print count sheet button and a closed count a Variance report button.');
    expect(print()).toContain("action: 'Print count sheet',");
    expect(print()).toContain("action: 'Variance report',");
    expect(screen()).toContain('countSheetPrintLabels(isOpen)');
    expect(phonePrint().whatChanged).toContain('the iPhone share sheet with the same PDF the website prints');
    expect(print()).toContain('/api/v1/cycle-counts/${encodeURIComponent(countId)}/pdf');
    expect(screen()).toContain('exportAndShareReport({');
    expect(phonePrint().whatChanged).toContain('"Part 1 of 3 (lines 1 to 1,000)"');
    expect(print()).toContain('label: `${countSheetPartLabel(part, parts)} (${lines.charAt(0).toLowerCase()}${lines.slice(1)})`');
    expect(print()).toContain('if (parts <= 1) return [];');
    expect(phonePrint().howItAffectsYou).toContain('While the file is made the button row says "Preparing the count sheet…".');
    expect(print()).toContain("preparing: 'Preparing the count sheet…',");
    expect(screen()).toContain('{printLabels.preparing}');
    expect(phonePrint().howItAffectsYou).toContain(`under "${COUNT_SHEET_PRINT_TOGETHER_COPY}"`);
    expect(screen()).toContain('message: COUNT_SHEET_PRINT_TOGETHER_COPY,');
    expect(phonePrint().howItAffectsYou).toContain('The parts come from the lines this phone loaded for the count.');
    expect(screen()).toContain('countSheetPartChoices(lineTotal)');
    expect(phonePrint().howItAffectsYou).toContain('If the file cannot be made, an alert says why.');
    expect(print()).toContain("failedTitle: 'Could not print the count sheet',");
    expect(screen()).toContain('Alert.alert(printLabels.failedTitle, describeCountSheetPrintError(e));');
    expect(phonePrint().howItAffectsYou).toContain('On Android the screen says "Print this count from the web."');
    expect(print()).toContain("export const COUNT_SHEET_PRINT_ON_WEB_COPY = 'Print this count from the web.';");
    expect(screen()).toContain('{COUNT_SHEET_PRINT_ON_WEB_COPY}');
    expect(phonePrint().whatToDo).toBe('Open a count and tap Print count sheet. On a long count, print every part.');
  });
});

describe('both releases: plain words', () => {
  it('use no emojis, no real customer or site names, and never say "book" for a recorded quantity', () => {
    for (const r of [web_(), phone_()]) {
      const all = text(r);
      expect(all).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
      // Built from pieces so this file does not itself name them (customer-names-in-source guard).
      expect(all).not.toMatch(new RegExp(['\\bD', 'C-?4\\b|Fre', 'sno|C', 'VW'].join(''), 'i'));
      expect(all).not.toMatch(/\bbook(ed)?\b (quantity|on hand|count)|on the books|workspace/i);
    }
  });
});
