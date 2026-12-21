import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
 * Added by wn/whats-new-1211b (2026-12-11): five web releases published below the Liquid Glass placeholder, each at its own whole minute
 * after the production deployment of its pull request: #1081 (N120, N121), #1083 (N130, N131), #1086 (N152), #1085 (N150) and
 * #1084 (N140, N141, N153). The texts of the reviewed entries are pinned word for word.
 */
const PO = 'po-import-picker-and-rack-grid-long-names-2026-12';
const KEYS = 'keyboard-focus-and-upload-boxes-2026-12';
const FAILED = 'failed-page-reads-show-in-the-page-2026-12';
const PHOTOS = 'items-and-books-preview-photos-follow-the-mouse-2026-12';
const VIDEO = 'procedure-video-and-delivery-map-fixes-2026-12';
const SINGLE = 'single-label-prints-at-the-avery-first-label-2026-12';
const NEW_IDS = [VIDEO, PHOTOS, FAILED, KEYS, PO];
const rel = (id: string) => RELEASES.find((r) => r.id === id)!;
const entry = (id: string, eid: string) => rel(id).entries.find((e) => e.id === eid)!;
const web = (p: string) => readFileSync(resolve(__dirname, '../../', p), 'utf8');
const texts = (id: string) => [
  rel(id).title,
  rel(id).summary,
  ...rel(id).entries.flatMap((e) => [
    e.title,
    e.whatChanged,
    e.whyItMatters,
    e.howItAffectsYou,
    e.whatToDo,
  ]),
];

const everything: ReleaseViewer = {
  role: 'owner',
  permissions: [
    'items:read',
    'items:update',
    'items:create',
    'items:import',
    'categories:manage',
    'stock:transfer',
    'purchase_orders:manage',
  ],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
const nobody: ReleaseViewer = { role: 'viewer', permissions: [], enabledModules: [] };

// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the five releases of wn/whats-new-1211b: order, status, minutes and offering', () => {
  it('are published, newest first, directly below the Liquid Glass placeholder and above the single label release', () => {
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[0]!.status).toBe('draft');
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES.slice(31, 37).map((r) => r.id)).toEqual([...NEW_IDS, SINGLE]);
    for (const id of NEW_IDS) {
      expect(RELEASES.filter((r) => r.id === id)).toHaveLength(1);
      expect(rel(id).status).toBe('published');
      expect(rel(id).revision).toBe(1);
    }
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('each has a whole minute after the production deployment of its pull request, in the past, and the placeholder takes the newest', () => {
    // Production deployments (GitHub deployments, state success): #1081 14:11:12Z, #1083 14:22:34Z, #1086 15:12:28Z, #1085 16:39:45Z, #1084 16:42:07Z.
    const deployed: Record<string, string> = {
      [PO]: '2026-12-11T14:11:12Z',
      [KEYS]: '2026-12-11T14:22:34Z',
      [FAILED]: '2026-12-11T15:12:28Z',
      [PHOTOS]: '2026-12-11T16:39:45Z',
      [VIDEO]: '2026-12-11T16:42:07Z',
    };
    expect(rel(PO).publishedAt).toBe('2026-12-11T14:12:00Z');
    expect(rel(KEYS).publishedAt).toBe('2026-12-11T14:23:00Z');
    expect(rel(FAILED).publishedAt).toBe('2026-12-11T15:13:00Z');
    expect(rel(PHOTOS).publishedAt).toBe('2026-12-11T16:40:00Z');
    expect(rel(VIDEO).publishedAt).toBe('2026-12-11T16:43:00Z');
    for (const id of NEW_IDS) {
      const at = Date.parse(rel(id).publishedAt);
      expect(rel(id).publishedAt).toMatch(/:00Z$/);
      expect(at).toBeGreaterThan(Date.parse(deployed[id]!));
      expect(at - Date.parse(deployed[id]!)).toBeLessThan(120_000);
      expect(at).toBeLessThanOrEqual(Date.now());
    }
    const minutes = [...NEW_IDS, SINGLE].map((id) => rel(id).publishedAt);
    expect(new Set(minutes).size).toBe(6);
    expect([...minutes].sort().reverse()).toEqual(minutes);
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
  });

  it('are offered, are in the key /api/version serves, and the newest one is unread first', () => {
    for (const id of NEW_IDS) {
      expect(visibleReleases(RELEASES, everything).map((r) => r.id)).toContain(id);
    }
    expect(
      registryFingerprint(RELEASES).startsWith(
        `phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|authenticator-set-up-list-on-team-page-and-phone-2026-12@1:published|pending-invitations-shown-to-people-who-hold-invite-members-2026-12@1:published|authenticator-code-asked-before-any-organization-data-2026-12@1:published|phone-sign-in-notice-help-desk-view-and-export-files-2026-12@1:published|joining-from-an-invitation-confirms-an-emailed-code-2026-12@1:published|invitation-limits-photo-identification-limit-and-public-link-access-2026-12@1:published|phone-email-status-workspace-removal-and-proof-of-delivery-2026-12@1:published|return-links-signature-photos-schedule-and-warehouse-limits-2026-12@1:published|view-permission-and-charter-saves-2026-12@1:published|phone-face-id-offer-warehouse-names-and-largest-text-sizes-2026-12@1:published|` + NEW_IDS.map((id) => `${id}@1:published`).join('|') + `|${SINGLE}@1:published`,
      ),
    ).toBe(true);
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe('phone-long-lists-and-adjustments-2026-12');
  });

  it('read state is keyed by the release id: reading one release leaves the others unread', () => {
    const read = {
      release_id: FAILED,
      revision: 1,
      dismissed_at: null,
      opened_at: '2026-12-11T16:44:00Z',
      read_at: '2026-12-11T16:44:00Z',
    };
    const list = buildReleaseList(RELEASES, everything, [read], null);
    expect(list.latestUnread?.id).toBe('phone-long-lists-and-adjustments-2026-12');
    const unread = list.releases.filter((r) => !r.state.read).map((r) => r.id);
    expect(unread).toEqual(expect.arrayContaining([VIDEO, PHOTOS, KEYS, PO]));
    expect(unread).not.toContain(FAILED);
  });

  it('plain text, no markup characters, no exclamation mark, and never the recorded-quantity word', () => {
    for (const id of NEW_IDS) {
      for (const t of texts(id)) {
        expect(t).not.toMatch(/[<>!]/);
        expect(t.toLowerCase()).not.toMatch(/\bbook\b/);
      }
    }
  });
});

describe('who is told', () => {
  it('names the permission and module the feature needs', () => {
    expect(
      entry(PO, 'po-import-long-matched-item-name-does-not-stretch-the-table').audience,
    ).toEqual({
      anyPermission: ['purchase_orders:manage'],
      modules: ['po_imports'],
    });
    expect(
      entry(PO, 'rack-grid-long-other-row-names-are-not-cut-to-a-few-letters').audience,
    ).toEqual({
      anyPermission: ['stock:transfer'],
    });
    expect(
      entry(KEYS, 'notice-no-longer-covers-the-control-you-tabbed-to').audience,
    ).toBeUndefined();
    expect(entry(KEYS, 'tab-skips-the-invisible-file-input-in-upload-boxes').audience).toEqual({
      anyPermission: ['items:update', 'items:create', 'categories:manage', 'items:import'],
    });
    expect(entry(FAILED, 'failed-read-shows-in-the-page-with-try-again').audience).toBeUndefined();
    expect(
      entry(PHOTOS, 'preview-photos-are-fetched-when-the-mouse-is-on-the-list').audience,
    ).toEqual({
      anyPermission: ['items:read'],
    });
    expect(entry(VIDEO, 'procedure-video-that-cannot-play-says-so').audience).toEqual({
      modules: ['procedures'],
    });
    expect(
      entry(VIDEO, 'delivery-map-shows-driver-and-delivery-site-and-comes-back').audience,
    ).toEqual({ modules: ['live_tracking'] });
  });

  it('a member with no permission and no module is told only of the two entries that name nobody', () => {
    const ids = visibleReleases(RELEASES, nobody).map((r) => r.id);
    expect(ids).toContain(KEYS);
    expect(ids).toContain(FAILED);
    for (const id of [PO, PHOTOS, VIDEO]) expect(ids).not.toContain(id);
    const keys = visibleReleases(RELEASES, nobody).find((r) => r.id === KEYS)!;
    expect(keys.entries.map((e) => e.id)).toEqual([
      'notice-no-longer-covers-the-control-you-tabbed-to',
    ]);
  });

  it('the delivery map entry is for organizations with Live tracking, because the map is on a public page members do not open', () => {
    expect(web('app/r/track/page.tsx').length).toBeGreaterThan(0);
    expect(web('components/orders/track-form.tsx')).toContain('<DeliveryMap');
    expect(MODULE_REGISTRY.live_tracking.title).toBe('Live tracking');
    expect(
      entry(VIDEO, 'delivery-map-shows-driver-and-delivery-site-and-comes-back').link,
    ).toBeUndefined();
  });
});

describe('the reviewed words, pinned', () => {
  it('N120 and N121: the replacement texts of REVIEW-1081', () => {
    const a = entry(PO, 'po-import-long-matched-item-name-does-not-stretch-the-table');
    expect(a.title).toBe('A long matched item name no longer stretches the PO import review table');
    expect(a.whatChanged).toBe(
      'On the purchase order import review page, the Internal item picker now shrinks when the table is short of room. A long item name is cut off with an ellipsis instead of stretching the table, and the whole name shows when you rest the pointer on the picker. On a wider window the picker grows again and shows the whole name when it fits.',
    );
    expect(a.whyItMatters).toBe(
      'Before, a line matched to an item with a long name made the Internal item column as wide as the whole name. At a 1280 pixel wide window that pushed the Skip column, and in the Classic design the edge of the picker, past the right edge.',
    );
    expect(a.howItAffectsYou).toBe(
      'At a 1280 pixel wide window the table fits without scrolling sideways when its other columns are short. It can still scroll sideways on narrower windows, or when another column is wide (a long vendor number or a product group name, for example). The Create button is under the picker, as before. The phone is unchanged.',
    );
    expect(a.whatToDo).toBe('No action needed.');
    const b = entry(PO, 'rack-grid-long-other-row-names-are-not-cut-to-a-few-letters');
    expect(b.title).toBe(
      'Rack grid: long names in the Other row are no longer cut to a few letters',
    );
    expect(b.whatChanged).toBe(
      'On the web, in Place on a Staging line, Place selected and Transfer stock, a place in the Other row of the rack grid whose name is long (one that fits no aisle, such as Receiving Dock or Overflow Shelf East) now gets a wider tile and up to two lines, instead of being cut to a few letters.',
    );
    expect(b.whyItMatters).toBe(
      'Before, two places that start the same way, such as Receiving Dock and Receiving Bay, both read "Recei..." and could not be told apart.',
    );
    expect(b.howItAffectsYou).toBe(
      'Racks in aisle rows, such as 28-A, look the same as before, and so does an Other row that holds only short names, such as 100 or Rack 5. A name too long for two lines is still cut at the end of the second line. This is a web change.',
    );
  });

  it('N120: the hover title the entry relies on is on the picker, in the form "SKU · name" (a middle dot)', () => {
    const src = web('components/inventory/item-combobox.tsx');
    expect(src).toContain('title');
    expect(src).toContain('·');
  });

  it('N130 and N131: the drafted sentences, with REVIEW-1083 R3 (photo and video upload boxes)', () => {
    expect(entry(KEYS, 'notice-no-longer-covers-the-control-you-tabbed-to').whatChanged).toContain(
      "Keyboard users: the What's New notice no longer covers the control you tabbed to; the page scrolls it clear of the notice.",
    );
    expect(entry(KEYS, 'tab-skips-the-invisible-file-input-in-upload-boxes').whatChanged).toBe(
      "Keyboard users: Tab no longer stops on an invisible control in the photo and video upload boxes (Images on an item's page, Photos on New item, Videos on a procedure). Choose files is the stop. The CSV import drop zone now shows a focus ring.",
    );
    const center = web('components/updates/update-center.tsx');
    expect(center).toContain("root.setAttribute('data-sp-tab-focus', '')");
    expect(web('components/inventory/image-uploader.tsx')).toContain('tabIndex={-1}');
  });

  it('N152: the REVIEW-1086 R4 sentence, and the four pages use the in-page read', () => {
    expect(entry(FAILED, 'failed-read-shows-in-the-page-with-try-again').whatChanged).toBe(
      'On the web, if Items, Books, Reports or the Overview cannot be read, the page now says so in place: the page title stays, with a "We couldn\'t load…" notice and a Try again button, instead of an error card in place of the whole page.',
    );
    for (const p of [
      'app/(dashboard)/dashboard/inventory/page.tsx',
      'app/(dashboard)/dashboard/books/page.tsx',
      'app/(dashboard)/dashboard/reports/page.tsx',
      'app/(dashboard)/dashboard/page.tsx',
    ]) {
      expect(web(p)).toContain('readInPage');
    }
  });

  it('N150: the REVIEW-1085 R3 text, with no speed claim and no "full-size"', () => {
    const e = entry(PHOTOS, 'preview-photos-are-fetched-when-the-mouse-is-on-the-list');
    expect(e.whatChanged).toBe(
      'Items and Books used to fetch a larger preview photo for each row on the first page every time the page opened, on every device. A phone or tablet no longer fetches them, and a computer fetches them when your mouse first moves onto the list. Hover previews work as before.',
    );
    expect(rel(PHOTOS).summary).toContain(e.whatChanged);
    for (const t of texts(PHOTOS)) {
      expect(t).not.toMatch(/full-size|faster|speed|quicker/i);
    }
  });

  it('N140, N141 and N153: the REVIEW-1084 texts, with the delta sentence for the gap', () => {
    expect(entry(VIDEO, 'procedure-video-that-cannot-play-says-so').whatChanged).toBe(
      'A procedure video that cannot be played now says "This video failed to load — its link may have expired. Refresh the page to try again." instead of showing a black box with controls that do nothing. On the Procedures list, a video thumbnail that cannot be shown is replaced by the plain colour placeholder. Web only.',
    );
    expect(web('components/procedures/video-player.tsx')).toContain(
      'This video failed to load — its link may have expired. Refresh the page to try again.',
    );
    const map = entry(
      VIDEO,
      'delivery-map-shows-driver-and-delivery-site-and-comes-back',
    ).whatChanged;
    expect(map).toBe(
      "On a requester's tracking page, the delivery map now shows the driver and the delivery site together, zoomed to fit both, and refits as the driver moves. If the requester pans or zooms the map, the view stays where they put it and the driver pin keeps moving; reloading the page starts following again. If the driver's location stops for more than five minutes and then comes back, the map draws again by itself; before, it stayed empty until the page was reloaded. A delivery site with no map position shows the driver only, as before. Needs Live tracking.",
    );
    expect(web('server/services/delivery-tracking.ts')).toContain('const STALE_SEC = 5 * 60;');
  });
});
