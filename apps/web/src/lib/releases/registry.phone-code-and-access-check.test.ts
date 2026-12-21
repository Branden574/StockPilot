import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
// Re-pinned by docs/whats-new-item-pickers (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T02:30:00Z): the published release item-boxes-on-five-screens-search-all-items-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T06:08:00Z. Nothing is loosened.
// Re-pinned by release-notes/web-drafts-1208 (2026-12-08; was: every pinned position two places higher, the lists of newer releases without the two new ones, and the Liquid Glass placeholder minute 2026-12-08T05:19:00Z): the sign-in, search and reports release and the buttons, tiles, time zones and keyboard release are published at the top, below the Liquid Glass draft, so every position below them moves down by two, every list of newer releases takes both, and the placeholder takes 2026-12-08T19:39:00Z.
// Added by docs/whats-new-authenticator-set-up-first (2026-11-15): the authenticator set-up release (every member: its entry has no audience), published later, at the top, below the Liquid Glass draft.
const AUTH_SET_UP_ID = 'authenticator-set-up-first-2026-11';
const authSetUpRead = {
  release_id: AUTH_SET_UP_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-15T23:45:00Z',
  read_at: '2026-11-15T23:45:00Z',
};
// Added by docs/whats-new-delete-account-confirm (2026-11-16): the delete account release (every member: its entry has no audience), published later, at the top, below the Liquid Glass draft.
const DELETE_CONFIRM_ID = 'delete-account-confirm-2026-11';
const deleteConfirmRead = {
  release_id: DELETE_CONFIRM_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-16T04:05:00Z',
  read_at: '2026-11-16T04:05:00Z',
};
// Added by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16): the Integrations and schedule event release (whoever can manage integrations with the integrations module on, or schedule events with the schedule module on), published later, at the top, below the Liquid Glass draft.
const CONNECTION_SCHEDULE_ID = 'connection-and-schedule-messages-2026-11';
const connectionScheduleRead = {
  release_id: CONNECTION_SCHEDULE_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-16T09:45:00Z',
  read_at: '2026-11-16T09:45:00Z',
};
// Added by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16): the emptied fields and schedule completion release (whoever can manage the schedule or suppliers with those modules on, or the organization, locations or categories), published later, at the top, below the Liquid Glass draft.
const EMPTIED_FIELDS_ID = 'emptied-fields-and-schedule-completion-2026-11';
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
const phoneSetUpRead = {
  release_id: PHONE_SET_UP_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-21T02:32:00Z',
  read_at: '2026-11-21T02:32:00Z',
};
// Added by docs/whats-new-small-fixes-1119 (2026-11-19): the export, receipt and access release (every member: its access entry has no audience), published later, at the top, below the Liquid Glass draft.
const EXPORT_RECEIPT_ACCESS_ID = 'export-receipt-access-fixes-2026-11';
// Added by docs/whats-new-receiving-shown-to-managers (2026-11-19): the receiving release (whoever can open a purchase order where Receiving is on), published later, at the top, below the Liquid Glass draft.
const RECEIVING_ID = 'receiving-shown-to-managers-2026-11';
const receivingRead = {
  release_id: RECEIVING_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-19T04:31:00Z',
  read_at: '2026-11-19T04:31:00Z',
};
// Added by docs/whats-new-2026-11-19-errors (2026-11-19): a read of the count start access check release, published later, at the top.
const countStartAccessRead = {
  release_id: COUNT_START_ACCESS_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-19T20:42:00Z',
  read_at: '2026-11-19T20:42:00Z',
};
const exportReceiptAccessRead = {
  release_id: EXPORT_RECEIPT_ACCESS_ID,
  revision: 1,
  dismissed_at: null,
  opened_at: '2026-11-19T15:31:00Z',
  read_at: '2026-11-19T15:31:00Z',
};
const emptiedFieldsRead = {
  release_id: EMPTIED_FIELDS_ID,
  // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: revision 1): the emptied fields and schedule completion release is re-announced as revision 2, so a read of it is recorded at revision 2.
  revision: 2,
  dismissed_at: null,
  opened_at: '2026-11-16T12:35:00Z',
  read_at: '2026-11-16T12:35:00Z',
};

import { describe, expect, it } from 'vitest';

import {
  CONTEXT_UNAVAILABLE_COPY,
  MODULE_REGISTRY,
  PERMISSIONS,
  releaseSchema,
  type ModuleId,
  type Release,
  type ReleaseViewer,
} from '@stockpilot/core';

import { buildReleaseList, visibleReleases } from './logic';
import { RELEASES } from './registry';
// Re-pinned by whatsnew/authenticator-change-emails (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T18:33:00Z): the published release authenticator-changes-are-emailed-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T21:56:00Z. Nothing is loosened.
// Re-pinned by whatsnew/tracking-page-return-button-2026-12 (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T17:56:00Z): the published release tracking-page-return-button-for-older-orders-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T18:33:00Z. Nothing is loosened.
// Re-pinned by whatsnew/assign-delivery-list-2026-12 (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T13:26:00Z): the published release assign-delivery-list-skips-disabled-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T17:56:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-order-load-error (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T11:17:00Z): the published release phone-order-load-error-try-again-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T13:26:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-receive-lines-and-scan-notice (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T10:56:00Z): the published release phone-receive-every-line-and-scan-notice-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T11:17:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-purchase-order-lines-and-import-re-parse (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T10:15:00Z): the published release purchase-order-lines-and-import-re-parse-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T10:56:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-photos-and-import-lines (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T09:49:00Z): the published release phone-order-photos-and-import-review-lines-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T10:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-long-lists-imports-order-form (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T07:44:00Z): the published release long-lists-imports-and-the-public-order-form-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T09:49:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-export-photos-counts-tabs (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-15T06:08:00Z): the published release exports-photos-accounts-counts-and-background-tabs-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one and the placeholder takes 2026-12-15T07:44:00Z. Nothing is loosened.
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

/**
 * Added by docs/whatsnew-phone-code-and-access-check (2026-11-13): the two
 * releases for the phone update of 2026-11-13 (group c6f9ebd1, runtime
 * 1.4.0), published at the top, directly below the Liquid Glass draft and
 * above the emailed links release:
 *
 *  - S43b, release 2 of the authenticator entry, one entry: the mobile app
 *    waits for the authenticator code before it shows or loads the
 *    organization's data. The plan's second entry (the phone after an
 *    authenticator is turned on on the web) is left out: being asked to sign
 *    in again then is not a change of this update;
 *  - S26: clearer words on the phone when access cannot be checked, for a
 *    stock adjustment, a rental checkout and an escalation.
 *
 * Both share one publishedAt, set at merge to the whole minute at or after
 * the first iOS launch of the update, so these tests pin its shape and its
 * order, not the minute itself. Its own file, so the release tests other open
 * branches edit stay as they are.
 *
 * Re-pinned by docs/whats-new-order-request-alerts (2026-11-14): the order request alerts
 * release is published later, directly above the authenticator code release
 * and below the Liquid Glass draft. Each changed line has its own note.
 *
 * Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14): the phone screens by
 * access release is published later still, at the top, directly above the order
 * request alerts release and below the Liquid Glass draft. Each changed line
 * has its own note.
 *
 * Re-pinned by docs/whats-new-count-read-rule (2026-11-15): the count read rule and
 * email change releases are published later still, at the top, directly
 * above the phone screens by access release and below the Liquid Glass
 * draft. Each changed line has its own note.
 *
 * Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15): the
 * settings and module check releases are published later still, at the top,
 * directly above the count read rule release and below the Liquid Glass
 * draft. Each changed line has its own note.
 *
 * Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15): the
 * navigation release is published later still, at the top, directly above
 * the settings release and below the Liquid Glass draft. Each changed line
 * has its own note.
 */
const CODE_ID = 'phone-authenticator-code-2026-11';
const ACCESS_ID = 'phone-access-check-retry-2026-11';
const byId = (id: string) => RELEASES.find((r) => r.id === id)!;
const entry = (releaseId: string, entryId: string) =>
  byId(releaseId).entries.find((e) => e.id === entryId)!;

const viewer = (
  role: ReleaseViewer['role'],
  permissions: ReleaseViewer['permissions'],
  enabledModules: ReleaseViewer['enabledModules'],
): ReleaseViewer => ({ role, permissions, enabledModules });
const owner = viewer('owner', [...PERMISSIONS], Object.keys(MODULE_REGISTRY) as ModuleId[]);
const member = viewer('viewer', [], []);
const entriesFor = (id: string, v: ReleaseViewer) =>
  visibleReleases(RELEASES, v)
    .find((r) => r.id === id)
    ?.entries.map((e) => e.id) ?? [];

/** A source file under apps/mobile/src, as written. */
const mobile = (rel: string) =>
  readFileSync(resolve(__dirname, '../../../../mobile/src', rel), 'utf8');
const mobileApp = (rel: string) =>
  readFileSync(resolve(__dirname, '../../../../mobile/app', rel), 'utf8');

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
describe('the phone update releases of 2026-11-13: order, status and date', () => {
  it('are published once each, as revision 1, directly below the order request alerts release (published later, below the Liquid Glass draft at the top), the authenticator code release above the access check release', () => {
    for (const id of [CODE_ID, ACCESS_ID]) {
      expect(
        RELEASES.filter((r) => r.id === id),
        id,
      ).toHaveLength(1);
      expect(byId(id).status, id).toBe('published');
      expect(byId(id).revision, id).toBe(1);
      expect(byId(id).withdrawnNote, id).toBeUndefined();
    }
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: RELEASES.slice(0, 21), without it): the order request alerts release is published later, at the top, directly below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: RELEASES.slice(0, 22), without it, and the order request alerts release the newest published): the phone screens by access release is published later, at the top, directly below the Liquid Glass draft and above the order request alerts release, the newest published release.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: RELEASES.slice(0, 23), without them, and the phone screens by access release the newest published): the count read rule and email change releases are published later, at the top, directly below the Liquid Glass draft and above the phone screens by access release; the count read rule release is the newest published release.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: RELEASES.slice(0, 25), without them, and the count read rule release the newest published): the settings and module check releases are published later, at the top, directly below the Liquid Glass draft and above the count read rule release; the settings release is the newest published release.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: RELEASES.slice(0, 27), without it): the navigation release is published later, at the top, directly below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: RELEASES.slice(0, 28), without it): the invitation audit release is published later, at the top, directly below the Liquid Glass draft.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: RELEASES.slice(0, 29), without it): the API key audit release is published later, at the top, directly below the Liquid Glass draft.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: RELEASES.slice(0, 33)): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES.slice(0, 34)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(0, 35)): the receiving release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(0, 36)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(0, 37)): the count start access check release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(0, 38)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(0, 39)): the Blocked activity release is published at the top, below the Liquid Glass draft, so the list takes one more.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(0, 42)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(0, 44)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and the list takes it too.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(0, 45)): the policy sign-off release is published at the top, below the Liquid Glass draft, so the list takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    expect(RELEASES.slice(0, 131).map((r) => [r.id, r.status])).toEqual([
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
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, directly below the Liquid Glass draft.
      [LOW_CRITICAL_ID, 'published'],
      [EMPTIED_FIELDS_ID, 'published'],
      [CONNECTION_SCHEDULE_ID, 'published'],
      ['delete-account-confirm-2026-11', 'published'],
      ['authenticator-set-up-first-2026-11', 'published'],
      ['api-key-audit-2026-11', 'published'],
      ['invitation-audit-2026-11', 'published'],
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top, directly below the Liquid Glass draft.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, directly below the Liquid Glass draft.
      ['navigation-keeps-choices-2026-11', 'published'],
      ['settings-not-loaded-2026-11', 'published'],
      ['module-check-try-again-2026-11', 'published'],
      ['count-read-rule-2026-11', 'published'],
      ['email-change-expired-2026-11', 'published'],
      ['phone-screens-by-access-2026-11', 'published'],
      ['order-request-alerts-follow-approve-2026-11', 'published'],
      [CODE_ID, 'published'],
      [ACCESS_ID, 'published'],
      ['emailed-links-name-their-account-2026-11', 'published'],
    ]);
    expect(RELEASES.find((r) => r.status === 'published')?.id).toBe(
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: CODE_ID): the order request alerts release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: the order request alerts release): the phone screens by access release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: the phone screens by access release): the count read rule release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: the count read rule release): the settings release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: the settings release): the navigation release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: the navigation release): the invitation audit release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: the invitation audit release): the API key audit release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: the API key audit release): the authenticator set-up release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: the authenticator set-up release): the delete account release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: the delete account release): the Integrations and schedule event release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: CONNECTION_SCHEDULE_ID): the emptied fields and schedule completion release is published after it, at the top, the newest published release.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: the emptied fields and schedule completion release): the Low + critical pages and list value release is published after it, at the top, the newest published release.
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

  it('share one whole minute, after the web half went live and the phone update was published, with the draft placeholder at or after that minute and no later release below', () => {
    const at = byId(CODE_ID).publishedAt;
    expect(at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(byId(ACCESS_ID).publishedAt).toBe(at);
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: the draft placeholder at this minute): the placeholder moved to the minute of the order request alerts release, published later, so it is at or after this one.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: the draft placeholder alone at or after this minute): the placeholder moved again, to the minute of the phone screens by access release, published later at the top, so both are at or after this minute.
    expect(Date.parse(RELEASES[0]!.publishedAt)).toBeGreaterThanOrEqual(Date.parse(at));
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: RELEASES[19], the phone screens by access release): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so that release is two places lower; the placeholder moved again, to their minute.
    // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: every pinned position two places higher): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
    // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: every pinned position one place higher): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: every pinned position one place higher): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: every pinned position one place higher): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: every pinned position one place higher): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: every pinned position one place higher): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES[31]): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES[32]): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES[33]): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES[34]): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES[35]): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES[38]): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES[39]): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES[41]): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES[42]): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES[45]): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[78]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(RELEASES[125]!.publishedAt)).toBeGreaterThanOrEqual(Date.parse(at));
    // #510 went live at 18:05:33Z; the phone update was published at 20:08:51Z.
    expect(Date.parse(at)).toBeGreaterThan(Date.parse('2026-11-13T18:05:33Z'));
    expect(Date.parse(at)).toBeGreaterThan(Date.parse('2026-11-13T20:08:51Z'));
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: RELEASES.slice(18)): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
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
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: slice(16)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(32)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(33)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(34)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(35)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: RELEASES.slice(36)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(39)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(40)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(42)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(43)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: RELEASES.slice(46)): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(82)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    for (const r of RELEASES.slice(129)) {
      expect(Date.parse(at), r.id).toBeGreaterThanOrEqual(Date.parse(r.publishedAt));
    }
  });

  it('parse under the shared schema, in plain text, with their entries in order', () => {
    for (const id of [CODE_ID, ACCESS_ID]) {
      expect(releaseSchema.safeParse(byId(id)).success, id).toBe(true);
      for (const text of readerText(byId(id))) expect(text, id).not.toMatch(/[<>]/);
    }
    expect(byId(CODE_ID).entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['phone-waits-for-authenticator-code', 'fixed', 'Mobile app'],
    ]);
    expect(byId(ACCESS_ID).entries.map((e) => [e.id, e.category, e.area])).toEqual([
      ['phone-adjustment-access-not-checked', 'fixed', 'Inventory'],
      ['phone-rental-checkout-access-not-checked', 'fixed', 'Rentals'],
      ['phone-escalation-access-not-checked', 'fixed', 'Maintenance'],
    ]);
  });
});

describe('the mobile app waits for your authenticator code (S43b)', () => {
  const waits = () => entry(CODE_ID, 'phone-waits-for-authenticator-code');

  it('says what the phone does, in the reviewed words', () => {
    expect(byId(CODE_ID).title).toBe('The mobile app waits for your authenticator code');
    expect(byId(CODE_ID).summary).toBe(
      "If you use an authenticator app, the mobile app now shows the code screen before your organization's data and waits for your 6-digit code before it loads your items and orders or sends changes waiting on the phone.",
    );
    expect(waits().title).toBe(
      "The mobile app waits for your authenticator code before it loads your organization's data",
    );
    expect(waits().whatChanged).toBe(
      "If you use an authenticator app, the mobile app now shows the code screen first. It waits for your 6-digit code before it loads your organization's items, orders and other data, before it sends changes waiting on the phone, and before it turns on notifications for the phone. Without a connection, it shows the code screen and waits.",
    );
    expect(waits().whyItMatters).toBe(
      "The mobile app now asks for your code before it shows or loads your organization's data, as the web app does.",
    );
    expect(waits().howItAffectsYou).toBe(
      'After you enter your code, the app works as before, and changes that were waiting are sent. Entering the code needs a connection.',
    );
    expect(waits().whatToDo).toBe('No action needed.');
  });

  it('keeps to what this update changed: the organization data, one entry, nothing about passwords or signing in again', () => {
    const text = readerText(byId(CODE_ID)).join(' ');
    expect(byId(CODE_ID).entries).toHaveLength(1);
    expect(
      RELEASES.flatMap((r) => r.entries).some(
        (e) => e.id === 'phone-asks-for-code-after-turning-on-authenticator',
      ),
    ).toBe(false);
    expect(text).not.toMatch(/nothing at all|loads nothing|nothing is read/i);
    expect(text).not.toMatch(/password/i);
    expect(text).not.toMatch(/sign in again/i);
  });

  it('reaches every member, with no audience and no link', () => {
    for (const e of byId(CODE_ID).entries) {
      expect(e.audience, e.id).toBeUndefined();
      expect(e.link, e.id).toBeUndefined();
    }
    expect(byId(CODE_ID).audience).toBeUndefined();
    // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: nothing read): the order request alerts release is published later, at the top, and reaches the owner here, so the owner reads it first and the notice this test checks is the one it checked before. A read of it by a reader it does not reach changes nothing.
    // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: the read of the order request alerts release alone): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so each reader reads it first, and the notice this test checks is the one it checked before.
    // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: the reads of the phone screens by access and order request alerts releases): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches the owner here, so each reader reads them first, and the notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
    const newerRead = [
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches the owner here, so each reader reads them first, and the notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), so it is read or seen with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches the same readers as the invitation audit release, so it is read with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member, so it is read with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member, so it is read with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations or schedule events with those modules on (owners and admins, and managers for its schedule entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers with those modules on, or the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (every role by default), so it is read or seen first, and the notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: without it): the receiving release is published later, at the top, and reaches whoever can open a purchase order where Receiving is on (owners, admins, managers, staff and viewers by default), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is read, seen or listed with the newer releases.
      wnCountDoneRead, wnLongCountsRead, wnPhoneListsRead, wnPdfsRead, wnReportsRead, wnItemFormsRead, wnPhoneReinstallRead, wnLongListsRead, wnPublicRentalRead, wnPoStatusRead, wnMailsRead, wnReturnRead, wnAssignRead, wnLoadRead, wnReceiveRead, wnLinesRead, wnPhoneRead, wnLongRead, wnExpRead, wnPickRead, wnSetRead, wnInvRead, wnGateRead, wn1214dRead, wn1214cRead, wn1214bRead, wn1214Read, wn1213Read, wn1212Read, wn1211cRead, wn1211bRead0, wn1211bRead1, wn1211bRead2, wn1211bRead3, wn1211bRead4, wn1211Read0, wn1211Read1, wn1211Read2, wn1211Read3, selectBarRead, noticePrintRead, phoneSignOutRead, rackCountsRead, notificationSwitchesRead, portalAccessRead, phoneOneColumnRead, poImportRead, phoneTonightRead, phoneFilteredRead, costHistoryRead, printedPdfRead, sizeReceiveRead, filteredRead, rackGridRead, phoneGridRead, phoneRead, sportsRead, itemsSitesRead, phone150Read, databaseAfternoonRead, signInSearchRead, buttonsRead, plainRead,
      settingsMsgRead,
      orgRulesRead, menusAccessRead, wordsRead, teamRead, confirmationsRead, cycleRead, phoneDelRead, emailRead, b84Read, b90Read, b158Read, ppmRead, phoneTourRead, phoneSignInRead, phoneRacksRead, racksRead, pickRead, phoneWsRead, poAccessRead, syncRead, refusalsRead, adminRead, pictureRead, pausedKeyRead, phoneListsRead, clearerRead, largeTextRead, signInNetRead, countNotesRead, crateRead, stockRead, maintRead, poRead, bundleRead, photosRead, uploadMsgRead, policyPhoneRead, policyRead, vendorRead, uploadRead, recoveryRead, phoneLargeRead, signInRead, blockedCurrentRead, blockedRead, phoneSetUpRead,
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
      countStartAccessRead,
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      exportReceiptAccessRead,
      receivingRead,
      lowCriticalRead,
      emptiedFieldsRead,
      connectionScheduleRead,
      deleteConfirmRead,
      authSetUpRead,
      {
        release_id: 'api-key-audit-2026-11',
        // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: revision 1): the API key audit release is re-announced as revision 2, so a read of it is recorded at revision 2.
        revision: 2,
        dismissed_at: null,
        opened_at: '2026-11-15T21:30:00Z',
        read_at: '2026-11-15T21:30:00Z',
      },
      {
        release_id: 'invitation-audit-2026-11',
        revision: 1,
        dismissed_at: null,
        opened_at: '2026-11-15T05:00:00Z',
        read_at: '2026-11-15T05:00:00Z',
      },
      {
        release_id: 'navigation-keeps-choices-2026-11',
        revision: 1,
        dismissed_at: null,
        opened_at: '2026-11-15T05:00:00Z',
        read_at: '2026-11-15T05:00:00Z',
      },
      {
        release_id: 'settings-not-loaded-2026-11',
        revision: 1,
        dismissed_at: null,
        opened_at: '2026-11-15T04:30:00Z',
        read_at: '2026-11-15T04:30:00Z',
      },
      {
        release_id: 'module-check-try-again-2026-11',
        revision: 1,
        dismissed_at: null,
        opened_at: '2026-11-15T04:30:00Z',
        read_at: '2026-11-15T04:30:00Z',
      },
      {
        release_id: 'count-read-rule-2026-11',
        revision: 1,
        dismissed_at: null,
        opened_at: '2026-11-15T00:30:00Z',
        read_at: '2026-11-15T00:30:00Z',
      },
      {
        release_id: 'email-change-expired-2026-11',
        revision: 1,
        dismissed_at: null,
        opened_at: '2026-11-15T00:30:00Z',
        read_at: '2026-11-15T00:30:00Z',
      },
      {
        release_id: 'phone-screens-by-access-2026-11',
        revision: 1,
        dismissed_at: null,
        opened_at: '2026-11-14T19:00:00Z',
        read_at: '2026-11-14T19:00:00Z',
      },
      {
        release_id: 'order-request-alerts-follow-approve-2026-11',
        revision: 1,
        dismissed_at: null,
        opened_at: '2026-11-14T18:30:00Z',
        read_at: '2026-11-14T18:30:00Z',
      },
    ];
    for (const v of [owner, member]) {
      expect(entriesFor(CODE_ID, v), v.role).toEqual(['phone-waits-for-authenticator-code']);
      expect(buildReleaseList(RELEASES, v, newerRead, null).latestUnread?.id, v.role).toBe(CODE_ID);
    }
  });

  it('rests on the phone code: the push registration waits for the code', () => {
    const push = mobile('lib/use-push-notifications.ts');
    expect(push).toContain('async function owesAuthenticatorCode(userId: string)');
    expect(push).toContain('if (await owesAuthenticatorCode(user.id)) return;');
  });
});

describe('clearer words on the phone when your access cannot be checked (S26)', () => {
  const adjust = () => entry(ACCESS_ID, 'phone-adjustment-access-not-checked');
  const rental = () => entry(ACCESS_ID, 'phone-rental-checkout-access-not-checked');
  const escalate = () => entry(ACCESS_ID, 'phone-escalation-access-not-checked');

  it("uses the plan's words", () => {
    expect(byId(ACCESS_ID).title).toBe(
      'Clearer words on the phone when your access cannot be checked',
    );
    expect(byId(ACCESS_ID).summary).toBe(
      'If StockPilot cannot check your access for a moment, the phone app now says that a stock adjustment, a rental checkout or an escalation was not saved, and asks you to try again. An adjustment saved offline now waits and is sent later, instead of being moved to Unsent work.',
    );
    expect(adjust().whatChanged).toBe(
      'When StockPilot cannot check your access for a moment, a stock adjustment on the phone now says Adjustment not saved and that nothing was changed. An adjustment saved offline stays queued and is sent once the check works again.',
    );
    expect(adjust().whyItMatters).toBe(
      'Before, the app said the adjustment may or may not have been saved, and an adjustment saved offline was moved to Unsent work in Settings, to be entered again by hand.',
    );
    expect(adjust().howItAffectsYou).toBe(
      'This is rare. If you see Adjustment not saved, nothing was changed: try again after a moment.',
    );
    expect(rental().whatChanged).toBe(
      'A rental checkout refused for the same reason now says nothing was checked out and asks you to try again.',
    );
    expect(rental().whyItMatters).toBe(
      'Before, it said the checkout may or may not have happened and asked you to check the Rentals list first.',
    );
    expect(rental().howItAffectsYou).toBe(
      'Rarely, you may see Could not check out. Nothing was checked out: try again after a moment.',
    );
    expect(escalate().whatChanged).toBe(
      'Escalating an exception refused for the same reason now says nothing was saved and keeps your form so you can try again.',
    );
    expect(escalate().whyItMatters).toBe(
      'Before, it said it was not known whether the request was saved and asked you to check your maintenance requests first.',
    );
    expect(escalate().howItAffectsYou).toBe(
      'Rarely, you may see Could not escalate. Nothing was saved: try again after a moment.',
    );
    for (const e of byId(ACCESS_ID).entries) expect(e.whatToDo, e.id).toBe('No action needed.');
  });

  it('tells each entry to whoever the route checks, with no links', () => {
    expect(adjust().audience).toEqual({ anyPermission: ['stock:adjust'] });
    expect(rental().audience).toEqual({ anyPermission: ['rentals:create'], modules: ['rentals'] });
    expect(escalate().audience).toEqual({
      anyPermission: ['maintenance_requests:submit'],
      modules: ['maintenance_requests'],
    });
    for (const e of byId(ACCESS_ID).entries) expect(e.link, e.id).toBeUndefined();
    expect(entriesFor(ACCESS_ID, owner)).toEqual([
      'phone-adjustment-access-not-checked',
      'phone-rental-checkout-access-not-checked',
      'phone-escalation-access-not-checked',
    ]);
    expect(entriesFor(ACCESS_ID, member)).toEqual([]);
    expect(entriesFor(ACCESS_ID, viewer('staff', ['stock:adjust'], []))).toEqual([
      'phone-adjustment-access-not-checked',
    ]);
    expect(entriesFor(ACCESS_ID, viewer('staff', ['rentals:create'], []))).toEqual([]);
    expect(entriesFor(ACCESS_ID, viewer('staff', ['rentals:create'], ['rentals']))).toEqual([
      'phone-rental-checkout-access-not-checked',
    ]);
    expect(
      entriesFor(
        ACCESS_ID,
        viewer('staff', ['maintenance_requests:submit'], ['maintenance_requests']),
      ),
    ).toEqual(['phone-escalation-access-not-checked']);
  });

  it('rests on the words the phone shows', () => {
    expect(CONTEXT_UNAVAILABLE_COPY).toBe(
      'Your access could not be checked just now, so nothing was changed. Try again in a moment.',
    );
    const adjustLib = mobile('lib/item-adjust.ts');
    expect(adjustLib).toContain("title: 'Adjustment not saved',");
    expect(adjustLib).toContain('message: CONTEXT_UNAVAILABLE_COPY,');
    expect(mobile('lib/adjust-outbox.ts')).toContain(
      "if (isRefusedBeforeAnyWrite(err)) return 'refused-before-write';",
    );
    const rentalView = mobile('lib/rental-view.ts');
    expect(rentalView).toContain(
      "'Your access could not be checked just now, so nothing was checked out. Try again in a moment.'",
    );
    expect(rentalView).toContain(
      "return { title: 'Could not check out', message: RENTAL_CHECKOUT_ACCESS_NOT_CHECKED };",
    );
    const escalation = mobile('lib/exception-escalation.ts');
    expect(escalation).toContain(
      "'Your access could not be checked just now, so nothing was saved. Try again in a moment.'",
    );
    expect(escalation).toContain(
      'return { message: ESCALATE_ACCESS_NOT_CHECKED_COPY, duplicate: null, retryable: true };',
    );
    expect(mobileApp('maintenance/new.tsx')).toContain(
      "Alert.alert('Could not escalate', failure.message);",
    );
  });
});
