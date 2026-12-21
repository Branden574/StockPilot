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
 * Added by docs/whats-new-authenticator-set-up-list (2026-12-15): the release
 * `authenticator-set-up-list-on-team-page-and-phone-2026-12` covers the Authenticator set-up section of the Team
 * page and the Team screen (pull request #1195, 60b514506, with migration 0628). It is published at 2026-12-15T02:30:00Z,
 * the first whole minute at or after the phone update was published, and the Liquid Glass placeholder takes the same minute.
 * Every quoted word is read from the code that holds it.
 */
const ID = 'authenticator-set-up-list-on-team-page-and-phone-2026-12';
const ENTRY = 'authenticator-set-up-section-on-the-team-page-and-screen';
const PREVIOUS = 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = () => rel().entries.find((e) => e.id === ENTRY)!;
const repo = (path: string) => readFileSync(resolve(__dirname, `../../../../../${path}`), 'utf8');
const web = (path: string) => repo(`apps/web/src/${path}`);
const core = (path: string) => repo(`packages/core/src/${path}`);
const mobile = (path: string) => repo(`apps/mobile/${path}`);
const texts = () => [
  rel().title,
  rel().summary,
  ...rel().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]),
];

describe('the authenticator set-up list release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the pending invitations release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[21]!.id).toBe(ID);
    expect(RELEASES[22]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe('2026-12-15T02:30:00Z');
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[22]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('is offered to an owner or admin who holds Invite members and to no admin without it, no manager, staff member or viewer, and is first in the key /api/version serves', () => {
    for (const role of ['owner', 'admin'] as const) {
      const viewer: ReleaseViewer = { role, permissions: ['members:invite'], enabledModules: [] };
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id), role).toContain(ID);
      const list = buildReleaseList(RELEASES, viewer, [], null);
      expect(list.releases[8]!.id).toBe(ID);
      expect(list.latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    }
    const without: ReleaseViewer = { role: 'admin', permissions: [], enabledModules: [] };
    expect(visibleReleases(RELEASES, without).map((r) => r.id), 'admin without').not.toContain(ID);
    expect(buildReleaseList(RELEASES, without, [], null).latestUnread?.id).not.toBe(ID);
    for (const role of ['manager', 'staff', 'viewer'] as const) {
      const viewer: ReleaseViewer = { role, permissions: ['members:invite'], enabledModules: [] };
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id), role).not.toContain(ID);
      expect(buildReleaseList(RELEASES, viewer, [], null).latestUnread?.id).not.toBe(ID);
    }
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|${ID}@1:published|`)).toBe(true);
  });

  it('has the one entry, with no link, told to the owner and admin roles who hold Invite members', () => {
    expect(rel().entries.map((e) => e.id)).toEqual([ENTRY]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toEqual({ roles: ['owner', 'admin'], anyPermission: ['members:invite'] });
    expect(entry().category).toBe('new');
    expect(entry().area).toBe('Team');
  });
});

describe('the authenticator set-up list release: the words, read from the code', () => {
  it('quotes the heading, the lead line, the two statuses, the empty sentence and the two failed sentences as the core file has them', () => {
    const src = core('people/authenticator-set-up.ts');
    expect(src).toContain("export const AUTHENTICATOR_SET_UP_HEADING = 'Authenticator set-up';");
    expect(src).toContain("export const AUTHENTICATOR_SET_UP_LEAD = 'These members have not set up an authenticator.';");
    expect(src).toContain("export const AUTHENTICATOR_SET_UP_ASKED = 'Needed by your setting';");
    expect(src).toContain("export const AUTHENTICATOR_SET_UP_NOT_ASKED = 'Not needed by your setting';");
    expect(src).toContain("export const AUTHENTICATOR_SET_UP_EMPTY = 'Every member has set up an authenticator.';");
    expect(src).toContain("'Could not load this list. Reload the page to try again.'");
    expect(src).toContain("'Could not load this list. Pull down to try again.'");
    const e = entry();
    expect(e.whatChanged).toContain('Authenticator set-up');
    expect(e.whatChanged).toContain('"These members have not set up an authenticator."');
    expect(e.whatChanged).toContain('"Needed by your setting" or "Not needed by your setting"');
    expect(e.whatChanged).toContain('"Every member has set up an authenticator."');
    expect(e.howItAffectsYou).toContain('"Could not load this list. Reload the page to try again." on the web');
    expect(e.howItAffectsYou).toContain('"Could not load this list. Pull down to try again." on the phone');
  });

  it('is offered to an owner or admin who holds Invite members, on the web page after Pending invites and on the phone screen after the member list', () => {
    const src = core('people/authenticator-set-up.ts');
    expect(src).toContain("if (role !== 'owner' && role !== 'admin') return false;");
    expect(src).toContain("permissions.has('members:invite')");
    expect(web('server/services/team.ts')).toContain('if (!canSeeAuthenticatorSetUp(this.ctx.role, this.ctx.permissions)) return undefined;');
    const manager = web('components/team/team-manager.tsx');
    expect(manager.indexOf('`Pending invites (${pendingInvites.length})`')).toBeGreaterThan(-1);
    expect(manager.indexOf('<AuthenticatorSetUpSection')).toBeGreaterThan(manager.indexOf('`Pending invites (${pendingInvites.length})`'));
    expect(mobile('app/(drawer)/team.tsx')).toContain('footer={setUpView ? <AuthenticatorSetUpCard view={setUpView} /> : undefined}');
    expect(mobile('src/lib/use-authenticator-set-up.ts')).toContain('canSeeAuthenticatorSetUp(role, permissions)');
    expect(entry().whyItMatters).toContain('holds Invite members');
    expect(rel().summary).toContain('holds Invite members');
    expect(entry().whatChanged).toContain('below the member list and Pending invites');
    expect(web('components/team/team-manager.tsx')).toContain('{pendingInvites.length > 0 && (');
    expect(entry().howItAffectsYou).toContain('the Team screen shows the same section after the member list');
  });

  it('names each row as the code draws it: the person, the role and the status', () => {
    const section = web('components/team/authenticator-set-up-section.tsx');
    expect(section).toContain('<TableHead>Person</TableHead>');
    expect(section).toContain('<TableHead>Role</TableHead>');
    expect(section).toContain('{row.asked ? AUTHENTICATOR_SET_UP_ASKED : AUTHENTICATOR_SET_UP_NOT_ASKED}');
    expect(section).toContain('{person.email}');
    expect(entry().whatChanged).toContain('their name, email and role');
  });

  it('says who is listed as the database function reads it', () => {
    const sql = repo('supabase/migrations/0628_members_without_authenticator_list.sql');
    expect(sql).toContain('and m.accepted_at is not null');
    expect(sql).toContain('and m.impersonation_expires_at is null');
    expect(sql).toContain('and p.disabled_at is null');
    expect(sql).toContain("and f.status = 'verified'");
    expect(entry().howItAffectsYou).toContain('Members who have not joined yet and members whose accounts are disabled are not listed.');
  });

  it('names the setting and its three choices as the Security page and the database function read them', () => {
    const page = web('app/(dashboard)/dashboard/settings/security/page.tsx');
    expect(page).toContain('title="Security"');
    expect(page).toContain('title="Organization MFA policy"');
    const editor = web('components/settings/mfa-policy-editor.tsx');
    expect(editor).toContain("label: 'Optional',");
    expect(editor).toContain("label: 'Required for admins',");
    expect(editor).toContain("label: 'Required for everyone',");
    const sql = repo('supabase/migrations/0628_members_without_authenticator_list.sql');
    expect(sql).toContain("(v_policy = 'all_required' or (v_policy = 'admins_required' and m.role in ('owner', 'admin')))");
    const t = entry().whatChanged;
    expect(t).toContain('Organization MFA policy in Settings, Security');
    expect(t).toContain('Required for everyone needs an authenticator from every member');
    expect(t).toContain('Required for admins from owners and admins');
    expect(t).toContain('Optional from no one');
  });

  it('says it is read only, and points to the places where a member sets up an authenticator, as the web and the phone name them', () => {
    expect(web('components/team/authenticator-set-up-section.tsx')).toContain('read-only');
    expect(web('app/(dashboard)/dashboard/settings/security/page.tsx')).toContain('title="Authenticator app"');
    const settings = mobile('app/(drawer)/settings.tsx');
    expect(settings).toContain('title="Two-factor"');
    expect(settings).toContain('detail="Authenticator"');
    expect(entry().howItAffectsYou).toContain('The section is for reading only: it does not ask, remind or change anyone.');
    expect(entry().whatToDo).toContain('Authenticator app in Settings, Security on the web, or Two-factor in Settings on the phone');
  });

  it('says the phone has it with the phone update of 2026-12-15, as earlier entries name the iPhone app', () => {
    expect(entry().howItAffectsYou).toContain('In the iPhone app, from the phone update of 2026-12-15 (version 1.5.0 and later; people on an older version get it after updating from the App Store)');
    expect(mobile('app.config.ts')).toContain("export const STORE_VERSION = '1.5.0';");
  });
});

describe('the authenticator set-up list release: wording', () => {
  it('says only what the app shows now: no word of what was possible before, no book, no emoji', () => {
    const all = texts().join('\n').replace(/Settings, Security/g, 'Settings, Page');
    expect(all).not.toMatch(/\bbook\b/i);
    expect(all).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(all).not.toMatch(
      /\b(previously|used to|before this|no longer|finally|bypass|vulnerab|gap|fix|fixed|leak|leaked|security|misuse|abuse|hole|attacker|anyone could|wrong)\b/i,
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
