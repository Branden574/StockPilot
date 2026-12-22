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
 * Added by web/whats-new-gate-release (2026-12-14): the release
 * `authenticator-code-asked-before-any-organization-data-2026-12` covers the database release of
 * migrations 0583 to 0616, with no web or phone change of its own. It is published at the minute set on
 * release night (the first whole minute at or after the last of those database steps is live), and the
 * Liquid Glass placeholder takes the same minute. Every quoted sentence is read from the code that holds it.
 */
const ID = 'authenticator-code-asked-before-any-organization-data-2026-12';
const ENTRY = 'code-asked-before-any-organization-data-is-shown';
const NEWEST = 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12';
const WN_SETUP = 'authenticator-set-up-list-on-team-page-and-phone-2026-12';
const PREVIOUS = 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = () => rel().entries.find((e) => e.id === ENTRY)!;
const web = (path: string) => readFileSync(resolve(__dirname, `../../${path}`), 'utf8');
const mobile = (path: string) => readFileSync(resolve(__dirname, `../../../../mobile/${path}`), 'utf8');
const texts = () => [
  rel().title,
  rel().summary,
  ...rel().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]),
];

// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: this release at RELEASES[1], the Liquid Glass placeholder at this release's own minute 2026-12-14T19:32:00Z, this release the newest unread notice for every reader and first in the fingerprint): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], so this release is at RELEASES[2], the placeholder takes 2026-12-14T22:17:00Z, and the newest unread notice and the fingerprint start with the new release for an owner or admin; every other reader is offered this release first as before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: this release at RELEASES[2], the Liquid Glass placeholder at 2026-12-14T22:17:00Z, the pending invitations release the newest unread notice for an owner or admin and first in the fingerprint): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so this release is at RELEASES[3], the placeholder takes 2026-12-15T02:30:00Z, and the new release is the newest unread notice for an owner or admin and first in the fingerprint; a reader outside the owner and admin roles meets this release first as before. Nothing is loosened.
describe('the release of web/whats-new-gate-release: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the phone release of sign-in notice, help desk view and export files, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[21]!.id).toBe(WN_SETUP);
    expect(RELEASES[22]!.id).toBe(NEWEST);
    expect(RELEASES[23]!.id).toBe(ID);
    expect(RELEASES[24]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(RELEASES[22]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[24]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('is offered to every reader as the newest unread notice and is first in the key /api/version serves', () => {
    const nobody: ReleaseViewer = { role: 'viewer', permissions: [], enabledModules: [] };
    const admin: ReleaseViewer = { role: 'admin', permissions: ['members:invite'], enabledModules: [] };
    for (const viewer of [nobody, admin]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).toContain(ID);
      const list = buildReleaseList(RELEASES, viewer, [], null);
      expect(list.releases[viewer === admin ? 10 : 8]!.id).toBe(ID);
      expect(list.latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    }
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|${WN_SETUP}@1:published|${NEWEST}@1:published|${ID}@1:published|`)).toBe(true);
  });

  it('has the one entry, with no link and no audience, told to every member', () => {
    expect(rel().entries.map((e) => e.id)).toEqual([ENTRY]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toBeUndefined();
    expect(entry().category).toBe('improved');
    expect(entry().area).toBe('Sign-in');
  });
});

describe('the release of web/whats-new-gate-release: the screens, read from the code', () => {
  it('quotes the web code page exactly as the page and the form have it', () => {
    const page = web('app/(auth)/signin/mfa/page.tsx');
    const form = web('components/auth/mfa-challenge-form.tsx');
    expect(page).toContain('title="Two-factor authentication"');
    expect(page).toContain(`description="One more step. Confirm it's you with a code from your authenticator app."`);
    expect(form).toContain('<Label htmlFor="mfa-code">Authentication code</Label>');
    expect(form).toContain("'Verify & continue'");
    expect(form).toContain('Lost your phone? Use a recovery code');
    const t = entry().whatChanged;
    expect(t).toContain('the page is Two-factor authentication');
    expect(t).toContain(`"One more step. Confirm it's you with a code from your authenticator app."`);
    expect(t).toContain('the box Authentication code');
    expect(t).toContain('the button Verify & continue');
    expect(entry().whatToDo).toContain('"Lost your phone? Use a recovery code"');
  });

  it('quotes the phone code screen exactly as the screen has it', () => {
    const src = mobile('src/components/mfa-challenge-screen.tsx');
    expect(src).toContain("Enter your {lg ? 'code.' : <Em>code.</Em>}");
    expect(src).toContain('Open your authenticator app (Google Authenticator, 1Password, etc.)\n        and enter the 6-digit code for StockPilot.');
    expect(src).toContain('          Verify\n');
    expect(src).toContain('          Use a different account\n');
    const t = entry().whatChanged;
    expect(t).toContain('"Enter your code."');
    expect(t).toContain('"Open your authenticator app (Google Authenticator, 1Password, etc.) and enter the 6-digit code for StockPilot."');
    expect(t).toContain('the buttons Verify and Use a different account');
  });

  it('the web sends a session that owes its code to the code page before any page reads, and the phone shows the screen instead of the app', () => {
    expect(web('lib/auth/session.ts')).toContain('if (await stepUpIsOwed(reads, session.userId)) {');
    expect(web('lib/auth/session.ts')).toContain('redirect(await codePagePath());');
    expect(mobile('app/_layout.tsx')).toContain('if (session && mfaRequired) {\n    return <MfaChallengeScreen />;');
  });
});

describe('the release of web/whats-new-gate-release: wording', () => {
  it('names no sentence of a refused action, no passkey, never says book, an emoji, or what was possible before', () => {
    const all = texts().join('\n');
    expect(all).not.toMatch(/Re-authenticate/);
    expect(all).not.toMatch(/passkey/i);
    expect(all).not.toMatch(/\bbook\b/i);
    expect(all).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(all).not.toMatch(
      /\b(previously|used to|before this|no longer|bypass|vulnerab|gap|fix|fixed|misuse|abuse|hole|anyone could)\b/i,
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
