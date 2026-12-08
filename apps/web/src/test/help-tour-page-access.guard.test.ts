import * as fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ALL_TOURS } from '@/app/(dashboard)/dashboard/help/page';
import { shellAccessFilter } from '@/lib/navigation/shell-access';
import * as toursModule from '@/lib/onboarding/tours';
import type { TourDefinition } from '@/lib/onboarding/types';
import { tourAccessPage, TOUR_ROUTES, WORKFLOW_GUIDES } from '@/lib/onboarding/workflows';

import { PERMISSIONS, type ModuleId, type Permission } from '@stockpilot/core';

/**
 * Invariant: Help & Learning offers a tour to exactly the members its page
 * lets in.
 *
 * A tour is listed when the member can open the tour's page
 * (`tourAccessPage` in lib/onboarding/workflows, answered by the shell's
 * `shellAccessFilter`, the rules the command search and the g / n shortcuts
 * follow). This file holds each tour to the question its page asks:
 *
 *   1. every tour defined in lib/onboarding/tours.ts is in the Help list, and
 *      every tour in the list has a page that decides who is offered it;
 *   2. every tour is listed in ASKS below with what its page asks (the
 *      permissions, the modules) and where the page asks it. A tour added
 *      tomorrow fails here until its page's rule is written down;
 *   3. the evidence is still in the source: the page, or a layout above it,
 *      still contains each quoted line;
 *   4. the filter answers as the page does: yes to a member who holds
 *      everything the page asks, and no as soon as any one of them is taken
 *      away (each permission, each module, and all of an any-of group);
 *   5. a workflow step that starts a tour (`?tour=<id>`) leads to that tour's
 *      own page, so the one rule covers it.
 *
 * This reads source text. What a member then sees is tested beside the page
 * (app/(dashboard)/dashboard/help/page.test.tsx).
 */

const WEB_SRC = path.resolve(__dirname, '..');
const D = 'app/(dashboard)/dashboard';

interface Evidence {
  /** Src-relative file. */
  file: string;
  /** Text the file must still contain. */
  has: string;
}

interface PageAsks {
  /** The page that decides who is offered the tour. */
  page: string;
  /** Every one of these permissions. */
  permissions?: Permission[];
  /** And at least one of these. */
  anyOf?: Permission[];
  /** Every one of these modules switched on. */
  modules?: ModuleId[];
  /** Where the page asks each of them. Empty: the page asks nothing. */
  evidence: Evidence[];
}

/** What each tour's page asks of the member who opens it. Read 2026-12-07. */
const ASKS: Record<string, PageAsks> = {
  dashboard: { page: '/dashboard', evidence: [] },
  'items-page': {
    page: '/dashboard/inventory',
    permissions: ['items:read'],
    evidence: [
      {
        file: `${D}/inventory/page.tsx`,
        has: "if (!can(await requireOrgContext(), 'items:read')) redirect('/dashboard');",
      },
    ],
  },
  'new-item-form': {
    page: '/dashboard/inventory/new',
    permissions: ['items:create'],
    evidence: [{ file: `${D}/inventory/new/page.tsx`, has: "if (!can(ctx, 'items:create')) {" }],
  },
  // No page of its own to start from (a record page): offered to whoever can
  // open an item, which asks what the list asks.
  'item-detail': {
    page: '/dashboard/inventory',
    permissions: ['items:read'],
    evidence: [
      {
        file: `${D}/inventory/[id]/page.tsx`,
        has: "if (!can(await requireOrgContext(), 'items:read')) redirect('/dashboard');",
      },
    ],
  },
  'staging-page': {
    page: '/dashboard/inventory/staging',
    permissions: ['items:read'],
    evidence: [
      {
        file: `${D}/inventory/staging/page.tsx`,
        has: "if (!can(sessionCtx, 'items:read')) notFound();",
      },
    ],
  },
  'orders-page': {
    page: '/dashboard/orders',
    modules: ['orders'],
    evidence: [
      { file: `${D}/orders/page.tsx`, has: "checkModuleAccess('orders')" },
      {
        file: `${D}/orders/page.tsx`,
        has: '<ModuleUnavailable moduleId="orders" access={moduleAccess} />',
      },
    ],
  },
  'order-create': {
    page: '/dashboard/orders/new',
    permissions: ['orders:request'],
    modules: ['orders'],
    evidence: [
      { file: `${D}/orders/new/page.tsx`, has: "if (!can(ctx, 'orders:request')) {" },
      { file: `${D}/orders/new/page.tsx`, has: "await checkModuleAccess('orders')" },
    ],
  },
  // A record page: offered to whoever can open an order, which asks for the
  // module as the list does.
  'order-detail': {
    page: '/dashboard/orders',
    modules: ['orders'],
    evidence: [
      { file: `${D}/orders/[id]/page.tsx`, has: "await checkModuleAccess('orders')" },
      {
        file: `${D}/orders/[id]/page.tsx`,
        has: '<ModuleUnavailable moduleId="orders" access={moduleAccess} />',
      },
    ],
  },
  'po-imports': {
    page: '/dashboard/purchase-orders/imports',
    permissions: ['purchase_orders:read', 'purchase_orders:manage'],
    modules: ['po_imports'],
    evidence: [
      { file: `${D}/purchase-orders/layout.tsx`, has: "if (!can(ctx, 'purchase_orders:read')) {" },
      {
        file: `${D}/purchase-orders/imports/layout.tsx`,
        has: "if (!can(ctx, 'purchase_orders:manage')) {",
      },
      {
        file: `${D}/purchase-orders/imports/page.tsx`,
        has: "await checkModuleAccess('po_imports')",
      },
    ],
  },
  'settings-hub': { page: '/dashboard/settings', evidence: [] },
  'nav-settings': {
    page: '/dashboard/settings/navigation',
    permissions: ['organization:update'],
    evidence: [
      { file: `${D}/settings/navigation/page.tsx`, has: "if (!can(ctx, 'organization:update')) {" },
    ],
  },
  reports: {
    page: '/dashboard/reports',
    permissions: ['reports:read'],
    evidence: [
      { file: `${D}/reports/page.tsx`, has: "if (!can(ctx, 'reports:read')) {" },
      { file: `${D}/reports/layout.tsx`, has: "if (!can(ctx, 'reports:read')) {" },
    ],
  },
  'ai-assistant': {
    page: '/dashboard/ai',
    permissions: ['items:update'],
    modules: ['ai'],
    evidence: [
      { file: `${D}/ai/page.tsx`, has: "await checkModuleAccess('ai')" },
      { file: `${D}/ai/page.tsx`, has: "if (!can(ctx, 'items:update')) {" },
    ],
  },
  'maintenance-requests': {
    page: '/dashboard/maintenance',
    anyOf: [
      'maintenance_requests:submit',
      'maintenance_requests:read_all',
      'maintenance_requests:manage',
    ],
    modules: ['maintenance_requests'],
    evidence: [
      { file: `${D}/maintenance/page.tsx`, has: "await checkModuleAccess('maintenance_requests')" },
      {
        file: `${D}/maintenance/page.tsx`,
        has: "const canSubmit = can(ctx, 'maintenance_requests:submit');",
      },
      {
        file: `${D}/maintenance/page.tsx`,
        has: "can(ctx, 'maintenance_requests:read_all') || can(ctx, 'maintenance_requests:manage')",
      },
    ],
  },
};

/* ───────────────────────────── the reading ───────────────────────────── */

type ReadFile = (srcRelative: string) => string | null;

const readSource: ReadFile = (file) => {
  const full = path.join(WEB_SRC, file);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
};

const isTour = (v: unknown): v is TourDefinition =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as TourDefinition).id === 'string' &&
  Array.isArray((v as TourDefinition).steps);

const DEFINED_TOURS = Object.values(toursModule).filter(isTour);

/** Is the tour's page open to a member with these permissions and modules? */
function offered(tourId: string, permissions: Permission[], modules: ModuleId[]): boolean {
  const page = tourAccessPage(tourId);
  if (!page) return false;
  // 'viewer' is only a name here: the permissions given decide.
  return shellAccessFilter({ role: 'viewer', permissions, enabledModules: modules })(page);
}

/** Every way the filter disagrees with what the page asks. */
function disagreements(
  tourId: string,
  asks: PageAsks,
  isOffered: typeof offered = offered,
): string[] {
  const out: string[] = [];
  const all = asks.permissions ?? [];
  const anyOf = asks.anyOf ?? [];
  const modules = asks.modules ?? [];
  const one = anyOf.slice(0, 1);

  if (!isOffered(tourId, [...all, ...one], modules)) {
    out.push('not offered to a member who holds everything the page asks');
  }
  for (const p of all) {
    const rest = all.filter((x) => x !== p);
    if (isOffered(tourId, [...rest, ...one], modules)) out.push(`offered without ${p}`);
  }
  for (const p of anyOf) {
    if (!isOffered(tourId, [...all, p], modules)) out.push(`not offered with ${p} alone`);
  }
  if (anyOf.length > 0 && isOffered(tourId, all, modules)) {
    out.push(`offered with none of ${anyOf.join(', ')}`);
  }
  for (const m of modules) {
    const rest = modules.filter((x) => x !== m);
    if (isOffered(tourId, [...all, ...one], rest)) out.push(`offered with the ${m} module off`);
  }
  return out;
}

function missingEvidence(asks: PageAsks, read: ReadFile = readSource): string[] {
  return asks.evidence
    .filter((e) => !(read(e.file) ?? '').includes(e.has))
    .map((e) => `${e.file} no longer contains: ${e.has}`);
}

/* ───────────────────────────── the guard ───────────────────────────── */

describe('a Help tour is offered to exactly the members its page lets in', () => {
  it('every tour that is defined is in the Help list', () => {
    const listed = new Set(ALL_TOURS.map((t) => t.id));
    expect(DEFINED_TOURS.length).toBeGreaterThan(0);
    expect(DEFINED_TOURS.map((t) => t.id).filter((id) => !listed.has(id))).toEqual([]);
  });

  it('every tour in the list has its rule written down here, and nothing else does', () => {
    expect(Object.keys(ASKS).sort()).toEqual(ALL_TOURS.map((t) => t.id).sort());
  });

  it.each(ALL_TOURS.map((t) => t.id))('%s: is decided by the page named here', (id) => {
    const asks = ASKS[id];
    expect(asks, `${id} has no entry in ASKS`).toBeDefined();
    expect(tourAccessPage(id)).toBe(asks!.page);
    // A tour with a Start link is decided by the page the link opens.
    if (TOUR_ROUTES[id]) expect(asks!.page).toBe(TOUR_ROUTES[id]);
  });

  it.each(Object.entries(ASKS))('%s: the page still asks what is written here', (_id, asks) => {
    expect(missingEvidence(asks)).toEqual([]);
    // Every permission and module named is one the evidence quotes.
    const quoted = asks.evidence.map((e) => e.has).join('\n');
    for (const p of [...(asks.permissions ?? []), ...(asks.anyOf ?? [])]) {
      expect(quoted, `${p} is not in the evidence`).toContain(`'${p}'`);
    }
    for (const m of asks.modules ?? []) {
      expect(quoted, `${m} is not in the evidence`).toMatch(
        new RegExp(`checkModuleAccess\\('${m}'\\)`),
      );
    }
  });

  it.each(Object.entries(ASKS))('%s: the filter answers as the page does', (id, asks) => {
    expect(disagreements(id, asks)).toEqual([]);
  });

  it.each(Object.entries(ASKS).filter(([, asks]) => asks.permissions || asks.anyOf))(
    '%s: every other permission together does not offer it',
    (id, asks) => {
      const named = new Set<string>([...(asks.permissions ?? []), ...(asks.anyOf ?? [])]);
      const others = PERMISSIONS.filter((p) => !named.has(p));
      expect(offered(id, others, asks.modules ?? [])).toBe(false);
    },
  );

  it('a workflow step that starts a tour opens that tour’s own page', () => {
    const steps = WORKFLOW_GUIDES.flatMap((g) => g.steps).filter((s) => s.href?.includes('tour='));
    expect(steps.length).toBeGreaterThan(0);
    for (const s of steps) {
      const url = new URL(s.href!, 'https://app.invalid');
      const id = url.searchParams.get('tour')!;
      expect(TOUR_ROUTES[id], s.href).toBe(url.pathname);
    }
  });
});

/* ─────────────────────── the guard's own checks ─────────────────────── */

describe('the guard itself', () => {
  const asks: PageAsks = {
    page: '/dashboard/sample',
    permissions: ['items:read'],
    anyOf: ['reports:read', 'reports:export'],
    modules: ['orders'],
    evidence: [{ file: 'sample/page.tsx', has: "can(ctx, 'items:read')" }],
  };
  /** A filter that asks exactly what `asks` says. */
  const exact = (_id: string, permissions: Permission[], modules: ModuleId[]) =>
    permissions.includes('items:read') &&
    (permissions.includes('reports:read') || permissions.includes('reports:export')) &&
    modules.includes('orders');

  it('accepts a filter that asks what the page asks', () => {
    expect(disagreements('sample', asks, exact)).toEqual([]);
  });

  it('reports a filter that lets everyone in', () => {
    expect(disagreements('sample', asks, () => true)).toEqual([
      'offered without items:read',
      'offered with none of reports:read, reports:export',
      'offered with the orders module off',
    ]);
  });

  it('reports a filter that lets nobody in', () => {
    expect(disagreements('sample', asks, () => false)).toContain(
      'not offered to a member who holds everything the page asks',
    );
  });

  it('reports a filter that forgets the module', () => {
    expect(
      disagreements('sample', asks, (id, permissions) => exact(id, permissions, ['orders'])),
    ).toEqual(['offered with the orders module off']);
  });

  it('reports a filter that takes only the first of an any-of group', () => {
    expect(
      disagreements(
        'sample',
        asks,
        (_id, permissions, modules) =>
          permissions.includes('items:read') &&
          permissions.includes('reports:read') &&
          modules.includes('orders'),
      ),
    ).toEqual(['not offered with reports:export alone']);
  });

  it('reports evidence that left the source', () => {
    expect(missingEvidence(asks, () => "if (!can(ctx, 'items:read')) redirect('/x');")).toEqual([]);
    expect(missingEvidence(asks, () => 'nothing')).toEqual([
      "sample/page.tsx no longer contains: can(ctx, 'items:read')",
    ]);
    expect(missingEvidence(asks, () => null)).toHaveLength(1);
  });
});
