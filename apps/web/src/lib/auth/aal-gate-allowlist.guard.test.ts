import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';


/**
 * Security invariant (docket S6, slice S6h): the Data API calls a session that
 * owes its authenticator code may make are the ones the database's request
 * function lets through (the mirror in this file), and no
 * member-client call reachable from a route that answers before the code, or
 * from an action the code page runs, falls off it unseen.
 *
 *   1. PARITY. The mirror equals the allowlist in the newest migration that
 *      defines gate.aal2_pre_request(): its functions, its table reads, its
 *      table deletes. A later migration that changes the list fails here until
 *      the mirror says the same.
 *   2. REACH. From each entry point (the routes on AAL1_ROUTES in
 *      api-step-up.guard.test.ts, and the files the code page's actions and
 *      sign-in live in), over the files it imports, every call of the form
 *      <client>.rpc('name') and <client>.from('name') on a client that is not
 *      the service-role client (a receiver naming admin or service) is
 *      checked against the mirror. A call that is not on it must be listed in
 *      OFF_THE_LIST with the reason it is acceptable, or the test fails with
 *      the call's file and line. A listed entry that no longer exists fails
 *      too, so the list cannot go stale.
 *
 * The reading is by files imported, not by function: a file an entry point
 * imports counts whole, so OFF_THE_LIST holds calls that are only reachable by
 * import as well as calls the entry point makes. The reason says which.
 */

// ── The mirror ──────────────────────────────────────────────────────────────

/**
 * A mirror, in TypeScript, of what the database's request function
 * (gate.aal2_pre_request, migration 0577) lets through for a session that owes
 * its authenticator code: the Data API calls such a session may make.
 *
 * It exists for one reader, this file's guard, which checks
 * every member-client call reachable from a route that answers before the code
 * (allowStepUpPending) or from an action the code page runs against this list,
 * so a new call there is seen before the database refuses it. No application
 * code reads it, and changing it changes nothing in the database: the guard's
 * parity test fails when this list and the migration's differ.
 *
 *   functions   any verb: /rpc/<name>
 *   reads       GET and HEAD of a table
 *   deletes     DELETE of a table
 *
 * The migration allows /rpc/revoke_my_other_sessions at this layer; the
 * function itself refuses a session that owes its code (0579), so a call of
 * it from such a session still ends in the 42501 with the hint aal2_required.
 * The mirror says what the request function says.
 */

// Re-pinned by 0614: /rpc/revoke_my_other_sessions is off the request function's list (the comments above describe the stage before it); each call of it below is refused by the function itself (0579) for a session that owes its code, or runs after the rule is met.
const AAL1_ALLOWED_FUNCTIONS: readonly string[] = [
  'get_request_context',
  'consume_mfa_recovery_code',
  'list_my_sessions',
];

const AAL1_ALLOWED_TABLE_READS: readonly string[] = [
  'user_profiles',
  'organization_members',
  'user_onboarding',
  'user_appearance',
];

const AAL1_ALLOWED_TABLE_DELETES: readonly string[] = ['push_tokens'];

type MemberCall =
  | { kind: 'rpc'; name: string }
  | { kind: 'from'; name: string; verb: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'UNKNOWN' };

/** Whether the request function lets this call through for a session that owes its code. */
function allowedBeforeTheCode(call: MemberCall): boolean {
  if (call.kind === 'rpc') return AAL1_ALLOWED_FUNCTIONS.includes(call.name);
  if (call.verb === 'GET') return AAL1_ALLOWED_TABLE_READS.includes(call.name);
  if (call.verb === 'DELETE') return AAL1_ALLOWED_TABLE_DELETES.includes(call.name);
  return false;
}

const WEB_SRC = path.resolve(__dirname, '../..');
const MIGRATIONS = path.resolve(WEB_SRC, '../../../supabase/migrations');

// ── 1. Parity with the request function ─────────────────────────────────────

interface MigrationList {
  file: string;
  functions: string[];
  reads: string[];
  deletes: string[];
}

/** The allowlist literals of the newest migration that defines the request function. */
function readMigrationList(dir: string = MIGRATIONS): MigrationList {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  let found: { file: string; text: string } | null = null;
  for (const file of files) {
    const text = readFileSync(path.join(dir, file), 'utf8');
    if (/create\s+(or\s+replace\s+)?function\s+gate\.aal2_pre_request\s*\(/i.test(text)) {
      found = { file, text };
    }
  }
  if (!found) throw new Error('no migration defines gate.aal2_pre_request()');
  const body = found.text.slice(found.text.search(/create\s+(or\s+replace\s+)?function\s+gate\.aal2_pre_request/i));
  const literals = (s: string) => [...s.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
  const fn = /v_path\s+in\s*\(([^)]*\/rpc\/[^)]*)\)/.exec(body);
  const reads = /v_method\s+in\s*\(\s*'GET'\s*,\s*'HEAD'\s*\)\s+and\s+v_path\s+in\s*\(([^)]*)\)/.exec(body);
  const del = /v_method\s*=\s*'DELETE'\s+and\s+v_path\s*=\s*'([^']+)'/.exec(body);
  if (!fn || !reads || !del) {
    throw new Error(`${found.file}: the allowlist of gate.aal2_pre_request() is not in the shape this guard reads`);
  }
  const strip = (p: string) => p.replace(/^\/(rpc\/)?/, '');
  return {
    file: found.file,
    functions: literals(fn[1]!).map(strip),
    reads: literals(reads[1]!).map(strip),
    deletes: [strip(del[1]!)],
  };
}

describe("the mirror of the request function's allowlist", () => {
  it('equals the list in the newest migration that defines the function', () => {
    const m = readMigrationList();
    expect([...AAL1_ALLOWED_FUNCTIONS].sort(), m.file).toEqual([...m.functions].sort());
    expect([...AAL1_ALLOWED_TABLE_READS].sort(), m.file).toEqual([...m.reads].sort());
    expect([...AAL1_ALLOWED_TABLE_DELETES].sort(), m.file).toEqual([...m.deletes].sort());
  });

  it('allows what the function allows and nothing near it', () => {
    expect(allowedBeforeTheCode({ kind: 'rpc', name: 'get_request_context' })).toBe(true);
    expect(allowedBeforeTheCode({ kind: 'rpc', name: 'revoke_my_session' })).toBe(false);
    expect(allowedBeforeTheCode({ kind: 'from', name: 'user_profiles', verb: 'GET' })).toBe(true);
    expect(allowedBeforeTheCode({ kind: 'from', name: 'user_profiles', verb: 'PATCH' })).toBe(false);
    expect(allowedBeforeTheCode({ kind: 'from', name: 'user_appearance', verb: 'POST' })).toBe(false);
    expect(allowedBeforeTheCode({ kind: 'from', name: 'push_tokens', verb: 'DELETE' })).toBe(true);
    expect(allowedBeforeTheCode({ kind: 'from', name: 'push_tokens', verb: 'GET' })).toBe(false);
    expect(allowedBeforeTheCode({ kind: 'from', name: 'organizations', verb: 'GET' })).toBe(false);
    expect(allowedBeforeTheCode({ kind: 'from', name: 'user_profiles', verb: 'UNKNOWN' })).toBe(false);
  });
});

// ── 2. What the entry points can reach ──────────────────────────────────────

/** Routes that answer before the code: AAL1_ROUTES in api-step-up.guard.test.ts. */
const ROUTE_ENTRIES = [
  'app/api/client-error/route.ts',
  'app/api/v1/auth/signed-in/route.ts',
  'app/api/v1/auth/signed-out/route.ts',
];

/** The code page and the files its actions and the sign-in live in. */
const ACTION_ENTRIES = [
  'app/(auth)/signin/mfa/page.tsx',
  'server/actions/mfa.ts',
  'server/actions/mfa-recovery.ts',
  'server/actions/auth.ts',
];

interface Found {
  file: string;
  line: number;
  call: MemberCall | { kind: 'rpc' | 'from'; name: '(not a literal)'; verb?: undefined };
}

const SERVICE_RECEIVER = /admin|service/i;
/** `.from` of the language and the platform, which is not a database read. */
const NOT_A_CLIENT = /^(Array|Buffer|Object|String|Number|Set|Map|Date|Promise|JSON|Math|Symbol|ArrayBuffer|(Int|Uint|Float|BigInt|BigUint)\w*Array|Intl\.\w+)$/;
/** A receiver that reads like a Supabase client, for a call whose name is not a literal. */
const CLIENT_LIKE = /supabase|client|member|ctx/i;

function resolveImport(from: string, spec: string): string | null {
  let target: string;
  if (spec.startsWith('@/')) target = spec.slice(2);
  else if (spec.startsWith('.')) target = path.posix.join(path.posix.dirname(from), spec);
  else return null;
  target = path.posix.normalize(target).replace(/\.(ts|tsx)$/, '');
  for (const tail of ['.ts', '.tsx', '/index.ts', '/index.tsx']) {
    if (existsSync(path.join(WEB_SRC, target + tail))) return target + tail;
  }
  return null;
}

function verbOf(call: ts.CallExpression): 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'UNKNOWN' {
  // from('t').select(...) / .insert / .upsert / .update / .delete, possibly chained.
  let node: ts.Node = call;
  while (
    node.parent &&
    ts.isPropertyAccessExpression(node.parent) &&
    node.parent.expression === node &&
    node.parent.parent &&
    ts.isCallExpression(node.parent.parent)
  ) {
    const method = node.parent.name.text;
    if (method === 'select') return 'GET';
    if (method === 'insert' || method === 'upsert') return 'POST';
    if (method === 'update') return 'PATCH';
    if (method === 'delete') return 'DELETE';
    node = node.parent.parent;
  }
  return 'UNKNOWN';
}

/** The member-client calls in one source text. A receiver naming admin or service is the service role. */
function memberCallsIn(file: string, text: string): Found[] {
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: Found[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const method = n.expression.name.text;
      const receiver = n.expression.expression.getText(sf);
      if (
        (method === 'rpc' || method === 'from') &&
        !SERVICE_RECEIVER.test(receiver) &&
        !NOT_A_CLIENT.test(receiver)
      ) {
        const first = n.arguments[0];
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        if (first && ts.isStringLiteralLike(first)) {
          out.push({
            file,
            line,
            call:
              method === 'rpc'
                ? { kind: 'rpc', name: first.text }
                : { kind: 'from', name: first.text, verb: verbOf(n) },
          });
        } else if (first && CLIENT_LIKE.test(receiver)) {
          out.push({ file, line, call: { kind: method, name: '(not a literal)' } });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Every source file the entry points import, directly or not, tests and type files left out. */
function reachableFiles(entries: readonly string[]): string[] {
  const seen = new Set<string>();
  const stack = [...entries];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const sf = ts.createSourceFile(
      file,
      readFileSync(path.join(WEB_SRC, file), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    for (const st of sf.statements) {
      if (
        (ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) &&
        st.moduleSpecifier &&
        ts.isStringLiteral(st.moduleSpecifier)
      ) {
        const next = resolveImport(file, st.moduleSpecifier.text);
        if (next && !/\.(test|guard\.test)\.tsx?$/.test(next) && !next.startsWith('types/')) stack.push(next);
      }
    }
  }
  return [...seen].sort();
}

const keyOf = (f: Found) =>
  `${f.file} ${f.call.kind}:${f.call.name}${f.call.kind === 'from' ? ` ${f.call.verb}` : ''}`;

/** The calls that are not on the mirror, in the files the entries reach. */
function offTheList(entries: readonly string[]): Found[] {
  const found: Found[] = [];
  for (const file of reachableFiles(entries)) {
    for (const f of memberCallsIn(file, readFileSync(path.join(WEB_SRC, file), 'utf8'))) {
      if (f.call.name === '(not a literal)' || !allowedBeforeTheCode(f.call as MemberCall)) found.push(f);
    }
  }
  return found;
}

const FALLBACK = 'The separate reads behind get_request_context. Refused for a session that owes its code, by design (plan 6.3): the route answers 503 context_unavailable before them (api-context.ts).';
const IMPORT_ONLY = 'Reached by import only: an action or a page of the dashboard, which the code gate sends a session that owes its code away from before it runs.';
const SESSION_FUNCTIONS = 'The sessions page and sign-out actions, behind the code gate; the database refuses a session that owes its code (0579).';

/**
 * Calls off the mirror that are acceptable, by file, call and verb (no line, so
 * a moved line does not fail). Each says why. Anything new is a finding.
 */
const OFF_THE_LIST: Record<string, string> = {
  'app/api/v1/auth/signed-out/route.ts rpc:revoke_my_other_sessions': 'A phone\'s Sign out at the code screen: refused for a session that owes its code (0579); the route records revoke_error and answers ok.',
  'server/actions/auth.ts rpc:revoke_my_other_sessions': 'The fallback of the sign-out action when the Auth server call fails: refused for a session that owes its code (0579); the answer is \'failed\', which that action already handles.',
  'server/actions/mfa-recovery.ts rpc:revoke_my_other_sessions': 'The fallback after a recovery code was accepted, run after every factor of the account is removed, so the session meets the rule.',
  'server/security/passkeys.ts rpc:revoke_my_other_sessions': 'The fallback after a passkey is removed, from a session that has signed in with the passkey (raised to the second level); a session that owes its code is refused (0579) and the failure is reported.',
  'server/services/sessions.ts rpc:revoke_my_other_sessions': SESSION_FUNCTIONS,
  'lib/auth/api-context.ts from:organizations GET': FALLBACK,
  'lib/auth/api-context.ts from:organization_modules GET': FALLBACK,
  'lib/auth/effective-permissions.ts from:role_permission_overrides GET': FALLBACK,
  'lib/auth/effective-permissions.ts from:user_permission_overrides GET': FALLBACK,
  'lib/auth/warehouse.ts from:warehouses GET': IMPORT_ONLY,
  'lib/auth/warehouse.ts from:user_warehouse_assignments GET': IMPORT_ONLY,
  'lib/dashboard/request-cache.ts from:organizations GET': IMPORT_ONLY,
  'lib/dashboard/request-cache.ts from:warehouses GET': IMPORT_ONLY,
  'lib/dashboard/request-cache.ts from:organization_modules GET': IMPORT_ONLY,
  'server/actions/mfa-recovery.ts rpc:generate_mfa_recovery_codes': IMPORT_ONLY,
  'server/actions/mfa-recovery.ts from:mfa_recovery_codes GET': IMPORT_ONLY,
  'server/actions/mfa.ts from:organizations GET': IMPORT_ONLY,
  'server/actions/mfa.ts from:organizations PATCH': IMPORT_ONLY,
  'server/services/context.ts from:organizations GET': IMPORT_ONLY,
  'server/services/context.ts from:(not a literal) undefined': IMPORT_ONLY,
  'server/services/integration-events.ts from:integration_endpoints GET': IMPORT_ONLY,
  'server/services/integration-events.ts from:integration_endpoints POST': IMPORT_ONLY,
  'server/services/integration-events.ts from:integration_endpoints PATCH': IMPORT_ONLY,
  'server/services/integration-events.ts from:integration_endpoints DELETE': IMPORT_ONLY,
  'server/services/sessions.ts rpc:set_my_session_name': SESSION_FUNCTIONS,
  'server/services/sessions.ts rpc:revoke_my_session': SESSION_FUNCTIONS,
};

describe('member-client calls reachable before the code', () => {
  const entries = [...ROUTE_ENTRIES, ...ACTION_ENTRIES];

  it('the entry points exist', () => {
    for (const e of entries) expect(existsSync(path.join(WEB_SRC, e)), e).toBe(true);
  });

  it('every call off the mirror is reviewed, and every review is still a call', () => {
    const found = offTheList(entries);
    const keys = new Set(found.map(keyOf));
    const unreviewed = found.filter((f) => !(keyOf(f) in OFF_THE_LIST));
    expect(
      unreviewed.map((f) => `${f.file}:${f.line} ${keyOf(f)}`),
      'a member-client call reachable before the code that the request function does not allow',
    ).toEqual([]);
    expect(
      Object.keys(OFF_THE_LIST).filter((k) => !keys.has(k)),
      'a reviewed call that is no longer there',
    ).toEqual([]);
  });

  describe('the reading itself', () => {
    it('finds a call off the list, with its line, and not a service-role one', () => {
      const text = [
        "const a = await supabase.from('organizations').select('id');",
        "const b = await admin.from('organizations').select('id');",
        "const c = await ctx.supabase.rpc('approve_partial', {});",
        "const d = await createAdminClient().rpc('approve_partial', {});",
      ].join('\n');
      expect(memberCallsIn('x.ts', text).map((f) => [f.line, f.call.kind, f.call.name])).toEqual([
        [1, 'from', 'organizations'],
        [3, 'rpc', 'approve_partial'],
      ]);
    });

    it('reads the verb of a table call, and a call that is not a literal is a finding', () => {
      const text = [
        "supabase.from('push_tokens').delete().eq('token', t);",
        "supabase.from('user_profiles').update({}).eq('id', i);",
        "supabase.from('user_profiles').select('id');",
        'supabase.from(table).select();',
        'supabase.rpc(name);',
        "supabase.from('user_appearance');",
      ].join('\n');
      expect(memberCallsIn('x.ts', text).map((f) => f.call)).toEqual([
        { kind: 'from', name: 'push_tokens', verb: 'DELETE' },
        { kind: 'from', name: 'user_profiles', verb: 'PATCH' },
        { kind: 'from', name: 'user_profiles', verb: 'GET' },
        { kind: 'from', name: '(not a literal)' },
        { kind: 'rpc', name: '(not a literal)' },
        { kind: 'from', name: 'user_appearance', verb: 'UNKNOWN' },
      ]);
    });
  });
});
