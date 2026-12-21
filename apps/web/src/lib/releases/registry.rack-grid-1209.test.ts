import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERMISSIONS, releaseRegistrySchema } from '@stockpilot/core';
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

// Re-pinned by release-notes/tonight-1210b (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the release of printed PDF dates and count sheet parts, and the Liquid Glass placeholder minute 2026-12-10T05:03:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one, every list of newer releases takes it, and the placeholder takes 2026-12-10T06:28:00Z. Nothing is loosened.
// Re-pinned by release-notes/tonight-1210 (2026-12-10; was: every pinned position two places higher, the lists of newer releases, reads and drafts without the release of Edit item, Receive items, link removal and count sheet speed and the phone draft of Touch ID, lock, tour, Unsent work and rack rows, and the Liquid Glass placeholder minute 2026-12-10T03:17:00Z): the web release is published at the top, below the Liquid Glass draft, with the phone draft under it, so every position below them moves down by two, every list of newer releases takes the published one (a draft is in no list), and the placeholder takes 2026-12-10T05:03:00Z. Nothing is loosened.
// Re-pinned by release-notes/whats-new-f14-7 (2026-12-10; was: published directly below the Liquid Glass draft at position 1, the phone Grid racks release at 2, and the Liquid Glass placeholder at this release's own minute 2026-12-10T01:47:00Z): the phone filtered counts draft and the filtered cycle counts release are above it, so it moves down by two and the placeholder takes 2026-12-10T03:17:00Z. Nothing is loosened: this release is still at revision 1, published, dated its own minute, and below the placeholder.
/**
 * Added by release-notes/whats-new-n64 (2026-12-09): the What's New entry for the rack grid (N64, #1022), published after the web
 * deploy that carries #1022 went live. Every sentence the entry quotes is pinned to the file that shows it.
 */
const ID = 'rack-grid-2026-12';
const AT = '2026-12-10T01:47:00Z';
const ENTRY_ID = 'place-and-transfer-pick-the-rack-from-a-grid';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = () => release().entries.find((e) => e.id === ENTRY_ID)!;
const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const web = (path: string) => source(`../../${path}`);

// Re-pinned by release-notes/tonight-1210c (2026-12-10; was: every pinned position one place higher, the lists of newer releases, reads and drafts without the cost history, portal order and count alerts release, and, where pinned, the Liquid Glass placeholder minute 2026-12-10T06:28:00Z): that release is published at the top, below the Liquid Glass draft, so every position below it moves down by one and every list of newer releases takes it too.
// Re-pinned by wn/phone-1210-n83-n89 (2026-12-10; was: the phone release a draft below the web release, and the lists of newer releases, reads and drafts without it): that release is published at 2026-12-10T10:05:00Z, directly below the Liquid Glass placeholder and above the cost history release, so every list of newer releases, reads or published ones takes it first, the lists of drafts lose it, and the Liquid Glass placeholder minute is 2026-12-10T10:05:00Z where pinned.
// Re-pinned by n97-n98-print-and-notice (2026-12-10): the draft release notice-print-and-label-sheet-pages-2026-12 is now RELEASES[1], so every literal RELEASES index and slice from 1 up is one higher, and the draft lists take its id.
// Re-pinned by wn/permissions-and-charters-1212 (2026-12-12; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the View items permission and charter saves release, and the Liquid Glass placeholder minute 2026-12-12T00:10:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-12T03:15:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the status and draft lists without the new draft): the draft release phone-email-status-workspace-removal-and-proof-of-delivery-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower and the draft lists take its id. Nothing is loosened.
// Re-pinned by docs/whats-new-limits-and-public-link-access (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T02:38:00Z): the published release invitation-limits-photo-identification-limit-and-public-link-access-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T04:19:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-invited-sign-up-code (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T04:19:00Z): the published release joining-from-an-invitation-confirms-an-emailed-code-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T06:39:00Z. Nothing is loosened.
// Re-pinned by docs/whats-new-phone-1214 (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new phone release, and the Liquid Glass placeholder minute 2026-12-14T06:39:00Z): the published release phone-sign-in-notice-help-desk-view-and-export-files-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every pin from 1 up moves by one. Nothing is loosened.
// Re-pinned by web/whats-new-gate-release (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T13:45:00Z): the published release authenticator-code-asked-before-any-organization-data-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T19:32:00Z. Nothing is loosened.
// Re-pinned by web/whats-new-invitations-read (2026-12-14; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T19:32:00Z): the published release pending-invitations-shown-to-people-who-hold-invite-members-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-14T22:17:00Z. The release has an audience (the owner and admin roles, with or without Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
// Re-pinned by docs/whats-new-authenticator-set-up-list (2026-12-15; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and fingerprints without the new web release, and the Liquid Glass placeholder minute 2026-12-14T22:17:00Z): the published release authenticator-set-up-list-on-team-page-and-phone-2026-12 is added at RELEASES[1], directly below the Liquid Glass draft, so every release from the old index 1 is one place lower, every list of newer releases, every read set and every seen mark takes it, the draft lists do not, and the placeholder takes 2026-12-15T02:30:00Z. The release has an audience (the owner and admin roles who hold Invite members), so a reader outside it is offered what they were offered before. Nothing is loosened.
describe('the rack grid release is published with one entry', () => {
  it('is in the registry once, at revision 1, published below the Liquid Glass draft, the phone filtered counts draft and the filtered cycle counts release, and above the phone Grid racks release, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[7]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    // Re-pinned by n85-notification-wording (2026-12-10; was: every pinned index of RELEASES from 5 down one number lower): the N85 web draft is added at index 5, directly below the filtered counts phone release, so every release from the old index 5 is one place lower. Nothing is loosened.
    // Re-pinned by n77-n86-phone-signout (2026-12-10; was: every pinned RELEASES index of 6 and above one number lower, and the lists of releases without the N77 phone draft): the N77 phone draft is added at index 6, directly below the N85 web draft, so every release from the old index 6 is one place lower and the lists of releases take it too. Nothing is loosened.
    // Re-pinned by wn/whats-new-1210f (2026-12-10; was: every pinned RELEASES index and slice, the id, status, draft and read lists, and the Liquid Glass placeholder minute 2026-12-10T17:32:00Z): five releases are published directly below the Liquid Glass placeholder (the What's New notice and label sheet release at 1, the phone Sign out release at 2, the rack counts and warehouses release at 3, the notification switches release at 4 and the portal access release at 5), so the Grid one-column phone release to the filtered counts phone release are at 6 to 9, every release from the old index 8 is two places lower, the lists of newer releases take the five ids, the Liquid Glass placeholder is the only draft and takes 2026-12-10T21:25:00Z. Nothing is loosened.
    // Re-pinned by wn/phone-n105-published (2026-12-10; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T21:25:00Z): the phone select bar More release (N105) is published at 1, directly below the Liquid Glass placeholder, so the What's New notice and label sheet release and every release below it are one place lower, the lists of newer releases take the new id, and the placeholder takes 2026-12-10T22:37:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211a (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-10T22:37:00Z): 4 releases are published at 1 to 4, directly below the Liquid Glass placeholder, so the phone select bar More release and every release below it are 4 places lower, the lists of newer releases take the 4 new ids, and the placeholder takes 2026-12-11T03:36:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211b (2026-12-11; was: every pinned RELEASES index of 1 and up, slice and list of the newest releases, the status, id and read lists, and the Liquid Glass placeholder minute 2026-12-11T03:36:00Z): 5 releases are published at 1 to 5, directly below the Liquid Glass placeholder, so the single label release and every release below it are 5 places lower, the lists of newer releases take the 5 new ids, and the placeholder takes 2026-12-11T16:43:00Z. Nothing is loosened.
    // Re-pinned by wn/whats-new-1211c (2026-12-11; was: every pinned RELEASES index of 1 and up, the slices and reads of the newest releases, the id, status, draft, read and seen lists, and the Liquid Glass placeholder minute): one phone release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release below it is one place lower, the placeholder takes its minute from it, and every list of the newest releases, reads and drafts takes it. Nothing is loosened.
    // Re-pinned by wn/whats-new-security-1213 (2026-12-13; was: every pinned RELEASES index and slice from 1 up one number lower, the lists of newer releases, reads, seen marks and drafts without the web release of 2026-12-12 and 2026-12-13 (return links, signature photos, QuickBooks connecting, warehouse limits), and the Liquid Glass placeholder minute 2026-12-12T03:15:00Z): that release is published at RELEASES[1], directly below the Liquid Glass placeholder, so every release from the old index 1 is one place lower, every list of newer releases and every read set takes it, the draft lists do not, and the placeholder takes 2026-12-13T19:00:00Z. Nothing is loosened.
    expect(RELEASES[54]?.id).toBe(ID);
    expect(RELEASES[55]?.id).toBe('phone-1-5-0-grid-racks-and-offline-order-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().audience).toBeUndefined();
    expect(release().entries.map((e) => e.id)).toEqual([ENTRY_ID]);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('is dated the whole minute after #1022 went live (build 060d00d8b, 2026-12-10T01:46:34Z), in the past, after the release below it, and the Liquid Glass placeholder takes the same minute', () => {
    expect(release().publishedAt).toBe(AT);
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: '2026-12-10T10:05:00Z'): the PO import review release (N91) is published at 2026-12-10T11:02:00Z, so the Liquid Glass placeholder takes that minute.
    // Re-pinned by wn/phone-n93-published (2026-12-10; was: 2026-12-10T11:02:00Z): the Grid one-column phone release is published at 2026-12-10T17:32:00Z, directly below the Liquid Glass placeholder, so the placeholder takes that minute.
    expect(RELEASES[0]!.publishedAt).toBe(RELEASES[1]!.publishedAt);
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse('2026-12-10T01:46:34Z'));
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    // Re-pinned by wn/whats-new-1210d (2026-12-10; was: RELEASES[8]): the PO import review release (N91) is published at index 1, the filtered counts phone release at 3 and the N93 phone draft at 4, so the phone release is at 2, the releases that were at 2 to 4 are at 5 to 7 and every release from the old index 6 is two places lower.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[55]!.publishedAt));
  });

  it('is for whoever may place or transfer stock, names no page, and uses no banned wording', () => {
    expect(entry().audience).toEqual({ anyPermission: ['stock:transfer'] });
    expect(PERMISSIONS).toContain('stock:transfer');
    expect(entry().link).toBeUndefined();
    // The three screens check the same permission.
    expect(web('app/(dashboard)/dashboard/inventory/staging/page.tsx')).toContain("can(sessionCtx, 'stock:transfer')");
    expect(web('components/inventory/item-detail.tsx')).toContain("const canTransferStock = can(ctx, 'stock:transfer');");
    const all = `${release().summary} ${entry().whatChanged} ${entry().whyItMatters} ${entry().howItAffectsYou} ${entry().whatToDo}`;
    expect(all).not.toMatch(/\bbook(ed)?\b on hand|workspace|[\u{1F300}-\u{1FAFF}]/u);
  });
});

describe('the rack grid release: the words are pinned to the code', () => {
  const grid = () => web('lib/locations/location-grid.ts');
  const picker = () => web('components/inventory/location-grid-picker.tsx');
  const t = () => entry().whatChanged;
  const how = () => entry().howItAffectsYou;

  it('the three dialogs choose the place with the grid, and each keeps the "+ New" button', () => {
    expect(entry().whatChanged).toContain('In Place on a Staging line, the bulk Place and Transfer stock');
    for (const f of [
      'components/inventory/place-from-staging-dialog.tsx',
      'components/inventory/bulk-place-dialog.tsx',
      'components/inventory/stock-transfer-dialog.tsx',
    ]) {
      expect(web(f)).toContain('<LocationGridPicker');
      expect(web(f)).toContain('onOpenAutoFocus={keepTouchKeyboardClosed}');
    }
    expect(web('components/inventory/place-from-staging-dialog.tsx')).toContain("label: '+ New rack / crate'");
    expect(web('components/inventory/bulk-place-dialog.tsx')).toContain("label: '+ New rack'");
    expect(web('components/inventory/stock-transfer-dialog.tsx')).toContain("label: '+ New location…'");
    expect(how()).toContain('its "+ New" button stays under the tiles');
    expect(picker()).toContain('{newAction.label}');
  });

  it('racks sit in rows by aisle in number order, then crates, then the Site, under their headings', () => {
    expect(t()).toContain('Racks sit in rows by aisle, so 28-A and 28-B share a row headed "28", and rows run in number order, 3 before 28.');
    expect(grid()).toContain('"28-A" -> 28 / A');
    expect(grid()).toContain('numeric: true');
    expect(grid()).toContain("['unplaced', 'racks', 'crates', 'sites']");
    expect(picker()).toContain('role="rowheader"');
    expect(t()).toContain('Crates follow, each with the rack it sits on ("on rack 28-A"), then the Site.');
    expect(grid()).toContain('return `on rack ${rack}`;');
    expect(grid()).toContain("crates: 'Crates'");
    expect(grid()).toContain("sites: 'Sites'");
  });

  it('the search box is named "Search racks" and narrows as you type', () => {
    expect(t()).toContain('A "Search racks" box narrows the tiles as you type.');
    expect(picker()).toContain("export const SEARCH_RACKS = 'Search racks';");
    expect(picker()).toContain('onChange={(e) => setQuery(e.target.value)}');
    expect(entry().whatToDo).toBe('Choose a tile, or type part of a rack name in "Search racks" to find it.');
  });

  it('a tile shows how many are already there in Place and Transfer stock, not in the bulk Place', () => {
    expect(t()).toContain('In Place on a Staging line and in Transfer stock, a tile shows "12 here" when the item already has 12 there. The bulk Place shows no numbers.');
    // Re-pinned by n101-n102-rack-grid (2026-12-10; was: '`${label}, ${quantityHere} here`'): a grouped tile's name now carries its warehouse between the label and the count (N102), so the count is added to `named`; with one warehouse `named` is the label and the words are unchanged.
    expect(grid()).toContain('`${named}, ${quantityHere} here`');
    expect(grid()).toContain('const named = warehouseTitle ? `${label}, ${warehouseTitle}` : label;');
    expect(picker()).toContain("`${qty} here`");
    expect(web('components/inventory/place-from-staging-dialog.tsx')).toContain('quantities={quantitiesHere}');
    expect(web('components/inventory/stock-transfer-dialog.tsx')).toContain('quantities={quantitiesHere}');
    expect(web('components/inventory/bulk-place-dialog.tsx')).not.toContain('quantities=');
  });

  it('in Transfer stock the source place is shown but cannot be chosen', () => {
    expect(t()).toContain('In Transfer stock, the place the stock comes from is shown but cannot be chosen.');
    const transfer = web('components/inventory/stock-transfer-dialog.tsx');
    expect(transfer).toContain('disabledIds={gridDisabledIds}');
    expect(transfer).toContain('[...destinationLocations, sourceInGrid]');
    expect(picker()).toContain('if (disabled.has(id)) return;');
  });

  it('the keyboard, Escape and touch sentences', () => {
    expect(how()).toContain('With the keyboard, the arrow keys move between tiles and Enter or Space chooses one.');
    for (const key of ["case 'ArrowRight':", "case 'ArrowDown':", "case 'Enter':", "case ' ':"]) {
      expect(picker()).toContain(key);
    }
    expect(how()).toContain('While the search box has text, Escape clears it before it closes the dialog.');
    expect(picker()).toContain("event.key !== 'Escape' || !input || event.target !== input || input.value === ''");
    expect(how()).toContain('On a touch screen the on-screen keyboard no longer opens by itself when the dialog opens.');
    expect(picker()).toContain("matchMedia?.('(pointer: coarse)')");
  });

  it('the summary names the same three dialogs and the same parts', () => {
    const s = release().summary;
    expect(s).toContain('In Place on a Staging line, the bulk Place and Transfer stock');
    expect(s).toContain('racks in rows by aisle, crates, the Site and a search box');
  });
});
