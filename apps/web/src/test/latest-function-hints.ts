import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = join(__dirname, '../../../../supabase/migrations');

/**
 * The 22023 hints set by the LATEST definition of a public function: the last
 * migration file (name order) that contains its `create or replace function`
 * line, cut from that line to the next `create or replace function` (or the
 * end of the file).
 */
export function latestFunctionHints22023(name: string): string[] {
  const head = `create or replace function public.${name}(`;
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  let body: string | null = null;
  for (const f of files) {
    const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
    const start = sql.lastIndexOf(head);
    if (start === -1) continue;
    const rest = sql.slice(start + head.length);
    const next = rest.indexOf('create or replace function');
    body = next === -1 ? rest : rest.slice(0, next);
  }
  if (body === null) throw new Error(`no definition of ${name} found`);
  const hints = [...body.matchAll(/errcode\s*=\s*'22023'\s*,\s*hint\s*=\s*'([a-z_]+)'/g)].map((m) => m[1]!);
  if (hints.length === 0) throw new Error(`no 22023 hint read from ${name}`);
  return [...new Set(hints)].sort();
}
