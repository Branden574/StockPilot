import * as fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Permission } from '@stockpilot/core';

/**
 * Invariant: a dashboard page that reads the item, category, location or
 * supplier data has a rule, written down here.
 *
 * The Items, Books, Categories, Locations and Suppliers pages ask the
 * permission their sidebar link asks (menu-link-page-permission.guard.test.ts),
 * and the web's routes and actions that read the same lists ask it too
 * (list-read-permission.guard.test.ts). A page that is not one of those links
 * (a rental items list, a label sheet, an edit form, a location's page) reads
 * the same data, so each one that does is held to a rule in RULES:
 *
 *   - `asks`: the list permissions the page asks itself, with
 *     `can(<context>, '<permission>')` and a turn-away (`redirect(`,
 *     `notFound(`); or
 *   - `because` and `evidence`: what the page is for and what governs it
 *     instead (a form that fills its pickers for a save, a page of another
 *     module with its own permission). Each piece of evidence is checked
 *     against the source.
 *
 * WHAT COUNTS AS A READ (comments do not count): the page names
 * InventoryService, CategoriesService, LocationsService or SuppliersService,
 * or reads `.from('<table>')` of inventory_items, categories, locations or
 * suppliers.
 *
 * WHICH FILES: every `page.tsx` under `app/(dashboard)`.
 *
 * A new page that reads one of these fails rule 1 until it asks the
 * permission or is given its reason. This reads source text; what a member
 * then sees is tested beside each page.
 */

const WEB_SRC = path.resolve(__dirname, '..');
const DASHBOARD = 'app/(dashboard)/dashboard';

type ReadFile = (srcRelative: string) => string | null;

interface Evidence {
  /** Src-relative file. */
  file: string;
  /** Text the file must still contain. */
  has: string;
}

interface Rule {
  /** The list permissions the page asks itself. */
  asks?: Permission[];
  /** What the page is for and which permission governs it instead. */
  because?: string;
  evidence?: Evidence[];
}

const TABLE_PERMISSION: Record<string, Permission> = {
  inventory_items: 'items:read',
  categories: 'categories:read',
  locations: 'locations:read',
  suppliers: 'suppliers:read',
};

const SERVICE_PERMISSION: Record<string, Permission> = {
  InventoryService: 'items:read',
  CategoriesService: 'categories:read',
  LocationsService: 'locations:read',
  SuppliersService: 'suppliers:read',
};

const page = (rel: string) => `${DASHBOARD}/${rel}/page.tsx`;
const own = (rel: string, has: string): Evidence => ({ file: page(rel), has });

/** A form that fills its pickers for a save: it asks the create permission. */
const CREATE_FORM = (rel: string): Rule => ({
  because:
    'The create form: it reads the lists its pickers offer, for a member who may create the record, and asks items:create.',
  evidence: [own(rel, "if (!can(ctx, 'items:create')) {")],
});

/**
 * An item list or item form that also reads the category, location and
 * supplier names its filters and pickers show. They come with the list and
 * are asked as the Items page asks them: items:read.
 */
const ITEM_LOOKUPS =
  'The category, location and supplier names the item lists and forms show come with the item read, under items:read, as on the Items page.';

/** Reviewed 2026-12-12. */
const RULES: Record<string, Rule> = {
  [page('inventory')]: { asks: ['items:read'], because: ITEM_LOOKUPS, evidence: [own('inventory', "if (!can(await requireOrgContext(), 'items:read')) redirect('/dashboard');")] },
  [page('books')]: { asks: ['items:read'], because: ITEM_LOOKUPS, evidence: [own('books', "if (!can(await requireOrgContext(), 'items:read')) redirect('/dashboard');")] },
  [page('categories')]: { asks: ['categories:read'] },
  [page('locations')]: { asks: ['locations:read'] },
  [page('suppliers')]: { asks: ['suppliers:read'] },
  [page('rentals/items')]: { asks: ['items:read'], because: ITEM_LOOKUPS, evidence: [own('rentals/items', "if (!can(sessionCtx, 'items:read')) redirect('/dashboard');")] },
  [page('rentals/items/[id]')]: { asks: ['items:read'] },
  [page('inventory/labels')]: { asks: ['items:read'] },
  [page('inventory/[id]/edit')]: { asks: ['items:read'], because: ITEM_LOOKUPS, evidence: [own('inventory/[id]/edit', "if (!can(ctx, 'items:read')) redirect('/dashboard');")] },
  [page('books/[id]/edit')]: { asks: ['items:read'], because: ITEM_LOOKUPS, evidence: [own('books/[id]/edit', "if (!can(ctx, 'items:read')) redirect('/dashboard');")] },
  [page('inventory/new')]: CREATE_FORM('inventory/new'),
  [page('books/new')]: CREATE_FORM('books/new'),
  [page('rentals/items/new')]: CREATE_FORM('rentals/items/new'),
  [page('admin/uom-conversions')]: {
    because: 'An admin page: the admin layout asks organization:update before any admin page.',
    evidence: [
      {
        file: `${DASHBOARD}/admin/layout.tsx`,
        has: "if (!can(ctx, 'organization:update')) redirect('/dashboard');",
      },
    ],
  },
  [page('admin/vendor-mappings')]: {
    because: 'An admin page: the admin layout asks organization:update before any admin page.',
    evidence: [
      {
        file: `${DASHBOARD}/admin/layout.tsx`,
        has: "if (!can(ctx, 'organization:update')) redirect('/dashboard');",
      },
    ],
  },
  [page('customers')]: {
    because: 'The B2B customers page: it asks customers:manage.',
    evidence: [own('customers', "if (!can(ctx, 'customers:manage')) {")],
  },
  [page('orders/[id]/print')]: {
    because:
      "An order's print page: the order read answers a member who is neither the requester nor an approver with Page not found.",
    evidence: [
      { file: 'server/services/order-requests.ts', has: "if (!isRequester && !can(this.ctx, 'orders:approve')) {" },
    ],
  },
  [page('orders/manage-items')]: {
    because:
      'The order catalog settings: the service asks its own permission and the page answers the refusal with the no-access panel; the category list only fills its filter.',
    evidence: [own('orders/manage-items', "error instanceof ServiceError && error.code === 'forbidden'")],
  },
  [page('purchase-orders')]: {
    because:
      'The purchase order list of the Purchase orders module: the list read asks purchase_orders:read; the supplier list only fills its filter.',
    evidence: [{ file: 'server/services/purchase-orders.ts', has: "assertPermission(this.ctx, 'purchase_orders:read');" }],
  },
  [page('purchase-orders/new')]: {
    because: 'The new purchase order form: it asks purchase_orders:manage and fills its pickers.',
    evidence: [own('purchase-orders/new', "if (!can(ctx, 'purchase_orders:manage')) {")],
  },
  [page('purchase-orders/[id]')]: {
    because: 'A purchase order: it asks purchase_orders:read.',
    evidence: [own('purchase-orders/[id]', "if (!can(ctx, 'purchase_orders:read')) {")],
  },
  [page('purchase-orders/[id]/edit')]: {
    because: 'The purchase order edit form: it asks purchase_orders:manage.',
    evidence: [own('purchase-orders/[id]/edit', "if (!can(ctx, 'purchase_orders:manage')) {")],
  },
  [page('purchase-orders/recurring')]: {
    because: 'The recurring purchase orders: it asks purchase_orders:read and manage.',
    evidence: [own('purchase-orders/recurring', "if (!can(ctx, 'purchase_orders:read')) {")],
  },
  [page('purchase-orders/imports/[id]')]: {
    because:
      'A purchase order import under review: the module switch is its only check in the page and the service (see the question for the reviewer in the S136 route list).',
    evidence: [{ file: 'server/services/po-imports.ts', has: "assertModuleEnabled(this.ctx, 'po_imports');" }],
  },
  [page('rentals')]: {
    because: 'The rentals list: it asks rentals:read or rentals:create.',
    evidence: [own('rentals', "if (!can(ctx, 'rentals:read') && !can(ctx, 'rentals:create')) {")],
  },
  [page('rentals/[id]')]: {
    because: 'A rental: it asks a rentals permission.',
    evidence: [own('rentals/[id]', "if (!can(ctx, 'rentals:read') && !can(ctx, 'rentals:create')")],
  },
  [page('rentals/new')]: {
    because: 'The new rental form: it asks rentals:create and fills its catalog.',
    evidence: [own('rentals/new', "if (!can(ctx, 'rentals:create')) {")],
  },
  [page('reports/item-cost-history')]: {
    because: 'A report: the reports area asks reports:read and the downloads ask reports:export.',
    evidence: [own('reports/item-cost-history', "can(orgCtx, 'reports:export')")],
  },
  [page('settings/ai')]: {
    because: 'The AI settings: it asks ai:manage.',
    evidence: [own('settings/ai', "if (!can(ctx, 'ai:manage')) {")],
  },
  [page('settings/inventory-cleanup')]: {
    because: 'The inventory cleanup settings: they ask items:delete or items:update.',
    evidence: [own('settings/inventory-cleanup', "if (!canDelete && !canUpdate) redirect('/dashboard/settings');")],
  },
  [page('settings/public-requests/[linkId]')]: {
    because: 'A public request link: it asks public_links:manage.',
    evidence: [own('settings/public-requests/[linkId]', "if (!can(ctx, 'public_links:manage')) {")],
  },
  [page('team')]: {
    because: 'The team page: it asks members:invite; the category read only names restricted categories.',
    evidence: [own('team', "if (!can(ctx, 'members:invite')) {")],
  },
  [page('warehouses/[id]')]: {
    because:
      "A warehouse: the item read is a count of the warehouse's active items, with no item row; the warehouse is read under the member's own access.",
    evidence: [own('warehouses/[id]', ".select('id', { count: 'exact', head: true })")],
  },
};

/* ───────────────────────────── the reading ───────────────────────────── */

/** The source without its comments: a comment that names a read is not the read. */
const withoutComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `can(<context>, '<permission>')`, the context being a name or one call. */
function asksPermission(code: string, permission: string): boolean {
  const context = String.raw`(?:await\s+)?[\w.]+(?:\(\s*\))?`;
  return new RegExp(
    String.raw`\bcan\(\s*${context}\s*,\s*'${escapeRegExp(permission)}'\s*,?\s*\)`,
  ).test(code);
}

/** The page turns a member away. */
const turnsAway = (code: string) => /\b(?:redirect|notFound)\(/.test(code);

/** The list permissions a page's reads stand for. */
function listReads(text: string): Permission[] {
  const code = withoutComments(text);
  const found = new Set<Permission>();
  for (const [table, permission] of Object.entries(TABLE_PERMISSION)) {
    if (code.includes(`.from('${table}')`)) found.add(permission);
  }
  for (const [service, permission] of Object.entries(SERVICE_PERMISSION)) {
    if (new RegExp(String.raw`\b${service}\b`).test(code)) found.add(permission);
  }
  return [...found].sort();
}

/** Rule 1: every page that reads a list has a rule, and the rule holds. */
function unruled(files: string[], rules: Record<string, Rule>, read: ReadFile): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const text = read(file);
    if (text === null) continue;
    const reads = listReads(text);
    if (reads.length === 0) continue;
    const rule = rules[file];
    if (!rule) {
      problems.push(
        `${file}: reads a list (${reads.join(', ')}) and has no rule. Ask the permission as the list's page does (if (!can(ctx, '...')) redirect('/dashboard')) and list it under asks, or give it a because with evidence.`,
      );
      continue;
    }
    const code = withoutComments(text);
    for (const permission of rule.asks ?? []) {
      if (!asksPermission(code, permission) || !turnsAway(code)) {
        problems.push(`${file}: its rule says it asks ${permission}, and it does not`);
      }
    }
    const unasked = reads.filter((p) => !(rule.asks ?? []).includes(p));
    if (unasked.length > 0 && !rule.because) {
      problems.push(`${file}: reads ${unasked.join(', ')} and its rule neither asks it nor says why`);
    }
  }
  return problems;
}

/** Rule 2: every rule is current. */
function staleRules(files: string[], rules: Record<string, Rule>, read: ReadFile): string[] {
  const problems: string[] = [];
  for (const [file, rule] of Object.entries(rules)) {
    const text = read(file);
    if (text === null || !files.includes(file)) {
      problems.push(`${file}: not a page this guard reads, so it leaves the list`);
      continue;
    }
    const reads = listReads(text);
    if (reads.length === 0) {
      problems.push(`${file}: reads no list any more, so it leaves the list`);
      continue;
    }
    if (rule.because === undefined) {
      if (rule.evidence) problems.push(`${file}: evidence without a because`);
      continue;
    }
    if (reads.every((p) => (rule.asks ?? []).includes(p))) {
      problems.push(`${file}: it asks every list permission it reads, so its because leaves`);
    }
    if (rule.because.trim().length < 20) problems.push(`${file}: say what it is for`);
    if (!rule.evidence || rule.evidence.length === 0) problems.push(`${file}: name the evidence`);
    for (const e of rule.evidence ?? []) {
      const evidenceText = read(e.file);
      if (evidenceText === null) problems.push(`${file}: evidence file ${e.file} is gone`);
      else if (!evidenceText.includes(e.has)) {
        problems.push(`${file}: ${e.file} no longer contains ${JSON.stringify(e.has)}`);
      }
    }
  }
  return problems;
}

/* ───────────────────────────── the real files ─────────────────────────── */

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(WEB_SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    return entry.isDirectory() ? walk(rel) : [rel];
  });
}

const realFiles = () => walk('app/(dashboard)').filter((f) => f.endsWith('/page.tsx')).sort();

const readReal: ReadFile = (rel) => {
  const abs = path.join(WEB_SRC, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
};

/* ─────────────────────────────── the guard ────────────────────────────── */

describe('a dashboard page that reads a list has its rule', () => {
  const FILES = realFiles();

  it('reads the dashboard pages (more than a handful, the list pages among them)', () => {
    expect(FILES.length).toBeGreaterThan(80);
    expect(FILES).toContain(page('inventory'));
    expect(FILES).toContain(page('rentals/items'));
    expect(FILES).toContain(page('inventory/labels'));
  });

  it('1. every page that reads a list has a rule, and the rule holds', () => {
    expect(unruled(FILES, RULES, readReal)).toEqual([]);
  });

  it('2. every rule is current', () => {
    expect(staleRules(FILES, RULES, readReal)).toEqual([]);
  });

  it('the pages that ask the list permission themselves, by name', () => {
    const asking = Object.entries(RULES).filter(([, rule]) => (rule.asks ?? []).length > 0);
    expect(asking.map(([file]) => file).sort()).toEqual(
      [
        'books',
        'books/[id]/edit',
        'categories',
        'inventory',
        'inventory/[id]/edit',
        'inventory/labels',
        'locations',
        'rentals/items',
        'rentals/items/[id]',
        'suppliers',
      ]
        .map(page)
        .sort(),
    );
  });

  // Pages that read through a component or a service the guard cannot see in
  // the page file: held by name.
  it('the item pages ask items:read, in the page itself', () => {
    for (const rel of ['inventory/[id]', 'books/[id]', 'rentals/items/[id]']) {
      const text = readReal(page(rel));
      expect(text, rel).not.toBeNull();
      const code = withoutComments(text!);
      expect(asksPermission(code, 'items:read'), rel).toBe(true);
      expect(turnsAway(code), rel).toBe(true);
    }
  });

  it("a location's page asks locations:read, in the service that reads it", () => {
    const service = readReal('server/services/verification.ts');
    expect(service).toContain("assertPermission(this.ctx, 'locations:read');");
    const route = readReal('app/api/v1/locations/[id]/verification/route.ts');
    expect(route).toContain("assertPermission(ctx, 'locations:read');");
    expect(readReal(page('locations/[id]'))).toContain('new VerificationService(ctx).location(');
  });
});

/* ────────────────────────────── self-test ─────────────────────────────── */

describe('the guard catches what it is for (planted)', () => {
  const PAGE = `${DASHBOARD}/planted/page.tsx`;
  const files =
    (map: Record<string, string>): ReadFile =>
    (rel) =>
      map[rel] ?? null;

  const ASKED = "if (!can(ctx, 'items:read')) redirect('/dashboard');";
  const TABLE_READ = "await ctx.supabase.from('inventory_items').select('id, name');";
  const SERVICE_READ = 'const rows = await new SuppliersService(ctx).list();';

  it('a new page that reads a table or a service and has no rule is reported', () => {
    expect(unruled([PAGE], {}, files({ [PAGE]: TABLE_READ }))).toEqual([
      expect.stringContaining('reads a list (items:read) and has no rule'),
    ]);
    expect(unruled([PAGE], {}, files({ [PAGE]: SERVICE_READ }))).toEqual([
      expect.stringContaining('reads a list (suppliers:read) and has no rule'),
    ]);
  });

  it('a page that reads no list needs no rule, and a read named only in a comment is no read', () => {
    const read = files({ [PAGE]: `// ${TABLE_READ}\nexport default function P() { return null; }` });
    expect(unruled([PAGE], {}, read)).toEqual([]);
  });

  it('a rule that says the page asks is held to the source', () => {
    const rules: Record<string, Rule> = { [PAGE]: { asks: ['items:read'] } };
    expect(unruled([PAGE], rules, files({ [PAGE]: `${ASKED}\n${TABLE_READ}` }))).toEqual([]);
    expect(unruled([PAGE], rules, files({ [PAGE]: TABLE_READ }))).toEqual([
      expect.stringContaining('its rule says it asks items:read'),
    ]);
    // A comment, a permission read for a button only, or a check that turns
    // nobody away does not count.
    expect(unruled([PAGE], rules, files({ [PAGE]: `// ${ASKED}\n${TABLE_READ}` }))).toHaveLength(1);
    expect(
      unruled([PAGE], rules, files({ [PAGE]: `const canSee = can(ctx, 'items:read');\n${TABLE_READ}` })),
    ).toHaveLength(1);
  });

  it('a page that reads a second list must ask it too, or say why', () => {
    const text = `${ASKED}\n${TABLE_READ}\nawait ctx.supabase.from('suppliers').select('id');`;
    expect(unruled([PAGE], { [PAGE]: { asks: ['items:read'] } }, files({ [PAGE]: text }))).toEqual([
      expect.stringContaining('reads suppliers:read and its rule neither asks it nor says why'),
    ]);
  });

  it('a rule that is no longer needed, names no page, or lost its evidence is reported', () => {
    const because = 'A form that fills its pickers for a save and asks another permission.';
    const evidence = [{ file: PAGE, has: 'select(' }];
    const read = files({ [PAGE]: `${ASKED}\n${TABLE_READ}` });
    expect(staleRules([PAGE], { [PAGE]: { asks: ['items:read'], because, evidence } }, read)).toEqual([
      expect.stringContaining('its because leaves'),
    ]);
    expect(staleRules([], { [PAGE]: { because, evidence } }, read)).toEqual([
      expect.stringContaining('leaves the list'),
    ]);
    expect(
      staleRules([PAGE], { [PAGE]: { because, evidence } }, files({ [PAGE]: 'export {};' })),
    ).toEqual([expect.stringContaining('reads no list any more')]);
    expect(
      staleRules(
        [PAGE],
        { [PAGE]: { because, evidence: [{ file: PAGE, has: 'gone text' }] } },
        files({ [PAGE]: TABLE_READ }),
      ),
    ).toEqual([expect.stringContaining('no longer contains')]);
    expect(staleRules([PAGE], { [PAGE]: { because } }, files({ [PAGE]: TABLE_READ }))).toEqual([
      expect.stringContaining('name the evidence'),
    ]);
  });
});
