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
 * Added by docs/whats-new-phone-1213 (2026-12-13) as a draft, published by wn-phone-1214 (2026-12-14): the phone release
 * `phone-email-status-workspace-removal-and-proof-of-delivery-2026-12` reached phones with the update group c5c77f61-eaad-497c-9c87-150d3f95ffde
 * (runtime 1.5.0, built from main e3e5557da, iOS update created 2026-12-14T02:37:37.271Z), so its publishedAt is the whole minute after it,
 * 2026-12-14T02:38:00Z, and the Liquid Glass placeholder takes the same minute.
 * The sentences the entries quote are read from the phone code that shows them.
 */
const ID = 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12';
const WEB = 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12';
const NEWEST = 'authenticator-code-asked-before-any-organization-data-2026-12';
const WN_INVITATIONS = 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12';
const WN_SETUP = 'authenticator-set-up-list-on-team-page-and-phone-2026-12';
const PHONE_NOTICE = 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12';
const INVITE = 'joining-from-an-invitation-confirms-an-emailed-code-2026-12';
const NEWER = 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = (eid: string) => rel().entries.find((e) => e.id === eid)!;
const mobile = (path: string) => readFileSync(resolve(__dirname, `../../../../mobile/${path}`), 'utf8');
const texts = () => [
  rel().title,
  rel().summary,
  ...rel().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]),
];

const EMAIL = 'phone-email-change-shows-expired-when-its-links-no-longer-work';
const WORKSPACE = 'phone-leaves-a-workspace-you-were-removed-from';
const PROOF = 'phone-order-proof-of-delivery-follows-approve-fulfill-orders';

// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the phone release of docs/whats-new-phone-1213: published in its place', () => {
  // Renamed by docs/whats-new-limits-and-public-link-access (2026-12-14; was: "is held once, at revision 1, as a published release directly below the Liquid Glass draft and above the web release, and the registry validates"): the web release of 2026-12-14 is published between the draft and this release. Claim kept: held once, at revision 1, published, directly above the web release of 2026-12-12 and 2026-12-13.
  it('is held once, at revision 1, as a published release below the Liquid Glass draft and the newer web release, directly above the earlier web release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[21]!.id).toBe(WN_SETUP);
    expect(RELEASES[22]!.id).toBe(WN_INVITATIONS);
    expect(RELEASES[23]!.id).toBe(NEWEST);
    expect(RELEASES[24]!.id).toBe(PHONE_NOTICE);
    expect(RELEASES[25]!.id).toBe(INVITE);
    expect(RELEASES[26]!.id).toBe(NEWER);
    expect(RELEASES[27]!.id).toBe(ID);
    expect(RELEASES[28]!.id).toBe(WEB);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe('2026-12-14T02:38:00Z');
    expect(Date.parse(RELEASES[26]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[29]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  // Renamed by docs/whats-new-limits-and-public-link-access (2026-12-14; was: "is offered to a reader it reaches, as the newest unread notice, and is in the key /api/version serves"): the newer web release is the newest notice, and this release is the next one. Claim kept: offered to a reader it reaches, and in the key /api/version serves.
  it('is offered to a reader it reaches, as the notice after the newer web release, and is in the key /api/version serves', () => {
    const owner: ReleaseViewer = {
      role: 'owner',
      permissions: ['orders:approve', 'items:read'],
      enabledModules: ['orders'],
    };
    expect(visibleReleases(RELEASES, owner).map((r) => r.id)).toContain(ID);
    const list = buildReleaseList(RELEASES, owner, [], null);
    expect(list.releases[15]!.id).toBe(ID);
    expect(list.latestUnread?.id).toBe('phone-long-lists-and-adjustments-2026-12');
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|${WN_SETUP}@1:published|${WN_INVITATIONS}@1:published|${NEWEST}@1:published|${PHONE_NOTICE}@1:published|${INVITE}@1:published|${NEWER}@1:published|${ID}@1:published|`)).toBe(true);
  });
});

describe('the phone release of docs/whats-new-phone-1213: entries and who is told', () => {
  it('has the three entries, in order, none with a link', () => {
    expect(rel().entries.map((e) => e.id)).toEqual([EMAIL, WORKSPACE, PROOF]);
    for (const e of rel().entries) expect(e.link).toBeUndefined();
  });

  it('tells every member about the Email screen and the workspace, and admins and managers about proof of delivery, as the web entry does', () => {
    expect(entry(EMAIL).audience).toBeUndefined();
    expect(entry(WORKSPACE).audience).toBeUndefined();
    expect(entry(PROOF).audience).toEqual({ roles: ['admin', 'manager'] });
    const web = RELEASES.find((r) => r.id === WEB)!.entries.find(
      (e) => e.id === 'order-proof-files-and-schedule-events-need-permissions',
    )!;
    expect(entry(PROOF).audience).toEqual(web.audience);
  });

  it('says 1.5.0 and later in the summary, names no real person or place, and never says book, an emoji or a weakness of the old behaviour', () => {
    expect(rel().summary).toContain('version 1.5.0 and later');
    expect(texts().join('\n')).not.toMatch(/\bbook\b/i);
    expect(texts().join('\n')).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(texts().join('\n')).not.toMatch(/\bBefore\b/);
    for (const t of texts()) expect(t).not.toMatch(/admins are not affected/i);
  });

  it('leaves out what a person cannot see: the permission refresh pacing and Schedule events', () => {
    const all = texts().join('\n').toLowerCase();
    expect(all).not.toContain('3 seconds');
    expect(all).not.toContain('schedule');
  });
});

describe('the phone release of docs/whats-new-phone-1213: the order screen words, read from the code', () => {
  const order = () => mobile('app/order/[id].tsx');

  it('proof of delivery is added and removed with orders:approve and write access to the order\'s warehouse, not the manager role', () => {
    const src = order();
    expect(src).toContain('const canChangeAttachments = rpApprove === true && writesHere;');
    expect(src).toContain('const canAttach = canChangeAttachments && order !== null && ATTACHABLE.includes(order.status);');
    expect(src).toContain('{canChangeAttachments ? (');
    expect(src).toContain('Add proof');
    expect(src).toContain('accessibilityLabel="Delete attachment"');
  });

  it('the sentence and the refusal the entry quotes are the screen\'s', () => {
    const src = order();
    expect(src).toContain('Proof of delivery is added by people who can approve orders in this warehouse.');
    expect(src).toContain('Couldn’t remove file');
    expect(entry(PROOF).howItAffectsYou).toContain('"Proof of delivery is added by people who can approve orders in this warehouse."');
    expect(entry(PROOF).howItAffectsYou).toContain('"Couldn’t remove file"');
    expect(entry(PROOF).howItAffectsYou).toContain('no Add proof button and no delete button');
    expect(entry(PROOF).whatChanged).toContain('Approve / fulfill orders');
    expect(entry(PROOF).whatChanged).toContain('not the manager role');
  });

  it('the phone has no control to change or remove a Schedule event, so the entry says nothing about the Schedule', () => {
    const create = mobile('src/lib/schedule-create.ts');
    expect(create).toContain("SCHEDULE_CREATE_PATH = '/api/v1/schedule'");
    expect(create).not.toMatch(/method: '(PATCH|PUT|DELETE)'/);
  });
});

// The files below are added by #1157; until it is on this branch the block is skipped.
describe.skipIf(!existsSync(resolve(__dirname, '../../../../mobile/src/lib/email-change-expired.ts')))(
  'the phone release of docs/whats-new-phone-1213: the Email screen and workspace words, read from the code',
  () => {
    it('the Email screen shows Expired from the server\'s answer or the link time, says the sentence and offers the three buttons, and stacks the label at the largest text sizes', () => {
      const screen = mobile('app/(drawer)/settings/change-email.tsx');
      expect(screen).toContain('const expired = emailChangeExpired(status, now);');
      expect(screen).toContain("{expired ? 'EXPIRED' : 'PENDING'}");
      expect(screen).toContain('The verification links have expired. Send them again to continue.');
      expect(screen).toContain("'Resend links'");
      expect(screen).toContain('Use a different address');
      expect(screen).toContain("'Cancel change'");
      expect(screen).toContain('const stacked = shouldStackRow(useWindowDimensions().fontScale);');
      expect(screen.split('stacked ? styles.rowStacked : styles.row').length - 1).toBe(2);
      expect(screen).toContain("pending ? 'CURRENT' : 'VERIFIED'");
      const helper = mobile('src/lib/email-change-expired.ts');
      expect(helper).toContain('if (status.expired === true) return true;');
      expect(helper).toContain('the auth server clears the time and both links when the password is');
      const e = entry(EMAIL);
      expect(e.whatChanged).toContain('"The verification links have expired. Send them again to continue."');
      expect(e.whatChanged).toContain('Resend links, Use a different address and Cancel change');
    });

    it('the phone checks the workspaces once after a refused request when the account is live, at most once every 5 minutes, and leaves a workspace it is no longer in', () => {
      const file = mobile('src/lib/membership-read-after-live-401.ts');
      expect(file).toContain('export const MEMBERSHIP_READ_AFTER_401_MIN_INTERVAL_MS = 5 * 60_000;');
      expect(file).toContain("if (result === 'active') deps.askForMembershipRead(signal.userId);");
      expect(file).toContain('A read that fails or cannot');
      expect(mobile('src/lib/use-account-gate.ts')).toContain('askForMembershipRead: askForMembershipReadAfterLive401');
      expect(mobile('src/lib/use-workspace.ts')).toContain('export function leaveRemovedWorkspace(userId: string, memberships?: OrgOption[]): void {');
      expect(entry(WORKSPACE).howItAffectsYou).toContain('at most once every 5 minutes for each account and workspace');
    });
  },
);
