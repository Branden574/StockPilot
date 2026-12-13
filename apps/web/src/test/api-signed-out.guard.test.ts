// Re-pinned by feat/authenticator-code-prompt-on-database-refusals: an allowlisted route's session that owes its code gets no context (the 503 context_unavailable) when get_request_context gives no answer.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * The null-context answer (server/lib/api-signed-out.ts, lib/auth/api-refusal.ts):
 *
 *   - withApiContext marks two nulls on the request: `auth_unavailable` (the
 *     auth server gave no verdict on a token that may be good) and
 *     `account_disabled` (a verified identity whose account is disabled);
 *   - a route answers its null context through signedOutAnswer, which turns
 *     the first into a retryable 503 and adds `reason: 'account_disabled'` to
 *     the route's own 401 body for the second, and gives every other null the
 *     route's 401 unchanged.
 *
 * Read on the syntax tree over every non-test source file (a comment never
 * counts), three guards, each with plants that prove it can fail:
 *
 *   1. EVERY NULL CONTEXT GOES THROUGH IT. A file that builds its context
 *      (withApiContext, apiReadContext, apiContextGate) writes no 401 of its
 *      own, except the reviewed 401s below that answer something else, and a
 *      route that builds one answers through signedOutAnswer or one of the
 *      shared answers that call it, except the reviewed routes whose null
 *      context is no 401 at all. The shared answers write no 401 of their own.
 *   2. THE REQUEST IT WAS GIVEN. signedOutAnswer reads the mark of the request
 *      object it is handed, so every call hands it the enclosing function's own
 *      request parameter, by name.
 *   3. NO OTHER 401 GAINS THE FIELD. Only withApiContext marks a request (one
 *      `account_disabled`, two `auth_unavailable`, and one
 *      `organization_changed`: a call from a dashboard page drawn for another
 *      organization, lib/page-organization/header.ts, which signedOutAnswer
 *      answers as a 409 and never as a 401 with a field), only
 *      signedOutAnswer's module names the field's constant, and no route
 *      spells the word.
 */

const WEB_SRC = path.resolve(__dirname, '..');

const SOURCE_FILE = /\.(ts|tsx)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx)$/;

function sourceFiles(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const rel = path.relative(WEB_SRC, full).split(path.sep).join('/');
      if (statSync(full).isDirectory()) {
        if (name === 'node_modules' || name === '__mocks__' || rel === 'test') continue;
        walk(full);
      } else if (SOURCE_FILE.test(name) && !TEST_FILE.test(name)) {
        out.set(rel, readFileSync(full, 'utf8'));
      }
    }
  };
  walk(WEB_SRC);
  return out;
}

function parse(file: string, source: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function visitAll(sf: ts.SourceFile, fn: (n: ts.Node) => void): void {
  const visit = (n: ts.Node): void => {
    fn(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

/** Calls of a function by its plain name. */
function callsOf(sf: ts.SourceFile, names: ReadonlySet<string>): ts.CallExpression[] {
  const found: ts.CallExpression[] = [];
  visitAll(sf, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && names.has(n.expression.text)) {
      found.push(n);
    }
  });
  return found;
}

const CONTEXT_BUILDERS: ReadonlySet<string> = new Set([
  'withApiContext',
  'apiReadContext',
  'apiContextGate',
]);

const HELPER = 'signedOutAnswer';

/** The shared answers that hand their 401 to signedOutAnswer, by the file that defines each. */
const SHARED_ANSWERS: Readonly<Record<string, string>> = {
  manageUnauthenticated: 'server/lib/order-catalog-visibility-http.ts',
  submissionUnauthenticated: 'server/lib/order-submission-http.ts',
  storefrontUnauthenticated: 'server/lib/order-storefront-http.ts',
  verificationUnauthenticatedResponse: 'lib/verification/error-response.ts',
  bookReportUnauthenticatedResponse: 'lib/reports/book-order-totals/http.ts',
  reportExportUnauthenticated: 'lib/reports/export-errors.ts',
  returnsContext: 'app/api/v1/returns/http.ts',
  memberRequesterGate: 'app/api/v1/orders/[id]/return-request/http.ts',
};

/** 401s in files that build a context which answer something other than a null context. */
const REVIEWED_OTHER_401S: Readonly<Record<string, number>> = {
  // The deletion code's `gone`: the account went away after the context was built.
  'app/api/v1/account/delete/code/route.ts': 1,
  // The sign-in and sign-out records: a context whose session has no
  // verified session claims.
  'app/api/v1/auth/signed-in/route.ts': 1,
  'app/api/v1/auth/signed-out/route.ts': 1,
  // A service's `unauthenticated` refusal mapped to its status.
  'app/api/v1/po/[id]/receipts/route.ts': 1,
  'app/api/v1/po/[id]/receive-line/route.ts': 1,
  'app/api/v1/rentals/route.ts': 1,
};

/** Routes that build a context and answer its null with no 401 at all. */
const REVIEWED_NO_401_ROUTES: ReadonlySet<string> = new Set([
  // The browser error relay: a signed-out report is dropped with a 204.
  'app/api/client-error/route.ts',
  // The order hand-over: a caller who is no member answers the one not-found.
  'app/api/orders/sign/route.ts',
]);

/** The modules that define the context builders and the answer itself. */
const BUILDER_FILES: ReadonlySet<string> = new Set([
  'lib/auth/api-context.ts',
  'server/lib/api-read-context.ts',
  'server/lib/api-context-gate.ts',
  'server/lib/api-signed-out.ts',
]);

function numeric401s(sf: ts.SourceFile): number[] {
  const lines: number[] = [];
  visitAll(sf, (n) => {
    if (ts.isNumericLiteral(n) && n.text === '401') lines.push(lineOf(sf, n));
  });
  return lines;
}

/** GUARD 1. */
function everyNullFindings(web: Map<string, string>): string[] {
  const found: string[] = [];
  const shared = new Set(Object.keys(SHARED_ANSWERS));
  const sharedFiles = new Set(Object.values(SHARED_ANSWERS));
  for (const [file, src] of web) {
    if (BUILDER_FILES.has(file)) continue;
    const sf = parse(file, src);
    const builds = callsOf(sf, CONTEXT_BUILDERS).length > 0;
    if (!builds && !sharedFiles.has(file)) continue;
    const own = numeric401s(sf);
    const allowed = REVIEWED_OTHER_401S[file] ?? 0;
    if (own.length !== allowed) {
      found.push(`${file}: writes 401 at line(s) ${own.join(', ')}, reviewed ${allowed}`);
    }
    if (sharedFiles.has(file) && callsOf(sf, new Set([HELPER])).length === 0) {
      found.push(`${file}: a shared answer that does not call ${HELPER}`);
    }
    if (builds && file.startsWith('app/') && !REVIEWED_NO_401_ROUTES.has(file)) {
      const answers = callsOf(sf, new Set([HELPER, ...shared])).length;
      if (answers === 0)
        found.push(`${file}: builds a context and never answers through ${HELPER}`);
    }
  }
  return found;
}

/** The nearest enclosing function of a node. */
function enclosingFunction(n: ts.Node): ts.FunctionLikeDeclaration | null {
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p) && 'body' in p) return p as ts.FunctionLikeDeclaration;
  }
  return null;
}

/** GUARD 2. */
function ownRequestFindings(web: Map<string, string>): string[] {
  const found: string[] = [];
  for (const [file, src] of web) {
    if (file === 'server/lib/api-signed-out.ts' || !src.includes(HELPER)) continue;
    const sf = parse(file, src);
    for (const call of callsOf(sf, new Set([HELPER]))) {
      const arg = call.arguments[0];
      const fn = enclosingFunction(call);
      const param = fn?.parameters[0];
      if (
        !arg ||
        !ts.isIdentifier(arg) ||
        !param ||
        !ts.isIdentifier(param.name) ||
        param.name.text !== arg.text
      ) {
        found.push(
          `${file}:${lineOf(sf, call)}: ${HELPER} is not handed its function's own request`,
        );
      }
    }
  }
  return found;
}

/** GUARD 3. */
function fieldFindings(web: Map<string, string>): string[] {
  const found: string[] = [];
  const marks: string[] = [];
  for (const [file, src] of web) {
    const sf = parse(file, src);
    for (const call of callsOf(sf, new Set(['noteApiRefusal']))) {
      if (file !== 'lib/auth/api-context.ts') {
        found.push(`${file}:${lineOf(sf, call)}: marks a request`);
        continue;
      }
      const cause = call.arguments[1];
      marks.push(cause && ts.isStringLiteral(cause) ? cause.text : '(not a literal)');
    }
    visitAll(sf, (n) => {
      if (
        ts.isIdentifier(n) &&
        n.text === 'ACCOUNT_DISABLED_REFUSAL_REASON' &&
        file !== 'server/lib/api-signed-out.ts'
      ) {
        found.push(`${file}:${lineOf(sf, n)}: names ACCOUNT_DISABLED_REFUSAL_REASON`);
      }
      if (!file.startsWith('app/api/')) return;
      if (ts.isIdentifier(n) && n.text === 'SESSION_REVOKED_REASON_DISABLED') {
        found.push(`${file}:${lineOf(sf, n)}: names SESSION_REVOKED_REASON_DISABLED`);
      }
      if (ts.isStringLiteralLike(n) && n.text.includes('account_disabled')) {
        found.push(`${file}:${lineOf(sf, n)}: spells account_disabled`);
      }
    });
  }
  if (web.has('lib/auth/api-context.ts')) {
    const sorted = [...marks].sort();
    const expected = [
      'account_disabled',
      'auth_unavailable',
      'auth_unavailable',
      'auth_unavailable',
      'organization_changed',
    ];
    if (JSON.stringify(sorted) !== JSON.stringify(expected)) {
      found.push(
        `lib/auth/api-context.ts marks [${sorted.join(', ')}], reviewed [${expected.join(', ')}]`,
      );
    }
  }
  return found;
}

const SCAN = { timeout: 60_000 };

describe('the null-context answer', () => {
  const WEB = sourceFiles();

  it('scans the real tree', () => {
    expect(WEB.size).toBeGreaterThan(1000);
    expect(WEB.has('app/api/v1/me/permissions/route.ts')).toBe(true);
    expect(WEB.has('server/lib/api-signed-out.ts')).toBe(true);
    for (const file of Object.values(SHARED_ANSWERS)) expect(WEB.has(file), file).toBe(true);
    for (const file of Object.keys(REVIEWED_OTHER_401S)) expect(WEB.has(file), file).toBe(true);
    for (const file of REVIEWED_NO_401_ROUTES) expect(WEB.has(file), file).toBe(true);
  });

  it('guard 1: every null context is answered through signedOutAnswer', SCAN, () => {
    expect(everyNullFindings(WEB)).toEqual([]);
  });

  it('guard 2: each call hands it its own request', SCAN, () => {
    expect(ownRequestFindings(WEB)).toEqual([]);
  });

  it('guard 3: no other 401 gains the field', SCAN, () => {
    expect(fieldFindings(WEB)).toEqual([]);
  });

  it('the real tree has the calls the guards read', () => {
    let helperCalls = 0;
    for (const [file, src] of WEB) {
      if (src.includes(HELPER)) helperCalls += callsOf(parse(file, src), new Set([HELPER])).length;
    }
    // Well over a hundred routes answer through it; a scan that found none
    // would pass guard 2 for the wrong reason.
    expect(helperCalls).toBeGreaterThan(150);
  });

  it('plants: each guard fails on what it exists to catch', () => {
    const web = new Map<string, string>([
      [
        'app/api/v1/plant/route.ts',
        `export async function GET(req: Request) {
           const ctx = await withApiContext(req);
           if (!ctx) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
           return NextResponse.json({});
         }`,
      ],
      [
        'app/api/v1/plant-two/route.ts',
        `export async function GET(req: Request) {
           const read = await apiReadContext(req);
           if ('response' in read) return read.response;
           return Response.json({});
         }`,
      ],
      [
        'app/api/v1/plant-three/route.ts',
        `export async function POST(req: Request) {
           const ctx = await withApiContext(req);
           if (!ctx) return signedOutAnswer(new Request(req.url), { error: 'unauthenticated' });
           return Response.json({ reason: 'account_disabled' });
         }`,
      ],
      [
        'server/lib/order-storefront-http.ts',
        `export function storefrontUnauthenticated() { return storefrontJson({ error: 'unauthenticated' }, 401); }`,
      ],
      [
        'server/lib/elsewhere.ts',
        `export function mark(req: Request) { noteApiRefusal(req, 'account_disabled'); return ACCOUNT_DISABLED_REFUSAL_REASON; }`,
      ],
    ]);
    expect(everyNullFindings(web)).toEqual([
      'app/api/v1/plant/route.ts: writes 401 at line(s) 3, reviewed 0',
      'app/api/v1/plant/route.ts: builds a context and never answers through signedOutAnswer',
      'app/api/v1/plant-two/route.ts: builds a context and never answers through signedOutAnswer',
      'server/lib/order-storefront-http.ts: writes 401 at line(s) 1, reviewed 0',
      'server/lib/order-storefront-http.ts: a shared answer that does not call signedOutAnswer',
    ]);
    expect(ownRequestFindings(web)).toEqual([
      "app/api/v1/plant-three/route.ts:3: signedOutAnswer is not handed its function's own request",
    ]);
    expect(fieldFindings(web)).toEqual([
      'app/api/v1/plant-three/route.ts:4: spells account_disabled',
      'server/lib/elsewhere.ts:1: marks a request',
      'server/lib/elsewhere.ts:1: names ACCOUNT_DISABLED_REFUSAL_REASON',
    ]);
  });

  it('plant: a fifth mark in withApiContext, or a mark that is not a literal, fails guard 3', () => {
    const web = new Map([
      [
        'lib/auth/api-context.ts',
        `noteApiRefusal(req, 'account_disabled'); noteApiRefusal(req, 'auth_unavailable');
         noteApiRefusal(req, 'auth_unavailable'); noteApiRefusal(req, 'auth_unavailable');
         noteApiRefusal(req, 'organization_changed'); noteApiRefusal(req, cause);`,
      ],
    ]);
    expect(fieldFindings(web)).toEqual([
      'lib/auth/api-context.ts marks [(not a literal), account_disabled, auth_unavailable, auth_unavailable, auth_unavailable, organization_changed], reviewed [account_disabled, auth_unavailable, auth_unavailable, auth_unavailable, organization_changed]',
    ]);
  });
});
