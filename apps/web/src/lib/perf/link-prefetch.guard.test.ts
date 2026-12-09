import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * NO PREFETCH STORMS FROM LINK GRIDS AND LISTS.
 *
 * A default next/link <Link> prefetches its route as soon as it is in view,
 * and in Next 16.3.5 each prefetch of one of our dynamic routes is TWO server
 * requests (route tree, then the segments down to the nearest loading.tsx).
 * A grid or list of them fires two requests per distinct link on render.
 * Measured in production on 2026-09-22: opening /dashboard/reports fired 26
 * page requests in ~1.4 s (13 tiles x 2) and took ~5 s on a cold instance
 * although every Supabase call was 13-40 ms, because under Fluid compute the
 * page shared one Node thread with those 26 renders. A Dashboard hard load
 * fired ~40; the Orders list 14 order-detail prefetches per view.
 *
 * The fix is IntentLink (components/ui/intent-link.tsx): prefetch={false},
 * warmed on hover / focus / pointer-down through the same router.prefetch the
 * sidebar uses. This guard keeps it that way:
 *
 *   RULE 1 (every file under src/app and src/components): a next/link <Link>
 *   rendered once per item of a list (inside a .map()/.flatMap() callback, or
 *   inside a same-file component that is itself rendered inside one) must say
 *   prefetch={false}. Use <IntentLink> so it still warms on intent.
 *
 *   RULE 2 (opt-in, LINK_GRID_FILES): files whose links form a grid or a
 *   cluster WITHOUT a .map() in the same file (a QuickAction component the
 *   Dashboard renders five times, a card another file maps, chrome on every
 *   page) may not contain a single viewport-prefetching <Link>. A page opts
 *   in by adding its path to the list.
 *
 * A lone primary next step (one "New order" button, a "Back to list" link)
 * is neither, and stays a plain <Link> on purpose.
 */

const SRC = path.resolve(__dirname, '../..');
const SCAN_ROOTS = ['app', 'components'];

/**
 * Rule 1 exemptions, by file, with the exact number of list-rendered <Link>s
 * allowed to keep the default prefetch. A new list link in one of these files
 * changes the count and fails the guard until someone decides about it.
 */
const EXEMPT: Record<string, { count: number; reason: string }> = {
  'components/marketing/footer.tsx': {
    count: 1,
    reason:
      'Public marketing routes read no cookies or headers, so they are prerendered at build: a prefetch fetches the build output, it does not render a page.',
  },
  'components/marketing/header.tsx': {
    count: 2,
    reason: 'Same as the footer: static marketing routes.',
  },
  'app/(marketing)/contact/page.tsx': {
    count: 1,
    reason: 'Same as the footer: the one internal link goes to the static /support page.',
  },
  'components/patterns/segmented-tabs.tsx': {
    count: 1,
    reason:
      'A tab bar of a few links: its test (archive-view-toggle.test.tsx) pins that next/link keeps its default prefetch, so the next tab opens at once.',
  },
  'components/patterns/tabs.tsx': {
    count: 1,
    reason: 'Same as segmented-tabs: a short tab bar that keeps the default prefetch on purpose.',
  },
  'components/platform/platform-nav.tsx': {
    count: 1,
    reason:
      'The platform console nav: six fixed tabs. Its Classic DOM pin (app/(platform)/__classic__) records the default prefetch, and a pinned snapshot is never re-recorded.',
  },
  'app/(site-glass)/glass-site/contact/page.tsx': {
    count: 1,
    reason: 'The glass marketing site: no cookie or header read, same as the footer.',
  },
  'components/marketing/glass/site-footer.tsx': {
    count: 1,
    reason: 'The glass marketing site: no cookie or header read, same as the footer.',
  },
  'components/marketing/glass/site-menu.tsx': {
    count: 1,
    reason: 'The glass marketing site: no cookie or header read, same as the footer.',
  },
  'components/marketing/glass/site-nav.tsx': {
    count: 1,
    reason: 'The glass marketing site: no cookie or header read, same as the footer.',
  },
};

/**
 * Rule 3: these files hold links that had to leave the viewport prefetch for
 * a primary action, a row action or a page jump. They are IntentLink, never a
 * plain <Link prefetch={false}>, which would make the first click cold. The
 * allowance is the one plain prefetch={false} link that predates the sweep.
 */
const INTENT_SWEPT_FILES = [
  'app/(dashboard)/dashboard/admin/page.tsx',
  'app/(dashboard)/dashboard/exceptions/[id]/page.tsx',
  'app/(dashboard)/dashboard/page.tsx',
  'app/(dashboard)/dashboard/settings/policies/page.tsx',
  'components/dashboard/get-started-checklist.tsx',
  'components/inventory/rack-filter-dropdown.tsx',
  'components/inventory/stock-adjust-dialog.tsx',
  'components/rentals/rentals-list-table.tsx',
  'components/settings/public-links-manager.tsx',
  'components/suppliers/suppliers-manager.tsx',
  'components/ui/pagination.tsx',
] as const;
const PLAIN_PREFETCH_OFF: Record<string, number> = {
  'app/(dashboard)/dashboard/settings/policies/page.tsx': 1,
};

/** Rule 2 opt-in list. Paths are relative to apps/web/src. */
const LINK_GRID_FILES = [
  // Dashboard: hero CTAs, Shift-command quick actions, needs-attention rows.
  'app/(dashboard)/dashboard/page.tsx',
  'components/dashboard/widgets/shared.tsx',
  'components/dashboard/widgets/shift-command.tsx',
  // Index grids.
  'app/(dashboard)/dashboard/reports/page.tsx',
  'app/(dashboard)/dashboard/settings/page.tsx',
  'app/(dashboard)/dashboard/admin/page.tsx',
  // Chrome on every dashboard page (measured: help, support and notifications
  // cost 2 requests each on every hard load).
  'components/dashboard/topbar.tsx',
  'components/dashboard/notification-bell.tsx',
  // Rendered once per release entry by whats-new/[slug] and the release drawer.
  'components/updates/release-entry-card.tsx',
] as const;

// ─── The analysis ──────────────────────────────────────────────────────────

interface LinkSite {
  line: number;
  /** Rendered once per item of a list (Rule 1). */
  listRendered: boolean;
  /** Carries an explicit prefetch={false}. */
  prefetchOff: boolean;
}

function isListCallback(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    parent !== undefined &&
    ts.isCallExpression(parent) &&
    parent.arguments.some((arg) => arg === node) &&
    ts.isPropertyAccessExpression(parent.expression) &&
    (parent.expression.name.text === 'map' || parent.expression.name.text === 'flatMap')
  );
}

function insideListCallback(node: ts.Node): boolean {
  for (let p = node.parent; p; p = p.parent) if (isListCallback(p)) return true;
  return false;
}

function enclosingComponent(node: ts.Node): string | null {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text;
    if (
      ts.isVariableDeclaration(p) &&
      ts.isIdentifier(p.name) &&
      p.initializer &&
      (ts.isArrowFunction(p.initializer) || ts.isFunctionExpression(p.initializer))
    ) {
      return p.name.text;
    }
  }
  return null;
}

function jsxTag(node: ts.JsxElement | ts.JsxSelfClosingElement): ts.JsxTagNameExpression {
  return ts.isJsxElement(node) ? node.openingElement.tagName : node.tagName;
}

function jsxAttributes(node: ts.JsxElement | ts.JsxSelfClosingElement): ts.JsxAttributes {
  return ts.isJsxElement(node) ? node.openingElement.attributes : node.attributes;
}

function hasPrefetchOff(node: ts.JsxElement | ts.JsxSelfClosingElement): boolean {
  return jsxAttributes(node).properties.some(
    (attr) =>
      ts.isJsxAttribute(attr) &&
      attr.name.getText() === 'prefetch' &&
      attr.initializer !== undefined &&
      ts.isJsxExpression(attr.initializer) &&
      attr.initializer.expression !== undefined &&
      attr.initializer.expression.kind === ts.SyntaxKind.FalseKeyword,
  );
}

/** Every next/link <Link> in one source file, whatever local name it was imported as. */
function findLinkSites(fileName: string, source: string): LinkSite[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const linkNames = new Set<string>();
  for (const st of sf.statements) {
    if (
      ts.isImportDeclaration(st) &&
      ts.isStringLiteral(st.moduleSpecifier) &&
      st.moduleSpecifier.text === 'next/link' &&
      st.importClause?.name
    ) {
      linkNames.add(st.importClause.name.text);
    }
  }
  if (linkNames.size === 0) return [];

  const isJsx = (n: ts.Node): n is ts.JsxElement | ts.JsxSelfClosingElement =>
    ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n);

  // Same-file components rendered per list item (`rows.map((r) => <Row r={r} />)`).
  const listRenderedComponents = new Set<string>();
  const collect = (n: ts.Node): void => {
    if (isJsx(n) && insideListCallback(n)) {
      const tag = jsxTag(n).getText();
      if (/^[A-Z]/.test(tag) && !linkNames.has(tag)) listRenderedComponents.add(tag);
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);

  const sites: LinkSite[] = [];
  const visit = (n: ts.Node): void => {
    if (isJsx(n) && linkNames.has(jsxTag(n).getText())) {
      const owner = enclosingComponent(n);
      sites.push({
        line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
        listRendered:
          insideListCallback(n) || (owner !== null && listRenderedComponents.has(owner)),
        prefetchOff: hasPrefetchOff(n),
      });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return sites;
}

function listSourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)) {
        out.push(path.relative(SRC, full).split(path.sep).join('/'));
      }
    }
  };
  for (const root of SCAN_ROOTS) walk(path.join(SRC, root));
  return out.sort();
}

// ─── The rule logic, on fixtures (so a broken analyser cannot pass vacuously) ─

describe('link-prefetch guard: the analyser', () => {
  const listViolations = (src: string) =>
    findLinkSites('fixture.tsx', src).filter((s) => s.listRendered && !s.prefetchOff).length;

  it('flags a default <Link> rendered inside .map()', () => {
    expect(
      listViolations(`import Link from 'next/link';
        export const A = ({ rows }) => <ul>{rows.map((r) => <li key={r.id}><Link href={'/x/' + r.id}>x</Link></li>)}</ul>;`),
    ).toBe(1);
  });

  it('flags inside .flatMap() alone, under an aliased import', () => {
    expect(
      listViolations(`import NextLink from 'next/link';
        export const A = ({ groups }) => <div>{groups.flatMap((g) => [<NextLink key={g.id} href={g.href} />])}</div>;`),
    ).toBe(1);
  });

  it('flags a function-expression .map() callback', () => {
    expect(
      listViolations(`import Link from 'next/link';
        export function A({ rows }) {
          return <div>{rows.map(function (r) { return <Link key={r} href={r} />; })}</div>;
        }`),
    ).toBe(1);
  });

  it('flags a same-file row component that the list renders', () => {
    expect(
      listViolations(`import Link from 'next/link';
        function Row({ r }) { return <tr><td><Link href={r.href}>{r.name}</Link></td></tr>; }
        export const T = ({ rows }) => <tbody>{rows.map((r) => <Row key={r.id} r={r} />)}</tbody>;`),
    ).toBe(1);
  });

  it('only an explicit prefetch={false} passes: true, null, "auto" and spreads do not', () => {
    const src = (attr: string) => `import Link from 'next/link';
      export const A = ({ rows }) => rows.map((r) => <Link key={r} href={r} ${attr}>x</Link>);`;
    expect(listViolations(src('prefetch={false}'))).toBe(0);
    expect(listViolations(src('prefetch={true}'))).toBe(1);
    expect(listViolations(src('prefetch={null}'))).toBe(1);
    expect(listViolations(src('prefetch="auto"'))).toBe(1);
    expect(listViolations(src('{...rest}'))).toBe(1);
  });

  it('does not flag IntentLink, or a lone <Link> outside any list', () => {
    expect(
      listViolations(`import Link from 'next/link';
        import { IntentLink } from '@/components/ui/intent-link';
        export const A = ({ rows }) => <div>
          <Link href="/dashboard/orders/new">New order</Link>
          {rows.map((r) => <IntentLink key={r} href={r}>x</IntentLink>)}
        </div>;`),
    ).toBe(0);
  });

  it('ignores files that do not import next/link', () => {
    expect(
      findLinkSites('f.tsx', `export const A = ({ rows }) => rows.map((r) => <Link href={r} />);`),
    ).toEqual([]);
  });
});

// ─── The rules, on the real source ─────────────────────────────────────────

describe('link-prefetch guard: the app', () => {
  const files = listSourceFiles();
  const sitesByFile = new Map(
    files.map((file) => [file, findLinkSites(file, readFileSync(path.join(SRC, file), 'utf8'))]),
  );

  it('scans the real tree (not an empty or wrong directory)', () => {
    expect(files).toContain('app/(dashboard)/dashboard/reports/page.tsx');
    expect(files).toContain('components/dashboard/sidebar.tsx');
    const filesWithLinks = [...sitesByFile.values()].filter((s) => s.length > 0).length;
    expect(filesWithLinks).toBeGreaterThan(100);
    // The inventory table's rows were already prefetch={false}: the analyser must see them as list links.
    const table = sitesByFile.get('components/inventory/inventory-table.tsx') ?? [];
    expect(table.some((s) => s.listRendered && s.prefetchOff)).toBe(true);
  });

  it('RULE 1: no list-rendered <Link> keeps the viewport prefetch (use IntentLink)', () => {
    const offenders: string[] = [];
    for (const [file, sites] of sitesByFile) {
      const bad = sites.filter((s) => s.listRendered && !s.prefetchOff);
      const exempt = EXEMPT[file];
      if (exempt) {
        if (bad.length !== exempt.count) {
          offenders.push(
            `${file}: ${bad.length} list <Link>(s) with viewport prefetch, exemption allows exactly ${exempt.count} (${exempt.reason})`,
          );
        }
        continue;
      }
      for (const s of bad) offenders.push(`${file}:${s.line}`);
    }
    expect(
      offenders,
      'These links render once per list item and prefetch on view (2 server requests each). ' +
        "Use <IntentLink> from '@/components/ui/intent-link' (prefetch={false}, warmed on hover/focus/pointer-down).",
    ).toEqual([]);
  });

  it.each(LINK_GRID_FILES)('RULE 2 (opted in): %s has no viewport-prefetching <Link>', (file) => {
    expect(files, `${file} is listed in LINK_GRID_FILES but does not exist`).toContain(file);
    const bad = (sitesByFile.get(file) ?? [])
      .filter((s) => !s.prefetchOff)
      .map((s) => `${file}:${s.line}`);
    expect(
      bad,
      "Use <IntentLink> from '@/components/ui/intent-link' for every link in this file.",
    ).toEqual([]);
  });

  it('RULE 3: in the files swept to IntentLink, no link turns the prefetch off without it (the one listed is older)', () => {
    const plain: Record<string, number> = {};
    for (const file of INTENT_SWEPT_FILES) {
      const n = (sitesByFile.get(file) ?? []).filter((s) => s.prefetchOff).length;
      if (n > 0) plain[file] = n;
    }
    expect(plain).toEqual(PLAIN_PREFETCH_OFF);
  });

  it('every exemption still points at a real file', () => {
    for (const file of Object.keys(EXEMPT)) expect(files).toContain(file);
  });
});
