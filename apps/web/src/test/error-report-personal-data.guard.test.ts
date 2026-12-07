import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Error reports leave out personal data.
 *
 * A report (reportError, and the helpers that pass a context through to it)
 * goes to the server log and, when set, the alerts webhook. Its context
 * names the account through `userIdHash` (accountIdHash in
 * lib/auth/account-id-hash.ts, re-exported by lib/auth/passkey-bridge.ts),
 * never the raw user id, and never an address.
 *
 * WHAT WAS THERE: revokeAllSessionsForUser reported the raw user id; the
 * platform provision action reported the invited address three times and the
 * new owner's raw id once; three PO-import reports and the support route put
 * the raw user id into `userIdHash` itself; and a set of read-failure reports
 * (member checks, notifications, push, releases, an authenticator set-up
 * warning) carried the raw id in `extra`.
 *
 * SECOND ROUND: the account-status read of every request (lib/auth), account
 * deletion failures (web and phone), the platform account disable/re-enable
 * and permission-exception reports, the orphan-account deletes of an org
 * removal (`uid`) and the recovery-code pause carried the raw id in `extra`.
 *
 * HOW THIS GUARD WORKS (TypeScript syntax tree, so comments and strings never
 * count):
 *   1. Every non-test file under apps/web/src: a `userIdHash:` property must
 *      be a hash: a call of accountIdHash(...), a createHash(...) chain, a
 *      pass-through of another `.userIdHash`, or null/undefined (also as
 *      either side of `??` or both branches of `? :`).
 *   2. The files in REPORT_FILES: inside a reportError / unexpectedActionError
 *      / internalErrorResponse call, no `extra` property names an address or
 *      a raw user id (email, userId, newUserId, targetUserId, uid).
 *
 * IF THIS FAILS: report `userIdHash: accountIdHash(id)` instead of the id, and
 * drop an address (say what failed, never to whom).
 */

const WEB_SRC = path.resolve(__dirname, '..');

/** Files whose report extras were cleaned, as paths under apps/web/src. */
const REPORT_FILES = [
  'server/services/platform/sessions.ts',
  'server/actions/platform-admin.ts',
  'server/lib/current-member.ts',
  'server/lib/requester-contact.ts',
  'server/services/notifications.ts',
  'server/services/push.ts',
  'server/services/releases.ts',
  'server/actions/mfa.ts',
  // Second round.
  'lib/auth/account-status.ts',
  'server/actions/profile.ts',
  'app/api/v1/account/delete/route.ts',
  'server/services/platform/account-status.ts',
  'server/services/platform/permission-exceptions.ts',
  'server/actions/mfa-recovery.ts',
];

const REPORT_CALLS = new Set(['reportError', 'unexpectedActionError', 'internalErrorResponse']);
const PERSONAL_KEY = /e-?mail|^(new|target)?userid$|^uid$/i;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || full === path.join(WEB_SRC, 'test')) continue;
      out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function propName(node: ts.ObjectLiteralElementLike): string | null {
  if (!node.name) return null;
  if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) return node.name.text;
  return null;
}

function isHashValue(expr: ts.Expression): boolean {
  if (expr.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(expr) && expr.text === 'undefined') return true;
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === 'userIdHash') return true;
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
    return isHashValue(expr.left) && isHashValue(expr.right);
  }
  // id ? accountIdHash(id) : null
  if (ts.isConditionalExpression(expr)) {
    return isHashValue(expr.whenTrue) && isHashValue(expr.whenFalse);
  }
  if (ts.isCallExpression(expr)) {
    if (ts.isIdentifier(expr.expression) && expr.expression.text === 'accountIdHash') return true;
    // createHash('sha256').update(id).digest('hex').slice(0, 16)
    let inner: ts.Expression = expr;
    while (ts.isCallExpression(inner) || ts.isPropertyAccessExpression(inner)) {
      inner = inner.expression;
    }
    return ts.isIdentifier(inner) && inner.text === 'createHash';
  }
  return false;
}

function calleeName(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return null;
}

function rel(file: string, node: ts.Node, sf: ts.SourceFile): string {
  const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  return `${path.relative(WEB_SRC, file)}:${line}`;
}

describe('error reports leave out personal data', () => {
  it('every userIdHash in a report is a hash, never the raw id', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(WEB_SRC)) {
      const sf = parse(file);
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAssignment(node) && propName(node) === 'userIdHash' && !isHashValue(node.initializer)) {
          offenders.push(`${rel(file, node, sf)} ${node.initializer.getText(sf)}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });

  it.each(REPORT_FILES)('%s: no report extra names an address or a raw user id', (relPath) => {
    const file = path.join(WEB_SRC, relPath);
    const sf = parse(file);
    const offenders: string[] = [];
    let reportCalls = 0;
    const visitCall = (node: ts.Node) => {
      if (ts.isCallExpression(node) && REPORT_CALLS.has(calleeName(node) ?? '')) {
        reportCalls += 1;
        const inArgs = (n: ts.Node) => {
          if (ts.isPropertyAssignment(n) && propName(n) === 'extra' && ts.isObjectLiteralExpression(n.initializer)) {
            for (const p of n.initializer.properties) {
              const name = propName(p);
              if (name && PERSONAL_KEY.test(name)) offenders.push(`${rel(file, p, sf)} extra.${name}`);
            }
          }
          ts.forEachChild(n, inArgs);
        };
        node.arguments.forEach(inArgs);
      }
      ts.forEachChild(node, visitCall);
    };
    visitCall(sf);
    // The file still reports: the guard is reading the right calls.
    expect(reportCalls).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});
