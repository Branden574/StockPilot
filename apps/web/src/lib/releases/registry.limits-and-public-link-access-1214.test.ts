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
 * Added by docs/whats-new-limits-and-public-link-access (2026-12-14): the web release
 * `invitation-limits-photo-identification-limit-and-public-link-access-2026-12` covers three web changes that went live on 2026-12-14 UTC:
 * #1160 (532ac55fc, merged 03:59:11Z), #1161 (f41ac6b47, merged 04:14:03Z) and #1162 (eceee1a6a, merged 04:16:57Z; its production deployment
 * was created 04:18:04Z), so its publishedAt is the whole minute after that, 2026-12-14T04:19:00Z, and the Liquid Glass placeholder takes the same minute.
 * Every number and every quoted sentence is read from the code that holds it.
 */
const ID = 'invitation-limits-photo-identification-limit-and-public-link-access-2026-12';
const NEWEST = 'authenticator-code-asked-before-any-organization-data-2026-12';
const WN_INVITATIONS = 'pending-invitations-shown-to-people-who-hold-invite-members-2026-12';
const WN_SETUP = 'authenticator-set-up-list-on-team-page-and-phone-2026-12';
const PHONE_NOTICE = 'phone-sign-in-notice-help-desk-view-and-export-files-2026-12';
const INVITE = 'joining-from-an-invitation-confirms-an-emailed-code-2026-12';
const PHONE = 'phone-email-status-workspace-removal-and-proof-of-delivery-2026-12';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = (eid: string) => rel().entries.find((e) => e.id === eid)!;
const web = (path: string) => readFileSync(resolve(__dirname, `../../${path}`), 'utf8');
const texts = () => [
  rel().title,
  rel().summary,
  ...rel().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]),
];

const PHOTO = 'photo-identification-daily-limit-for-the-organization';
const INVITES = 'invitation-emails-limited-per-admin-and-organization';
const PAGES = 'item-page-and-order-confirm-limit-per-network';
const PUBLIC = 'public-visibility-changes-apply-to-items-you-can-see';

// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: this release at RELEASES[1], the phone release at RELEASES[2], the Liquid Glass placeholder at this release's own minute 2026-12-14T04:19:00Z, this release the newest unread notice and the first in the list and the key): the web release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is published at RELEASES[1], directly below the Liquid Glass draft, so this release is one place lower, the placeholder takes that release's minute 2026-12-14T06:39:00Z, and that release is the newest unread notice. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the web release of docs/whats-new-limits-and-public-link-access: where it sits', () => {
  it('is held once, at revision 1, published directly below the Liquid Glass draft and above the phone release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[21]!.id).toBe(WN_SETUP);
    expect(RELEASES[22]!.id).toBe(WN_INVITATIONS);
    expect(RELEASES[23]!.id).toBe(NEWEST);
    expect(RELEASES[24]!.id).toBe(PHONE_NOTICE);
    expect(RELEASES[25]!.id).toBe(INVITE);
    expect(RELEASES[26]!.id).toBe(ID);
    expect(RELEASES[27]!.id).toBe(PHONE);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(rel().publishedAt).toBe('2026-12-14T04:19:00Z');
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(RELEASES[25]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(Date.parse(rel().publishedAt)).toBeGreaterThan(Date.parse(RELEASES[28]!.publishedAt));
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.status === 'draft').map((r) => r.id)).toEqual(['liquid-glass-2026-11']);
  });

  it('is offered to an admin it reaches as the newest unread notice and is in the key /api/version serves', () => {
    const admin: ReleaseViewer = {
      role: 'admin',
      permissions: ['members:invite', 'customers:manage', 'public_links:manage'],
      enabledModules: ['b2b_portal'],
    };
    expect(visibleReleases(RELEASES, admin).map((r) => r.id)).toContain(ID);
    const list = buildReleaseList(RELEASES, admin, [], null);
    expect(list.releases[14]!.id).toBe(ID);
    expect(list.latestUnread?.id).toBe('report-pdfs-faster-2026-12');
    expect(registryFingerprint(RELEASES)).not.toBe(registryFingerprint(RELEASES.filter((r) => r.id !== ID)));
    expect(registryFingerprint(RELEASES).startsWith(`phone-count-done-and-scan-way-back-2026-12@1:published|phone-long-counts-open-quickly-2026-12@1:published|phone-long-lists-and-adjustments-2026-12@1:published|report-pdfs-faster-2026-12@1:published|reports-count-every-row-2026-12@1:published|item-forms-offer-your-charters-2026-12@1:published|phone-reinstall-asks-for-sign-in-2026-12@1:published|long-lists-load-more-2026-12@1:published|public-order-lists-and-rental-orders-2026-12@1:published|purchase-order-received-line-by-line-2026-12@1:published|authenticator-changes-are-emailed-2026-12@1:published|tracking-page-return-button-for-older-orders-2026-12@1:published|assign-delivery-list-skips-disabled-members-2026-12@1:published|phone-order-load-error-try-again-2026-12@1:published|phone-receive-every-line-and-scan-notice-2026-12@1:published|purchase-order-lines-and-import-re-parse-2026-12@1:published|phone-order-photos-and-import-review-lines-2026-12@1:published|long-lists-imports-and-the-public-order-form-2026-12@1:published|exports-photos-accounts-counts-and-background-tabs-2026-12@1:published|item-boxes-on-five-screens-search-all-items-2026-12@1:published|${WN_SETUP}@1:published|${WN_INVITATIONS}@1:published|${NEWEST}@1:published|${PHONE_NOTICE}@1:published|${INVITE}@1:published|${ID}@1:published|`)).toBe(true);
  });
});

describe('the web release of docs/whats-new-limits-and-public-link-access: entries and who is told', () => {
  it('has the four entries, in order, none with a link', () => {
    expect(rel().entries.map((e) => e.id)).toEqual([PHOTO, INVITES, PAGES, PUBLIC]);
    for (const e of rel().entries) expect(e.link).toBeUndefined();
  });

  it('tells everyone about photo identification and the two pages, invitation senders about the invitation limits, and holders of Manage public request links about public visibility', () => {
    expect(entry(PHOTO).audience).toBeUndefined();
    expect(entry(PAGES).audience).toBeUndefined();
    expect(entry(INVITES).audience).toEqual({ anyPermission: ['members:invite', 'customers:manage'] });
    expect(entry(PUBLIC).audience).toEqual({ anyPermission: ['public_links:manage'] });
  });

  it('names no real person or place, and never says book, an emoji, or what was possible before', () => {
    const all = texts().join('\n');
    expect(all).not.toMatch(/\bbook\b/i);
    expect(all).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    expect(all).not.toMatch(/\b(previously|used to|before this|no longer|bypass|vulnerab|gap|misuse|abuse|anyone could)\b/i);
  });
});

describe('the web release of docs/whats-new-limits-and-public-link-access: photo identification, read from the code', () => {
  const route = () => web('app/api/v1/ai/identify-from-photo/route.ts');
  const phone = () => readFileSync(resolve(__dirname, '../../../../mobile/app/(drawer)/(tabs)/scan.tsx'), 'utf8');

  it('the organization limit is 2000 photos in 24 hours and the sentence is the route\'s', () => {
    const src = route();
    expect(src).toContain('const VISION_PER_ORG_PER_DAY = 2000;');
    expect(src).toContain('24 * 60 * 60 * 1000,');
    expect(src).toContain("'Your organization has hit its daily photo identification limit. It resets in 24 hours.'");
    expect(entry(PHOTO).whatChanged).toContain('2000 photos a day');
    expect(entry(PHOTO).whatChanged).toContain(
      '"Your organization has hit its daily photo identification limit. It resets in 24 hours."',
    );
  });

  it('the phone shows the server\'s sentence in the alert titled Photo ID failed', () => {
    expect(phone()).toContain("Alert.alert('Photo ID failed', e instanceof Error ? e.message : 'Unknown error');");
    expect(readFileSync(resolve(__dirname, '../../../../mobile/src/lib/api.ts'), 'utf8')).toContain(
      'let message = body.message ?? code;',
    );
    expect(entry(PHOTO).whatChanged).toContain('Photo ID failed');
  });

  it('the ISBN lookup sentence has the code\'s numbers: 30 a minute for a member and 5000 a day for the organization, spent only when the catalog sources found nothing', () => {
    const src = web('lib/books/lookup-model-limits.ts');
    expect(src).toContain('const MODEL_PER_MEMBER = 30;');
    expect(src).toContain('const MODEL_PER_MEMBER_WINDOW_MS = 60_000;');
    expect(src).toContain('const MODEL_PER_ORG_PER_DAY = 5000;');
    expect(web('lib/books/lookup.ts')).toContain(
      "if (hits.length === 0 && (options.modelFallback === 'caller-bounded' || (await options.modelFallback()))) {",
    );
    expect(entry(PHOTO).howItAffectsYou).toContain('30 a minute for each member and 5000 a day for the organization');
  });
});

describe('the web release of docs/whats-new-limits-and-public-link-access: invitation emails, read from the code', () => {
  const limits = () => web('server/services/lib/invite-mail-limits.ts');

  it('the numbers and the two sentences are the limiter\'s', () => {
    const src = limits();
    expect(src).toContain('export const INVITE_MAILS_PER_ADMIN_PER_HOUR = 100;');
    expect(src).toContain('export const INVITE_MAILS_PER_ORGANIZATION_PER_HOUR = 300;');
    expect(src).toContain('const WINDOW_MS = 60 * 60_000;');
    expect(src).toContain("'You have sent too many invitations. Try again in an hour.'");
    expect(src).toContain("'Too many invitations have been sent for this organization. Try again in an hour.'");
    const e = entry(INVITES);
    expect(e.title).toContain('100 an hour for each admin and 300 an hour for an organization');
    expect(e.whatChanged).toContain('100 an hour for the admin who sends them and 300 an hour for the whole organization');
    expect(e.whatChanged).toContain('"You have sent too many invitations. Try again in an hour."');
    expect(e.whatChanged).toContain('"Too many invitations have been sent for this organization. Try again in an hour."');
  });

  it('the team invitation, its resend and the portal customer invitation each ask the limiter, and the screens show its sentence', () => {
    const team = web('server/services/team.ts');
    expect(team.split('await assertInviteMailAllowed(this.ctx);').length - 1).toBe(2);
    expect(web('server/services/customers.ts')).toContain('await assertInviteMailAllowed(this.ctx);');
    expect(web('server/actions/team.ts')).toContain("return err('rate_limited', error.message);");
    expect(web('server/actions/customers.ts')).toContain("return err('rate_limited', e.message);");
    expect(web('components/team/team-manager.tsx')).toContain('toast.error(res.error.message);');
    expect(web('components/customers/customers-panel.tsx')).toContain('setInviteError(res.error.message);');
    expect(web('components/team/team-manager.tsx')).toContain('Resend');
  });

  it('the invitation permissions are Invite members and Manage B2B customers', () => {
    const src = web('server/actions/team.ts');
    expect(src).toContain("assertPermission(ctx, 'members:invite');");
    expect(readFileSync(resolve(__dirname, '../../../../../packages/core/src/constants/permissions.ts'), 'utf8')).toContain(
      "label: 'Manage B2B customers'",
    );
  });
});

describe('the web release of docs/whats-new-limits-and-public-link-access: the item page and the order confirm button, read from the code', () => {
  const item = () => web('app/p/items/[id]/page.tsx');
  const confirmPage = () => web('app/r/confirm/page.tsx');
  const submit = () => web('app/r/confirm/submit/route.ts');

  it('the item page allows 1200 openings an hour from one address and shows the Too many requests card', () => {
    const src = item();
    expect(src).toContain('const PUBLIC_ITEM_VIEWS_PER_IP_PER_HOUR = 1200;');
    expect(src).toContain('title="Too many requests"');
    expect(src).toContain('This page was opened too many times from your network in the last hour. Wait a while');
    expect(src).toContain('and scan the label again.');
    const e = entry(PAGES);
    expect(e.whatChanged).toContain('more than 1200 times in an hour from one network');
    expect(e.whatChanged).toContain(
      '"This page was opened too many times from your network in the last hour. Wait a while and scan the label again."',
    );
  });

  it('the confirm press allows 300 an hour from one address, answers its own busy card, and leaves the link unused', () => {
    expect(submit()).toContain('`public-order-confirm:ip:${ip}`,');
    expect(submit()).toContain('      300,');
    expect(submit()).toContain('if (!limit.allowed) return NextResponse.redirect(`${origin}/r/confirm?e=busy`, 303);');
    // The limit is asked before the token is hashed and handed to the database, so a refused press consumes nothing.
    expect(submit().indexOf('public-order-confirm:ip:')).toBeLessThan(submit().indexOf("createHash('sha256').update(token)"));
    const src = confirmPage();
    expect(src).toContain("if (firstParam(sp.e) === 'busy') {");
    expect(src).toContain('This page was opened too many times from your network in the last hour. Wait a while and');
    expect(src).toContain('press the link in your email again.');
    expect(src).toContain('Confirm order request');
    const e = entry(PAGES);
    expect(e.whatChanged).toContain('more than 300 presses in an hour from one network');
    expect(e.whatChanged).toContain('Confirm order request');
    expect(e.howItAffectsYou).toContain(
      '"This page was opened too many times from your network in the last hour. Wait a while and press the link in your email again."',
    );
    expect(e.howItAffectsYou).toContain('still good and unused');
  });
});

describe('the web release of docs/whats-new-limits-and-public-link-access: public visibility, read from the code', () => {
  const src = () => web('server/actions/item-visibility.ts');

  it('the four actions read with the member\'s own client and answer the sentences the entry quotes', () => {
    const s = src();
    expect(s).toContain("throw new ServiceError('not_found', 'Item not found');");
    expect(s).toContain("throw new ServiceError('not_found', 'One or more items were not found.');");
    expect(s).toContain("throw new ServiceError('not_found', 'Category not found');");
    expect(s.split('const { data: before, error: readErr } = await ctx.supabase').length - 1).toBe(3);
    // The bulk read is the fourth: its batches are read with the member's client too.
    expect(s).toContain("ctx.supabase\n        .from('inventory_items')\n        .select('id, public_visibility')");
    expect(s).toContain('if (reachableItems.count !== allItems.count) {');
    const e = entry(PUBLIC);
    expect(e.whatChanged).toContain('"Item not found"');
    expect(e.whatChanged).toContain('"One or more items were not found."');
    expect(e.whatChanged).toContain('"Category not found"');
  });

  it('is gated by Manage public request links, and the screens show the action\'s message', () => {
    const perms = readFileSync(resolve(__dirname, '../../../../../packages/core/src/constants/permissions.ts'), 'utf8');
    expect(perms).toContain("label: 'Manage public request links'");
    expect(src()).toContain("assertPermission(ctx, 'public_links:manage');");
    expect(web('components/inventory/public-visibility-control.tsx')).toContain('setError(res.error.message);');
    expect(web('components/inventory/bulk-actions.tsx')).toContain('setVisibilityError(r.error.message);');
    expect(web('components/categories/categories-manager.tsx')).toContain('setError(res.error.message);');
    expect(entry(PUBLIC).whyItMatters).toContain('Manage public request links');
    // The category is refused when the member cannot see every item in it (the member's count must equal the full count).
    expect(src()).toContain('if (reachableItems.count !== allItems.count) {');
    expect(entry(PUBLIC).whatChanged).toContain('"Category not found" when you cannot see it or cannot see every item in it.');
    expect(rel().summary.startsWith('Photo identification in the phone app stops at 2000 photos a day for an organization and says so.')).toBe(true);
  });
});
