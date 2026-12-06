import { createHash } from 'node:crypto';

import { decodedSqlText } from './migration-grants';

/**
 * How auto-response.guard.test.ts reads a migration for its tripwire (CONTRACT
 * section 6, as reviews S4 and R2 tightened it). Kept apart from the guard so
 * the allowlist's entries can be made by a script from the same code, never
 * by hand.
 *
 * tripwireText(): the file as Postgres reads it (migration-grants.ts's lexer:
 * comments gone, E'...', U&'...' and U&"..." decoded, dollar-quoted bodies read
 * as code), lower case, quotes off plain identifiers, `public.` dropped, and a
 * name built from pieces read as the one name: chr(n), concat() of constants
 * and 'a' || 'b'.
 *
 * dangerousForms(): what fails CLOSED whatever names a file uses, because a
 * statement of that kind can reach past a guard without writing its name.
 * Only the allowlist, by the file's sha256, excuses one.
 */

const quoted = (s: string) => `'${s.replace(/'/g, "''")}'`;
const unquoted = (lit: string) => lit.slice(1, -1).replace(/''/g, "'");
const LITERAL = "'(?:[^']|'')*'";

/** chr(n) as the one-character constant it makes (an invalid n is left as written). */
function chrAsConstant(_all: string, digits: string): string {
  const n = Number(digits);
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? quoted(String.fromCodePoint(n)) : _all;
}

/** The text the tripwire matches on. Throws (the lexer's MigrationScanError) when a file does not read. */
export function tripwireText(sql: string): string {
  return decodedSqlText(sql)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/"([a-z_][a-z0-9_]*)"/g, '$1')
    .replace(/\bpublic\s*\.\s*/g, '')
    .replace(/\bchr\s*\(\s*(\d+)\s*\)/g, chrAsConstant)
    .replace(
      new RegExp(`\\bconcat\\s*\\(\\s*(${LITERAL}(?:\\s*,\\s*${LITERAL})*)\\s*\\)`, 'g'),
      (_all, list: string) =>
        quoted((list.match(new RegExp(LITERAL, 'g')) ?? []).map(unquoted).join('')),
    )
    .replace(/'\s*\|\|\s*'/g, '');
}

/** The system catalogs a loop that builds statements would read to find its targets. */
const CATALOG =
  /\b(?:pg_tables|pg_class|pg_proc|pg_trigger|pg_namespace|pg_policies|pg_policy|pg_views|information_schema)\b/;
/** A PL/pgSQL EXECUTE of a string (not a trigger's EXECUTE FUNCTION, not GRANT EXECUTE ON). */
const DYNAMIC = /\bexecute\b(?! (?:function|procedure|on)\b)/;

/**
 * Where a statement can begin: the start, after `;`, a block's keyword, or
 * the first word of a quoted string (dynamic SQL). Not inside prose ("no grant
 * to anon" in a comment's text).
 */
const STATEMENT_START = String.raw`(?:^|[;'(]|\$[a-z0-9_]*\$|\b(?:begin|then|else|loop|execute|do)\b)\s*`;

/** A GRANT, where a statement begins, with no ON before its TO: one role granted to another. */
function grantsARole(statement: string): boolean {
  for (const m of statement.matchAll(new RegExp(`${STATEMENT_START}grant\\b`, 'g'))) {
    const rest = statement.slice((m.index ?? 0) + m[0].length);
    const to = /\bto\b/.exec(rest);
    if (to && !/\bon\b/.test(rest.slice(0, to.index))) return true;
  }
  return false;
}

/**
 * SET ROLE, SET SESSION AUTHORIZATION, or set_config('role', ...). An
 * UPDATE's `set role = ...` (a column named role) is not one.
 */
function switchesRole(statement: string): boolean {
  if (/\bset (?:(?:local|session) )?session authorization\b/.test(statement)) return true;
  if (/\bset_config\s*\(\s*'role'/.test(statement)) return true;
  for (const m of statement.matchAll(/\bset (?:(?:local|session) )?role\b/g)) {
    if (!/\bupdate\b/.test(statement.slice(0, m.index ?? 0))) return true;
  }
  return false;
}

/**
 * The fail-closed forms in a file's tripwireText(), each as a short phrase.
 * Empty when it has none.
 */
export function dangerousForms(n: string): string[] {
  const found = new Set<string>();
  if (/\b(?:disable trigger|enable (?:replica|always) trigger)\b/.test(n)) {
    found.add('disables a trigger or sets one to replica or always');
  }
  if (/session_replication_role/.test(n)) found.add('names session_replication_role');
  const blocks = [...n.matchAll(/(\$[a-z0-9_]*\$)([\s\S]*?)\1/g)].map((m) => m[2]!);
  const statements = n.split(';');
  if ([...blocks, ...statements].some((b) => DYNAMIC.test(b) && CATALOG.test(b))) {
    found.add('runs dynamic SQL beside a system catalog read');
  }
  if (
    statements.some(
      (st) =>
        grantsARole(st) ||
        /\balter group\b[^;]*\badd user\b/.test(st) ||
        /\bcreate (?:role|user|group)\b[^;]*\bin (?:role|group)\b/.test(st),
    )
  ) {
    found.add('grants a role to a role');
  }
  if (/\bbypassrls\b/.test(n)) found.add('names bypassrls');
  if (
    statements.some(
      (st) => /\b(?:create|alter) (?:role|user)\b/.test(st) && /\bsuperuser\b/.test(st),
    )
  ) {
    found.add('makes a superuser');
  }
  if (/\bevent trigger\b/.test(n)) found.add('creates, alters or drops an event trigger');
  if (statements.some(switchesRole)) found.add('switches role');
  return [...found];
}

/** The sha256 of a file's bytes, as the allowlist pins it. */
export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}
