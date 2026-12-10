import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  audienceIncludes,
  MODULE_REGISTRY,
  PERMISSIONS,
  releaseRegistrySchema,
  type ModuleId,
  type ReleaseViewer,
} from '@stockpilot/core';
import { registryFingerprint, visibleReleases, buildReleaseList, legacyAnnouncementsFor } from './logic';
import { RELEASES } from './registry';

/**
 * Added by release-notes/tonight-1210 (2026-12-10): the What's New for the docket items N42, N59, N60 and N63 (web, published)
 * and N65, N67, N68, N69, N70 and N71 (phone, DRAFT until the next phone update). N41 (the "(Edit item)" movement note, the
 * other half of #986) is a stored note and has no entry; N66 (Grid keeps its place) is NOT in this update and is not
 * mentioned. Every sentence the entries quote is pinned to the file that shows it.
 *
 * When the phone update is published, the flip is written in registry.ts above the draft: status 'published', publishedAt the
 * minute the update went live, the Liquid Glass placeholder to the same minute, and the tests below that say "draft" edited,
 * not loosened, to say published.
 */
const WEB_ID = 'size-receive-headings-link-removal-and-count-sheet-speed-2026-12';
const PHONE_ID = 'phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12';
const AT = '2026-12-10T05:03:00Z';
const web_ = () => RELEASES.find((r) => r.id === WEB_ID)!;
const phone_ = () => RELEASES.find((r) => r.id === PHONE_ID)!;
const w = (id: string) => web_().entries.find((e) => e.id === id)!;
const p = (id: string) => phone_().entries.find((e) => e.id === id)!;

const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const webSrc = (path: string) => source(`../../${path}`);
const mobileSrc = (path: string) => source(`../../../../mobile/${path}`);
const coreSrc = (path: string) => source(`../../../../../packages/core/src/${path}`);

const text = (r: { summary: string; entries: { whatChanged: string; whyItMatters: string; howItAffectsYou: string; whatToDo: string; title: string }[] }) =>
  [r.summary, ...r.entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo])].join(' ');

const everything: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
const noModule: ReleaseViewer = { ...everything, enabledModules: [] };
const staffNoPermission: ReleaseViewer = { role: 'staff', permissions: [], enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[] };

describe('the web release and the phone draft: order, status and date', () => {
  it('sit directly below the Liquid Glass draft, the web release first and the phone draft under it, above the filtered counts draft, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === WEB_ID)).toHaveLength(1);
    expect(RELEASES.filter((r) => r.id === PHONE_ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]?.id).toBe(WEB_ID);
    expect(RELEASES[2]?.id).toBe(PHONE_ID);
    expect(RELEASES[3]?.id).toBe('phone-filtered-counts-2026-12');
    expect(RELEASES[4]?.id).toBe('filtered-cycle-counts-2026-12');
    expect(web_().revision).toBe(1);
    expect(phone_().revision).toBe(1);
    expect(web_().audience).toBeUndefined();
    expect(phone_().audience).toBeUndefined();
    expect(web_().entries.length).toBeLessThanOrEqual(12);
    expect(phone_().entries.length).toBeLessThanOrEqual(12);
    expect(web_().entries.map((e) => e.id)).toEqual([
      'edit-item-emptied-size-clears-the-size',
      'receive-items-size-run-headings-fit',
      'public-link-removal-counts-what-was-on-the-link',
      'count-sheet-is-made-in-step-with-its-lines',
    ]);
    expect(phone_().entries.map((e) => e.id)).toEqual([
      'phone-touch-id-iphones-are-told-about-touch-id',
      'phone-lock-sheet-use-password-instead-goes-to-sign-in',
      'phone-tour-stays-answered-after-a-restart',
      'phone-unsent-work-lists-only-your-own-changes',
      'phone-grid-size-run-cards-list-their-racks',
      'phone-move-stock-places-in-rows-by-aisle',
    ]);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('the web release is published on a whole minute in the past, after the filtered cycle counts release, and the Liquid Glass placeholder takes the same minute', () => {
    expect(web_().status).toBe('published');
    expect(web_().publishedAt).toBe(AT);
    expect(Date.parse(AT) % 60_000).toBe(0);
    // #1021 (N63), the last of the four web pull requests, merged at 2026-12-10T01:47:27Z.
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse('2026-12-10T01:47:27Z'));
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[4]!.publishedAt));
    expect(RELEASES[0]!.publishedAt).toBe(AT);
  });

  it('the phone release is a DRAFT (until the phone update is out), held at the web release minute, so the dates still run newest first', () => {
    // DRAFT TEST: when the phone update is published, this says 'published' and the date is the minute the update went live.
    expect(phone_().status).toBe('draft');
    expect(phone_().publishedAt).toBe(AT);
    expect(Date.parse(phone_().publishedAt)).toBeGreaterThanOrEqual(Date.parse(RELEASES[3]!.publishedAt));
  });

  it('the registry carries the flip, in words, above the phone draft', () => {
    const t = source('registry.ts');
    const at = t.indexOf(`id: '${PHONE_ID}'`);
    const block = t.slice(Math.max(0, at - 3000), at);
    expect(block).toContain("change `status: 'draft'` to `status: 'published'`");
    expect(block).toContain('set `publishedAt` to the whole minute at or after the update went live');
    expect(block).toContain("Liquid Glass placeholder's `publishedAt`");
    expect(block).toContain('N66');
  });
});

describe('the phone draft never leaves the server', () => {
  it('is offered to no reader: not in any list, notice or old phone announcement, and not in the key /api/version serves', () => {
    for (const viewer of [everything, noModule, staffNoPermission]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).not.toContain(PHONE_ID);
      const list = buildReleaseList(RELEASES, viewer, [], null);
      expect(list.releases.map((r) => r.id)).not.toContain(PHONE_ID);
      expect(list.latestUnread?.id).not.toBe(PHONE_ID);
      expect(legacyAnnouncementsFor(RELEASES, viewer, {}).map((a) => a.id)).not.toContain(PHONE_ID);
    }
    expect(registryFingerprint(RELEASES)).not.toContain(PHONE_ID);
  });

  it('the web release is the newest notice for an owner, and reaches the right readers', () => {
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe(WEB_ID);
    const ids = (v: ReleaseViewer) => visibleReleases(RELEASES, v).find((r) => r.id === WEB_ID)?.entries.map((e) => e.id) ?? [];
    expect(ids(everything)).toEqual(web_().entries.map((e) => e.id));
    expect(ids(noModule)).toEqual(['edit-item-emptied-size-clears-the-size']);
    expect(ids(staffNoPermission)).toEqual([]);
  });
});

describe('who is told', () => {
  it('Edit item: whoever may edit an item, the permission the Edit item page checks', () => {
    expect(w('edit-item-emptied-size-clears-the-size').audience).toEqual({ anyPermission: ['items:update'] });
    expect(PERMISSIONS).toContain('items:update');
    expect(webSrc('app/(dashboard)/dashboard/inventory/[id]/edit/page.tsx')).toContain("if (!can(ctx, 'items:update'))");
  });

  it('Receive items: a manager or above with the permission to adjust stock and Receiving on, as canPostReceipt and the page check', () => {
    expect(w('receive-items-size-run-headings-fit').audience).toEqual({
      roles: ['owner', 'admin', 'manager'],
      anyPermission: ['stock:adjust'],
      modules: ['receiving'],
    });
    expect(PERMISSIONS).toContain('stock:adjust');
    const page = webSrc('app/(dashboard)/dashboard/purchase-orders/[id]/page.tsx');
    expect(page).toContain('const canReceive = receivableHere && canPostReceipt(ctx);');
    expect(page).toContain("const canAdjustStock = can(ctx, 'stock:adjust');");
    expect(audienceIncludes(w('receive-items-size-run-headings-fit').audience, { role: 'manager', permissions: ['stock:adjust'], enabledModules: ['receiving'] })).toBe(true);
    expect(audienceIncludes(w('receive-items-size-run-headings-fit').audience, { role: 'staff', permissions: ['stock:adjust'], enabledModules: ['receiving'] })).toBe(false);
    expect(audienceIncludes(w('receive-items-size-run-headings-fit').audience, noModule)).toBe(false);
  });

  it('the public link editor: public_links:manage with Public requests on, as the link page checks', () => {
    expect(w('public-link-removal-counts-what-was-on-the-link').audience).toEqual({ anyPermission: ['public_links:manage'], modules: ['public_requests'] });
    expect(PERMISSIONS).toContain('public_links:manage');
    expect(Object.keys(MODULE_REGISTRY)).toContain('public_requests');
    const page = webSrc('app/(dashboard)/dashboard/settings/public-requests/[linkId]/page.tsx');
    expect(page).toContain("checkModuleAccess('public_requests')");
    expect(page).toContain("if (!can(ctx, 'public_links:manage'))");
  });

  it('the count sheet: whoever can open a count (read or adjust) with Cycle counts on, as the count page checks', () => {
    expect(w('count-sheet-is-made-in-step-with-its-lines').audience).toEqual({ anyPermission: ['cycle_counts:read', 'stock:adjust'], modules: ['cycle_counts'] });
    expect(webSrc('app/(dashboard)/dashboard/cycle-counts/[id]/page.tsx')).toContain("if (!can(ctx, 'cycle_counts:read') && !can(ctx, 'stock:adjust'))");
  });

  it('the phone entries: sign-in, lock, tour and Unsent work reach every member; the Grid names items:read; Move stock names stock:transfer', () => {
    for (const id of [
      'phone-touch-id-iphones-are-told-about-touch-id',
      'phone-lock-sheet-use-password-instead-goes-to-sign-in',
      'phone-tour-stays-answered-after-a-restart',
      'phone-unsent-work-lists-only-your-own-changes',
    ]) {
      expect(p(id).audience).toBeUndefined();
      expect(p(id).link).toBeUndefined();
    }
    expect(p('phone-grid-size-run-cards-list-their-racks').audience).toEqual({ anyPermission: ['items:read'] });
    expect(p('phone-move-stock-places-in-rows-by-aisle').audience).toEqual({ anyPermission: ['stock:transfer'] });
    expect(PERMISSIONS).toContain('items:read');
    expect(PERMISSIONS).toContain('stock:transfer');
    expect(mobileSrc('app/item/[id].tsx')).toContain("const canTransfer = showWriteCtaForRole(role, permissions, 'stock:transfer');");
  });
});

describe('the web words are pinned to the code', () => {
  it('Edit item: an emptied Size box that held a size sends null, and a category that requires a size says "Enter a size."', () => {
    const form = webSrc('components/inventory/item-form.tsx');
    expect(form).toContain("...(clearsStoredSize(defaults?.variantSize, getValues('variantSize'))");
    expect(form).toContain('? { variantSize: null }');
    expect(form).toContain('const editValues = isEdit');
    expect(coreSrc('sports/required-attributes.ts')).toContain(": 'Enter a size.',");
    expect(w('edit-item-emptied-size-clears-the-size').whatChanged).toContain('"Enter a size." shows under the box');
    expect(w('edit-item-emptied-size-clears-the-size').whyItMatters).toContain('"Item updated."');
    // The number box already cleared its number.
    expect(form).toContain("clearsStoredJerseyNumber(defaults?.jerseyNumber, getValues('jerseyNumber'))");
    expect(w('edit-item-emptied-size-clears-the-size').howItAffectsYou).toContain('Emptying the Jersey number box already cleared the number');
  });

  it('Receive items: the seven headings, an equal share for each figure, a heading that is cut keeps its full text as a tooltip, and a narrow window stacks', () => {
    const grid = webSrc('components/po/size-run-receive-grid.tsx');
    for (const label of ['Size', 'Ordered', 'Already', 'Receiving', 'Accepted', 'Rejected', 'Variance']) {
      expect(grid).toContain(`{ label: '${label}',`);
    }
    expect(w('receive-items-size-run-headings-fit').whatChanged).toContain('(Size, Ordered, Already, Receiving, Accepted, Rejected and Variance)');
    expect(grid).toContain("className={cn('min-w-0 truncate', h.numeric && 'text-right')}");
    expect(grid).toContain('title={h.label}');
    expect(grid).toContain('sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]');
    expect(grid).toContain('Receive all ordered');
    expect(w('receive-items-size-run-headings-fit').whatChanged).toContain('1280 pixels wide or narrower');
  });

  it('the public link editor: the sentence is the editor\'s, and the service counts the rows it deleted', () => {
    const editor = webSrc('components/settings/public-link-editor.tsx');
    expect(editor).toContain('`Removed ${removed} item${removed === 1 ? \'\' : \'s\'}. ${failed} item${');
    expect(editor).toContain('} not removed because of an error. Run it again to finish.`');
    expect(w('public-link-removal-counts-what-was-on-the-link').howItAffectsYou).toContain('"Removed N items. M items were not removed because of an error. Run it again to finish."');
    const service = webSrc('server/services/public-links.ts');
    expect(service).toContain(".select('item_id')");
    expect(service).toContain('async removeEntries(');
    expect(service).toContain('`failed` counts what was left on the link');
  });

  it('the count sheet: a page layout, the three caps, and the footer that says "Page N of M" on every page', () => {
    const sheet = webSrc('lib/pdf/cycle-count.tsx');
    expect(sheet).toContain('layout={({ children, pageNumber, totalPages }) => (');
    expect(sheet).toContain('export const CC_DESCRIPTION_MAX_CHARS = 500;');
    expect(sheet).toContain('export const CC_LOCATION_MAX_CHARS = 300;');
    expect(sheet).toContain('export const CC_SKU_MAX_CHARS = 100;');
    expect(w('count-sheet-is-made-in-step-with-its-lines').whatChanged).toContain('longer than 500 characters, a location longer than 300 or a SKU longer than 100');
    expect(sheet).toContain('Page ');
    expect(sheet).toContain('totalPages');
  });
});

describe('the phone words are pinned to the code', () => {
  it('Touch ID: the lock sentence, the buttons, Settings, and the two Sign in sentences', () => {
    const wording = mobileSrc('src/lib/biometric-wording.ts');
    expect(wording).toContain("return 'Use Touch ID to';");
    expect(wording).toContain("return 'Look at your screen to';");
    expect(wording).toContain("return 'Confirm it’s you to';");
    expect(wording).toContain('`Sign in with your password first, then enable ${biometricName(label) ?? \'biometric unlock\'} in Settings.`');
    expect(wording).toContain('`Enable ${biometricName(label) ?? \'biometric unlock\'} for this account in Settings · Security first.`');
    expect(mobileSrc('src/lib/biometric.ts')).toContain("label = Platform.OS === 'ios' ? 'Touch ID' : 'Fingerprint';");
    const lock = mobileSrc('src/components/biometric-lock-screen.tsx');
    expect(lock).toContain('{lockSentenceLead(cap?.label)} <Em>unlock.</Em>');
    expect(lock).toContain('Unlock with {labelText}');
    expect(mobileSrc('app/(auth)/sign-in.tsx')).toContain('`Sign in with ${bioLabel}`');
    expect(mobileSrc('app/(drawer)/settings.tsx')).toContain('title={`${biometricLabel} unlock`}');
    const e = p('phone-touch-id-iphones-are-told-about-touch-id');
    expect(e.whatChanged).toContain('"Use Touch ID to unlock." with the button "Unlock with Touch ID"');
    expect(e.whatChanged).toContain('"Sign in with Touch ID"');
    expect(e.whatChanged).toContain('"Touch ID unlock"');
    expect(e.whatChanged).toContain('"Sign in with your password first, then enable Touch ID in Settings."');
    expect(e.whatChanged).toContain('"Enable Touch ID for this account in Settings · Security first."');
    expect(e.whyItMatters).toContain('"Look at your screen to unlock."');
    expect(e.howItAffectsYou).toContain('"Confirm it’s you to unlock."');
  });

  it('the lock sheet: the sheet\'s own "Use password instead" takes the screen\'s way out, and a failed check keeps its words', () => {
    const lock = mobileSrc('src/components/biometric-lock-screen.tsx');
    expect(lock).toContain("if (outcome === 'use_password') {");
    expect(lock).toContain('await signOutToFallback();');
    expect(lock).toContain('Use password instead');
    expect(lock).toContain("That didn&apos;t verify. <Em>Try again.</Em>");
    const e = p('phone-lock-sheet-use-password-instead-goes-to-sign-in');
    expect(e.whatChanged).toContain('"Use password instead"');
    expect(e.whyItMatters).toContain('"That didn\'t verify. Try again."');
    expect(mobileSrc('src/lib/biometric.ts')).toContain("'user_fallback'");
  });

  it('the tour: the answer is kept per account on the phone, and the prompt is the tour\'s own', () => {
    expect(mobileSrc('src/lib/onboarding.ts')).toContain('return `stockpilot.tour-seen.${userId}.v1`;');
    const tour = mobileSrc('src/components/onboarding/mobile-tour.tsx');
    expect(tour).toContain('New here? Take a quick tour.');
    expect(tour).toContain('No thanks');
    const e = p('phone-tour-stays-answered-after-a-restart');
    expect(e.whatChanged).toContain('"No thanks"');
    expect(e.whyItMatters).toContain('"New here? Take a quick tour."');
  });

  it('Unsent work: the one line, the empty line, and the count that leads there', () => {
    expect(mobileSrc('src/lib/rejected-work.ts')).toContain("'Changes saved by another account on this phone are waiting for that account.';");
    expect(mobileSrc('src/lib/rejected-work.ts')).toContain('`${counts.held} from another account`');
    const screen = mobileSrc('app/(drawer)/settings/rejected-work.tsx');
    expect(screen).toContain('{HELD_FOR_ANOTHER_ACCOUNT_LINE}');
    expect(screen).toContain('Nothing was left unsent.');
    expect(screen).toContain('await countHeld()');
    const e = p('phone-unsent-work-lists-only-your-own-changes');
    expect(e.whatChanged).toContain('"Changes saved by another account on this phone are waiting for that account."');
    expect(e.whyItMatters).toContain('"Queued by another account"');
    expect(e.howItAffectsYou).toContain('"Nothing was left unsent."');
    expect(e.howItAffectsYou).toContain('"from another account"');
  });

  it('the Grid: size-run cards take the same racks line as the other group cards, and its examples are the line\'s own', () => {
    const grid = mobileSrc('src/lib/grid-location.ts');
    expect(grid).toContain("const prefix = racks === 0 ? '' : racks === 1 ? 'Rack ' : 'Racks ';");
    expect(grid).toContain('const SHOWN = 2;');
    expect(grid).toContain('return more > 0 ? `${text} +${more}` : text;');
    expect(mobileSrc('src/lib/inventory-grouping.ts')).toContain('places');
    expect(mobileSrc('app/(drawer)/(tabs)/inventory.tsx')).toContain('places={row.places}');
    const e = p('phone-grid-size-run-cards-list-their-racks');
    expect(e.whatChanged).toContain('"Racks A3, B1", or "Racks A3, B1 +2" when there are four');
  });

  it('Move stock: Unplaced first, rows by aisle, Other, Crates, and "+ New rack…" last', () => {
    const rows = mobileSrc('src/lib/location-chip-rows.ts');
    expect(rows).toContain("export const OTHER_ROW_HEADER = 'Other';");
    expect(rows).toContain("export const CRATES_ROW_HEADER = 'Crates';");
    expect(mobileSrc('src/components/move-stock-modal.tsx')).toContain('const destChipRows = buildLocationChipRows(destChoices);');
    expect(mobileSrc('src/components/move-stock-modal.tsx')).toContain('"+ New rack…"');
    const e = p('phone-move-stock-places-in-rows-by-aisle');
    expect(e.whatChanged).toContain('"+ New rack…" comes last on its own');
    expect(e.whatChanged).toContain('"3" with 3-A and 3-B, then "28" with 28-A and 28-C');
  });
});

describe('the wording rules', () => {
  const banned = /\bbook(ed)? (on hand|quantity)|\bbook quantity|workspace|[\u{1F300}-\u{1FAFF}]/u;

  it('no emoji, no "workspace", and never "book" for a recorded quantity', () => {
    expect(text(web_())).not.toMatch(banned);
    expect(text(phone_())).not.toMatch(banned);
  });

  it('every phone entry says it is the iPhone app, and none mentions the Grid keeping its place (N66, not in this update)', () => {
    for (const e of phone_().entries) {
      expect(e.whatChanged.startsWith('In the iPhone app')).toBe(true);
    }
    expect(text(phone_())).not.toMatch(/keeps? its place|scroll|N66/i);
    expect(phone_().summary.startsWith('In the iPhone app')).toBe(true);
  });

  it('every entry has plain sentences, and the web ones say nothing about the phone', () => {
    for (const e of [...web_().entries, ...phone_().entries]) {
      for (const field of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) {
        expect(field.trim().length).toBeGreaterThan(0);
      }
    }
    expect(text(web_())).not.toMatch(/iPhone|phone app/);
  });
});
