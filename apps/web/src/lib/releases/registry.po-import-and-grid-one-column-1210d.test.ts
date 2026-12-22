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
import { buildReleaseList, legacyAnnouncementsFor, registryFingerprint, visibleReleases } from './logic';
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
 * Added by wn/whats-new-1210d (2026-12-10):
 *
 * - WEB release `po-import-long-descriptions-2026-12`, PUBLISHED at 2026-12-10T11:02:00Z, the whole minute after the production
 *   deployment of #1059 (N91, merged 7960348e7 at 10:59:56Z) was live (11:01:45Z). Its sentences are pinned to
 *   components/po-imports/po-import-detail.tsx on main.
 * - PHONE release `phone-grid-one-column-at-the-largest-text-sizes-2026-12`, a DRAFT until the phone update that carries #1060
 *   (N93, merged acf0934e6 at 2026-12-10T11:15:07Z). Its sentences are pinned to apps/mobile on main.
 *   When the phone update is published: status 'published', publishedAt the whole minute after the update, the placeholder to the
 *   same minute, and the tests below that say "draft" edited, not loosened.
 *
 * Re-pinned by wn/phone-n93-published (2026-12-10): the phone release is PUBLISHED at 2026-12-10T17:32:00Z, the whole minute after
 * its update was created (update id 01a26102-c336-7297-8ebb-d3a14a6c45b2, group 9ff8832d-a371-471d-9bf4-961534db11d2, runtime 1.5.0,
 * built from 79e3f0adc, which has #1060 and its follow-up #1062, created 2026-12-10T17:31:40.726Z). It is now RELEASES[2], directly
 * below the Liquid Glass placeholder, which holds the same minute; the PO import release is RELEASES[3]. The draft-only tests below
 * are turned round at full strength (offered to the readers its entry reaches, in the fingerprint, in old phone announcements).
 */
const WEB_ID = 'po-import-long-descriptions-2026-12';
const WEB_ENTRY = 'po-import-long-description-keeps-internal-item-on-screen';
const PHONE_ID = 'phone-grid-one-column-at-the-largest-text-sizes-2026-12';
const PHONE_ENTRY = 'phone-grid-one-card-per-row-at-the-largest-text-sizes';
const WEB_AT = '2026-12-10T11:02:00Z';
const PHONE_AT = '2026-12-10T17:32:00Z';
const PHONE_UPDATE_CREATED = '2026-12-10T17:31:40.726Z';
// Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
const phoneOneColumnRead = { release_id: PHONE_ID, revision: 1, dismissed_at: null, opened_at: '2026-12-10T17:33:00Z', read_at: '2026-12-10T17:33:00Z' };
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
const web_ = () => RELEASES.find((r) => r.id === WEB_ID)!;
const phone_ = () => RELEASES.find((r) => r.id === PHONE_ID)!;
const webEntry = () => web_().entries.find((e) => e.id === WEB_ENTRY)!;
const phoneEntry = () => phone_().entries.find((e) => e.id === PHONE_ENTRY)!;

const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const webSrc = (path: string) => source(`../../${path}`);
const mobileSrc = (path: string) => source(`../../../../mobile/${path}`);

const everything: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
const noModule: ReleaseViewer = { ...everything, enabledModules: [] };
const noPermission: ReleaseViewer = { role: 'staff', permissions: [], enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[] };

// Re-pinned by n97-n98-print-and-notice (2026-12-10): the draft release notice-print-and-label-sheet-pages-2026-12 is now RELEASES[1], so every literal RELEASES index and slice from 1 up is one higher, and the draft lists take its id.
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the PO import release: order, status and date', () => {
  // Re-pinned by wn/phone-n93-published (2026-12-10; was: "is published directly below the Liquid Glass placeholder, above the phone release, ... and the placeholder takes the same minute"): the Grid one-column phone release is published above it, so this release is directly below that one and the placeholder takes the phone release's minute.
  it('is published directly below the Grid one-column phone release, above the phone release, on a whole minute in the past after the deployment, and the notice and label sheet release (not this one) sets the placeholder minute', () => {
    expect(RELEASES.filter((r) => r.id === WEB_ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: RELEASES[1] and RELEASES[2]): the Grid one-column phone release is RELEASES[1], this release is RELEASES[2] and the phone release RELEASES[3].
    expect(RELEASES[46]?.id).toBe(PHONE_ID);
    expect(RELEASES[47]?.id).toBe(WEB_ID);
    expect(RELEASES[48]?.id).toBe('phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12');
    expect(web_().status).toBe('published');
    expect(web_().revision).toBe(1);
    expect(web_().publishedAt).toBe(WEB_AT);
    expect(Date.parse(WEB_AT) % 60_000).toBe(0);
    expect(Date.parse(WEB_AT)).toBeGreaterThan(Date.parse('2026-12-10T11:01:45Z'));
    expect(Date.parse(WEB_AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: toBe(WEB_AT) and the newest published release this one): the Grid one-column phone release is published at 2026-12-10T17:32:00Z above this one, so the placeholder takes that minute and that release is the newest published release.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(Date.parse(RELEASES[0]!.publishedAt)).toBeGreaterThan(Date.parse(WEB_AT));
    expect(RELEASES.find((r) => r.status === 'published')?.id).toBe('phone-count-done-and-scan-way-back-2026-12');
    expect(web_().entries.map((e) => e.id)).toEqual([WEB_ENTRY]);
    expect(web_().title).toBe('Purchase order imports: long item descriptions wrap and the Internal item picker stays on screen');
    expect(phone_().title).toBe('Phone: the Items and Books Grid is one card per row at the largest text sizes');
    for (const viewer of [noModule, noPermission]) {
      const list = buildReleaseList(RELEASES, viewer, [], null);
      expect(list.releases.map((r) => r.id)).not.toContain(WEB_ID);
      expect(list.latestUnread?.id).not.toBe(WEB_ID);
      expect(legacyAnnouncementsFor(RELEASES, viewer, {}).map((a) => a.id)).not.toContain(WEB_ID);
    }
    expect(visibleReleases(RELEASES, noPermission).map((r) => r.id)).not.toContain(WEB_ID);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });
});

describe('the PO import entry: the words are pinned to the code on main', () => {
  const detail = () => webSrc('components/po-imports/po-import-detail.tsx');

  it('says fixed, Purchase orders, with the title, the wording and no link', () => {
    expect(webEntry().category).toBe('fixed');
    expect(webEntry().area).toBe('Purchase orders');
    expect(webEntry().title).toBe('Long item descriptions no longer push the Internal item picker off the screen on PO imports');
    expect(webEntry().link).toBeUndefined();
    expect(webEntry().whatToDo).toBe('No action needed.');
  });

  it('a description wraps onto up to three lines, the whole text is in its title, and the picker column is narrower', () => {
    expect(webEntry().whatChanged).toContain('a long item description now wraps onto up to three lines, with the full text shown when you hover over it');
    expect(detail()).toContain('className="line-clamp-3 max-w-[200px] break-words"');
    expect(detail()).toContain('title={l.description ?? undefined}');
    expect(detail()).not.toContain('max-w-[280px] truncate');
    expect(webEntry().whatChanged).toContain('a long description no longer pushes the Internal item picker and its Create button past the right edge');
    expect(detail()).toContain('<div className="flex min-w-[180px] flex-col gap-1.5">');
    expect(detail()).toContain('className="min-w-[180px]"');
    expect(detail()).toContain('<Plus className="h-3.5 w-3.5" /> Create');
    expect(detail()).toContain('<TableHead>Internal item</TableHead>');
  });

  it('the table still scrolls sideways in its named box on narrower windows, and the entry says so', () => {
    expect(webEntry().howItAffectsYou).toContain('The table can still scroll sideways on narrower windows, or when another column is wide');
    expect(detail()).toContain('<Table scrollLabelledBy="po-import-title">');
    expect(detail()).toContain('<TableCell className="text-ink-2 whitespace-nowrap font-mono text-[12px]">');
    expect(detail()).toContain('<TableCell className="text-ink-2 max-w-[180px] truncate text-[12.5px]">');
    expect(webEntry().howItAffectsYou).toContain('in the Classic design at 1280 pixels the Skip column can still need a small scroll');
    expect(webEntry().howItAffectsYou).toContain('The phone is unchanged.');
  });

  it('goes to whoever manages purchase orders with PO imports on, as the imports layout and the review page check', () => {
    expect(webEntry().audience).toEqual({ anyPermission: ['purchase_orders:manage'], modules: ['po_imports'] });
    expect(PERMISSIONS).toContain('purchase_orders:manage');
    expect(Object.keys(MODULE_REGISTRY)).toContain('po_imports');
    expect(webSrc('app/(dashboard)/dashboard/purchase-orders/imports/layout.tsx')).toContain("if (!can(ctx, 'purchase_orders:manage'))");
    expect(webSrc('app/(dashboard)/dashboard/purchase-orders/imports/[id]/page.tsx')).toContain("checkModuleAccess('po_imports')");
    expect(audienceIncludes(webEntry().audience, { role: 'manager', permissions: ['purchase_orders:manage'], enabledModules: ['po_imports'] })).toBe(true);
    expect(audienceIncludes(webEntry().audience, noModule)).toBe(false);
    expect(audienceIncludes(webEntry().audience, noPermission)).toBe(false);
    expect(visibleReleases(RELEASES, everything).map((r) => r.id)).toContain(WEB_ID);
    expect(visibleReleases(RELEASES, noModule).map((r) => r.id)).not.toContain(WEB_ID);
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: nothing read): the Grid one-column phone release is the newest notice, so it is read first and this release is the next notice.
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe('phone-count-done-and-scan-way-back-2026-12');
    expect(buildReleaseList(RELEASES, everything, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead], null).latestUnread?.id).toBe(WEB_ID);
  });
});

// Re-pinned by wn/phone-n93-published (2026-12-10; was: "the N93 phone release: a draft that never leaves the server"): the release is published, so the checks that it was offered to no reader are turned round at full strength.
describe('the N93 phone release: published, offered to the readers its entry reaches', () => {
  it('sits below the five newer releases and above the PO import release, is published at the first whole minute after its update was created, and validates', () => {
    expect(RELEASES.filter((r) => r.id === PHONE_ID)).toHaveLength(1);
    expect(RELEASES[46]?.id).toBe(PHONE_ID);
    expect(RELEASES[47]?.id).toBe(WEB_ID);
    expect(phone_().status).toBe('published');
    expect(phone_().revision).toBe(1);
    expect(phone_().publishedAt).toBe(PHONE_AT);
    expect(Date.parse(PHONE_AT) % 60_000).toBe(0);
    expect(Date.parse(PHONE_AT)).toBeGreaterThan(Date.parse(PHONE_UPDATE_CREATED));
    expect(Date.parse(PHONE_AT) - Date.parse(PHONE_UPDATE_CREATED)).toBeLessThan(60_000);
    expect(Date.parse(PHONE_AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(PHONE_AT)).toBeGreaterThan(Date.parse(web_().publishedAt));
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(phone_().entries.map((e) => e.id)).toEqual([PHONE_ENTRY]);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('is offered to a reader its entry reaches (items:read), in the list, as the newest notice once the five newer releases are read, and in old phone announcements, and to no reader it does not reach', () => {
    expect(audienceIncludes(phoneEntry().audience, everything)).toBe(true);
    expect(audienceIncludes(phoneEntry().audience, noPermission)).toBe(false);
    expect(visibleReleases(RELEASES, everything).map((r) => r.id)).toContain(PHONE_ID);
    expect(visibleReleases(RELEASES, noPermission).map((r) => r.id)).not.toContain(PHONE_ID);
    const list = buildReleaseList(RELEASES, everything, [], null);
    expect(list.releases.map((r) => r.id)).toContain(PHONE_ID);
    expect(list.releases[45]?.id).toBe(PHONE_ID);
    expect(buildReleaseList(RELEASES, everything, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead], null).latestUnread?.id).toBe(PHONE_ID);
    expect(legacyAnnouncementsFor(RELEASES, everything, { 'phone-count-done-and-scan-way-back-2026-12': true, 'phone-long-counts-open-quickly-2026-12': true, 'phone-long-lists-and-adjustments-2026-12': true, 'report-pdfs-faster-2026-12': true, 'reports-count-every-row-2026-12': true, 'item-forms-offer-your-charters-2026-12': true, 'phone-reinstall-asks-for-sign-in-2026-12': true, 'long-lists-load-more-2026-12': true, 'public-order-lists-and-rental-orders-2026-12': true, 'purchase-order-received-line-by-line-2026-12': true, 'authenticator-changes-are-emailed-2026-12': true, 'tracking-page-return-button-for-older-orders-2026-12': true, 'assign-delivery-list-skips-disabled-members-2026-12': true, 'phone-order-load-error-try-again-2026-12': true, 'phone-receive-every-line-and-scan-notice-2026-12': true, 'purchase-order-lines-and-import-re-parse-2026-12': true, 'phone-order-photos-and-import-review-lines-2026-12': true, 'long-lists-imports-and-the-public-order-form-2026-12': true, 'exports-photos-accounts-counts-and-background-tabs-2026-12': true, 'item-boxes-on-five-screens-search-all-items-2026-12': true, 'authenticator-set-up-list-on-team-page-and-phone-2026-12': true, 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12': true, 'authenticator-code-asked-before-any-organization-data-2026-12': true, 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12': true, 'joining-from-an-invitation-confirms-an-emailed-code-2026-12': true, 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12': true, 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12': true, 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12': true, 'view-permission-and-charter-saves-2026-12': true, 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12': true, 'procedure-video-and-delivery-map-fixes-2026-12': true, 'items-and-books-preview-photos-follow-the-mouse-2026-12': true, 'failed-page-reads-show-in-the-page-2026-12': true, 'keyboard-focus-and-upload-boxes-2026-12': true, 'po-import-picker-and-rack-grid-long-names-2026-12': true, 'single-label-prints-at-the-avery-first-label-2026-12': true, 'item-page-head-fits-narrow-windows-2026-12': true, 'low-stock-alert-switch-works-2026-12': true, 'avery-sheet-labels-print-in-the-sheet-positions-2026-12': true, 'phone-select-bar-more-at-the-largest-text-sizes-2026-12': true, 'notice-print-and-label-sheet-pages-2026-12': true, 'phone-sign-out-ends-this-phone-only-2026-12': true, 'rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12': true, 'notification-switches-stop-in-app-and-push-2026-12': true, 'portal-says-when-access-could-not-be-checked-2026-12': true }).map((a) => a.id)).toContain(PHONE_ID);
    expect(buildReleaseList(RELEASES, everything, [wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead], null).latestUnread?.id).not.toBe(PHONE_ID);
    expect(legacyAnnouncementsFor(RELEASES, everything, { [PHONE_ID]: true }).map((a) => a.id)).not.toContain(PHONE_ID);
    // A member the entry does not reach (no items:read) is never offered it, in the list, the notice or an old phone's announcements.
    const none = buildReleaseList(RELEASES, noPermission, [], null);
    expect(none.releases.map((r) => r.id)).not.toContain(PHONE_ID);
    expect(none.latestUnread?.id).not.toBe(PHONE_ID);
    expect(legacyAnnouncementsFor(RELEASES, noPermission, {}).map((a) => a.id)).not.toContain(PHONE_ID);
  });

  it('is in the key /api/version serves, at revision 1, directly after the five newer releases', () => {
    expect(registryFingerprint(RELEASES)).toContain(PHONE_ID);
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|authenticator-set-up-list-on-team-page-and-phone-2026-12@1:published|pending-invitations-shown-to-people-who-hold-invite-members-2026-12@1:published|authenticator-code-asked-before-any-organization-data-2026-12@1:published|phone-sign-in-notice-help-desk-view-and-export-files-2026-12@1:published|joining-from-an-invitation-confirms-an-emailed-code-2026-12@1:published|invitation-limits-photo-identification-limit-and-public-link-access-2026-12@1:published|phone-email-status-workspace-removal-and-proof-of-delivery-2026-12@1:published|return-links-signature-photos-schedule-and-warehouse-limits-2026-12@1:published|view-permission-and-charter-saves-2026-12@1:published|phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12@1:published|procedure-video-and-delivery-map-fixes-2026-12@1:published|items-and-books-preview-photos-follow-the-mouse-2026-12@1:published|failed-page-reads-show-in-the-page-2026-12@1:published|keyboard-focus-and-upload-boxes-2026-12@1:published|po-import-picker-and-rack-grid-long-names-2026-12@1:published|single-label-prints-at-the-avery-first-label-2026-12@1:published|item-page-head-fits-narrow-windows-2026-12@1:published|low-stock-alert-switch-works-2026-12@1:published|avery-sheet-labels-print-in-the-sheet-positions-2026-12@1:published|phone-select-bar-more-at-the-largest-text-sizes-2026-12@1:published|notice-print-and-label-sheet-pages-2026-12@1:published|phone-sign-out-ends-this-phone-only-2026-12@1:published|rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12@1:published|notification-switches-stop-in-app-and-push-2026-12@1:published|portal-says-when-access-could-not-be-checked-2026-12@1:published|${PHONE_ID}@1:published`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== PHONE_ID)));
  });

  it('the registry says, above the phone release, which update it went out with and which pull requests it holds', () => {
    const t = source('registry.ts');
    const at = t.indexOf(`id: '${PHONE_ID}'`);
    const block = t.slice(Math.max(0, at - 3000), at);
    expect(block).toContain('PUBLISHED 2026-12-10T17:32:00Z');
    expect(block).toContain('#1060');
    expect(block).toContain('#1062');
    expect(block).toContain('update group 9ff8832d-a371-471d-9bf4-961534db11d2');
    expect(block).toContain('update id 01a26102-c336-7297-8ebb-d3a14a6c45b2');
    expect(block).toContain('2026-12-10T17:31:40.726Z');
    expect(block).toContain('Runtime 1.4.0 got no update');
    expect(block).not.toContain("change `status: 'draft'`");
  });
});

describe('the N93 phone entry: the words are pinned to the code on main (#1060)', () => {
  const lib = () => mobileSrc('src/lib/list-view-mode.ts');

  it('says version 1.5.0 and later, fixed, Items and Books, and goes to whoever can read items', () => {
    expect(mobileSrc('app.config.ts')).toContain("export const STORE_VERSION = '1.5.0';");
    expect(phone_().summary).toContain('version 1.5.0 and later (people on an older version get it after updating from the App Store)');
    expect(phoneEntry().whatChanged).toContain('In the iPhone app, version 1.5.0 and later, at the largest text sizes, the Items and Books Grid now show one card per row, so names and locations wrap at spaces instead of breaking in the middle of a word.');
    expect(phoneEntry().category).toBe('fixed');
    expect(phoneEntry().area).toBe('Items and Books');
    expect(phoneEntry().link).toBeUndefined();
    expect(phoneEntry().audience).toEqual({ anyPermission: ['items:read'] });
    expect(PERMISSIONS).toContain('items:read');
    expect(phoneEntry().whatToDo).toBe('No action needed.');
  });

  it('the Grid is one column when the text size is past the accessibility threshold, on Items and on Books, and the cards wrap their words', () => {
    expect(lib()).toContain('if (shouldStackRow(fontScale)) return 1;');
    expect(mobileSrc('src/lib/dynamic-type-layout.ts')).toContain('export const ROW_STACK_FONT_SCALE = 1.4;');
    expect(mobileSrc('app/(drawer)/(tabs)/inventory.tsx')).toContain('gridColumnsFor(windowWidth, windowHeight, fontScale)');
    expect(mobileSrc('app/(drawer)/(tabs)/books.tsx')).toContain('gridColumnsFor(windowWidth, windowHeight, fontScale)');
    const cell = mobileSrc('src/components/photo-grid-cell.tsx');
    expect(cell).toContain('numberOfLines={stacked ? undefined : 1}');
    expect(phoneEntry().howItAffectsYou).toContain('At the other text sizes nothing changes');
    // Added by wn/phone-n93-published (2026-12-10): the follow-up (#1062, simulator walk H2) keeps the place across the column change.
    expect(phoneEntry().howItAffectsYou).toContain('When a change of text size moves the Grid between two columns and one, it keeps your place.');
    expect(mobileSrc('src/lib/use-keep-grid-place.ts')).toContain('const target = rowAtColumns(kept, from, columns);')
    expect(lib()).toContain('return 2;');
  });

  it('the card photo stops at 160 points in the one-column view and keeps the card width otherwise', () => {
    expect(phoneEntry().howItAffectsYou).toContain('it stops at 160 points wide instead of filling the card');
    expect(phoneEntry().howItAffectsYou).toContain('this does not change the Table view');
    expect(lib()).toContain('export const STACKED_THUMB_MAX = 160;');
    expect(lib()).toContain('return args.stacked ? Math.min(args.room, STACKED_THUMB_MAX) : args.room;');
    expect(mobileSrc('src/components/photo-grid-cell.tsx')).toContain('size={gridThumbSize({ room: width - PAD * 2 - 2, stacked })}');
  });
});

describe('both releases: plain words', () => {
  it('use no emojis, no real customer or site names, no exclamation marks, and never say "book" for a recorded quantity', () => {
    for (const r of [web_(), phone_()]) {
      const all = [r.title, r.summary, ...r.entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo])].join(' ');
      expect(all).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
      expect(all).not.toContain('!');
      expect(all).not.toMatch(/\bbook(ed)?\b (quantity|on hand|count)|on the books/i);
    }
  });
});
