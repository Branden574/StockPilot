import * as fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { MODULE_REGISTRY, type Permission } from '@stockpilot/core';

/**
 * Invariant: a page asks the permission its sidebar link asks.
 *
 * The sidebar shows a link only to a member who holds the link's `requires`
 * permission, or one of its `requiresAnyOf` (core modules/resolve.ts). The
 * page behind the link is opened by its address too, so the page asks the
 * same question itself and sends a member without the permission away.
 *
 * The links are read from the sidebar's own table (core MODULE_REGISTRY, the
 * `web_sidebar` placements), so a link added tomorrow is held to this the day
 * it is added. For each link that names a permission:
 *
 *   1. its page exists: `app/(dashboard)<href>/page.tsx`;
 *   2. the page, or a layout above it inside the dashboard, asks every
 *      permission the link names: a `can(<context>, '<permission>')` call in a
 *      file that also turns a member away (`redirect(`, `notFound(`, or an
 *      access panel in a layout, which never redirects). Comments do not
 *      count. A page may accept more than its link does (a manage permission
 *      beside the read one); it may not ask less;
 *   3. or the link is listed in EXCEPTIONS, by its address, with what answers
 *      for the page instead. Each entry's evidence is checked against the
 *      source, and an entry whose page meets rule 2 leaves the list.
 *
 * This reads source text. What a member then sees is tested per page (the
 * page tests beside each page.tsx).
 */

const WEB_SRC = path.resolve(__dirname, '..');
const DASHBOARD_APP = 'app/(dashboard)';

interface MenuLink {
  label: string;
  href: string;
  permissions: Permission[];
}

interface Evidence {
  /** Src-relative file. */
  file: string;
  /** Text the file must still contain. */
  has: string;
}

interface Exception {
  reason: string;
  evidence: Evidence[];
}

type ReadFile = (srcRelative: string) => string | null;

/**
 * Links whose page does not ask the link's permission itself, by address,
 * with what answers instead. Reviewed 2026-12-07.
 */
const EXCEPTIONS: Record<string, Exception> = {
  '/dashboard/orders': {
    reason:
      'orders:request is the permission to place an order, not to read one, and there is no orders read permission. The page lists a member their own requests (every request for a member who approves); placing one asks orders:request on the Place an Order page.',
    evidence: [
      {
        file: 'app/(dashboard)/dashboard/orders/new/page.tsx',
        has: "if (!can(ctx, 'orders:request')) {",
      },
      {
        file: 'app/(dashboard)/dashboard/orders/page.tsx',
        has: "can(ctx, 'orders:approve')",
      },
    ],
  },
  '/dashboard/exceptions': {
    reason:
      'The list the page reads asks items:read in the service (ExceptionOccurrencesService.list), and the page answers that refusal with Page not found.',
    evidence: [
      {
        file: 'server/services/exception-occurrences.ts',
        has: "assertPermission(this.ctx, 'items:read');",
      },
      {
        file: 'app/(dashboard)/dashboard/exceptions/page.tsx',
        has: "e.code === 'forbidden') notFound();",
      },
    ],
  },
  '/dashboard/planning': {
    reason:
      'The suggestions the page reads ask purchase_orders:manage in the service (PlanningService.getReorderSuggestions).',
    evidence: [
      {
        file: 'server/services/planning.ts',
        has: "assertPermission(this.ctx, 'purchase_orders:manage');",
      },
      {
        file: 'app/(dashboard)/dashboard/planning/page.tsx',
        has: 'svc.getReorderSuggestions()',
      },
    ],
  },
  '/dashboard/procedures': {
    reason:
      'Procedures are read by every member of the organization, as the page says; writing one asks categories:manage. The link permission decides who is shown the link.',
    evidence: [
      {
        file: 'app/(dashboard)/dashboard/procedures/page.tsx',
        has: 'Procedures is a read-everywhere surface',
      },
    ],
  },
};

/* ───────────────────────────── the reading ───────────────────────────── */

/** Every sidebar link that names a permission, from the sidebar's own table. */
function menuLinks(registry: typeof MODULE_REGISTRY = MODULE_REGISTRY): MenuLink[] {
  const links: MenuLink[] = [];
  for (const def of Object.values(registry)) {
    for (const p of def.placements) {
      if (p.surface !== 'web_sidebar') continue;
      const permissions = [...(p.requires ? [p.requires] : []), ...(p.requiresAnyOf ?? [])];
      if (permissions.length === 0) continue;
      links.push({ label: p.label, href: p.href, permissions });
    }
  }
  return links;
}

const pageFileOf = (href: string) => `${DASHBOARD_APP}${href}/page.tsx`;

/** The layouts above a page, inside the dashboard, nearest first. */
function layoutsAbove(pageFile: string): string[] {
  const out: string[] = [];
  let dir = path.posix.dirname(pageFile);
  while (dir.startsWith(DASHBOARD_APP)) {
    out.push(`${dir}/layout.tsx`);
    if (dir === DASHBOARD_APP) break;
    dir = path.posix.dirname(dir);
  }
  return out;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `can(<context>, '<permission>')`, the context being a name or one call. */
function asksPermission(text: string, permission: string): boolean {
  const context = String.raw`(?:await\s+)?[\w.]+(?:\(\s*\))?`;
  return new RegExp(
    String.raw`\bcan\(\s*${context}\s*,\s*'${escapeRegExp(permission)}'\s*,?\s*\)`,
  ).test(text);
}

/**
 * The file turns a member away: a redirect, Page not found, or (a layout,
 * which never redirects) an access panel in place of the page.
 */
const turnsAway = (text: string) =>
  /\b(?:redirect|notFound)\(|kind="forbidden"|<\w*AccessDenied\b/.test(text);

/** The source without its comments: a comment that names a check is not the check. */
const withoutComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** The permissions of `link` that neither its page nor a layout above it asks. */
function unasked(link: MenuLink, read: ReadFile): Permission[] {
  const pageFile = pageFileOf(link.href);
  const texts = [pageFile, ...layoutsAbove(pageFile)]
    .map(read)
    .filter((t): t is string => t !== null)
    .map(withoutComments)
    .filter(turnsAway);
  return link.permissions.filter((p) => !texts.some((t) => asksPermission(t, p)));
}

/** Rules 1 and 2: links whose page is missing or asks less than the link. */
function openLinks(
  links: MenuLink[],
  exceptions: Record<string, Exception>,
  read: ReadFile,
): string[] {
  const problems: string[] = [];
  for (const link of links) {
    const pageFile = pageFileOf(link.href);
    if (read(pageFile) === null) {
      problems.push(`${link.label} (${link.href}): no page at ${pageFile}`);
      continue;
    }
    if (exceptions[link.href]) continue;
    const missing = unasked(link, read);
    if (missing.length > 0) {
      problems.push(
        `${link.label} (${link.href}): the link asks ${missing.join(', ')} and ${pageFile} does not. Ask it in the page as the other pages do (if (!can(ctx, '...')) redirect('/dashboard')), or list the link in EXCEPTIONS with what answers instead.`,
      );
    }
  }
  return problems;
}

/** Rule 3: every listed exception is current. */
function staleExceptions(
  links: MenuLink[],
  exceptions: Record<string, Exception>,
  read: ReadFile,
): string[] {
  const problems: string[] = [];
  for (const [href, entry] of Object.entries(exceptions)) {
    const forHref = links.filter((l) => l.href === href);
    if (forHref.length === 0) {
      problems.push(`${href}: no sidebar link names a permission for it, so it leaves the list`);
      continue;
    }
    if (forHref.every((l) => read(pageFileOf(l.href)) !== null && unasked(l, read).length === 0)) {
      problems.push(`${href}: its page asks the link's permission, so it leaves the list`);
    }
    if (entry.reason.trim().length < 20) problems.push(`${href}: give the reason`);
    if (entry.evidence.length === 0) problems.push(`${href}: name the evidence`);
    for (const e of entry.evidence) {
      const text = read(e.file);
      if (text === null) problems.push(`${href}: evidence file ${e.file} is gone`);
      else if (!text.includes(e.has)) {
        problems.push(`${href}: ${e.file} no longer contains ${JSON.stringify(e.has)}`);
      }
    }
  }
  return problems;
}

const readReal: ReadFile = (rel) => {
  const abs = path.join(WEB_SRC, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
};

/* ─────────────────────────────── the guard ────────────────────────────── */

describe('a page asks the permission its sidebar link asks', () => {
  const LINKS = menuLinks();

  it('reads the links from the sidebar table (more than a handful, the list pages among them)', () => {
    expect(LINKS.length).toBeGreaterThan(25);
    const byHref = new Map(LINKS.map((l) => [l.href, l.permissions]));
    expect(byHref.get('/dashboard/inventory')).toEqual(['items:read']);
    expect(byHref.get('/dashboard/books')).toEqual(['items:read']);
    expect(byHref.get('/dashboard/categories')).toEqual(['categories:read']);
    expect(byHref.get('/dashboard/locations')).toEqual(['locations:read']);
    expect(byHref.get('/dashboard/suppliers')).toEqual(['suppliers:read']);
    expect(byHref.get('/dashboard/cycle-counts')).toEqual(['cycle_counts:read', 'stock:adjust']);
  });

  it('1 and 2. every link has a page, and the page asks what the link asks', () => {
    expect(openLinks(LINKS, EXCEPTIONS, readReal)).toEqual([]);
  });

  it('3. every listed exception is current', () => {
    expect(staleExceptions(LINKS, EXCEPTIONS, readReal)).toEqual([]);
    expect(Object.keys(EXCEPTIONS).length).toBeLessThanOrEqual(4);
  });

  it('the list pages ask in the page itself, not only in a layout or by exception', () => {
    for (const [href, permission] of [
      ['/dashboard/inventory', 'items:read'],
      ['/dashboard/books', 'items:read'],
      ['/dashboard/categories', 'categories:read'],
      ['/dashboard/locations', 'locations:read'],
      ['/dashboard/suppliers', 'suppliers:read'],
    ] as const) {
      const text = readReal(pageFileOf(href));
      expect(text, href).not.toBeNull();
      const code = withoutComments(text!);
      expect(asksPermission(code, permission), href).toBe(true);
      expect(turnsAway(code), href).toBe(true);
      expect(EXCEPTIONS[href], href).toBeUndefined();
    }
  });

  it('an item, a book or a rental item page asks items:read too', () => {
    for (const file of [
      'app/(dashboard)/dashboard/inventory/[id]/page.tsx',
      'app/(dashboard)/dashboard/books/[id]/page.tsx',
      'app/(dashboard)/dashboard/rentals/items/[id]/page.tsx',
    ]) {
      const text = readReal(file);
      expect(text, file).not.toBeNull();
      const code = withoutComments(text!);
      expect(asksPermission(code, 'items:read'), file).toBe(true);
      expect(turnsAway(code), file).toBe(true);
    }
  });
});

/* ────────────────────────────── self-test ─────────────────────────────── */

describe('the guard catches what it is for (planted)', () => {
  const link = (href: string, ...permissions: Permission[]): MenuLink => ({
    label: 'Planted',
    href,
    permissions,
  });
  const files =
    (map: Record<string, string>): ReadFile =>
    (rel) =>
      map[rel] ?? null;
  const PAGE = 'app/(dashboard)/dashboard/planted/page.tsx';

  it('a page that asks nothing is reported', () => {
    const read = files({ [PAGE]: 'export default async function P() { return null; }' });
    expect(openLinks([link('/dashboard/planted', 'items:read')], {}, read)).toEqual([
      expect.stringContaining('the link asks items:read'),
    ]);
  });

  it('a page that asks another permission is reported', () => {
    const read = files({ [PAGE]: "if (!can(ctx, 'items:update')) redirect('/dashboard');" });
    expect(openLinks([link('/dashboard/planted', 'items:read')], {}, read)).toHaveLength(1);
  });

  it('a page that reads the permission for a button only, and turns nobody away, is reported', () => {
    const read = files({ [PAGE]: "const canSee = can(ctx, 'items:read');" });
    expect(openLinks([link('/dashboard/planted', 'items:read')], {}, read)).toHaveLength(1);
  });

  it('a page that asks is accepted, in each form the pages use', () => {
    for (const text of [
      "if (!can(ctx, 'items:read')) redirect('/dashboard');",
      "if (!can(await requireOrgContext(), 'items:read')) redirect('/dashboard');",
      "if (!can(sessionCtx, 'items:read')) notFound();",
      "const ok = can(ctx, 'items:read');\nif (!ok) redirect('/dashboard');",
    ]) {
      expect(
        openLinks([link('/dashboard/planted', 'items:read')], {}, files({ [PAGE]: text })),
        text,
      ).toEqual([]);
    }
  });

  it('a link with several permissions wants each of them asked', () => {
    const one = files({ [PAGE]: "if (!can(ctx, 'rentals:read')) redirect('/dashboard');" });
    const both = files({
      [PAGE]:
        "if (!can(ctx, 'rentals:read') && !can(ctx, 'rentals:create')) redirect('/dashboard');",
    });
    const l = link('/dashboard/planted', 'rentals:read', 'rentals:create');
    expect(openLinks([l], {}, one)).toEqual([expect.stringContaining('rentals:create')]);
    expect(openLinks([l], {}, both)).toEqual([]);
  });

  it('a check that is only named in a comment is reported', () => {
    const read = files({
      [PAGE]:
        "// if (!can(ctx, 'items:read')) redirect('/dashboard');\nexport default async function P() { return null; }",
    });
    expect(openLinks([link('/dashboard/planted', 'items:read')], {}, read)).toHaveLength(1);
  });

  it('a layout that draws an access panel in place of the page counts', () => {
    const read = files({
      [PAGE]: 'export default async function P() { return null; }',
      'app/(dashboard)/dashboard/planted/layout.tsx':
        "if (!can(ctx, 'purchase_orders:read')) return <PoAccessDenied />;",
    });
    expect(openLinks([link('/dashboard/planted', 'purchase_orders:read')], {}, read)).toEqual([]);
  });

  it('a layout above the page may ask for it', () => {
    const read = files({
      [PAGE]: 'export default async function P() { return null; }',
      'app/(dashboard)/dashboard/layout.tsx':
        "if (!can(ctx, 'organization:update')) redirect('/dashboard');",
    });
    expect(openLinks([link('/dashboard/planted', 'organization:update')], {}, read)).toEqual([]);
  });

  it('a link with no page is reported', () => {
    expect(openLinks([link('/dashboard/planted', 'items:read')], {}, files({}))).toEqual([
      expect.stringContaining('no page at'),
    ]);
  });

  it('an exception that is no longer needed, names no link, or lost its evidence is reported', () => {
    const asks = files({ [PAGE]: "if (!can(ctx, 'items:read')) redirect('/dashboard');" });
    const l = link('/dashboard/planted', 'items:read');
    const entry: Exception = {
      reason: 'Answered by the service the page reads.',
      evidence: [{ file: PAGE, has: 'redirect(' }],
    };
    expect(staleExceptions([l], { '/dashboard/planted': entry }, asks)).toEqual([
      expect.stringContaining('leaves the list'),
    ]);
    expect(staleExceptions([], { '/dashboard/planted': entry }, asks)).toEqual([
      expect.stringContaining('no sidebar link'),
    ]);
    const open = files({ [PAGE]: 'export default async function P() { return null; }' });
    expect(staleExceptions([l], { '/dashboard/planted': entry }, open)).toEqual([
      expect.stringContaining('no longer contains'),
    ]);
  });
});
