// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Docket B17 step 2 (review S1): every literal address under /dashboard,
 * /platform or /onboarding in the app's source names a real page or route.
 *
 * WHY: app/(unmatched) has a catch-all under each of those prefixes (so an
 * unknown address is rendered per request, with the policy's nonce). With
 * `typedRoutes`, a catch-all makes every address under the prefix a valid
 * route type, so `tsc` no longer stops a Link, router.push or redirect to a
 * page that was renamed or deleted. This test does that job instead: it reads
 * the route tree (without the (unmatched) group) and checks every string
 * literal that starts with one of the prefixes, in every source file that is
 * not a test.
 *
 * How a literal is read: `${...}` is one path segment; the query and the
 * fragment are dropped; a trailing slash is a prefix (`startsWith('/platform/orgs/')`)
 * and passes when a real route lies under it; a `:name*` segment is the
 * proxy's matcher syntax and passes when the part before it is real. Comment
 * lines, text with spaces (a placeholder) and revalidatePath() arguments
 * (a cache key, not an address anyone is sent to) are not read.
 */

const SRC = path.resolve(__dirname, '..');
const APP = path.join(SRC, 'app');
const PREFIXES = ['/dashboard', '/platform', '/onboarding'] as const;

/**
 * The only literals allowed that match no route by the rules above, each
 * with why. Keep this tiny: a new entry is a deliberate edit.
 */
const ALLOWED: ReadonlyArray<{ file: string; target: string; why: string }> = [
  {
    file: '*',
    target: '/dashboard/reports/${}',
    why: 'each report is its own static folder under /dashboard/reports; a slug from the report registry picks one',
  },
  {
    file: 'components/settings/settings-nav.tsx',
    target: '/dashboard/settings/migrate',
    why: 'alsoActiveFor: an active-state prefix for /dashboard/settings/migrate/sage50, never a link',
  },
];

/** Each page's and route handler's address (groups and slots dropped), e.g. `/dashboard/inventory/[id]`. */
const ROUTES: string[] = [];

/** A regex for each page and route handler, from its folder path (groups and slots dropped). */
function routePatterns(): RegExp[] {
  const out: RegExp[] = [];
  const walk = (dir: string, segments: string[]) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === '(unmatched)') continue;
        walk(path.join(dir, entry.name), [...segments, entry.name]);
      } else if (/^(page|route)\.(t|j)sx?$/.test(entry.name)) {
        const kept = segments.filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@'));
        ROUTES.push(`/${kept.join('/')}`);
        const re = kept
          .map((s) => {
            if (/^\[\[\.\.\..+\]\]$/.test(s)) return '(?:/.*)?';
            if (/^\[\.\.\..+\]$/.test(s)) return '/.+';
            if (/^\[.+\]$/.test(s)) return '/[^/]+';
            return `/${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;
          })
          .join('');
        out.push(new RegExp(`^${re === '' ? '/' : re}$`));
      }
    }
  };
  walk(APP, []);
  return out;
}

const PATTERNS = routePatterns();

/** True when `target` (already read: no query, `${...}` as `${}`) names a real page or route. */
function isReal(target: string): boolean {
  const asPath = target.replace(/\$\{\}/g, 'x');
  if (asPath.endsWith('/') && asPath.length > 1) {
    // A prefix: real when some route lies under it.
    return ROUTES.some((r) => r.startsWith(asPath)) || PATTERNS.some((re) => re.test(`${asPath}x`));
  }
  const matcherAt = asPath.split('/').findIndex((s) => s.startsWith(':'));
  if (matcherAt > 0) return isReal(asPath.split('/').slice(0, matcherAt).join('/'));
  return PATTERNS.some((re) => re.test(asPath));
}

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.(t|j)sx?$/.test(entry.name) && !/\.(test|spec)\.|\.d\.ts$/.test(entry.name))
        out.push(p);
    }
  };
  walk(SRC);
  return out;
}

const LITERAL = /(['"`])(\/(?:dashboard|platform|onboarding)(?:[/?#][^'"`\n]*)?)\1/g;

interface Found {
  file: string;
  target: string;
}

/** Every literal target under the three prefixes in `text` (comment lines, placeholders and revalidatePath keys left out). */
function targetsIn(file: string, text: string): Found[] {
  const out: Found[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (/^(\/\/|\/\*|\*|\{\/\*)/.test(trimmed)) continue;
    for (const m of line.matchAll(LITERAL)) {
      const raw = m[2]!;
      if (/\s/.test(raw)) continue;
      if (/revalidatePath\(\s*$/.test(line.slice(0, m.index))) continue;
      const target = raw.replace(/\$\{[^}]*\}/g, '${}').split(/[?#]/, 1)[0]!;
      out.push({ file, target });
    }
  }
  return out;
}

function allowed(found: Found): boolean {
  return ALLOWED.some(
    (a) => (a.file === '*' || a.file === found.file) && a.target === found.target,
  );
}

describe('B17 review S1: literal links under the signed-in prefixes name real pages', () => {
  it('reads the real route tree, without the (unmatched) catch-alls', () => {
    expect(PATTERNS.length).toBeGreaterThan(300);
    expect(isReal('/dashboard/inventory/${}/edit')).toBe(true);
    expect(isReal('/dashboard')).toBe(true);
    expect(isReal('/platform/orgs/')).toBe(true);
    expect(isReal('/dashboard/:path*')).toBe(true);
    // What the catch-all would have accepted, and typedRoutes now does.
    expect(isReal('/dashboard/no-such-page')).toBe(false);
    expect(isReal('/dashboard/inventory/${}/no-such-tab')).toBe(false);
    expect(isReal('/platform/no-such-page')).toBe(false);
    expect(isReal('/onboarding/no-such-page')).toBe(false);
    expect(isReal('/dashboard/no-such-prefix/')).toBe(false);
  });

  it('every literal target in the source is a real page or route (or on the tiny allow-list)', () => {
    const found = sourceFiles().flatMap((f) =>
      targetsIn(path.relative(SRC, f), readFileSync(f, 'utf8')),
    );
    // The scan reads the app's links, not nothing.
    expect(found.length).toBeGreaterThan(500);
    for (const prefix of PREFIXES)
      expect(found.some((f) => f.target.startsWith(prefix))).toBe(true);
    const dead = found
      .filter((f) => !isReal(f.target) && !allowed(f))
      .map((f) => `${f.file}: ${f.target}`);
    expect(dead).toEqual([]);
  });

  it('every allow-list entry is still used', () => {
    const found = sourceFiles().flatMap((f) =>
      targetsIn(path.relative(SRC, f), readFileSync(f, 'utf8')),
    );
    for (const a of ALLOWED) {
      expect(
        found.some(
          (f) =>
            (a.file === '*' || a.file === f.file) && f.target === a.target && !isReal(f.target),
        ),
        a.target,
      ).toBe(true);
    }
  });
});
