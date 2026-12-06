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
 *   4. (S121 follow-up N2) every function that sets a password on an existing
 *      account (updateUser or admin updateUserById with a `password`) calls
 *      cancelEmailChangeAfterPasswordSet after it: the Auth server clears
 *      only a pending change's request time and tokens on a password change,
 *      so a change chosen by whoever knew the old password would otherwise
 *      survive it. createUser with a password makes a NEW account, which has
 *      no pending change: its callers are listed below so a new one is seen.
 *      An argument it cannot read (not an object literal, a spread, a key
 *      that is not a plain name) is reported, never skipped. Its limits: it
 *      checks that a cancel call comes later in the same function's TEXT,
 *      not on every return path (the early returns are held by the callers'
 *      unit tests); it sees calls by name (`x.updateUser(...)`), not
 *      `x['updateUser'](...)` or a raw request to the Auth server's API
 *      (none exists today).
 *
 * Read on the syntax tree: a comment or a string naming a function is never a
 * call. A new minting or password-setting path fails here until it does the
 * same.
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

/** Whether a call's argument at `index` is an object literal with a `password` property. */
function setsPassword(call: ts.CallExpression, index: number): boolean | 'unreadable' {
  const arg = call.arguments[index];
  if (!arg) return false;
  if (!ts.isObjectLiteralExpression(arg)) return 'unreadable';
  let sets = false;
  for (const p of arg.properties) {
    // A spread, or a key that is not a plain name ('password', ['password'],
    // [key]), may carry a password this reading cannot see: reported.
    if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) return 'unreadable';
    if (!ts.isIdentifier(p.name)) return 'unreadable';
    if (p.name.text === 'password') sets = true;
  }
  return sets;
}

/** The function declaration, method or named arrow a node is in (its name and node). */
function enclosingFunction(node: ts.Node): { name: string; node: ts.Node } | null {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) {
      return { name: n.name?.getText() ?? '(anonymous)', node: n };
    }
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isVariableDeclaration(n.parent)) {
      return { name: n.parent.name.getText(), node: n };
    }
  }
  return null;
}

describe('a password change cancels a pending email change (S121 N2)', () => {
  it('4a. a password argument it cannot read is reported, never skipped', () => {
    const first = (code: string) => {
      const sf = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true);
      return callsIn(sf)[0]!;
    };
    expect(setsPassword(first('updateUser({ password: v })'), 0)).toBe(true);
    expect(setsPassword(first('updateUser({ password })'), 0)).toBe(true);
    expect(setsPassword(first('updateUserById(id, { ban_duration: d })'), 1)).toBe(false);
    expect(setsPassword(first('updateUser({ ...changes })'), 0)).toBe('unreadable');
    expect(setsPassword(first("updateUser({ 'password': v })"), 0)).toBe('unreadable');
    expect(setsPassword(first("updateUserById(id, { ['password']: v })"), 1)).toBe('unreadable');
    expect(setsPassword(first('updateUser({ [key]: v })'), 0)).toBe('unreadable');
    expect(setsPassword(first('updateUser(attrs)'), 0)).toBe('unreadable');
  });

  it('4. every function that sets a password on an existing account cancels the pending email change after it', () => {
    const setters: string[] = [];
    const creators: string[] = [];
    const problems: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const text = fs.readFileSync(file, 'utf8');
      if (!/updateUser|updateUserById|createUser/u.test(text)) continue;
      const rel = path.relative(SRC, file);
      const sf = parse(file);
      for (const call of callsIn(sf)) {
        const name = calleeName(call);
        const index = name === 'updateUser' ? 0 : name === 'updateUserById' ? 1 : name === 'createUser' ? 0 : -1;
        if (index < 0) continue;
        const sets = setsPassword(call, index);
        if (sets === false) continue;
        const fn = enclosingFunction(call);
        const where = `${rel}: ${fn?.name ?? 'top level'}`;
        if (sets === 'unreadable') {
          problems.push(`${where}: ${name} with an argument this guard cannot read`);
          continue;
        }
        if (name === 'createUser') {
          creators.push(where);
          continue;
        }
        setters.push(where);
        const cancelAfter = fn
          ? callsIn(fn.node).some(
              (c) =>
                calleeName(c) === 'cancelEmailChangeAfterPasswordSet' &&
                c.getStart(sf) > call.getStart(sf),
            )
          : false;
        if (!cancelAfter) problems.push(`${where}: sets a password and never calls cancelEmailChangeAfterPasswordSet after it`);
      }
    }
    expect(problems).toEqual([]);
    // The guard reads something: today's three paths that set a password.
    expect(setters.sort()).toEqual([
      'server/actions/auth.ts: changePasswordAction',
      'server/actions/auth.ts: completePasswordResetAction',
      'server/services/platform/session-tools.ts: forceMemberPasswordReset',
    ]);
    // A new account has no pending email change: the invite sign-up only.
    expect(creators).toEqual(['server/actions/team.ts: acceptInviteWithSignupAction']);
  });
});
