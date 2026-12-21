import { describe, expect, it } from 'vitest';
import {
  MODULE_REGISTRY,
  releaseRegistrySchema,
  type ModuleId,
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

/**
 * Added by wn/whats-new-1211c (2026-12-11): one phone release for the phone update (JS only, runtime 1.5.0), published directly below
 * the Liquid Glass draft (wn/whats-new-1211c-pub). The texts of the reviewed entries are pinned word for word: N111 (#1082), N116, N117 and
 * N118 (#1087), N112 to N115 and N119 (#1088, "label, count or switch"), N154 (#1091) and N158 (#1093). The publish minute is set only in registry.ts (this
 * release and the Liquid Glass placeholder); the tests below read it from there and check only its bounds.
 */
const ID = 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12';
const VIDEO = 'procedure-video-and-delivery-map-fixes-2026-12';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = (eid: string) => rel().entries.find((e) => e.id === eid)!;
const texts = () => [
  rel().title,
  rel().summary,
  ...rel().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]),
];

const nobody: ReleaseViewer = { role: 'viewer', permissions: [], enabledModules: [] };

// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the phone release of wn/whats-new-1211c: published in its final place', () => {
  it('is held once, at revision 1, as the second release, directly below the Liquid Glass draft and above the procedure video release', () => {
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES[30]!.id).toBe(ID);
    expect(RELEASES[31]!.id).toBe(VIDEO);
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(rel().revision).toBe(1);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('PUBLISHED TEST: is published, on a whole minute after the procedure video release and after the phone update was built, at the same minute as the Liquid Glass placeholder', () => {
    expect(rel().status).toBe('published');
    expect(rel().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(Date.parse(rel().publishedAt)).toBeLessThan(Date.parse(RELEASES[29]!.publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES.find((r) => r.id === VIDEO)!.publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThanOrEqual(Date.parse('2026-12-11T22:13:00Z'));
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('PUBLISHED TEST: is offered to every reader, entry by entry, is the newest unread notice, and is first in the key /api/version serves', () => {
    const allModules = Object.keys(MODULE_REGISTRY) as ModuleId[];
    const fullReader: ReleaseViewer = {
      role: 'owner',
      permissions: ['items:read', 'stock:adjust', 'cycle_counts:read', 'locations:read', 'maintenance_requests:submit', 'maintenance_requests:read_all', 'maintenance_requests:manage'],
      enabledModules: allModules,
    };
    const staffCounter: ReleaseViewer = {
      role: 'staff',
      permissions: ['cycle_counts:read', 'stock:adjust', 'locations:read', 'maintenance_requests:submit'],
      enabledModules: allModules,
    };
    const offered = (viewer: ReleaseViewer) =>
      visibleReleases(RELEASES, viewer).find((r) => r.id === ID)?.entries.map((e) => e.id);
    expect(offered(fullReader)).toEqual(rel().entries.map((e) => e.id));
    expect(offered(fullReader)).toHaveLength(7);
    expect(offered(staffCounter)).toEqual([
      'phone-offers-face-id-or-touch-id-after-password-sign-in',
      'phone-locations-show-their-warehouse',
      'phone-error-screen-clock-and-battery-readable',
      'phone-easier-to-read-at-the-largest-text-sizes',
      'phone-count-title-keeps-its-width-at-the-largest-text-sizes',
    ]);
    expect(offered(nobody)).toEqual([
      'phone-offers-face-id-or-touch-id-after-password-sign-in',
      'phone-error-screen-clock-and-battery-readable',
      'phone-easier-to-read-at-the-largest-text-sizes',
    ]);
    for (const viewer of [fullReader, staffCounter, nobody]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).toContain(ID);
      const list = buildReleaseList(RELEASES, viewer, [], null);
      expect(list.releases.map((r) => r.id)).toContain(ID);
      expect(list.latestUnread?.id).toBe(viewer === nobody ? 'report-pdfs-faster-2026-12' : 'phone-count-done-and-scan-way-back-2026-12');
    }
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|authenticator-set-up-list-on-team-page-and-phone-2026-12@1:published|pending-invitations-shown-to-people-who-hold-invite-members-2026-12@1:published|authenticator-code-asked-before-any-organization-data-2026-12@1:published|phone-sign-in-notice-help-desk-view-and-export-files-2026-12@1:published|joining-from-an-invitation-confirms-an-emailed-code-2026-12@1:published|invitation-limits-photo-identification-limit-and-public-link-access-2026-12@1:published|phone-email-status-workspace-removal-and-proof-of-delivery-2026-12@1:published|return-links-signature-photos-schedule-and-warehouse-limits-2026-12@1:published|view-permission-and-charter-saves-2026-12@1:published|${ID}@1:published|${VIDEO}@1:published|`)).toBe(true);
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
  });
});

describe('the phone release of wn/whats-new-1211c: entries and who is told', () => {
  it('has the seven entries, in order, none with a link', () => {
    expect(rel().entries.map((e) => e.id)).toEqual([
      'phone-offers-face-id-or-touch-id-after-password-sign-in',
      'phone-locations-show-their-warehouse',
      'phone-maintenance-requests-switch-is-easier-to-tap',
      'phone-error-screen-clock-and-battery-readable',
      'phone-easier-to-read-at-the-largest-text-sizes',
      'phone-count-post-button-stays-one-line-at-the-largest-text-sizes',
      'phone-count-title-keeps-its-width-at-the-largest-text-sizes',
    ]);
    for (const e of rel().entries) expect(e.link).toBeUndefined();
  });

  it('names the permission and module each screen checks, and tells everybody about the rest', () => {
    expect(entry('phone-offers-face-id-or-touch-id-after-password-sign-in').audience).toBeUndefined();
    expect(entry('phone-locations-show-their-warehouse').audience).toEqual({ anyPermission: ['locations:read'] });
    expect(entry('phone-error-screen-clock-and-battery-readable').audience).toBeUndefined();
    expect(entry('phone-easier-to-read-at-the-largest-text-sizes').audience).toBeUndefined();
    expect(entry('phone-maintenance-requests-switch-is-easier-to-tap').audience).toEqual({
      anyPermission: ['maintenance_requests:read_all', 'maintenance_requests:manage'],
      modules: ['maintenance_requests'],
    });
    expect(entry('phone-count-post-button-stays-one-line-at-the-largest-text-sizes').audience).toEqual({
      roles: ['owner', 'admin', 'manager'],
      anyPermission: ['stock:adjust'],
      modules: ['cycle_counts'],
    });
    expect(entry('phone-count-title-keeps-its-width-at-the-largest-text-sizes').audience).toEqual({
      anyPermission: ['cycle_counts:read', 'stock:adjust'],
      modules: ['cycle_counts'],
    });
  });
});

describe('the phone release of wn/whats-new-1211c: the reviewed texts, word for word', () => {
  it('N116, N118, N111 and N117 are the review sentences', () => {
    expect(entry('phone-offers-face-id-or-touch-id-after-password-sign-in').whatChanged).toBe(
      'After you sign in with your password, the phone app now offers to turn on Face ID or Touch ID, so next time you can unlock with a look or a touch. It asks only on a phone that has Face ID or Touch ID set up.',
    );
    expect(entry('phone-locations-show-their-warehouse').whatChanged).toBe(
      'On the phone, a location now shows its warehouse under its name, so the Staging and Unplaced spots of different warehouses are easy to tell apart. Only warehouses you work in are named.',
    );
    expect(entry('phone-maintenance-requests-switch-is-easier-to-tap').whatChanged).toBe(
      'In the phone app, on Maintenance, the My requests and All requests switch is easier to tap: its touch area is now the full height of the control. How it looks is unchanged.',
    );
    expect(entry('phone-error-screen-clock-and-battery-readable').whatChanged).toBe(
      'On the phone, the clock and battery stay readable on the error screen in light mode.',
    );
  });

  it('the largest text sizes entry has the title and sentence of #1088 with "label, count or switch"', () => {
    const e = entry('phone-easier-to-read-at-the-largest-text-sizes');
    expect(e.title).toBe('Easier to read at the largest text sizes');
    expect(e.whatChanged).toBe(
      'In the phone app, at the largest text sizes, Locations, Categories, Accounts, Recurring POs, Users and Vendor mappings now show each name in full with its label, count or switch underneath. The Bundles header keeps Back and Refresh on screen, the cycle-count Release and Reassign sheets scroll so you can pick a reason and finish, Integrations explains itself in full, and the sign-in screen shows the email field on the first screen.',
    );
    expect(e.whatChanged).not.toContain('label or switch');
    expect(e.howItAffectsYou).toContain('"Pick up where you left off."');
    expect(e.howItAffectsYou).toContain('at the other text sizes the Reason box on Reassign stays pinned above them.');
  });

  it('N154 and N158 are the replacement texts of #1091 and #1093, and say nothing the review withdrew', () => {
    const post = entry('phone-count-post-button-stays-one-line-at-the-largest-text-sizes');
    expect(post.title).toBe('The cycle count Post button stays one line at the largest text sizes');
    expect(post.whatChanged).toBe(
      'In the mobile app, at the largest text sizes the Post button on a cycle count stays one line tall, so more of the count shows above it.',
    );
    expect(post.whyItMatters).toBe(
      "Before, at the largest text sizes the button's words wrapped to two, three or four lines, and the button covered from over a quarter to half of a small phone's screen.",
    );
    expect(post.howItAffectsYou).toContain("At the largest text sizes the button's words stop growing at the size of the app's other buttons.");
    const title = entry('phone-count-title-keeps-its-width-at-the-largest-text-sizes');
    expect(title.title).toBe('The cycle count title keeps its width at the largest text sizes');
    expect(title.whatChanged).toBe(
      "In the mobile app, at the largest text sizes, AI Scan and Scan sit on their own row under the count's title instead of beside it, so the title has the full width. In Liquid Glass, on a phone where the count's header scrolls with the page at these sizes, such as an iPhone SE, the count's reference has its own row under Back and the sync status.",
    );
    expect(title.howItAffectsYou).toContain(
      'A count started from a filter is still long enough to need one swipe.',
    );
    // The #1091 sentence about Release and Reassign no longer being under the button is withdrawn (REVIEW-1093).
    expect(post.whatChanged + post.whyItMatters + post.howItAffectsYou).not.toContain('no longer under it');
  });

  it('says "1.5.0 and later" in the summary, names no real person or place, and never says book for a recorded quantity', () => {
    expect(rel().summary).toContain('version 1.5.0 and later');
    expect(rel().summary).not.toContain("each location's warehouse");
    expect(entry('phone-offers-face-id-or-touch-id-after-password-sign-in').howItAffectsYou).toContain('which comes first can vary');
    expect(entry('phone-count-title-keeps-its-width-at-the-largest-text-sizes').whatChanged).toContain("where the count's header scrolls with the page");
    expect(texts().join('\n')).not.toMatch(/\bbook\b/i);
    expect(texts().join('\n')).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });
});
