import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  audienceIncludes,
  MODULE_REGISTRY,
  PERMISSIONS,
  releaseRegistrySchema,
  type ModuleId,
  type ReleaseViewer,
} from '@stockpilot/core';
import { buildReleaseList, legacyAnnouncementsFor, visibleReleases } from './logic';
import { RELEASES } from './registry';
import { orgDayOf } from '../reports/org-day';
import { REPORT_MODULES } from '../reports/report-access';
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
 * Added by release-notes/tonight-1210c (2026-12-10): the What's New for N90 (#1053, Item cost history ranges and the Date column
 * follow the organization's time zone), B135 (#1048, one key per portal cart so a retried Place order places one order), N82
 * (#1046, the Cycle count assigned to me switch) and N75 (#1040, the Assign to help line; its phone half is quoted in the published
 * phone entry). Web only, published. Every sentence is pinned to the file that shows it.
 *
 * Judged not user visible, so no entry: #1045 (N80, the phone's role re-read, last-seen report and sign-in probe waits no longer
 * depend on the phone clock), #1047 (N81, made-up names in docs and tests), #1049 (N84, a count sheet part collapsed only when its
 * rows averaged over about 65 pt, which no real count reaches), #1051 (F11-3, a cache entry report to Sentry). #1054 (N83, phone Books) was not merged when this
 * was written.
 */
const ID = 'cost-history-days-portal-orders-and-count-alerts-2026-12';
const AT = '2026-12-10T08:24:00Z';
const PHONE_ID = 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12';
const PHONE_AT = '2026-12-10T10:05:00Z';
const phoneRead = { release_id: PHONE_ID, revision: 1, dismissed_at: null, opened_at: '2026-12-10T10:06:00Z', read_at: '2026-12-10T10:06:00Z' };
// Re-pinned by wn/whats-new-1210d (2026-12-10; was: only the phone release read): the PO import review release (N91) and the filtered counts phone release are published above the releases these tests read, so their reads come first.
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
const phoneFilteredRead = { release_id: 'phone-filtered-counts-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-10T11:03:00Z', read_at: '2026-12-10T11:03:00Z' };
const COST = 'item-cost-history-ranges-follow-the-organizations-time-zone';
const PORTAL = 'portal-place-order-again-finishes-the-same-order';
const SWITCH = 'cycle-count-assigned-to-me-switch';
const HELP = 'assign-to-help-line-says-the-assignee-may-have-turned-alerts-off';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;

const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const webSrc = (path: string) => source(`../../${path}`);
const root = (path: string) => source(`../../../../../${path}`);

const everything: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
const noModule: ReleaseViewer = { ...everything, enabledModules: [] };
const nothing: ReleaseViewer = { role: 'staff', permissions: [], enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[] };

// Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: this release at RELEASES[1], the release below it at RELEASES[2], the Liquid Glass placeholder at its own minute, and the release the newest notice with nothing read): the phone release is published at 2026-12-10T10:05:00Z, directly below the Liquid Glass placeholder, so every position below it moves down by one, the placeholder takes that minute, and this release is the newest notice once the phone release is read.
// Re-pinned by n97-n98-print-and-notice (2026-12-10): the draft release notice-print-and-label-sheet-pages-2026-12 is now RELEASES[1], so every literal RELEASES index and slice from 1 up is one higher, and the draft lists take its id.
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the cost history, portal order and count alerts release: order, status and date', () => {
  it('is published once, at revision 1, below the Liquid Glass draft and the phone release and above the printed PDF dates release, with four entries, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[1]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: RELEASES[2]): the Grid one-column phone release is published at index 1, directly below the Liquid Glass placeholder, so the PO import review release is at 2, the phone release at 3, the filtered counts phone release at 4 and the releases from index 5 are where they were.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    expect(RELEASES[48]?.id).toBe(PHONE_ID);
    expect(RELEASES[50]?.id).toBe(ID);
    expect(RELEASES[51]?.id).toBe('printed-pdf-dates-and-count-sheet-parts-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().audience).toBeUndefined();
    expect(release().entries.map((e) => e.id)).toEqual([COST, PORTAL, SWITCH, HELP]);
    expect(release().entries.length).toBeLessThanOrEqual(12);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('is dated on a whole minute in the past, after the release below it, and the Liquid Glass placeholder takes the same minute', () => {
    expect(release().publishedAt).toBe(AT);
    expect(Date.parse(AT) % 60_000).toBe(0);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[3]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[51]!.publishedAt));
    // #1053, the last of the four to merge, merged 982655463 at 2026-12-10T08:21:02Z, and its production deployment completed at
    // 08:22:09Z, before this minute.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse('2026-12-10T08:22:09Z'));
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: toBe(PHONE_AT), '2026-12-10T10:05:00Z'): the PO import review release is published at 2026-12-10T11:02:00Z, so the placeholder takes that minute.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[1]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: RELEASES[2]): the Grid one-column phone release is published at index 1, directly below the Liquid Glass placeholder, so the PO import review release is at 2, the phone release at 3, the filtered counts phone release at 4 and the releases from index 5 are where they were.
    expect(RELEASES[48]!.publishedAt).toBe(PHONE_AT);
  });

  it('is the newest notice for an owner, and whoever an entry does not reach is not offered it', () => {
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: the PO import review release as the newest notice): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is the newest notice.
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe('phone-count-done-and-scan-way-back-2026-12');
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is read, seen or listed with the newer releases.
    expect(buildReleaseList(RELEASES, everything, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneRead, phoneFilteredRead], null).latestUnread?.id).toBe(ID);
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: legacyAnnouncementsFor(RELEASES, everything, {})): an old phone lists at most three unread releases, newest first, and the PO import review release, the phone release and the filtered counts phone release now come before this one, so they are marked as seen.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is read, seen or listed with the newer releases.
    expect(legacyAnnouncementsFor(RELEASES, everything, { 'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true, 'phone-grid-one-column-at-the-largest-text-sizes-2026-12': true, 'po-import-long-descriptions-2026-12': true, [PHONE_ID]: true, 'phone-filtered-counts-2026-12': true }).map((a) => a.id)).toContain(ID);
    const ids = (v: ReleaseViewer) => visibleReleases(RELEASES, v).find((r) => r.id === ID)?.entries.map((e) => e.id) ?? [];
    expect(ids(everything)).toEqual([COST, PORTAL, SWITCH, HELP]);
    expect(ids(noModule)).toEqual([]);
    expect(ids(nothing)).toEqual([]);
  });
});

describe('who is told', () => {
  it('Item cost history: reports:read and the modules the report reads, as the report gate asks', () => {
    const service = webSrc('server/services/reports.ts');
    expect(service).toContain("assertPermission(this.ctx, 'reports:read');");
    expect(service).toContain('for (const moduleId of reportModules(report)) assertModuleEnabled(this.ctx, moduleId);');
    expect(service).toContain("this.gate('item-cost-history');");
    expect(REPORT_MODULES['item-cost-history']).toEqual(['purchase_orders']);
    expect(PERMISSIONS).toContain('reports:read');
    expect(entry(COST).audience).toEqual({ anyPermission: ['reports:read'], modules: ['purchase_orders'] });
    expect(audienceIncludes(entry(COST).audience, { role: 'viewer', permissions: ['reports:read'], enabledModules: [] })).toBe(false);
    expect(audienceIncludes(entry(COST).audience, { role: 'viewer', permissions: ['reports:read'], enabledModules: ['purchase_orders'] })).toBe(true);
    expect(audienceIncludes(entry(COST).audience, { role: 'viewer', permissions: [], enabledModules: ['purchase_orders'] })).toBe(false);
  });

  it('the portal order: whoever manages portal customers with the B2B portal on, since the portal\'s own people do not read What\'s New', () => {
    expect(entry(PORTAL).audience).toEqual({ anyPermission: ['customers:manage'], modules: ['b2b_portal'] });
    expect(PERMISSIONS).toContain('customers:manage');
    expect(Object.keys(MODULE_REGISTRY)).toContain('b2b_portal');
    expect(audienceIncludes(entry(PORTAL).audience, { role: 'manager', permissions: ['customers:manage'], enabledModules: [] })).toBe(false);
    expect(audienceIncludes(entry(PORTAL).audience, { role: 'manager', permissions: ['customers:manage'], enabledModules: ['b2b_portal'] })).toBe(true);
  });

  it('the switch: a member a count can be assigned to (stock:adjust, as the assignment rule asks) with Cycle counts on, and the page it links to exists', () => {
    expect(root('supabase/migrations/0524_count_assignee_and_named_member_rules.sql')).toContain("return 'no_stock_adjust';");
    expect(entry(SWITCH).audience).toEqual({ roles: ['owner', 'admin', 'manager', 'staff'], anyPermission: ['stock:adjust'], modules: ['cycle_counts'] });
    // REVIEW-1056: a viewer given stock:adjust by an override still cannot be assigned a count (0524), so is not told.
    expect(audienceIncludes(entry(SWITCH).audience, { role: 'viewer', permissions: ['stock:adjust'], enabledModules: ['cycle_counts'] })).toBe(false);
    expect(entry(SWITCH).link).toEqual({ href: '/dashboard/settings/notifications', label: 'Open notification settings' });
    expect(webSrc('app/(dashboard)/dashboard/settings/notifications/page.tsx')).toContain('<NotificationPreferencesForm initial={prefs} />');
    expect(audienceIncludes(entry(SWITCH).audience, { role: 'staff', permissions: ['stock:adjust'], enabledModules: [] })).toBe(false);
  });

  it('the help line: the screens that start a count, which need cycle_counts:assign at manager or above with Cycle counts on', () => {
    expect(entry(HELP).audience).toEqual({ roles: ['owner', 'admin', 'manager'], anyPermission: ['cycle_counts:assign'], modules: ['cycle_counts'] });
    expect(webSrc('app/(dashboard)/dashboard/cycle-counts/new/page.tsx')).toContain("const canAssign = can(ctx, 'cycle_counts:assign');");
    expect(webSrc('server/actions/exceptions.ts')).toContain("if (!can(ctx, 'cycle_counts:assign')) {");
    expect(audienceIncludes(entry(HELP).audience, { role: 'staff', permissions: ['cycle_counts:assign'], enabledModules: ['cycle_counts'] })).toBe(false);
  });
});

describe('the words are pinned to the code', () => {
  it('Item cost history: the range days and the Date column are days in the organization\'s time zone, on the page, the CSV, the Excel file and the PDF', () => {
    const service = webSrc('server/services/reports.ts');
    expect(service).toContain('const dayOf = (iso: string): string => orgDayOf(iso, zone);');
    expect(service).toContain('const day = dayOf(point.date ?? \'\');');
    expect(service).toContain('if (sinceDay && day < sinceDay) return;');
    expect(service).toContain('if (untilDay && day > untilDay) return;');
    expect(service).toContain("orgTimeZoneFor(this.ctx, 'reports.item_cost_history.org_timezone')");
    expect(webSrc('app/(dashboard)/dashboard/reports/item-cost-history/page.tsx')).toContain('{orgDayOf(p.date, data.timeZone)}');
    expect(webSrc('app/api/reports/[slug]/csv/route.ts')).toContain('Date: orgDayOf(p.date, data.timeZone),');
    expect(webSrc('app/api/reports/item-cost-history/xlsx/route.ts')).toContain('Date: orgDayOf(p.date, data.timeZone),');
    const pdf = webSrc('app/api/reports/[slug]/pdf/route.tsx');
    expect(pdf).toContain('await reportsSvc.itemCostHistoryReport(itemId, { since, until });');
    expect(pdf).toContain('date: formatDateForPdf(new Date(p.date), orgTimeZone),');
    // The example: 8 pm on December 9 in New York is December 10 in UTC, and counts as December 9.
    expect(orgDayOf('2026-12-10T01:00:00Z', 'America/New_York')).toBe('2026-12-09');
    // An organization set to UTC sees no change.
    expect(orgDayOf('2026-12-10T01:00:00Z', 'UTC')).toBe('2026-12-10');
    expect(webSrc('app/(dashboard)/dashboard/reports/item-cost-history/page.tsx')).toContain('From');
    expect(webSrc('app/(dashboard)/dashboard/reports/item-cost-history/page.tsx')).toContain('name="until"');
    expect(webSrc('app/(dashboard)/dashboard/settings/organization/page.tsx')).toContain('title="Timezone"');
    expect(webSrc('app/(dashboard)/dashboard/settings/organization/page.tsx')).toContain('title="Organization"');
    const e = entry(COST);
    expect(e.title).toBe('Item cost history ranges follow your organization\'s time zone');
    expect(e.whatChanged).toContain('A receipt at 8 pm on December 9 in New York is now included when the range ends on December 9, and shows as December 9.');
    expect(e.howItAffectsYou).toContain('An organization set to UTC sees no change.');
    expect(e.howItAffectsYou).toContain('Settings, Organization, Timezone');
    expect(e.category).toBe('fixed');
    expect(e.area).toBe('Reports');
  });

  it('the portal order: the sentence, Reload, one key per cart, a new key for a changed cart, and the cart given back on a refusal', () => {
    const shop = webSrc('components/portal/portal-shop.tsx');
    expect(shop).toContain(
      '"We couldn\'t confirm your order went through. Press Place order again to finish it. It won\'t be placed twice.";',
    );
    expect(shop).toContain("const CHECK_ORDERS_FIRST_MESSAGE = 'Check your orders before placing it again.';");
    expect(shop).toContain('res = await submitPortalOrderAction({ ...sending.body, idempotencyKey: sending.key });');
    expect(shop).toContain('sending && sending.fingerprint === fingerprint');
    expect(shop).toContain('{ key: mintOrderSubmissionKey(), fingerprint, body };');
    expect(shop).toContain('readOnly={unconfirmed}');
    expect(shop).toContain('onClick={() => window.location.reload()}');
    expect(shop).toContain('<RotateCcw className="h-3.5 w-3.5" aria-hidden /> Reload');
    // A placed order clears the key, the cart and the note: the next cart is a new order.
    expect(shop).toContain('pending.current = null;');
    expect(shop).toContain('setCart({});');
    // A definite refusal frees the cart and shows the server's words, with the check sentence after an unknown send.
    expect(shop).toContain('setUnconfirmed(false);');
    expect(shop).toContain('`${res.error.message} ${CHECK_ORDERS_FIRST_MESSAGE}`');
    expect(webSrc('server/services/portal.ts')).toContain("refused('validation_error', 'One of the items is no longer available to order.')");
    expect(webSrc('server/services/portal.ts')).toContain('place_portal_order_request');
    // The entry it follows told the old behaviour (Place order off until a reload), as published.
    const old = RELEASES.find((r) => r.id === 'module-check-try-again-2026-11')
      ?? RELEASES.find((r) => r.entries.some((x) => x.id === 'portal-place-order-not-confirmed'))!;
    expect(old.entries.find((x) => x.id === 'portal-place-order-not-confirmed')!.whatChanged).toContain('keeps Place order off until then');
    const e = entry(PORTAL);
    expect(e.whatChanged).toContain('"We couldn\'t confirm your order went through. Press Place order again to finish it. It won\'t be placed twice."');
    expect(e.whatChanged).toContain('Reload is still offered');
    expect(e.whyItMatters).toContain('the shop kept Place order off until a reload');
    expect(e.howItAffectsYou).toContain('the message ends "Check your orders before placing it again."');
    expect(e.howItAffectsYou).toContain('A page that is reloaded or opened fresh has an empty cart');
    expect(e.category).toBe('fixed');
  });

  it('the switch: the label and the hint, under In-app and push notifications, on for everyone, saved to the account, and the alert and its push are made by the same row', () => {
    const form = webSrc('components/settings/notification-preferences-form.tsx');
    expect(form).toContain("key: 'push_cycle_count',");
    expect(form).toContain("label: 'Cycle count assigned to me',");
    expect(form).toContain("hint: 'In-app and push alert when a cycle count is assigned to you. Turn off to stop these alerts.',");
    expect(form).toContain('title="In-app and push notifications"');
    expect(webSrc('lib/notification-prefs.ts')).toContain("'push_cycle_count',");
    // On for everyone: a missing row or column reads as on, and the column defaults to true.
    expect(webSrc('server/actions/notification-preferences.ts')).toContain('NOTIFICATION_PREF_KEYS.map((k) => [k, row[k] ?? true]),');
    expect(root('supabase/migrations/0042_notify_writers_cycle_count_bundle.sql')).toContain('push_cycle_count    boolean not null default true');
    // The assignment makes no notification for a member who turned it off, and a push is sent for every notification made.
    const trigger = root('supabase/migrations/0358_cycle_count_numbers.sql');
    expect(trigger).toContain('where user_id = new_assignee and push_cycle_count = true');
    expect(root('supabase/migrations/0028_push_dispatch.sql')).toContain('after insert on public.notifications');
    expect(webSrc('server/actions/notification-preferences.ts')).toContain('writeNotificationPrefs(supabase, ctx.userId, patch)');
    const e = entry(SWITCH);
    expect(e.whatChanged).toContain('"In-app and push alert when a cycle count is assigned to you. Turn off to stop these alerts."');
    expect(e.whatChanged).toContain('Settings, Notifications');
    expect(e.howItAffectsYou).toContain('The switch is on for everyone, as before.');
    expect(e.howItAffectsYou).toContain('neither the in-app alert nor the push alert');
    expect(e.category).toBe('new');
  });

  it('the help line: the new sentence on Selected items, Filter inventory and the Recount dialog, and the old one is gone', () => {
    const now = 'The assignee is notified to start the count, unless they turned off cycle count notifications.';
    expect(webSrc('components/cycle-counts/count-assignee-select.tsx')).toContain(now);
    expect(webSrc('components/exceptions/recount-dialog.tsx')).toContain(now);
    for (const file of ['components/cycle-counts/count-assignee-select.tsx', 'components/exceptions/recount-dialog.tsx']) {
      expect(webSrc(file)).not.toContain('The assignee gets a notification to start the count.');
    }
    expect(webSrc('components/cycle-counts/count-assignee-select.tsx')).toContain('Assign to');
    expect(webSrc('components/exceptions/recount-dialog.tsx')).toContain('Assign to');
    expect(webSrc('components/cycle-counts/selection-confirm.tsx')).toContain('<CountAssigneeField value={assignee} onValueChange={setAssignee} members={members} />');
    expect(webSrc('components/cycle-counts/filtered-count-form.tsx')).toContain('<CountAssigneeField value={assignee} onValueChange={setAssignee} members={members} />');
    const e = entry(HELP);
    expect(e.whatChanged).toContain(`"${now}"`);
    // REVIEW-1056: the same dialog opens from an exception, Count this item and a location's recount.
    expect(e.whatChanged).toContain('in the Recount dialog wherever it opens');
    for (const file of ['components/exceptions/count-this-item-button.tsx', 'components/locations/location-recount-button.tsx']) {
      expect(webSrc(file)).toContain('<RecountDialog');
    }
    expect(e.whyItMatters).toContain('"The assignee gets a notification to start the count."');
    expect(e.howItAffectsYou).toContain('Settings, Notifications, with the Cycle count assigned to me switch');
    // The published phone entry quotes the same sentence for New count; phones show it once a phone update carrying #1040 goes out.
    const draft = RELEASES.find((r) => r.id === 'phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12')!;
    expect(draft.entries.find((x) => x.id === 'phone-new-count-counter-and-large-text')!.whatChanged).toContain(`"${now}"`);
  });
});

describe('the wording rules', () => {
  const banned = /\bbook(ed)? (on hand|quantity)|\bbook quantity|workspace|[\u{1F300}-\u{1FAFF}]|iPhone|phone app/u;
  it('no emoji, no "workspace", never "book" for a recorded quantity, and nothing about the phone', () => {
    const all = [release().title, release().summary, ...release().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo])].join(' ');
    expect(all).not.toMatch(banned);
    expect(all).not.toMatch(/!/);
    for (const e of release().entries) {
      for (const field of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) expect(field.trim().length).toBeGreaterThan(0);
    }
  });
});
