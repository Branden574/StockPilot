// Re-pinned by 0552 (S24): the new-link route and service are listed.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  GATE_MODULES,
  gateCalls,
  importsOf,
  moduleExists,
  readRouteFile,
  REBUILD_MAY_SET,
  resolveModule,
  sessionReadersIn,
  withApiContextCalls,
  WRITE_METHODS,
  type WriteHandler,
  type WriteMethod,
} from './route-write-handlers';

/**
 * Security invariant (docket S14, INV-E5): every route handler that can write
 * is held to the cross-site cookie rule, or is on the reviewed list below.
 *
 * withApiContext's cookie path refuses a write (any method but GET, HEAD and
 * OPTIONS) that a browser sent from another origin (lib/auth/cross-site-request
 * .ts). That covers a route only if the route builds its context there. So:
 *
 *   1. every POST, PUT, PATCH or DELETE exported by a route file under
 *      src/app reaches withApiContext (directly, through the file's own
 *      functions, or through a shared gate in GATE_MODULES: the returns
 *      routes' two, and the API context gate of docket S26), or is
 *      re-exported from a route that does, or is listed in EXEMPT with how it
 *      authenticates and why it needs no cookie rule;
 *   2. every EXEMPT entry is current: the file exists, exports exactly the
 *      listed methods, still reaches no gate, and imports no cookie-session
 *      reader (the cookie client, cookies(), the page-session helpers). The
 *      one route that CREATES a session (/auth/confirm) must judge the post by
 *      Sec-Fetch-Site before it builds the cookie client;
 *   3. every call of withApiContext or of a shared gate, in a route or a
 *      shared gate, hands it the request it was given (or one rebuilt from it
 *      with the same URL, the same method and every header it came with,
 *      changed only by the organization it asks for), and keeps the answer:
 *      the rule reads the method, the URL and the headers, a GET built from a
 *      POST would never be judged, and a write rebuilt without the incoming
 *      Origin and Sec-Fetch-Site would be refused (fail closed).
 *
 * The self-test at the bottom runs the same reading over sources written to
 * fail, so this cannot pass by reading nothing.
 */

const WEB_SRC = path.resolve(__dirname, '..');
const APP = path.join(WEB_SRC, 'app');
const ROUTE_FILE = /^route\.(ts|tsx|js|mjs)$/;

type HowItAuthenticates =
  /** Authorization: Bearer <a server secret>, compared in constant time, refused when unset. */
  | 'admin secret'
  /** Authorization: Bearer sk_live_..., scoped (lib/auth/api-key.ts). */
  | 'API key'
  /** A provider's signature over the raw body. */
  | 'webhook signature'
  /** A token in the body or the URL that opens one record, with no session. */
  | 'public token'
  /** A single-use emailed token whose answer CREATES the session. */
  | 'one-time token'
  /** Nothing: public by design. */
  | 'none';

interface Exemption {
  methods: WriteMethod[];
  auth: HowItAuthenticates;
  /**
   * 'none': reads no cookie session (checked). 'creates': sets one, judged by
   * Sec-Fetch-Site (checked). 'own': reads the caller's own session and judges
   * the request itself, by isSameOriginBrowserRequest, before it builds the
   * cookie client (checked).
   */
  session: 'none' | 'creates' | 'own';
  reason: string;
}

/** Paths relative to src/app. Reviewed 2026-10-24 (docket S14). */
const EXEMPT: Record<string, Exemption> = {
  'api/appearance/account/route.ts': {
    methods: ['POST'],
    auth: 'none',
    session: 'own',
    reason:
      "Liquid Glass: reads the signed-in person's own Design and Theme row and writes nothing (a POST only so the id travels in the body, never in the URL). It builds no organization context (a portal customer has none), so it applies this rule itself, and more: it refuses, before the cookie client exists, a request the browser does not place on this origin (isSameOriginBrowserRequest, the same judgment as refusesCrossSiteCookieWrite without the Bearer way in) or that lacks x-sp-appearance: 1. Reviewed 2026-11-11.",
  },
  'api/platform/auto-response/off/route.ts': {
    methods: ['POST'],
    auth: 'none',
    session: 'own',
    reason:
      'Automatic response\'s "Turn all automatic response off" on the platform console (a route so the press never waits behind a read). It builds no organization context, so it applies this rule itself, and more: it refuses, before the cookie client exists, a request that lacks x-sp-auto-response-off: 1 or that the browser does not place on this origin (isSameOriginBrowserRequest); then the cookie session, its authenticator code, and the console\'s one-tap rule read from that cookie session alone (checkPlatformAdminInRouteHandler; the proxy sets no identity header under /api, and one the client sends is never read). Its one write turns automation off, never on. Reviewed 2026-11-28.',
  },
  'api/appearance/style/route.ts': {
    methods: ['POST'],
    auth: 'none',
    session: 'none',
    reason:
      "Liquid Glass (REVISION-DEFAULT R6): sets only the caller's own sp_style cookie to a validated Design. It reads no session and writes no data, and it refuses a request the browser does not place on this origin (isSameOriginBrowserRequest) or that lacks x-sp-appearance: 1, so another site cannot flip it.",
  },
  'api/admin/backfill-item-thumbs/route.ts': {
    methods: ['POST'],
    auth: 'admin secret',
    session: 'none',
    reason:
      'An operator job behind Authorization: Bearer BACKFILL_ADMIN_SECRET (refused when unset). No browser holds the secret.',
  },
  'api/admin/qa-recovery-link/route.ts': {
    methods: ['POST'],
    auth: 'admin secret',
    session: 'none',
    reason:
      'QA tooling behind the same BACKFILL_ADMIN_SECRET bearer, for an allowlist of demo addresses only.',
  },
  'api/public/v1/hooks/route.ts': {
    methods: ['POST'],
    auth: 'API key',
    session: 'none',
    reason:
      'The public API subscribes a webhook for an sk_live_ key with the webhooks:manage scope. A key is never ambient in a browser.',
  },
  'api/public/v1/hooks/[id]/route.ts': {
    methods: ['DELETE'],
    auth: 'API key',
    session: 'none',
    reason:
      'The public API unsubscribes a webhook for an sk_live_ key, within its own organization.',
  },
  'api/csp-report/route.ts': {
    methods: ['POST'],
    auth: 'none',
    session: 'none',
    reason:
      "Where browsers send the report-only Content Security Policy's reports (docket B17). It reads no session and writes nothing a member owns: a cross-site post can only add a sampled log line, limited per address, which a direct request can do as well.",
  },
  'api/security/probe/[kind]/route.ts': {
    methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
    auth: 'none',
    session: 'none',
    reason:
      'The scanner-path answer: a plain 404 for every method. It reads no session, writes nothing a member owns and changes nothing a cross-site request could abuse; it only counts the request as a security event with no organization.',
  },
  'api/v1/auth/password-reset/route.ts': {
    methods: ['POST'],
    auth: 'none',
    session: 'none',
    reason:
      "The phone's Forgot password: public by design, one answer for every address, limited per IP and per address (fail closed). A cross-site post can do nothing a direct request cannot.",
  },
  'api/v1/public/order-requests/route.ts': {
    methods: ['POST'],
    auth: 'public token',
    session: 'none',
    reason:
      "The public order link (/r/<token>): the organization's link token in the body, limited per IP, address and token, written with the service client.",
  },
  'api/v1/public/returns/route.ts': {
    methods: ['POST'],
    auth: 'public token',
    session: 'none',
    reason:
      "A requester's return link: the order's return token in the body opens that one order, limited per IP and per token (fail closed).",
  },
  'api/v1/public/returns/options/route.ts': {
    methods: ['POST'],
    auth: 'public token',
    session: 'none',
    reason: "The return link's exchange sizes: the same token, the same limits, nothing written.",
  },
  'api/v1/public/returns/new-link/route.ts': {
    methods: ['POST'],
    auth: 'public token',
    session: 'none',
    reason:
      "The expired-link page's \"Email me a new link\": the return code in the body, one answer for every code, limited per IP, per code and per order (fail closed); the new link goes only to the address the order holds.",
  },
  'api/webhooks/easypost/route.ts': {
    methods: ['POST'],
    auth: 'webhook signature',
    session: 'none',
    reason:
      "EasyPost: an HMAC-SHA256 of the raw body under the connection's secret, compared in constant time before anything is changed.",
  },
  'api/webhooks/stripe/route.ts': {
    methods: ['POST'],
    auth: 'webhook signature',
    session: 'none',
    reason: 'Stripe: stripe.webhooks.constructEvent over the raw body with STRIPE_WEBHOOK_SECRET.',
  },
  'auth/confirm/route.ts': {
    methods: ['POST'],
    auth: 'one-time token',
    session: 'creates',
    reason:
      'The emailed password-reset, invite and email-change links: the single-use token in the form is the credential and the answer sets the session. Its own page posts to it with Origin null (no-referrer), so it refuses a post whose Sec-Fetch-Site names another site, and one whose signed account reference (r, docket S25) is missing or does not check out, both before verifyOtp. Its GET checks r too, looks that account up with the service client to name it, and reads the session only to say which account the browser is already signed in as. A session made for another account than r names is signed out again (scope local) in the same answer.',
  },
  'ingest/[...path]/route.ts': {
    methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
    auth: 'none',
    session: 'none',
    reason:
      "PostHog's first-party proxy (docket S34): the browser SDK posts analytics events here and the route passes them to PostHog with no cookie and no member credential. It reads no session and writes nothing of ours, so a cross-site post can do nothing a direct request to PostHog cannot. PUT, PATCH and DELETE are exported only so the route answers them itself (405 with the path's Allow, or 404, each logged) instead of Next; none is ever passed on.",
  },
  'r/confirm/submit/route.ts': {
    methods: ['POST'],
    auth: 'public token',
    session: 'none',
    reason:
      "Confirms a public order request with the confirmation email's single-use token, checked by confirm_public_order_request with the service client.",
  },
  'sign-in-alert/route.ts': {
    methods: ['POST'],
    auth: 'public token',
    session: 'none',
    reason:
      "The not-me press from the alert page's own form, behind the email's signed token. A post from another site is refused first; the route reads no session and sets no cookie, and all it can do is end the sessions of the alert's own account, once per alert, and tell that account's owners and admins once.",
  },
  'unsubscribe/route.ts': {
    methods: ['POST'],
    auth: 'public token',
    session: 'none',
    reason:
      "Unsubscribe with the address's HMAC token. RFC 8058 one-click providers post it from their own servers, so it must never be judged by Origin.",
  },
};

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...routeFiles(full));
    else if (ROUTE_FILE.test(name)) out.push(full);
  }
  return out;
}

/** apps/web/src-relative, posix. */
const rel = (abs: string) => path.relative(WEB_SRC, abs).split(path.sep).join('/');

const FILES = routeFiles(APP).sort();
const SOURCES = new Map(FILES.map((f) => [rel(f), readFileSync(f, 'utf8')]));
const READINGS = new Map([...SOURCES].map(([file, src]) => [file, readRouteFile(file, src)]));

/** Covered: reaches a gate, or re-exports a handler that does. */
function isCovered(handler: WriteHandler, seen = new Set<string>()): boolean {
  if (handler.gates.length > 0) return true;
  if (!handler.reexport) return false;
  const key = `${handler.reexport.module}#${handler.reexport.name}`;
  if (seen.has(key)) return false;
  seen.add(key);
  const target = [...READINGS.keys()].find(
    (f) => f.replace(/\.(ts|tsx|js|mjs)$/, '') === handler.reexport!.module,
  );
  const targetHandler = target
    ? READINGS.get(target)!.handlers.find((h) => h.method === handler.reexport!.name)
    : undefined;
  return !!target && !!targetHandler && isCovered(targetHandler, seen);
}

describe('every route that can write is held to the cross-site cookie rule', () => {
  it('scans a real tree', () => {
    expect(FILES.length).toBeGreaterThan(200);
    const writes = [...READINGS.values()].flatMap((r) => r.handlers);
    expect(writes.length).toBeGreaterThan(110);
    // Known members of each kind, so a walker that stopped descending fails.
    for (const known of [
      'app/api/v1/cycle-counts/[id]/lines/[lineId]/record/route.ts',
      'app/api/v1/me/release-state/route.ts',
      'app/api/orders/sign/route.ts',
      'app/api/v1/returns/[id]/cancel/route.ts',
      'app/api/webhooks/stripe/route.ts',
    ]) {
      expect(READINGS.has(known), known).toBe(true);
    }
  });

  it('reads every route file (no export shape it cannot follow)', () => {
    const unreadable = [...READINGS].flatMap(([file, r]) =>
      r.unreadable.map((u) => `${file}: ${u}`),
    );
    expect(unreadable).toEqual([]);
  });

  it('every POST, PUT, PATCH and DELETE reaches withApiContext, re-exports one that does, or is exempt', () => {
    const open: string[] = [];
    for (const [file, reading] of READINGS) {
      const exemption = EXEMPT[file.replace(/^app\//, '')];
      for (const handler of reading.handlers) {
        if (isCovered(handler)) continue;
        if (exemption?.methods.includes(handler.method)) continue;
        open.push(`${file} ${handler.method}`);
      }
    }
    expect(open).toEqual([]);
  });

  it('a re-export names a route file that exists', () => {
    for (const [file, reading] of READINGS) {
      for (const h of reading.handlers.filter((x) => x.reexport)) {
        expect(moduleExists(h.reexport!.module), `${file} ${h.method}`).toBe(true);
        expect(isCovered(h), `${file} ${h.method} -> ${h.reexport!.module}`).toBe(true);
      }
    }
  });
});

describe('the reviewed exemptions are current', () => {
  it.each(Object.entries(EXEMPT))('%s', (key, exemption) => {
    const file = `app/${key}`;
    const reading = READINGS.get(file);
    expect(reading, 'the file exists and is a route').toBeDefined();
    expect(exemption.reason.length).toBeGreaterThan(40);
    // Exactly the listed write methods: a new one must be reviewed on its own.
    expect(reading!.handlers.map((h) => h.method).sort()).toEqual([...exemption.methods].sort());
    // Still uncovered: a route that now reaches withApiContext leaves the list.
    for (const h of reading!.handlers)
      expect(isCovered(h), `${h.method} reaches a gate`).toBe(false);

    const source = SOURCES.get(file)!;
    // SESSION_READERS (route-write-handlers.ts): the cookie client, cookies()
    // and the page-session helpers, shared with the step-up guard.
    const readers = sessionReadersIn(file, source);
    if (exemption.session === 'none') {
      expect(readers, 'reads no cookie session').toEqual([]);
    } else if (exemption.session === 'own') {
      // It reads the caller's own cookie session (the cookie client, and the
      // step-up question api-context exports for such a route), and it judges
      // the request first: the same-origin rule is imported from the rule's
      // own module and called in POST before the cookie client is built.
      expect(readers).toEqual([
        'cookieSessionOwesStepUp from @/lib/auth/api-context',
        'createClient from @/lib/supabase/server',
      ]);
      expect(
        importsOf(file, source).some(
          (i) =>
            i.specifier === '@/lib/auth/cross-site-request' &&
            i.names.includes('isSameOriginBrowserRequest'),
        ),
      ).toBe(true);
      const post = source.slice(source.indexOf('export async function POST'));
      const judged = post.indexOf('if (!isSameOriginBrowserRequest(request)) return refuse();');
      const client = post.indexOf('createClient(');
      expect(judged).toBeGreaterThan(-1);
      expect(client).toBeGreaterThan(judged);
      // Nothing reads the session above POST either.
      expect(source.slice(0, source.indexOf('export async function POST'))).not.toMatch(
        /createClient\(|cookies\(/u,
      );
    } else {
      // It builds the cookie client to SET the session, after judging the post
      // by Sec-Fetch-Site (its Origin is null by its own page's policy), and on
      // GET to read which account the browser is signed in as (the notice).
      expect(readers).toEqual(['createClient from @/lib/supabase/server']);
      expect(
        importsOf(file, source).some(
          (i) =>
            i.specifier === '@/lib/auth/cross-site-request' &&
            i.names.includes('fetchSiteIsElsewhere'),
        ),
      ).toBe(true);
      const post = source.slice(source.indexOf('export async function POST'));
      const judged = post.indexOf('fetchSiteIsElsewhere(');
      const client = post.indexOf('createClient(');
      expect(judged).toBeGreaterThan(-1);
      expect(client).toBeGreaterThan(judged);
    }
  });
});

describe('every withApiContext call is handed the request it judges', () => {
  // The routes, and the shared gates whose routes hand them their request.
  const GATE_FILES = Object.entries(GATE_MODULES)
    .filter(([name]) => name !== 'withApiContext')
    .map(([, module]) => `${module}.ts`);
  const CALLERS = new Map<string, string>([
    ...SOURCES,
    ...GATE_FILES.map((f) => [f, readFileSync(path.join(WEB_SRC, f), 'utf8')] as [string, string]),
  ]);

  it('finds the calls (routes and the shared gates)', () => {
    // Every call that reaches withApiContext: the rule itself, or a shared gate
    // that hands it on (the /api/v1 read wrapper holds most GET handlers).
    const total = [...CALLERS].reduce((n, [file, src]) => n + gateCalls(file, src).length, 0);
    expect(total).toBeGreaterThan(150);
    for (const gate of GATE_FILES)
      expect(withApiContextCalls(gate, CALLERS.get(gate)!)).toHaveLength(1);
  });

  it('each call of a gate passes its own request parameter, or rebuilds it with the same URL, method and headers, and keeps the answer', () => {
    const bad: string[] = [];
    let sharedGateCalls = 0;
    for (const [file, src] of CALLERS) {
      for (const call of gateCalls(file, src)) {
        if (call.gate !== 'withApiContext') sharedGateCalls += 1;
        if (!(call.passesOwnParameter || call.rebuildsOwnParameter)) {
          bad.push(`${file}:${call.line} ${call.gate} is given ${call.argument}`);
        }
        if (!call.resultKept) bad.push(`${file}:${call.line} ${call.gate} drops its answer`);
      }
    }
    expect(bad).toEqual([]);
    // The returns routes call their two shared gates (18 calls on 2026-10-24),
    // and nine routes call the API context gate in ten handlers (docket S26):
    // 28.
    expect(sharedGateCalls).toBeGreaterThan(15);
  });

  it('the one rebuilt request today is the sign route asking in the order organization, with the incoming headers', () => {
    const rebuilt = [...CALLERS].flatMap(([file, src]) =>
      gateCalls(file, src)
        .filter((c) => c.rebuildsOwnParameter)
        .map((c) => `${file} ${c.gate}`),
    );
    expect(rebuilt).toEqual(['app/api/orders/sign/route.ts withApiContext']);
    expect([...REBUILD_MAY_SET]).toEqual(['x-organization-id']);
  });

  it('the shared gates are imported from their own modules (an alias is followed, a namesake is not a gate)', () => {
    for (const [name, module] of Object.entries(GATE_MODULES)) {
      expect(moduleExists(module), `${name} lives at ${module}`).toBe(true);
    }
    expect(readFileSync(path.join(WEB_SRC, 'lib/auth/api-context.ts'), 'utf8')).toContain(
      'refusesCrossSiteCookieWrite(req)',
    );
  });
});

/* ───────────────────── self-test: the reading can fail ───────────────────── */

describe('self-test: the reading reports what it should', () => {
  const FILE = 'app/api/v1/example/route.ts';
  const handlers = (src: string, file = FILE) => readRouteFile(file, src).handlers;
  const methodsOf = (src: string) =>
    handlers(src).map((h) => `${h.method}:${h.gates.join('+') || '-'}`);

  it('a write with no gate is open; a GET is not a write', () => {
    expect(
      methodsOf(`
        import { NextResponse } from 'next/server';
        export async function GET() { return NextResponse.json({}); }
        export async function POST(req: Request) { return NextResponse.json({ ok: true }); }
      `),
    ).toEqual(['POST:-']);
  });

  it('every write method and every export shape is read', () => {
    expect(
      methodsOf(`
        import { withApiContext } from '@/lib/auth/api-context';
        export async function PUT(req: Request) { const ctx = await withApiContext(req); return ctx; }
        export const PATCH = async (req: Request) => { const ctx = await withApiContext(req); return ctx; };
        async function remove(req: Request) { return withApiContext(req); }
        export { remove as DELETE };
        export function POST() { return null; }
      `).sort(),
    ).toEqual(['DELETE:withApiContext', 'PATCH:withApiContext', 'POST:-', 'PUT:withApiContext']);
  });

  it("a gate reached through the file's own function or a shared handler counts; a property of the same name does not", () => {
    expect(
      methodsOf(`
        import { withApiContext } from '@/lib/auth/api-context';
        async function contextFor(req: Request) { return withApiContext(req); }
        const handler = async (req: Request) => { const c = await contextFor(req); return c; };
        export const POST = handler;
        export async function DELETE(req: Request) { const o = { contextFor: 1 }; return o.contextFor; }
      `).sort(),
    ).toEqual(['DELETE:-', 'POST:withApiContext']);
  });

  it('an alias of the gate is followed; a namesake from another module, or a method call, is not a gate', () => {
    expect(
      methodsOf(`
        import { withApiContext as ctxOf } from '@/lib/auth/api-context';
        export async function POST(req: Request) { const c = await ctxOf(req); return c; }
      `),
    ).toEqual(['POST:withApiContext']);
    expect(
      methodsOf(`
        import { withApiContext } from '@/lib/auth/not-the-rule';
        const auth = { withApiContext: async (r: Request) => r };
        export async function POST(req: Request) { await auth.withApiContext(req); return withApiContext(req); }
      `),
    ).toEqual(['POST:-']);
  });

  it('a comment or a string naming the gate is not a call', () => {
    expect(
      methodsOf(`
        // withApiContext(req) is called elsewhere
        export async function POST(req: Request) { return 'withApiContext(req)'; }
      `),
    ).toEqual(['POST:-']);
  });

  // Docket S26: the routes whose refusal before any work is marked for
  // the phone reach withApiContext through server/lib/api-context-gate.
  it('the API context gate counts only from its own module; a namesake is not a gate', () => {
    const file = 'app/api/v1/items/[id]/adjust/route.ts';
    const gatesOf = (src: string) => handlers(src, file).map((h) => h.gates);
    expect(
      gatesOf(
        `import { apiContextGate } from '@/server/lib/api-context-gate';
         export async function POST(req: Request) { const gate = await apiContextGate(req); return gate; }`,
      ),
    ).toEqual([['apiContextGate']]);
    expect(
      gatesOf(
        `import { apiContextGate } from '@/server/lib/not-the-gate';
         export async function POST(req: Request) { const gate = await apiContextGate(req); return gate; }`,
      ),
    ).toEqual([[]]);
    expect(
      gatesOf(
        `const apiContextGate = async (r: Request) => ({ ctx: null, r });
         export async function POST(req: Request) { const gate = await apiContextGate(req); return gate; }`,
      ),
    ).toEqual([[]]);
  });

  it('the shared returns gates count only from their own modules', () => {
    const file = 'app/api/v1/returns/[id]/cancel/route.ts';
    expect(
      handlers(
        `import { returnsContext } from '../../http';
         export async function POST(req: Request) { const g = await returnsContext(req, 'write'); return g; }`,
        file,
      ).map((h) => h.gates),
    ).toEqual([['returnsContext']]);
    expect(
      handlers(
        `import { returnsContext } from './somewhere-else';
         export async function POST(req: Request) { const g = await returnsContext(req, 'write'); return g; }`,
        file,
      ).map((h) => h.gates),
    ).toEqual([[]]);
  });

  it('a re-export is followed to its module; export * and a destructured export are reported', () => {
    const reading = readRouteFile(
      'app/api/v1/orders/sign/route.ts',
      `export { POST } from '../../../orders/sign/route';`,
    );
    expect(reading.handlers).toEqual([
      {
        method: 'POST',
        gates: [],
        reexport: { module: 'app/api/orders/sign/route', name: 'POST' },
      },
    ]);
    expect(readRouteFile(FILE, `export * from './handlers';`).unreadable).toEqual([
      'export * from ./handlers',
    ]);
    expect(readRouteFile(FILE, `export const { POST } = makeHandlers();`).unreadable).toHaveLength(
      1,
    );
  });

  it('resolveModule maps @/ and relative specifiers to apps/web/src paths', () => {
    expect(resolveModule('app/api/v1/returns/[id]/cancel/route.ts', '../../http')).toBe(
      'app/api/v1/returns/http',
    );
    expect(resolveModule(FILE, '@/lib/auth/api-context')).toBe('lib/auth/api-context');
    expect(resolveModule(FILE, 'next/server')).toBeNull();
  });

  it('a withApiContext call given anything but its own request is reported, and so is a dropped answer', () => {
    const calls = withApiContextCalls(
      FILE,
      `import { withApiContext } from '@/lib/auth/api-context';
       export async function POST(req: Request) {
         const a = await withApiContext(req);
         const b = await withApiContext(new Request(req.url, { method: req.method, headers: new Headers(req.headers) }));
         const c = await withApiContext(new Request(req.url, { method: 'GET', headers: req.headers }));
         const d = await withApiContext();
         await withApiContext(req);
         return [a, b, c, d];
       }`,
    );
    expect(
      calls.map((c) => [c.passesOwnParameter || c.rebuildsOwnParameter, c.resultKept]),
    ).toEqual([
      [true, true],
      [true, true],
      [false, true],
      [false, true],
      [true, false],
    ]);
  });

  it('a rebuilt request carries the incoming headers: the headers themselves, or a copy changed only by the organization', () => {
    const calls = withApiContextCalls(
      FILE,
      `import { withApiContext } from '@/lib/auth/api-context';
       export async function POST(req: Request) {
         const headers = new Headers(req.headers);
         headers.set('x-organization-id', 'org');
         const a = await withApiContext(new Request(req.url, { method: req.method, headers }));
         const b = await withApiContext(new Request(req.url, { method: req.method, headers: req.headers }));
         const c = await withApiContext(new Request(req.url, { method: req.method, headers: new Headers() }));
         const d = await withApiContext(
           new Request(req.url, { method: req.method, headers: { cookie: req.headers.get('cookie') ?? '' } }),
         );
         const e = await withApiContext(new Request(req.url, { method: req.method }));
         return [a, b, c, d, e];
       }`,
    );
    expect(calls.map((c) => c.rebuildsOwnParameter)).toEqual([true, true, false, false, false]);
  });

  it('a copy of the headers that drops or replaces one, is reassigned or is handed elsewhere is not the incoming headers', () => {
    const rebuilt = (prelude: string) =>
      withApiContextCalls(
        FILE,
        `import { withApiContext } from '@/lib/auth/api-context';
         export async function POST(req: Request) {
           ${prelude}
           const ctx = await withApiContext(new Request(req.url, { method: req.method, headers }));
           return ctx;
         }`,
      )[0]!.rebuildsOwnParameter;
    expect(rebuilt(`const headers = new Headers(req.headers);`)).toBe(true);
    expect(
      rebuilt(`const headers = new Headers(req.headers); headers.set('X-Organization-Id', 'org');`),
    ).toBe(true);
    expect(rebuilt(`const headers = new Headers(req.headers); headers.delete('origin');`)).toBe(
      false,
    );
    expect(
      rebuilt(
        `const headers = new Headers(req.headers); headers.set('origin', 'https://app.test');`,
      ),
    ).toBe(false);
    expect(
      rebuilt(
        `const headers = new Headers(req.headers); headers.append('sec-fetch-site', 'same-origin');`,
      ),
    ).toBe(false);
    expect(rebuilt(`let headers = new Headers(req.headers); headers = new Headers();`)).toBe(false);
    expect(rebuilt(`const headers = new Headers(req.headers); scrub(headers);`)).toBe(false);
    expect(rebuilt(`const headers = new Headers();`)).toBe(false);
    expect(
      rebuilt(`const headers = new Headers({ cookie: req.headers.get('cookie') ?? '' });`),
    ).toBe(false);
  });

  it('a call of a shared gate is held to the same rule', () => {
    const calls = gateCalls(
      'app/api/v1/returns/[id]/cancel/route.ts',
      `import { returnsContext } from '../../http';
       export async function POST(req: Request) {
         const a = await returnsContext(req, 'write');
         const b = await returnsContext(new Request(req.url, { method: 'GET' }), 'write');
         await returnsContext(req, 'write');
         return [a, b];
       }`,
    );
    expect(
      calls.map((c) => [c.gate, c.passesOwnParameter || c.rebuildsOwnParameter, c.resultKept]),
    ).toEqual([
      ['returnsContext', true, true],
      ['returnsContext', false, true],
      ['returnsContext', true, false],
    ]);
  });

  it('every write method is in the list the reading uses', () => {
    expect([...WRITE_METHODS].sort()).toEqual(['DELETE', 'PATCH', 'POST', 'PUT']);
  });
});
