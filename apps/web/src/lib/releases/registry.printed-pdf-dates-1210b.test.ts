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
import { buildReleaseList, legacyAnnouncementsFor, visibleReleases } from './logic';
import { RELEASES } from './registry';

/**
 * Added by release-notes/tonight-1210b (2026-12-10): the What's New for N73 (#1038, the date in the header of printed PDFs
 * uses the organization's time zone) and N72b (#1043, the other parts of a long count sheet take no more of the export
 * limit). Web only, published. Every sentence is pinned to the file that shows it.
 */
const ID = 'printed-pdf-dates-and-count-sheet-parts-2026-12';
const AT = '2026-12-10T06:28:00Z';
const DATES = 'printed-pdf-dates-use-the-organizations-time-zone';
const PARTS = 'count-sheet-parts-take-one-export-per-count';
const release = () => RELEASES.find((r) => r.id === ID)!;
const entry = (id: string) => release().entries.find((e) => e.id === id)!;

const source = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
const webSrc = (path: string) => source(`../../${path}`);

const everything: ReleaseViewer = {
  role: 'owner',
  permissions: [...PERMISSIONS],
  enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[],
};
const noModule: ReleaseViewer = { ...everything, enabledModules: [] };
const nothing: ReleaseViewer = { role: 'staff', permissions: [], enabledModules: Object.keys(MODULE_REGISTRY) as ModuleId[] };

describe('the printed PDF dates and count sheet parts release: order, status and date', () => {
  it('is published once, at revision 1, directly below the Liquid Glass draft and above the Edit item, Receive items release, with two entries, and the registry validates', () => {
    expect(RELEASES.filter((r) => r.id === ID)).toHaveLength(1);
    expect(RELEASES[0]?.id).toBe('liquid-glass-2026-11');
    expect(RELEASES[1]?.id).toBe(ID);
    expect(RELEASES[2]?.id).toBe('size-receive-headings-link-removal-and-count-sheet-speed-2026-12');
    expect(release().status).toBe('published');
    expect(release().revision).toBe(1);
    expect(release().audience).toBeUndefined();
    expect(release().entries.map((e) => e.id)).toEqual([DATES, PARTS]);
    expect(release().entries.length).toBeLessThanOrEqual(12);
    expect(releaseRegistrySchema.safeParse(RELEASES).success).toBe(true);
  });

  it('is dated on a whole minute in the past, after the release below it, and the Liquid Glass placeholder takes the same minute', () => {
    expect(release().publishedAt).toBe(AT);
    expect(Date.parse(AT) % 60_000).toBe(0);
    expect(Date.parse(AT)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(AT)).toBeGreaterThan(Date.parse(RELEASES[2]!.publishedAt));
    // #1043, the later of the two pull requests, merged 7ea565e12 well before this minute.
    expect(RELEASES[0]!.publishedAt).toBe(AT);
  });

  it('is the newest notice for an owner, and whoever it does not reach is not offered it', () => {
    expect(buildReleaseList(RELEASES, everything, [], null).latestUnread?.id).toBe(ID);
    expect(legacyAnnouncementsFor(RELEASES, everything, {}).map((a) => a.id)).toContain(ID);
    const ids = (v: ReleaseViewer) => visibleReleases(RELEASES, v).find((r) => r.id === ID)?.entries.map((e) => e.id) ?? [];
    expect(ids(everything)).toEqual([DATES, PARTS]);
    // Without Cycle counts on, only the dates entry is told.
    expect(ids(noModule)).toEqual([DATES]);
    expect(ids(nothing)).toEqual([]);
  });
});

describe('who is told', () => {
  it('the dates entry names the permission each printing route checks', () => {
    const perms = [
      ['purchase_orders:read', 'app/api/purchase-orders/[id]/pdf/route.tsx', "can(ctx, 'purchase_orders:read')"],
      ['cycle_counts:read', 'app/api/cycle-counts/[id]/pdf/route.tsx', "can(ctx, 'cycle_counts:read') ? 'cycle_counts:read' : 'stock:adjust'"],
      ['stock:adjust', 'app/api/cycle-counts/[id]/pdf/route.tsx', "can(ctx, 'cycle_counts:read') ? 'cycle_counts:read' : 'stock:adjust'"],
      ['reports:export', 'app/api/reports/[slug]/pdf/route.tsx', "assertPermission(ctx, 'reports:export')"],
      ['reports:export', 'app/api/reports/inventory-snapshot/pdf/route.tsx', "assertPermission(ctx, 'reports:export')"],
      ['items:export', 'app/api/inventory/export/route.tsx', "can(ctx, 'items:export')"],
      ['orders:approve', 'app/api/orders/export.pdf/route.tsx', "can(ctx, 'orders:approve')"],
    ] as const;
    for (const [permission, file, check] of perms) {
      expect(PERMISSIONS).toContain(permission);
      expect(webSrc(file)).toContain(check);
    }
    expect(entry(DATES).audience).toEqual({
      anyPermission: ['purchase_orders:read', 'cycle_counts:read', 'stock:adjust', 'reports:export', 'items:export', 'orders:approve'],
    });
    expect(audienceIncludes(entry(DATES).audience, { role: 'staff', permissions: ['reports:export'], enabledModules: [] })).toBe(true);
    expect(audienceIncludes(entry(DATES).audience, nothing)).toBe(false);
  });

  it('the parts entry: whoever can open a count (read or adjust) with Cycle counts on, as the count sheet route checks', () => {
    expect(entry(PARTS).audience).toEqual({ anyPermission: ['cycle_counts:read', 'stock:adjust'], modules: ['cycle_counts'] });
    expect(webSrc('app/api/cycle-counts/[id]/pdf/route.tsx')).toContain("can(ctx, 'cycle_counts:read') ? 'cycle_counts:read' : 'stock:adjust'");
    expect(audienceIncludes(entry(PARTS).audience, noModule)).toBe(false);
  });
});

describe('the words are pinned to the code', () => {
  it('the dates: the header prints the date in the organization\'s time zone, and so do the PO "Created", the receipts and the snapshot "as of"', () => {
    const branding = webSrc('lib/pdf/branding.tsx');
    expect(branding).toContain('const dateLabel = formatDateForPdf(documentDate ?? new Date(), timeZone);');
    expect(branding).toContain('  timeZone: string;');
    const po = webSrc('lib/pdf/po.tsx');
    expect(po).toContain('subtitle={po.createdAt ? `Created ${formatDateForPdf(po.createdAt, timeZone)}` : undefined}');
    expect(po).toContain('{formatDateForPdf(r.receivedAt, timeZone)}');
    expect(po).toContain("<Text>{formatDateForPdf(po.expectedAt, 'UTC')}</Text>");
    const snapshot = webSrc('lib/pdf/inventory-snapshot.tsx');
    expect(snapshot).toContain('const generated = formatDateForPdf(asOf, timeZone);');
    expect(snapshot).toContain('`${org.name} · as of ${generated}`');
    expect(webSrc('app/api/reports/inventory-snapshot/pdf/route.tsx')).toContain('const stamp = asOf.slice(0, 10);');
    // The count sheet footer already used the organization's time zone.
    expect(webSrc('lib/pdf/cycle-count.tsx')).toContain('const madeLabel = `Made ${formatDateTimeForPdf(generatedAt, cycle.timeZone)}`;');
    for (const file of [
      'lib/pdf/po.tsx',
      'lib/pdf/cycle-count.tsx',
      'lib/pdf/inventory-snapshot.tsx',
      'lib/pdf/inventory-export-pdf.tsx',
      'lib/pdf/orders-export-pdf.tsx',
      'lib/pdf/report-table.tsx',
    ]) {
      expect(webSrc(file)).toContain('timeZone={');
    }
    for (const file of [
      'server/lib/purchase-order-pdf.tsx',
      'app/api/cycle-counts/[id]/pdf/route.tsx',
      'app/api/reports/inventory-snapshot/pdf/route.tsx',
      'app/api/inventory/export/route.tsx',
      'app/api/orders/export.pdf/route.tsx',
      'app/api/reports/[slug]/pdf/route.tsx',
    ]) {
      expect(webSrc(file)).toContain('resolveOrgTimezone(');
      expect(webSrc(file)).toContain('timezone');
    }
    const e = entry(DATES);
    expect(e.whatChanged).toContain('the "Created" date');
    expect(e.whatChanged).toContain('the "as of" date on an inventory snapshot');
    expect(e.whyItMatters).toContain('"Made" date in the footer');
    expect(e.howItAffectsYou).toContain('Settings, Organization, Timezone');
    expect(e.howItAffectsYou).toContain('"Dec 10, 2026"');
    expect(webSrc('app/(dashboard)/dashboard/settings/organization/page.tsx')).toContain('title="Timezone"');
    expect(webSrc('app/(dashboard)/dashboard/settings/organization/page.tsx')).toContain('title="Organization"');
  });

  it('the parts: a count over 1,000 lines prints in parts, the first paid print covers the others for an hour, once each, within a 40 an hour limit', () => {
    const limit = webSrc('lib/export-rate-limit.ts');
    expect(limit).toContain("const rl = await checkRateLimit(`export:${userId}`, 40, 60 * 60 * 1000, 'closed');");
    expect(limit).toContain('const COUNT_SHEET_PAID_WINDOW_MS = 60 * 60 * 1000;');
    expect(limit).toContain('if (!(parts > 1)) return;');
    expect(limit).toContain('// Each part once an hour: the same part again is charged.');
    expect(limit).toContain('if (!(part >= 1 && part <= Number(row.count))) return false;');
    const route = webSrc('app/api/cycle-counts/[id]/pdf/route.tsx');
    expect(route).toContain('countSheetPartAlreadyPaid(');
    expect(route).toContain('await noteCountSheetPrinted(ctx.userId, ctx.organizationId, id, part.part, part.parts);');
    const button = webSrc('components/cycle-counts/count-sheet-print-button.tsx');
    expect(button).toContain("const label = kind === 'count_sheet' ? 'Print count sheet' : 'Variance report PDF';");
    expect(button).toContain('if (parts <= 1) {');
    const e = entry(PARTS);
    expect(e.whatChanged).toContain('A count of more than 1,000 lines prints in numbered parts.');
    expect(e.whyItMatters).toContain('a count of 41 parts or more could not be printed in one hour');
    expect(e.howItAffectsYou).toContain('The limit is still 40 exports an hour');
  });
});

describe('the wording rules', () => {
  const banned = /\bbook(ed)? (on hand|quantity)|\bbook quantity|workspace|[\u{1F300}-\u{1FAFF}]|iPhone|phone app/u;
  it('no emoji, no "workspace", never "book" for a recorded quantity, and nothing about the phone', () => {
    const all = [release().title, release().summary, ...release().entries.flatMap((e) => [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo])].join(' ');
    expect(all).not.toMatch(banned);
    for (const e of release().entries) {
      for (const field of [e.title, e.whatChanged, e.whyItMatters, e.howItAffectsYou, e.whatToDo]) expect(field.trim().length).toBeGreaterThan(0);
    }
  });
});
