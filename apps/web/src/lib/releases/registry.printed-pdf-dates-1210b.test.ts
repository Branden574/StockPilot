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
 * Added by release-notes/tonight-1210b (2026-12-10): the What's New for N73 (#1038, the date in the header of printed PDFs
 * uses the organization's time zone) and N72b (#1043, the other parts of a long count sheet take no more of the export
 * limit). Web only, published. Every sentence is pinned to the file that shows it.
 *
 * Re-pinned by fix/n88-report-pdf-dates (N88, 2026-12-10): the Inventory valuation and Reorder forecast "as of" lines and the report PDFs' row dates are no longer Pacific; the entry says they use the organization's time zone and the route is pinned to pass it.
 * Re-pinned by release-notes/tonight-1210b (2026-12-10; was: two entries, the dates in one entry for six permissions and no module): REVIEW-1050 found three of the six printing paths also check a module, so the dates are four entries, each with its own permission and module, the "report table" words are "report PDF", the Inventory valuation and Reorder forecast "as of" lines are said to be still Pacific (N88), and the parts entry says what happens when a part is opened early and that the count sheet and variance report share one part.
 */
const ID = 'printed-pdf-dates-and-count-sheet-parts-2026-12';
const AT = '2026-12-10T06:28:00Z';
const PO = 'printed-purchase-order-dates-use-the-organizations-time-zone';
const SHEET = 'printed-count-sheet-date-uses-the-organizations-time-zone';
const REPORTS = 'printed-report-and-inventory-pdf-dates-use-the-organizations-time-zone';
const ORDERS = 'printed-orders-export-date-uses-the-organizations-time-zone';
const DATES_IDS_ORDERS = ORDERS;
const PARTS = 'count-sheet-parts-take-one-export-per-count';
const NEWER_ID = 'cost-history-days-portal-orders-and-count-alerts-2026-12';
const NEWER_AT = '2026-12-10T08:24:00Z';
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
const newerRead = { release_id: NEWER_ID, revision: 1, dismissed_at: null, opened_at: '2026-12-10T08:25:00Z', read_at: '2026-12-10T08:25:00Z' };
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;

const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const webSrc = (path: string) => source(`../../${path}`);

const everything: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
const noModule: ReleaseViewer = { ...everything, enabledModules: [] };
const nothing: ReleaseViewer = { role: 'staff', permissions: [], enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[] };

// Re-pinned by release-notes/tonight-1210c (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the cost history, portal order and count alerts release, and, where pinned, the Liquid Glass placeholder minute 2026-12-10T06:28:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
// Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: this release at RELEASES[2], the release below it at RELEASES[3], the Liquid Glass placeholder at its own minute, and the release the newest notice with nothing read): the phone release is published at 2026-12-10T10:05:00Z, directly below the Liquid Glass placeholder, so every position below it moves down by one, the placeholder takes that minute, and this release is the newest notice once the phone release is read.
// Re-pinned by n97-n98-print-and-notice (2026-12-10): the draft release notice-print-and-label-sheet-pages-2026-12 is now RELEASES[1], so every literal RELEASES index and slice from 1 up is one higher, and the draft lists take its id.
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the printed PDF dates and count sheet parts release: order, status and date', () => {
  it('is published once, at revision 1, below the Liquid Glass draft, the phone release and the cost history release and above the Edit item, Receive items release, with five entries, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[1]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: RELEASES[2]): the Grid one-column phone release is published at index 1, directly below the Liquid Glass placeholder, so the PO import review release is at 2, the phone release at 3, the filtered counts phone release at 4 and the releases from index 5 are where they were.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    expect(RELEASES[48]?.id).toBe(PHONE_ID);
    expect(RELEASES[50]?.id).toBe(NEWER_ID);
    expect(RELEASES[51]?.id).toBe(ID);
    expect(RELEASES[52]?.id).toBe('size-receive-headings-link-removal-and-count-sheet-speed-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().audience).toBeUndefined();
    expect(release().entries.map((e) => e.id)).toEqual([PO, SHEET, REPORTS, ORDERS, PARTS]);
    expect(release().entries.length).toBeLessThanOrEqual(12);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('is dated on a whole minute in the past, after the release below it, and the Liquid Glass placeholder takes the same minute', () => {
    expect(release().publishedAt).toBe(AT);
    expect(Date.parse(AT) % 60_000).toBe(0);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[4]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[52]!.publishedAt));
    // #1043, the later of the two pull requests, merged 7ea565e12 well before this minute.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: toBe(PHONE_AT), '2026-12-10T10:05:00Z'): the PO import review release is published at 2026-12-10T11:02:00Z, so the placeholder takes that minute.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[1]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: RELEASES[2]): the Grid one-column phone release is published at index 1, directly below the Liquid Glass placeholder, so the PO import review release is at 2, the phone release at 3, the filtered counts phone release at 4 and the releases from index 5 are where they were.
    expect(RELEASES[48]!.publishedAt).toBe(PHONE_AT);
    expect(RELEASES[50]!.publishedAt).toBe(NEWER_AT);
  });

  it('is the newest notice for an owner once the newer cost history release is read, and whoever it does not reach is not offered it', () => {
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so a reader reads it first too.
    expect(buildReleaseList(RELEASES, everything, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneRead, phoneFilteredRead, newerRead], null).latestUnread?.id).toBe(ID);
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: legacyAnnouncementsFor(RELEASES, everything, {})): an old phone lists at most three unread releases, newest first, and the PO import review release, the phone release and the filtered counts phone release now come before this one, so they are marked as seen.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is read, seen or listed with the newer releases.
    expect(legacyAnnouncementsFor(RELEASES, everything, { 'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true, 'phone-grid-one-column-at-the-largest-text-sizes-2026-12': true, 'po-import-long-descriptions-2026-12': true, [PHONE_ID]: true, 'phone-filtered-counts-2026-12': true }).map((a) => a.id)).toContain(ID);
    const ids = (v: ReleaseViewer) => visibleReleases(RELEASES, v).find((r) => r.id === ID)?.entries.map((e) => e.id) ?? [];
    expect(ids(everything)).toEqual([PO, SHEET, REPORTS, ORDERS, PARTS]);
    // With no module on, only the entry with no module gate is told.
    expect(ids(noModule)).toEqual([REPORTS]);
    expect(ids(nothing)).toEqual([]);
  });
});

describe('who is told', () => {
  it('each dates entry names the permission its route checks and the module its service checks', () => {
    // Purchase order PDF: the route and PurchaseOrdersService.get.
    expect(webSrc('app/api/purchase-orders/[id]/pdf/route.tsx')).toContain("can(ctx, 'purchase_orders:read')");
    expect(webSrc('server/services/purchase-orders.ts')).toContain("'purchase_orders'");
    // Count sheet and variance report: the route and CycleCountsService.get.
    expect(webSrc('app/api/cycle-counts/[id]/pdf/route.tsx')).toContain("can(ctx, 'cycle_counts:read') ? 'cycle_counts:read' : 'stock:adjust'");
    expect(webSrc('server/services/cycle-counts.ts')).toContain("'cycle_counts'");
    // Orders export: the route and OrderRequestsService.exportRows.
    expect(webSrc('app/api/orders/export.pdf/route.tsx')).toContain("can(ctx, 'orders:approve')");
    expect(webSrc('server/services/order-requests.ts')).toContain("'orders'");
    // Inventory snapshot, report PDFs and inventory export: a permission each, no module.
    expect(webSrc('app/api/reports/inventory-snapshot/pdf/route.tsx')).toContain("assertPermission(ctx, 'reports:export')");
    expect(webSrc('app/api/reports/[slug]/pdf/route.tsx')).toContain("assertPermission(ctx, 'reports:export')");
    expect(webSrc('app/api/inventory/export/route.tsx')).toContain("can(ctx, 'items:export')");
    for (const permission of ['purchase_orders:read', 'cycle_counts:read', 'stock:adjust', 'reports:export', 'items:export', 'orders:approve']) {
      expect(PERMISSIONS).toContain(permission);
    }
    for (const moduleId of ['purchase_orders', 'cycle_counts', 'orders']) expect(Object.keys(MODULE_REGISTRY)).toContain(moduleId);
    expect(entry(PO).audience).toEqual({ anyPermission: ['purchase_orders:read'], modules: ['purchase_orders'] });
    expect(entry(SHEET).audience).toEqual({ anyPermission: ['cycle_counts:read', 'stock:adjust'], modules: ['cycle_counts'] });
    expect(entry(REPORTS).audience).toEqual({ anyPermission: ['reports:export', 'items:export'] });
    expect(entry(ORDERS).audience).toEqual({ anyPermission: ['orders:approve'], modules: ['orders'] });
    // A viewer with only purchase_orders:read in an organization with Purchase orders off is not told the purchase order entry.
    const viewerNoPo: ReleaseViewer = { role: 'viewer', permissions: ['purchase_orders:read'], enabledModules: [] };
    expect(audienceIncludes(entry(PO).audience, viewerNoPo)).toBe(false);
    expect(audienceIncludes(entry(PO).audience, { ...viewerNoPo, enabledModules: ['purchase_orders'] })).toBe(true);
    expect(audienceIncludes(entry(SHEET).audience, { role: 'staff', permissions: ['stock:adjust'], enabledModules: [] })).toBe(false);
    expect(audienceIncludes(entry(ORDERS).audience, { role: 'manager', permissions: ['orders:approve'], enabledModules: [] })).toBe(false);
    expect(audienceIncludes(entry(REPORTS).audience, { role: 'staff', permissions: ['items:export'], enabledModules: [] })).toBe(true);
    expect(audienceIncludes(entry(REPORTS).audience, nothing)).toBe(false);
  });

  it('the parts entry: whoever can open a count (read or adjust) with Cycle counts on, as the count sheet route checks', () => {
    expect(entry(PARTS).audience).toEqual({ anyPermission: ['cycle_counts:read', 'stock:adjust'], modules: ['cycle_counts'] });
    expect(webSrc('app/api/cycle-counts/[id]/pdf/route.tsx')).toContain("can(ctx, 'cycle_counts:read') ? 'cycle_counts:read' : 'stock:adjust'");
    expect(audienceIncludes(entry(PARTS).audience, noModule)).toBe(false);
  });
});

describe('the words are pinned to the code', () => {
  it('the dates: the header prints in the organization\'s time zone, and so do the PO "Created", the receipts and the snapshot "as of"', () => {
    const branding = webSrc('lib/pdf/branding.tsx');
    expect(branding).toContain('const dateLabel = formatDateForPdf(documentDate ?? new Date(), timeZone);');
    expect(branding).toContain('  timeZone: string;');
    const po = webSrc('lib/pdf/po.tsx');
    expect(po).toContain('subtitle={po.createdAt ? `Created ${formatDateForPdf(po.createdAt, timeZone)}` : undefined}');
    expect(po).toContain('{formatDateForPdf(r.receivedAt, timeZone)}');
    expect(po).toContain("<Text>{formatDateForPdf(po.expectedAt, 'UTC')}</Text>");
    const snapshot = webSrc('lib/pdf/inventory-snapshot.tsx');
    expect(snapshot).toContain('const generated = formatDateForPdf(asOf, timeZone);');
    expect(snapshot).toContain('`${org.name} · as of ${generated}`');
    expect(webSrc('app/api/reports/inventory-snapshot/pdf/route.tsx')).toContain('const stamp = asOf.slice(0, 10);');
    expect(webSrc('lib/pdf/cycle-count.tsx')).toContain('const madeLabel = `Made ${formatDateTimeForPdf(generatedAt, cycle.timeZone)}`;');
    for (const file of ['lib/pdf/po.tsx', 'lib/pdf/cycle-count.tsx', 'lib/pdf/inventory-snapshot.tsx', 'lib/pdf/inventory-export-pdf.tsx', 'lib/pdf/orders-export-pdf.tsx', 'lib/pdf/report-table.tsx']) {
      expect(webSrc(file)).toContain('timeZone={');
    }
    for (const file of ['server/lib/purchase-order-pdf.tsx', 'app/api/cycle-counts/[id]/pdf/route.tsx', 'app/api/reports/inventory-snapshot/pdf/route.tsx', 'app/api/inventory/export/route.tsx', 'app/api/orders/export.pdf/route.tsx', 'app/api/reports/[slug]/pdf/route.tsx']) {
      expect(webSrc(file)).toContain('resolveOrgTimezone(');
      expect(webSrc(file)).toContain('timezone');
    }
    // N88: the Inventory valuation and Reorder forecast "as of" lines and the report PDFs' row dates use the organization's zone too.
    const reportRoute = webSrc('app/api/reports/[slug]/pdf/route.tsx');
    expect(reportRoute).toContain('as of ${formatDateForPdf(new Date(), orgTimeZone)}');
    expect(reportRoute).not.toMatch(/formatDateForPdf\(new Date\([\w.]*\)\)/);
    const po_ = entry(PO);
    expect(po_.whatChanged).toContain('the "Created" date and each receipt date');
    expect(po_.howItAffectsYou).toContain('The expected delivery date is a calendar date and is not moved.');
    const sheet = entry(SHEET);
    expect(sheet.whyItMatters).toContain('"Made" date in the footer');
    const rep = entry(REPORTS);
    expect(rep.whatChanged).toContain('Inventory snapshot (the PDF button at the top of Reports)');
    expect(rep.whatChanged).toContain('"as of" date on the Inventory snapshot');
    expect(rep.howItAffectsYou).toContain('On the report PDFs, the "as of" line under the title (Inventory valuation and Reorder forecast) and the dates in the rows are in your organization\'s time zone too.');
    expect(rep.howItAffectsYou).toContain('The date in the file name of these PDFs still comes from UTC.');
    expect(webSrc('app/(dashboard)/dashboard/reports/page.tsx')).toContain('<PdfDownloadDropdown baseUrl="/api/reports/inventory-snapshot/pdf" />');
    for (const e of release().entries.slice(0, 4)) {
      expect(e.howItAffectsYou).toContain('Settings, Organization, Timezone');
      expect(e.whatToDo).toContain('ask an owner or admin');
    }
    expect(entry(DATES_IDS_ORDERS).whatChanged).toContain('(Export, then PDF (print), on Orders)');
    expect(webSrc('app/(dashboard)/dashboard/settings/organization/page.tsx')).toContain('title="Timezone"');
    expect(webSrc('app/(dashboard)/dashboard/settings/organization/page.tsx')).toContain('title="Organization"');
    expect(release().summary).toContain('orders export or report PDF now uses');
    expect(release().summary).not.toMatch(/report table/);
  });

  it('the parts: a count over 1,000 lines prints in parts, the paid record is written after the count is read, each other part is free once for an hour, within a 40 an hour limit', () => {
    const limit = webSrc('lib/export-rate-limit.ts');
    expect(limit).toContain("const rl = await checkRateLimit(`export:${userId}`, 40, 60 * 60 * 1000, 'closed');");
    expect(limit).toContain('const COUNT_SHEET_PAID_WINDOW_MS = 60 * 60 * 1000;');
    expect(limit).toContain('if (!(parts > 1)) return;');
    expect(limit).toContain('// Each part once an hour: the same part again is charged.');
    expect(limit).toContain('if (!(part >= 1 && part <= Number(row.count))) return false;');
    // One key per part number, with no document type, so a count sheet part and the variance report part are the same part.
    expect(limit).toContain('`export-count-sheet-part:${organizationId}:${userId}:${countId.toLowerCase()}:${part}`');
    const route = webSrc('app/api/cycle-counts/[id]/pdf/route.tsx');
    expect(route).toContain('countSheetPartAlreadyPaid(');
    expect(route).toContain('await noteCountSheetPrinted(ctx.userId, ctx.organizationId, id, part.part, part.parts);');
    // The record is written after the count was read.
    expect(route.indexOf('await noteCountSheetPrinted(')).toBeGreaterThan(route.indexOf('countSheetPart(ordered, partNumber)'));
    const button = webSrc('components/cycle-counts/count-sheet-print-button.tsx');
    expect(button).toContain("const label = kind === 'count_sheet' ? 'Print count sheet' : 'Variance report PDF';");
    expect(button).toContain('if (parts <= 1) {');
    const e = entry(PARTS);
    expect(e.whatChanged).toContain('A count of more than 1,000 lines prints in numbered parts.');
    expect(e.whatChanged).toContain('Once that part has opened, each other part of the same count takes none for the next hour.');
    expect(e.whatChanged).toContain('This is the same for a count sheet and for a variance report.');
    expect(e.whyItMatters).toContain('a count of 41 parts or more could not be printed in one hour');
    expect(e.howItAffectsYou).toContain('So does a part you open before the first one has opened.');
    expect(e.howItAffectsYou).toContain('Part 2 of the count sheet and part 2 of the variance report of one count are the same part.');
    expect(e.howItAffectsYou).toContain('The limit is still 40 exports an hour');
  });
});

describe('the wording rules', () => {
  const banned = /\bbook(ed)? (on hand|quantity)|\bbook quantity|workspace|[\u{1F300}-\u{1FAFF}]|iPhone|phone app/u;
  it('no emoji, no "workspace", never "book" for a recorded quantity, and nothing about the phone', () => {
    const all = [release().title, release().summary, ...release().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo])].join(' ');
    expect(all).not.toMatch(banned);
    for (const e of release().entries) {
      for (const field of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) expect(field.trim().length).toBeGreaterThan(0);
    }
  });
});
