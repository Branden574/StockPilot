import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema, type ReleaseViewer } from '@stockpilot/core';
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
 * Added by web/whats-new-invitations-read (2026-12-14): the release
 * `pending-invitations-shown-to-people-who-hold-invite-members-2026-12` covers the Admin overview line (#1166) and
 * migration 0624. It is published at the minute set on release night (the first whole minute at or after
 * migration 0624 is live), and the Liquid Glass placeholder takes the same minute. Every quoted word is read
 * from the code that holds it.
 */
const ID = 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12';
const ENTRY = 'pending-invitations-shown-to-people-who-hold-invite-members';
const PREVIOUS = 'authenticator-code-asked-before-any-organization-data-2026-12';
const NEWER = 'authenticator-set-up-list-on-team-page-and-phone-2026-12';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = () => rel().entries.find((e) => e.id === ENTRY)!;
const web = (path: string) => readFileSync(resolve(__dirname, `../../${path}`), 'utf8');
const core = (path: string) => readFileSync(resolve(__dirname, `../../../../../packages/core/src/${path}`), 'utf8');
const texts = () => [
  rel().title,
  rel().summary,
  ...rel().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]),
];

// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: this release at RELEASES[1] with the Liquid Glass placeholder at its own minute, first in the list and the newest unread notice for an owner or admin, and first in the fingerprint): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so this release is at RELEASES[2] with its own minute 2026-12-14T22:17:00Z, the new release is first in the list, the newest unread notice for an owner or admin and first in the fingerprint, and the placeholder takes 2026-12-15T02:30:00Z. Nothing is loosened.
describe('the release of web/whats-new-invitations-read: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the authenticator code release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[21]!.id).toBe(NEWER);
    expect(RELEASES[22]!.id).toBe(ID);
    expect(RELEASES[23]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe('2026-12-14T22:17:00Z');
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[23]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('is offered to every owner and admin, with or without Invite members, and to no manager, staff member or viewer, and is first in the key /api/version serves', () => {
    for (const role of ['owner', 'admin'] as const) {
      for (const permissions of [['members:invite'] as const, []] as const) {
        const viewer: ReleaseViewer = { role, permissions: [...permissions], enabledModules: [] };
        expect(visibleReleases(RELEASES, viewer).map((r) => r.id), `${role} ${permissions.length}`).toContain(ID);
        const list = buildReleaseList(RELEASES, viewer, [], null);
        // The newer release reaches the owners and admins who hold Invite members, so only they meet it first.
        const newerFirst = permissions.length > 0;
        expect(list.releases[newerFirst ? 9 : 8]!.id).toBe(ID);
        expect(list.latestUnread?.id).toBe('report-pdfs-faster-2026-12');
      }
    }
    for (const role of ['manager', 'staff', 'viewer'] as const) {
      for (const permissions of [['members:invite'] as const, []] as const) {
        const viewer: ReleaseViewer = { role, permissions: [...permissions], enabledModules: [] };
        expect(visibleReleases(RELEASES, viewer).map((r) => r.id), `${role} ${permissions.length}`).not.toContain(ID);
        expect(buildReleaseList(RELEASES, viewer, [], null).latestUnread?.id).toBe('report-pdfs-faster-2026-12');
      }
    }
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|${NEWER}@1:published|${ID}@1:published|`)).toBe(true);
  });

  it('has the one entry, with no link, told to the owner and admin roles', () => {
    expect(rel().entries.map((e) => e.id)).toEqual([ENTRY]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toEqual({ roles: ['owner', 'admin'] });
    expect(entry().category).toBe('improved');
    expect(entry().area).toBe('Invitations');
  });
});

describe('the release of web/whats-new-invitations-read: the words, read from the code', () => {
  it('names the permission by its label and the Admin overview card by its title', () => {
    expect(core('constants/permissions.ts')).toContain("'members:invite': {\n    group: 'Members',\n    label: 'Invite members',");
    const page = web('app/(dashboard)/dashboard/admin/page.tsx');
    expect(page).toContain("const canSeeInvites = can(ctx, 'members:invite');");
    expect(page).toContain("title: 'Users & invites',");
    expect(page).toContain('`${membersRes.count ?? 0} active`');
    const t = entry().whatChanged;
    expect(t).toContain('the permission Invite members');
    expect(t).toContain('Users & invites card');
    expect(t).toContain('"7 active"');
  });

  it('the Team page and its list ask the same permission, and the list is titled as the entry says', () => {
    expect(web('app/(dashboard)/dashboard/team/page.tsx')).toContain("if (!can(ctx, 'members:invite')) {");
    expect(web('server/services/team.ts')).toContain("assertPermission(this.ctx, 'members:invite');");
    expect(web('components/team/team-manager.tsx')).toContain('`Pending invites (${pendingInvites.length})`');
    expect(entry().whatChanged).toContain('Pending invites list');
  });

  it('the owner and the admin role hold the permission by default, and the screen is named as the entry says', () => {
    const perms = core('constants/permissions.ts');
    expect(perms).toContain('owner: ALL_PERMISSIONS,');
    expect(perms).toContain("(p) => p !== 'billing:manage' && p !== 'maintenance_requests:configure',");
    const roles = web('app/(dashboard)/dashboard/settings/roles/page.tsx');
    expect(roles).toContain('title="Roles & permissions"');
    expect(entry().whatToDo).toContain('Settings, Roles & permissions');
    expect(rel().summary).toContain('Roles & permissions');
  });
});

describe('the release of web/whats-new-invitations-read: wording', () => {
  it('says only what the app asks from now on: no word of what was possible before, no book, no emoji', () => {
    const all = texts().join('\n');
    expect(all).not.toMatch(/\bbook\b/i);
    expect(all).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(all).not.toMatch(
      /\b(previously|used to|before this|no longer|bypass|vulnerab|gap|fix|fixed|leak|leaked|security|misuse|abuse|hole|anyone could|wrong)\b/i,
    );
  });

  it('stays inside the schema limits', () => {
    const e = entry();
    expect(rel().title.length).toBeLessThanOrEqual(120);
    expect(rel().summary.length).toBeLessThanOrEqual(500);
    expect(e.title.length).toBeLessThanOrEqual(120);
    for (const s of [e.whatChanged, e.whyItMatters, e.howItAffectsYou]) expect(s.length).toBeLessThanOrEqual(600);
    expect(e.whatToDo.length).toBeLessThanOrEqual(400);
  });
});
