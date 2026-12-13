/**
 * RECURRENCE GUARD (docket S35): the connect state of an accounting sign-in is
 * stored only as a digest, and a callback uses it up before it exchanges
 * anything.
 *
 * Read from the AST (comments never count):
 *  1. every app/api/integrations/<provider>/callback/route.ts imports and calls
 *     oauthStateAge, currentSessionBinding, oauthStateDigest,
 *     findStartedConnection, claimPendingConnection and
 *     activateClaimedConnection, and calls claimPendingConnection before its
 *     exchangeCode;
 *  2. outside server/connectors/oauth-state.ts and server/services/connections.ts
 *     no non-test file in apps/web/src names `oauth_state`;
 *  3. in connections.ts every `oauth_state` property written is null or the
 *     value of oauthStateDigest( (the call, or a const bound to it in the same
 *     function);
 *  4. the checkers fail on a copy of each callback with the claim removed or
 *     moved after the exchange, on a copy that names the column, and on a copy
 *     of connections.ts that writes the raw state.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const WEB_SRC = path.resolve(__dirname, '../..');
const CALLBACKS_DIR = path.join(WEB_SRC, 'app/api/integrations');
const CONNECTIONS = path.join(WEB_SRC, 'server/services/connections.ts');
const HELPER = path.join(WEB_SRC, 'server/connectors/oauth-state.ts');

const REQUIRED_CALLS = [
  'oauthStateAge',
  'currentSessionBinding',
  'oauthStateDigest',
  'findStartedConnection',
  'claimPendingConnection',
  'activateClaimedConnection',
] as const;

function parse(source: string): ts.SourceFile {
  return ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function walk(node: ts.Node, visit: (n: ts.Node) => void) {
  visit(node);
  ts.forEachChild(node, (c) => walk(c, visit));
}

/** Source offsets of every call to `name(` (a plain identifier callee). */
function callOffsets(sf: ts.SourceFile, name: string): number[] {
  const out: number[] = [];
  walk(sf, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) {
      out.push(n.getStart(sf));
    }
  });
  return out;
}

function importedFromHelper(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const st of sf.statements) {
    if (
      ts.isImportDeclaration(st) &&
      ts.isStringLiteral(st.moduleSpecifier) &&
      st.moduleSpecifier.text === '@/server/connectors/oauth-state' &&
      st.importClause?.namedBindings &&
      ts.isNamedImports(st.importClause.namedBindings)
    ) {
      for (const el of st.importClause.namedBindings.elements) names.add(el.name.text);
    }
  }
  return names;
}

/** Everything wrong with a callback's source; empty when it is as the rule asks. */
export function callbackProblems(source: string): string[] {
  const sf = parse(source);
  const problems: string[] = [];
  const imported = importedFromHelper(sf);
  for (const name of REQUIRED_CALLS) {
    if (!imported.has(name)) problems.push(`does not import ${name}`);
    if (callOffsets(sf, name).length === 0) problems.push(`does not call ${name}`);
  }
  const claim = callOffsets(sf, 'claimPendingConnection')[0];
  const exchanges = callOffsets(sf, 'exchangeCode');
  if (exchanges.length === 0) problems.push('does not call exchangeCode');
  if (claim !== undefined && exchanges.some((e) => e < claim)) {
    problems.push('exchanges the code before the state is claimed');
  }
  return problems;
}

/** Every `oauth_state` named in a file: a string literal, an identifier, a property name. */
export function namesOAuthState(source: string): boolean {
  let found = false;
  walk(parse(source), (n) => {
    if (
      (ts.isStringLiteralLike(n) && n.text.split(/[^a-z_]/).includes('oauth_state')) ||
      (ts.isIdentifier(n) && n.text === 'oauth_state')
    ) {
      found = true;
    }
  });
  return found;
}

/** Each `oauth_state:` written in connections.ts that is neither null nor a digest. */
export function rawStateWrites(source: string): string[] {
  const sf = parse(source);
  const bad: string[] = [];
  const isDigestCall = (e: ts.Expression) =>
    ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'oauthStateDigest';
  walk(sf, (n) => {
    if (!ts.isPropertyAssignment(n)) return;
    const key = ts.isIdentifier(n.name) || ts.isStringLiteral(n.name) ? n.name.text : '';
    if (key !== 'oauth_state') return;
    const v = n.initializer;
    if (v.kind === ts.SyntaxKind.NullKeyword || isDigestCall(v)) return;
    if (ts.isIdentifier(v)) {
      // A const of the enclosing function bound to oauthStateDigest(...).
      let fn: ts.Node | undefined = n;
      while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
      let ok = false;
      if (fn) {
        walk(fn, (d) => {
          if (
            ts.isVariableDeclaration(d) &&
            ts.isIdentifier(d.name) &&
            d.name.text === v.text &&
            d.initializer &&
            isDigestCall(d.initializer)
          ) {
            ok = true;
          }
        });
      }
      if (ok) return;
    }
    bad.push(v.getText(sf));
  });
  return bad;
}

function callbackFiles(): string[] {
  return readdirSync(CALLBACKS_DIR)
    .map((d) => path.join(CALLBACKS_DIR, d, 'callback/route.ts'))
    .filter((f) => {
      try {
        return statSync(f).isFile();
      } catch {
        return false;
      }
    });
}

function nonTestSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'node_modules') nonTestSources(full, out);
    } else if (/\.tsx?$/.test(name) && !/\.(test|guard\.test)\.tsx?$/.test(name) && !name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('the connect state is stored only as a digest and used up before the exchange', () => {
  const callbacks = callbackFiles();

  it('finds both accounting callbacks', () => {
    expect(callbacks.map((f) => path.basename(path.dirname(path.dirname(f)))).sort()).toEqual([
      'quickbooks',
      'sage_intacct',
    ]);
  });

  it.each(callbacks.map((f) => [path.basename(path.dirname(path.dirname(f))), f]))(
    '%s: the callback checks the state, claims it, and only then exchanges the code',
    (_name, file) => {
      expect(callbackProblems(readFileSync(file as string, 'utf8'))).toEqual([]);
    },
  );

  it('no other source file names the column', () => {
    const offenders = nonTestSources(WEB_SRC)
      .filter((f) => f !== HELPER && f !== CONNECTIONS)
      // The shared test fixtures are test code, as the *.test.ts files are.
      .filter((f) => !path.relative(WEB_SRC, f).startsWith(`test${path.sep}`))
      .filter((f) => namesOAuthState(readFileSync(f, 'utf8')))
      .map((f) => path.relative(WEB_SRC, f));
    expect(offenders).toEqual([]);
  });

  it('connections.ts writes only null or the digest', () => {
    expect(rawStateWrites(readFileSync(CONNECTIONS, 'utf8'))).toEqual([]);
  });

  describe('the checkers catch what they guard (mutation proof)', () => {
    it.each(callbacks.map((f) => [path.basename(path.dirname(path.dirname(f))), f]))(
      '%s: a callback with the claim removed, moved after the exchange, or naming the column fails',
      (_name, file) => {
        const source = readFileSync(file as string, 'utf8');

        const removed = source.replace('await claimPendingConnection(', 'await Promise.resolve(');
        expect(removed).not.toBe(source);
        expect(callbackProblems(removed)).toContain('does not call claimPendingConnection');

        const exchangeEarly = source.replace('    const now = new Date();', '    void exchangeCode(code as never);\n    const now = new Date();');
        expect(exchangeEarly).not.toBe(source);
        expect(callbackProblems(exchangeEarly)).toContain('exchanges the code before the state is claimed');

        const unchecked = source.replace('oauthStateAge(state, now)', "'fresh'");
        expect(callbackProblems(unchecked)).toContain('does not call oauthStateAge');

        expect(namesOAuthState(source + "\nconst x = { oauth_state: state };\n")).toBe(true);
        expect(namesOAuthState(source + "\nconst y = q.eq('oauth_state', state);\n")).toBe(true);
        expect(namesOAuthState(source)).toBe(false);
      },
    );

    it('connections.ts writing the raw state fails, and a digest const passes', () => {
      const source = readFileSync(CONNECTIONS, 'utf8');
      const raw = source.replace('oauth_state: stateDigest,', 'oauth_state: state,');
      expect(raw).not.toBe(source);
      expect(rawStateWrites(raw)).toEqual(['state']);
      const direct = source.replace('oauth_state: stateDigest,', 'oauth_state: crypto.randomUUID(),');
      expect(rawStateWrites(direct)).toEqual(['crypto.randomUUID()']);
      expect(rawStateWrites(source)).toEqual([]);
    });
  });
});
