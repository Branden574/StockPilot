// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { decodedSqlText, MIGRATION_FILE } from '@/test/migration-grants';

/**
 * The platform audit's words are one list in two places: the database's
 * check (public.platform_admin_audit_action_check, last set by a migration
 * that drops and adds it again) and the PlatformAuditAction type the console
 * writes and reads with (server/services/platform/audit.ts). A word only the
 * database has cannot be written or labelled by the app; a word only the app
 * has is refused at insert, so the console's record of that press is lost.
 *
 * This file reads the allowed words out of the NEWEST migration that adds the
 * check (as Postgres reads it: comments are not code, so a ROLLBACK block
 * written as comments never counts) and the string literals of the type out
 * of audit.ts's syntax tree, and compares them both ways.
 *
 * IF THIS FAILS: a migration changed the check, or the type changed. Make the
 * two lists the same in the same change (and give the audit page's
 * ACTION_LABEL its label). A newer migration that names the check in a form
 * this reader does not know fails here too: read it as `add constraint
 * platform_admin_audit_action_check check (action in ('word', ...))`.
 */

const WEB_SRC = path.resolve(__dirname, '../../..');
const REPO = path.resolve(WEB_SRC, '../../..');
const MIGRATIONS = path.join(REPO, 'supabase/migrations');
const AUDIT_TS = path.join(WEB_SRC, 'server/services/platform/audit.ts');

const CHECK = 'platform_admin_audit_action_check';
/** The add, as decodedSqlText spaces it: one space between tokens. */
const ADD = new RegExp(`\\badd constraint ${CHECK} check \\( action in \\(([^()]*)\\) \\)`, 'g');
const LITERAL = /'((?:[^']|'')*)'/g;

/** The words of the last add of the check in one file's code, or null when its code has none. */
function checkWordsIn(sql: string): string[] | null {
  const adds = [...decodedSqlText(sql).matchAll(ADD)];
  const last = adds.at(-1);
  if (!last) return null;
  return [...last[1]!.matchAll(LITERAL)].map((m) => m[1]!.replace(/''/g, "'"));
}

/** Whether one file's code names the check at all (an add, a drop, anything). */
function namesCheck(sql: string): boolean {
  return new RegExp(`\\b${CHECK}\\b`).test(decodedSqlText(sql));
}

interface NewestCheck {
  file: string;
  words: string[];
  /** Files after it whose code names the check in a form checkWordsIn does not read. */
  unread: string[];
}

function newestCheck(files: { file: string; sql: string }[]): NewestCheck | null {
  const sorted = [...files].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const words = checkWordsIn(sorted[i]!.sql);
    if (words) {
      const unread = sorted
        .slice(i + 1)
        .filter((f) => namesCheck(f.sql))
        .map((f) => f.file);
      return { file: sorted[i]!.file, words, unread };
    }
  }
  return null;
}

/** The string literals of an exported type alias, or the members that are not one. */
function unionWords(source: string, name: string): { words: string[]; other: string[] } {
  const file = ts.createSourceFile('audit.ts', source, ts.ScriptTarget.Latest, true);
  const words: string[] = [];
  const other: string[] = [];
  let found = false;
  file.forEachChild((node) => {
    if (!ts.isTypeAliasDeclaration(node) || node.name.text !== name) return;
    found = true;
    const members = ts.isUnionTypeNode(node.type) ? node.type.types : [node.type];
    for (const member of members) {
      if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) {
        words.push(member.literal.text);
      } else {
        other.push(member.getText(file));
      }
    }
  });
  if (!found) other.push(`no type alias ${name}`);
  return { words, other };
}

function migrationFiles(): { file: string; sql: string }[] {
  return readdirSync(MIGRATIONS)
    .filter((f) => MIGRATION_FILE.test(f))
    .map((f) => ({ file: f, sql: readFileSync(path.join(MIGRATIONS, f), 'utf8') }));
}

const missingFrom = (have: readonly string[], want: readonly string[]) =>
  want.filter((w) => !have.includes(w));
const repeated = (list: readonly string[]) => list.filter((w, i) => list.indexOf(w) !== i);

describe('the platform audit words: the database check and PlatformAuditAction agree', () => {
  const newest = newestCheck(migrationFiles());
  const typed = unionWords(readFileSync(AUDIT_TS, 'utf8'), 'PlatformAuditAction');

  it('finds the newest migration that adds the check, and no later file changes it in another form', () => {
    expect(newest).not.toBeNull();
    expect(newest!.words.length).toBeGreaterThan(0);
    expect(repeated(newest!.words)).toEqual([]);
    expect(newest!.unread).toEqual([]);
  });

  it('reads PlatformAuditAction as string literals only, each once', () => {
    expect(typed.other).toEqual([]);
    expect(typed.words.length).toBeGreaterThan(0);
    expect(repeated(typed.words)).toEqual([]);
  });

  it('every word the database accepts is a PlatformAuditAction', () => {
    expect(missingFrom(typed.words, newest!.words)).toEqual([]);
  });

  it('every PlatformAuditAction is a word the database accepts', () => {
    expect(missingFrom(newest!.words, typed.words)).toEqual([]);
  });
});

describe('the readers themselves', () => {
  const add = (words: string[]) =>
    `alter table public.platform_admin_audit add constraint ${CHECK} check (action in (${words
      .map((w) => `'${w}'`)
      .join(', ')}));`;

  it('a definition written as a comment is not read', () => {
    const sql = `${add(['a', 'b'])}\n-- ${add(['a'])}\n/* ${add(['z'])} */`;
    expect(checkWordsIn(sql)).toEqual(['a', 'b']);
    expect(checkWordsIn(`-- ${add(['a'])}`)).toBeNull();
  });

  it('the last add in a file wins, and the newest file wins', () => {
    expect(checkWordsIn(`${add(['a'])}\n${add(['a', 'b'])}`)).toEqual(['a', 'b']);
    const found = newestCheck([
      { file: '0002_b.sql', sql: add(['a', 'b']) },
      { file: '0001_a.sql', sql: add(['a']) },
      { file: '0003_c.sql', sql: 'create table public.other (id uuid);' },
    ]);
    expect(found).toEqual({ file: '0002_b.sql', words: ['a', 'b'], unread: [] });
  });

  it('a newer file that names the check in another form is reported', () => {
    const found = newestCheck([
      { file: '0001_a.sql', sql: add(['a']) },
      {
        file: '0002_b.sql',
        sql: `alter table public.platform_admin_audit drop constraint ${CHECK};`,
      },
    ]);
    expect(found?.unread).toEqual(['0002_b.sql']);
  });

  it('a member of the type that is not a string literal is reported', () => {
    const read = unionWords("export type T = 'a' | string | 'b';", 'T');
    expect(read).toEqual({ words: ['a', 'b'], other: ['string'] });
    expect(unionWords("export type U = 'a';", 'T').other).toEqual(['no type alias T']);
  });
});
