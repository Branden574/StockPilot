import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { rewriteWebPath } from './web-path-rewrite';

/**
 * EVERY LINK A NOTIFICATION CAN CARRY MUST MAP TO A PHONE SCREEN.
 *
 * A notification's `link` is a WEB path (the same row links the web app), and
 * every phone door that opens one (a tapped push, the inbox, a stockpilot://
 * link) routes it through rewriteWebPath. A link nothing matches falls through
 * the /dashboard/* catch-all to Home: the person taps an alert about an order
 * and lands on the home screen. So a new notification link on the web has to
 * come with a rule here.
 *
 * Two checks:
 *   1. a table of the link shapes the web produces today and where each opens;
 *   2. a scan of the web code and the database migrations for the links
 *      written there as a LITERAL, each of which must open something other
 *      than Home (the one allowed exception is the dashboard's own front page,
 *      whose native twin is Home).
 *
 * WHAT THE SCAN SEES, AND WHAT IT DOES NOT. In the web code: only `link:`
 * followed directly by a quoted or template /dashboard path, in three folders
 * (webLinks below). In the migrations: only a quoted /dashboard/ path with no
 * query string (migrationLinks below). A link that comes from a constant, a
 * helper or a variable (`link: SOME_PATH`, `link: somePath(id)`, `link`), and
 * a database path that carries a query, are NOT seen. Each of those is covered
 * only by a row in the table, added by hand with the link. A passing scan
 * therefore does not show that every notification link maps.
 *
 * Pure routing: no device is needed to prove the map. That a tap actually
 * opens the screen with the app closed, in the background or in use is a
 * device check (docket B36).
 */

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const SHAPES: readonly (readonly [string, string])[] = [
  [`/dashboard/orders/${ID}`, `/order/${ID}`],
  [`/dashboard/orders/${ID}?focus=sign`, `/order/${ID}`],
  [`/dashboard/returns/${ID}?order=/dashboard/orders/${OTHER}`, `/returns/${ID}`],
  [`/dashboard/purchase-orders/${ID}`, `/po/${ID}`],
  ['/dashboard/purchase-orders', '/purchase-orders'],
  ['/dashboard/purchase-orders/recurring', '/recurring-pos'],
  [`/dashboard/inventory/${ID}`, `/item/${ID}`],
  ['/dashboard/inventory?stock=low&type=all', '/inventory'],
  [`/dashboard/maintenance/${ID}`, `/maintenance/${ID}`],
  [`/dashboard/cycle-counts/${ID}`, `/cycle-count/${ID}`],
  [`/dashboard/bundles/${ID}`, `/bundles/${ID}`],
  [`/dashboard/policies/${ID}`, `/policies/${ID}`],
  ['/dashboard/suppliers/risk', '/suppliers'],
  ['/dashboard/insights', '/notifications'],
];

describe('the link shapes the web writes into notifications', () => {
  it.each(SHAPES)('%s opens %s', (link, native) => {
    expect(rewriteWebPath(link)).toBe(native);
  });
});

const REPO = path.resolve(__dirname, '../../../..');

/** Every non-test .ts/.tsx/.sql file under `dir` (relative to the repo root). */
function sourceFiles(dir: string, extensions: readonly string[]): string[] {
  const root = path.join(REPO, dir);
  return (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => extensions.some((e) => f.endsWith(e)) && !/\.test\.tsx?$/.test(f))
    .map((f) => path.join(root, f));
}

/** The /dashboard paths written as a notification link in the web code: the
 *  value of a `link:` property, `${...}` filled with an id. */
function webLinks(): Map<string, string> {
  const found = new Map<string, string>();
  const dirs = ['apps/web/src/server', 'apps/web/src/app/api', 'apps/web/src/lib/notifications'];
  for (const dir of dirs) {
    for (const file of sourceFiles(dir, ['.ts', '.tsx'])) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/\blink:\s*[`'"](\/dashboard[^`'"]*)[`'"]/g)) {
        const link = m[1]!.replace(/\$\{[^}]*\}/g, ID);
        found.set(link, path.relative(REPO, file));
      }
    }
  }
  return found;
}

/** The /dashboard paths the database writes into notifications: a quoted
 *  prefix, with an id appended when the prefix ends in a slash. */
function migrationLinks(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of sourceFiles('supabase/migrations', ['.sql'])) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/'(\/dashboard\/[a-z0-9/_-]*)'\s*(\|\|)?/g)) {
      const prefix = m[1]!;
      const link = m[2] && prefix.endsWith('/') ? `${prefix}${ID}` : prefix;
      found.set(link, path.relative(REPO, file));
    }
  }
  return found;
}

describe('no notification link falls through to Home', () => {
  const scans: [string, Map<string, string>][] = [
    ['web code', webLinks()],
    ['migrations', migrationLinks()],
  ];

  it.each(scans)('the %s scan finds links (the scan is not vacuous)', (_name, links) => {
    expect(links.size).toBeGreaterThan(3);
  });

  it.each(scans)('every link in the %s opens a screen of its own', (_name, links) => {
    const homeBound = [...links]
      .filter(([link]) => link !== '/dashboard' && rewriteWebPath(link) === '/')
      .map(([link, file]) => `${link} (in ${file})`);
    expect(homeBound).toEqual([]);
  });
});
