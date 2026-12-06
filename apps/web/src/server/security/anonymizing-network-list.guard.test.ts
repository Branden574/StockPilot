// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * ONLY THE DAILY CRON CALLS THE LIST'S SOURCE (migration 0489's design):
 *   - server/security/anonymizing-network-list-refresh.ts is the one module
 *     that names the source's host, and the ssl-check cron route is the one
 *     module that imports it (its own test aside);
 *   - the instance-side module (anonymizing-network-list.ts), which every
 *     sign-in reaches, names no source and calls no fetch: it reads the
 *     stored copy only.
 * A new importer of the refresh module, or a second place that names the
 * host, fails here until this list is changed on purpose.
 */

const WEB_SRC = path.resolve(__dirname, '../..');
const REFRESH = 'server/security/anonymizing-network-list-refresh.ts';
const INSTANCE = 'server/security/anonymizing-network-list.ts';
const SOURCE_HOST = 'check.torproject.org';

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) out.push(full);
  }
  return out;
}

const files = sourceFiles(WEB_SRC).map((full) => ({
  rel: path.relative(WEB_SRC, full).split(path.sep).join('/'),
  text: readFileSync(full, 'utf8'),
}));
const isTest = (rel: string) => /\.test\.(ts|tsx)$/.test(rel);
/** The refresh module named in any import form: '...-refresh', '...-refresh.js' (or .ts, .mjs, .cjs, .tsx),
 *  in single, double or back quotes, so static and dynamic imports, require and template strings all count. */
const REFRESH_SPECIFIER = /anonymizing-network-list-refresh(\.[cm]?[jt]sx?)?['"`]/;

describe('the import pattern catches every form', () => {
  it.each([
    "import { x } from './anonymizing-network-list-refresh';",
    "import { x } from './anonymizing-network-list-refresh.js';",
    "import { x } from '@/server/security/anonymizing-network-list-refresh.ts';",
    'const m = require("./anonymizing-network-list-refresh");',
    "const m = await import('./anonymizing-network-list-refresh.mjs');",
    'const m = await import(`./anonymizing-network-list-refresh`);',
  ])('%s', (line) => {
    expect(REFRESH_SPECIFIER.test(line)).toBe(true);
  });

  it('but not the module name inside other words', () => {
    expect(REFRESH_SPECIFIER.test('anonymizing-network-list-refresh-notes')).toBe(false);
  });
});

describe("the list's source is called by the daily cron only", () => {
  it('only the ssl-check cron route imports the refresh module', () => {
    const importers = files
      .filter((f) => !isTest(f.rel) && f.rel !== REFRESH)
      .filter((f) => REFRESH_SPECIFIER.test(f.text))
      .map((f) => f.rel);
    expect(importers).toEqual(['app/api/cron/ssl-check/route.ts']);
  });

  it("only the refresh module names the source's host", () => {
    const naming = files
      .filter((f) => !isTest(f.rel))
      .filter((f) => f.text.includes(SOURCE_HOST))
      .map((f) => f.rel);
    expect(naming).toEqual([REFRESH]);
  });

  it('the instance-side module calls no fetch and imports no refresh', () => {
    const instance = files.find((f) => f.rel === INSTANCE);
    expect(instance).toBeDefined();
    expect(instance!.text).not.toMatch(/\bfetch\s*\(/);
    expect(instance!.text).not.toMatch(REFRESH_SPECIFIER);
    expect(instance!.text).not.toContain(SOURCE_HOST);
  });
});
