// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Security invariant: the platform's pause of an API key (migration 0486) is
 * written by the database's own functions only, and the web keeps to the
 * rule (part-6x NOTES, CONTRACT section 9; QUESTIONS Q7).
 *
 *   1. No shipped web code writes a pause column (platform_paused_at,
 *      platform_paused_until, platform_paused_by): no object key of that name
 *      anywhere outside tests. The columns are read (in select lists) and
 *      written only by admin_pause_api_key, admin_release_api_key and
 *      admin_release_due_api_key_pauses; the database also refuses any other
 *      writer, this keeps the web from trying.
 *   2. No shipped web code writes a key's expiry, except the one release of a
 *      pause made the earlier way (organization-tools.ts#releaseEarlierPause),
 *      which goes once no such pause remains. In particular the console's
 *      pause no longer writes the expiry.
 *   3. No shipped web code deletes an API key.
 *   4. The three 0486 functions are called from exactly these places: the
 *      console's pause and release (behind checkPlatformAdmin with a fresh
 *      step-up) and the timed-release cron (behind the cron secret).
 *
 * Read on the source text of apps/web/src (tests left out). The self-test at
 * the bottom plants one of each wrong shape, so this cannot pass by reading
 * nothing.
 */

const SRC = path.resolve(__dirname, '..');

/** Every shipped .ts/.tsx file under apps/web/src (tests and test helpers left out), relative to it. */
function shippedFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === 'node_modules' || name === '__tests__') continue;
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(name)) continue;
      if (/\.test\.(ts|tsx)$/.test(name) || /\.d\.ts$/.test(name)) continue;
      out.push(path.relative(SRC, full).split(path.sep).join('/'));
    }
  };
  walk(SRC);
  return out.filter((f) => !f.startsWith('test/'));
}

/**
 * The name of the top-level function or const that holds `index` in `text`
 * (the nearest one above it that starts a line), so a call inside a local
 * helper is named by the function it belongs to.
 */
function holderAt(text: string, index: number): string {
  const before = text.slice(0, index);
  const re = /^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+)\s*=)/gm;
  let name = '(top)';
  for (const m of before.matchAll(re)) name = m[1] ?? m[2] ?? name;
  return name;
}

export interface Finding {
  rule: 'pause_column_write' | 'expiry_write' | 'key_delete' | 'pause_function_call';
  at: string;
}

/** The statement from a `.from('api_keys')` to its end (the next semicolon at depth 0). */
function chainFrom(text: string, start: number): string {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const c = text[i];
    if (c === '(' || c === '{' || c === '[') depth += 1;
    else if (c === ')' || c === '}' || c === ']') depth -= 1;
    else if (c === ';' && depth <= 0) return text.slice(start, i);
    if (depth < 0) return text.slice(start, i);
  }
  return text.slice(start);
}

export const PAUSE_FUNCTIONS = [
  'admin_pause_api_key',
  'admin_release_api_key',
  'admin_release_due_api_key_pauses',
] as const;

/** Every place the rule is broken in one file's text (`file` is its path under src). */
export function scan(file: string, text: string): Finding[] {
  const found: Finding[] = [];
  // 1. A pause column as an object key: `platform_paused_at:` or
  // `'platform_paused_at':`. A member of a type (`platform_paused_at: string |
  // null;`, a whole line ending in a semicolon) describes a read, not a write.
  for (const m of text.matchAll(/['"`]?\bplatform_paused_(?:at|until|by)['"`]?\??\s*:/g)) {
    const lineStart = text.lastIndexOf('\n', m.index ?? 0) + 1;
    const lineEnd = text.indexOf('\n', m.index ?? 0);
    const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
    if (/^\s*platform_paused_\w+\??\s*:\s*[\w\s|[\]<>]+;\s*$/.test(line)) continue;
    found.push({ rule: 'pause_column_write', at: `${file}#${holderAt(text, m.index ?? 0)}` });
  }
  // 2 and 3. Each api_keys chain: an expiry in a write's payload, or a delete.
  for (const m of text.matchAll(/\.from\(\s*['"`]api_keys['"`]\s*\)/g)) {
    const chain = chainFrom(text, m.index ?? 0);
    const at = `${file}#${holderAt(text, m.index ?? 0)}`;
    if (/\.(?:update|insert|upsert)\(\s*\{[^}]*\bexpires_at\b/.test(chain)) {
      found.push({ rule: 'expiry_write', at });
    }
    if (/\.delete\(/.test(chain)) found.push({ rule: 'key_delete', at });
  }
  // 4. A call of one of 0486's functions.
  for (const m of text.matchAll(/\.rpc\(\s*['"`](\w+)['"`]/g)) {
    if ((PAUSE_FUNCTIONS as readonly string[]).includes(m[1]!)) {
      found.push({
        rule: 'pause_function_call',
        at: `${file}#${holderAt(text, m.index ?? 0)}::${m[1]}`,
      });
    }
  }
  return found;
}

/** The only expiry write left: the release of a pause made the earlier way. */
const EXPIRY_WRITERS = ['server/services/platform/organization-tools.ts#releaseEarlierPause'];

/** Where each 0486 function is called, and nowhere else. */
const PAUSE_FUNCTION_CALLERS = [
  'app/api/cron/release-api-key-pauses/route.ts#GET::admin_release_due_api_key_pauses',
  'server/services/platform/organization-tools.ts#pauseOrgApiKey::admin_pause_api_key',
  'server/services/platform/organization-tools.ts#releaseOrgApiKey::admin_release_api_key',
];

describe("the platform's API key pause is the database's to write (0486)", () => {
  const files = shippedFiles();
  const findings = files.flatMap((f) => scan(f, readFileSync(path.join(SRC, f), 'utf8')));
  const of = (rule: Finding['rule']) =>
    findings
      .filter((x) => x.rule === rule)
      .map((x) => x.at)
      .sort();

  it('reads the real tree', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain('server/services/platform/organization-tools.ts');
    expect(files).toContain('app/api/cron/release-api-key-pauses/route.ts');
  });

  it('1. no shipped code writes a pause column', () => {
    expect(of('pause_column_write')).toEqual([]);
  });

  it("2. no shipped code writes a key's expiry, but the release of a pause made the earlier way", () => {
    expect(of('expiry_write')).toEqual(EXPIRY_WRITERS);
  });

  it('3. no shipped code deletes an API key', () => {
    expect(of('key_delete')).toEqual([]);
  });

  it('4. the three functions are called from the console pause, the console release and the cron, and nowhere else', () => {
    expect(of('pause_function_call')).toEqual([...PAUSE_FUNCTION_CALLERS].sort());
  });

  it("the console's pause writes no table: its function holds no api_keys chain at all", () => {
    const text = readFileSync(
      path.join(SRC, 'server/services/platform/organization-tools.ts'),
      'utf8',
    );
    const start = text.indexOf('export async function pauseOrgApiKey(');
    const end = text.indexOf('\nexport async function ', start + 1);
    expect(start).toBeGreaterThan(0);
    const body = text.slice(start, end);
    expect(body).not.toMatch(
      /\.from\(\s*['"`]api_keys['"`]\s*\)\s*\.(?:update|insert|upsert|delete)/,
    );
    expect(body).not.toMatch(/\.(?:update|insert|upsert|delete)\(/);
    expect(body).toContain("admin.rpc('admin_pause_api_key'");
  });
});

describe('self-test: each wrong shape is found', () => {
  const at = (text: string) => scan('planted.ts', text);

  it('a pause column in a payload, quoted or not, in any table write', () => {
    expect(
      at(
        `async function f() { await admin.from('api_keys').update({ platform_paused_at: null }).eq('id', id); }`,
      ),
    ).toEqual([{ rule: 'pause_column_write', at: 'planted.ts#f' }]);
    expect(
      at(`const g = () => admin.from('api_keys').upsert({ 'platform_paused_by': x });`),
    ).toEqual([{ rule: 'pause_column_write', at: 'planted.ts#g' }]);
    // A type member describes a read: not a write.
    expect(at(`const row = data as {\n  platform_paused_at: string | null;\n};`)).toEqual([]);
    // A read names the column in a select list: not a write.
    expect(
      at(`admin.from('api_keys').select('id, platform_paused_at, platform_paused_until');`),
    ).toEqual([]);
  });

  it('an expiry in an api_keys write, a delete, and a call of a pause function', () => {
    expect(
      at(
        `async function pauseIt() { await admin.from('api_keys').update({ expires_at: now }).eq('id', id); }`,
      ),
    ).toEqual([{ rule: 'expiry_write', at: 'planted.ts#pauseIt' }]);
    expect(
      at(`async function drop() { await admin.from( "api_keys" ).delete().eq('id', id); }`),
    ).toEqual([{ rule: 'key_delete', at: 'planted.ts#drop' }]);
    expect(
      at(`async function sneak() { await admin.rpc('admin_release_api_key', { p_org, p_key }); }`),
    ).toEqual([{ rule: 'pause_function_call', at: 'planted.ts#sneak::admin_release_api_key' }]);
    // Another table's expiry, and a revoke of a key, are not this rule's.
    expect(at(`admin.from('invitations').update({ expires_at: x }).eq('id', id);`)).toEqual([]);
    expect(at(`admin.from('api_keys').update({ revoked_at: now }).eq('id', id);`)).toEqual([]);
  });
});
