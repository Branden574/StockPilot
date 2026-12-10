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
import { buildReleaseList, legacyAnnouncementsFor, registryFingerprint, visibleReleases } from './logic';
import { RELEASES } from './registry';

/**
 * Added by wn/whats-new-1210d (2026-12-10):
 *
 * - WEB release `po-import-long-descriptions-2026-12`, PUBLISHED at 2026-12-10T11:02:00Z, the whole minute after the production
 *   deployment of #1059 (N91, merged 7960348e7 at 10:59:56Z) was live (11:01:45Z). Its sentences are pinned to
 *   components/po-imports/po-import-detail.tsx on main.
 * - PHONE release `phone-grid-one-column-at-the-largest-text-sizes-2026-12`, a DRAFT until the phone update that carries #1060
 *   (N93, merged acf0934e6 at 2026-12-10T11:15:07Z). Its sentences are pinned to apps/mobile on main.
 *   When the phone update is published: status 'published', publishedAt the whole minute after the update, the placeholder to the
 *   same minute, and the tests below that say "draft" edited, not loosened.
 */
const WEB_ID = 'po-import-long-descriptions-2026-12';
const WEB_ENTRY = 'po-import-long-description-keeps-internal-item-on-screen';
const PHONE_ID = 'phone-grid-one-column-at-the-largest-text-sizes-2026-12';
const PHONE_ENTRY = 'phone-grid-one-card-per-row-at-the-largest-text-sizes';
const WEB_AT = '2026-12-10T11:02:00Z';
const web_ = () => RELEASES.find((r) => r.id === WEB_ID)!;
const phone_ = () => RELEASES.find((r) => r.id === PHONE_ID)!;
const webEntry = () => web_().entries.find((e) => e.id === WEB_ENTRY)!;
const phoneEntry = () => phone_().entries.find((e) => e.id === PHONE_ENTRY)!;

const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const webSrc = (path: string) => source(`../../${path}`);
const mobileSrc = (path: string) => source(`../../../../mobile/${path}`);

const everything: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
const noModule: ReleaseViewer = { ...everything, enabledModules: [] };
const noPermission: ReleaseViewer = { role: 'staff', permissions: [], enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[] };

describe('the PO import release: order, status and date', () => {
  it('is published directly below the Liquid Glass placeholder, above the phone release, on a whole minute in the past after the deployment, and the placeholder takes the same minute', () => {
    expect(RELEASES.filter((r) => r.id === WEB_ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]?.id).toBe(WEB_ID);
    expect(RELEASES[2]?.id).toBe('phone-touch-id-lock-tour-unsent-work-and-rack-rows-2026-12');
    expect(web_().status).toBe('published');
    expect(web_().revision).toBe(1);
    expect(web_().publishedAt).toBe(WEB_AT);
    expect(Date.parse(WEB_AT) % 60_000).toBe(0);
    expect(Date.parse(WEB_AT)).toBeGreaterThan(Date.parse('2026-12-10T11:01:45Z'));
    expect(Date.parse(WEB_AT)).toBeLessThanOrEqual(Date.now());
    expect(RELEASES[0]!.publishedAt).toBe(WEB_AT);
    expect(RELEASES.find((r) => r.status === 'published')?.id).toBe(WEB_ID);
    expect(web_().entries.map((e) => e.id)).toEqual([WEB_ENTRY]);
    expect(web_().title).toBe('Purchase order imports: long item descriptions wrap and the Internal item picker stays on screen');
    expect(phone_().title).toBe('Phone: the Items and Books Grid is one card per row at the largest text sizes');
    for (const viewer of [noModule, noPermission]) {
      const list = buildReleaseList(RELEASES, viewer, [], null);
      expect(list.releases.map((r) => r.id)).not.toContain(WEB_ID);
      expect(list.latestUnread?.id).not.toBe(WEB_ID);
      expect(legacyAnnouncementsFor(RELEASES, viewer, {}).map((a) => a.id)).not.toContain(WEB_ID);
    }
    expect(visibleReleases(RELEASES, noPermission).map((r) => r.id)).not.toContain(WEB_ID);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });
});

describe('the PO import entry: the words are pinned to the code on main', () => {
  const detail = () => webSrc('components/po-imports/po-import-detail.tsx');

  it('says fixed, Purchase orders, with the title, the wording and no link', () => {
    expect(webEntry().category).toBe('fixed');
    expect(webEntry().area).toBe('Purchase orders');
    expect(webEntry().title).toBe('Long item descriptions no longer push the Internal item picker off the screen on PO imports');
    expect(webEntry().link).toBeUndefined();
    expect(webEntry().whatToDo).toBe('No action needed.');
  });

  it('a description wraps onto up to three lines, the whole text is in its title, and the picker column is narrower', () => {
    expect(webEntry().whatChanged).toContain('a long item description now wraps onto up to three lines, with the full text shown when you hover over it');
    expect(detail()).toContain('className="line-clamp-3 max-w-[200px] break-words"');
    expect(detail()).toContain('title={l.description ?? undefined}');
    expect(detail()).not.toContain('max-w-[280px] truncate');
    expect(webEntry().whatChanged).toContain('a long description no longer pushes the Internal item picker and its Create button past the right edge');
    expect(detail()).toContain('<div className="flex min-w-[180px] flex-col gap-1.5">');
    expect(detail()).toContain('className="min-w-[180px]"');
    expect(detail()).toContain('<Plus className="h-3.5 w-3.5" /> Create');
    expect(detail()).toContain('<TableHead>Internal item</TableHead>');
  });

  it('the table still scrolls sideways in its named box on narrower windows, and the entry says so', () => {
    expect(webEntry().howItAffectsYou).toContain('The table can still scroll sideways on narrower windows, or when another column is wide');
    expect(detail()).toContain('<Table scrollLabelledBy="po-import-title">');
    expect(detail()).toContain('<TableCell className="text-ink-2 whitespace-nowrap font-mono text-[12px]">');
    expect(detail()).toContain('<TableCell className="text-ink-2 max-w-[180px] truncate text-[12.5px]">');
    expect(webEntry().howItAffectsYou).toContain('in the Classic design at 1280 pixels the Skip column can still need a small scroll');
    expect(webEntry().howItAffectsYou).toContain('The phone is unchanged.');
  });

  it('goes to whoever manages purchase orders with PO imports on, as the imports layout and the review page check', () => {
    expect(webEntry().audience).toEqual({ anyPermission: ['purchase_orders:manage'], modules: ['po_imports'] });
    expect(PERMISSIONS).toContain('purchase_orders:manage');
    expect(Object.keys(MODULE_REGISTRY)).toContain('po_imports');
    expect(webSrc('app/(dashboard)/dashboard/purchase-orders/imports/layout.tsx')).toContain("if (!can(ctx, 'purchase_orders:manage'))");
    expect(webSrc('app/(dashboard)/dashboard/purchase-orders/imports/[id]/page.tsx')).toContain("checkModuleAccess('po_imports')");
    expect(audienceIncludes(webEntry().audience, { role: 'manager', permissions: ['purchase_orders:manage'], enabledModules: ['po_imports'] })).toBe(true);
    expect(audienceIncludes(webEntry().audience, noModule)).toBe(false);
    expect(audienceIncludes(webEntry().audience, noPermission)).toBe(false);
    expect(visibleReleases(RELEASES, everything).map((r) => r.id)).toContain(WEB_ID);
    expect(visibleReleases(RELEASES, noModule).map((r) => r.id)).not.toContain(WEB_ID);
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe(WEB_ID);
  });
});

describe('the N93 phone release: a draft that never leaves the server', () => {
  it('sits below the filtered counts phone release, is a draft held at the minute of the newest published phone release, and validates', () => {
    expect(RELEASES.filter((r) => r.id === PHONE_ID)).toHaveLength(1);
    expect(RELEASES[3]?.id).toBe('phone-filtered-counts-2026-12');
    expect(RELEASES[4]?.id).toBe(PHONE_ID);
    expect(phone_().status).toBe('draft');
    expect(phone_().revision).toBe(1);
    expect(phone_().publishedAt).toBe('2026-12-10T10:05:00Z');
    expect(phone_().entries.map((e) => e.id)).toEqual([PHONE_ENTRY]);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('is offered to no reader: not in any list, notice or old phone announcement, and not in the key /api/version serves', () => {
    for (const viewer of [everything, noModule, noPermission]) {
      expect(visibleReleases(RELEASES, viewer).map((r) => r.id)).not.toContain(PHONE_ID);
      const list = buildReleaseList(RELEASES, viewer, [], null);
      expect(list.releases.map((r) => r.id)).not.toContain(PHONE_ID);
      expect(list.latestUnread?.id).not.toBe(PHONE_ID);
      expect(legacyAnnouncementsFor(RELEASES, viewer, {}).map((a) => a.id)).not.toContain(PHONE_ID);
    }
    expect(registryFingerprint(RELEASES)).not.toContain(PHONE_ID);
    expect(registryFingerprint(RELEASES)).toBe(registryFingerprint(RELEASES.filter((r) => r.id !== PHONE_ID)));
  });

  it('the registry carries the publish steps, in words, above the draft', () => {
    const t = source('registry.ts');
    const at = t.indexOf(`id: '${PHONE_ID}'`);
    const block = t.slice(Math.max(0, at - 3000), at);
    expect(block).toContain("change `status: 'draft'` to `status: 'published'`");
    expect(block).toContain('set `publishedAt` to the whole minute at or after the update went live');
    expect(block).toContain("Liquid Glass placeholder's `publishedAt`");
  });
});

describe('the N93 phone entry: the words are pinned to the code on main (#1060)', () => {
  const lib = () => mobileSrc('src/lib/list-view-mode.ts');

  it('says version 1.5.0 and later, fixed, Items and Books, and goes to whoever can read items', () => {
    expect(mobileSrc('app.config.ts')).toContain("export const STORE_VERSION = '1.5.0';");
    expect(phone_().summary).toContain('version 1.5.0 and later (people on an older version get it after updating from the App Store)');
    expect(phoneEntry().whatChanged).toContain('In the iPhone app, version 1.5.0 and later, at the largest text sizes, the Items and Books Grid now show one card per row, so names and locations wrap at spaces instead of breaking in the middle of a word.');
    expect(phoneEntry().category).toBe('fixed');
    expect(phoneEntry().area).toBe('Items and Books');
    expect(phoneEntry().link).toBeUndefined();
    expect(phoneEntry().audience).toEqual({ anyPermission: ['items:read'] });
    expect(PERMISSIONS).toContain('items:read');
    expect(phoneEntry().whatToDo).toBe('No action needed.');
  });

  it('the Grid is one column when the text size is past the accessibility threshold, on Items and on Books, and the cards wrap their words', () => {
    expect(lib()).toContain('if (shouldStackRow(fontScale)) return 1;');
    expect(mobileSrc('src/lib/dynamic-type-layout.ts')).toContain('export const ROW_STACK_FONT_SCALE = 1.4;');
    expect(mobileSrc('app/(drawer)/(tabs)/inventory.tsx')).toContain('gridColumnsFor(windowWidth, windowHeight, fontScale)');
    expect(mobileSrc('app/(drawer)/(tabs)/books.tsx')).toContain('gridColumnsFor(windowWidth, windowHeight, fontScale)');
    const cell = mobileSrc('src/components/photo-grid-cell.tsx');
    expect(cell).toContain('numberOfLines={stacked ? undefined : 1}');
    expect(phoneEntry().howItAffectsYou).toContain('At the other text sizes nothing changes');
    expect(lib()).toContain('return 2;');
  });

  it('the card photo stops at 160 points in the one-column view and keeps the card width otherwise', () => {
    expect(phoneEntry().howItAffectsYou).toContain('it stops at 160 points wide instead of filling the card');
    expect(phoneEntry().howItAffectsYou).toContain('this does not change the Table view');
    expect(lib()).toContain('export const STACKED_THUMB_MAX = 160;');
    expect(lib()).toContain('return args.stacked ? Math.min(args.room, STACKED_THUMB_MAX) : args.room;');
    expect(mobileSrc('src/components/photo-grid-cell.tsx')).toContain('size={gridThumbSize({ room: width - PAD * 2 - 2, stacked })}');
  });
});

describe('both releases: plain words', () => {
  it('use no emojis, no real customer or site names, no exclamation marks, and never say "book" for a recorded quantity', () => {
    for (const r of [web_(), phone_()]) {
      const all = [r.title, r.summary, ...r.entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo])].join(' ');
      expect(all).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
      expect(all).not.toContain('!');
      expect(all).not.toMatch(/\bbook(ed)?\b (quantity|on hand|count)|on the books/i);
    }
  });
});
