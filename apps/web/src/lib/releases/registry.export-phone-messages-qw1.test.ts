import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

import { describe, expect, it } from 'vitest';

import {
  COUNT_START_MANAGER_ONLY_COPY,
  countStartAllowed,
  countStartManagerOnly,
  deletedDriverHandOverLine,
  type Permission,
  MODULE_REGISTRY,
  PERMISSION_META,
  PERMISSIONS,
  type ModuleId,
  type Release,
  type ReleaseViewer,
} from '@stockpilot/core';

import { buildReleaseList, registryFingerprint, visibleReleases } from './logic';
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
 * Added by docs/whats-new-2026-11-02d (2026-11-02): four releases published
 * at the top, newest first, above the web fixes release:
 *
 * - export-items-permission-2026-11: B68, #446 (squash 22e52f1ea, live
 *   23:45:39Z), Export items and Export only for members who hold it, and no
 *   Export on Rentals.
 * - mobile-app-fixes-2026-11-02: the phone halves of B42 #423, B23 #406, B65
 *   #476, B75 #435 and S5a #450, in EAS update group 9cf9ecf7 (from
 *   a34543b81; iOS launches from 23:09Z).
 * - clearer-web-messages-2026-11: S31, #481 (squash a34543b81, live
 *   22:55:57Z), and S29, #470 (squash 5cc3e778e, live 21:37:13Z).
 * - invites-calendar-record-pages-2026-11: QW1, #483 (squash c7d6cc625, live
 *   22:28:58Z).
 *
 * Its own file, so the release tests other open branches edit stay as they
 * are. These tests pin each release's ids, status, revision, date and order,
 * who each entry reaches, and the code its words rest on.
 */
const EXPORT_ID = 'export-items-permission-2026-11';
const PHONE_ID = 'mobile-app-fixes-2026-11-02';
const MESSAGES_ID = 'clearer-web-messages-2026-11';
const QW1_ID = 'invites-calendar-record-pages-2026-11';
const NEW_IDS = [EXPORT_ID, PHONE_ID, MESSAGES_ID, QW1_ID];
const WEB_FIXES_ID = 'web-fixes-2026-11-02';
// Added by docs/whats-new-2026-11-05 (2026-11-05): the S2 release, published
// later, at the top, above these four. It reaches whoever approves orders or
// picks where Orders is on (an owner with every permission and module among
// them), not a member with no permission.
const S2_ID = 'approver-controls-own-warehouses-2026-11';
// Added by docs/whats-new-count-sheet-long-names (2026-11-10): the count sheet
// release (#492), published later still, at the top, above the S2 release. It
// reaches whoever can open a cycle count's PDF where Cycle Counts is on (an
// owner with every permission and module among them), not a member with no
// permission.
const COUNT_SHEET_ID = 'count-sheet-long-names-2026-11';
// Added by feat/order-add-all (2026-11-10): the Add all release, published at
// the top, above the count sheet release. It reaches whoever may place orders
// (orders:request) where Orders is on.
const ADD_ALL_ID = 'order-add-all-2026-11';
// Added by docs/whatsnew-returns-1112 (2026-11-12): the returns request and names release, published at the top, above the Add all release.
const RETURNS_REQUEST_ID = 'returns-request-email-names-2026-11';
// Added by docs/whatsnew-phone-1112 (2026-11-12): the phone appearance and returns release,
// published at the top, below the Liquid Glass draft and above the returns request and names
// release. It reaches every member: its Appearance entry has no audience.
const PHONE_APPEARANCE_ID = 'phone-appearance-returns-2026-11';
const byId = (id: string) => RELEASES.find((r) => r.id === id)!;
const entry = (releaseId: string, entryId: string) =>
  byId(releaseId).entries.find((e) => e.id === entryId)!;

const everyone: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
/** A member who holds no permission and no module. */
const member: ReleaseViewer = { role: 'viewer', permissions: [], enabledModules: [] };
/** Staff who read items, with Rentals on, and no export. */
const staff: ReleaseViewer = {
  role: 'staff',
  permissions: ['items:read', 'items:update', 'stock:adjust', 'cycle_counts:read'],
  enabledModules: ['rentals', 'cycle_counts'],
};
/** A manager who exports where Rentals is on. */
const exporter: ReleaseViewer = {
  role: 'manager',
  permissions: ['items:export'],
  enabledModules: ['rentals'],
};
/** The same with Rentals off. */
const exporterNoRentals: ReleaseViewer = {
  role: 'manager',
  permissions: ['items:export'],
  enabledModules: [],
};
/** Staff who approve orders where Orders is on. */
const approver: ReleaseViewer = {
  role: 'staff',
  permissions: ['orders:approve'],
  enabledModules: ['orders'],
};
/** Staff who use the AI Assistant. */
const aiUser: ReleaseViewer = {
  role: 'staff',
  permissions: ['items:update'],
  enabledModules: ['ai'],
};
/** A manager who distributes bundles where Bundles is on. */
const distributor: ReleaseViewer = {
  role: 'manager',
  permissions: ['bundles:distribute'],
  enabledModules: ['bundles'],
};
/** Staff who hold bundles:distribute by default but are not offered Distribute. */
const staffDistributor: ReleaseViewer = {
  role: 'staff',
  permissions: ['bundles:distribute'],
  enabledModules: ['bundles'],
};

/** A file in the repository, as written. */
const REPO = resolve(__dirname, '../../../../..');
const repoFile = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8');
/** A source file under apps/web/src, as written. */
const source = (rel: string) => repoFile(`apps/web/src/${rel}`);
/** A file in the mobile app, as written. */
const phone = (rel: string) => repoFile(`apps/mobile/${rel}`);

/** '/dashboard/orders?x=y' -> does app/(dashboard)/dashboard/orders/page.tsx exist? */
const DASHBOARD_APP_DIR = resolve(__dirname, '../../app/(dashboard)');
function pageExistsFor(href: string): boolean {
  const path = href.split('?')[0]!.replace(/\/+$/, '');
  return existsSync(resolve(DASHBOARD_APP_DIR, `.${path}`, 'page.tsx'));
}

/** Every string a reader can see in a release. */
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

/** Each entry answers all four questions, with its own id. */
function expectFourAnswers(r: Release): void {
  expect(new Set(r.entries.map((e) => e.id)).size).toBe(r.entries.length);
  for (const e of r.entries) {
    expect(e.whatChanged.length, e.id).toBeGreaterThan(0);
    expect(e.whyItMatters.length, e.id).toBeGreaterThan(0);
    expect(e.howItAffectsYou.length, e.id).toBeGreaterThan(0);
    expect(e.whatToDo.length, e.id).toBeGreaterThan(8);
  }
}

/** Every link opens a dashboard page that exists, and says who can reach it. */
function expectLinksReachable(r: Release): void {
  const known = new Set<string>(PERMISSIONS);
  for (const e of r.entries.filter((x) => x.link)) {
    expect(e.link!.href, e.id).toMatch(/^\/dashboard(\/|$)/);
    expect(pageExistsFor(e.link!.href), `${e.id} -> ${e.link!.href}`).toBe(true);
    const audience = e.audience ?? r.audience;
    expect(audience, e.id).toBeDefined();
    expect(audience?.anyPermission?.length ?? 0, e.id).toBeGreaterThan(0);
    for (const p of audience?.anyPermission ?? []) {
      expect(known.has(p), `${e.id}: ${p}`).toBe(true);
    }
  }
}

const entriesFor = (id: string, v: ReleaseViewer) =>
  visibleReleases(RELEASES, v)
    .find((r) => r.id === id)
    ?.entries.map((e) => e.id);

const read = (id: string) => ({
  release_id: id,
  // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: revision 1): the API key audit release is re-announced as revision 2, so a read of it is recorded at revision 2.
  // Re-pinned by bundles/hand-out-follows-the-manager-rule (2026-11-16; was: id === 'api-key-audit-2026-11' ? 2 : 1): the emptied fields and schedule completion release is re-announced as revision 2, so a read of it is recorded at revision 2.
  revision:
    id === 'api-key-audit-2026-11' || id === 'emptied-fields-and-schedule-completion-2026-11'
      ? 2
      : 1,
  dismissed_at: null,
  opened_at: '2026-11-03T00:00:00Z',
  read_at: '2026-11-03T00:00:00Z',
});

/** The phone's way to load the update, as each phone entry says it. */
const LOAD_UPDATE =
  'To load the latest update, tap Restart now when the app says Update ready, or close the app completely and open it again.';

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
describe('the four releases of 2026-11-02 night: order, status and dates', () => {
  it('are published once each, as revision 1, at the top in date order, above the web fixes release', () => {
    for (const id of NEW_IDS) {
      expect(
        RELEASES.filter((r) => r.id === id),
        id,
      ).toHaveLength(1);
      expect(byId(id).status, id).toBe('published');
      expect(byId(id).revision, id).toBe(1);
      expect(byId(id).withdrawnNote, id).toBeUndefined();
    }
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
    // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES.slice(39, 44)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(40, 45)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(41, 46)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(42, 47)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(43, 48)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: .slice(30, 35)): the Blocked activity release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(47, 52)): the phone large text release is published at the top, below the Liquid Glass draft, and is read with the newer releases, so every position below it and every count of the reads taken moves up by one.
    // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(48, 53)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: earlier positions, lists and reads): the upload checks release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(50, 55)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(51, 56)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: one place higher): the phone item photos release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: earlier positions, lists and reads): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: earlier positions, lists and reads): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(92, 97)): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
    // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES.slice(139, 144).map((r) => r.id)).toEqual([...NEW_IDS, WEB_FIXES_ID]);
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: EXPORT_ID): the S2 release is published after it, at the top, the newest published release.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: S2_ID): the count sheet release is published after it, at the top, the newest published release.
    // Re-pinned by feat/order-add-all (2026-11-10; was: COUNT_SHEET_ID): the Add all release is published after it, at the top, the newest published release.
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: ADD_ALL_ID): the returns request and names release is published after it, at the top, the newest published release.
    // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: the returns request and names release, the newest published): the phone appearance and returns release is published later, at the top, directly below the Liquid Glass draft.
    expect(RELEASES.find((r) => r.status === 'published')?.id).toBe(
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: the phone appearance and returns release): the Release count release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: the Release count release): the emailed links release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: the emailed links release): the phone authenticator code release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: the phone authenticator code release): the order request alerts release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: the order request alerts release): the phone screens by access release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: the phone screens by access release): the count read rule release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: the count read rule release): the settings release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: the settings release): the navigation release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: the navigation release): the invitation audit release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: the invitation audit release): the API key audit release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: the API key audit release): the authenticator set-up release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: the authenticator set-up release): the delete account release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: the delete account release): the Integrations and schedule event release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: the Integrations and schedule event release): the emptied fields and schedule completion release is published after it, at the top, the newest published release.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: the emptied fields and schedule completion release): the Low + critical pages and list value release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: the Low + critical pages and list value release): the receiving release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: the receiving release): the export, receipt and access release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: the export, receipt and access release): the count start access check release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: 'count-start-access-check-2026-11'): the phone authenticator set-up release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: 'phone-authenticator-set-up-2026-11'): the Blocked activity release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: without it): the phone large text release is published later, at the top, and reaches every member (its one entry has no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
      // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: the phone large text release): the recovery code release is published at the top, below the Liquid Glass draft, so it is the first published release.
      // Re-pinned by docs/whats-new-upload-checks (2026-11-28; was: the recovery code release): the upload checks release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so it is the newest published release.
      // Re-pinned by docs/whats-new-phone-photos (2026-11-30; was: 'upload-messages-2026-11'): the phone item photos release is published at the top, below the Liquid Glass draft, so it is the newest published release.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: the phone release as the newest published release): the PO import review release is published above it.
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: the PO import review release as the newest): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is the newest here.
      'phone-count-done-and-scan-way-back-2026-12',
    );
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual([
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: the filtered counts phone release as the second draft): it is published, and the N93 phone draft is the one draft after the Liquid Glass placeholder.
      'liquid-glass-2026-11',
      // Re-pinned by wn/phone-n93-published (2026-12-10; was: the N93 phone draft as the one draft after the Liquid Glass placeholder): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so it is published and only the placeholder is a draft.
    ]);
  });

  it('are dated in the past on a whole minute, each after its change went live, and after every release below', () => {
    const at = (id: string) => Date.parse(byId(id).publishedAt);
    for (const id of NEW_IDS) {
      expect(byId(id).publishedAt, id).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
      expect(at(id), id).toBeLessThanOrEqual(Date.now());
    }
    // #446 went live at 23:45:39Z.
    expect(at(EXPORT_ID)).toBeGreaterThan(Date.parse('2026-11-02T23:45:39Z'));
    // The phone update was published about 23:05Z and launched on iOS at 23:09Z.
    expect(at(PHONE_ID)).toBeGreaterThanOrEqual(Date.parse('2026-11-02T23:10:00Z'));
    // #481 went live at 22:55:57Z, #470 at 21:37:13Z.
    expect(at(MESSAGES_ID)).toBeGreaterThan(Date.parse('2026-11-02T22:55:57Z'));
    expect(at(MESSAGES_ID)).toBeGreaterThan(Date.parse('2026-11-02T21:37:13Z'));
    // #483 went live at 22:28:58Z.
    expect(at(QW1_ID)).toBeGreaterThan(Date.parse('2026-11-02T22:28:58Z'));
    for (let i = 0; i < NEW_IDS.length; i += 1) {
      // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: every pinned position one place higher): the S2 release is published at the top, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: every pinned position one place higher): the count sheet release is published at the top, so every position below it moves down by one.
      // Re-pinned by feat/order-add-all (2026-11-10; was: i + 3): the Add all release is published at the top, so every position below it moves down by one.
      // Re-pinned by lg/s5-flag-home (2026-11-09; was: every pinned position one place higher): the Liquid Glass release is held as a draft at the top until G5, so every position below it moves down by one.
      // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: i + 5): the returns request and names release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: i + 6): the phone appearance and returns release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: i + 7): the Release count, AI Assistant and not found releases are published at the top, so every position below them moves down by three.
      // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: i + 10): the emailed links release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: i + 11): the phone authenticator code and access check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
      // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: i + 13): the order request alerts release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: i + 14): the phone screens by access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: i + 15): the count read rule and email change releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: i + 17): the settings and module check releases are published at the top, below the Liquid Glass draft, so every position below them moves down by two.
      // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: i + 19): the navigation release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: RELEASES.slice(i + 26)): the invitation audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: RELEASES.slice(i + 27)): the API key audit release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: every pinned position one place higher): the authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: every pinned position one place higher): the delete account release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: every pinned position one place higher): the Integrations and schedule event release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: RELEASES.slice(i + 31)): the emptied fields and schedule completion release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: RELEASES.slice(i + 32)): the Low + critical pages and list value release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: RELEASES.slice(i + 33)): the receiving release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: RELEASES.slice(i + 34)): the export, receipt and access release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: RELEASES.slice(i + 35)): the count start access check release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: RELEASES.slice(i + 36)): the phone authenticator set-up release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-phone-large-text (2026-11-23; was: RELEASES.slice(i + 40)): the phone large text release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(i + 41)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      for (const r of // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: RELEASES.slice(i + 72)): the recovery code release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: RELEASES.slice(i + 43)): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-policy-signoff (2026-11-28; was: RELEASES.slice(i + 44)): the policy sign-off release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: RELEASES.slice(i + 49)): the PO import number release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
      // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: one fewer): the maintenance photos link release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every count of the reads taken moves up by one.
      // Re-pinned by docs/whats-new-paused-key-list (2026-12-02; was: RELEASES.slice(i + 58)): the paused key list release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by docs/whats-new-picture-limits (2026-12-03; was: RELEASES.slice(i + 59)): the photo uploads release is published at the top, below the Liquid Glass draft, so every position below it moves down by one.
      // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES.slice(i + 93)): two releases sit above these (the PO import review release and the filtered counts phone release moves, with the N93 draft), so every position moves down by two.
      RELEASES.slice(i + 140)) {
        expect(at(NEW_IDS[i]!), `${NEW_IDS[i]} after ${r.id}`).toBeGreaterThan(
          Date.parse(r.publishedAt),
        );
      }
    }
  });

  it('are in the fingerprint, so publishing them changes what clients observe', () => {
    for (const id of NEW_IDS) {
      expect(registryFingerprint(RELEASES)).toContain(`${id}@1:published`);
    }
  });

  it('answer the four questions in each entry, with reachable links and no draft words', () => {
    for (const id of NEW_IDS) {
      expectFourAnswers(byId(id));
      expectLinksReachable(byId(id));
      expect(byId(id).audience, id).toBeUndefined();
      const text = readerText(byId(id)).join(' ');
      expect(text, id).not.toMatch(/\bbook(ed)? (qty|quantity|quantities|corrected)\b/i);
      expect(text, id).not.toMatch(/!|guarantee|verified|instantly/i);
    }
  });

  it('is the notice in date order for an owner, and the three that reach every member come first for a member', () => {
    // Re-pinned by docs/whatsnew-returns-1112 (2026-11-12; was: each read set without it): the returns request and names release is published later, at the top, and reaches an owner, so it is read first in each set, and the notice each set leads to is the one this test checked before. It does not reach a member with no permission, whose first notice is unchanged.
    // Re-pinned by docs/whats-new-2026-11-05 (2026-11-05; was: each read set without it): the S2 release is published later, at the top, and reaches an owner, so it is read first in each set, and the notice each set leads to is the one this test checked before.
    // Re-pinned by docs/whats-new-count-sheet-long-names (2026-11-10; was: each read set without it): the count sheet release is published later, at the top, and reaches an owner, so it is read first in each set, and the notice each set leads to is the one this test checked before.
    // Re-pinned by feat/order-add-all (2026-11-10; was: each read set without it): the Add all release is published later, at the top, and reaches an owner, so it is read first in each set, and the notice each set leads to is the one this test checked before. It does not reach a member with no permission, whose first notice is unchanged.
    expect(
      buildReleaseList(
        RELEASES,
        everyone,
        // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member, so it is read first in each set.
        [
          // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), so it is read or seen with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers where those modules are on and whoever can manage the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
          // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
          // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so its read comes first.
          read('phone-count-done-and-scan-way-back-2026-12'), read('phone-long-counts-open-quickly-2026-12'), read('phone-long-lists-and-adjustments-2026-12'), read('report-pdfs-faster-2026-12'), read('reports-count-every-row-2026-12'), read('item-forms-offer-your-charters-2026-12'), read('phone-reinstall-asks-for-sign-in-2026-12'), read('long-lists-load-more-2026-12'), read('public-order-lists-and-rental-orders-2026-12'), read('purchase-order-received-line-by-line-2026-12'), read('authenticator-changes-are-emailed-2026-12'), read('tracking-page-return-button-for-older-orders-2026-12'), read('assign-delivery-list-skips-disabled-members-2026-12'), read('phone-order-load-error-try-again-2026-12'), read('phone-receive-every-line-and-scan-notice-2026-12'), read('purchase-order-lines-and-import-re-parse-2026-12'), read('phone-order-photos-and-import-review-lines-2026-12'), read('long-lists-imports-and-the-public-order-form-2026-12'), read('exports-photos-accounts-counts-and-background-tabs-2026-12'), read('item-boxes-on-five-screens-search-all-items-2026-12'), read('authenticator-set-up-list-on-team-page-and-phone-2026-12'), read('pending-invitations-shown-to-people-who-hold-invite-members-2026-12'), read('authenticator-code-asked-before-any-organization-data-2026-12'), read('phone-sign-in-notice-help-desk-view-and-export-files-2026-12'), read('joining-from-an-invitation-confirms-an-emailed-code-2026-12'), read('invitation-limits-photo-identification-limit-and-public-link-access-2026-12'), read('phone-email-status-workspace-removal-and-proof-of-delivery-2026-12'), read('return-links-signature-photos-schedule-and-warehouse-limits-2026-12'), read('view-permission-and-charter-saves-2026-12'), read('phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12'), read('procedure-video-and-delivery-map-fixes-2026-12'), read('items-and-books-preview-photos-follow-the-mouse-2026-12'), read('failed-page-reads-show-in-the-page-2026-12'), read('keyboard-focus-and-upload-boxes-2026-12'), read('po-import-picker-and-rack-grid-long-names-2026-12'), read('single-label-prints-at-the-avery-first-label-2026-12'), read('item-page-head-fits-narrow-windows-2026-12'), read('low-stock-alert-switch-works-2026-12'), read('avery-sheet-labels-print-in-the-sheet-positions-2026-12'), read('phone-select-bar-more-at-the-largest-text-sizes-2026-12'), read('notice-print-and-label-sheet-pages-2026-12'), read('phone-sign-out-ends-this-phone-only-2026-12'), read('rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12'), read('notification-switches-stop-in-app-and-push-2026-12'), read('portal-says-when-access-could-not-be-checked-2026-12'), read('phone-grid-one-column-at-the-largest-text-sizes-2026-12'), read('po-import-long-descriptions-2026-12'), read('phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12'), read('phone-filtered-counts-2026-12'), read('cost-history-days-portal-orders-and-count-alerts-2026-12'), read('printed-pdf-dates-and-count-sheet-parts-2026-12'), read('size-receive-headings-link-removal-and-count-sheet-speed-2026-12'), read('filtered-cycle-counts-2026-12'), read('rack-grid-2026-12'), read('phone-1-5-0-grid-racks-and-offline-order-2026-12'), read('phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12'), read('sports-size-fields-and-stale-tab-downloads-2026-12'), read('items-sites-returns-and-plain-messages-2026-12'), read('phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12'), read('database-changes-and-afternoon-fixes-2026-12'), read('sign-in-search-and-reports-2026-12'), read('buttons-tiles-time-zones-and-keyboard-2026-12'), read('plain-refusals-and-warehouse-access-check-2026-12'), read('security-settings-messages-and-page-rules-2026-12'), read('messages-organization-and-permission-rules-2026-12'), read('menus-and-messages-follow-access-2026-12'), read('settings-ask-first-and-plainer-words-2026-12'), read('team-removal-and-resend-2026-12'), read('clearer-confirmations-and-messages-2026-12'), read('cycle-count-access-2026-12'), read('phone-delete-account-and-ipad-cards-2026-12'), read('email-change-own-record-2026-12'), read('ai-assistant-chat-on-screen-2026-11'), read('web-list-limits-2026-12'), read('web-small-fixes-b158-2026-12'), read('picking-permissions-and-messages-2026-12'), read('phone-tour-and-sign-out-2026-12'), read('phone-workspace-and-sign-in-2026-12'), read('phone-rack-choice-2026-12'), read('picking-racks-shown-first-2026-12'), read('picking-rack-choice-2026-12'), read('phone-workspaces-and-unsent-work-2026-12'), read('purchase-order-access-2026-12'), read('phone-sync-label-2026-12'), read('clearer-refusals-and-audit-details-2026-12'), read('admin-screens-follow-permissions-2026-12'), read('picture-upload-limits-2026-12'), read('api-key-paused-by-stockpilot-2026-12'), read('phone-lists-text-size-2026-12'), read('clearer-error-messages-2026-12'), read('count-screen-large-text-2026-12'), read('sign-in-alert-network-mark-2026-12'), read('count-notes-and-maintenance-2026-12'), read('crate-on-rack-and-assistant-2026-12'), read('stock-entry-guards-2026-12'), read('maintenance-photos-link-2026-12'), read('po-import-keeps-number-2026-11'), read('bundle-component-search-2026-11'), read('phone-item-photos-2026-11'), read('upload-messages-2026-11'),
          read('policy-sign-off-phone-2026-11'),
          read('policy-sign-off-2026-11'),
          read('vendor-risk-reviews-2026-11'),
          read('upload-checks-2026-11'),
          read('recovery-code-signs-out-other-devices-2026-11'),
          read('phone-large-text-2026-11'),
          read('sign-in-alerts-2026-11'),
          read('blocked-activity-current-password-and-set-up-code-2026-11'),
          read('blocked-activity-2026-11'),
          read('phone-authenticator-set-up-2026-11'),
          // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          read('count-start-access-check-2026-11'),
          read('export-receipt-access-fixes-2026-11'),
          // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: without it): the receiving release is published later, at the top, and reaches whoever can open a purchase order where Receiving is on (owners, admins, managers, staff and viewers by default), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          read('receiving-shown-to-managers-2026-11'),
          read('low-critical-pages-and-list-value-2026-11'),
          read('emptied-fields-and-schedule-completion-2026-11'),
          read('connection-and-schedule-messages-2026-11'),
          read('delete-account-confirm-2026-11'),
          read('authenticator-set-up-first-2026-11'),
          read('api-key-audit-2026-11'),
          read('invitation-audit-2026-11'),
          read('navigation-keeps-choices-2026-11'),
          read('settings-not-loaded-2026-11'),
          read('module-check-try-again-2026-11'),
          read('count-read-rule-2026-11'),
          read('email-change-expired-2026-11'),
          read('phone-screens-by-access-2026-11'),
          read('order-request-alerts-follow-approve-2026-11'),
          read('phone-authenticator-code-2026-11'),
          read('phone-access-check-retry-2026-11'),
          read('emailed-links-name-their-account-2026-11'),
          read('cycle-count-already-released-2026-11'),
          read('ai-assistant-plain-words-2026-11'),
          read('changes-that-did-not-happen-2026-11'),
          read(PHONE_APPEARANCE_ID),
          read(RETURNS_REQUEST_ID),
          read(ADD_ALL_ID),
          read(COUNT_SHEET_ID),
          read(S2_ID),
        ],
        null,
      ).latestUnread?.id,
    ).toBe(EXPORT_ID);
    expect(
      buildReleaseList(
        RELEASES,
        everyone,
        [
          // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member (its Appearance entry has no audience), so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
          // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), so it is read or seen with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers where those modules are on and whoever can manage the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
          // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
          // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so its read comes first.
          read('phone-count-done-and-scan-way-back-2026-12'), read('phone-long-counts-open-quickly-2026-12'), read('phone-long-lists-and-adjustments-2026-12'), read('report-pdfs-faster-2026-12'), read('reports-count-every-row-2026-12'), read('item-forms-offer-your-charters-2026-12'), read('phone-reinstall-asks-for-sign-in-2026-12'), read('long-lists-load-more-2026-12'), read('public-order-lists-and-rental-orders-2026-12'), read('purchase-order-received-line-by-line-2026-12'), read('authenticator-changes-are-emailed-2026-12'), read('tracking-page-return-button-for-older-orders-2026-12'), read('assign-delivery-list-skips-disabled-members-2026-12'), read('phone-order-load-error-try-again-2026-12'), read('phone-receive-every-line-and-scan-notice-2026-12'), read('purchase-order-lines-and-import-re-parse-2026-12'), read('phone-order-photos-and-import-review-lines-2026-12'), read('long-lists-imports-and-the-public-order-form-2026-12'), read('exports-photos-accounts-counts-and-background-tabs-2026-12'), read('item-boxes-on-five-screens-search-all-items-2026-12'), read('authenticator-set-up-list-on-team-page-and-phone-2026-12'), read('pending-invitations-shown-to-people-who-hold-invite-members-2026-12'), read('authenticator-code-asked-before-any-organization-data-2026-12'), read('phone-sign-in-notice-help-desk-view-and-export-files-2026-12'), read('joining-from-an-invitation-confirms-an-emailed-code-2026-12'), read('invitation-limits-photo-identification-limit-and-public-link-access-2026-12'), read('phone-email-status-workspace-removal-and-proof-of-delivery-2026-12'), read('return-links-signature-photos-schedule-and-warehouse-limits-2026-12'), read('view-permission-and-charter-saves-2026-12'), read('phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12'), read('procedure-video-and-delivery-map-fixes-2026-12'), read('items-and-books-preview-photos-follow-the-mouse-2026-12'), read('failed-page-reads-show-in-the-page-2026-12'), read('keyboard-focus-and-upload-boxes-2026-12'), read('po-import-picker-and-rack-grid-long-names-2026-12'), read('single-label-prints-at-the-avery-first-label-2026-12'), read('item-page-head-fits-narrow-windows-2026-12'), read('low-stock-alert-switch-works-2026-12'), read('avery-sheet-labels-print-in-the-sheet-positions-2026-12'), read('phone-select-bar-more-at-the-largest-text-sizes-2026-12'), read('notice-print-and-label-sheet-pages-2026-12'), read('phone-sign-out-ends-this-phone-only-2026-12'), read('rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12'), read('notification-switches-stop-in-app-and-push-2026-12'), read('portal-says-when-access-could-not-be-checked-2026-12'), read('phone-grid-one-column-at-the-largest-text-sizes-2026-12'), read('po-import-long-descriptions-2026-12'), read('phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12'), read('phone-filtered-counts-2026-12'), read('cost-history-days-portal-orders-and-count-alerts-2026-12'), read('printed-pdf-dates-and-count-sheet-parts-2026-12'), read('size-receive-headings-link-removal-and-count-sheet-speed-2026-12'), read('filtered-cycle-counts-2026-12'), read('rack-grid-2026-12'), read('phone-1-5-0-grid-racks-and-offline-order-2026-12'), read('phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12'), read('sports-size-fields-and-stale-tab-downloads-2026-12'), read('items-sites-returns-and-plain-messages-2026-12'), read('phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12'), read('database-changes-and-afternoon-fixes-2026-12'), read('sign-in-search-and-reports-2026-12'), read('buttons-tiles-time-zones-and-keyboard-2026-12'), read('plain-refusals-and-warehouse-access-check-2026-12'), read('security-settings-messages-and-page-rules-2026-12'), read('messages-organization-and-permission-rules-2026-12'), read('menus-and-messages-follow-access-2026-12'), read('settings-ask-first-and-plainer-words-2026-12'), read('team-removal-and-resend-2026-12'), read('clearer-confirmations-and-messages-2026-12'), read('cycle-count-access-2026-12'), read('phone-delete-account-and-ipad-cards-2026-12'), read('email-change-own-record-2026-12'), read('ai-assistant-chat-on-screen-2026-11'), read('web-list-limits-2026-12'), read('web-small-fixes-b158-2026-12'), read('picking-permissions-and-messages-2026-12'), read('phone-tour-and-sign-out-2026-12'), read('phone-workspace-and-sign-in-2026-12'), read('phone-rack-choice-2026-12'), read('picking-racks-shown-first-2026-12'), read('picking-rack-choice-2026-12'), read('phone-workspaces-and-unsent-work-2026-12'), read('purchase-order-access-2026-12'), read('phone-sync-label-2026-12'), read('clearer-refusals-and-audit-details-2026-12'), read('admin-screens-follow-permissions-2026-12'), read('picture-upload-limits-2026-12'), read('api-key-paused-by-stockpilot-2026-12'), read('phone-lists-text-size-2026-12'), read('clearer-error-messages-2026-12'), read('count-screen-large-text-2026-12'), read('sign-in-alert-network-mark-2026-12'), read('count-notes-and-maintenance-2026-12'), read('crate-on-rack-and-assistant-2026-12'), read('stock-entry-guards-2026-12'), read('maintenance-photos-link-2026-12'), read('po-import-keeps-number-2026-11'), read('bundle-component-search-2026-11'), read('phone-item-photos-2026-11'), read('upload-messages-2026-11'),
          read('policy-sign-off-phone-2026-11'),
          read('policy-sign-off-2026-11'),
          read('vendor-risk-reviews-2026-11'),
          read('upload-checks-2026-11'),
          read('recovery-code-signs-out-other-devices-2026-11'),
          read('phone-large-text-2026-11'),
          read('sign-in-alerts-2026-11'),
          read('blocked-activity-current-password-and-set-up-code-2026-11'),
          read('blocked-activity-2026-11'),
          read('phone-authenticator-set-up-2026-11'),
          // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          read('count-start-access-check-2026-11'),
          read('export-receipt-access-fixes-2026-11'),
          // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: without it): the receiving release is published later, at the top, and reaches whoever can open a purchase order where Receiving is on (owners, admins, managers, staff and viewers by default), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          read('receiving-shown-to-managers-2026-11'),
          read('low-critical-pages-and-list-value-2026-11'),
          read('emptied-fields-and-schedule-completion-2026-11'),
          read('connection-and-schedule-messages-2026-11'),
          read('delete-account-confirm-2026-11'),
          read('authenticator-set-up-first-2026-11'),
          read('api-key-audit-2026-11'),
          read('invitation-audit-2026-11'),
          read('navigation-keeps-choices-2026-11'),
          read('settings-not-loaded-2026-11'),
          read('module-check-try-again-2026-11'),
          read('count-read-rule-2026-11'),
          read('email-change-expired-2026-11'),
          read('phone-screens-by-access-2026-11'),
          read('order-request-alerts-follow-approve-2026-11'),
          read('phone-authenticator-code-2026-11'),
          read('phone-access-check-retry-2026-11'),
          read('emailed-links-name-their-account-2026-11'),
          read('cycle-count-already-released-2026-11'),
          read('ai-assistant-plain-words-2026-11'),
          read('changes-that-did-not-happen-2026-11'),
          read(PHONE_APPEARANCE_ID),
          read(RETURNS_REQUEST_ID),
          read(ADD_ALL_ID),
          read(COUNT_SHEET_ID),
          read(S2_ID),
          read(EXPORT_ID),
        ],
        null,
      ).latestUnread?.id,
    ).toBe(PHONE_ID);
    expect(
      buildReleaseList(
        RELEASES,
        everyone,
        [
          // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member (its Appearance entry has no audience), so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
          // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), so it is read or seen with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers where those modules are on and whoever can manage the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
          // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
          // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so its read comes first.
          read('phone-count-done-and-scan-way-back-2026-12'), read('phone-long-counts-open-quickly-2026-12'), read('phone-long-lists-and-adjustments-2026-12'), read('report-pdfs-faster-2026-12'), read('reports-count-every-row-2026-12'), read('item-forms-offer-your-charters-2026-12'), read('phone-reinstall-asks-for-sign-in-2026-12'), read('long-lists-load-more-2026-12'), read('public-order-lists-and-rental-orders-2026-12'), read('purchase-order-received-line-by-line-2026-12'), read('authenticator-changes-are-emailed-2026-12'), read('tracking-page-return-button-for-older-orders-2026-12'), read('assign-delivery-list-skips-disabled-members-2026-12'), read('phone-order-load-error-try-again-2026-12'), read('phone-receive-every-line-and-scan-notice-2026-12'), read('purchase-order-lines-and-import-re-parse-2026-12'), read('phone-order-photos-and-import-review-lines-2026-12'), read('long-lists-imports-and-the-public-order-form-2026-12'), read('exports-photos-accounts-counts-and-background-tabs-2026-12'), read('item-boxes-on-five-screens-search-all-items-2026-12'), read('authenticator-set-up-list-on-team-page-and-phone-2026-12'), read('pending-invitations-shown-to-people-who-hold-invite-members-2026-12'), read('authenticator-code-asked-before-any-organization-data-2026-12'), read('phone-sign-in-notice-help-desk-view-and-export-files-2026-12'), read('joining-from-an-invitation-confirms-an-emailed-code-2026-12'), read('invitation-limits-photo-identification-limit-and-public-link-access-2026-12'), read('phone-email-status-workspace-removal-and-proof-of-delivery-2026-12'), read('return-links-signature-photos-schedule-and-warehouse-limits-2026-12'), read('view-permission-and-charter-saves-2026-12'), read('phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12'), read('procedure-video-and-delivery-map-fixes-2026-12'), read('items-and-books-preview-photos-follow-the-mouse-2026-12'), read('failed-page-reads-show-in-the-page-2026-12'), read('keyboard-focus-and-upload-boxes-2026-12'), read('po-import-picker-and-rack-grid-long-names-2026-12'), read('single-label-prints-at-the-avery-first-label-2026-12'), read('item-page-head-fits-narrow-windows-2026-12'), read('low-stock-alert-switch-works-2026-12'), read('avery-sheet-labels-print-in-the-sheet-positions-2026-12'), read('phone-select-bar-more-at-the-largest-text-sizes-2026-12'), read('notice-print-and-label-sheet-pages-2026-12'), read('phone-sign-out-ends-this-phone-only-2026-12'), read('rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12'), read('notification-switches-stop-in-app-and-push-2026-12'), read('portal-says-when-access-could-not-be-checked-2026-12'), read('phone-grid-one-column-at-the-largest-text-sizes-2026-12'), read('po-import-long-descriptions-2026-12'), read('phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12'), read('phone-filtered-counts-2026-12'), read('cost-history-days-portal-orders-and-count-alerts-2026-12'), read('printed-pdf-dates-and-count-sheet-parts-2026-12'), read('size-receive-headings-link-removal-and-count-sheet-speed-2026-12'), read('filtered-cycle-counts-2026-12'), read('rack-grid-2026-12'), read('phone-1-5-0-grid-racks-and-offline-order-2026-12'), read('phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12'), read('sports-size-fields-and-stale-tab-downloads-2026-12'), read('items-sites-returns-and-plain-messages-2026-12'), read('phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12'), read('database-changes-and-afternoon-fixes-2026-12'), read('sign-in-search-and-reports-2026-12'), read('buttons-tiles-time-zones-and-keyboard-2026-12'), read('plain-refusals-and-warehouse-access-check-2026-12'), read('security-settings-messages-and-page-rules-2026-12'), read('messages-organization-and-permission-rules-2026-12'), read('menus-and-messages-follow-access-2026-12'), read('settings-ask-first-and-plainer-words-2026-12'), read('team-removal-and-resend-2026-12'), read('clearer-confirmations-and-messages-2026-12'), read('cycle-count-access-2026-12'), read('phone-delete-account-and-ipad-cards-2026-12'), read('email-change-own-record-2026-12'), read('ai-assistant-chat-on-screen-2026-11'), read('web-list-limits-2026-12'), read('web-small-fixes-b158-2026-12'), read('picking-permissions-and-messages-2026-12'), read('phone-tour-and-sign-out-2026-12'), read('phone-workspace-and-sign-in-2026-12'), read('phone-rack-choice-2026-12'), read('picking-racks-shown-first-2026-12'), read('picking-rack-choice-2026-12'), read('phone-workspaces-and-unsent-work-2026-12'), read('purchase-order-access-2026-12'), read('phone-sync-label-2026-12'), read('clearer-refusals-and-audit-details-2026-12'), read('admin-screens-follow-permissions-2026-12'), read('picture-upload-limits-2026-12'), read('api-key-paused-by-stockpilot-2026-12'), read('phone-lists-text-size-2026-12'), read('clearer-error-messages-2026-12'), read('count-screen-large-text-2026-12'), read('sign-in-alert-network-mark-2026-12'), read('count-notes-and-maintenance-2026-12'), read('crate-on-rack-and-assistant-2026-12'), read('stock-entry-guards-2026-12'), read('maintenance-photos-link-2026-12'), read('po-import-keeps-number-2026-11'), read('bundle-component-search-2026-11'), read('phone-item-photos-2026-11'), read('upload-messages-2026-11'),
          read('policy-sign-off-phone-2026-11'),
          read('policy-sign-off-2026-11'),
          read('vendor-risk-reviews-2026-11'),
          read('upload-checks-2026-11'),
          read('recovery-code-signs-out-other-devices-2026-11'),
          read('phone-large-text-2026-11'),
          read('sign-in-alerts-2026-11'),
          read('blocked-activity-current-password-and-set-up-code-2026-11'),
          read('blocked-activity-2026-11'),
          read('phone-authenticator-set-up-2026-11'),
          // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          read('count-start-access-check-2026-11'),
          read('export-receipt-access-fixes-2026-11'),
          // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: without it): the receiving release is published later, at the top, and reaches whoever can open a purchase order where Receiving is on (owners, admins, managers, staff and viewers by default), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          read('receiving-shown-to-managers-2026-11'),
          read('low-critical-pages-and-list-value-2026-11'),
          read('emptied-fields-and-schedule-completion-2026-11'),
          read('connection-and-schedule-messages-2026-11'),
          read('delete-account-confirm-2026-11'),
          read('authenticator-set-up-first-2026-11'),
          read('api-key-audit-2026-11'),
          read('invitation-audit-2026-11'),
          read('navigation-keeps-choices-2026-11'),
          read('settings-not-loaded-2026-11'),
          read('module-check-try-again-2026-11'),
          read('count-read-rule-2026-11'),
          read('email-change-expired-2026-11'),
          read('phone-screens-by-access-2026-11'),
          read('order-request-alerts-follow-approve-2026-11'),
          read('phone-authenticator-code-2026-11'),
          read('phone-access-check-retry-2026-11'),
          read('emailed-links-name-their-account-2026-11'),
          read('cycle-count-already-released-2026-11'),
          read('ai-assistant-plain-words-2026-11'),
          read('changes-that-did-not-happen-2026-11'),
          read(PHONE_APPEARANCE_ID),
          read(RETURNS_REQUEST_ID),
          read(ADD_ALL_ID),
          read(COUNT_SHEET_ID),
          read(S2_ID),
          read(EXPORT_ID),
          read(PHONE_ID),
        ],
        null,
      ).latestUnread?.id,
    ).toBe(MESSAGES_ID);
    expect(
      buildReleaseList(
        RELEASES,
        everyone,
        [
          // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is published later, at the top, and reaches every member (its Appearance entry has no audience), so it is read, seen or listed with the newer releases, and every older notice these lead to is the one each test checked before.
          // Re-pinned by docs/whats-new-2026-11-13 (2026-11-13; was: without them): the Release count, AI Assistant and not found releases are published later, at the top, and reach an owner with every permission and module, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: without it): the emailed links release is published later, at the top, and reaches every member (it has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: without them): the phone authenticator code and access check releases are published later, at the top; the authenticator code release reaches every member and the access check release reaches whoever can adjust stock, check out rentals or escalate exceptions, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-order-request-alerts (2026-11-14; was: without it): the order request alerts release is published later, at the top, and reaches owners, admins and managers where Orders is on and, where the AI module is on too, whoever can open Today's briefing, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), so it is read or seen with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers where those modules are on and whoever can manage the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
          // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
          // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so its read comes first.
          read('phone-count-done-and-scan-way-back-2026-12'), read('phone-long-counts-open-quickly-2026-12'), read('phone-long-lists-and-adjustments-2026-12'), read('report-pdfs-faster-2026-12'), read('reports-count-every-row-2026-12'), read('item-forms-offer-your-charters-2026-12'), read('phone-reinstall-asks-for-sign-in-2026-12'), read('long-lists-load-more-2026-12'), read('public-order-lists-and-rental-orders-2026-12'), read('purchase-order-received-line-by-line-2026-12'), read('authenticator-changes-are-emailed-2026-12'), read('tracking-page-return-button-for-older-orders-2026-12'), read('assign-delivery-list-skips-disabled-members-2026-12'), read('phone-order-load-error-try-again-2026-12'), read('phone-receive-every-line-and-scan-notice-2026-12'), read('purchase-order-lines-and-import-re-parse-2026-12'), read('phone-order-photos-and-import-review-lines-2026-12'), read('long-lists-imports-and-the-public-order-form-2026-12'), read('exports-photos-accounts-counts-and-background-tabs-2026-12'), read('item-boxes-on-five-screens-search-all-items-2026-12'), read('authenticator-set-up-list-on-team-page-and-phone-2026-12'), read('pending-invitations-shown-to-people-who-hold-invite-members-2026-12'), read('authenticator-code-asked-before-any-organization-data-2026-12'), read('phone-sign-in-notice-help-desk-view-and-export-files-2026-12'), read('joining-from-an-invitation-confirms-an-emailed-code-2026-12'), read('invitation-limits-photo-identification-limit-and-public-link-access-2026-12'), read('phone-email-status-workspace-removal-and-proof-of-delivery-2026-12'), read('return-links-signature-photos-schedule-and-warehouse-limits-2026-12'), read('view-permission-and-charter-saves-2026-12'), read('phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12'), read('procedure-video-and-delivery-map-fixes-2026-12'), read('items-and-books-preview-photos-follow-the-mouse-2026-12'), read('failed-page-reads-show-in-the-page-2026-12'), read('keyboard-focus-and-upload-boxes-2026-12'), read('po-import-picker-and-rack-grid-long-names-2026-12'), read('single-label-prints-at-the-avery-first-label-2026-12'), read('item-page-head-fits-narrow-windows-2026-12'), read('low-stock-alert-switch-works-2026-12'), read('avery-sheet-labels-print-in-the-sheet-positions-2026-12'), read('phone-select-bar-more-at-the-largest-text-sizes-2026-12'), read('notice-print-and-label-sheet-pages-2026-12'), read('phone-sign-out-ends-this-phone-only-2026-12'), read('rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12'), read('notification-switches-stop-in-app-and-push-2026-12'), read('portal-says-when-access-could-not-be-checked-2026-12'), read('phone-grid-one-column-at-the-largest-text-sizes-2026-12'), read('po-import-long-descriptions-2026-12'), read('phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12'), read('phone-filtered-counts-2026-12'), read('cost-history-days-portal-orders-and-count-alerts-2026-12'), read('printed-pdf-dates-and-count-sheet-parts-2026-12'), read('size-receive-headings-link-removal-and-count-sheet-speed-2026-12'), read('filtered-cycle-counts-2026-12'), read('rack-grid-2026-12'), read('phone-1-5-0-grid-racks-and-offline-order-2026-12'), read('phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12'), read('sports-size-fields-and-stale-tab-downloads-2026-12'), read('items-sites-returns-and-plain-messages-2026-12'), read('phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12'), read('database-changes-and-afternoon-fixes-2026-12'), read('sign-in-search-and-reports-2026-12'), read('buttons-tiles-time-zones-and-keyboard-2026-12'), read('plain-refusals-and-warehouse-access-check-2026-12'), read('security-settings-messages-and-page-rules-2026-12'), read('messages-organization-and-permission-rules-2026-12'), read('menus-and-messages-follow-access-2026-12'), read('settings-ask-first-and-plainer-words-2026-12'), read('team-removal-and-resend-2026-12'), read('clearer-confirmations-and-messages-2026-12'), read('cycle-count-access-2026-12'), read('phone-delete-account-and-ipad-cards-2026-12'), read('email-change-own-record-2026-12'), read('ai-assistant-chat-on-screen-2026-11'), read('web-list-limits-2026-12'), read('web-small-fixes-b158-2026-12'), read('picking-permissions-and-messages-2026-12'), read('phone-tour-and-sign-out-2026-12'), read('phone-workspace-and-sign-in-2026-12'), read('phone-rack-choice-2026-12'), read('picking-racks-shown-first-2026-12'), read('picking-rack-choice-2026-12'), read('phone-workspaces-and-unsent-work-2026-12'), read('purchase-order-access-2026-12'), read('phone-sync-label-2026-12'), read('clearer-refusals-and-audit-details-2026-12'), read('admin-screens-follow-permissions-2026-12'), read('picture-upload-limits-2026-12'), read('api-key-paused-by-stockpilot-2026-12'), read('phone-lists-text-size-2026-12'), read('clearer-error-messages-2026-12'), read('count-screen-large-text-2026-12'), read('sign-in-alert-network-mark-2026-12'), read('count-notes-and-maintenance-2026-12'), read('crate-on-rack-and-assistant-2026-12'), read('stock-entry-guards-2026-12'), read('maintenance-photos-link-2026-12'), read('po-import-keeps-number-2026-11'), read('bundle-component-search-2026-11'), read('phone-item-photos-2026-11'), read('upload-messages-2026-11'),
          read('policy-sign-off-phone-2026-11'),
          read('policy-sign-off-2026-11'),
          read('vendor-risk-reviews-2026-11'),
          read('upload-checks-2026-11'),
          read('recovery-code-signs-out-other-devices-2026-11'),
          read('phone-large-text-2026-11'),
          read('sign-in-alerts-2026-11'),
          read('blocked-activity-current-password-and-set-up-code-2026-11'),
          read('blocked-activity-2026-11'),
          read('phone-authenticator-set-up-2026-11'),
          // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          read('count-start-access-check-2026-11'),
          read('export-receipt-access-fixes-2026-11'),
          // Re-pinned by docs/whats-new-receiving-shown-to-managers (2026-11-19; was: without it): the receiving release is published later, at the top, and reaches whoever can open a purchase order where Receiving is on (owners, admins, managers, staff and viewers by default), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          read('receiving-shown-to-managers-2026-11'),
          read('low-critical-pages-and-list-value-2026-11'),
          read('emptied-fields-and-schedule-completion-2026-11'),
          read('connection-and-schedule-messages-2026-11'),
          read('delete-account-confirm-2026-11'),
          read('authenticator-set-up-first-2026-11'),
          read('api-key-audit-2026-11'),
          read('invitation-audit-2026-11'),
          read('navigation-keeps-choices-2026-11'),
          read('settings-not-loaded-2026-11'),
          read('module-check-try-again-2026-11'),
          read('count-read-rule-2026-11'),
          read('email-change-expired-2026-11'),
          read('phone-screens-by-access-2026-11'),
          read('order-request-alerts-follow-approve-2026-11'),
          read('phone-authenticator-code-2026-11'),
          read('phone-access-check-retry-2026-11'),
          read('emailed-links-name-their-account-2026-11'),
          read('cycle-count-already-released-2026-11'),
          read('ai-assistant-plain-words-2026-11'),
          read('changes-that-did-not-happen-2026-11'),
          read(PHONE_APPEARANCE_ID),
          read(RETURNS_REQUEST_ID),
          read(ADD_ALL_ID),
          read(COUNT_SHEET_ID),
          read(S2_ID),
          read(EXPORT_ID),
          read(PHONE_ID),
          read(MESSAGES_ID),
        ],
        null,
      ).latestUnread?.id,
    ).toBe(QW1_ID);
    expect(
      buildReleaseList(
        RELEASES,
        everyone,
        // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: without it): the phone appearance and returns release is read first too.
        [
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
          // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), an owner with every permission and module among them, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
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
          PHONE_APPEARANCE_ID,
          RETURNS_REQUEST_ID,
          ADD_ALL_ID,
          COUNT_SHEET_ID,
          S2_ID,
          ...NEW_IDS,
        ].map(read),
        null,
      ).latestUnread?.id,
    ).toBe(WEB_FIXES_ID);
    // Re-pinned by docs/whatsnew-phone-1112 (2026-11-12; was: nothing read): the phone appearance and returns release reaches every member, so a member is told it first and the Export items release once it is read.
    // Re-pinned by docs/whatsnew-emailed-links-1113 (2026-11-13; was: the phone appearance and returns release with nothing read, and the Export items release once it is read): the emailed links release reaches every member, so a member is told it first, the phone appearance and returns release once it is read, and the Export items release once both are read.
    // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member, so it is read or seen first, and the notice this test checks is the one it checked before.
    // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member, so it is read or seen first, and the notice this test checks is the one it checked before.
    // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is read or seen first, and the notice this test checks is the one it checked before.
    // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), so it is read first, and the notice this test checks is the one it checked before.
    // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
    // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
    // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
    // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
    // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so its read comes first.
    expect(buildReleaseList(RELEASES, member, [read('phone-count-done-and-scan-way-back-2026-12'), read('phone-long-counts-open-quickly-2026-12'), read('phone-long-lists-and-adjustments-2026-12'), read('report-pdfs-faster-2026-12'), read('reports-count-every-row-2026-12'), read('item-forms-offer-your-charters-2026-12'), read('phone-reinstall-asks-for-sign-in-2026-12'), read('long-lists-load-more-2026-12'), read('public-order-lists-and-rental-orders-2026-12'), read('purchase-order-received-line-by-line-2026-12'), read('authenticator-changes-are-emailed-2026-12'), read('tracking-page-return-button-for-older-orders-2026-12'), read('assign-delivery-list-skips-disabled-members-2026-12'), read('phone-order-load-error-try-again-2026-12'), read('phone-receive-every-line-and-scan-notice-2026-12'), read('purchase-order-lines-and-import-re-parse-2026-12'), read('phone-order-photos-and-import-review-lines-2026-12'), read('long-lists-imports-and-the-public-order-form-2026-12'), read('exports-photos-accounts-counts-and-background-tabs-2026-12'), read('item-boxes-on-five-screens-search-all-items-2026-12'), read('authenticator-set-up-list-on-team-page-and-phone-2026-12'), read('pending-invitations-shown-to-people-who-hold-invite-members-2026-12'), read('authenticator-code-asked-before-any-organization-data-2026-12'), read('phone-sign-in-notice-help-desk-view-and-export-files-2026-12'), read('joining-from-an-invitation-confirms-an-emailed-code-2026-12'), read('invitation-limits-photo-identification-limit-and-public-link-access-2026-12'), read('phone-email-status-workspace-removal-and-proof-of-delivery-2026-12'), read('return-links-signature-photos-schedule-and-warehouse-limits-2026-12'), read('view-permission-and-charter-saves-2026-12'), read('phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12'), read('procedure-video-and-delivery-map-fixes-2026-12'), read('items-and-books-preview-photos-follow-the-mouse-2026-12'), read('failed-page-reads-show-in-the-page-2026-12'), read('keyboard-focus-and-upload-boxes-2026-12'), read('po-import-picker-and-rack-grid-long-names-2026-12'), read('single-label-prints-at-the-avery-first-label-2026-12'), read('item-page-head-fits-narrow-windows-2026-12'), read('low-stock-alert-switch-works-2026-12'), read('avery-sheet-labels-print-in-the-sheet-positions-2026-12'), read('phone-select-bar-more-at-the-largest-text-sizes-2026-12'), read('notice-print-and-label-sheet-pages-2026-12'), read('phone-sign-out-ends-this-phone-only-2026-12'), read('rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12'), read('notification-switches-stop-in-app-and-push-2026-12'), read('portal-says-when-access-could-not-be-checked-2026-12'), read('phone-grid-one-column-at-the-largest-text-sizes-2026-12'), read('po-import-long-descriptions-2026-12'), read('phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12'), read('phone-filtered-counts-2026-12'), read('cost-history-days-portal-orders-and-count-alerts-2026-12'), read('printed-pdf-dates-and-count-sheet-parts-2026-12'), read('size-receive-headings-link-removal-and-count-sheet-speed-2026-12'), read('filtered-cycle-counts-2026-12'), read('rack-grid-2026-12'), read('phone-1-5-0-grid-racks-and-offline-order-2026-12'), read('phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12'), read('sports-size-fields-and-stale-tab-downloads-2026-12'), read('items-sites-returns-and-plain-messages-2026-12'), read('phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12'), read('database-changes-and-afternoon-fixes-2026-12'), read('sign-in-search-and-reports-2026-12'), read('buttons-tiles-time-zones-and-keyboard-2026-12'), read('plain-refusals-and-warehouse-access-check-2026-12'), read('security-settings-messages-and-page-rules-2026-12'), read('messages-organization-and-permission-rules-2026-12'), read('menus-and-messages-follow-access-2026-12'), read('settings-ask-first-and-plainer-words-2026-12'), read('team-removal-and-resend-2026-12'), read('clearer-confirmations-and-messages-2026-12'), read('cycle-count-access-2026-12'), read('phone-delete-account-and-ipad-cards-2026-12'), read('email-change-own-record-2026-12'), read('ai-assistant-chat-on-screen-2026-11'), read('web-list-limits-2026-12'), read('web-small-fixes-b158-2026-12'), read('picking-permissions-and-messages-2026-12'), read('phone-tour-and-sign-out-2026-12'), read('phone-workspace-and-sign-in-2026-12'), read('phone-rack-choice-2026-12'), read('picking-racks-shown-first-2026-12'), read('picking-rack-choice-2026-12'), read('phone-workspaces-and-unsent-work-2026-12'), read('purchase-order-access-2026-12'), read('phone-sync-label-2026-12'), read('clearer-refusals-and-audit-details-2026-12'), read('admin-screens-follow-permissions-2026-12'), read('picture-upload-limits-2026-12'), read('api-key-paused-by-stockpilot-2026-12'), read('phone-lists-text-size-2026-12'), read('clearer-error-messages-2026-12'), read('count-screen-large-text-2026-12'), read('sign-in-alert-network-mark-2026-12'), read('count-notes-and-maintenance-2026-12'), read('crate-on-rack-and-assistant-2026-12'), read('stock-entry-guards-2026-12'), read('maintenance-photos-link-2026-12'), read('po-import-keeps-number-2026-11'), read('bundle-component-search-2026-11'), read('phone-item-photos-2026-11'), read('upload-messages-2026-11'), read('policy-sign-off-phone-2026-11'), read('policy-sign-off-2026-11'), read('vendor-risk-reviews-2026-11'), read('upload-checks-2026-11'), read('recovery-code-signs-out-other-devices-2026-11'), read('phone-large-text-2026-11'), read('sign-in-alerts-2026-11'), read('blocked-activity-current-password-and-set-up-code-2026-11'), read('blocked-activity-2026-11'), read('phone-authenticator-set-up-2026-11'), read('export-receipt-access-fixes-2026-11'), deleteConfirmRead, authSetUpRead], null).latestUnread?.id).toBe(
      // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: the emailed links release): the phone authenticator code release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: the phone authenticator code release): the phone screens by access release is published after it, at the top, the newest published release.
      // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: the phone screens by access release): the email change release is published after it and reaches every member, so a member is told it first (the count read rule release, the newest published, does not reach this member).
      // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: the email change release): the module check release is published after it and reaches every member, so a member is told it first (the settings release, the newest published, does not reach this member).
      'module-check-try-again-2026-11',
    );
    // Re-pinned by docs/whatsnew-phone-code-and-access-check (2026-11-13; was: the emailed links release read alone): the phone authenticator code release reaches every member and is read first too (the access check release does not reach this member).
    expect(
      buildReleaseList(
        RELEASES,
        member,
        [
          // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), so it is read or seen with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers where those modules are on and whoever can manage the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is read with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
          // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
          // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so its read comes first.
          read('phone-count-done-and-scan-way-back-2026-12'), read('phone-long-counts-open-quickly-2026-12'), read('phone-long-lists-and-adjustments-2026-12'), read('report-pdfs-faster-2026-12'), read('reports-count-every-row-2026-12'), read('item-forms-offer-your-charters-2026-12'), read('phone-reinstall-asks-for-sign-in-2026-12'), read('long-lists-load-more-2026-12'), read('public-order-lists-and-rental-orders-2026-12'), read('purchase-order-received-line-by-line-2026-12'), read('authenticator-changes-are-emailed-2026-12'), read('tracking-page-return-button-for-older-orders-2026-12'), read('assign-delivery-list-skips-disabled-members-2026-12'), read('phone-order-load-error-try-again-2026-12'), read('phone-receive-every-line-and-scan-notice-2026-12'), read('purchase-order-lines-and-import-re-parse-2026-12'), read('phone-order-photos-and-import-review-lines-2026-12'), read('long-lists-imports-and-the-public-order-form-2026-12'), read('exports-photos-accounts-counts-and-background-tabs-2026-12'), read('item-boxes-on-five-screens-search-all-items-2026-12'), read('authenticator-set-up-list-on-team-page-and-phone-2026-12'), read('pending-invitations-shown-to-people-who-hold-invite-members-2026-12'), read('authenticator-code-asked-before-any-organization-data-2026-12'), read('phone-sign-in-notice-help-desk-view-and-export-files-2026-12'), read('joining-from-an-invitation-confirms-an-emailed-code-2026-12'), read('invitation-limits-photo-identification-limit-and-public-link-access-2026-12'), read('phone-email-status-workspace-removal-and-proof-of-delivery-2026-12'), read('return-links-signature-photos-schedule-and-warehouse-limits-2026-12'), read('view-permission-and-charter-saves-2026-12'), read('phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12'), read('procedure-video-and-delivery-map-fixes-2026-12'), read('items-and-books-preview-photos-follow-the-mouse-2026-12'), read('failed-page-reads-show-in-the-page-2026-12'), read('keyboard-focus-and-upload-boxes-2026-12'), read('po-import-picker-and-rack-grid-long-names-2026-12'), read('single-label-prints-at-the-avery-first-label-2026-12'), read('item-page-head-fits-narrow-windows-2026-12'), read('low-stock-alert-switch-works-2026-12'), read('avery-sheet-labels-print-in-the-sheet-positions-2026-12'), read('phone-select-bar-more-at-the-largest-text-sizes-2026-12'), read('notice-print-and-label-sheet-pages-2026-12'), read('phone-sign-out-ends-this-phone-only-2026-12'), read('rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12'), read('notification-switches-stop-in-app-and-push-2026-12'), read('portal-says-when-access-could-not-be-checked-2026-12'), read('phone-grid-one-column-at-the-largest-text-sizes-2026-12'), read('po-import-long-descriptions-2026-12'), read('phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12'), read('phone-filtered-counts-2026-12'), read('cost-history-days-portal-orders-and-count-alerts-2026-12'), read('printed-pdf-dates-and-count-sheet-parts-2026-12'), read('size-receive-headings-link-removal-and-count-sheet-speed-2026-12'), read('filtered-cycle-counts-2026-12'), read('rack-grid-2026-12'), read('phone-1-5-0-grid-racks-and-offline-order-2026-12'), read('phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12'), read('sports-size-fields-and-stale-tab-downloads-2026-12'), read('items-sites-returns-and-plain-messages-2026-12'), read('phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12'), read('database-changes-and-afternoon-fixes-2026-12'), read('sign-in-search-and-reports-2026-12'), read('buttons-tiles-time-zones-and-keyboard-2026-12'), read('plain-refusals-and-warehouse-access-check-2026-12'), read('security-settings-messages-and-page-rules-2026-12'), read('messages-organization-and-permission-rules-2026-12'), read('menus-and-messages-follow-access-2026-12'), read('settings-ask-first-and-plainer-words-2026-12'), read('team-removal-and-resend-2026-12'), read('clearer-confirmations-and-messages-2026-12'), read('cycle-count-access-2026-12'), read('phone-delete-account-and-ipad-cards-2026-12'), read('email-change-own-record-2026-12'), read('ai-assistant-chat-on-screen-2026-11'), read('web-list-limits-2026-12'), read('web-small-fixes-b158-2026-12'), read('picking-permissions-and-messages-2026-12'), read('phone-tour-and-sign-out-2026-12'), read('phone-workspace-and-sign-in-2026-12'), read('phone-rack-choice-2026-12'), read('picking-racks-shown-first-2026-12'), read('picking-rack-choice-2026-12'), read('phone-workspaces-and-unsent-work-2026-12'), read('purchase-order-access-2026-12'), read('phone-sync-label-2026-12'), read('clearer-refusals-and-audit-details-2026-12'), read('admin-screens-follow-permissions-2026-12'), read('picture-upload-limits-2026-12'), read('api-key-paused-by-stockpilot-2026-12'), read('phone-lists-text-size-2026-12'), read('clearer-error-messages-2026-12'), read('count-screen-large-text-2026-12'), read('sign-in-alert-network-mark-2026-12'), read('count-notes-and-maintenance-2026-12'), read('crate-on-rack-and-assistant-2026-12'), read('stock-entry-guards-2026-12'), read('maintenance-photos-link-2026-12'), read('po-import-keeps-number-2026-11'), read('bundle-component-search-2026-11'), read('phone-item-photos-2026-11'), read('upload-messages-2026-11'),
          read('policy-sign-off-phone-2026-11'),
          read('policy-sign-off-2026-11'),
          read('vendor-risk-reviews-2026-11'),
          read('upload-checks-2026-11'),
          read('recovery-code-signs-out-other-devices-2026-11'),
          read('phone-large-text-2026-11'),
          read('sign-in-alerts-2026-11'),
          read('blocked-activity-current-password-and-set-up-code-2026-11'),
          read('blocked-activity-2026-11'),
          read('phone-authenticator-set-up-2026-11'),
          // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          read('count-start-access-check-2026-11'),
          read('export-receipt-access-fixes-2026-11'),
          read('low-critical-pages-and-list-value-2026-11'),
          read('emptied-fields-and-schedule-completion-2026-11'),
          read('connection-and-schedule-messages-2026-11'),
          read('delete-account-confirm-2026-11'),
          read('authenticator-set-up-first-2026-11'),
          read('api-key-audit-2026-11'),
          read('invitation-audit-2026-11'),
          read('navigation-keeps-choices-2026-11'),
          read('settings-not-loaded-2026-11'),
          read('module-check-try-again-2026-11'),
          read('count-read-rule-2026-11'),
          read('email-change-expired-2026-11'),
          read('phone-screens-by-access-2026-11'),
          read('phone-authenticator-code-2026-11'),
          read('emailed-links-name-their-account-2026-11'),
        ],
        null,
      ).latestUnread?.id,
    ).toBe(PHONE_APPEARANCE_ID);
    expect(
      buildReleaseList(
        RELEASES,
        member,
        [
          // Re-pinned by docs/whats-new-phone-screens-by-access (2026-11-14; was: without it): the phone screens by access release is published later, at the top, and reaches every member (two of its three entries have no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-count-read-rule (2026-11-15; was: without them): the count read rule and email change releases are published later, at the top; the email change release reaches every member and the count read rule release reaches whoever can open Cycle counts or assigns counts where Cycle counts is on, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-unreadable-access-and-settings (2026-11-15; was: without them): the settings and module check releases are published later, at the top; the module check release reaches every member and the settings release reaches whoever can open the settings pages and panels it names, an owner with every permission and module included, so they are read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-navigation-keeps-choices (2026-11-15; was: without it): the navigation release is published later, at the top, and reaches owners and admins who can open Settings, Navigation, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-invitation-audit (2026-11-15; was: without it): the invitation audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), so it is read or seen with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-api-key-audit (2026-11-15; was: without it): the API key audit release is published later, at the top, and reaches whoever can view the audit log (owners, admins and managers by default), as the invitation audit release does, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-authenticator-set-up-first (2026-11-15; was: without it): the authenticator set-up release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-delete-account-confirm (2026-11-16; was: without it): the delete account release is published later, at the top, and reaches every member (its entry has no audience), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-integrations-message-and-api-key-rows (2026-11-16; was: without it): the Integrations and schedule event release is published later, at the top, and reaches whoever can manage integrations where Integrations is on and whoever can manage the schedule where Schedule is on, an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-emptied-fields-and-schedule-completion (2026-11-16; was: without it): the emptied fields and schedule completion release is published later, at the top, and reaches whoever can manage the schedule or suppliers where those modules are on and whoever can manage the organization, locations or categories (owners and admins, and managers for all but its charter and warehouse entry, by default), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/releases-low-critical-pages (2026-11-18; was: without it): the Low + critical pages and list value release is published later, at the top, and reaches whoever can read items (owners, admins, managers, staff and viewers by default), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-small-fixes-1119 (2026-11-19; was: without it): the export, receipt and access release is published later, at the top, and reaches every member (its access entry has no audience), so it is read with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-2026-11-21-phone (2026-11-21; was: without it): the phone authenticator set-up release is published later, at the top, and reaches every member (three of its five entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-blocked-activity (2026-11-21; was: without it): the Blocked activity release is published later, at the top, and reaches owners and Super Admins (their roles are its audience), so it is read, seen or listed with the newer releases for them, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          // Re-pinned by docs/whats-new-recovery-code (2026-11-23; was: without it): the recovery code release is published later, at the top, and reaches every member (its entries have no audience), an owner with every permission and module included, so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before.
          // Re-pinned by docs/whats-new-vendor-risk (2026-11-28; was: without it): the vendor risk reviews release is published at the top, below the Liquid Glass draft, so the read state takes it too.
          // Re-pinned by docs/whats-new-bundle-search (2026-11-30; was: earlier positions, lists and reads): the bundle component search release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
          // Re-pinned by docs/whats-new-po-import-number (2026-12-01; was: without it): the PO import number release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by docs/whats-new-maintenance-photos-link (2026-12-01; was: without it): the maintenance photos link release is published at the top, below the Liquid Glass draft, so the list, the read state or the notice takes it too.
          // Re-pinned by wn/phone-n93-published (2026-12-10; was: without it): the Grid one-column phone release is published above the PO import review release, so its read comes first.
          read('phone-count-done-and-scan-way-back-2026-12'), read('phone-long-counts-open-quickly-2026-12'), read('phone-long-lists-and-adjustments-2026-12'), read('report-pdfs-faster-2026-12'), read('reports-count-every-row-2026-12'), read('item-forms-offer-your-charters-2026-12'), read('phone-reinstall-asks-for-sign-in-2026-12'), read('long-lists-load-more-2026-12'), read('public-order-lists-and-rental-orders-2026-12'), read('purchase-order-received-line-by-line-2026-12'), read('authenticator-changes-are-emailed-2026-12'), read('tracking-page-return-button-for-older-orders-2026-12'), read('assign-delivery-list-skips-disabled-members-2026-12'), read('phone-order-load-error-try-again-2026-12'), read('phone-receive-every-line-and-scan-notice-2026-12'), read('purchase-order-lines-and-import-re-parse-2026-12'), read('phone-order-photos-and-import-review-lines-2026-12'), read('long-lists-imports-and-the-public-order-form-2026-12'), read('exports-photos-accounts-counts-and-background-tabs-2026-12'), read('item-boxes-on-five-screens-search-all-items-2026-12'), read('authenticator-set-up-list-on-team-page-and-phone-2026-12'), read('pending-invitations-shown-to-people-who-hold-invite-members-2026-12'), read('authenticator-code-asked-before-any-organization-data-2026-12'), read('phone-sign-in-notice-help-desk-view-and-export-files-2026-12'), read('joining-from-an-invitation-confirms-an-emailed-code-2026-12'), read('invitation-limits-photo-identification-limit-and-public-link-access-2026-12'), read('phone-email-status-workspace-removal-and-proof-of-delivery-2026-12'), read('return-links-signature-photos-schedule-and-warehouse-limits-2026-12'), read('view-permission-and-charter-saves-2026-12'), read('phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12'), read('procedure-video-and-delivery-map-fixes-2026-12'), read('items-and-books-preview-photos-follow-the-mouse-2026-12'), read('failed-page-reads-show-in-the-page-2026-12'), read('keyboard-focus-and-upload-boxes-2026-12'), read('po-import-picker-and-rack-grid-long-names-2026-12'), read('single-label-prints-at-the-avery-first-label-2026-12'), read('item-page-head-fits-narrow-windows-2026-12'), read('low-stock-alert-switch-works-2026-12'), read('avery-sheet-labels-print-in-the-sheet-positions-2026-12'), read('phone-select-bar-more-at-the-largest-text-sizes-2026-12'), read('notice-print-and-label-sheet-pages-2026-12'), read('phone-sign-out-ends-this-phone-only-2026-12'), read('rack-counts-in-place-and-warehouses-in-transfer-stock-2026-12'), read('notification-switches-stop-in-app-and-push-2026-12'), read('portal-says-when-access-could-not-be-checked-2026-12'), read('phone-grid-one-column-at-the-largest-text-sizes-2026-12'), read('po-import-long-descriptions-2026-12'), read('phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12'), read('phone-filtered-counts-2026-12'), read('cost-history-days-portal-orders-and-count-alerts-2026-12'), read('printed-pdf-dates-and-count-sheet-parts-2026-12'), read('size-receive-headings-link-removal-and-count-sheet-speed-2026-12'), read('filtered-cycle-counts-2026-12'), read('rack-grid-2026-12'), read('phone-1-5-0-grid-racks-and-offline-order-2026-12'), read('phone-1-5-0-storefront-counts-kits-and-photo-grid-2026-12'), read('sports-size-fields-and-stale-tab-downloads-2026-12'), read('items-sites-returns-and-plain-messages-2026-12'), read('phone-1-5-0-lists-counts-returns-and-plain-messages-2026-12'), read('database-changes-and-afternoon-fixes-2026-12'), read('sign-in-search-and-reports-2026-12'), read('buttons-tiles-time-zones-and-keyboard-2026-12'), read('plain-refusals-and-warehouse-access-check-2026-12'), read('security-settings-messages-and-page-rules-2026-12'), read('messages-organization-and-permission-rules-2026-12'), read('menus-and-messages-follow-access-2026-12'), read('settings-ask-first-and-plainer-words-2026-12'), read('team-removal-and-resend-2026-12'), read('clearer-confirmations-and-messages-2026-12'), read('cycle-count-access-2026-12'), read('phone-delete-account-and-ipad-cards-2026-12'), read('email-change-own-record-2026-12'), read('ai-assistant-chat-on-screen-2026-11'), read('web-list-limits-2026-12'), read('web-small-fixes-b158-2026-12'), read('picking-permissions-and-messages-2026-12'), read('phone-tour-and-sign-out-2026-12'), read('phone-workspace-and-sign-in-2026-12'), read('phone-rack-choice-2026-12'), read('picking-racks-shown-first-2026-12'), read('picking-rack-choice-2026-12'), read('phone-workspaces-and-unsent-work-2026-12'), read('purchase-order-access-2026-12'), read('phone-sync-label-2026-12'), read('clearer-refusals-and-audit-details-2026-12'), read('admin-screens-follow-permissions-2026-12'), read('picture-upload-limits-2026-12'), read('api-key-paused-by-stockpilot-2026-12'), read('phone-lists-text-size-2026-12'), read('clearer-error-messages-2026-12'), read('count-screen-large-text-2026-12'), read('sign-in-alert-network-mark-2026-12'), read('count-notes-and-maintenance-2026-12'), read('crate-on-rack-and-assistant-2026-12'), read('stock-entry-guards-2026-12'), read('maintenance-photos-link-2026-12'), read('po-import-keeps-number-2026-11'), read('bundle-component-search-2026-11'), read('phone-item-photos-2026-11'), read('upload-messages-2026-11'),
          read('policy-sign-off-phone-2026-11'),
          read('policy-sign-off-2026-11'),
          read('vendor-risk-reviews-2026-11'),
          read('upload-checks-2026-11'),
          read('recovery-code-signs-out-other-devices-2026-11'),
          read('phone-large-text-2026-11'),
          read('sign-in-alerts-2026-11'),
          read('blocked-activity-current-password-and-set-up-code-2026-11'),
          read('blocked-activity-2026-11'),
          read('phone-authenticator-set-up-2026-11'),
          // Re-pinned by docs/whats-new-2026-11-19-errors (2026-11-19; was: without it): the count start access check release is published later, at the top, and reaches a manager or above who can assign counts where Cycle Counts is on (an owner with every permission and module among them), so it is read, seen or listed with the newer releases, and every notice this test checks is the one it checked before. A read of a release by a reader it does not reach changes nothing.
          read('count-start-access-check-2026-11'),
          read('export-receipt-access-fixes-2026-11'),
          read('low-critical-pages-and-list-value-2026-11'),
          read('emptied-fields-and-schedule-completion-2026-11'),
          read('connection-and-schedule-messages-2026-11'),
          read('delete-account-confirm-2026-11'),
          read('authenticator-set-up-first-2026-11'),
          read('api-key-audit-2026-11'),
          read('invitation-audit-2026-11'),
          read('navigation-keeps-choices-2026-11'),
          read('settings-not-loaded-2026-11'),
          read('module-check-try-again-2026-11'),
          read('count-read-rule-2026-11'),
          read('email-change-expired-2026-11'),
          read('phone-screens-by-access-2026-11'),
          read('phone-authenticator-code-2026-11'),
          read('emailed-links-name-their-account-2026-11'),
          read(PHONE_APPEARANCE_ID),
        ],
        null,
      ).latestUnread?.id,
    ).toBe(EXPORT_ID);
  });
});

describe('the Export items release (B68)', () => {
  const release = () => byId(EXPORT_ID);

  it('has its two entries, the permission name for every member and Rentals for who can export there', () => {
    expect(release().entries.map((e) => e.id)).toEqual([
      'export-items-permission-name',
      'rentals-export-removed',
    ]);
    expect(release().summary).toMatch(/^On the web, /);
    const name = entry(EXPORT_ID, 'export-items-permission-name');
    expect([name.category, name.area]).toEqual(['improved', 'Settings']);
    expect(name.audience).toBeUndefined();
    expect(name.link).toBeUndefined();
    const rentals = entry(EXPORT_ID, 'rentals-export-removed');
    expect([rentals.category, rentals.area]).toEqual(['fixed', 'Rentals']);
    expect(rentals.audience).toEqual({ anyPermission: ['items:export'], modules: ['rentals'] });
    expect(rentals.link).toBeUndefined();
    expect(entriesFor(EXPORT_ID, everyone)).toEqual([
      'export-items-permission-name',
      'rentals-export-removed',
    ]);
    expect(entriesFor(EXPORT_ID, exporter)).toEqual([
      'export-items-permission-name',
      'rentals-export-removed',
    ]);
    expect(entriesFor(EXPORT_ID, exporterNoRentals)).toEqual(['export-items-permission-name']);
    expect(entriesFor(EXPORT_ID, staff)).toEqual(['export-items-permission-name']);
    expect(entriesFor(EXPORT_ID, member)).toEqual(['export-items-permission-name']);
  });

  it('rests on the label, the pages that pass canExport and Rentals, which passes none', () => {
    expect(PERMISSION_META['items:export'].label).toBe('Export items');
    expect(PERMISSION_META['items:export'].description).toBe(
      'Download Items and Books as PDF, Excel or CSV files.',
    );
    const name = entry(EXPORT_ID, 'export-items-permission-name');
    expect(name.whatChanged).toContain('called Export items instead of Export CSV');
    expect(name.howItAffectsYou).toContain('ask an admin for the Export items permission');
    expect(source('app/(dashboard)/dashboard/inventory/page.tsx')).toContain(
      "const canExport = can(sessionCtx, 'items:export');",
    );
    expect(source('app/(dashboard)/dashboard/books/page.tsx')).toContain(
      "const canExport = can(sessionCtx, 'items:export');",
    );
    expect(source('app/(dashboard)/dashboard/rentals/items/page.tsx')).not.toMatch(/canExport=\{/);
    expect(source('components/inventory/inventory-table.tsx')).toContain('canExport = false,');
    expect(source('components/inventory/bulk-actions.tsx')).toContain('canExport = false,');
  });
});

describe('the phone update release (B42, B23, B65, B75 and S5a)', () => {
  const release = () => byId(PHONE_ID);

  it('has its six entries, says the mobile app in the summary and how to load the update', () => {
    expect(release().entries.map((e) => e.id)).toEqual([
      'app-sign-out-stops-notifications',
      'app-sign-ins-in-audit-log',
      'app-mistyped-record-link-not-found',
      'app-ai-new-chat-and-plain-errors',
      'app-count-start-managers-only',
      'app-deleted-driver-hand-over-line',
    ]);
    expect(release().summary).toMatch(/^In the mobile app, after the latest update, /);
    expect(release().summary).toContain(
      'Tap Restart now when the app says Update ready, or close the app completely and open it again.',
    );
    for (const e of release().entries) {
      expect(e.whatChanged, e.id).toMatch(/^In the mobile app, after the latest update, /);
      expect(e.whatToDo, e.id).toContain(LOAD_UPDATE);
      expect(e.link, e.id).toBeUndefined();
    }
  });

  it('quotes the update prompt as the phone words it', () => {
    const prompt = phone('src/lib/ota-update-prompt.ts');
    expect(prompt).toContain("export const UPDATE_PROMPT_TITLE = 'Update ready';");
    expect(prompt).toContain("export const UPDATE_PROMPT_RESTART = 'Restart now';");
  });

  it('reaches each reader with only the entries they can use', () => {
    const forEveryone = [
      'app-sign-out-stops-notifications',
      'app-sign-ins-in-audit-log',
      'app-mistyped-record-link-not-found',
    ];
    expect(entriesFor(PHONE_ID, everyone)).toEqual(release().entries.map((e) => e.id));
    expect(entriesFor(PHONE_ID, member)).toEqual(forEveryone);
    expect(entriesFor(PHONE_ID, staff)).toEqual([...forEveryone, 'app-count-start-managers-only']);
    expect(entriesFor(PHONE_ID, approver)).toEqual([
      ...forEveryone,
      'app-deleted-driver-hand-over-line',
    ]);
    expect(entriesFor(PHONE_ID, aiUser)).toEqual([
      ...forEveryone,
      'app-ai-new-chat-and-plain-errors',
    ]);
    expect(entry(PHONE_ID, 'app-sign-out-stops-notifications').audience).toBeUndefined();
    expect(entry(PHONE_ID, 'app-sign-ins-in-audit-log').audience).toBeUndefined();
    expect(entry(PHONE_ID, 'app-mistyped-record-link-not-found').audience).toBeUndefined();
    expect(entry(PHONE_ID, 'app-ai-new-chat-and-plain-errors').audience).toEqual({
      anyPermission: ['items:update'],
      modules: ['ai'],
    });
    expect(entry(PHONE_ID, 'app-count-start-managers-only').audience).toEqual({
      anyPermission: ['items:read', 'cycle_counts:read', 'stock:adjust'],
    });
    expect(entry(PHONE_ID, 'app-deleted-driver-hand-over-line').audience).toEqual({
      anyPermission: ['orders:approve'],
      modules: ['orders'],
    });
  });

  it('S5a: rests on the unbind before the global logout, the cleared notifications and the notes', () => {
    const unbind = phone('src/lib/push-unbind.ts');
    // The unbind still takes its time budget; since the push-token fix it may
    // also take the access token of the session it removes.
    expect(unbind).toContain('export async function unbindThisDevice(opts: {');
    expect(unbind).toMatch(/unbindThisDevice\(opts: \{\s+timeoutMs: number;/);
    expect(unbind).toContain('await Notifications.dismissAllNotificationsAsync();');
    const flow = phone('src/lib/sign-out-flow.ts');
    expect(flow.indexOf("await deviceStep('before'")).toBeGreaterThan(-1);
    expect(flow.indexOf("await deviceStep('before'")).toBeLessThan(
      flow.indexOf("const ended = await endSession(deps, opts.scope ?? 'local');"),
    );
    const auth = phone('src/lib/auth-context.tsx');
    expect(auth).toContain("if (outcome === 'signed-out') await clearDeliveredNotifications();");
    expect(auth).toContain('const signOutToFallback');
    const notes = phone('src/lib/auth-notes.ts');
    expect(notes).toContain("'/api/v1/auth/signed-in'");
    expect(notes).toContain("'/api/v1/auth/signed-out'");
    expect(source('app/api/v1/auth/signed-out/route.ts')).toContain(
      "ctx.supabase.rpc('revoke_my_other_sessions'",
    );
    expect(source('app/api/v1/auth/signed-in/route.ts')).toContain("event: 'user.signed_in',");
    // A first device (and a first country) is recorded without an alert, and
    // an alert needs an address to go to.
    expect(source('lib/auth/login-device.ts')).toContain(
      'return { insertedNow: true, alerts: hadKnownDevices };',
    );
    expect(source('lib/auth/login-device.ts')).toContain(
      'if (!(newDevice || newCountry) || !args.email) return;',
    );
    expect(entry(PHONE_ID, 'app-sign-ins-in-audit-log').whatChanged).toContain(
      'StockPilot app on iPhone 15 Pro (iOS 18.1)',
    );
    expect(source('app/api/v1/auth/signed-in/route.ts')).toContain(
      'return `StockPilot app on ${d.model}${system}`;',
    );
  });

  it('S5a: says what changes for people, and nothing on how a sign-out could be misused', () => {
    const text = [
      ...readerText(release()).filter((t) => /sign/i.test(t)),
      entry(PHONE_ID, 'app-sign-out-stops-notifications').whyItMatters,
    ].join(' ');
    expect(text).not.toMatch(/forged|forge|attacker|exploit|spoof|channel|token/i);
  });

  it('B65: rests on each screen checking the link id before it reads', () => {
    expect(phone('app/order/[id].tsx')).toContain('if (!isUuid(id)) {');
    expect(phone('app/item/[id].tsx')).toContain(
      "const ITEM_NOT_FOUND_COPY = 'This item is not available to you, or it no longer exists.';",
    );
    expect(phone('app/po/[id].tsx')).toContain(
      'This PO was not found, or you no longer have access to it.',
    );
    expect(phone('app/exceptions/[id].tsx')).toContain(
      "'This exception is not available to you, or it no longer exists.'",
    );
    expect(entry(PHONE_ID, 'app-mistyped-record-link-not-found').howItAffectsYou).toContain(
      '“This item is not available to you, or it no longer exists.”',
    );
  });

  it('B75: rests on New chat and the sentences Chat error shows', () => {
    const chat = phone('app/ai/chat.tsx');
    expect(chat).toContain('accessibilityLabel="New chat"');
    expect(chat).toContain('{turns.length > 0 && !busy && !uploading ? (');
    expect(phone('src/lib/connection-copy.ts')).toContain(
      "'Could not reach the server. Check your connection and try again.'",
    );
    expect(source('app/api/ai/chat/route.ts')).toContain(
      "'Your message is too long. Keep it under 2,000 characters.'",
    );
    const e = entry(PHONE_ID, 'app-ai-new-chat-and-plain-errors');
    expect(e.whatChanged).toContain('“Your message is too long. Keep it under 2,000 characters.”');
    expect(e.whatChanged).toContain(
      '“Could not reach the server. Check your connection and try again.”',
    );
    // The route part (long chats keep answering) is told in
    // phone-ai-long-chats-keep-answering, so it is not told again here.
    expect(e.whatChanged).not.toMatch(/22nd|keeps answering/);
  });

  it('B42: quotes the manager-only sentence and the empty list words the phone shows', () => {
    const e = entry(PHONE_ID, 'app-count-start-managers-only');
    expect(e.whatChanged).toContain(`“${COUNT_START_MANAGER_ONLY_COPY}”`);
    expect(e.howItAffectsYou).toContain('“Counts a manager starts appear here.”');
    expect(phone('app/(drawer)/(tabs)/cycle-counts.tsx')).toContain(
      "'Counts a manager starts appear here.'",
    );
    expect(phone('app/cycle-count/new.tsx')).toContain(
      'disabled={busy || picks.length === 0 || managerOnly}',
    );
    expect(phone('src/lib/count-select-offers.ts')).toContain(
      'return { review, group, unlinkFamilies, any: review || group };',
    );
  });

  // Added in the review round of docs/whats-new-2026-11-02d (2026-11-02): New count's sentence comes from countStartManagerOnly, which leaves the module out, so a manager who can assign counts and adjust stock where Cycle Counts is off cannot start a count and still reads no sentence. The entry names who reads it instead of "anyone else".
  it('B42: names who reads the New count sentence, which a manager able to start counts never reads, even with Cycle Counts off', () => {
    const managerCan = new Set<Permission>(['cycle_counts:assign', 'stock:adjust']);
    expect(
      countStartAllowed({ role: 'manager', permissions: managerCan, cycleCountsEnabled: false }),
    ).toBe(false);
    expect(countStartManagerOnly({ role: 'manager', permissions: managerCan })).toBe(false);
    expect(countStartManagerOnly({ role: 'staff', permissions: managerCan })).toBe(true);
    expect(
      countStartManagerOnly({
        role: 'manager',
        permissions: new Set<Permission>(['stock:adjust']),
      }),
    ).toBe(true);
    expect(phone('app/cycle-count/new.tsx')).toContain(
      'const managerOnly = countStartManagerOnly({ role, permissions });',
    );
    const e = entry(PHONE_ID, 'app-count-start-managers-only');
    expect(e.whatChanged).not.toMatch(/Anyone else/);
    expect(e.whatChanged).toContain(
      'Anyone who is not a manager able to assign counts and adjust stock and opens New count',
    );
  });

  it('B23: quotes the line core words for a manager', () => {
    const e = entry(PHONE_ID, 'app-deleted-driver-hand-over-line');
    expect(e.whatChanged).toContain(
      `“${deletedDriverHandOverLine({ offersPhysicalSignature: true })}”`,
    );
    expect(phone('src/lib/order-manager-actions.ts')).toContain(
      'deletedDriverHandOverLine({ offersPhysicalSignature: gates.physicalSignature })',
    );
  });
});

describe('the clearer web messages release (S31 and S29)', () => {
  const release = () => byId(MESSAGES_ID);

  it('has its two entries for every member, on the web', () => {
    expect(release().entries.map((e) => e.id)).toEqual([
      'web-unexpected-failure-sentence',
      'authenticator-code-plain-words',
    ]);
    expect(release().summary).toMatch(/^On the web, /);
    for (const e of release().entries) {
      expect(e.audience, e.id).toBeUndefined();
      expect(e.link, e.id).toBeUndefined();
    }
    expect(entriesFor(MESSAGES_ID, member)).toEqual([
      'web-unexpected-failure-sentence',
      'authenticator-code-plain-words',
    ]);
    // S31's draft entry about set-up is folded into S29's, so no second entry
    // tells it.
    expect(release().entries.map((e) => e.id)).not.toContain('authenticator-code-words');
  });

  it('quotes the sentences the code answers', () => {
    expect(source('server/lib/api-error-response.ts')).toContain(
      "export const UNEXPECTED_ERROR_MESSAGE = 'Something went wrong. Please try again.';",
    );
    expect(source('server/lib/action-error-result.ts')).toContain(
      "export const ROW_NOT_IMPORTED_MESSAGE = 'Could not import this row.';",
    );
    const attempts = source('lib/auth/mfa-code-attempts.ts');
    expect(attempts).toContain(
      "'That code is not valid. Check your authenticator app and try again.';",
    );
    expect(attempts).toContain(
      "export const MFA_CODE_BUDGET_SPENT = 'Too many code attempts. Wait a few minutes and try again.';",
    );
    expect(attempts).toContain('export const MFA_CODE_ATTEMPT_LIMIT = 10;');
    expect(attempts).toContain('export const MFA_CODE_ACCOUNT_WINDOW_MS = 60 * 60_000;');
    const failure = entry(MESSAGES_ID, 'web-unexpected-failure-sentence');
    expect(failure.whatChanged).toContain('“Something went wrong. Please try again.”');
    expect(failure.whatChanged).toContain('“Could not import this row.”');
    const codes = entry(MESSAGES_ID, 'authenticator-code-plain-words');
    expect(codes.whatChanged).toContain(
      'That code is not valid. Check your authenticator app and try again.',
    );
    expect(codes.whatChanged).toContain(
      'Too many code attempts. Wait a few minutes and try again.',
    );
  });
});

describe('the QW1 release (#483)', () => {
  const release = () => byId(QW1_ID);

  it('has its five entries, each for whoever uses that page', () => {
    expect(release().entries.map((e) => e.id)).toEqual([
      'invite-sign-in-link',
      'team-calendar-seven-days',
      'record-pages-could-not-load',
      'distribute-own-events',
      'billing-checkout-result',
    ]);
    expect(release().summary).toMatch(/^On the web, /);
    expect(entry(QW1_ID, 'invite-sign-in-link').audience).toBeUndefined();
    expect(entry(QW1_ID, 'team-calendar-seven-days').audience).toEqual({
      anyPermission: ['schedule:read', 'schedule:manage'],
      modules: ['schedule'],
    });
    expect(entry(QW1_ID, 'record-pages-could-not-load').audience).toEqual({
      modules: ['bundles', 'orders', 'purchase_orders', 'schedule'],
    });
    expect(entry(QW1_ID, 'distribute-own-events').audience).toEqual({
      roles: ['owner', 'admin', 'manager'],
      anyPermission: ['bundles:distribute'],
      modules: ['bundles'],
    });
    expect(entry(QW1_ID, 'billing-checkout-result').audience).toEqual({
      anyPermission: ['billing:manage'],
    });
    expect(entriesFor(QW1_ID, member)).toEqual(['invite-sign-in-link']);
    expect(entriesFor(QW1_ID, distributor)).toEqual([
      'invite-sign-in-link',
      'record-pages-could-not-load',
      'distribute-own-events',
    ]);
    expect(entriesFor(QW1_ID, staffDistributor)).toEqual([
      'invite-sign-in-link',
      'record-pages-could-not-load',
    ]);
  });

  // Added in the review round of docs/whats-new-2026-11-02d (2026-11-02): #483 changed the failed-read handling on the bundle page, its edit page and an order's pick and print views. The order page already sent only not_found to Page not found before #483 (c7d6cc625^, orders/[id]/page.tsx:253-262), so the entry and the summary do not name it for the failed read; its module check is the entry's third sentence.
  it('names for the failed read only the four pages #483 changed, and the order page for its module check', () => {
    const dashboard = 'app/(dashboard)/dashboard/';
    for (const page of [
      'bundles/[id]/page.tsx',
      'bundles/[id]/edit/page.tsx',
      'orders/[id]/pick/page.tsx',
      'orders/[id]/print/page.tsx',
    ]) {
      expect(source(dashboard + page), page).toContain(
        "if (e instanceof ServiceError && e.code === 'not_found') notFound();",
      );
    }
    expect(source(dashboard + 'orders/[id]/page.tsx')).toContain(
      '<ModuleUnavailable moduleId="orders" access={moduleAccess} />',
    );
    const e = entry(QW1_ID, 'record-pages-could-not-load');
    expect(e.whatChanged).toMatch(
      /^On the web, when a bundle, or an order’s pick or print view, cannot be loaded, /,
    );
    expect(e.whatChanged).toContain(
      'A link to a bundle, order, purchase order or Schedule event whose module is turned off now says the module is off.',
    );
    expect(e.title).not.toMatch(/order pages/);
    expect(release().summary).toContain(
      'Bundle pages and an order’s pick and print views that cannot be loaded say so with Try again',
    );
    expect(release().summary).not.toMatch(/Bundle and order pages/);
  });

  it('quotes the invite, the error page and the Billing lines the code shows', () => {
    const copy = source('app/invite/[token]/invite-copy.ts');
    expect(copy).toContain("export const INVITE_SIGN_IN_PROMPT = 'Already have an account?';");
    expect(copy).toContain("export const INVITE_SIGN_IN_LINK = 'Sign in';");
    expect(entry(QW1_ID, 'invite-sign-in-link').whatChanged).toContain(
      '“Already have an account? Sign in”',
    );
    expect(source('app/(dashboard)/error.tsx')).toContain('Something broke loading this page');
    const billing = source('app/(dashboard)/dashboard/settings/billing/page.tsx');
    const billingEntry = entry(QW1_ID, 'billing-checkout-result');
    for (const line of [
      'Checkout complete. Your plan shows here once Stripe confirms the payment; reload the page if it has not changed yet.',
      'Checkout cancelled. Nothing was charged, and your plan has not changed.',
    ]) {
      expect(billing).toContain(line);
      expect(billingEntry.whatChanged).toContain(`“${line}”`);
    }
    expect(source('app/(dashboard)/dashboard/bundles/[id]/page.tsx')).toContain(
      ".eq('organization_id', organizationId)",
    );
    expect(source('components/schedule/schedule-calendar.tsx')).toContain(
      '<span className="tabular-nums">{`${time} `}</span>',
    );
  });
});
