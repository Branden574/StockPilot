import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Link pages do not use the shared data cache.
 *
 * Next's unstable_cache (and a 'use cache' function) files what it keeps
 * under the request's address, query string included, and a link page's
 * address is the link itself. So no file that renders or answers under a
 * token segment, no layout or template above one, nor any module any of them
 * imports (type-only imports aside), may call unstable_cache or declare
 * 'use cache'. The same holds for a page or route that reads a link from its
 * query string (`?t=`, `?token=`, `?token_hash=`), and for the layouts above
 * it.
 *
 * KNOWN lists the pairs still reached, each a follow-up and not a precedent,
 * with the one module it may be reached through (or null). A new pair fails;
 * so does a listed pair that no longer exists, and a listed pair reached by
 * any other path than through its named module. The maintenance share photo
 * route (/m/[token]/photo/[n]) must reach none at all.
 *
 * WHAT THE SCAN FOLLOWS: static `import` and `export ... from` (type-only
 * ones aside) and `import('...')` with a plain string, through `@/` and
 * relative paths. It does NOT follow `require()`, an `import()` of a template
 * string or any other expression, a workspace package (`@stockpilot/*`) or
 * any other bare package name, or another path alias. It finds a call to
 * unstable_cache by its name, and every 'use cache' directive, its variants
 * ('use cache: remote', 'use cache: private') included.
 */

const APP = path.resolve(__dirname);
const SRC = path.resolve(__dirname, '..');

/**
 * Still reached; each is a follow-up, not a precedent. The value is the one
 * module the pair may be reached through: the scan is by module, not by
 * function, so a pair can be reached by an import whose cached function the
 * route never calls.
 */
const KNOWN: ReadonlyMap<string, string | null> = new Map<string, string | null>([
  // The return request page no longer signs through the cached signer
  // (returns-requester.ts signs without the shared data cache, and
  // returns-requester.test.ts pins it). What is left is static: the page
  // needs returns.ts (loadRequesterReturnContext), and returns.ts imports the
  // staff workbench (returns-workbench.ts), whose photos use ItemImagesService.
  // The page never calls the workbench. Follow-up: take the requester half
  // of returns.ts out of the module that imports the workbench.
  [
    'app/returns/request/[token]/page.tsx -> server/services/item-images.ts',
    'server/services/returns-workbench.ts',
  ],
  // The link catalog's photo map still signs through the cached signer: its
  // 25-day URLs keep the browser and image caches warm, and a stable-URL
  // design without the data cache is a separate piece of work.
  ['app/api/v1/public/catalog-thumbnails/route.ts -> server/services/item-images.ts', null],
]);

const MUST_REACH_NONE = ['app/m/[token]/photo/[n]/route.ts'];

/** The App Router files that render or answer for a URL under their folder. */
const SPECIAL_FILE =
  /^(route|page|layout|template|loading|error|not-found|default|opengraph-image|twitter-image|icon|apple-icon)\.(tsx?|jsx?)$/;
/** The files that wrap every page below their folder. */
const WRAPPER_FILE = /^(layout|template)\.(tsx?|jsx?)$/;
const TOKEN_SEGMENT = /\[[^\]]*token[^\]]*\]/i;
/** 'use cache' and every variant ('use cache: remote', 'use cache: private'). */
const USE_CACHE_DIRECTIVE = /^\s*use cache\b/;
/** Query parameters that carry a link's token on this site. */
const TOKEN_QUERY_KEYS: ReadonlySet<string> = new Set(['t', 'token', 'token_hash']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** Special files under a token segment. */
function tokenSegmentFiles(app = APP): string[] {
  return walk(app).filter(
    (f) => SPECIAL_FILE.test(path.basename(f)) && TOKEN_SEGMENT.test(path.relative(app, f)),
  );
}

/**
 * Whether a page or route reads a token from its query string: a
 * `<...>searchParams.get('t' | 'token' | 'token_hash')` call, or a `.t` /
 * `.token` / `['token']` read off a value named `sp`, `searchParams`, `query`
 * or `search` (a page's awaited searchParams prop), or one of those keys
 * destructured from it.
 */
function readsQueryToken(sf: ts.SourceFile): boolean {
  const SEARCH_NAMES = new Set(['sp', 'searchParams', 'query', 'search']);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'get' &&
      /searchParams$/.test(node.expression.expression.getText(sf)) &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0]) &&
      TOKEN_QUERY_KEYS.has(node.arguments[0].text)
    ) {
      found = true;
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      SEARCH_NAMES.has(node.expression.text) &&
      TOKEN_QUERY_KEYS.has(node.name.text)
    ) {
      found = true;
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      SEARCH_NAMES.has(node.expression.text) &&
      ts.isStringLiteral(node.argumentExpression) &&
      TOKEN_QUERY_KEYS.has(node.argumentExpression.text)
    ) {
      found = true;
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      /\bsearchParams\b/.test(node.initializer.getText(sf)) &&
      node.name.elements.some((e) => TOKEN_QUERY_KEYS.has((e.propertyName ?? e.name).getText(sf)))
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** Pages and routes outside a token segment that read a token from the query string. */
function queryTokenFiles(app = APP): string[] {
  return walk(app).filter((f) => {
    if (!/^(page|route)\.(tsx?|jsx?)$/.test(path.basename(f))) return false;
    if (TOKEN_SEGMENT.test(path.relative(app, f))) return false;
    const text = readFileSync(f, 'utf8');
    return readsQueryToken(ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true));
  });
}

/** Every layout and template in the folders above `file`, up to `app`. */
function wrappersAbove(file: string, app = APP): string[] {
  const out: string[] = [];
  let dir = path.dirname(file);
  // A layout in the file's own folder wraps it too (a page's sibling layout).
  for (;;) {
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      const full = path.join(dir, name);
      if (WRAPPER_FILE.test(name) && full !== file && statSync(full).isFile()) out.push(full);
    }
    if (dir === app || !dir.startsWith(app)) break;
    dir = path.dirname(dir);
  }
  return out;
}

/** Every file a token reaches: the routes themselves and the wrappers above them. */
function guardedRoots(app = APP): string[] {
  const routes = [...tokenSegmentFiles(app), ...queryTokenFiles(app)];
  const roots = new Set<string>(routes);
  for (const r of routes) for (const w of wrappersAbove(r, app)) roots.add(w);
  return [...roots].sort();
}

function resolveImport(from: string, spec: string, src = SRC): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = path.join(src, spec.slice(2));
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
      USE_CACHE_DIRECTIVE.test(node.expression.text)
    ) {
      caches = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { imports, caches };
}

function cachingModulesReachedFrom(root: string, src = SRC, exclude?: string): string[] {
  const seen = new Set<string>(exclude ? [path.join(src, exclude)] : []);
  const hits: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const { imports, caches } = scan(file);
    if (caches) hits.push(path.relative(src, file));
    for (const spec of imports) {
      const next = resolveImport(file, spec, src);
      if (next) stack.push(next);
    }
  }
  return hits.sort();
}

function pairsUnder(app = APP, src = SRC): Set<string> {
  const pairs = new Set<string>();
  for (const root of guardedRoots(app)) {
    for (const hit of cachingModulesReachedFrom(root, src)) {
      pairs.add(`${path.relative(src, root)} -> ${hit}`);
    }
  }
  return pairs;
}

describe('link pages do not use the shared data cache', () => {
  const pairs = pairsUnder();

  it('the maintenance share photo route reaches no unstable_cache and no use cache', () => {
    for (const route of MUST_REACH_NONE) {
      expect(cachingModulesReachedFrom(path.join(SRC, route))).toEqual([]);
    }
  });

  it('no file under a token segment or reading a query token, nor a layout above one, reaches one, but the pairs listed', () => {
    expect([...pairs].filter((p) => !KNOWN.has(p)).sort()).toEqual([]);
  });

  it('every listed pair still exists (the list cannot rot)', () => {
    expect([...KNOWN.keys()].filter((p) => !pairs.has(p)).sort()).toEqual([]);
  });

  it('a listed pair with a named module is reached only through that module', () => {
    const otherwise: string[] = [];
    for (const [pair, via] of KNOWN) {
      if (!via) continue;
      const [root, hit] = pair.split(' -> ') as [string, string];
      if (cachingModulesReachedFrom(path.join(SRC, root), SRC, via).includes(hit)) {
        otherwise.push(pair);
      }
    }
    expect(otherwise).toEqual([]);
  });

  it('the scan covers the link pages, the layouts above them and the query-token pages', () => {
    const roots = guardedRoots().map((f) => path.relative(SRC, f));
    expect(roots).toEqual(
      expect.arrayContaining([
        'app/r/[token]/page.tsx',
        'app/returns/request/[token]/page.tsx',
        'app/orders/sign/[token]/layout.tsx',
        'app/r/layout.tsx',
        'app/layout.tsx',
        'app/r/track/page.tsx',
        'app/r/confirm/page.tsx',
        'app/unsubscribe/route.ts',
      ]),
    );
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
    expect(caches("'use cache: remote';\nexport async function f() {\n  return 1;\n}")).toBe(true);
    expect(caches("async function f() {\n  'use cache: private';\n  return 1;\n}")).toBe(true);
    expect(caches('async function f() {\n  "use cache:custom";\n  return 1;\n}')).toBe(true);
    expect(caches('// unstable_cache is not used here\nconst x = 1;')).toBe(false);
    expect(caches("const note = 'we use caches elsewhere';\n'use client';")).toBe(false);
  });

  it('the query-token check sees the usual reads, and not other parameters', () => {
    const reads = (text: string) =>
      readsQueryToken(ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true));
    expect(reads("const v = url.searchParams.get('token');")).toBe(true);
    expect(reads("const v = req.nextUrl.searchParams.get('t');")).toBe(true);
    expect(reads('const sp = await searchParams;\nconst v = sp.t;')).toBe(true);
    expect(reads('const { token } = await searchParams;')).toBe(true);
    expect(reads("const v = url.searchParams.get('warehouse');")).toBe(false);
    expect(reads('const sp = await searchParams;\nconst v = sp.w;')).toBe(false);
  });

  it('a cached call or directive planted under a token segment, or in a layout above one, is found', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'token-route-guard-'));
    try {
      const app = path.join(root, 'app');
      const write = (rel: string, text: string) => {
        const full = path.join(root, rel);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, text);
      };
      write(
        'lib/kept.ts',
        "import { unstable_cache } from 'next/cache';\nexport const kept = unstable_cache(async () => 1, ['k']);\n",
      );
      write('lib/plain.ts', 'export const plain = async () => 1;\n');
      write(
        'app/x/[token]/page.tsx',
        "import { plain } from '@/lib/plain';\nexport default plain;\n",
      );
      write(
        'app/x/layout.tsx',
        "import { plain } from '../../lib/plain';\nexport default plain;\n",
      );
      write('app/y/page.tsx', "import { kept } from '@/lib/kept';\nexport default kept;\n");
      expect([...pairsUnder(app, root)]).toEqual([]);

      // Planted in the page under the token segment.
      write('app/x/[token]/page.tsx', "import { kept } from '@/lib/kept';\nexport default kept;\n");
      expect([...pairsUnder(app, root)]).toEqual(['app/x/[token]/page.tsx -> lib/kept.ts']);

      // Planted in the layout above it instead.
      write(
        'app/x/[token]/page.tsx',
        "import { plain } from '@/lib/plain';\nexport default plain;\n",
      );
      write('app/x/layout.tsx', "import { kept } from '../../lib/kept';\nexport default kept;\n");
      expect([...pairsUnder(app, root)]).toEqual(['app/x/layout.tsx -> lib/kept.ts']);

      // A page reading a token from its query string.
      write(
        'app/x/layout.tsx',
        "import { plain } from '../../lib/plain';\nexport default plain;\n",
      );
      write(
        'app/z/route.ts',
        "import { kept } from '@/lib/kept';\nexport async function GET(req: Request) {\n  const t = new URL(req.url).searchParams.get('t');\n  return Response.json({ t, v: await kept() });\n}\n",
      );
      expect([...pairsUnder(app, root)]).toEqual(['app/z/route.ts -> lib/kept.ts']);

      // A 'use cache: remote' function under the token segment instead.
      write('app/z/route.ts', 'export async function GET() {\n  return Response.json({});\n}\n');
      write(
        'lib/remote.ts',
        "export async function remote() {\n  'use cache: remote';\n  return 1;\n}\n",
      );
      write(
        'app/x/[token]/page.tsx',
        "import { remote } from '@/lib/remote';\nexport default remote;\n",
      );
      expect([...pairsUnder(app, root)]).toEqual(['app/x/[token]/page.tsx -> lib/remote.ts']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
