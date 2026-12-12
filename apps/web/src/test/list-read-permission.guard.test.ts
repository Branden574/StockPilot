import * as fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Permission } from '@stockpilot/core';

/**
 * Invariant: a route or a server action that reads the item, category,
 * location or supplier list has a rule, written down here.
 *
 * The Items, Books, Categories, Locations and Suppliers pages ask the
 * permission their sidebar link asks (menu-link-page-permission.guard.test.ts).
 * The web's own API routes and server actions read the same lists, so each
 * one that does is held to a rule in RULES:
 *
 *   - `asks`: the list permissions the file asks itself, with
 *     `can(<context>, '<permission>')` and a `forbidden` answer; or
 *   - `groups`: for an answer made of several groups, the list permissions
 *     its groups ask, each with `can(<context>, '<permission>')`: a member
 *     without one gets that group empty (`evidence` names the lines); or
 *   - `because` and `evidence`: what the file is for and what it asks
 *     instead (a picker shared by several modules, a document with its own
 *     permission). Each piece of evidence is checked against the source.
 *
 * WHAT COUNTS AS A LIST READ (comments do not count):
 *   - in a route: `.from('<table>')` for inventory_items, categories,
 *     locations or suppliers;
 *   - in a route or an action: the file names InventoryService,
 *     CategoriesService, LocationsService or SuppliersService and calls a
 *     list method (list, listPage, searchForPicker, lineLabelsByIds, byIds).
 *     An action's own `.from(...)` is not counted: the save actions read a
 *     row of these tables before they write it.
 *
 * WHICH FILES: `app/api/**` route files outside `cron`, `public` and
 * `webhooks` (the phone's `v1` routes are read too); and `server/actions/*.ts`.
 *
 * A new route or action that reads one of the lists fails rule 1 until it is
 * given its rule. This reads source text; what a member then gets is tested
 * beside each route and action.
 */

const WEB_SRC = path.resolve(__dirname, '..');

type ReadFile = (srcRelative: string) => string | null;

interface Evidence {
  /** Src-relative file. */
  file: string;
  /** Text the file must still contain. */
  has: string;
}

interface Rule {
  /** The list permissions the file asks itself. */
  asks?: Permission[];
  /** The list permissions the groups of its answer ask, one group each. */
  groups?: Permission[];
  /** What the file is for and which permission governs it. */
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

const LIST_METHOD = /\.(?:list|listPage|searchForPicker|lineLabelsByIds|byIds)\(/;

/** Reviewed 2026-12-07. */
const RULES: Record<string, Rule> = {
  'app/api/inventory/by-warehouse/route.ts': { asks: ['items:read'] },
  'app/api/search/route.ts': {
    groups: ['items:read', 'suppliers:read'],
    evidence: [
      {
        file: 'app/api/search/route.ts',
        has: 'noWarehouses || !mayReadItems ? none : buildItemsQuery(),',
      },
      { file: 'app/api/search/route.ts', has: 'mayReadSuppliers ? buildSuppliersQuery() : none,' },
    ],
  },
  'app/api/items/search/route.ts': {
    because:
      'The item search shared by the Items, Books and Rentals tables and the item pickers of Cycle Counts, Purchase Orders, Kits and Orders.',
    evidence: [
      { file: 'components/inventory/inventory-table.tsx', has: "'/api/items/search'" },
      { file: 'components/cycle-counts/count-item-picker.tsx', has: '/api/items/search?' },
      { file: 'components/po/po-form.tsx', has: '/api/items/search?' },
      { file: 'components/bundles/bundle-component-picker.tsx', has: '/api/items/search?' },
      { file: 'components/orders/add-items-dialog.tsx', has: '/api/items/search?' },
    ],
  },
  'app/api/items/[id]/image-master/route.ts': {
    because:
      "One item's photo for the row preview of the Items, Books and Rentals tables. The route reads the item on the member's own client first.",
    evidence: [
      { file: 'components/inventory/inventory-table.tsx', has: '/image-master`' },
      { file: 'app/api/items/[id]/image-master/route.ts', has: ".eq('id', id)" },
    ],
  },
  'app/api/cycle-counts/[id]/pdf/route.tsx': {
    because:
      "A count's sheet: it asks the count's own permission and names the items on the count. The phone reaches the same handler through /api/v1/cycle-counts/[id]/pdf, which re-exports this GET (F14).",
    evidence: [
      {
        file: 'app/api/cycle-counts/[id]/pdf/route.tsx',
        has: "can(ctx, 'cycle_counts:read') ? 'cycle_counts:read' : 'stock:adjust'",
      },
      {
        file: 'app/api/v1/cycle-counts/[id]/pdf/route.tsx',
        has: "export { GET } from '../../../../cycle-counts/[id]/pdf/route';",
      },
    ],
  },
  'app/api/orders/catalog-thumbnails/route.ts': {
    because: "Photos for the New rental page's catalog: it asks that page's own permission.",
    evidence: [
      { file: 'app/api/orders/catalog-thumbnails/route.ts', has: "if (!can(ctx, 'rentals:create')) {" },
    ],
  },
  'app/api/purchase-orders/export.csv/route.ts': {
    because:
      'The purchase order export: it asks purchase_orders:read and names the supplier of each exported order.',
    evidence: [
      {
        file: 'app/api/purchase-orders/export.csv/route.ts',
        has: "if (!can(ctx, 'purchase_orders:read')) {",
      },
    ],
  },
  'app/api/reports/[slug]/pdf/route.tsx': {
    because: "A report's PDF: it asks reports:export and names the items of the report.",
    evidence: [
      {
        file: 'app/api/reports/[slug]/pdf/route.tsx',
        has: "assertPermission(ctx, 'reports:export');",
      },
    ],
  },
  'app/api/v1/books/isbn-lookup/route.ts': { asks: ['items:read'] },
  'app/api/v1/items/[id]/transfer/route.ts': {
    because:
      'A stock transfer: it asks stock:transfer, and reads the destination location it moves the stock to.',
    evidence: [
      { file: 'app/api/v1/items/[id]/transfer/route.ts', has: "assertPermission(ctx, 'stock:transfer');" },
    ],
  },
  'app/api/v1/items/lookup/route.ts': {
    because:
      "The phone's scan lookup (exact barcode or SKU), shared by the scanners of counting, receiving, picking, transfers and orders; a question for the reviewer whether it asks items:read.",
    evidence: [
      { file: 'app/api/v1/items/lookup/route.ts', has: '.or(`barcode.eq.${safe},sku.eq.${safe}`);' },
    ],
  },
  'app/api/v1/items/upc-lookup/route.ts': {
    because: 'The new-item form\'s product code lookup: it asks items:create.',
    evidence: [{ file: 'app/api/v1/items/upc-lookup/route.ts', has: "assertPermission(ctx, 'items:create');" }],
  },
  'app/api/v1/mobile/snapshot/route.ts': {
    because:
      "The phone's whole-device sync: its parts follow the modules the phone shows (counts, kits, purchase orders); the item part is a question for the reviewer.",
    evidence: [{ file: 'app/api/v1/mobile/snapshot/route.ts', has: 'const itemsP = seesNoWarehouse' }],
  },
  'app/api/v1/po/[id]/receive-line/route.ts': {
    because: 'Scan to receive: it asks the receipt permission (assertCanPostReceipt) and reads the receiving location.',
    evidence: [
      { file: 'app/api/v1/po/[id]/receive-line/route.ts', has: 'assertCanPostReceipt(ctx);' },
    ],
  },
  'app/api/v1/public/order-requests/route.ts': {
    because:
      "The public request form's submit: an anonymous requester, authenticated by the organization's public request token, never a member.",
    evidence: [
      { file: 'app/api/v1/public/order-requests/route.ts', has: 'public_request_token' },
    ],
  },
  'server/actions/books-lookup.ts': { asks: ['items:read'] },
  'server/actions/activity.ts': {
    asks: ['items:read'],
    because:
      "An item's older activity, asked as the item's page asks. The location list only names the locations that activity mentions.",
    evidence: [{ file: 'server/actions/activity.ts', has: 'referencedLocationIds.has(l.id as string)' }],
  },
  'server/actions/labels.ts': { asks: ['items:read'] },
  'server/actions/purchase-orders.ts': {
    because:
      "A save: it finds the warehouse's site as the purchase order's destination and asks the purchase order permissions.",
    evidence: [
      { file: 'server/actions/purchase-orders.ts', has: "assertPermission(ctx, 'purchase_orders:read');" },
      { file: 'server/actions/purchase-orders.ts', has: 'locationsSvc.list({ sitesOnly: true })' },
    ],
  },
};

/**
 * The reads an item's page and the Books page make through an action: each
 * asks items:read as the page does, whether or not the rule above sees it as
 * a list read.
 */
const PAGE_READ_ACTIONS: string[] = [
  'server/actions/books-lookup.ts',
  'server/actions/labels.ts',
  'server/actions/serials.ts',
  'server/actions/activity.ts',
];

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

/** The file answers a member it refuses. */
const answersForbidden = (code: string) => /'forbidden'|permissionRefusedResult\(/.test(code);

const isRoute = (file: string) => file.startsWith('app/api/');

/** The list permissions a file's reads stand for, by the rule in the header. */
function listReads(file: string, text: string): Permission[] {
  const code = withoutComments(text);
  const found = new Set<Permission>();
  if (isRoute(file)) {
    for (const [table, permission] of Object.entries(TABLE_PERMISSION)) {
      if (code.includes(`.from('${table}')`)) found.add(permission);
    }
  }
  if (LIST_METHOD.test(code)) {
    for (const [service, permission] of Object.entries(SERVICE_PERMISSION)) {
      if (new RegExp(String.raw`\b${service}\b`).test(code)) found.add(permission);
    }
  }
  return [...found].sort();
}

const asked = (rule: Rule): Permission[] => [...(rule.asks ?? []), ...(rule.groups ?? [])];

/** Rule 1: every file that reads a list has a rule, and the rule holds. */
function unruled(files: string[], rules: Record<string, Rule>, read: ReadFile): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const text = read(file);
    if (text === null) continue;
    const reads = listReads(file, text);
    if (reads.length === 0) continue;
    const rule = rules[file];
    if (!rule) {
      problems.push(
        `${file}: reads a list (${reads.join(', ')}) and has no rule. Ask the permission as the list's page does (if (!can(ctx, '...')) with a forbidden answer) and list it under asks, or give it a because with evidence.`,
      );
      continue;
    }
    const code = withoutComments(text);
    for (const permission of rule.asks ?? []) {
      if (!asksPermission(code, permission) || !answersForbidden(code)) {
        problems.push(`${file}: its rule says it asks ${permission}, and it does not`);
      }
    }
    for (const permission of rule.groups ?? []) {
      if (!asksPermission(code, permission)) {
        problems.push(`${file}: its rule says a group asks ${permission}, and none does`);
      }
    }
    const unasked = reads.filter((p) => !asked(rule).includes(p));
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
      problems.push(`${file}: not a route or action this guard reads, so it leaves the list`);
      continue;
    }
    const reads = listReads(file, text);
    if (reads.length === 0) {
      problems.push(`${file}: reads no list any more, so it leaves the list`);
      continue;
    }
    const explained = rule.because !== undefined || (rule.groups ?? []).length > 0;
    if (!explained) {
      if (rule.evidence) problems.push(`${file}: evidence without a because`);
      continue;
    }
    if (rule.because !== undefined) {
      if (reads.every((p) => asked(rule).includes(p))) {
        problems.push(`${file}: it asks every list permission it reads, so its because leaves`);
      }
      if (rule.because.trim().length < 20) problems.push(`${file}: say what it is for`);
    }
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

const OTHER_RULES = ['cron', 'public', 'webhooks'];

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(WEB_SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    return entry.isDirectory() ? walk(rel) : [rel];
  });
}

function realFiles(): string[] {
  const routes = walk('app/api').filter(
    (f) =>
      /\/route\.tsx?$/.test(f) && !OTHER_RULES.some((dir) => f.startsWith(`app/api/${dir}/`)),
  );
  const actions = fs
    .readdirSync(path.join(WEB_SRC, 'server/actions'))
    .filter((name) => name.endsWith('.ts') && !name.includes('.test.'))
    .map((name) => `server/actions/${name}`);
  return [...routes, ...actions].sort();
}

const readReal: ReadFile = (rel) => {
  const abs = path.join(WEB_SRC, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
};

/* ─────────────────────────────── the guard ────────────────────────────── */

describe('a route or action that reads a list has its rule', () => {
  const FILES = realFiles();

  it('reads the routes and the actions (more than a handful of each)', () => {
    expect(FILES.filter(isRoute).length).toBeGreaterThan(30);
    expect(FILES.filter((f) => !isRoute(f)).length).toBeGreaterThan(80);
    expect(FILES).toContain('app/api/inventory/by-warehouse/route.ts');
    expect(FILES).toContain('server/actions/books-lookup.ts');
    // The phone's routes are read too.
    expect(FILES).toContain('app/api/v1/books/isbn-lookup/route.ts');
    expect(FILES.some((f) => f.startsWith('app/api/v1/'))).toBe(true);
  });

  it('1. every route and action that reads a list has a rule, and the rule holds', () => {
    expect(unruled(FILES, RULES, readReal)).toEqual([]);
  });

  it('2. every rule is current', () => {
    expect(staleRules(FILES, RULES, readReal)).toEqual([]);
  });

  it('the routes and actions that ask the list permission ask it themselves', () => {
    const asking = Object.entries(RULES).filter(([, rule]) => asked(rule).length > 0);
    expect(asking.map(([file]) => file).sort()).toEqual([
      'app/api/inventory/by-warehouse/route.ts',
      'app/api/search/route.ts',
      'app/api/v1/books/isbn-lookup/route.ts',
      'server/actions/activity.ts',
      'server/actions/books-lookup.ts',
      'server/actions/labels.ts',
    ]);
  });

  it("the reads of an item's page and the Books page ask items:read", () => {
    for (const file of PAGE_READ_ACTIONS) {
      const text = readReal(file);
      expect(text, file).not.toBeNull();
      const code = withoutComments(text!);
      expect(asksPermission(code, 'items:read'), file).toBe(true);
      expect(answersForbidden(code), file).toBe(true);
    }
  });
});

/* ────────────────────────────── self-test ─────────────────────────────── */

describe('the guard catches what it is for (planted)', () => {
  const ROUTE = 'app/api/planted/route.ts';
  const ACTION = 'server/actions/planted.ts';
  const files =
    (map: Record<string, string>): ReadFile =>
    (rel) =>
      map[rel] ?? null;

  const ASKED = "if (!can(ctx, 'items:read')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });";
  const TABLE_READ = "await ctx.supabase.from('inventory_items').select('id, name');";
  const SERVICE_READ = 'const rows = await new SuppliersService(ctx).list();';

  it('a new route that reads a table and has no rule is reported', () => {
    expect(unruled([ROUTE], {}, files({ [ROUTE]: TABLE_READ }))).toEqual([
      expect.stringContaining('reads a list (items:read) and has no rule'),
    ]);
  });

  it('a new action that reads a list through its service and has no rule is reported', () => {
    expect(unruled([ACTION], {}, files({ [ACTION]: SERVICE_READ }))).toEqual([
      expect.stringContaining('reads a list (suppliers:read) and has no rule'),
    ]);
  });

  it('a file that reads no list needs no rule, and a read named only in a comment is no read', () => {
    const read = files({
      [ROUTE]: `// ${TABLE_READ}\nexport async function GET() { return null; }`,
      [ACTION]: "await ctx.supabase.from('inventory_items').update({ name }).eq('id', id);",
    });
    expect(unruled([ROUTE, ACTION], {}, read)).toEqual([]);
  });

  it('a rule that says the file asks is held to the source', () => {
    const rules: Record<string, Rule> = { [ROUTE]: { asks: ['items:read'] } };
    expect(unruled([ROUTE], rules, files({ [ROUTE]: `${ASKED}\n${TABLE_READ}` }))).toEqual([]);
    expect(unruled([ROUTE], rules, files({ [ROUTE]: TABLE_READ }))).toEqual([
      expect.stringContaining('its rule says it asks items:read'),
    ]);
    expect(
      unruled([ROUTE], rules, files({ [ROUTE]: `// ${ASKED}\n${TABLE_READ}` })),
    ).toHaveLength(1);
    expect(
      unruled(
        [ROUTE],
        rules,
        files({ [ROUTE]: `const canSee = can(ctx, 'items:read');\n${TABLE_READ}` }),
      ),
    ).toHaveLength(1);
  });

  it('an answer made of groups: each group named in the rule is held to the source', () => {
    const text = `const mayReadItems = can(ctx, 'items:read');\n${TABLE_READ}`;
    const evidence = [{ file: ROUTE, has: 'mayReadItems' }];
    expect(
      unruled([ROUTE], { [ROUTE]: { groups: ['items:read'], evidence } }, files({ [ROUTE]: text })),
    ).toEqual([]);
    expect(
      unruled(
        [ROUTE],
        { [ROUTE]: { groups: ['items:read'], evidence } },
        files({ [ROUTE]: TABLE_READ }),
      ),
    ).toEqual([expect.stringContaining('its rule says a group asks items:read')]);
    expect(
      staleRules([ROUTE], { [ROUTE]: { groups: ['items:read'] } }, files({ [ROUTE]: text })),
    ).toEqual([expect.stringContaining('name the evidence')]);
  });

  it('a file that reads a second list must ask it too, or say why', () => {
    const text = `${ASKED}\n${TABLE_READ}\nawait ctx.supabase.from('suppliers').select('id');`;
    expect(unruled([ROUTE], { [ROUTE]: { asks: ['items:read'] } }, files({ [ROUTE]: text }))).toEqual(
      [expect.stringContaining('reads suppliers:read and its rule neither asks it nor says why')],
    );
  });

  it('a rule that is no longer needed, names no file, or lost its evidence is reported', () => {
    const because = 'A picker shared by several modules, each with its own permission.';
    const evidence = [{ file: ROUTE, has: 'select(' }];
    const read = files({ [ROUTE]: `${ASKED}\n${TABLE_READ}` });
    expect(staleRules([ROUTE], { [ROUTE]: { asks: ['items:read'], because, evidence } }, read)).toEqual([
      expect.stringContaining('its because leaves'),
    ]);
    expect(staleRules([], { [ROUTE]: { because, evidence } }, read)).toEqual([
      expect.stringContaining('leaves the list'),
    ]);
    expect(
      staleRules([ROUTE], { [ROUTE]: { because, evidence } }, files({ [ROUTE]: 'export {};' })),
    ).toEqual([expect.stringContaining('reads no list any more')]);
    expect(
      staleRules(
        [ROUTE],
        { [ROUTE]: { because, evidence: [{ file: ROUTE, has: 'gone text' }] } },
        files({ [ROUTE]: TABLE_READ }),
      ),
    ).toEqual([expect.stringContaining('no longer contains')]);
    expect(staleRules([ROUTE], { [ROUTE]: { because } }, files({ [ROUTE]: TABLE_READ }))).toEqual([
      expect.stringContaining('name the evidence'),
    ]);
  });
});
