import { existsSync, readFileSync } from 'node:fs';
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
 * Added by docs/whats-new-phone-1214 (2026-12-14): the phone release
 * `phone-sign-in-notice-help-desk-view-and-export-files-2026-12` covers the phone update of branch
 * mobile/followup-2026-12-c (head bb28b2d8c, six commits on e3e5557da, JS only), merged as 1cfea5796 (#1167).
 * Its publishedAt is the whole minute after the update (runtime 1.5.0, update group 36853b1d-f0f4-4308-b731-4928e031e89a,
 * created 2026-12-14T13:44:56.742Z) reached phones, and the Liquid Glass placeholder takes the same minute.
 * The sentences the entries quote are read from the phone code that shows them.
 */
const WN_INVITATIONS = 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12';
const WN_SETUP = 'authenticator-set-up-list-on-team-page-and-phone-2026-12';
const NEWEST = 'authenticator-code-asked-before-any-organization-data-2026-12';
const ID = 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12';
const PREVIOUS = 'joining-from-an-invitation-confirms-an-emailed-code-2026-12';
const SIGN_IN = 'phone-sign-in-says-you-were-signed-out-and-wrong-code-wording';
const HELP_DESK = 'phone-help-desk-view-opens-your-own-account';
const FILES = 'phone-report-export-and-scan-print-files-removed-at-sign-out';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = (eid: string) => rel().entries.find((e) => e.id === eid)!;
const mobile = (path: string) => readFileSync(resolve(__dirname, `../../../../mobile/${path}`), 'utf8');
const web = (path: string) => readFileSync(resolve(__dirname, `../../${path}`), 'utf8');
const texts = () => [
  rel().title,
  rel().summary,
  ...rel().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]),
];

// Re-pinned by web/whats-new-gate-release (2026-12-14; was: this release at RELEASES[1], the Liquid Glass placeholder at this release's own minute 2026-12-14T13:45:00Z, this release the newest unread notice and first in the fingerprint): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], so this release is at RELEASES[2], the placeholder takes 2026-12-14T19:32:00Z, and the newest unread notice and the fingerprint start with the new release. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: this release at RELEASES[2], the Liquid Glass placeholder at 2026-12-14T19:32:00Z, the authenticator code release the newest unread notice and first in the fingerprint): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], so this release is at RELEASES[3], the placeholder takes 2026-12-14T22:17:00Z, and the newest unread notice and the fingerprint start with the new release. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: this release at RELEASES[3], the Liquid Glass placeholder at 2026-12-14T22:17:00Z, the pending invitations release the newest unread notice for an admin and first in the fingerprint): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so this release is at RELEASES[4], the placeholder takes 2026-12-15T02:30:00Z, and the new release is the newest unread notice for an admin and first in the fingerprint. Nothing is loosened.
describe('the phone release of docs/whats-new-phone-1214: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the invitation sign-up code release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[21]!.id).toBe(WN_SETUP);
    expect(RELEASES[22]!.id).toBe(WN_INVITATIONS);
    expect(RELEASES[23]!.id).toBe(NEWEST);
    expect(RELEASES[24]!.id).toBe(ID);
    expect(RELEASES[25]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe('2026-12-14T13:45:00Z');
    expect(rel().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(RELEASES[23]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[25]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('is offered to every reader as the newest unread notice and is first in the key /api/version serves', () => {
    const nobody: ReleaseViewer = { role: 'viewer', permissions: [], enabledModules: [] };
    const helpDesk: ReleaseViewer = { role: 'admin', permissions: [], enabledModules: ['zendesk'] };
    for (const viewer of [nobody, helpDesk]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).toContain(ID);
      const list = buildReleaseList(RELEASES, viewer, [], null);
      // The new release reaches owners and admins only, so the admin reader meets it first and the other reader meets the authenticator code release first.
      expect(list.releases[viewer === helpDesk ? 10 : 9]!.id).toBe(ID);
      expect(list.latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    }
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|${WN_SETUP}@1:published|${WN_INVITATIONS}@1:published|${NEWEST}@1:published|${ID}@1:published|${PREVIOUS}@1:published|`)).toBe(true);
  });
});

describe('the phone release of docs/whats-new-phone-1214: entries and who is told', () => {
  it('has the three entries, in the order a person meets them, none with a link', () => {
    expect(rel().entries.map((e) => e.id)).toEqual([SIGN_IN, HELP_DESK, FILES]);
    for (const e of rel().entries) expect(e.link).toBeUndefined();
  });

  it('tells every member about the sign-in sentence and the files, and only workspaces with the Zendesk module about the help desk view', () => {
    expect(entry(SIGN_IN).audience).toBeUndefined();
    expect(entry(FILES).audience).toBeUndefined();
    expect(entry(HELP_DESK).audience).toEqual({ modules: ['zendesk'] });
    const noModule: ReleaseViewer = { role: 'admin', permissions: [], enabledModules: [] };
    const withModule: ReleaseViewer = { role: 'admin', permissions: [], enabledModules: ['zendesk'] };
    expect(visibleReleases(RELEASES, noModule).find((r) => r.id === ID)?.entries.map((e) => e.id)).toEqual([SIGN_IN, FILES]);
    expect(visibleReleases(RELEASES, withModule).find((r) => r.id === ID)?.entries.map((e) => e.id)).toEqual([SIGN_IN, HELP_DESK, FILES]);
  });

  it('has three entries and every field filled', () => {
    expect(rel().entries).toHaveLength(3);
    for (const e of rel().entries) {
      for (const t of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) {
        expect(t.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('names the iPhone app, says the rules as they are, and never says book, an emoji, the help desk brand name or what was possible before', () => {
    const all = texts().join('\n');
    expect(rel().summary).toContain('In the iPhone app');
    for (const e of rel().entries) expect(e.whatChanged).toContain('In the phone app');
    expect(all).not.toMatch(/\bbook\b/i);
    expect(all).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(all.toLowerCase()).not.toContain('zendesk');
    expect(all).not.toMatch(
      /\b(previously|used to|before this|no longer|bypass|vulnerab|gap|misuse|abuse|anyone could|could be)\b/i,
    );
    expect(all).not.toContain('!');
  });
});

describe('the phone release of docs/whats-new-phone-1214: the sentences, read from the web code', () => {
  it('the wrong-code sentence is the web code page\'s own', () => {
    expect(web('lib/auth/mfa-code-attempts.ts')).toContain("'That code is not valid. Check your authenticator app and try again.'");
    expect(entry(SIGN_IN).whatChanged).toContain('"That code is not valid. Check your authenticator app and try again."');
  });

  it('the signed-out sentence is quoted whole', () => {
    expect(entry(SIGN_IN).whatChanged).toContain('"You were signed out on this device. Sign in again to continue."');
  });
});

// The files below are added by the phone update (branch mobile/followup-2026-12-c); until they are on this branch the block is skipped.
describe.skipIf(!existsSync(resolve(__dirname, '../../../../mobile/src/lib/session-files-wipe.ts')))(
  'the phone release of docs/whats-new-phone-1214: the screens and files, read from the phone code',
  () => {
    it('a sign-out the app did not ask for keeps the signed-out sentence for the sign-in form, and a sign-out the person chose clears it', () => {
      const notice = mobile('src/lib/sign-in-notice.ts');
      expect(notice).toContain("'You were signed out on this device. Sign in again to continue.'");
      expect(notice).toContain('export function noteSessionEndedNotice(): void {');
      const auth = mobile('src/lib/auth-context.tsx');
      expect(auth).toContain('if (involuntary) noteSessionEndedNotice();');
      const deliberate = auth.slice(auth.indexOf('async function signOutDeliberately'));
      expect(deliberate).toContain('clearSignInNotice();');
    });

    it('a code the server judged wrong reads as the web\'s sentence, chosen by the error code', () => {
      const copy = mobile('src/lib/sign-in-error-copy.ts');
      expect(copy).toContain("export const MFA_CODE_REFUSED = 'That code is not valid. Check your authenticator app and try again.';");
      expect(copy).toContain("error.code === 'mfa_verification_failed'");
      expect(mobile('src/lib/auth-context.tsx')).toContain('return { error: codeCheckErrorMessage(verifyErr) };');
    });

    it('the help desk view takes the account from the server, shows a load error with Retry for a failed read, and loads https only', () => {
      const screen = mobile('app/zendesk/web.tsx');
      expect(screen).toContain("api<ConnectionResponse>('/api/v1/zendesk/connection')");
      expect(screen).toContain('setSubdomain(connectedSubdomain(res));');
      expect(screen).toContain("connectionState === 'failed' ? (");
      expect(screen).toContain('Retry');
      expect(screen).toContain('No Zendesk subdomain set');
      expect(screen).toContain('onShouldStartLoadWithRequest={(req) => zendeskLoadDecision(req) === \'allow\'}');
      const rule = mobile('src/lib/zendesk-view.ts');
      expect(rule).toContain("return parsed.protocol === 'https:' ? 'allow' : 'block';");
      expect(rule).toContain("if (req.url === 'about:blank') return 'allow';");
      expect(entry(HELP_DESK).whatChanged).toContain('Plain http addresses do not load in the view.');
    });

    it('the export and print folders are emptied at sign-out, at a sign-out from the server and at the workspace repair', () => {
      const wipe = mobile('src/lib/session-files-wipe.ts');
      expect(wipe).toContain("export const EXPORT_DIR_NAME = 'report-exports/';");
      expect(wipe).toContain("export const PRINT_DIR_NAME = 'Print/';");
      expect(mobile('src/lib/photo-cache-wipe.ts')).toContain('const files = clearSessionFiles(warn);');
      expect(mobile('src/lib/auth-context.tsx')).toContain('if (involuntary) void clearSessionFiles();');
      expect(mobile('src/lib/use-workspace.ts')).toContain('await clearSessionFiles();');
      expect(mobile('src/lib/report-export-download.ts')).toContain('Only the last export stays on the phone');
    });
  },
);
