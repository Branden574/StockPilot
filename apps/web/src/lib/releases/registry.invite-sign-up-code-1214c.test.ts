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
 * Added by docs/whats-new-invited-sign-up-code (2026-12-14): the web release
 * `joining-from-an-invitation-confirms-an-emailed-code-2026-12` covers one web change, #1164
 * (c3ce6395d, "Invite sign-up confirms a code sent to the invited address"), live on 2026-12-14 UTC
 * (its production deployment went live 06:38Z), so its publishedAt is the whole minute after that,
 * 2026-12-14T06:39:00Z, and the Liquid Glass placeholder takes the same minute.
 * Every number and every quoted sentence is read from the code that holds it.
 */
const ID = 'joining-from-an-invitation-confirms-an-emailed-code-2026-12';
const ENTRY = 'invite-sign-up-confirms-a-code-sent-to-the-invited-address';
const NEWEST = 'authenticator-code-asked-before-any-organization-data-2026-12';
const WN_INVITATIONS = 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12';
const WN_SETUP = 'authenticator-set-up-list-on-team-page-and-phone-2026-12';
const PREVIOUS = 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = () => rel().entries.find((e) => e.id === ENTRY)!;
const web = (path: string) => readFileSync(resolve(__dirname, `../../${path}`), 'utf8');
const texts = () => [
  rel().title,
  rel().summary,
  ...rel().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]),
];

// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: this release at RELEASES[1] and the Liquid Glass placeholder at this release's own minute 2026-12-14T06:39:00Z, this release the newest unread notice and first in the fingerprint): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so this release is at RELEASES[2] and the placeholder takes that release's minute. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: this release at RELEASES[1], the Liquid Glass placeholder at this release's own minute 2026-12-14T06:39:00Z, this release the newest unread notice and first in the fingerprint): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], so this release is at RELEASES[2], the placeholder takes 2026-12-14T19:32:00Z, and the newest unread notice and the fingerprint start with the new release. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the web release of docs/whats-new-invited-sign-up-code: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the previous web release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[25]!.id).toBe(ID);
    expect(RELEASES[26]!.id).toBe(PREVIOUS);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe('2026-12-14T06:39:00Z');
    expect(Date.parse(RELEASES[24]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[26]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('is offered to a member who can invite as the newest unread notice and is in the key /api/version serves', () => {
    const admin: ReleaseViewer = { role: 'admin', permissions: ['members:invite'], enabledModules: [] };
    expect(visibleReleases(RELEASES, admin).map((r) => r.id)).toContain(ID);
    const list = buildReleaseList(RELEASES, admin, [], null);
    expect(list.releases[12]!.id).toBe(ID);
    expect(list.latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|${WN_SETUP}@1:published|${WN_INVITATIONS}@1:published|${NEWEST}@1:published|${'phone-sign-in-notice-help-desk-view-and-export-files-2026-12'}@1:published|${ID}@1:published|`)).toBe(true);
  });

  it('has the one entry, with no link, told to members who hold Invite members', () => {
    expect(rel().entries.map((e) => e.id)).toEqual([ENTRY]);
    expect(entry().link).toBeUndefined();
    expect(entry().audience).toEqual({ anyPermission: ['members:invite'] });
    expect(readFileSync(resolve(__dirname, '../../../../../packages/core/src/constants/permissions.ts'), 'utf8')).toContain(
      "label: 'Invite members'",
    );
  });

  it('names no real person or place, and never says book, an emoji, or what was possible before', () => {
    const all = texts().join('\n');
    expect(all).not.toMatch(/\bbook\b/i);
    expect(all).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(all).not.toMatch(
      /\b(previously|used to|before this|no longer|bypass|vulnerab|gap|misuse|abuse|anyone with the link|anyone could)\b/i,
    );
  });
});

describe('the web release of docs/whats-new-invited-sign-up-code: the page and the email, read from the code', () => {
  const form = () => web('app/invite/[token]/signup-form.tsx');

  it('the first step takes the name and password and its button is Accept & create account', () => {
    expect(form()).toContain("'Accept & create account'");
    expect(form()).toContain('Choose a password');
    expect(form()).toContain('Full name');
    expect(entry().whatChanged).toContain('Accept & create account');
  });

  it('the second step is the page\'s own sentence, its field label and its three buttons', () => {
    const src = form();
    expect(src).toContain('We emailed a 6-digit code to');
    expect(src).toContain('. Enter it below. It works');
    expect(src).toContain('for 10 minutes.');
    expect(src).toContain('<Label htmlFor="invite-code">6-digit code</Label>');
    expect(src).toContain('Send a new code');
    expect(src).toContain('            Back\n');
    expect(src).toContain("'Create account'");
    const t = entry().whatChanged;
    expect(t).toContain('reads "We emailed a 6-digit code to" and the address, then "Enter it below. It works for 10 minutes."');
    expect(t).toContain('6-digit code');
    expect(t).toContain('Send a new code');
    expect(t).toContain('Back');
    expect(t).toContain('Create account');
  });

  it('the code works ten minutes, the same number in the signing code and the page', () => {
    expect(web('lib/auth/invite-signup-code.ts')).toContain('export const INVITE_SIGNUP_CODE_TTL_S = 10 * 60;');
    expect(web('server/lib/invite-signup-credential.ts')).toContain('codeExpiry: `${INVITE_SIGNUP_CODE_TTL_S / 60} minutes`,');
  });

  it('the email subject is the registry\'s', () => {
    expect(web('lib/email/es/registry.ts')).toContain("subject: () => 'Your StockPilot sign-up code',");
    expect(web('lib/email/es/registry.ts')).toContain("from: 'StockPilot Security <security@stockpilotusa.com>',");
    expect(entry().whatChanged).toContain('"Your StockPilot sign-up code"');
  });

  it('the account is made only after the code is entered: the action checks the code before it creates the account', () => {
    const src = web('server/actions/team.ts');
    const at = src.indexOf('export async function acceptInviteWithSignupAction');
    const body = src.slice(at);
    expect(body.indexOf('await confirmInviteSignupCode({')).toBeGreaterThan(0);
    expect(body.indexOf('await confirmInviteSignupCode({')).toBeLessThan(body.indexOf('createUser('));
    expect(entry().whatChanged).toContain('The account is made after the code is entered.');
  });
});

describe('the web release of docs/whats-new-invited-sign-up-code: what a person reads, read from the code', () => {
  const copy = () => web('app/invite/[token]/invite-copy.ts');
  const actions = () => web('server/actions/team.ts');

  it('quotes the four sentences exactly as the copy file has them', () => {
    const src = copy();
    expect(src).toContain("'That code is not valid. Check the email we sent you and try again.'");
    expect(src).toContain("'That code has expired. Send a new code and try again.'");
    expect(src).toContain("'Too many attempts. Try again later.'");
    expect(src).toContain("'We could not send the code. Try again in a few minutes.'");
    const t = entry().howItAffectsYou;
    expect(t).toContain('"That code is not valid. Check the email we sent you and try again."');
    expect(t).toContain('"That code has expired. Send a new code and try again."');
    expect(t).toContain('"Too many attempts. Try again later."');
    expect(t).toContain('"We could not send the code. Try again in a few minutes."');
  });

  it('each sentence answers the case the entry says: invalid, expired, limit, not sent', () => {
    const src = actions();
    expect(src).toContain("if (confirmed.kind === 'rate_limited') return err('rate_limited', INVITE_CODE_LIMIT_COPY);");
    expect(src).toContain("confirmed.kind === 'expired' ? INVITE_CODE_EXPIRED_COPY : INVITE_CODE_INVALID_COPY,");
    expect(src).toContain("? err('rate_limited', INVITE_CODE_LIMIT_COPY)");
    expect(src).toContain(": err('internal_error', INVITE_CODE_SEND_FAILED_COPY);");
    // The page shows the three code answers under the code field.
    expect(web('app/invite/[token]/signup-form.tsx')).toContain('INVITE_CODE_LIMIT_COPY,');
    expect(web('app/invite/[token]/signup-form.tsx')).toContain('setCodeError(res.error.message);');
  });

  it('the limits are 5 an hour for one invitation and 10 a day for one invited address, for sending and for entering a code', () => {
    const src = web('server/lib/invite-signup-credential.ts');
    expect(src).toContain('export const INVITE_SIGNUP_CODE_PER_INVITE_LIMIT = 5;');
    expect(src).toContain('export const INVITE_SIGNUP_CODE_PER_INVITE_WINDOW_MS = 60 * 60_000;');
    expect(src).toContain('export const INVITE_SIGNUP_CODE_PER_ADDRESS_LIMIT = 10;');
    expect(src).toContain('export const INVITE_SIGNUP_CODE_PER_ADDRESS_WINDOW_MS = 24 * 60 * 60_000;');
    expect(src).toContain('inviteSignupSendInviteKey(invite.id), inviteSignupSendAddressKey(email)');
    expect(src).toContain('inviteSignupCheckInviteKey(args.inviteId),');
    expect(src).toContain('inviteSignupCheckAddressKey(args.email),');
    expect(web('server/security/limiter-events.ts')).toContain("'invite-signup-send:': INVITE_TOKEN_HOLDER,");
    expect(web('server/security/limiter-events.ts')).toContain("'invite-signup-check:': INVITE_TOKEN_HOLDER,");
    expect(entry().howItAffectsYou).toContain('5 in an hour for one invitation and 10 in a day for one invited address');
  });
});

describe('the web release of docs/whats-new-invited-sign-up-code: what stays the same, read from the code', () => {
  it('a person who has an account signs in and accepts with the accept button, which asks for no code', () => {
    const page = web('app/invite/[token]/page.tsx');
    expect(page).toContain('<AcceptInviteButton token={token} />');
    expect(page).toContain('<InviteSignupForm token={token} email={invite.email as string} />');
    expect(page).toContain('{INVITE_SIGN_IN_LINK}');
    expect(web('app/invite/[token]/accept-button.tsx')).not.toMatch(/code|challenge/i);
    expect(web('app/invite/[token]/invite-copy.ts')).toContain("export const INVITE_SIGN_IN_PROMPT = 'Already have an account?';");
    expect(entry().whatToDo).toContain('signs in and accepts as before, with no code step');
  });

  it('the emailed invitation link and Copy link both open the invite page', () => {
    expect(web('server/services/team.ts')).toContain('/i/${invite.token as string}');
    expect(web('components/team/team-manager.tsx')).toContain('<Copy className="h-3.5 w-3.5" /> Copy link');
    expect(web('app/invite/[token]/page.tsx')).toContain('InviteSignupForm');
    expect(entry().whatToDo).toContain('Copy link');
  });

  it('tells an inviter that the invited person must read mail at the invited address', () => {
    expect(entry().whatToDo).toContain('read mail at the invited address');
  });
});
