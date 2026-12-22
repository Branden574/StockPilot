import { describe, expect, it } from 'vitest';
import { releaseRegistrySchema } from '@stockpilot/core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connectNotice } from '@/lib/integrations/connect-notices';
import { LOT_REPORT_WAREHOUSE_SCOPE_COPY } from '@/lib/reports/lot-scope-copy';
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
 * Added by wn/whats-new-security-1213 (2026-12-13): the web release of 2026-12-12 and 2026-12-13, published directly below the Liquid
 * Glass placeholder. The sentences the entries quote are read from the code that shows them, so a change to a sentence fails here
 * until the entry is read again.
 * The rules the entries state are in the migrations named in the comment above the release in registry.ts.
 */
const ID = 'return-links-signature-photos-schedule-and-warehouse-limits-2026-12';
const rel = () => RELEASES.find((r) => r.id === ID)!;
const entry = (eid: string) => rel().entries.find((e) => e.id === eid)!;
const root = join(__dirname, '..', '..');
const source = (p: string) => readFileSync(join(root, p), 'utf8');

// Re-pinned by docs/whats-new-audit-wording (2026-12-13; was: nine entries): the Audit log wording entry (#1140) is the tenth, added to this release. Nothing is loosened.
// Re-pinned by docs/whats-new-settings-and-team-controls (2026-12-13; was: ten entries): the Settings and Team controls entry (#1143) is the eleventh, added to this release. Nothing is loosened.
// Re-pinned by docs/whats-new-order-attachment-and-calendar-permissions (2026-12-13; was: eleven entries): the order proof files and Schedule events entry (#1148) is the twelfth, added to this release. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the web release of 2026-12-12 and 2026-12-13', () => {
  it('is published once, at revision 1, as the second release, directly below the Liquid Glass placeholder, at the same minute', () => {
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]!.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[28]!.id).toBe(ID);
    expect(rel().status).toBe('published');
    expect(rel().revision).toBe(1);
    expect(RELEASES[1]!.publishedAt).toBe(RELEASES[0]!.publishedAt);
    expect(Date.parse(RELEASES[0]!.publishedAt)).toBeGreaterThan(Date.parse(rel().publishedAt));
    expect(rel().publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/);
  });

  it('holds the twelve entries, each with the audience its page or rule asks', () => {
    expect(rel().entries.map((e) => e.id)).toEqual([
      'return-links-open-for-90-days',
      'wet-signature-photo-audience',
      'quickbooks-connect-same-person',
      'integrations-connect-result',
      'assistant-schedule-lookup-follows-the-schedule-page',
      'receipts-and-po-lines-follow-your-warehouses',
      'lot-reports-cover-your-warehouses',
      'order-date-moves-only-schedule-entries-you-may-write',
      'portal-invite-opens-the-workspace-that-sent-it',
      'audit-log-plain-words-for-recorded-events',
      'settings-and-team-controls-for-owners-and-admins',
      'order-proof-files-and-schedule-events-need-permissions',
    ]);
    expect(entry('return-links-open-for-90-days').audience).toEqual({ anyPermission: ['returns:read', 'returns:manage'], modules: ['returns'] });
    expect(entry('quickbooks-connect-same-person').audience).toEqual({ anyPermission: ['integrations:manage'], modules: ['integrations'] });
    expect(entry('integrations-connect-result').audience).toEqual({ anyPermission: ['integrations:manage'], modules: ['integrations'] });
    expect(entry('lot-reports-cover-your-warehouses').audience).toEqual({ anyPermission: ['reports:read'], modules: ['lot_serial'] });
    expect(entry('order-date-moves-only-schedule-entries-you-may-write').audience).toEqual({ anyPermission: ['orders:approve'], modules: ['orders'] });
    expect(entry('portal-invite-opens-the-workspace-that-sent-it').audience).toEqual({ anyPermission: ['customers:manage'], modules: ['b2b_portal'] });
  });

  it('quotes the return link page, the lot report sentence, the Integrations sentences and the date confirmation as the code shows them', () => {
    const page = source('app/returns/request/[token]/page.tsx');
    const form = source('app/returns/request/[token]/new-link-form.tsx');
    expect(page).toContain("This return link isn't active");
    expect(page).toContain('A return link opens');
    expect(page).toContain('for 90 days after it is sent');
    expect(form).toContain('Email me a new link');
    expect(entry('return-links-open-for-90-days').whatChanged).toContain('Email me a new link');

    expect(entry('lot-reports-cover-your-warehouses').whatChanged).toContain(`"${LOT_REPORT_WAREHOUSE_SCOPE_COPY}"`);

    const expired = connectNotice({ error: 'expired_state', provider: 'quickbooks' })!;
    expect(expired.text).toContain('more than 30 minutes passed');
    expect(connectNotice({ connected: 'quickbooks' })!.text).toBe('QuickBooks is connected.');
    expect(connectNotice({ error: 'access_denied', provider: 'quickbooks' })!.text).toContain('cancelled');
    const panel = source('components/settings/integrations-panel.tsx');
    expect(panel).toContain('Connect QuickBooks');
    expect(panel).toContain('Reconnect');
    expect(panel).toContain('Connecting…');
    expect(entry('quickbooks-connect-same-person').whatToDo).toContain('Connecting…');
    expect(source('server/connectors/oauth-state.ts')).toContain('OAUTH_STATE_MAX_AGE_MS = 30 * 60 * 1000');

    const revision = readFileSync(join(root, '..', '..', '..', 'packages/core/src/orders/needed-by-revision.ts'), 'utf8');
    expect(revision).toContain('The Schedule entry may not match the order; check it on the Schedule.');
    expect(entry('order-date-moves-only-schedule-entries-you-may-write').whatChanged).toContain(
      '"The Schedule entry may not match the order; check it on the Schedule."',
    );
  });

  it('quotes the portal page sentences and the order of the invite record as the code has them', () => {
    const page = source('app/portal/page.tsx');
    expect(page).toContain('The invite you pressed was not opened.');
    expect(page).toContain('Open your invite to continue');
    const e = entry('portal-invite-opens-the-workspace-that-sent-it');
    expect(e.whatChanged).toContain('"The invite you pressed was not opened."');
    const customers = source('server/services/customers.ts');
    expect(customers.indexOf("The invite email could not be sent.")).toBeGreaterThan(-1);
    expect(customers.indexOf("The invite email could not be sent.")).toBeLessThan(customers.indexOf("await admin.from('customer_users').upsert("));
    expect(entry('return-links-open-for-90-days').howItAffectsYou).not.toContain('found for the code');
  });

  it('words the Audit log entry from the labels in lib/audit/format.ts', () => {
    const format = source('lib/audit/format.ts');
    const e = entry('audit-log-plain-words-for-recorded-events');
    expect(e.audience).toEqual({ anyPermission: ['activity_logs:read'] });
    expect(e.link).toEqual({ href: '/dashboard/audit', label: 'Open the Audit log' });
    for (const label of ['Member removed', 'Password changed', 'Authenticator added', 'Schedule event changed', 'Serial number removed', 'Item picture added']) {
      expect(format).toContain(`: '${label}',`);
      expect(e.whatChanged).toContain(`"${label}"`);
    }
    const added = format.slice(format.indexOf('// Rows the database writes itself'));
    expect(added.slice(0, added.indexOf('};')).match(/^ {2}'[a-z_.]+': '/gm)).toHaveLength(24);
    expect(e.whatChanged).toContain('24 events');
    expect(JSON.stringify(e)).not.toMatch(/\bbook/i);
  });

  it('words the Settings and Team controls entry from the code that shows each thing', () => {
    const e = entry('settings-and-team-controls-for-owners-and-admins');
    expect(e.audience).toEqual({ roles: ['manager', 'staff', 'viewer'], anyPermission: ['items:update', 'items:delete', 'organization:update'] });
    expect(e.link).toBeUndefined();
    const nav = source('components/settings/settings-nav.tsx');
    for (const title of ['Archived item cleanup', 'Email routing']) {
      expect(nav).toMatch(new RegExp(`title: '${title}',[^}]*?adminRole: true`, 's'));
      expect(e.whatChanged).toContain(title);
    }
    expect(nav).toContain('if (entry.adminRole && !isAdminRole(access.role)) return [];');
    const tags = source('components/tags/tags-manager.tsx');
    expect(tags).toContain('New tag');
    expect(tags).toContain('canManage ? (');
    expect(source('app/(dashboard)/dashboard/tags/page.tsx')).toContain("canManage={can(ctx, 'categories:manage')}");
    const perms = readFileSync(join(root, '..', '..', '..', 'packages/core/src/constants/permissions.ts'), 'utf8');
    expect(perms).toContain("label: 'Manage categories'");
    expect(perms).toContain("'Only owners and admins can change this setting. Nothing was saved.'");
    expect(e.howItAffectsYou).toContain('"Only owners and admins can change this setting. Nothing was saved."');
    expect(e.whatChanged).toContain('Manage categories');
    expect(JSON.stringify(e)).not.toMatch(/\bbook/i);
  });

  it('words the order proof files and Schedule events entry from the code that shows each thing', () => {
    const e = entry('order-proof-files-and-schedule-events-need-permissions');
    expect(e.audience).toEqual({ roles: ['admin', 'manager'] });
    expect(e.link).toBeUndefined();
    for (const text of ['Approve / fulfill orders', 'Orders module', 'Manage schedule']) expect(e.whatChanged).toContain(text);
    expect(source('app/(dashboard)/dashboard/orders/[id]/page.tsx')).toContain('const canManageAttachments = approverWritesHere;');
    const svc = source('server/services/order-attachments.ts');
    expect(svc).toContain("assertPermission(this.ctx, 'orders:approve');");
    expect(svc).toContain("assertModuleEnabled(this.ctx, 'orders');");
    expect(svc).toContain("'write', this.ctx);");
    expect(e.howItAffectsYou).toContain('"You can\'t change this event. Ask a manager."');
    const sch = source('server/services/schedule.ts');
    expect(sch).toContain('"You can\'t change this event. Ask a manager."');
    expect(e.howItAffectsYou).toContain('"Event not found"');
    expect(sch.slice(sch.indexOf('async delete(id: string)'))).toContain("'Event not found'");
    expect(JSON.stringify(e)).not.toMatch(/\bbook/i);
  });

  it('names the permissions by the labels the app shows', () => {
    const perms = readFileSync(join(root, '..', '..', '..', 'packages/core/src/constants/permissions.ts'), 'utf8');
    for (const label of ['Approve / fulfill orders', 'View schedule', 'Manage schedule']) expect(perms).toContain(`label: '${label}'`);
    expect(entry('wet-signature-photo-audience').whatChanged).toContain('Approve / fulfill orders');
    expect(entry('assistant-schedule-lookup-follows-the-schedule-page').whatChanged).toContain('View schedule or Manage schedule');
  });

  it('has no emoji and no exclamation mark', () => {
    const all = JSON.stringify(rel());
    expect(all).not.toContain('!');
    expect(all).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
