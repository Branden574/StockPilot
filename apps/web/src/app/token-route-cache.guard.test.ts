import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * A link's token must not reach the data cache's labels.
 *
 * Next's unstable_cache (and a 'use cache' function) sends the cache handler
 * a label built from the request's path (getFetchUrlPrefix in
 * next/dist/server/web/spec-extension/unstable-cache.js: `unstable_cache
 * <pathname> <key>`). For a page or route under a `[token]` segment the path
 * is the live token, and on Vercel such labels can reach the data cache's
 * observability. So no page, layout or route under a token segment, nor any
 * module it imports (type-only imports aside), may call unstable_cache or
 * declare 'use cache', except the pairs listed below, which were there before
 * this guard and are reported for a decision. A new pair fails; so does a
 * listed pair that no longer exists. The maintenance share photo route
 * (/m/[token]/photo/[n]) must reach none at all.
 */

const APP = path.resolve(__dirname);
const SRC = path.resolve(__dirname, '..');

/** Reached before this guard; each is a follow-up, not a precedent. */
const KNOWN: ReadonlySet<string> = new Set([
  'app/r/[token]/page.tsx -> server/services/public-catalog.ts',
  'app/returns/request/[token]/page.tsx -> server/services/item-images.ts',
]);

const MUST_REACH_NONE = ['app/m/[token]/photo/[n]/route.ts'];

function tokenRouteFiles(dir = APP): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...tokenRouteFiles(full));
    else if (
      /^(route|page|layout)\.tsx?$/.test(name) &&
      /\[[^\]]*token[^\]]*\]/i.test(path.relative(APP, full))
    ) {
      out.push(full);
    }
  }
  return out;
}

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const c of [
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
    base,
  ]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

interface Scan {
  imports: string[];
  /** Whether the module calls unstable_cache or declares 'use cache'. */
  caches: boolean;
}

function scan(file: string): Scan {
  const text = readFileSync(file, 'utf8');
  return scanSource(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
}

function scanSource(sf: ts.SourceFile): Scan {
  const imports: string[] = [];
  let caches = false;
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const typeOnly = ts.isImportDeclaration(node)
        ? node.importClause?.isTypeOnly === true
        : node.isTypeOnly;
      if (!typeOnly) imports.push(node.moduleSpecifier.text);
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push(node.arguments[0].text);
    }
    if (ts.isIdentifier(node) && node.text === 'unstable_cache') caches = true;
    if (
      ts.isExpressionStatement(node) &&
      ts.isStringLiteral(node.expression) &&
      node.expression.text === 'use cache'
    ) {
      caches = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { imports, caches };
}

function cachingModulesReachedFrom(root: string): string[] {
  const seen = new Set<string>();
  const hits: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const { imports, caches } = scan(file);
    if (caches) hits.push(path.relative(SRC, file));
    for (const spec of imports) {
      const next = resolveImport(file, spec);
      if (next) stack.push(next);
    }
  }
  return hits.sort();
}

describe('no data cache labelled with a link token', () => {
  const pairs = new Set<string>();
  for (const root of tokenRouteFiles()) {
    for (const hit of cachingModulesReachedFrom(root)) {
      pairs.add(`${path.relative(SRC, root)} -> ${hit}`);
    }
  }

  it('the maintenance share photo route reaches no unstable_cache and no use cache', () => {
    for (const route of MUST_REACH_NONE) {
      expect(cachingModulesReachedFrom(path.join(SRC, route))).toEqual([]);
    }
  });

  it('no page, layout or route under a token segment reaches one, but the pairs listed', () => {
    expect([...pairs].filter((p) => !KNOWN.has(p)).sort()).toEqual([]);
  });

  it('every listed pair still exists (the list cannot rot)', () => {
    expect([...KNOWN].filter((p) => !pairs.has(p)).sort()).toEqual([]);
  });

  it('the scan sees a call and a directive, and not a word in a comment', () => {
    const caches = (text: string) =>
      scanSource(ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true)).caches;
    expect(
      caches(
        "import { unstable_cache } from 'next/cache';\nconst f = unstable_cache(async () => 1, ['k']);",
      ),
    ).toBe(true);
    expect(caches("async function f() {\n  'use cache';\n  return 1;\n}")).toBe(true);
    expect(caches('// unstable_cache is not used here\nconst x = 1;')).toBe(false);
  });
});
