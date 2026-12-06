import * as fs from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Security invariant (docket S121): the app sends email-change links only for
 * a change it records as its own.
 *
 * The Auth server's pending email change does not say who asked for it, so
 * every path that mints email-change links goes through the app's own record
 * (public.email_change_requests, migration 0511):
 *
 *   1. email-change links are minted in one place: the only calls that ask
 *      the Auth server for an email-change link (generateLink with type
 *      email_change_current or email_change_new) are inside
 *      mintEmailChangeLinks in server/services/email-change.ts, and
 *      mintEmailChangeLinks is called from that file only;
 *   2. every function there that calls mintEmailChangeLinks writes the record
 *      (writeOwnRecord) before its first mint;
 *   3. every one of them except requestEmailChange (which mints for the
 *      address the person just asked for, after their password) asks
 *      startedHereFor before its first mint, so it never re-sends a change
 *      the app did not start.
 *
 * Read on the syntax tree: a comment or a string naming a function is never a
 * call. A new minting path fails here until it does the same.
 */

const SRC = path.resolve(__dirname, '..');
const SERVICE = path.join(SRC, 'server/services/email-change.ts');

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
}

function calleeName(call: ts.CallExpression): string | null {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return null;
}

function callsIn(node: ts.Node): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) out.push(n);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__fixtures__') continue;
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/u.test(entry.name) && !/\.test\.(ts|tsx)$/u.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** The email-change link type a generateLink call asks for, if it names one. */
function emailChangeLinkType(call: ts.CallExpression): string | null {
  if (calleeName(call) !== 'generateLink') return null;
  const arg = call.arguments[0];
  if (!arg || !ts.isObjectLiteralExpression(arg)) return 'unreadable';
  for (const prop of arg.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'type') {
      const v = prop.initializer;
      if (ts.isStringLiteralLike(v)) return v.text.startsWith('email_change') ? v.text : null;
      return 'unreadable';
    }
  }
  return null;
}

function enclosingFunctionName(node: ts.Node): string | null {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n)) return n.name?.text ?? null;
  }
  return null;
}

describe('email-change links are minted only for a change the app records as its own (S121)', () => {
  it('1. only mintEmailChangeLinks asks for email-change links, and only email-change.ts calls it', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const text = fs.readFileSync(file, 'utf8');
      if (!text.includes('generateLink') && !text.includes('mintEmailChangeLinks')) continue;
      const rel = path.relative(SRC, file);
      for (const call of callsIn(parse(file))) {
        const type = emailChangeLinkType(call);
        if (type !== null) {
          const where = enclosingFunctionName(call);
          if (file !== SERVICE || where !== 'mintEmailChangeLinks') {
            offenders.push(`${rel}: generateLink(${type}) in ${where ?? 'top level'}`);
          }
        }
        if (calleeName(call) === 'mintEmailChangeLinks' && file !== SERVICE) {
          offenders.push(`${rel}: calls mintEmailChangeLinks`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('2 and 3. every function that mints writes the record first, and (but the request) asks startedHereFor first', () => {
    const sf = parse(SERVICE);
    const minting: string[] = [];
    const problems: string[] = [];
    sf.forEachChild((node) => {
      if (!ts.isFunctionDeclaration(node) || !node.body || !node.name) return;
      const name = node.name.text;
      if (name === 'mintEmailChangeLinks') return;
      const calls = callsIn(node.body);
      const firstAt = (callee: string) =>
        calls.filter((c) => calleeName(c) === callee).map((c) => c.getStart(sf))[0] ?? null;
      const mint = firstAt('mintEmailChangeLinks');
      if (mint === null) return;
      minting.push(name);
      const write = firstAt('writeOwnRecord');
      if (write === null || write > mint)
        problems.push(`${name}: no writeOwnRecord before the mint`);
      if (name !== 'requestEmailChange') {
        const check = firstAt('startedHereFor');
        if (check === null || check > mint)
          problems.push(`${name}: no startedHereFor before the mint`);
      }
    });
    expect(problems).toEqual([]);
    // The guard reads something: today the request and the resend mint.
    expect(minting.sort()).toEqual(['requestEmailChange', 'resendEmailChange']);
  });
});
