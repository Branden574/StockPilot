import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Guard (docket S84, migration 0568): a portal user row (customer_users) is
 * created and changed only by the server. The member's token holds no INSERT
 * and no UPDATE on the table, so any code that writes it with a member's own
 * client (`ctx.supabase`, a cookie client, the phone's client) would fail
 * with "permission denied" in production. Only the service-role client may
 * write: the receiver of `.from('customer_users')` must be a variable named
 * `admin` (the one createAdminClient() fills) before an insert, an upsert or
 * an update. A delete and a read may use the member's client.
 *
 * Reads every source file of the web app, the phone app, the shared packages
 * and the scripts, outside test files, so a later branch cannot bring the
 * member-client write back.
 */

const REPO = path.resolve(__dirname, '../../../..');
const ROOTS = ['apps/web/src', 'apps/web/scripts', 'apps/mobile', 'packages'];
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'build', '.expo', 'ios', 'android']);
const WRITES = new Set(['insert', 'upsert', 'update']);

function sources(dir: string, out: string[] = []): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) sources(full, out);
    else if (/\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\.|\.guard\.|\.d\.ts$/.test(name)) out.push(full);
  }
  return out;
}

/** The writes to customer_users in a source whose receiver is not `admin`: `file:line receiver.method`. */
export function memberWrites(name: string, src: string): string[] {
  if (!src.includes('customer_users')) return [];
  const file = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'from' &&
      node.arguments.length === 1 &&
      ts.isStringLiteralLike(node.arguments[0]!) &&
      (node.arguments[0] as ts.StringLiteralLike).text === 'customer_users'
    ) {
      // The chain after .from(...): the first method called on it.
      const access = node.parent;
      if (ts.isPropertyAccessExpression(access) && access.expression === node) {
        const method = access.name.text;
        const receiver = node.expression.expression;
        const isAdmin = ts.isIdentifier(receiver) && receiver.text === 'admin';
        if (WRITES.has(method) && !isAdmin) {
          const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
          found.push(`${name}:${line} ${receiver.getText(file)}.${method}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('customer_users is written only by the server', () => {
  it('no source writes it with a member client', () => {
    const files = ROOTS.flatMap((r) => sources(path.join(REPO, r)));
    expect(files.length).toBeGreaterThan(500);
    const found = files.flatMap((f) =>
      memberWrites(path.relative(REPO, f), readFileSync(f, 'utf8')),
    );
    expect(found).toEqual([]);
  });

  it('the invite writes it with the service-role client (the one write the app has)', () => {
    const rel = 'apps/web/src/server/services/customers.ts';
    const src = readFileSync(path.join(REPO, rel), 'utf8');
    expect(src).toMatch(/await admin\.from\('customer_users'\)\.upsert\(/);
    expect(memberWrites(rel, src)).toEqual([]);
  });

  it('control: a member client, a cookie client and a chained write are each seen', () => {
    const bad = `
      await this.ctx.supabase.from('customer_users').upsert({ a: 1 });
      await supabase.from('customer_users').insert({ a: 1 });
      await client.from('customer_users').update({ a: 1 }).eq('x', 1);
    `;
    expect(memberWrites('x.ts', bad).map((l) => l.replace(/^x\.ts:\d+ /, ''))).toEqual([
      'this.ctx.supabase.upsert',
      'supabase.insert',
      'client.update',
    ]);
    const fine = `
      await admin.from('customer_users').upsert({ a: 1 });
      await this.ctx.supabase.from('customer_users').delete().eq('x', 1);
      await supabase.from('customer_users').select('a');
    `;
    expect(memberWrites('y.ts', fine)).toEqual([]);
  });
});
