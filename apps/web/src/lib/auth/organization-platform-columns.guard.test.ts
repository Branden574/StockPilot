import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Security invariant: billing_notes, custom_price_cents and
 * custom_price_interval of public.organizations are read through the service
 * role only (migration 0620). The signed-in role (authenticated) holds SELECT
 * on the other 31 columns by name and on no whole-table grant, so, as a member:
 *   - a select that names one of the three is refused (42501);
 *   - a select of every column is refused too: select('*'), select() with no
 *     list, a RETURNING of every column, an embed written organizations(*).
 *
 * This guard fails when app code (web, phone, packages)
 *   1. names one of the three columns anywhere but the two platform services
 *      that read and write them with the service role client; or
 *   2. selects every column of organizations, from a table read or an embed.
 *
 * A new column of organizations needs its grant decided in its own migration
 * (docs/security/SECURITY-INVARIANTS.md); the pgTAP file of 0620 pins the list.
 */

const ROOT = path.resolve(__dirname, '../../../../..');
const SOURCE_DIRS = ['apps/web/src', 'apps/mobile/src', 'packages'];

const PLATFORM_COLUMN = /\b(billing_notes|custom_price_cents|custom_price_interval)\b/;

/** The files that read and write the three columns with the service role client. */
const PLATFORM_COLUMN_FILES: Record<string, string> = {
  'apps/web/src/server/services/platform/orgs.ts':
    'getOrgBillingState reads them with createAdminClient()',
  'apps/web/src/server/services/platform/billing.ts':
    'setBilling writes them with createAdminClient()',
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === '.next' || name === 'dist') return [];
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.(ts|tsx|js|mjs)$/.test(name) &&
      !/\.(test|spec)\.[tj]sx?$/.test(name) &&
      !/\.d\.ts$/.test(name)
      ? [full]
      : [];
  });
}

/** Comments out of the way: a rule written in a comment is not a read. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

/** Every select-all of a table read of organizations: [offset, snippet]. */
function selectAllReads(src: string): Array<[number, string]> {
  const found: Array<[number, string]> = [];
  const table = /from\(\s*['"`]organizations['"`]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = table.exec(src))) {
    const rest = src.slice(m.index + m[0].length);
    const end = rest.search(/;|\n\s*\n/);
    const chain = end >= 0 ? rest.slice(0, end) : rest.slice(0, 900);
    const selects = chain.matchAll(/\.select\(\s*([^)]*)\)/g);
    for (const s of selects) {
      const arg = s[1]!.trim();
      if (arg === '' || /^['"`]\s*\*\s*['"`]/.test(arg) || /^['"`][^'"`]*\*[^'"`]*['"`]/.test(arg)) {
        found.push([m.index, chain.slice(0, 80).replace(/\s+/g, ' ')]);
      }
    }
  }
  return found;
}

/** Every embed of organizations asking for every column: organizations(*), organizations:fk (*). */
function selectAllEmbeds(src: string): string[] {
  return [...src.matchAll(/organizations?\s*(?::\s*[a-z_]+)?\s*(?:!\s*[a-z_]+)?\s*\(\s*\*/g)].map((x) => x[0]);
}

describe('organizations: the platform billing columns are read through the service role only', () => {
  const all = SOURCE_DIRS.flatMap((d) => files(path.join(ROOT, d)));

  it('finds the source it scans (the control: the scan is not empty)', () => {
    expect(all.length).toBeGreaterThan(500);
    for (const rel of Object.keys(PLATFORM_COLUMN_FILES)) {
      expect(all.map((f) => path.relative(ROOT, f))).toContain(rel);
    }
  });

  it('no file names billing_notes, custom_price_cents or custom_price_interval outside the two platform services', () => {
    const offenders: string[] = [];
    for (const f of all) {
      const rel = path.relative(ROOT, f);
      if (rel in PLATFORM_COLUMN_FILES) continue;
      if (PLATFORM_COLUMN.test(stripComments(readFileSync(f, 'utf8')))) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it('the two platform services that name them use the service role client', () => {
    for (const rel of Object.keys(PLATFORM_COLUMN_FILES)) {
      const src = stripComments(readFileSync(path.join(ROOT, rel), 'utf8'));
      expect(src).toMatch(/createAdminClient\(\)/);
      expect(src).not.toMatch(/\bcreateClient\(\)/);
    }
  });

  it('no read of organizations selects every column (table read, RETURNING, or embed)', () => {
    const offenders: string[] = [];
    for (const f of all) {
      const src = stripComments(readFileSync(f, 'utf8'));
      const rel = path.relative(ROOT, f);
      for (const [, snippet] of selectAllReads(src)) offenders.push(`${rel}: ${snippet}`);
      for (const embed of selectAllEmbeds(src)) offenders.push(`${rel}: ${embed}`);
    }
    expect(offenders).toEqual([]);
  });

  it('control: the detectors see a select-all, an empty select, a RETURNING of all, an embed, and a named column', () => {
    expect(selectAllReads(`await supabase.from('organizations').select('*').eq('id', x);`)).toHaveLength(1);
    expect(selectAllReads(`await supabase.from('organizations').select().eq('id', x);`)).toHaveLength(1);
    expect(
      selectAllReads(`await supabase\n  .from('organizations')\n  .update({ name })\n  .eq('id', x)\n  .select('*');`),
    ).toHaveLength(1);
    expect(selectAllReads(`await supabase.from('organizations').select('id, name').eq('id', x);`)).toHaveLength(0);
    expect(selectAllEmbeds(`.select('role, organizations:organization_id (*)')`)).toHaveLength(1);
    expect(selectAllEmbeds(`.select('role, organizations:organization_id (name)')`)).toHaveLength(0);
    expect(PLATFORM_COLUMN.test(`select('id, billing_notes')`)).toBe(true);
    expect(PLATFORM_COLUMN.test(`select('id, name')`)).toBe(false);
  });
});
