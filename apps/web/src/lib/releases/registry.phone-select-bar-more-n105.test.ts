import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { audienceIncludes, PERMISSIONS, releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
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
 * Added by wn/phone-n105-published (2026-12-10): the phone release for N105 (#1072) is PUBLISHED at 2026-12-10T22:37:00Z, the first
 * whole minute after its update was created (runtime 1.5.0, update group 63a5f0b7-2d16-48ab-8d53-e74f3bb8f518, update id
 * 01a26219-dea7-7d19-a89b-b31ddbbf99fd, created 2026-12-10T22:36:32Z, built from 24c9af92a). It is RELEASES[2], directly below the Liquid
 * Glass placeholder, which holds the same minute. Every sentence of its two entries is pinned below to the phone code it describes.
 */
const ID = 'phone-select-bar-more-at-the-largest-text-sizes-2026-12';
const BAR_ENTRY = 'phone-select-bar-more-button-at-the-largest-text-sizes';
const REVIEWS_ENTRY = 'phone-group-and-ungroup-reviews-heading-scrolls-at-the-largest-text-sizes';
const NOTICE = 'notice-print-and-label-sheet-pages-2026-12';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => rel().entries.find((e) => e.id === id)!;
const mobile = (p: string) => readFileSync(resolve(__dirname, '../../../../mobile', p), 'utf8');
const words = (id: string) => {
  const e = entry(id);
  return [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo].join('\n');
};
const everything: ReleaseViewer = { role: 'owner', permissions: [...PERMISSIONS], enabledModules: [] };
const noItems: ReleaseViewer = { role: 'staff', permissions: [], enabledModules: [] };
const noComments = (src: string) =>
  src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the phone select bar More release (N105): order, status, minute and offering', () => {
  it('is published at 22:37, directly below the Liquid Glass placeholder (same minute) and above the notice release, with two entries', () => {
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[0]?.status).toBe('draft');
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES[40]?.id).toBe(ID);
    expect(RELEASES[41]?.id).toBe(NOTICE);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe('2026-12-10T22:37:00Z');
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(rel().entries.map((e) => e.id)).toEqual([BAR_ENTRY, REVIEWS_ENTRY]);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('is dated after its update was created, on a whole minute, in the past', () => {
    const at = Date.parse(rel().publishedAt);
    expect(at % 60_000).toBe(0);
    expect(at).toBeGreaterThan(Date.parse('2026-12-10T22:36:32Z'));
    expect(at).toBeLessThanOrEqual(Date.now());
  });

  it('is offered to a reader with items:read, in the list, as the newest notice and first in the /api/version key, and to no reader without it', () => {
    for (const id of [BAR_ENTRY, REVIEWS_ENTRY]) {
      expect(audienceIncludes(entry(id).audience, everything)).toBe(true);
      expect(audienceIncludes(entry(id).audience, noItems)).toBe(false);
    }
    expect(entry(BAR_ENTRY).audience).toEqual({ anyPermission: ['items:read'] });
    expect(entry(REVIEWS_ENTRY).audience).toEqual({ anyPermission: ['items:update'] });
    const readOnly: ReleaseViewer = { role: 'viewer', permissions: ['items:read'], enabledModules: [] };
    expect(visibleReleases(RELEASES, readOnly).find((r) => r.id === ID)?.entries.map((e) => e.id)).toEqual([BAR_ENTRY]);
    expect(visibleReleases(RELEASES, everything).map((r) => r.id)).toContain(ID);
    expect(visibleReleases(RELEASES, noItems).map((r) => r.id)).not.toContain(ID);
    const list = buildReleaseList(RELEASES, everything, [], null);
    // Re-pinned by docs/whats-new-audit-wording (2026-12-13; was: list.releases[10]): the web release of 2026-12-12 and 2026-12-13 now holds an entry without a module (the Audit log wording), so it is also listed for this reader, who has no module on, and the releases below it are one place lower. Nothing is loosened.
    expect(list.releases[29]?.id).toBe(ID);
    expect(buildReleaseList(RELEASES, everything, [{ release_id: 'phone-count-done-and-scan-way-back-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T07:23:00Z', read_at: '2026-12-21T07:23:00Z' }, { release_id: 'phone-long-counts-open-quickly-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T07:23:00Z', read_at: '2026-12-21T07:23:00Z' }, { release_id: 'phone-long-lists-and-adjustments-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T07:23:00Z', read_at: '2026-12-21T07:23:00Z' }, { release_id: 'report-pdfs-faster-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T07:23:00Z', read_at: '2026-12-21T07:23:00Z' }, { release_id: 'reports-count-every-row-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T06:46:00Z', read_at: '2026-12-21T06:46:00Z' }, { release_id: 'item-forms-offer-your-charters-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-21T00:14:00Z', read_at: '2026-12-21T00:14:00Z' }, { release_id: 'phone-reinstall-asks-for-sign-in-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-20T20:52:00Z', read_at: '2026-12-20T20:52:00Z' }, { release_id: 'long-lists-load-more-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-20T18:25:00Z', read_at: '2026-12-20T18:25:00Z' }, { release_id: 'public-order-lists-and-rental-orders-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-19T18:32:00Z', read_at: '2026-12-19T18:32:00Z' }, { release_id: 'purchase-order-received-line-by-line-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-19T18:10:00Z', read_at: '2026-12-19T18:10:00Z' }, { release_id: 'authenticator-changes-are-emailed-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T21:56:00Z', read_at: '2026-12-15T21:56:00Z' }, { release_id: 'tracking-page-return-button-for-older-orders-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T18:33:00Z', read_at: '2026-12-15T18:33:00Z' }, { release_id: 'assign-delivery-list-skips-disabled-members-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T17:56:00Z', read_at: '2026-12-15T17:56:00Z' }, { release_id: 'phone-order-load-error-try-again-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T13:26:00Z', read_at: '2026-12-15T13:26:00Z' }, { release_id: 'phone-receive-every-line-and-scan-notice-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T11:17:00Z', read_at: '2026-12-15T11:17:00Z' }, { release_id: 'purchase-order-lines-and-import-re-parse-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T10:56:00Z', read_at: '2026-12-15T10:56:00Z' }, { release_id: 'phone-order-photos-and-import-review-lines-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T10:15:00Z', read_at: '2026-12-15T10:15:00Z' }, { release_id: 'long-lists-imports-and-the-public-order-form-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T09:49:00Z', read_at: '2026-12-15T09:49:00Z' }, { release_id: 'exports-photos-accounts-counts-and-background-tabs-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T07:44:00Z', read_at: '2026-12-15T07:44:00Z' }, { release_id: 'item-boxes-on-five-screens-search-all-items-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T06:08:00Z', read_at: '2026-12-15T06:08:00Z' }, { release_id: 'authenticator-set-up-list-on-team-page-and-phone-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-15T02:30:00Z', read_at: '2026-12-15T02:30:00Z' }, { release_id: 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T22:17:00Z', read_at: '2026-12-14T22:17:00Z' }, { release_id: 'authenticator-code-asked-before-any-organization-data-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T19:32:00Z', read_at: '2026-12-14T19:32:00Z' }, { release_id: 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T13:45:00Z', read_at: '2026-12-14T13:45:00Z' }, { release_id: 'joining-from-an-invitation-confirms-an-emailed-code-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T06:39:00Z', read_at: '2026-12-14T06:39:00Z' }, { release_id: 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T04:19:00Z', read_at: '2026-12-14T04:19:00Z' }, { release_id: 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-14T02:38:00Z', read_at: '2026-12-14T02:38:00Z' }, { release_id: 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-13T19:00:00Z', read_at: '2026-12-13T19:00:00Z' }, { release_id: 'view-permission-and-charter-saves-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-12T03:15:00Z', read_at: '2026-12-12T03:15:00Z' }, { release_id: 'phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-12T00:00:00Z', read_at: '2026-12-12T00:00:00Z' }, { release_id: 'procedure-video-and-delivery-map-fixes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' }, { release_id: 'items-and-books-preview-photos-follow-the-mouse-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' }, { release_id: 'failed-page-reads-show-in-the-page-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' }, { release_id: 'keyboard-focus-and-upload-boxes-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' }, { release_id: 'po-import-picker-and-rack-grid-long-names-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T16:44:00Z', read_at: '2026-12-11T16:44:00Z' }, { release_id: 'single-label-prints-at-the-avery-first-label-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' }, { release_id: 'item-page-head-fits-narrow-windows-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' }, { release_id: 'low-stock-alert-switch-works-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' }, { release_id: 'avery-sheet-labels-print-in-the-sheet-positions-2026-12', revision: 1, dismissed_at: null, opened_at: '2026-12-11T03:14:00Z', read_at: '2026-12-11T03:14:00Z' }], null).latestUnread?.id).toBe(ID);
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|authenticator-set-up-list-on-team-page-and-phone-2026-12@1:published|pending-invitations-shown-to-people-who-hold-invite-members-2026-12@1:published|authenticator-code-asked-before-any-organization-data-2026-12@1:published|phone-sign-in-notice-help-desk-view-and-export-files-2026-12@1:published|joining-from-an-invitation-confirms-an-emailed-code-2026-12@1:published|invitation-limits-photo-identification-limit-and-public-link-access-2026-12@1:published|phone-email-status-workspace-removal-and-proof-of-delivery-2026-12@1:published|return-links-signature-photos-schedule-and-warehouse-limits-2026-12@1:published|view-permission-and-charter-saves-2026-12@1:published|phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12@1:published|procedure-video-and-delivery-map-fixes-2026-12@1:published|items-and-books-preview-photos-follow-the-mouse-2026-12@1:published|failed-page-reads-show-in-the-page-2026-12@1:published|keyboard-focus-and-upload-boxes-2026-12@1:published|po-import-picker-and-rack-grid-long-names-2026-12@1:published|single-label-prints-at-the-avery-first-label-2026-12@1:published|item-page-head-fits-narrow-windows-2026-12@1:published|low-stock-alert-switch-works-2026-12@1:published|avery-sheet-labels-print-in-the-sheet-positions-2026-12@1:published|${ID}@1:published|${NOTICE}@1:published`)).toBe(true);
  });

  it('says nothing with a markup character, an exclamation mark or the recorded-quantity word, and says it is the phone', () => {
    for (const t of [rel().title, rel().summary, words(BAR_ENTRY), words(REVIEWS_ENTRY)]) {
      expect(t).not.toMatch(/[<>!]/);
      expect(t.toLowerCase()).not.toMatch(/\bbook\b/);
    }
    expect(rel().title.startsWith('Phone:')).toBe(true);
    expect(rel().summary).toContain('In the iPhone app, version 1.5.0 and later');
    expect(entry(BAR_ENTRY).whatChanged).toContain('In the iPhone app, version 1.5.0 and later');
    expect(entry(REVIEWS_ENTRY).whatChanged).toContain('In the iPhone app, version 1.5.0 and later');
  });
});

describe('the select bar entry is read against the phone code', () => {
  const bar = noComments(mobile('src/components/count-select-bar.tsx'));
  const more = noComments(mobile('src/lib/select-bar-more.ts'));
  const layout = noComments(mobile('src/lib/dynamic-type-layout.ts'));

  it('"at the largest text sizes": the fold is the stacked-row rule, a text scale above 1.4, from the first accessibility size, and follows the text size alone', () => {
    expect(layout).toContain('export const ROW_STACK_FONT_SCALE = 1.4;');
    expect(layout).toContain('return fontScale > threshold;');
    expect(layout).toMatch(/export function selectBarCollapses\([^)]*\): boolean \{\s*return shouldStackRow\(fontScale\);/);
    expect(bar).toContain('const collapsed = selectBarCollapses(fontScale);');
    expect(bar).not.toMatch(/collapsed[^;]*width/);
    expect(entry(BAR_ENTRY).howItAffectsYou).toContain('The bar changes with the text size alone, so an iPad at these sizes has More too');
    expect(entry(BAR_ENTRY).howItAffectsYou).toContain('At the other text sizes nothing changes.');
  });

  it('"shows the count, a More button and Review": the folded bar draws the count, a More button and Review beside it', () => {
    expect(bar).toContain('{count} selected');
    expect(bar).toContain('accessibilityLabel="More actions"');
    expect(bar).toMatch(/\{collapsed \? \(\s*<Pressable\s+onPress=\{openMore\}/);
    expect(bar).toMatch(/\n\s*More\n/);
    expect(bar).toContain('{offers.review ? (');
    expect(entry(BAR_ENTRY).whatChanged).toContain('now shows the count, a More button and Review.');
    expect(entry(BAR_ENTRY).howItAffectsYou).toContain('Review stays beside it for those who are offered Review.');
  });

  it('"Clear, Group selected, Ungroup and Start an order are in the menu that More opens, in that order": the pure list and the labels', () => {
    expect(more).toContain("const out: SelectBarMoreChoice[] = ['clear'];");
    const order = [
      "if (offers.canGroup) out.push('group');",
      "if (offers.canUngroup) out.push('ungroup');",
      "if (offers.canStartOrder) out.push('startOrder');",
    ].map((s) => more.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(bar).toContain("clear: 'Clear',");
    expect(bar).toContain(' group: GROUP_COPY.bulkAction,');
    expect(bar).toContain(' ungroup: UNGROUP_COPY.bulkAction,');
    expect(bar).toContain(' startOrder: START_ORDER_COPY,');
    const core = readFileSync(resolve(__dirname, '../../../../../packages/core/src/inventory/grouping-contract.ts'), 'utf8');
    expect(core).toContain("bulkAction: 'Group selected',");
    expect(core).toContain("bulkAction: 'Ungroup',");
    expect(mobile('src/lib/order-storefront/start-order-items.ts')).toContain("export const START_ORDER_COPY = 'Start an order';");
    expect(entry(BAR_ENTRY).whatChanged).toContain('Clear, Group selected, Ungroup and Start an order are in the menu that More opens, in that order');
  });

  it('"each one does what its button did before": a choice runs the function the inline button runs', () => {
    expect(bar).toContain('clear: () => countSelection.clear(),');
    expect(bar).toContain('group: () => void openGroup(),');
    expect(bar).toContain('ungroup: () => void openUngroup(),');
    expect(bar).toContain(' startOrder,');
    expect(bar).toContain('run: actions[id],');
    expect(bar).toContain('onPress={() => void openGroup()}');
    expect(bar).toContain('onPress={() => void openUngroup()}');
    expect(bar).toContain('onPress={startOrder}');
    expect(bar).toContain('(i) => choices[i]?.run()');
    expect(entry(BAR_ENTRY).whatChanged).toContain('each one does what its button did before');
  });

  it('"shows only what you were offered before": each choice sits behind the gate of its inline button', () => {
    expect(bar).toContain('selectBarMoreChoices({ canGroup, canUngroup, canStartOrder })');
    expect(bar).toContain('const canStartOrder = startOrderOffered({ role, permissions, enabledModules });');
    expect(bar).toContain('{canGroup ? (');
    expect(bar).toContain('{canUngroup ? (');
    expect(bar).toContain('{canStartOrder ? (');
    expect(entry(BAR_ENTRY).whatChanged).toContain('Group selected where you can group, Ungroup when a grouped record is ticked, and Start an order where your account can order.');
    expect(mobile('src/lib/order-storefront/start-order-items.ts')).toContain('orders:request');
  });

  it('"More is dimmed until something is ticked": More is disabled at a count of 0', () => {
    expect(bar).toMatch(/onPress=\{openMore\}\s+disabled=\{count === 0\}/);
    expect(bar).toContain("color={count === 0 ? c.ink4 : c.ink}");
    expect(entry(BAR_ENTRY).howItAffectsYou).toContain('More is dimmed until something is ticked.');
  });

  it('"Tap outside the menu to close it without choosing": the iPhone sheet has a Cancel row after the choices, and a dismissed sheet answers Cancel, which runs nothing', () => {
    expect(bar).toContain("options: [...choices.map((ch) => ch.label), 'Cancel'],");
    expect(bar).toContain('cancelButtonIndex: choices.length,');
    expect(bar).toContain('(i) => choices[i]?.run()');
    expect(entry(BAR_ENTRY).howItAffectsYou).toContain('Tap outside the menu to close it without choosing');
  });

  it('every word in the bar has the same text-size ceiling now', () => {
    expect(bar).toContain('maxFontSizeMultiplier={capTo(13, TYPE_CEILING.control)}');
    expect(bar.match(/maxFontSizeMultiplier=\{capTo\(1[23](\.5)?, TYPE_CEILING\.control\)\}/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it('"on Items and Books": the bar is mounted by the Items tab and the Books tab, and the iPad folds too (tablet support is on)', () => {
    expect(mobile('app/(drawer)/(tabs)/inventory.tsx')).toContain('<CountSelectBar');
    expect(mobile('app/(drawer)/(tabs)/books.tsx')).toContain('<CountSelectBar');
    expect(mobile('app.config.ts')).toContain('supportsTablet: true,');
    expect(rel().summary).toContain('select bar on Items and Books keeps the count and Review');
  });
});

describe('the Group and Ungroup reviews entry is read against the phone code', () => {
  const layout = noComments(mobile('src/lib/dynamic-type-layout.ts'));
  const group = noComments(mobile('app/group-selected.tsx'));
  const ungroup = noComments(mobile('app/ungroup-selected.tsx'));

  it('"at the largest text sizes": the rule is the stacked-row rule', () => {
    expect(layout).toMatch(/export function groupHeadScrolls\([^)]*\): boolean \{\s*return shouldStackRow\(fontScale\);/);
    expect(group).toContain('const headScrolls = groupHeadScrolls(fontScale);');
    expect(ungroup).toContain('const headScrolls = groupHeadScrolls(fontScale);');
  });

  it('"the title and the sentence under it scroll up with the records": the heading is drawn above the scroll only when it does not scroll, and as the scroll\'s first child when it does', () => {
    for (const src of [group, ungroup]) {
      expect(src).toContain('{headScrolls ? null : head}');
      expect(src).toContain('{headScrolls ? <View style={{ marginHorizontal: lg ? -16 : -20 }}>{head}</View> : null}');
      expect(src.indexOf('{headScrolls ? null : head}')).toBeLessThan(src.indexOf('<ScrollView'));
      expect(src.indexOf('<ScrollView')).toBeLessThan(src.indexOf('{headScrolls ? <View'));
    }
    expect(group).toContain('{GROUP_COPY.title(itemIds.length)}');
    expect(group).toContain('{GROUP_COPY.intro}');
    expect(entry(REVIEWS_ENTRY).whatChanged).toContain('the title and the sentence under it in the Group review and in the Ungroup review now scroll up with the records');
  });

  it('"the buttons at the bottom stay where they were": the footer is not inside the scroll', () => {
    expect(ungroup).toMatch(/position: 'absolute'/);
    expect(ungroup).toContain('footerReservation(');
    expect(group).toContain('footerReservation(');
    expect(entry(REVIEWS_ENTRY).howItAffectsYou).toContain('The buttons at the bottom stay where they were.');
  });

  it('"the Group name box where the Group review has one": the name field is in the Group review only when a new group is chosen, so no sentence promises one everywhere', () => {
    expect(group).toContain("{mode === 'new' ? (");
    expect(group).toContain('label={GROUP_COPY.nameLabel}');
    expect(group.indexOf("{mode === 'new' ? (")).toBeLessThan(group.indexOf('label={GROUP_COPY.nameLabel}'));
    expect(entry(REVIEWS_ENTRY).howItAffectsYou).toContain('the Group name box where the Group review has one');
    expect(words(REVIEWS_ENTRY)).not.toMatch(/name box (on|in) Books/i);
  });
});

describe('the registry comment records where the release comes from', () => {
  it('names the update, its group, the build and the runtime 1.4.0 note', () => {
    const src = readFileSync(resolve(__dirname, 'registry.ts'), 'utf8');
    for (const s of ['01a26219-dea7-7d19-a89b-b31ddbbf99fd', '63a5f0b7-2d16-48ab-8d53-e74f3bb8f518', '2026-12-10T22:36:32Z', '24c9af92a', 'Runtime 1.4.0 got no update']) {
      expect(src, s).toContain(s);
    }
  });
});
