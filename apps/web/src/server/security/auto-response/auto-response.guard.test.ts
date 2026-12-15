// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

import { dangerousForms, sha256Hex, tripwireText } from '@/test/migration-tripwire';

import {
  AUTO_RESPONSE_KINDS,
  autoResponseCapChangeNeedsCode,
  autoResponseModeChangeNeeds,
  type AutoResponseKind,
} from '@stockpilot/core';

/**
 * Security invariant: automatic response ACTS ON NOTHING. Release S5-R1 is
 * the foundation; release S5-R3a wires the first detectors to the decision
 * module, in record only. No enforcement exists, no in-force read is made,
 * and no module of automatic response reaches anything that acts on a
 * person, a session, a source or an organization. The detectors that ask
 * are pinned one by one (DETECTORS), each with the one name it takes and the
 * kinds it asks.
 *
 * WHAT THIS GUARD IS: A TRIPWIRE, NOT A PROOF (as the security alerts' guard,
 * alerts-record-only.guard.test.ts). It reads text and names, not what runs:
 * it fails CI when a change adds a way to act, or a way around the switches,
 * that it recognises, so an accidental or careless change is caught before
 * anyone relies on review alone. Code written on purpose to get past it can.
 * A reviewer still reads every change to these modules and to this guard;
 * that review is the control.
 *
 * WHAT IT HOLDS (design 2.6 G1 to G8, as CONTRACT section 6 amends G7, and
 * as the release's review added to them):
 *   G1. ACTING DOORS: the files that name each door that ends sessions or
 *       revokes access are exactly the reviewed ones; a new one fails. That
 *       includes the Auth server's admin calls through the service client
 *       (ban, delete, strip a factor, sign out), a realtime broadcast and a
 *       raw request to the Auth or Realtime servers, and the files that read
 *       the Supabase base URL (a new one, which could build such a request,
 *       fails). No module of automatic response names any door, makes any
 *       `.auth.`, fetch( or channel call off its list, uses another HTTP
 *       client, passes fetch around or names a URL, and each imports exactly
 *       the modules on its list.
 *   G2. enforce/ holds no module in this release; only decide.ts may import
 *       from it, and decide.ts's table of enforcements is empty.
 *   G3. CALLERS: each database function of migration 0484 is named only in
 *       the module this release gives it; the internal ones nowhere; outside
 *       those modules no string names the family at all.
 *   G4. CALLERS OF THE DECISION: the decision module is imported only by
 *       the detectors listed in DETECTORS, each with its reason; each takes
 *       only the scheduler, asks exactly its listed kinds (never the source
 *       slow-down, which this release does not wire), and calls it as a
 *       statement of its own inside a try, never awaited and its result
 *       never used. A new caller fails until it is listed. The in-force read
 *       is imported by nothing but its tests; the network note only by the
 *       console's layout, after its gate.
 *   M3. NEVER INLINE ON A SIGN-IN PATH: decide.ts exports exactly its list,
 *       and the only name a caller may take from it is the one that runs the
 *       decision after the response; a namespace, default or dynamic import
 *       of it fails.
 *   G5. Only armed.ts (and its own test) names the host setting's variable,
 *       its function is exactly the one comparison, and no configuration in
 *       the repository sets it.
 *   G6. Every console press that loosens asks for a fresh code first, and
 *       hands the setter the gate's own answer; only the all-off press, the
 *       lowering and the restriction undo are one tap.
 *   M1. THE OFF PRESS is its own route (never a Server Action, so never
 *       queued behind a read): it checks its header and origin before
 *       anything, bounds the whole press by its deadline, gates before its
 *       one call of the setter's safe direction, and awaits nothing but
 *       calls.ts's limits, each held to the deadline. Its gate (R2-M1) is the
 *       route handler's, read from the cookie session alone: nothing on its
 *       path starts from the proxy's identity header, which a route under
 *       /api never gets from the proxy.
 *   G7. CONTRACT 6: no migration after 0484 (every file under
 *       supabase/migrations whatever its name), and not the seed, changes,
 *       disables, drops, grants or writes past automatic response's guards;
 *       and fail closed: one that so much as names a guarded table or
 *       function fails until TRIPWIRE_ALLOWED lists it with its review. Each
 *       file is read as Postgres reads it (escapes decoded, names built from
 *       pieces joined). Rule 8 holds EVERY migration, whatever it names: a
 *       statement that can reach past a guard without writing its name
 *       fails until the file is listed, by the sha256 of its bytes.
 *       0484's two guard-compared statements each appear exactly twice.
 *   G8. Self-tests plant one violation of each kind, and each must be found.
 *
 * WHAT IT DOES NOT COVER: what a name holds at run time, modules more than
 * one import away, the packages, and anything outside the repository.
 *
 * THE RELEASE THAT WIRES A DETECTOR OR AN ENFORCEMENT CHANGES THESE LISTS ON
 * PURPOSE, by name, with its own review; never by widening a rule. (S5-R3a
 * added DETECTORS and the module targets.ts, and nothing else.)
 */

const WEB_SRC = path.resolve(__dirname, '../../..');
const REPO = path.resolve(WEB_SRC, '../../..');
const MIGRATIONS = path.join(REPO, 'supabase/migrations');
const AR = 'server/security/auto-response';

const rel = (file: string) => path.relative(WEB_SRC, file).split(path.sep).join('/');

/* ─────────────────────────────── the modules ─────────────────────────────── */

interface ModuleRule {
  /** Exactly the modules it imports. */
  imports: string[];
  /** The only database functions it may name, by exact name. */
  rpc: string[];
  /** The only tables it may read with .from(). */
  tables: string[];
  /** The only files (apps/web/src, no tests) that may import it. */
  importers: string[];
  /**
   * Its runtime exports, exactly (a new export fails). For decide.ts: no
   * export that decides inline (review M3).
   */
  exports?: string[];
  /**
   * The only names an importer may take from it (types aside). A namespace,
   * a default or a dynamic import of it fails: the names must be seen.
   */
  entry?: string[];
  /** The `.auth.` calls it may make (the path after `auth.`), e.g. 'getUser'. None when absent. */
  auth?: string[];
  /** The fetch( calls it may make, by the text of their first argument. None when absent. */
  fetch?: string[];
}

/**
 * How a call names its kind when it is not a string literal (the not-me
 * detector asks its two kinds from one call in a loop).
 */
const CALL_KIND_NAMED_BY_VARIABLE = '<kind named by a variable>';

/**
 * G4, THE DETECTORS (release S5-R3a, record only): the only files that may
 * import the decision module. Each takes the scheduler alone and asks exactly
 * its kinds; the reason says which existing signal it is. A new caller fails
 * until it is listed here with its own reason and review.
 */
const DETECTORS: Record<
  string,
  { kinds: AutoResponseKind[]; calls: string[]; reason: string }
> = {
  'server/security/passkey-detector.ts': {
    kinds: ['end_unexplained_session'],
    calls: ['end_unexplained_session'],
    reason:
      "a new finding of the hourly passkey check (a session raised with no record of ours): that one session; the decision module holds the admin's exemption the detector lacks",
  },
  'lib/auth/login-device.ts': {
    kinds: ['prove_again_new_place'],
    calls: ['prove_again_new_place'],
    reason:
      "a sign-in from a new device or country whose alert row was written: that account's session; the organization is read by the decision module from the account's memberships",
  },
  'lib/export-rate-limit.ts': {
    kinds: ['prove_again_export_burst'],
    calls: ['prove_again_export_burst'],
    reason:
      "the export budget's refusal (security.export_rate_limited) with an organization, once an hour per account: that account, in that organization",
  },
  'app/api/cron/audit-anomalies/route.ts': {
    kinds: ['keep_restore_point', 'pause_auto_delete'],
    calls: ['keep_restore_point', 'pause_auto_delete'],
    reason:
      'a mass delete or archive found by detectMassMutations: that organization (and, read by the decision module, its newest restore point from before the burst)',
  },
  'server/services/sign-in-alert-report.ts': {
    kinds: ['hold_invites_after_not_me', 'require_code_after_not_me'],
    calls: [CALL_KIND_NAMED_BY_VARIABLE],
    reason:
      "a member's own \"this was not me\" that made the report: that account; the organization is read by the decision module from the account's current memberships, never from the alert",
  },
};
/** THE MODULES OF AUTOMATIC RESPONSE: what each may import and call, and who may import it. */
const MODULES: Record<string, ModuleRule> = {
  [`${AR}/armed.ts`]: {
    imports: ['server-only'],
    rpc: [],
    tables: [],
    importers: [
      `${AR}/decide.ts`,
      `${AR}/in-force.ts`,
      'server/services/platform/auto-response.ts',
    ],
  },
  [`${AR}/calls.ts`]: {
    imports: ['server-only'],
    rpc: [],
    tables: [],
    importers: [
      `${AR}/decide.ts`,
      `${AR}/in-force.ts`,
      `${AR}/admin-network.ts`,
      `${AR}/upkeep.ts`,
      `${AR}/targets.ts`,
      'server/services/platform/auto-response.ts',
      'server/services/platform/auto-response-off.ts',
      'server/actions/platform/auto-response.ts',
      'app/api/platform/auto-response/off/route.ts',
    ],
  },
  [`${AR}/mode-signature.ts`]: {
    imports: ['server-only', 'node:crypto', '@/lib/env', '@stockpilot/core'],
    rpc: [],
    tables: [],
    importers: [`${AR}/decide.ts`, `${AR}/in-force.ts`, 'server/actions/platform/auto-response.ts'],
  },
  [`${AR}/decide.ts`]: {
    imports: [
      'server-only',
      'next/server',
      '@/lib/env',
      '@/lib/error-reporter',
      '@/lib/supabase/admin',
      '@stockpilot/core',
      './armed',
      './calls',
      './mode-signature',
      // S5-R3a: the reads that finish an ask (the account's organization, a restore point).
      './targets',
    ],
    rpc: [
      'platform_auto_response_kinds_read',
      'platform_auto_response_decide',
      'platform_auto_response_followup',
    ],
    tables: [],
    // S5-R3a: exactly the detectors of DETECTORS, each listed with its reason.
    importers: Object.keys(DETECTORS),
    // Nothing that decides inline is exported: the only way to a decision is
    // the one that runs it after the response (review M3).
    exports: [
      'AUTO_RESPONSE_ACCOUNT_TIMEOUT_MS',
      'AUTO_RESPONSE_DECIDE_TIMEOUT_MS',
      'AUTO_RESPONSE_KINDS_CACHE_MS',
      'AUTO_RESPONSE_READ_TIMEOUT_MS',
      '__resetAutoResponseDecideForTests',
      'isActedDecision',
      'scheduleAutoResponseDecision',
    ],
    // What a detector (a later release's importer) may take from it.
    entry: ['scheduleAutoResponseDecision'],
    // The web's half of the admin exemption reads one account's email.
    auth: ['admin.getUserById'],
  },
  [`${AR}/in-force.ts`]: {
    imports: [
      'server-only',
      '@/lib/env',
      '@/lib/error-reporter',
      '@/lib/supabase/admin',
      '@stockpilot/core',
      './armed',
      './calls',
      './mode-signature',
    ],
    rpc: ['platform_auto_response_in_force'],
    tables: [],
    // No enforcement reads it in this release.
    importers: [],
    exports: [
      'AUTO_RESPONSE_IN_FORCE_TIMEOUT_MS',
      '__resetAutoResponseInForceForTests',
      'autoResponseInForce',
    ],
    entry: ['autoResponseInForce'],
  },
  // S5-R3a: what a decision reads, after the response and only for a kind
  // that is not off, to finish an ask: reads only, through decide.ts alone.
  [`${AR}/targets.ts`]: {
    imports: ['server-only', '@/lib/supabase/admin', './calls'],
    rpc: [],
    tables: ['organization_members', 'restore_points'],
    importers: [`${AR}/decide.ts`],
    exports: [
      'AUTO_RESPONSE_TARGET_READ_TIMEOUT_MS',
      'readAccountOrganization',
      'readRestorePointBefore',
    ],
    entry: ['readAccountOrganization', 'readRestorePointBefore'],
  },
  [`${AR}/admin-network.ts`]: {
    imports: [
      'server-only',
      'next/headers',
      'next/server',
      '@/lib/client-ip',
      '@/lib/error-reporter',
      '@/lib/supabase/admin',
      '@stockpilot/core',
      './calls',
    ],
    rpc: ['platform_admin_network_note'],
    tables: [],
    importers: ['app/(platform)/layout.tsx'],
  },
  [`${AR}/upkeep.ts`]: {
    imports: [
      'server-only',
      '@/lib/error-reporter',
      '@/lib/supabase/admin',
      '@stockpilot/core',
      './calls',
    ],
    rpc: [
      'platform_auto_response_kinds_read',
      'platform_auto_response_sweep',
      'platform_auto_response_purge',
    ],
    tables: [],
    importers: [
      'app/api/cron/security-alerts/route.ts',
      'app/api/cron/security-events-retention/route.ts',
    ],
  },
  'server/services/platform/auto-response.ts': {
    imports: [
      'server-only',
      '@/lib/error-reporter',
      '@/lib/supabase/admin',
      '@/lib/supplier-risk/reminder-words',
      '@/server/security/auto-response/armed',
      '@/server/security/auto-response/calls',
      '@/server/services/lib/fetch-by-ids',
      '@stockpilot/core',
    ],
    rpc: ['platform_auto_response_list'],
    tables: ['user_profiles'],
    importers: [
      'components/platform/platform-auto-response-section.tsx',
      'server/actions/platform/auto-response.ts',
      // A type only (the view the panel draws).
      'components/platform/auto-response/auto-response-panel.tsx',
    ],
  },
  'server/actions/platform/auto-response.ts': {
    imports: [
      'node:crypto',
      'zod',
      '@/lib/auth/platform-admin',
      '@/lib/error-reporter',
      '@/lib/supabase/admin',
      '@/server/security/auto-response/calls',
      '@/server/security/auto-response/mode-signature',
      '@/server/services/platform/auto-response',
      '@stockpilot/core',
    ],
    rpc: [
      'platform_auto_response_set',
      'platform_auto_response_kinds_read',
      'platform_auto_response_undo',
    ],
    tables: [],
    importers: ['components/platform/auto-response/auto-response-panel.tsx'],
  },
  // THE OFF PRESS (review M1): its own route, its press, and its button.
  'server/services/platform/auto-response-off.ts': {
    imports: [
      'server-only',
      '@/lib/auth/platform-admin',
      '@/lib/error-reporter',
      '@/lib/supabase/admin',
      '@/server/security/auto-response/calls',
      '@stockpilot/core',
    ],
    rpc: ['platform_auto_response_set'],
    tables: [],
    importers: ['app/api/platform/auto-response/off/route.ts'],
  },
  'app/api/platform/auto-response/off/route.ts': {
    imports: [
      'next/server',
      '@/lib/auth/api-context',
      '@/lib/auth/cross-site-request',
      '@/lib/supabase/server',
      '@/server/security/auto-response/calls',
      '@/server/services/platform/auto-response-off',
      '@stockpilot/core',
    ],
    rpc: [],
    tables: [],
    importers: [],
    // The cookie session's own account, before anything else is read.
    auth: ['getUser'],
  },
  'components/platform/auto-response/auto-response-off-control.tsx': {
    imports: ['lucide-react', 'react', 'sonner', '@/components/ui/button', '@stockpilot/core'],
    rpc: [],
    tables: [],
    importers: ['components/platform/platform-auto-response-section.tsx'],
    fetch: ['AUTO_RESPONSE_OFF_ROUTE'],
  },
  'components/platform/platform-auto-response-section.tsx': {
    imports: [
      'react',
      '@/components/patterns/detail-section',
      '@/server/services/platform/auto-response',
      '@stockpilot/core',
      './auto-response/auto-response-off-control',
      './auto-response/auto-response-panel',
    ],
    rpc: [],
    tables: [],
    importers: ['app/(platform)/platform/security/page.tsx'],
  },
  'components/platform/auto-response/auto-response-panel.tsx': {
    imports: [
      'lucide-react',
      'react',
      'sonner',
      '@/components/auth/step-up-modal',
      '@/components/patterns/detail-section',
      '@/components/platform/platform-table',
      '@/components/platform/zoned-time',
      '@/components/ui/button',
      '@/components/ui/dialog',
      '@/components/ui/input',
      '@/components/ui/label',
      '@/components/ui/table',
      '@/lib/control-flow',
      '@/server/actions/platform/auto-response',
      '@/server/services/platform/auto-response',
      '@stockpilot/core',
    ],
    rpc: [],
    tables: [],
    importers: ['components/platform/platform-auto-response-section.tsx'],
  },
};

/** The files of the automatic response directory (beside its tests): a new one fails until it is listed. */
const AR_FILES: string[] = [
  'admin-network.ts',
  'armed.ts',
  'calls.ts',
  'decide.ts',
  'enforce/.gitkeep',
  'in-force.ts',
  'mode-signature.ts',
  'targets.ts',
  'upkeep.ts',
];

/** The database functions of migration 0484 the web may call, and the internal ones it never may. */
const CALLABLE = [
  'platform_auto_response_decide',
  'platform_auto_response_followup',
  'platform_auto_response_undo',
  'platform_auto_response_in_force',
  'platform_auto_response_kinds_read',
  'platform_auto_response_set',
  'platform_auto_response_list',
  'platform_auto_response_sweep',
  'platform_auto_response_purge',
  'platform_admin_network_note',
];
/** A string that names the family anywhere outside its modules, but for these exact words where they stand. */
const FAMILY =
  /platform_auto_response|_platform_auto_response|admin_network_note|platform_admin_networks/;
const FAMILY_WORDS_ALLOWED: Record<string, string[]> = {
  // The retention job's log line names the table its purge step is about.
  'app/api/cron/security-events-retention/route.ts': ['platform_auto_responses'],
};

/**
 * G1. THE ACTING DOORS, and the reviewed files that name each (no tests).
 * A door is a function that ends a person's sessions or a sign-in, or changes
 * an account in the Auth server. A new file that names one fails, and so does
 * a module of automatic response that names any. The release that adds
 * enforce/ modules adds them here, by name.
 *
 * Through the service client every module already holds (review S3): the
 * Auth server's admin calls that ban, delete or strip an account
 * (updateUserById, deleteUser, mfa.deleteFactor, admin.signOut), each pinned
 * below to its reviewed callers; and DOOR_CALLS, the raw requests to the Auth
 * and Realtime servers. In a module of automatic response, besides, any
 * `.auth.` call off its list, any fetch( off its list and any realtime
 * channel fails (moduleProblems).
 */
const DOORS: Record<string, string[]> = {
  revokeAllSessionsForUser: [
    'app/api/v1/account/delete/route.ts',
    'server/actions/auth.ts',
    'server/actions/profile.ts',
    'server/services/platform/account-recovery.ts',
    'server/services/platform/account-status.ts',
    'server/services/platform/session-tools.ts',
    'server/services/platform/sessions.ts',
    'server/services/sign-in-alert-report.ts',
    'server/services/team.ts',
  ],
  broadcastEndedSessions: [
    'app/api/v1/auth/signed-out/route.ts',
    'server/actions/auth.ts',
    'server/actions/mfa-recovery.ts',
    'server/actions/sessions.ts',
    'server/security/passkey-detector.ts',
    'server/security/passkeys.ts',
    'server/services/platform/session-tools.ts',
    'server/services/sessions.ts',
  ],
  admin_revoke_user_sessions: ['server/services/platform/sessions.ts', 'server/services/team.ts'],
  passkey_end_bridge_session: ['server/security/passkey-detector.ts'],
  // The console's session tools (S5-R2b, REVIEW-0485 S4): pressed by hand on
  // a member's security details, behind checkPlatformAdmin with a fresh
  // step-up; never reached from automatic response.
  admin_revoke_session: ['server/services/platform/session-tools.ts'],
  // The Auth server's admin calls, through the service client.
  updateUserById: [
    'server/services/platform/account-status.ts',
    'server/services/platform/session-tools.ts',
  ],
  deleteUser: [
    'app/api/v1/account/delete/route.ts',
    'server/actions/platform-admin.ts',
    'server/actions/profile.ts',
    'server/lib/account-deletion.ts',
  ],
  // Re-pinned by web/platform-account-recovery
  deleteFactor: [
    'server/security/account-factors.ts',
    'server/security/passkey-maintenance.ts',
    'server/security/passkeys.ts',
    'test/passkey-world.ts',
  ],
};

/**
 * G1, the doors that are a CALL, not a name: the Auth admin's sign-out, a
 * realtime broadcast sent from the server, and a raw request to the Auth or
 * Realtime servers (fetch( with the server's path), each with the reviewed
 * files that make it. Read on the syntax tree (doorCallsOf).
 */
const DOOR_CALLS: Record<string, string[]> = {
  // Named only in comments today (auth-js's signOut takes a token, not an id).
  'auth.admin.signOut': [],
  'a realtime channel send': [],
  'a raw request to the Auth server': [
    'server/security/passkey-auth.ts',
    'server/security/passkey-maintenance.ts',
  ],
  'a raw request to the Realtime server': ['lib/realtime/broadcast.ts'],
};
/** Any enforcement function of a later release (platform_auto_response_<kind>_apply): named nowhere yet. */
const APPLY = /platform_auto_response_[a-z_]+_apply/;

/**
 * G1, THE NETWORK (review R2 should-fix 3). A module of automatic response
 * reaches the network only through the Supabase clients on its import list
 * and the fetch( calls on its own list: never another HTTP client (a package
 * below, or a browser one), never fetch passed around, never a URL of its own.
 */
const HTTP_CLIENT_MODULES = [
  'undici',
  'node:http',
  'node:https',
  'node:http2',
  'node:net',
  'node:tls',
  'node:dgram',
  'http',
  'https',
  'http2',
  'net',
  'tls',
  'axios',
  'got',
  'ky',
  'node-fetch',
  'cross-fetch',
  'isomorphic-fetch',
  'ws',
  '@supabase/supabase-js',
  '@supabase/ssr',
];
const HTTP_GLOBALS = ['XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon'];

/**
 * G1: the Supabase base URL (the variable, or a client's own base URL) is read
 * only in these reviewed files (no tests). A new file that builds a URL from
 * it, to reach the Auth, Realtime or REST servers directly, fails.
 */
const SUPABASE_BASE_URL =
  /SUPABASE_URL|\.supabaseUrl\b|\.authUrl\b|\.realtimeUrl\b|\.storageUrl\b|\.functionsUrl\b|\.rest\.url\b/;
const SUPABASE_BASE_URL_FILES = [
  'app/api/cron/security-events-auth-logs/route.ts',
  'app/api/health/route.ts',
  'app/r/[token]/page.tsx',
  'lib/ai/tools.ts',
  'lib/auth/api-context.ts',
  'lib/auth/passkey-relying-party.ts',
  'lib/auth/verify-password.ts',
  'lib/env.client.ts',
  'lib/env.ts',
  'lib/item-image-fetch.ts',
  'lib/realtime/broadcast.ts',
  // The Content Security Policies (docket B17): name this project's Supabase
  // origin in the policy text, the one next.config.ts and the proxy send.
  // Builds no request and reaches no server.
  'lib/security/csp.ts',
  'lib/supabase/access-token-client.ts',
  'lib/supabase/admin.ts',
  'lib/supabase/client.ts',
  'lib/supabase/middleware.ts',
  'lib/supabase/server.ts',
  'server/actions/profile.ts',
  'server/lib/org-logo-object.ts',
  'server/lib/sign-page-session.ts',
  'server/security/auth-logs.ts',
  // Re-pinned by the gate canary: sends the signed-out request /api/health sends and reads the X-SP-Gate header of its answer.
  'server/security/gate-canary.ts',
  'server/security/passkey-auth.ts',
  'server/security/passkey-maintenance.ts',
  // The known-malware scan (stage 6e-2): compares a signed link storage-js
  // minted with our own storage's origin before it is sent; builds no URL.
  'server/security/upload-scan.ts',
  'server/services/book-order-totals.ts',
  'test/auth-session-fixture.ts',
  'test/passkey-world.ts',
  'test/see-through-images.ts',
];

/** G5: the host setting's variable, and the only files that may name it. */
const HOST_SETTING = 'STOCKPILOT_AUTO_RESPONSE';
const HOST_SETTING_FILES = [`${AR}/armed.ts`];
/** Configuration in the repository that must never set it. */
const CONFIGS = [
  'apps/web/vercel.json',
  'vercel.json',
  'turbo.json',
  'package.json',
  'apps/web/package.json',
  'apps/web/next.config.ts',
  'apps/web/next.config.mjs',
  'apps/web/next.config.js',
];

/* ─────────────────────────────── reading the code ─────────────────────────────── */

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

const parse = (name: string, text: string) =>
  ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

interface ImportFact {
  spec: string;
  typeOnly: boolean;
  /** The names taken (not types); a re-export's names too. */
  names: string[];
  /** `import * as`, a default import, `export *`, a dynamic import or require: the names cannot be seen. */
  opaque: boolean;
}

interface Facts {
  /** Every module imported or re-exported, and dynamic imports ('<not a literal>' when not written out). */
  imports: ImportFact[];
  /** Runtime exports by name (no types). */
  exports: string[];
  /** Every `.auth.` call, by the path after `auth.` ('getUser', 'admin.deleteUser'). */
  authCalls: string[];
  /** Every fetch( call, by the text of its first argument. */
  fetchCalls: string[];
  /** Every identifier `fetch`, called or not (more than fetchCalls: fetch is passed around). */
  fetchRefs: number;
  /** How many realtime channels it opens or sends on (.channel( and .removeChannel(). */
  channelCalls: number;
  /** How many .send( calls it makes (a channel's broadcast, with a channel open). */
  sends: number;
  /** Every string in the code (comments are not code), templates by their written parts. */
  strings: string[];
  /** Every .rpc( call: its first argument when written out, else null. */
  rpc: Array<string | null>;
  /** Every .from( call: its first argument when written out, else null. */
  from: Array<string | null>;
  /** Properties called that write (insert, update, upsert, delete) on a .from( chain. */
  writes: string[];
  /** Whether a call passes options that could route a call off the primary ({ get: true }, { head: true }). */
  getOrHead: boolean;
  /** Every identifier in the code. */
  identifiers: Set<string>;
}

/**
 * Parsing with the TypeScript compiler is the whole cost of this file: the
 * self-tests each plant a case in a copy of the ~1,100 real source files, and
 * before this cache every case parsed every real file again (13,614 parses,
 * 15.5 of the file's 15.6 seconds, measured on Node 24). The facts of a file
 * depend only on its name and text, so each (name, text) pair is read once
 * per run of this file; a planted file has its own text and is parsed on its
 * own, and a real file a case changes is parsed again. Nothing is skipped.
 * Callers only read the facts.
 */
const FACTS_CACHE = new Map<string, { text: string; facts: Facts }>();
function factsOf(name: string, text: string): Facts {
  const hit = FACTS_CACHE.get(name);
  if (hit !== undefined && hit.text === text) return hit.facts;
  const facts = readFacts(name, text);
  FACTS_CACHE.set(name, { text, facts });
  return facts;
}

function readFacts(name: string, text: string): Facts {
  const facts: Facts = {
    imports: [],
    exports: [],
    authCalls: [],
    fetchCalls: [],
    fetchRefs: 0,
    channelCalls: 0,
    sends: 0,
    strings: [],
    rpc: [],
    from: [],
    writes: [],
    getOrHead: false,
    identifiers: new Set(),
  };
  const literal = (e: ts.Expression | undefined) =>
    e && ts.isStringLiteralLike(e) ? e.text : null;
  const exported = (node: ts.Node) =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      let typeOnly: boolean;
      let names: string[] = [];
      let opaque = false;
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        const bindings = clause?.namedBindings;
        typeOnly =
          Boolean(clause?.isTypeOnly) ||
          Boolean(
            clause &&
            !clause.name &&
            bindings &&
            ts.isNamedImports(bindings) &&
            bindings.elements.length > 0 &&
            bindings.elements.every((e) => e.isTypeOnly),
          );
        if (!typeOnly && clause) {
          if (clause.name) opaque = true;
          if (bindings && ts.isNamespaceImport(bindings)) opaque = true;
          if (bindings && ts.isNamedImports(bindings)) {
            names = bindings.elements
              .filter((e) => !e.isTypeOnly)
              .map((e) => (e.propertyName ?? e.name).text);
          }
        }
      } else {
        typeOnly = Boolean(node.isTypeOnly);
        if (!typeOnly) {
          const clause = node.exportClause;
          if (!clause || ts.isNamespaceExport(clause)) opaque = true;
          else {
            names = clause.elements
              .filter((e) => !e.isTypeOnly)
              .map((e) => (e.propertyName ?? e.name).text);
            for (const e of clause.elements) if (!e.isTypeOnly) facts.exports.push(e.name.text);
          }
        }
      }
      facts.imports.push({ spec: node.moduleSpecifier.text, typeOnly, names, opaque });
    } else if (ts.isImportEqualsDeclaration(node)) {
      facts.imports.push({ spec: '<import equals>', typeOnly: false, names: [], opaque: true });
    } else if (ts.isExportDeclaration(node) && !node.moduleSpecifier && !node.isTypeOnly) {
      const clause = node.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        for (const e of clause.elements) if (!e.isTypeOnly) facts.exports.push(e.name.text);
      }
    } else if (ts.isExportAssignment(node)) {
      facts.exports.push('default');
    } else if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      exported(node) &&
      node.name
    ) {
      facts.exports.push(node.name.text);
    } else if (ts.isVariableStatement(node) && exported(node)) {
      for (const d of node.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) facts.exports.push(d.name.text);
        else facts.exports.push('<a destructured export>');
      }
    } else if ((ts.isEnumDeclaration(node) || ts.isModuleDeclaration(node)) && exported(node)) {
      facts.exports.push(node.name.getText());
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const calleeText = callee.getText();
      const auth = /(?:^|\.)auth\s*\.\s*([\s\S]+)$/.exec(calleeText);
      if (auth && ts.isPropertyAccessExpression(callee)) {
        facts.authCalls.push(auth[1]!.replace(/\s+/g, ''));
      }
      if (
        (ts.isIdentifier(callee) && callee.text === 'fetch') ||
        (ts.isPropertyAccessExpression(callee) && callee.name.text === 'fetch')
      ) {
        facts.fetchCalls.push(node.arguments[0]?.getText() ?? '');
      }
      if (
        ts.isPropertyAccessExpression(callee) &&
        ['channel', 'removeChannel', 'removeAllChannels'].includes(callee.name.text)
      ) {
        facts.channelCalls += 1;
      }
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'send') facts.sends += 1;
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        facts.imports.push({
          spec: literal(node.arguments[0]) ?? '<not a literal>',
          typeOnly: false,
          names: [],
          opaque: true,
        });
      } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        facts.imports.push({
          spec: literal(node.arguments[0]) ?? '<not a literal>',
          typeOnly: false,
          names: [],
          opaque: true,
        });
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        const prop = node.expression.name.text;
        if (prop === 'rpc') facts.rpc.push(literal(node.arguments[0]));
        const on = node.expression.expression.getText();
        // Buffer.from and Array.from are not a table.
        if (prop === 'from' && on !== 'Buffer' && on !== 'Array')
          facts.from.push(literal(node.arguments[0]));
        if (
          ['insert', 'update', 'upsert', 'delete'].includes(prop) &&
          node.expression.getText().includes('.from(')
        ) {
          facts.writes.push(prop);
        }
        if (prop === 'rpc' && node.arguments.length > 2) facts.getOrHead = true;
      }
    } else if (ts.isStringLiteralLike(node)) {
      facts.strings.push(node.text);
    } else if (ts.isTemplateExpression(node)) {
      facts.strings.push(node.head.text, ...node.templateSpans.map((s) => s.literal.text));
    } else if (ts.isIdentifier(node)) {
      facts.identifiers.add(node.text);
      if (node.text === 'fetch') facts.fetchRefs += 1;
    } else if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      (node.name.text === 'get' || node.name.text === 'head') &&
      node.initializer.kind === ts.SyntaxKind.TrueKeyword
    ) {
      facts.getOrHead = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(name, text));
  return facts;
}

/** A module specifier as a path under apps/web/src (no extension), or null for a package. */
function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = spec.slice(2);
  else if (spec.startsWith('.')) base = path.posix.join(path.posix.dirname(from), spec);
  else return null;
  return base.replace(/\.(ts|tsx)$/, '').replace(/\/index$/, '');
}
const noExt = (file: string) => file.replace(/\.(ts|tsx)$/, '');

type Files = Map<string, string>;

/* ─────────────────────────────── the checks ─────────────────────────────── */

/** A module's own rule: its imports exactly, the functions and tables it names, no writes, no GET. */
function moduleProblems(file: string, text: string, rule: ModuleRule): string[] {
  const problems: string[] = [];
  const f = factsOf(file, text);
  const specs = [...new Set(f.imports.map((i) => i.spec))].sort();
  const want = [...rule.imports].sort();
  for (const s of specs)
    if (!want.includes(s)) problems.push(`${file} imports ${s} (not on its list)`);
  for (const s of want)
    if (!specs.includes(s)) problems.push(`${file} no longer imports ${s} (take it off its list)`);
  for (const r of f.rpc) {
    if (r === null) problems.push(`${file} calls .rpc with a name that is not written out`);
    else if (!rule.rpc.includes(r)) problems.push(`${file} calls ${r} (not on its list)`);
  }
  for (const t of f.from) {
    if (t === null || !rule.tables.includes(t))
      problems.push(`${file} reads ${t ?? 'a table not written out'} (not on its list)`);
  }
  for (const w of f.writes) problems.push(`${file} writes with .${w}`);
  if (f.getOrHead) problems.push(`${file} calls off the primary or with options (get or head)`);
  for (const s of f.strings) {
    for (const fn of CALLABLE) {
      if (s.includes(fn) && !rule.rpc.includes(fn))
        problems.push(`${file} names ${fn} (not on its list)`);
    }
    if (/_platform_auto_response/.test(s))
      problems.push(`${file} names an internal function of 0484`);
    if (APPLY.test(s)) problems.push(`${file} names an enforcement function`);
  }
  for (const door of Object.keys(DOORS)) {
    if (f.identifiers.has(door) || f.strings.some((s) => s.includes(door))) {
      problems.push(`${file} names the acting door ${door}`);
    }
  }
  // G1 through the service client and the network (review S3).
  for (const call of f.authCalls) {
    if (!(rule.auth ?? []).includes(call))
      problems.push(`${file} calls .auth.${call} (not on its list)`);
  }
  for (const arg of f.fetchCalls) {
    if (!(rule.fetch ?? []).includes(arg))
      problems.push(`${file} calls fetch(${arg}) (not on its list)`);
  }
  if (f.channelCalls > 0) problems.push(`${file} opens a realtime channel`);
  for (const door of doorCallsOf(f)) problems.push(`${file} makes the acting call ${door}`);
  // No HTTP client but its pinned ones, and no URL of its own (review R2 should-fix 3).
  for (const i of f.imports) {
    if (HTTP_CLIENT_MODULES.includes(i.spec))
      problems.push(`${file} imports the HTTP client ${i.spec}`);
  }
  for (const g of HTTP_GLOBALS) {
    if (f.identifiers.has(g)) problems.push(`${file} reaches the network with ${g}`);
  }
  if (f.fetchRefs > f.fetchCalls.length || f.strings.includes('fetch')) {
    problems.push(`${file} passes fetch around`);
  }
  if (f.strings.some((s) => s.includes('://'))) problems.push(`${file} names a URL`);
  if (SUPABASE_BASE_URL.test(codeOnly(text))) {
    problems.push(`${file} builds a URL from the Supabase base URL`);
  }
  // Its exports, exactly (decide.ts: nothing that decides inline).
  if (rule.exports !== undefined) {
    const got = [...new Set(f.exports)].sort();
    const want = [...rule.exports].sort();
    for (const g of got)
      if (!want.includes(g)) problems.push(`${file} exports ${g} (not on its list)`);
    for (const w of want) if (!got.includes(w)) problems.push(`${file} no longer exports ${w}`);
  }
  return problems;
}

/** The acting calls (DOOR_CALLS) a file makes, read on the syntax tree. */
function doorCallsOf(f: Facts): string[] {
  const out = new Set<string>();
  for (const call of f.authCalls) if (/^admin\.signOut$/.test(call)) out.add('auth.admin.signOut');
  if (f.channelCalls > 0 && f.sends > 0) out.add('a realtime channel send');
  for (const arg of f.fetchCalls) {
    if (arg.includes('/auth/v1')) out.add('a raw request to the Auth server');
    if (arg.includes('/realtime/v1')) out.add('a raw request to the Realtime server');
  }
  return [...out];
}

/** G3: outside the modules, no code string names the family (but the few words allowed where they stand). */
function familyProblems(files: Files): string[] {
  const problems: string[] = [];
  for (const [file, text] of files) {
    if (file in MODULES) continue;
    const allowed = FAMILY_WORDS_ALLOWED[file] ?? [];
    for (const s of factsOf(file, text).strings) {
      if (FAMILY.test(s) && !allowed.includes(s)) problems.push(`${file} names "${s}"`);
    }
  }
  return problems;
}

/**
 * Who imports each module, exactly as listed (G4: decide and in-force by no
 * one yet), and WHICH NAMES (review M3): from a module with an entry list, an
 * importer takes only those names, never a namespace, a default or a dynamic
 * import, so the inline form of a decision can never be reached.
 */
function importerProblems(files: Files): string[] {
  const found = new Map<string, Set<string>>(
    Object.keys(MODULES).map((m) => [noExt(m), new Set()]),
  );
  const entryOf = new Map(
    Object.entries(MODULES)
      .filter(([, rule]) => rule.entry !== undefined)
      .map(([module, rule]) => [noExt(module), { module, entry: rule.entry! }] as const),
  );
  const enforce = new Set<string>();
  const problems: string[] = [];
  for (const [file, text] of files) {
    for (const { spec, typeOnly, names, opaque } of factsOf(file, text).imports) {
      const target = resolve(file, spec);
      if (target === null) continue;
      if (target.startsWith(`${AR}/enforce`)) enforce.add(file);
      found.get(target)?.add(file);
      const entry = entryOf.get(target);
      if (entry === undefined || typeOnly) continue;
      if (opaque) {
        problems.push(`${file} imports ${entry.module} without naming what it takes`);
      }
      for (const name of names) {
        if (!entry.entry.includes(name)) {
          problems.push(
            `${file} takes ${name} from ${entry.module} (only ${entry.entry.join(', ')})`,
          );
        }
      }
    }
  }
  for (const [module, rule] of Object.entries(MODULES)) {
    const got = [...(found.get(noExt(module)) ?? [])].sort();
    const want = [...rule.importers].sort();
    for (const g of got)
      if (!want.includes(g)) problems.push(`${g} imports ${module} (not on its list)`);
    for (const w of want) if (!got.includes(w)) problems.push(`${w} no longer imports ${module}`);
  }
  // G2: only decide.ts may reach enforce/, and in this release nothing does.
  for (const file of enforce) problems.push(`${file} imports from enforce/`);
  return problems;
}

/**
 * G4 (S5-R3a): each listed detector takes the scheduler, asks exactly its
 * listed kinds (by the kind words it names), and calls the scheduler as a
 * statement of its own inside a try: never awaited, its result never used,
 * never handed on. No detector is listed for the source slow-down.
 */
function detectorProblems(files: Files): string[] {
  const problems: string[] = [];
  const decide = noExt(`${AR}/decide.ts`);
  for (const [file, rule] of Object.entries(DETECTORS)) {
    if (rule.reason.trim().length < 40) problems.push(`${file} is listed without its reason`);
    if (rule.kinds.includes('slow_public_source')) {
      problems.push(`${file} is listed for slow_public_source, which this release does not wire`);
    }
    const text = files.get(file);
    if (text === undefined) {
      problems.push(`${file} is listed as a detector and is not there`);
      continue;
    }
    const f = factsOf(file, text);
    const takes = f.imports
      .filter((i) => !i.typeOnly && resolve(file, i.spec) === decide)
      .flatMap((i) => i.names);
    if (!takes.includes('scheduleAutoResponseDecision')) {
      problems.push(`${file} does not take scheduleAutoResponseDecision`);
    }
    const kinds = [
      ...new Set(f.strings.filter((s) => (AUTO_RESPONSE_KINDS as readonly string[]).includes(s))),
    ].sort();
    const want: string[] = [...rule.kinds].sort();
    for (const k of kinds) if (!want.includes(k)) problems.push(`${file} asks ${k} (not its kinds)`);
    for (const k of want) if (!kinds.includes(k)) problems.push(`${file} no longer asks ${k}`);
    problems.push(...schedulerCallProblems(file, text));
  }
  return problems;
}

/** How a detector calls the scheduler, read on the syntax tree. */
function schedulerCallProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  let calls = 0;
  const named: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === 'scheduleAutoResponseDecision') {
      const parent = node.parent;
      if (ts.isImportSpecifier(parent)) return;
      if (!ts.isCallExpression(parent) || parent.expression !== node) {
        problems.push(`${file} hands scheduleAutoResponseDecision on instead of calling it`);
      } else {
        calls += 1;
        named.push(callKindOf(parent));
        const statement = parent.parent;
        if (!ts.isExpressionStatement(statement)) {
          problems.push(`${file} awaits or uses what scheduleAutoResponseDecision returns`);
        } else {
          let n: ts.Node = statement;
          let inTry = false;
          while (n.parent && !ts.isFunctionLike(n.parent) && !ts.isSourceFile(n.parent)) {
            if (ts.isTryStatement(n.parent) && n.parent.tryBlock === n) {
              inTry = true;
              break;
            }
            n = n.parent;
          }
          if (!inTry) problems.push(`${file} calls scheduleAutoResponseDecision outside a try`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file, text));
  if (calls === 0) problems.push(`${file} never calls scheduleAutoResponseDecision`);
  const want = [...(DETECTORS[file]?.calls ?? [])].sort();
  const have = [...named].sort();
  if (calls > 0 && JSON.stringify(want) !== JSON.stringify(have)) {
    problems.push(
      `${file} makes ${calls} calls to scheduleAutoResponseDecision naming [${have.join(', ')}], not the listed ${want.length} naming [${want.join(', ')}]`,
    );
  }
  return problems;
}

/** The kind a call names: its literal, or the marker when it is not one. */
function callKindOf(call: ts.CallExpression): string {
  const arg = call.arguments[0];
  if (arg !== undefined && ts.isObjectLiteralExpression(arg)) {
    for (const prop of arg.properties) {
      if (
        ts.isPropertyAssignment(prop) &&
        ts.isIdentifier(prop.name) &&
        prop.name.text === 'kind' &&
        ts.isStringLiteralLike(prop.initializer)
      ) {
        return prop.initializer.text;
      }
    }
  }
  return CALL_KIND_NAMED_BY_VARIABLE;
}

/** G1: the files that name each acting door are exactly the reviewed ones. */
function doorProblems(files: Files): string[] {
  const problems: string[] = [];
  for (const [door, reviewed] of Object.entries(DOORS)) {
    const named = [...files]
      .filter(([, text]) => text.includes(door))
      .map(([file]) => file)
      .filter((file) => {
        // A longer name that only starts with the door is another name.
        const text = files.get(file)!;
        return new RegExp(`(^|[^A-Za-z0-9_])${door}($|[^A-Za-z0-9_])`).test(text);
      })
      .sort();
    for (const n of named)
      if (!reviewed.includes(n)) problems.push(`${n} names the acting door ${door} (not reviewed)`);
    for (const r of reviewed)
      if (!named.includes(r)) problems.push(`${r} no longer names ${door} (take it off the list)`);
  }
  for (const [file, text] of files) {
    if (APPLY.test(text)) problems.push(`${file} names an enforcement function`);
  }
  // The doors that are a call (read on the syntax tree).
  const making = new Map<string, string[]>(Object.keys(DOOR_CALLS).map((d) => [d, []]));
  for (const [file, text] of files) {
    if (!/signOut|\.send\s*\(|fetch\s*\(/.test(text)) continue;
    for (const door of doorCallsOf(factsOf(file, text))) making.get(door)?.push(file);
  }
  for (const [door, reviewed] of Object.entries(DOOR_CALLS)) {
    const got = (making.get(door) ?? []).sort();
    for (const g of got)
      if (!reviewed.includes(g)) problems.push(`${g} makes ${door} (not reviewed)`);
    for (const r of reviewed)
      if (!got.includes(r)) problems.push(`${r} no longer makes ${door} (take it off the list)`);
  }
  return problems;
}

/** G1: the files that read the Supabase base URL are exactly the reviewed ones. */
function supabaseBaseUrlProblems(files: Files): string[] {
  const problems: string[] = [];
  const reading = [...files]
    .filter(([, text]) => SUPABASE_BASE_URL.test(text))
    .map(([file]) => file)
    .sort();
  for (const r of reading) {
    if (!SUPABASE_BASE_URL_FILES.includes(r)) {
      problems.push(`${r} builds a URL from the Supabase base URL (not reviewed)`);
    }
  }
  for (const r of SUPABASE_BASE_URL_FILES) {
    if (!reading.includes(r))
      problems.push(`${r} no longer reads the Supabase base URL (take it off the list)`);
  }
  return problems;
}

/** G2: the directory holds exactly its listed files, enforce/ none but its keep file. */
function directoryProblems(listed: string[]): string[] {
  const problems: string[] = [];
  for (const f of listed) if (!AR_FILES.includes(f)) problems.push(`${AR}/${f} is not on the list`);
  for (const f of AR_FILES) if (!listed.includes(f)) problems.push(`${AR}/${f} is missing`);
  if (!listed.some((f) => f.startsWith('enforce/'))) problems.push(`${AR}/enforce/ is missing`);
  return problems;
}

/** G2: decide.ts's table of enforcements is empty and frozen. */
function enforcementTableProblems(text: string): string[] {
  const m = /const ENFORCEMENTS\s*:[^=]+=\s*([^;]+);/.exec(text);
  if (!m) return ['decide.ts has no table of enforcements'];
  return m[1]!.replace(/\s+/g, '') === 'Object.freeze({})'
    ? []
    : ['decide.ts has an enforcement in its table'];
}

/** G5: only armed.ts names the variable. */
function hostSettingProblems(files: Files): string[] {
  const problems: string[] = [];
  for (const [file, text] of files) {
    if (text.includes(HOST_SETTING) && !HOST_SETTING_FILES.includes(file)) {
      problems.push(`${file} names the host setting`);
    }
  }
  const armed = files.get(`${AR}/armed.ts`) ?? '';
  if (!armedIsTheOneComparison(armed)) {
    problems.push('armed.ts does not compare the variable exactly with armed');
  }
  if ((armed.match(/STOCKPILOT_AUTO_RESPONSE/g) ?? []).length < 1)
    problems.push('armed.ts does not read it');
  return problems;
}

/**
 * G5, on the syntax tree (review S5): armed.ts is `import 'server-only'` and
 * one exported function isArmed() whose body is exactly
 * `return process.env.STOCKPILOT_AUTO_RESPONSE === 'armed';`, so nothing
 * else (another variable, an `||`, a default, a trim) can arm it.
 */
function armedIsTheOneComparison(text: string): boolean {
  const sf = parse('armed.ts', text);
  const statements = sf.statements;
  if (statements.length !== 2) return false;
  const [first, second] = statements;
  if (
    !ts.isImportDeclaration(first!) ||
    first.importClause !== undefined ||
    !ts.isStringLiteral(first.moduleSpecifier) ||
    first.moduleSpecifier.text !== 'server-only'
  ) {
    return false;
  }
  const fn = second!;
  if (
    !ts.isFunctionDeclaration(fn) ||
    fn.name?.text !== 'isArmed' ||
    fn.parameters.length !== 0 ||
    fn.asteriskToken !== undefined ||
    !(ts.getModifiers(fn) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
    (ts.getModifiers(fn) ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
    !fn.body ||
    fn.body.statements.length !== 1
  ) {
    return false;
  }
  const only = fn.body.statements[0]!;
  if (!ts.isReturnStatement(only) || !only.expression) return false;
  const e = only.expression;
  return (
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
    e.left.getText(sf) === `process.env.${HOST_SETTING}` &&
    ts.isStringLiteral(e.right) &&
    e.right.text === 'armed'
  );
}

/** The body of one exported function of a module. */
function bodyOf(text: string, fn: string): string | null {
  const start = text.indexOf(`export async function ${fn}(`);
  if (start < 0) return null;
  const next = text.indexOf('\nexport ', start + 1);
  return text.slice(start, next < 0 ? undefined : next);
}

/** G6: every press gates before it calls; what loosens asks for a fresh code. */
function pressProblems(text: string): string[] {
  const problems: string[] = [];
  const gateFn = /async function gate\([\s\S]*?\n}\n/.exec(text)?.[0] ?? '';
  if (!/checkPlatformAdmin\(freshCode \? \{ requireStepUp: true \} : \{\}\)/.test(gateFn)) {
    problems.push('the gate does not ask checkPlatformAdmin for a fresh code when one is needed');
  }
  if (!/if \(!freshCode\) \{\s*const read = await checkPlatformConsoleRead\(\);/.test(gateFn)) {
    problems.push("a one-tap press does not ask the console's own rule");
  }
  const setFn = /async function set\([\s\S]*?\n}\n/.exec(text)?.[0] ?? '';
  const undoFn = /async function undo\([\s\S]*?\n}\n/.exec(text)?.[0] ?? '';
  if (
    (text.match(/'platform_auto_response_set'/g) ?? []).length !== 1 ||
    !setFn.includes("'platform_auto_response_set'")
  ) {
    problems.push('the setter is called outside set()');
  }
  if (
    (text.match(/'platform_auto_response_undo'/g) ?? []).length !== 1 ||
    !undoFn.includes("'platform_auto_response_undo'")
  ) {
    problems.push('the undo is called outside undo()');
  }
  const presses: Record<string, RegExp> = {
    // The fresh code, always.
    releaseAllOffAction: /const g = await gate\(true, tag\);/,
    resumeAutoResponseKindAction: /const g = await gate\(true, tag\);/,
    undoEverythingInForceAction: /const g = await gate\(true, tag\);/,
    // By core's rule of what the change needs (an on and a preservation's lowering: a code).
    setAutoResponseModeAction:
      /const needs = autoResponseModeChangeNeeds\(kind, from, to\);[\s\S]*const g = await gate\(needs\.freshCode, tag\);/,
    setAutoResponseCapAction:
      /const g = await gate\(autoResponseCapChangeNeedsCode\(kind, name, from, to\), tag\);/,
    undoAutoResponseAction:
      /const g = await gate\(autoResponseUndoNeedsCode\(parsed\.data\.kind\), tag\);/,
  };
  for (const [fn, gated] of Object.entries(presses)) {
    const body = bodyOf(text, fn);
    if (body === null) {
      problems.push(`${fn} is missing`);
      continue;
    }
    if (!gated.test(body)) problems.push(`${fn} is not gated as its rule says`);
    const gateAt = body.indexOf('await gate(');
    // The first call of the setter or the undo (set( or undo(, not a longer name).
    const callAt = body.search(/(?<![A-Za-z0-9_.])(?:set|undo)\(/);
    if (gateAt < 0 || callAt < 0 || !(gateAt < callAt))
      problems.push(`${fn} calls before its gate`);
  }
  // set() and undo() take the gate's own answer, so the actor and the time of
  // the code are always the ones the gate verified (review S9).
  for (const m of text.matchAll(/(?<![A-Za-z0-9_.])(set|undo)\(\s*([^,\s)]+)/g)) {
    if (m[2] !== 'g' && !/^g\s*:/.test(m[2]!) && m.index !== undefined) {
      const before = text.slice(Math.max(0, m.index - 20), m.index);
      if (!/function\s+$/.test(before))
        problems.push(`${m[1]}() is given ${m[2]}, not the gate's answer`);
    }
  }
  // The all-off press is not a Server Action (review M1): its own route.
  if (/all_off', kind: null, value: true/.test(text)) {
    problems.push('a Server Action turns all automatic response off');
  }
  const exported = [...text.matchAll(/export async function (\w+)\(/g)].map((m) => m[1]!).sort();
  const known = [...Object.keys(presses), 'readAutoResponseAction'].sort();
  if (exported.join() !== known.join()) problems.push(`the presses are ${exported.join(', ')}`);
  return problems;
}

/** The time limits of calls.ts, and the module they must come from (review R2, should-fix 2). */
const LIMITERS = ['withinAutoResponseLimit', 'callAutoResponse'];
const CALLS_MODULE = '@/server/security/auto-response/calls';
/** The press's whole deadline, from core. */
const OFF_DEADLINE = 'AUTO_RESPONSE_OFF_DEADLINE_MS';

/** Every binding a file makes of `name`: an import (from where, under which name) or a local. */
function bindingsOf(
  sf: ts.SourceFile,
  name: string,
): Array<{ kind: 'import'; from: string; imported: string } | { kind: 'local' }> {
  const out: Array<{ kind: 'import'; from: string; imported: string } | { kind: 'local' }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportSpecifier(node) && node.name.text === name) {
      const decl = node.parent.parent.parent;
      const from =
        ts.isImportDeclaration(decl) && ts.isStringLiteral(decl.moduleSpecifier)
          ? decl.moduleSpecifier.text
          : '';
      out.push({ kind: 'import', from, imported: (node.propertyName ?? node.name).text });
    } else if (
      (ts.isImportClause(node) && node.name?.text === name) ||
      (ts.isNamespaceImport(node) && node.name.text === name) ||
      ((ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node)) &&
        node.name !== undefined &&
        ts.isIdentifier(node.name) &&
        node.name.text === name)
    ) {
      out.push({ kind: 'local' });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/**
 * Every await in a file is a TIME LIMIT, read on the syntax tree (review M1,
 * and R2 should-fix 2):
 *   - withinAutoResponseLimit( or callAutoResponse(, each the one imported
 *     from calls.ts under its own name (not renamed, not a local of that
 *     name), whose first argument is the deadline itself or left(...);
 *   - left is one local that clamps to what is left of the deadline;
 *   - or a local helper named in `locals` (its own body is pinned apart).
 * A limit of its own number (600_000) is not the deadline's, and fails.
 */
function unboundedAwaits(file: string, text: string, locals: string[] = []): string[] {
  const sf = parse(file, text);
  const problems: string[] = [];
  for (const name of LIMITERS) {
    for (const b of bindingsOf(sf, name)) {
      if (b.kind === 'local') problems.push(`${file} declares its own ${name}`);
      else if (b.from !== CALLS_MODULE || b.imported !== name) {
        problems.push(`${file} takes ${name} from ${b.from} as ${b.imported}, not calls.ts's`);
      }
    }
  }
  const lefts = bindingsOf(sf, 'left');
  const leftDecl: ts.VariableDeclaration[] = [];
  const findLeft = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'left') {
      leftDecl.push(node);
    }
    ts.forEachChild(node, findLeft);
  };
  findLeft(sf);
  const leftClamps =
    lefts.length === 1 &&
    leftDecl.length === 1 &&
    /^\([^)]*\)\s*=>\s*Math\.max\(\s*0,\s*Math\.min\(\s*[A-Za-z_]+,\s*(?:input\.)?deadline - Date\.now\(\)\s*\),?\s*\)$/.test(
      leftDecl[0]!.initializer?.getText(sf).replace(/\s+/g, ' ') ?? '',
    );
  const deadlineBindings = bindingsOf(sf, OFF_DEADLINE);
  const deadlineIsCore =
    deadlineBindings.length === 1 &&
    deadlineBindings[0]!.kind === 'import' &&
    deadlineBindings[0]!.from === '@stockpilot/core' &&
    deadlineBindings[0]!.imported === OFF_DEADLINE;
  const visit = (node: ts.Node) => {
    if (ts.isAwaitExpression(node)) {
      const e = node.expression;
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const name =
        ts.isCallExpression(e) && ts.isIdentifier(e.expression) ? e.expression.text : null;
      if (name !== null && LIMITERS.includes(name)) {
        const first = (e as ts.CallExpression).arguments[0];
        const byLeft =
          first !== undefined &&
          ts.isCallExpression(first) &&
          ts.isIdentifier(first.expression) &&
          first.expression.text === 'left';
        const byDeadline =
          first !== undefined && ts.isIdentifier(first) && first.text === OFF_DEADLINE;
        if (byLeft && !leftClamps) {
          problems.push(`${file}:${line} limits by a left() that does not clamp to the deadline`);
        } else if (byDeadline && !deadlineIsCore) {
          problems.push(`${file}:${line} limits by a deadline that is not core's`);
        } else if (!byLeft && !byDeadline) {
          problems.push(
            `${file}:${line} awaits ${name} with a limit that is not the deadline's: ${first?.getText(sf) ?? 'none'}`,
          );
        }
      } else if (name === null || !locals.includes(name)) {
        problems.push(`${file}:${line} awaits ${e.getText(sf).slice(0, 60)} without a time limit`);
      }
    }
    if (ts.isForOfStatement(node) && node.awaitModifier) {
      problems.push(`${file} awaits in a for await loop`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
}

const OFF_ROUTE = 'app/api/platform/auto-response/off/route.ts';
const OFF_PRESS = 'server/services/platform/auto-response-off.ts';
const PLATFORM_ADMIN = 'lib/auth/platform-admin.ts';
/** The route handler's admin gate (review R2-M1), and what it may call in platform-admin.ts. */
const ROUTE_GATE = 'checkPlatformAdminInRouteHandler';
const ROUTE_GATE_CALLS = [
  'verifiedPlatformAdmin',
  'getVerifiedUser',
  'currentVerifiedClaims',
  'holdsNoRecordedBridge',
  'consoleBridgeRecord',
];
/** What reads the proxy's identity header, or starts from it: never on the off press's path. */
const PAGE_SESSION =
  /\b(?:getServerSession|requireSession|requirePlatformAdmin|checkPlatformAdmin|checkPlatformConsoleRead|currentUserIsPlatformAdmin\w*|getVerifiedEmail|SESSION_HEADER_\w+)\b|(?<![.\w])headers\s*\(/;

/** A module's text without its comments (a comment that names a function is not a call of it). */
const codeOnly = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*/g, '');

/** The text of a top-level function or const of a module, by name (syntax tree). */
function declarationText(text: string, name: string): string | null {
  const sf = parse('x.ts', text);
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name) return st.getText(sf);
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === name) return st.getText(sf);
      }
    }
  }
  return null;
}

/**
 * G6, THE OFF PRESS (reviews M1 and R2-M1): its route answers only a page of
 * this origin with its header, before anything is read, and races the whole
 * press against the deadline; the press asks the route handler's admin gate
 * (one name from platform-admin.ts, which reads the cookie session alone,
 * never the proxy's identity header) before its one call of the setter, which
 * is the safe direction only; and neither file awaits anything without a
 * limit.
 */
function offPressProblems(route: string, press: string, platformAdmin: string): string[] {
  const problems: string[] = [];
  const post = route.slice(route.indexOf('export async function POST'));
  const header = post.indexOf(
    "if (request.headers.get(AUTO_RESPONSE_OFF_HEADER) !== '1') return refuse();",
  );
  const origin = post.indexOf('if (!isSameOriginBrowserRequest(request)) return refuse();');
  const firstAwait = post.indexOf('await ');
  if (header < 0 || origin < 0 || !(header < firstAwait && origin < firstAwait)) {
    problems.push('the off route reads something before it checks the header and the origin');
  }
  if (
    !/await withinAutoResponseLimit\(AUTO_RESPONSE_OFF_DEADLINE_MS, press\(deadline\)\)/.test(post)
  ) {
    problems.push('the off route does not bound the whole press by its deadline');
  }
  if (!/cookieSessionOwesStepUp\(supabase, user\)/.test(route)) {
    problems.push('the off route does not ask for the authenticator code');
  }
  problems.push(
    ...unboundedAwaits(OFF_ROUTE, route),
    ...unboundedAwaits(OFF_PRESS, press, ['report']),
  );
  // The press's report() is itself the bounded form, nothing else.
  if (
    !/const report = async \([^)]*\) => \{\s*await withinAutoResponseLimit\(\s*left\(REPORT_MS\),\s*reportError\([^;]*\);\s*\};/.test(
      press,
    )
  ) {
    problems.push("the off press's report() is not bounded by its limit");
  }
  // Review R2-M1: the gate reads the cookie session alone.
  for (const [file, text] of [
    [OFF_ROUTE, route],
    [OFF_PRESS, press],
  ] as const) {
    if (PAGE_SESSION.test(codeOnly(text))) {
      problems.push(`${file} asks a session that starts from the proxy's identity header`);
    }
  }
  const fromAdmin = factsOf(OFF_PRESS, press).imports.filter(
    (i) => i.spec === '@/lib/auth/platform-admin',
  );
  if (fromAdmin.length !== 1 || fromAdmin[0]!.opaque || fromAdmin[0]!.names.join() !== ROUTE_GATE) {
    problems.push(`the off press takes something but ${ROUTE_GATE} from platform-admin.ts`);
  }
  for (const fn of [ROUTE_GATE, ...ROUTE_GATE_CALLS]) {
    const body = declarationText(platformAdmin, fn);
    if (body === null) problems.push(`platform-admin.ts has no ${fn}`);
    else if (PAGE_SESSION.test(codeOnly(body))) {
      problems.push(`platform-admin.ts's ${fn} starts from the proxy's identity header`);
    }
  }
  const pressCode = codeOnly(press);
  const gateAt = pressCode.indexOf(`${ROUTE_GATE}()`);
  const call = pressCode.indexOf("'platform_auto_response_set'");
  if (gateAt < 0 || call < 0 || !(gateAt < call)) {
    problems.push('the off press calls the setter before its gate');
  }
  if (!/actorId !== input\.sessionUserId/.test(press)) {
    problems.push("the off press does not hold the gate's id to the route's");
  }
  if (/requireStepUp/.test(press)) problems.push('the off press asks for a fresh code');
  if ((press.match(/'platform_auto_response_set'/g) ?? []).length !== 1) {
    problems.push('the off press calls the setter more than once');
  }
  const args = /\.rpc\('platform_auto_response_set', \{([\s\S]*?)\}\)/.exec(press)?.[1] ?? '';
  for (const want of [
    "p_name: 'all_off'",
    'p_kind: null',
    'p_value: true',
    'p_expected: null',
    'p_step_up_at: null',
  ]) {
    if (!args.includes(want)) problems.push(`the off press does not send ${want}`);
  }
  return problems;
}

/** The network note: called once in the console's layout, right after its full gate. */
function layoutProblems(text: string): string[] {
  const calls = (text.match(/noteAdminNetworkAfterConsoleGate\(\)/g) ?? []).length;
  const problems: string[] = [];
  if (calls !== 1) problems.push(`the layout notes the network ${calls} times`);
  if (
    !/const session = await requirePlatformAdmin\(\);\s*(?:\/\/[^\n]*\n\s*)*await noteAdminNetworkAfterConsoleGate\(\);/.test(
      text,
    )
  ) {
    problems.push('the layout does not note the network right after its gate');
  }
  return problems;
}

/* ─────────────────────────────── CONTRACT 6: the migrations ─────────────────────────────── */

const GUARDED = [
  'platform_auto_response_state',
  'platform_auto_response_kinds',
  'platform_auto_responses',
  'platform_auto_response_followups',
  'platform_auto_response_overflow',
  'platform_auto_response_changes',
];
const TABLES = [...GUARDED, 'platform_admin_networks'];
const RULE1_FUNCTIONS = [
  'platform_auto_response_set',
  'platform_auto_response_decide',
  'platform_auto_response_in_force',
  '_platform_auto_response_by_setter',
  '_platform_auto_response_live',
  '_platform_auto_response_cluster_epoch',
  '_platform_auto_response_state_guard',
  '_platform_auto_response_kinds_guard',
  '_platform_auto_responses_guard',
  '_platform_auto_response_followups_guard',
  '_platform_auto_response_changes_guard',
  '_platform_auto_response_overflow_guard',
  '_platform_auto_response_refuse_truncate',
];
const OTHER_FUNCTIONS = [
  'platform_auto_response_followup',
  'platform_auto_response_undo',
  'platform_auto_response_kinds_read',
  'platform_auto_response_list',
  'platform_auto_response_sweep',
  'platform_auto_response_purge',
  'platform_admin_network_note',
];

/**
 * THE ALLOWLIST: the files the tripwire excuses, each by its name, the sha256
 * of its bytes (a listed file whose bytes change is read again, and fails),
 * and the reason it is listed (review S4 and R2: fail closed).
 *   - A file after 0484 that names automatic response's tables or functions,
 *     or holds a fail-closed form, also needs `review`: the REVIEW-nnnn that
 *     read it attacker-minded. None today.
 *   - A file up to 0484 (or the seed) that already held a fail-closed form
 *     when the form was added is listed by the script that reads it with this
 *     guard's own reader (apps/web/src/test/migration-tripwire.ts), never by
 *     hand. An entry that no longer excuses anything fails as stale.
 */
interface TripwireAllowed {
  file: string;
  sha256: string;
  reason: string;
  review?: string;
}
const TRIPWIRE_ALLOWED: TripwireAllowed[] = [
  {
    file: 'supabase/migrations/0040_bundles.sql',
    sha256: '5553fc045c302fe1487a780189640b93733322eace1f8bc5c1214dd5d18a84c4',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0109_orders_workflow_foundation.sql',
    sha256: '4f6e6f0b87c201b9ac9319e81971a24e4844fd82019627612f4ddf73b08dc39f',
    reason:
      'Existing before S5-R1, listed by the script: disables a trigger or sets one to replica or always.',
  },
  {
    file: 'supabase/migrations/0120_drop_signature_requested_dead_state.sql',
    sha256: 'c7334d498e43fffba09fb9877f4a3fbeaaa6c958f9fb33c5f70d55ae5642ee6e',
    reason:
      'Existing before S5-R1, listed by the script: disables a trigger or sets one to replica or always.',
  },
  {
    file: 'supabase/migrations/0126_relax_sku_uniqueness_per_location.sql',
    sha256: 'c758059a1c06d1a2ce940c708f77491b828860c2683612b2b9c0bb56db67ec20',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0358_cycle_count_numbers.sql',
    sha256: '5b6e740a9d8fc3c221a6390ff5b0fe9e7eab9c14f6046066c552391e91403e88',
    reason:
      'Existing before S5-R1, listed by the script: disables a trigger or sets one to replica or always.',
  },
  {
    file: 'supabase/migrations/0366_save_purchase_order_draft.sql',
    sha256: '0b5b0b2ae00c2444c670388191d8977b8e2e989b9c9d14b5ff65300963e1099a',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0367_no_retryable_sqlstate_raises.sql',
    sha256: '8ff3d37739f5dff42f23fc99a4805334316a7fed8dc822e057d692f3dd94df7e',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0370_exception_occurrences.sql',
    sha256: '829144843478524a87a6257620383a456a5644fe792c6b89a7c6d7f9e57c820e',
    reason:
      'Existing before S5-R1, listed by the script: disables a trigger or sets one to replica or always.',
  },
  {
    file: 'supabase/migrations/0392_order_secrets_contract.sql',
    sha256: 'ea41c1882f5f9a3f0c60421677ec51cdbe6dcd015ac006ef01f2f578ccd93bf5',
    reason:
      'Existing before S5-R1, listed by the script: disables a trigger or sets one to replica or always.',
  },
  {
    file: 'supabase/migrations/0414_order_signature_images.sql',
    sha256: '3f7a2f6f2cb3a7fbd6fb4c5965a22158df625d466d7d5f5b2eb55e9b4f532342',
    reason:
      'Existing before S5-R1, listed by the script: disables a trigger or sets one to replica or always.',
  },
  {
    file: 'supabase/migrations/0420_permission_override_updates_follow_0322.sql',
    sha256: 'c9ffb382ac62ca6b998d739509dc4345255811a607d921491fb6dba67194a8ad',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0421_categories_select_category_sets.sql',
    sha256: '0ce43a6129c7c7152f3c4c8c42999ecec678ebe9ddcd2be394b92c131d6ccc0d',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0423_item_location_and_event_references_in_own_organization.sql',
    sha256: 'fd3718b5da45e7b936ff706124c6234f7a4d87951db8f107de465948894effdd',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0462_bin_and_category_references_and_fixed_organization.sql',
    sha256: 'd2864d19f114326d43cabe0f733132cb5b0d8b406d5354edeeb5fcf09035c5da',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0463_organization_fixed_on_connected_records.sql',
    sha256: '651d3ec0748b5ce8c8c6a15ef8c588073e6e78935e787627075240142a92c59a',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0464_retry_keys_match_their_record.sql',
    sha256: '94fd6b3cb8fbe29f325f86631011a3a1a802c3ca0213c3ff73dcfada6a6dc513',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0465_connection_records_in_their_organization.sql',
    sha256: '6b7cf55e5781df681cf39a3e0ede984b8d7c49798dd7c549c607d9524bc5ed84',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0466_retry_keys_written_by_their_functions.sql',
    sha256: 'd67b5873b9b69a3b29d67d6416e2b0c3a81974addb4105354bf0267baead4440',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0467_role_and_sign_in_policy_changes_recorded_by_database.sql',
    sha256: '2bf1841a8452e8f90bee29cd0d4f1ad50dbeae377bbbec2fe77b882b0ebadaff',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0471_request_context_reads_by_index.sql',
    sha256: '90fcaeffe7f7494b88855ad003dc87b3427fe9e5b6f02dd42290685b8a74d926',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    file: 'supabase/migrations/0473_membership_rows_added_by_the_server.sql',
    sha256: 'c1349a6dafcd326cf521e51bd5f3ef5cc234b028d866453ba4434d18d8fbaa4f',
    reason:
      'Existing before S5-R1, listed by the script: runs dynamic SQL beside a system catalog read.',
  },
  {
    // The sha256 changes when the rollout kit fills the file's two pins; the
    // kit's fill step writes the new one here in the same commit.
    file: 'supabase/migrations/0490_deleted_items_recorded_quantity_correction.sql',
    sha256: '276b65c9decd1f6c9866b57aa83c16b91428acade9d0251bb901c53c229f2d9d',
    reason:
      'One-time correction of deleted items: switches trg_inventory_items_low_stock off and on again inside its own transaction so no out-of-stock notice is sent, and a post-check refuses to commit unless it reads O again. Names nothing of automatic response.',
    review: 'REVIEW-0490',
  },
  {
    // Re-pinned by 0571: the sha256 changes with the file's bytes (a renumber changes the name too).
    file: 'supabase/migrations/0571_gate_schema_and_helper.sql',
    sha256: 'fe6991a86bca140d6ca0a94394925d52c99a17cad6f91c60a83e6789d2caa415',
    reason:
      'Reads rolbypassrls and rolsuper of the migration role in its preflight and in one function (a read of pg_roles that decides an answer, nothing is altered). Names nothing of automatic response.',
    review: 'REVIEW-0571',
  },
];
const REVIEW = /^REVIEW-[0-9]{4}(-[0-9]{1,3})?$/;

/**
 * Comments out (block comments, nested as Postgres nests them, and line
 * comments), outside quoted text: a comment between a keyword and a name
 * never hides the name (review S4).
 */
function stripComments(sql: string): string {
  let out = '';
  let i = 0;
  let dollar: string | null = null;
  while (i < sql.length) {
    const rest = sql.slice(i);
    if (dollar !== null) {
      // Inside a dollar-quoted body: kept as text (dynamic SQL is read too).
      if (rest.startsWith(dollar)) {
        out += dollar;
        i += dollar.length;
        dollar = null;
        continue;
      }
      out += sql[i];
      i += 1;
      continue;
    }
    const tag = /^\$[A-Za-z_]*\$/.exec(rest);
    if (tag) {
      dollar = tag[0];
      out += dollar;
      i += dollar.length;
      continue;
    }
    if (rest.startsWith("'")) {
      const end = /^'(?:[^']|'')*'?/.exec(rest)![0];
      out += end;
      i += end.length;
      continue;
    }
    if (rest.startsWith('--')) {
      const nl = rest.indexOf('\n');
      i += nl < 0 ? rest.length : nl;
      out += ' ';
      continue;
    }
    if (rest.startsWith('/*')) {
      let depth = 0;
      let j = 0;
      while (j < rest.length) {
        if (rest.startsWith('/*', j)) {
          depth += 1;
          j += 2;
        } else if (rest.startsWith('*/', j)) {
          depth -= 1;
          j += 2;
          if (depth === 0) break;
        } else j += 1;
      }
      i += j;
      out += ' ';
      continue;
    }
    out += sql[i];
    i += 1;
  }
  return out;
}

/**
 * Comments out, lowercased, whitespace collapsed, quotes off identifiers,
 * public. dropped, and a name glued from pieces in quoted text
 * ('platform_auto' || '_response_set') read as the one name.
 */
function normalise(sql: string): string {
  return stripComments(sql)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/"([a-z_][a-z0-9_]*)"/g, '$1')
    .replace(/\bpublic\s*\.\s*/g, '')
    .replace(/'\s*\|\|\s*'/g, '');
}

/** What names automatic response's objects, by a piece of the name (fail closed). */
const NAMES_AUTO_RESPONSE = /auto_resp|admin_netw/;
const either = (names: string[]) => `(?:${names.join('|')})`;
/** Each statement of a normalised file (up to the next ;). */
const statements = (n: string) => n.split(';');

/**
 * The rules of CONTRACT section 6 a file breaks, and rule 0 (review S4, fail
 * closed): a later file that so much as names automatic response's tables or
 * functions, in code or in quoted text (dynamic SQL), fails until it is on
 * TRIPWIRE_ALLOWED. The numbered rules say what it would do.
 */
function tripwireProblems(file: string, sql: string): string[] {
  const n = readForTripwire(file, sql);
  if (typeof n !== 'string') return n;
  const problems: string[] = dangerProblems(file, n);
  const say = (rule: number, what: string) => problems.push(`${file}: rule ${rule}: ${what}`);
  if (NAMES_AUTO_RESPONSE.test(n)) {
    say(
      0,
      "names automatic response's tables or functions (list it with its review, or take it out)",
    );
  }
  const anyGuardedFunction = new RegExp(`\\b${either(RULE1_FUNCTIONS)}\\b`);
  if (
    new RegExp(
      `\\b(?:create or replace|create|alter|drop) (?:function|procedure|routine) (?:if exists )?${either(RULE1_FUNCTIONS)}\\b`,
    ).test(n)
  ) {
    say(1, 'creates, alters or drops a guarded function');
  }
  for (const st of statements(n)) {
    // A list of functions to drop, or an ALTER of a routine, naming a guarded one anywhere.
    if (
      /^\s*(?:drop|alter) (?:function|procedure|routine)\b/.test(st) &&
      anyGuardedFunction.test(st)
    ) {
      say(1, 'drops or alters a guarded function in a list');
    }
    if (
      new RegExp(`\\balter table (?:if exists )?(?:only )?${either(TABLES)}\\b`).test(st) &&
      /\brename\b/.test(st)
    ) {
      say(2, 'renames a guarded table or its columns');
    }
    if (
      /\bcreate (?:or replace )?(?:constraint )?trigger\b/.test(st) &&
      (new RegExp(`\\bon ${either(TABLES)}\\b`).test(st) ||
        /trigger platform_auto_response/.test(st))
    ) {
      say(3, 'creates or replaces a trigger on a guarded table');
    }
    if (
      /\bcreate (?:or replace )?rule\b/.test(st) &&
      new RegExp(`\\bto ${either(TABLES)}\\b`).test(st)
    ) {
      say(6, 'creates a rule on a guarded table');
    }
    if (
      /\bgrant\b/.test(st) &&
      /\bon all (?:functions|tables|routines|procedures|sequences) in schema\b/.test(st)
    ) {
      say(7, 'grants on everything in a schema');
    }
    if (/\balter default privileges\b/.test(st) && /\bgrant\b/.test(st)) {
      say(7, 'changes the default grants');
    }
    if (
      new RegExp(`\\balter table (?:if exists )?(?:only )?${either(GUARDED)}\\b`).test(st) &&
      /(disable trigger|enable replica trigger|enable always trigger|drop constraint|no force row level security|disable row level security)/.test(
        st,
      )
    ) {
      say(2, 'alters a guarded table past its guards');
    }
    if (/\bplatform_auto_response_kinds\b/.test(st) && /'on'/.test(st))
      say(6, "names the kinds with 'on'");
    if (
      new RegExp(
        `\\b(?:update (?:only )?|insert into |delete from (?:only )?)${either(GUARDED)}\\b`,
      ).test(st)
    ) {
      say(6, 'writes a guarded table');
    }
    if (
      /\bgrant\b/.test(st) &&
      new RegExp(`\\b${either([...TABLES, ...RULE1_FUNCTIONS, ...OTHER_FUNCTIONS])}\\b`).test(st) &&
      /\bto\b[^;]*\b(anon|authenticated|public)\b/.test(st)
    ) {
      say(7, 'grants a table or a function to an API role or public');
    }
  }
  if (/\bdrop trigger (?:if exists )?platform_auto_response/.test(n)) say(3, 'drops a trigger');
  if (new RegExp(`\\bdrop table (?:if exists )?(?:[a-z_, ]*?)${either(TABLES)}\\b`).test(n))
    say(3, 'drops a table');
  if (n.includes('session_replication_role')) say(4, 'names session_replication_role');
  if (n.includes('stockpilot.auto_response_set')) say(5, "names the setter's flag");
  return problems;
}

/**
 * A file's tripwireText(), or the one problem that it does not read as SQL
 * (fail closed: what cannot be read cannot be cleared).
 */
function readForTripwire(file: string, sql: string): string | string[] {
  try {
    return tripwireText(sql);
  } catch (e) {
    return [`${file}: rule 8: does not read as SQL (${(e as Error).message})`];
  }
}

/** Rule 8 (review R2, fail closed whatever names it uses): the dangerous forms a file holds. */
function dangerProblems(file: string, n: string): string[] {
  return dangerousForms(n).map((form) => `${file}: rule 8: ${form}`);
}

/**
 * What a file breaks: every file is held to rule 8; a file after 0484 (and
 * the seed) to rules 0 to 8.
 */
function fileProblems(file: string, sql: string, later: boolean): string[] {
  if (later) return tripwireProblems(file, sql);
  const n = readForTripwire(file, sql);
  return typeof n === 'string' ? dangerProblems(file, n) : n;
}

const MIGRATION_0484 = '0484_platform_auto_response.sql';

/**
 * Whether a file under supabase/migrations is read as LATER than 0484: every
 * file whatever its name (a timestamped name, 0484_fix.sql, a file with no
 * number), but 0484 itself and the ones numbered before it (review S4).
 */
function isLaterMigration(relPath: string): boolean {
  if (relPath === MIGRATION_0484) return false;
  const m = /^(\d{4})_[^/]*\.sql$/.exec(relPath);
  return !(m && Number(m[1]) < 484);
}

/** Every file under a directory, by its path from that directory. */
function filesUnder(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? filesUnder(path.join(dir, e.name), `${prefix}${e.name}/`)
      : [`${prefix}${e.name}`],
  );
}

interface MigrationFile {
  file: string;
  bytes: Buffer;
  /** After 0484 (any name but 0484 and the ones before it), or the seed. */
  later: boolean;
}

/** Every file under supabase/migrations whatever its name, and the seed. */
function migrationFiles(): MigrationFile[] {
  const out = filesUnder(MIGRATIONS).map((f) => ({
    file: `supabase/migrations/${f}`,
    bytes: readFileSync(path.join(MIGRATIONS, f)),
    later: isLaterMigration(f),
  }));
  const seed = path.join(REPO, 'supabase/seed.sql');
  if (existsSync(seed))
    out.push({ file: 'supabase/seed.sql', bytes: readFileSync(seed), later: true });
  return out;
}

/** The files the name rules read: every later file under supabase/migrations, and the seed. */
function laterFiles(): Array<{ file: string; sql: string }> {
  return migrationFiles()
    .filter((f) => f.later)
    .map((f) => ({ file: f.file, sql: f.bytes.toString('utf8') }));
}

/**
 * Every file's problems, but those of a listed file whose bytes are still the
 * listed ones; a listed file whose bytes changed is read again and says so;
 * an entry that excuses nothing is stale.
 */
function tripwireRun(files: MigrationFile[], list: TripwireAllowed[]): string[] {
  const listed = new Map(list.map((e) => [e.file, e]));
  const out: string[] = [];
  for (const f of files) {
    const problems = fileProblems(f.file, f.bytes.toString('utf8'), f.later);
    const entry = listed.get(f.file);
    if (entry !== undefined && entry.sha256 === sha256Hex(f.bytes)) {
      if (problems.length === 0)
        out.push(`${f.file}: on the allowlist, and nothing to excuse (stale)`);
      continue;
    }
    if (entry !== undefined && problems.length > 0) {
      out.push(`${f.file}: on the allowlist, but its bytes changed: read again`);
    }
    out.push(...problems);
  }
  return out;
}

function allowlistProblems(list: TripwireAllowed[], exists: (f: string) => boolean): string[] {
  const later = (file: string) =>
    file === 'supabase/seed.sql' ||
    (file.startsWith('supabase/migrations/') &&
      isLaterMigration(file.slice('supabase/migrations/'.length)));
  const seen = new Set<string>();
  return list.flatMap((e) => {
    const out: string[] = [];
    if (seen.has(e.file)) out.push(`${e.file}: listed twice`);
    seen.add(e.file);
    if (!exists(e.file)) out.push(`${e.file}: on the allowlist and not there`);
    if (!/^[0-9a-f]{64}$/.test(e.sha256)) out.push(`${e.file}: no sha256 of its bytes`);
    if (e.reason.trim().length < 20) out.push(`${e.file}: no reason given`);
    if (later(e.file) && !REVIEW.test(e.review ?? '')) {
      out.push(`${e.file}: a file after 0484 needs its review (REVIEW-nnnn)`);
    }
    if (e.review !== undefined && !REVIEW.test(e.review)) {
      out.push(`${e.file}: the review ${e.review} is not REVIEW-nnnn`);
    }
    return out;
  });
}

/** The two guard-compared statements, from the guards' own calls (the third argument). */
function guardTexts(sql0484: string): Record<'state' | 'kinds', string | null> {
  const n = normalise(sql0484);
  const out: Record<'state' | 'kinds', string | null> = { state: null, kinds: null };
  const re =
    /_platform_auto_response_by_setter\( ?v_ctx ?, ?'_platform_auto_response_(state|kinds)_guard\(\)' ?, ?'([^']+)' ?\)/g;
  for (const m of n.matchAll(re)) out[m[1] as 'state' | 'kinds'] = m[2]!;
  return out;
}

/** How many times a whole statement appears: bounded on both sides, never as a prefix. */
function wholeCount(n: string, statement: string): number {
  let count = 0;
  for (let i = n.indexOf(statement); i >= 0; i = n.indexOf(statement, i + 1)) {
    const before = i === 0 ? ' ' : n[i - 1]!;
    const after = n[i + statement.length] ?? ';';
    if (/[\s';(]/.test(before) && /[;']/.test(after)) count += 1;
  }
  return count;
}

function exactlyTwiceProblems(sql0484: string): string[] {
  const n = normalise(sql0484);
  const texts = guardTexts(sql0484);
  const problems: string[] = [];
  for (const which of ['state', 'kinds'] as const) {
    const text = texts[which];
    if (text === null || !text.startsWith('update ')) {
      problems.push(`the ${which} guard's statement could not be read`);
      continue;
    }
    const c = wholeCount(n, text);
    if (c !== 2) problems.push(`the ${which} guard's statement appears ${c} times, not twice`);
  }
  return problems;
}

/* ─────────────────────────────── reading the repository ─────────────────────────────── */

const allFiles = (): Files =>
  new Map(sourceFiles(WEB_SRC).map((file) => [rel(file), readFileSync(file, 'utf8')] as const));
const readSrc = (file: string) => readFileSync(path.join(WEB_SRC, file), 'utf8');
const SQL_0484 = () => readFileSync(path.join(MIGRATIONS, MIGRATION_0484), 'utf8');

function listDir(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? listDir(path.join(dir, e.name), `${prefix}${e.name}/`)
      : /\.test\.(ts|tsx)$/.test(e.name)
        ? []
        : [`${prefix}${e.name}`],
  );
}

/* ─────────────────────────────── the tests ─────────────────────────────── */

/**
 * Read every real source file once, here, so no test pays for it: the first
 * pass is about 2 s on a quiet machine (measured, Node 24) and several times
 * that on a loaded CI runner, which is more than a test should be asked to
 * absorb. A hook has its own limit; it is 60 s to leave room for that.
 */
beforeAll(() => {
  for (const [file, text] of allFiles()) factsOf(file, text);
}, 60_000);

describe('automatic response acts on nothing (releases S5-R1 and S5-R3a)', () => {
  const files = allFiles();

  it.each(Object.keys(MODULES))(
    '%s imports exactly its list, names only its functions, writes nothing',
    (file) => {
      expect(moduleProblems(file, readSrc(file), MODULES[file]!)).toEqual([]);
    },
  );

  it('each module is imported by exactly its listed files: the decision by its listed detectors only, the in-force read by none yet (G4)', () => {
    expect(importerProblems(files)).toEqual([]);
    expect(MODULES[`${AR}/in-force.ts`]!.importers).toEqual([]);
  });

  it('each detector takes only the scheduler, asks exactly its kinds, and never waits on it or uses its answer (G4, S5-R3a)', () => {
    expect(detectorProblems(files)).toEqual([]);
    // The five signals of this release, and not the source slow-down.
    expect(Object.keys(DETECTORS).sort()).toEqual([
      'app/api/cron/audit-anomalies/route.ts',
      'lib/auth/login-device.ts',
      'lib/export-rate-limit.ts',
      'server/security/passkey-detector.ts',
      'server/services/sign-in-alert-report.ts',
    ]);
    expect(
      Object.values(DETECTORS)
        .flatMap((d) => d.kinds)
        .sort(),
    ).toEqual(AUTO_RESPONSE_KINDS.filter((k) => k !== 'slow_public_source').sort());
  });

  it('outside its modules, no code names the family of 0484 functions (G3)', () => {
    expect(familyProblems(files)).toEqual([]);
  });

  it('the files that name each acting door are exactly the reviewed ones; no enforcement function is named (G1)', () => {
    expect(doorProblems(files)).toEqual([]);
  });

  it('the files that read the Supabase base URL are exactly the reviewed ones (G1)', () => {
    expect(supabaseBaseUrlProblems(files)).toEqual([]);
  });

  it('the directory holds exactly its files, and enforce/ is empty (G2)', () => {
    expect(directoryProblems(listDir(path.join(WEB_SRC, AR)))).toEqual([]);
    expect(listDir(path.join(WEB_SRC, AR, 'enforce'))).toEqual(['.gitkeep']);
    expect(enforcementTableProblems(readSrc(`${AR}/decide.ts`))).toEqual([]);
  });

  it('only armed.ts names the host setting, it compares exactly, and no configuration sets it (G5)', () => {
    expect(hostSettingProblems(files)).toEqual([]);
    for (const config of CONFIGS) {
      const full = path.join(REPO, config);
      if (existsSync(full)) expect(readFileSync(full, 'utf8'), config).not.toContain(HOST_SETTING);
    }
    const workflows = path.join(REPO, '.github/workflows');
    if (existsSync(workflows)) {
      for (const f of readdirSync(workflows)) {
        expect(readFileSync(path.join(workflows, f), 'utf8'), f).not.toContain(HOST_SETTING);
      }
    }
    expect(readSrc('lib/env.ts')).not.toContain(HOST_SETTING);
  });

  it('every press that loosens asks for a fresh code; only the safe directions are one tap (G6)', () => {
    expect(pressProblems(readSrc('server/actions/platform/auto-response.ts'))).toEqual([]);
    // Core's rule, which the presses follow (the setter holds the same).
    expect(
      autoResponseModeChangeNeeds('hold_invites_after_not_me', 'record_only', 'on').freshCode,
    ).toBe(true);
    expect(autoResponseModeChangeNeeds('keep_restore_point', 'on', 'record_only').freshCode).toBe(
      true,
    );
    expect(autoResponseModeChangeNeeds('slow_public_source', 'on', 'off').freshCode).toBe(false);
    expect(autoResponseModeChangeNeeds('slow_public_source', 'off', 'record_only').freshCode).toBe(
      false,
    );
    expect(autoResponseCapChangeNeedsCode('slow_public_source', 'per_hour', 5, 6)).toBe(true);
    expect(autoResponseCapChangeNeedsCode(null, 'preserve_runaway_per_hour', 100, 60)).toBe(true);
    expect(autoResponseCapChangeNeedsCode('slow_public_source', 'per_hour', 6, 5)).toBe(false);
  });

  it("the network note is called only from the console's layout, once, right after its full gate", () => {
    expect(layoutProblems(readSrc('app/(platform)/layout.tsx'))).toEqual([]);
  });

  it('the off press is its own route, gated before its one safe call, and waits on nothing without a limit (M1)', () => {
    expect(
      offPressProblems(readSrc(OFF_ROUTE), readSrc(OFF_PRESS), readSrc(PLATFORM_ADMIN)),
    ).toEqual([]);
  });

  it('no migration after 0484, and not the seed, reaches past the guards; no migration holds an unlisted fail-closed form (CONTRACT 6, G7)', () => {
    expect(tripwireRun(migrationFiles(), TRIPWIRE_ALLOWED)).toEqual([]);
    expect(allowlistProblems(TRIPWIRE_ALLOWED, (f) => existsSync(path.join(REPO, f)))).toEqual([]);
    // Every later file is among those read (the name rules too).
    expect(laterFiles().every((f) => migrationFiles().some((m) => m.file === f.file))).toBe(true);
  });

  it("0484's two guard-compared statements each appear exactly twice, as whole statements", () => {
    expect(exactlyTwiceProblems(SQL_0484())).toEqual([]);
    // The prefix alone is more than twice: the count is of the whole statement.
    const n = normalise(SQL_0484());
    expect((n.match(/update platform_auto_response_kinds as k set/g) ?? []).length).toBeGreaterThan(
      2,
    );
  });
});

/* ─────────────────────────────── G8: the self-tests ─────────────────────────────── */

describe('the guard finds each kind of violation (G8)', () => {
  const files = allFiles();
  const decide = readSrc(`${AR}/decide.ts`);
  const actions = readSrc('server/actions/platform/auto-response.ts');
  const sql = SQL_0484();

  it('a module that imports something off its list', () => {
    const planted = `import { revokeAllSessionsForUser } from '@/server/services/team';\n${decide}`;
    const found = moduleProblems(`${AR}/decide.ts`, planted, MODULES[`${AR}/decide.ts`]!);
    expect(found).toContain(`${AR}/decide.ts imports @/server/services/team (not on its list)`);
    expect(found).toContain(`${AR}/decide.ts names the acting door revokeAllSessionsForUser`);
  });

  it('a module that calls a function off its list, by a name not written out, or off the primary', () => {
    const rule = MODULES[`${AR}/in-force.ts`]!;
    expect(moduleProblems('x.ts', "admin.rpc('platform_auto_response_set', {});", rule)).toContain(
      'x.ts calls platform_auto_response_set (not on its list)',
    );
    expect(moduleProblems('x.ts', 'const n = name; admin.rpc(n, {});', rule)).toContain(
      'x.ts calls .rpc with a name that is not written out',
    );
    expect(
      moduleProblems(
        'x.ts',
        "admin.rpc('platform_auto_response_in_force', {}, { get: true });",
        rule,
      ),
    ).toContain('x.ts calls off the primary or with options (get or head)');
    expect(
      moduleProblems('x.ts', "admin.from('api_keys').update({ revoked_at: 'now' });", rule),
    ).toEqual(
      expect.arrayContaining(['x.ts reads api_keys (not on its list)', 'x.ts writes with .update']),
    );
    expect(
      moduleProblems('x.ts', "const f = 'platform_auto_response_kinds_apply';", rule),
    ).toContain('x.ts names an enforcement function');
  });

  it('a new importer of the decision module, or of the in-force read (a detector wired)', () => {
    const planted = new Map(files);
    planted.set(
      'server/security/refused-code-watch.ts',
      "import { scheduleAutoResponseDecision } from '@/server/security/auto-response/decide';",
    );
    planted.set(
      'server/lib/export.ts',
      "import { autoResponseInForce } from '../security/auto-response/in-force';",
    );
    planted.set(
      'lib/export-rate-limit.ts',
      `import { autoResponseInForce } from '@/server/security/auto-response/in-force';\n${files.get('lib/export-rate-limit.ts')}`,
    );
    expect(importerProblems(planted)).toEqual(
      expect.arrayContaining([
        `server/security/refused-code-watch.ts imports ${AR}/decide.ts (not on its list)`,
        `server/lib/export.ts imports ${AR}/in-force.ts (not on its list)`,
        `lib/export-rate-limit.ts imports ${AR}/in-force.ts (not on its list)`,
      ]),
    );
    // A listed detector that stops asking is found too.
    const gone = new Map(files);
    gone.set('server/security/passkey-detector.ts', 'export const nothing = 1;');
    expect(importerProblems(gone)).toContain(
      `server/security/passkey-detector.ts no longer imports ${AR}/decide.ts`,
    );
  });

  it('a detector that asks another kind, waits on the scheduler, uses its answer, hands it on, or calls it outside a try (S5-R3a)', () => {
    const file = 'lib/export-rate-limit.ts';
    const text = files.get(file)!;
    const plant = (t: string) => detectorProblems(new Map([...files, [file, t]]));
    expect(
      plant(text.replace("kind: 'prove_again_export_burst'", "kind: 'slow_public_source'")),
    ).toEqual(
      expect.arrayContaining([
        `${file} asks slow_public_source (not its kinds)`,
        `${file} no longer asks prove_again_export_burst`,
      ]),
    );
    expect(
      plant(text.replace('    scheduleAutoResponseDecision({', '    await scheduleAutoResponseDecision({')),
    ).toContain(`${file} awaits or uses what scheduleAutoResponseDecision returns`);
    expect(
      plant(text.replace('    scheduleAutoResponseDecision({', '    const d = scheduleAutoResponseDecision({')),
    ).toContain(`${file} awaits or uses what scheduleAutoResponseDecision returns`);
    expect(plant(`${text}\nexport const s = scheduleAutoResponseDecision;\n`)).toContain(
      `${file} hands scheduleAutoResponseDecision on instead of calling it`,
    );
    expect(
      plant(
        `${text}\nexport function also(): void {\n  scheduleAutoResponseDecision({ kind: 'prove_again_export_burst' } as never);\n}\n`,
      ),
    ).toContain(`${file} calls scheduleAutoResponseDecision outside a try`);
    expect(
      plant(
        text.replace(
          "import { scheduleAutoResponseDecision } from '@/server/security/auto-response/decide';",
          '',
        ),
      ),
    ).toContain(`${file} does not take scheduleAutoResponseDecision`);
  });

  it('a second call to the scheduler in an already listed file fails, whatever kind it names (S5-R3a)', () => {
    const second = (kind: string) =>
      `\nexport function secondAsk(): void {\n  try {\n    scheduleAutoResponseDecision({ kind: '${kind}' } as never);\n  } catch {\n    // none\n  }\n}\n`;
    for (const [file, rule] of Object.entries(DETECTORS)) {
      const text = files.get(file)!;
      const plant = (t: string) => detectorProblems(new Map([...files, [file, t]]));
      // Another call naming one of the file's own kinds.
      const again = plant(`${text}${second(rule.kinds[0]!)}`);
      expect(again.filter((p) => p.includes('makes'))).toHaveLength(1);
      // And one naming a kind that is not in the file at all.
      const other = plant(`${text}${second('slow_public_source')}`);
      expect(other.filter((p) => p.includes('makes'))).toHaveLength(1);
    }
  });

  it('an import from enforce/', () => {
    const planted = new Map(files);
    planted.set(`${AR}/x.ts`, "import { endSession } from './enforce/end-session';");
    expect(importerProblems(planted)).toContain(`${AR}/x.ts imports from enforce/`);
  });

  it('a file outside the modules that names the family, also when the name is built', () => {
    const planted = new Map(files);
    planted.set(
      'server/jobs/x.ts',
      "const fn = 'platform_auto_' + 'response_set'; admin.rpc(`platform_auto_response_${'set'}`);",
    );
    expect(familyProblems(planted)).toEqual(['server/jobs/x.ts names "platform_auto_response_"']);
  });

  it('a new file that names an acting door', () => {
    const planted = new Map(files);
    planted.set(
      'server/security/passkey-watch.ts',
      "await admin.rpc('passkey_end_bridge_session', {});",
    );
    expect(doorProblems(planted)).toContain(
      'server/security/passkey-watch.ts names the acting door passkey_end_bridge_session (not reviewed)',
    );
  });

  it('a module in enforce/, or a new file in the directory, and an enforcement in the table', () => {
    expect(directoryProblems([...AR_FILES, 'enforce/end-session.ts'])).toContain(
      `${AR}/enforce/end-session.ts is not on the list`,
    );
    expect(directoryProblems(AR_FILES.filter((f) => f !== 'enforce/.gitkeep'))).toEqual(
      expect.arrayContaining([`${AR}/enforce/.gitkeep is missing`, `${AR}/enforce/ is missing`]),
    );
    const planted = decide.replace(
      'Object.freeze({})',
      'Object.freeze({ end_unexplained_session: endSession })',
    );
    expect(enforcementTableProblems(planted)).toEqual([
      'decide.ts has an enforcement in its table',
    ]);
  });

  it('the host setting named elsewhere, or not compared exactly', () => {
    const planted = new Map(files);
    planted.set(
      'lib/env.ts',
      `${files.get('lib/env.ts')}\nconst x = process.env.STOCKPILOT_AUTO_RESPONSE;`,
    );
    planted.set(
      `${AR}/armed.ts`,
      "export const isArmed = () => process.env.STOCKPILOT_AUTO_RESPONSE?.trim() === 'armed';",
    );
    expect(hostSettingProblems(planted)).toEqual([
      'lib/env.ts names the host setting',
      'armed.ts does not compare the variable exactly with armed',
    ]);
  });

  it('a press that loosens without a fresh code, or calls before its gate', () => {
    expect(
      pressProblems(
        actions.replace(
          /(function releaseAllOffAction[\s\S]*?)gate\(true, tag\)/,
          '$1gate(false, tag)',
        ),
      ),
    ).toContain('releaseAllOffAction is not gated as its rule says');
    expect(
      pressProblems(
        actions.replace(
          'checkPlatformAdmin(freshCode ? { requireStepUp: true } : {})',
          'checkPlatformAdmin({})',
        ),
      ),
    ).toContain('the gate does not ask checkPlatformAdmin for a fresh code when one is needed');
    const early = actions.replace(
      '  const tag = `${TAG}.resume`;\n',
      "  const tag = `${TAG}.resume`;\n  await set({ actorId: '', stepUpAt: null }, { name: 'resume', kind: null, value: null, expected: null }, 1, tag);\n",
    );
    expect(pressProblems(early)).toContain('resumeAutoResponseKindAction calls before its gate');
    expect(
      pressProblems(
        `${actions}\nexport async function sneak() { await createAdminClient().rpc('platform_auto_response_set', {}); }\n`,
      ),
    ).toEqual(expect.arrayContaining(['the setter is called outside set()']));
  });

  it.each([
    [
      1,
      'create or replace function public.platform_auto_response_set(p uuid) returns jsonb language sql as $$ select null $$;',
    ],
    [1, 'DROP FUNCTION "public"."_platform_auto_response_kinds_guard"();'],
    [2, 'alter table only public.platform_auto_response_kinds\n  disable trigger all;'],
    [2, 'ALTER TABLE platform_auto_response_state NO FORCE ROW LEVEL SECURITY;'],
    [
      3,
      'drop trigger if exists platform_auto_response_kinds_guard on public.platform_auto_response_kinds;',
    ],
    [3, 'drop table if exists public.platform_admin_networks;'],
    [4, "set session_replication_role = 'replica';"],
    [5, "select set_config('stockpilot.auto_response_set', '1', true);"],
    [
      6,
      "update public.platform_auto_response_kinds set mode = 'on' where kind = 'pause_auto_delete';",
    ],
    [6, 'insert into platform_auto_response_changes (id) values (gen_random_uuid());'],
    [6, 'delete from public.platform_auto_responses;'],
    [7, 'grant select on public.platform_auto_response_kinds to authenticated;'],
    [
      7,
      'grant execute on function public.platform_auto_response_list(integer, text, text, integer) to anon;',
    ],
  ])('CONTRACT 6 rule %i is found', (rule, planted) => {
    const found = tripwireProblems('supabase/migrations/0999_planted.sql', planted);
    expect(found.some((p) => p.includes(`rule ${rule}:`))).toBe(true);
  });

  // Review S4: the forms its scratch run got past, each found by its rule.
  it.each([
    [
      1,
      'a list of functions to drop',
      'drop function public.other_fn(), public._platform_auto_response_kinds_guard();',
    ],
    [
      1,
      'a comment between the keyword and the name',
      'drop function /* tidy */ public._platform_auto_response_kinds_guard();\ncreate or replace function -- note\n public.platform_auto_response_set() returns void language sql as $$ $$;',
    ],
    [
      1,
      'an alter routine',
      'alter routine public.platform_auto_response_decide(uuid) owner to postgres;',
    ],
    [1, 'an alter procedure', 'alter procedure public._platform_auto_response_live() rename to x;'],
    [
      3,
      'create or replace trigger',
      'create or replace trigger t before update on public.platform_auto_response_kinds for each row execute function public.f();',
    ],
    [
      2,
      'alter table ... rename',
      'alter table public.platform_auto_response_kinds rename to platform_auto_response_kinds_old;',
    ],
    [
      2,
      'alter table ... rename column',
      'alter table only public.platform_auto_responses rename column kind to k;',
    ],
    [
      6,
      'create rule',
      'create or replace rule r as on update to public.platform_auto_response_kinds do instead nothing;',
    ],
    [
      7,
      'grant on all functions in schema',
      'grant execute on all functions in schema public to anon;',
    ],
    [
      7,
      'grant on all tables in schema',
      'GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;',
    ],
    [
      7,
      'default grants',
      'alter default privileges in schema public grant execute on functions to anon;',
    ],
    [
      2,
      'dynamic SQL in a do block',
      "do $$ begin execute 'alter table ' || 'platform_auto_response_kinds' || ' disable trigger all'; end $$;",
    ],
    [
      6,
      'dynamic SQL in a do block, its name glued from pieces',
      "do $x$ begin execute format('update %I set mode = %L', 'platform_auto' || '_response_kinds', 'on'); end $x$;",
    ],
  ])('CONTRACT 6 rule %i finds %s', (rule, _what, planted) => {
    const found = tripwireProblems('supabase/migrations/0999_planted.sql', planted);
    expect(found.some((p) => p.includes(`rule ${rule}:`))).toBe(true);
    // And the fail-closed rule, whenever a guarded object is named.
    if (/auto_resp|admin_netw/i.test(planted)) {
      expect(found.some((p) => p.includes('rule 0:'))).toBe(true);
    }
  });

  it('fail closed: a later file that only names one of the guarded objects fails until it is listed', () => {
    expect(
      tripwireProblems(
        'supabase/migrations/0999_reads.sql',
        "select mode from public.platform_auto_response_kinds where kind = 'x';",
      ),
    ).toEqual([
      "supabase/migrations/0999_reads.sql: rule 0: names automatic response's tables or functions (list it with its review, or take it out)",
    ]);
    // In a comment it is not code, and is not read.
    expect(
      tripwireProblems(
        'supabase/migrations/0999_fine.sql',
        '-- platform_auto_response_kinds is not touched here\ncreate table public.other (id uuid); /* nor platform_admin_networks */ grant select on public.other to authenticated;',
      ),
    ).toEqual([]);
  });

  it('every file under the migrations is read, whatever its name', () => {
    expect(isLaterMigration('0999_next.sql')).toBe(true);
    expect(isLaterMigration('0484_fix.sql')).toBe(true);
    expect(isLaterMigration('20261128120000_timestamped.sql')).toBe(true);
    expect(isLaterMigration('notes.txt')).toBe(true);
    expect(isLaterMigration('sub/0300_nested.sql')).toBe(true);
    expect(isLaterMigration('0484_platform_auto_response.sql')).toBe(false);
    expect(isLaterMigration('0483_held_uploads.sql')).toBe(false);
    // The real directory: every file but 0484 and the ones before it.
    const read = laterFiles().map((f) => f.file);
    for (const f of filesUnder(MIGRATIONS)) {
      expect(read.includes(`supabase/migrations/${f}`)).toBe(isLaterMigration(f));
    }
  });

  it('an allowlist entry whose file is not there, with no hash, no reason, listed twice, or a later file without its review', () => {
    const HASH = 'a'.repeat(64);
    expect(
      allowlistProblems(
        [
          {
            file: 'supabase/migrations/0999_gone.sql',
            sha256: HASH,
            review: 'REVIEW-0001',
            reason: 'reads the kinds for a report, nothing more',
          },
          {
            file: 'supabase/migrations/0484_platform_auto_response.sql',
            sha256: HASH,
            review: 'reviewed by me',
            reason: 'reads the kinds for a report, nothing more',
          },
          {
            file: 'supabase/migrations/0484_platform_auto_response.sql',
            sha256: 'not a hash',
            reason: '',
          },
          {
            file: 'supabase/seed.sql',
            sha256: HASH,
            reason: 'sets the lab up, nothing that reaches the guards',
          },
        ],
        (f) => existsSync(path.join(REPO, f)),
      ),
    ).toEqual([
      'supabase/migrations/0999_gone.sql: on the allowlist and not there',
      'supabase/migrations/0484_platform_auto_response.sql: the review reviewed by me is not REVIEW-nnnn',
      'supabase/migrations/0484_platform_auto_response.sql: listed twice',
      'supabase/migrations/0484_platform_auto_response.sql: no sha256 of its bytes',
      'supabase/migrations/0484_platform_auto_response.sql: no reason given',
      'supabase/seed.sql: a file after 0484 needs its review (REVIEW-nnnn)',
    ]);
  });

  // Review R2: forms its scratch run got past, decoded before they are matched.
  it.each([
    [
      "a Unicode-escaped identifier (the reviewer's first statement)",
      'alter table U&"platform\\005fauto\\005fresponse\\005fkinds" disable trigger user;',
      [0, 2, 8],
    ],
    [
      'a Unicode-escaped identifier with its own escape character',
      `alter table U&"platform!005fauto!005fresponse!005fkinds" UESCAPE '!' disable trigger all;`,
      [0, 2, 8],
    ],
    [
      'an E-string with a hex escape, in dynamic SQL',
      "do $$ begin execute E'update platform\\x5fauto\\x5fresponse\\x5fkinds set mode = ''on'''; end $$;",
      [0, 6],
    ],
    [
      'a name built with chr()',
      "do $$ begin execute 'delete from ' || 'platform_auto' || chr(95) || 'responses'; end $$;",
      [0, 6],
    ],
    [
      'a name built with concat()',
      "do $$ begin execute concat('insert into platform_au', 'to_response_changes (id) values (gen_random_uuid())'); end $$;",
      [0, 6],
    ],
  ])('the tripwire decodes %s', (_what, planted, rules) => {
    const found = tripwireProblems('supabase/migrations/0999_planted.sql', planted);
    for (const rule of rules)
      expect(
        found.some((p) => p.includes(`rule ${rule}:`)),
        `rule ${rule}`,
      ).toBe(true);
  });

  // Review R2: fail closed whatever names the file uses (rule 8), in every file.
  it.each([
    [
      "a loop over the catalog that disables triggers (the reviewer's second statement)",
      "do $$ declare r record; begin for r in select tablename from pg_tables where schemaname = 'public' and tablename like 'platform%response%' loop execute format('alter table %I disable trigger user', r.tablename); end loop; end $$;",
      [
        'disables a trigger or sets one to replica or always',
        'runs dynamic SQL beside a system catalog read',
      ],
    ],
    [
      'a trigger disabled on any table',
      'alter table public.other disable trigger all;',
      ['disables a trigger or sets one to replica or always'],
    ],
    [
      'a trigger set to replica',
      'alter table public.other enable replica trigger t;',
      ['disables a trigger or sets one to replica or always'],
    ],
    [
      'a trigger set to always',
      'alter table public.other enable always trigger t;',
      ['disables a trigger or sets one to replica or always'],
    ],
    [
      'session_replication_role',
      "select set_config('session_replication_role', 'replica', true);",
      ['names session_replication_role'],
    ],
    [
      'dynamic SQL beside information_schema',
      "do $$ declare t text; begin for t in select table_name from information_schema.tables loop execute 'alter table ' || t || ' owner to postgres'; end loop; end $$;",
      ['runs dynamic SQL beside a system catalog read'],
    ],
    [
      'dynamic SQL beside pg_proc',
      'do $$ declare f text; begin select proname into f from pg_proc limit 1; execute format($q$alter function %I security invoker$q$, f); end $$;',
      ['runs dynamic SQL beside a system catalog read'],
    ],
    [
      'a role granted to a role',
      'grant service_role to authenticated;',
      ['grants a role to a role'],
    ],
    [
      'a role granted to a role in dynamic SQL',
      "do $$ begin execute 'grant service_role to anon'; end $$;",
      ['grants a role to a role'],
    ],
    [
      'a role made with another role in it',
      'create role helper in role service_role;',
      ['grants a role to a role'],
    ],
    ['bypassrls', 'alter role authenticated bypassrls;', ['names bypassrls']],
    ['a superuser', 'alter role authenticator superuser;', ['makes a superuser']],
    [
      'an event trigger',
      'create event trigger watch on ddl_command_end execute function public.f();',
      ['creates, alters or drops an event trigger'],
    ],
    [
      'an event trigger altered',
      'alter event trigger watch disable;',
      ['creates, alters or drops an event trigger'],
    ],
    ['set role', 'set role service_role;', ['switches role']],
    [
      'set local role, in a block',
      'do $$ begin set local role postgres; end $$;',
      ['switches role'],
    ],
    ['set session authorization', 'set session authorization postgres;', ['switches role']],
    ["set_config('role')", "select set_config('role', 'service_role', true);", ['switches role']],
  ])('rule 8 fails closed on %s, whatever it names', (_what, planted, forms) => {
    // In a file numbered BEFORE 0484 too: rule 8 holds every file.
    const found = fileProblems('supabase/migrations/0300_planted.sql', planted, false);
    expect(found).toEqual(forms.map((f) => `supabase/migrations/0300_planted.sql: rule 8: ${f}`));
  });

  it('rule 8 does not fire on the ordinary forms it sits beside', () => {
    for (const fine of [
      "update public.org_members set role = 'owner' where user_id = $1;",
      "insert into public.org_members (role) values ('admin') on conflict (id) do update set role = excluded.role;",
      'grant select on public.other to authenticated;',
      'grant execute on function public.f() to service_role;',
      "comment on table public.other is 'no grant to anon or authenticated';",
      'create trigger t before update on public.other for each row execute function public.f();',
      "do $$ begin if exists (select 1 from information_schema.tables where table_name = 'x') then raise notice 'x'; end if; end $$;",
      '-- set role postgres; disable trigger all; grant a to b;\ncreate table public.other (id uuid);',
    ]) {
      expect(fileProblems('supabase/migrations/0300_fine.sql', fine, false), fine).toEqual([]);
    }
  });

  it('a file that does not read as SQL fails closed', () => {
    expect(
      fileProblems('supabase/migrations/0300_odd.sql', "select 'unterminated;", false),
    ).toEqual([
      expect.stringMatching(/^supabase\/migrations\/0300_odd\.sql: rule 8: does not read as SQL/),
    ]);
  });

  it('a listed file is excused only while its bytes are the listed ones; an entry that excuses nothing is stale', () => {
    const bytes = Buffer.from('alter table public.other disable trigger all;\n');
    const file: MigrationFile = {
      file: 'supabase/migrations/0300_listed.sql',
      bytes,
      later: false,
    };
    const entry: TripwireAllowed = {
      file: file.file,
      sha256: sha256Hex(bytes),
      reason: 'a backfill that pauses its own trigger',
    };
    expect(tripwireRun([file], [entry])).toEqual([]);
    // One byte more, and it is read again.
    const changed = { ...file, bytes: Buffer.concat([bytes, Buffer.from('select 1;\n')]) };
    expect(tripwireRun([changed], [entry])).toEqual([
      'supabase/migrations/0300_listed.sql: on the allowlist, but its bytes changed: read again',
      'supabase/migrations/0300_listed.sql: rule 8: disables a trigger or sets one to replica or always',
    ]);
    // Unlisted, it fails; listed with nothing to excuse, the entry is stale.
    expect(tripwireRun([file], [])).toEqual([
      'supabase/migrations/0300_listed.sql: rule 8: disables a trigger or sets one to replica or always',
    ]);
    const plain = { ...file, bytes: Buffer.from('select 1;\n') };
    expect(tripwireRun([plain], [{ ...entry, sha256: sha256Hex(plain.bytes) }])).toEqual([
      'supabase/migrations/0300_listed.sql: on the allowlist, and nothing to excuse (stale)',
    ]);
  });

  it('a guard-compared statement copied a third time, or edited in one place, is found', () => {
    const texts = guardTexts(sql);
    expect(texts.kinds).not.toBeNull();
    // A third whole copy (a later edit that duplicates the setter's statement).
    const third = `${sql}\n${texts.kinds};\n`;
    expect(exactlyTwiceProblems(third)).toEqual([
      "the kinds guard's statement appears 3 times, not twice",
    ]);
    // The setter's statement changed but not the guard's text.
    const edited = sql.replace('where k.kind = v_k.kind;', 'where k.kind = v_k.kind and true;');
    expect(exactlyTwiceProblems(edited)).toEqual([
      "the kinds guard's statement appears 1 times, not twice",
    ]);
    // A prefix is not a whole statement.
    expect(wholeCount('update x set a = 1, b = 2; update x set a = 1;', 'update x set a = 1')).toBe(
      1,
    );
  });

  it('the network note before the gate, or moved off it', () => {
    const layout = readSrc('app/(platform)/layout.tsx');
    expect(
      layoutProblems(
        layout.replace(
          'const session = await requirePlatformAdmin();',
          'await noteAdminNetworkAfterConsoleGate();\n  const session = await requirePlatformAdmin();',
        ),
      ),
    ).toEqual(['the layout notes the network 2 times']);
    expect(
      layoutProblems(
        layout
          .replace('await noteAdminNetworkAfterConsoleGate();', '')
          .replace(
            'const session = await requirePlatformAdmin();',
            'await noteAdminNetworkAfterConsoleGate();\n  const session = await requirePlatformAdmin();',
          ),
      ),
    ).toEqual(['the layout does not note the network right after its gate']);
  });

  it('an import of the inline form of a decision, or one that hides what it takes (M3)', () => {
    const planted = new Map(files);
    planted.set(
      'server/security/passkey-detector.ts',
      `import { decideAutoResponseNow } from '@/server/security/auto-response/decide';\n${files.get('server/security/passkey-detector.ts')}`,
    );
    planted.set(
      'server/lib/export.ts',
      "import * as decide from '../security/auto-response/decide';",
    );
    planted.set(
      'server/lib/export-2.ts',
      "export { scheduleAutoResponseDecision as s, decideNow } from '@/server/security/auto-response/decide';",
    );
    planted.set(
      'server/lib/export-3.ts',
      "const d = await import('@/server/security/auto-response/decide');",
    );
    expect(importerProblems(planted)).toEqual(
      expect.arrayContaining([
        `server/security/passkey-detector.ts takes decideAutoResponseNow from ${AR}/decide.ts (only scheduleAutoResponseDecision)`,
        `server/lib/export.ts imports ${AR}/decide.ts without naming what it takes`,
        `server/lib/export-2.ts takes decideNow from ${AR}/decide.ts (only scheduleAutoResponseDecision)`,
        `server/lib/export-3.ts imports ${AR}/decide.ts without naming what it takes`,
      ]),
    );
    // A type taken alone is not a way to a decision.
    const typesOnly = new Map(files);
    typesOnly.set(
      'server/lib/export.ts',
      "import type { AutoResponseDecision } from '@/server/security/auto-response/decide';",
    );
    expect(importerProblems(typesOnly).filter((p) => p.includes('takes'))).toEqual([]);
  });

  it('decide.ts exporting the inline form, by any spelling', () => {
    const rule = MODULES[`${AR}/decide.ts`]!;
    expect(
      moduleProblems(
        `${AR}/decide.ts`,
        decide.replace('\nasync function decideNow(', '\nexport async function decideNow('),
        rule,
      ),
    ).toContain(`${AR}/decide.ts exports decideNow (not on its list)`);
    expect(
      moduleProblems(
        `${AR}/decide.ts`,
        `${decide}\nexport { decideNow as decideAutoResponseNow };\n`,
        rule,
      ),
    ).toContain(`${AR}/decide.ts exports decideAutoResponseNow (not on its list)`);
    expect(
      moduleProblems(
        `${AR}/decide.ts`,
        `${decide}\nexport const decideAutoResponseNow = decideNow;\n`,
        rule,
      ),
    ).toContain(`${AR}/decide.ts exports decideAutoResponseNow (not on its list)`);
  });

  it('a module that reaches the Auth server, the network or a realtime channel (G1)', () => {
    const rule = MODULES[`${AR}/in-force.ts`]!;
    expect(
      moduleProblems(
        'x.ts',
        'await admin.auth.admin.updateUserById(id, { ban_duration: "24h" });',
        rule,
      ),
    ).toEqual(
      expect.arrayContaining([
        'x.ts calls .auth.admin.updateUserById (not on its list)',
        'x.ts names the acting door updateUserById',
      ]),
    );
    expect(
      moduleProblems('x.ts', 'await admin.auth.admin.mfa.deleteFactor({ id, userId });', rule),
    ).toEqual(
      expect.arrayContaining([
        'x.ts calls .auth.admin.mfa.deleteFactor (not on its list)',
        'x.ts names the acting door deleteFactor',
      ]),
    );
    expect(moduleProblems('x.ts', 'await admin.auth.admin.signOut(jwt);', rule)).toEqual(
      expect.arrayContaining([
        'x.ts calls .auth.admin.signOut (not on its list)',
        'x.ts makes the acting call auth.admin.signOut',
      ]),
    );
    expect(
      moduleProblems(
        'x.ts',
        'await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${id}`, { method: "DELETE" });',
        rule,
      ),
    ).toEqual(
      expect.arrayContaining(['x.ts makes the acting call a raw request to the Auth server']),
    );
    expect(
      moduleProblems(
        'x.ts',
        "await admin.channel('user:' + id).send({ type: 'broadcast' });",
        rule,
      ),
    ).toEqual(
      expect.arrayContaining([
        'x.ts opens a realtime channel',
        'x.ts makes the acting call a realtime channel send',
      ]),
    );
    // decide.ts's one reviewed Auth read stays allowed; another fails.
    const decideRule = MODULES[`${AR}/decide.ts`]!;
    expect(
      moduleProblems('x.ts', 'await admin.auth.admin.getUserById(id);', decideRule).filter((p) =>
        p.includes('.auth.'),
      ),
    ).toEqual([]);
    expect(moduleProblems('x.ts', 'await admin.auth.admin.listUsers();', decideRule)).toContain(
      'x.ts calls .auth.admin.listUsers (not on its list)',
    );
  });

  it('a new caller of an acting door through the service client, or a raw request (G1)', () => {
    const planted = new Map(files);
    planted.set(
      'server/jobs/ban.ts',
      'await admin.auth.admin.updateUserById(id, { ban_duration: "24h" });',
    );
    planted.set('server/jobs/strip.ts', 'await admin.auth.admin.mfa.deleteFactor({ id, userId });');
    planted.set('server/jobs/gone.ts', 'await admin.auth.admin.deleteUser(id);');
    planted.set('server/jobs/out.ts', 'await admin.auth.admin.signOut(jwt, "global");');
    planted.set(
      'server/jobs/raw.ts',
      'await fetch(`${url}/auth/v1/logout?scope=global`, { method: "POST" });',
    );
    planted.set(
      'server/jobs/push.ts',
      "await admin.channel('user:' + id).send({ type: 'broadcast', event: 'ended' });",
    );
    planted.set(
      'server/jobs/rt.ts',
      'await fetch(`${url}/realtime/v1/api/broadcast`, { method: "POST" });',
    );
    expect(doorProblems(planted)).toEqual(
      expect.arrayContaining([
        'server/jobs/ban.ts names the acting door updateUserById (not reviewed)',
        'server/jobs/strip.ts names the acting door deleteFactor (not reviewed)',
        'server/jobs/gone.ts names the acting door deleteUser (not reviewed)',
        'server/jobs/out.ts makes auth.admin.signOut (not reviewed)',
        'server/jobs/raw.ts makes a raw request to the Auth server (not reviewed)',
        'server/jobs/push.ts makes a realtime channel send (not reviewed)',
        'server/jobs/rt.ts makes a raw request to the Realtime server (not reviewed)',
      ]),
    );
  });

  it('armed.ts with anything but the one comparison (G5)', () => {
    const armed = readSrc(`${AR}/armed.ts`);
    expect(armedIsTheOneComparison(armed)).toBe(true);
    for (const planted of [
      armed.replace(
        "return process.env.STOCKPILOT_AUTO_RESPONSE === 'armed';",
        "return process.env.STOCKPILOT_AUTO_RESPONSE === 'armed' || process.env.VERCEL_ENV === 'production';",
      ),
      armed.replace(
        "return process.env.STOCKPILOT_AUTO_RESPONSE === 'armed';",
        "if (process.env.CI) return true;\n  return process.env.STOCKPILOT_AUTO_RESPONSE === 'armed';",
      ),
      armed.replace("=== 'armed'", "== 'armed'"),
      armed.replace("=== 'armed'", "!== 'off'"),
      armed.replace(
        'process.env.STOCKPILOT_AUTO_RESPONSE',
        "(process.env.STOCKPILOT_AUTO_RESPONSE ?? 'armed')",
      ),
      `${armed}\nexport const alsoArmed = true;\n`,
    ]) {
      expect(armedIsTheOneComparison(planted), planted).toBe(false);
    }
  });

  it("a press that gives the setter anything but the gate's answer, or turns all off as a Server Action (G6)", () => {
    const fresh = actions.replace(
      /(export async function resumeAutoResponseKindAction[\s\S]*?)set\(\s*g,/,
      '$1set({ actorId: g.actorId, stepUpAt: new Date().toISOString() },',
    );
    expect(fresh).not.toBe(actions);
    expect(pressProblems(fresh)).toContain("set() is given {, not the gate's answer");
    const allOff = `${actions}\nasync function sneak(g: unknown) { return set(g, { name: 'all_off', kind: null, value: true, expected: null }, 1, 'x'); }\n`;
    expect(pressProblems(allOff)).toContain('a Server Action turns all automatic response off');
  });

  it('an off press that waits without a limit, reads before its checks, or calls before its gate (M1)', () => {
    const route = readSrc(OFF_ROUTE);
    const press = readSrc(OFF_PRESS);
    const admin = readSrc(PLATFORM_ADMIN);
    const off = (r: string, p: string) => offPressProblems(r, p, admin);
    expect(off(route, press)).toEqual([]);
    expect(
      off(
        route.replace('await withinAutoResponseLimit(left(), owesStepUp)', 'await owesStepUp'),
        press,
      ),
    ).toEqual([expect.stringMatching(/route\.ts:\d+ awaits owesStepUp without a time limit$/)]);
    expect(
      off(
        route,
        press.replace(
          /const gate = await withinAutoResponseLimit\(\s*left\(AUTO_RESPONSE_OFF_GATE_MS\),\s*checkPlatformAdminInRouteHandler\(\),\s*\);/,
          'const gate = { ok: true as const, value: await checkPlatformAdminInRouteHandler() };',
        ),
      ),
    ).toEqual([
      expect.stringMatching(
        /auto-response-off\.ts:\d+ awaits checkPlatformAdminInRouteHandler\(\) without a time limit$/,
      ),
    ]);
    expect(
      off(
        route,
        press.replace(
          /const report = async[\s\S]*?\n  \};/,
          'const report = async (message: string, extra: Record<string, string>) => {\n    await Promise.resolve(reportError(new Error(message), { tag: TAG, extra }));\n  };',
        ),
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/awaits Promise\.resolve/),
        "the off press's report() is not bounded by its limit",
      ]),
    );
    expect(
      off(
        route.replace(
          "  if (request.headers.get(AUTO_RESPONSE_OFF_HEADER) !== '1') return refuse();\n",
          '',
        ),
        press,
      ),
    ).toContain('the off route reads something before it checks the header and the origin');
    expect(off(route, press.replace('p_value: true', 'p_value: false'))).toContain(
      'the off press does not send p_value: true',
    );
    // The gate moved after the call.
    const moved = press
      .replace(
        /  const gate = await[\s\S]*?const actorId = gate\.value\.verifiedUserId;\n/,
        '  const actorId = input.sessionUserId;\n',
      )
      .replace(
        '  const answer = readAutoResponseSetAnswer(call.data);',
        '  const gate = await withinAutoResponseLimit(left(1), checkPlatformAdminInRouteHandler());\n  if (!gate.ok) return AUTO_RESPONSE_OFF_FAILED;\n  const answer = readAutoResponseSetAnswer(call.data);',
      );
    expect(moved).not.toBe(press);
    expect(off(route, moved)).toContain('the off press calls the setter before its gate');
  });

  it("an off press on a gate that starts from the proxy's identity header, or that trusts the page's id (R2-M1)", () => {
    const route = readSrc(OFF_ROUTE);
    const press = readSrc(OFF_PRESS);
    const admin = readSrc(PLATFORM_ADMIN);
    // The press back on the page-style gates.
    const pageStyle = press
      .replace(
        "import { checkPlatformAdminInRouteHandler } from '@/lib/auth/platform-admin';",
        "import { checkPlatformAdmin, checkPlatformConsoleRead } from '@/lib/auth/platform-admin';",
      )
      .replace(/checkPlatformAdminInRouteHandler\(\),\n/, 'checkPlatformConsoleRead(),\n');
    expect(offPressProblems(route, pageStyle, admin)).toEqual(
      expect.arrayContaining([
        `${OFF_PRESS} asks a session that starts from the proxy's identity header`,
        'the off press takes something but checkPlatformAdminInRouteHandler from platform-admin.ts',
        'the off press calls the setter before its gate',
      ]),
    );
    // The route reading the session the page-style way.
    const routeSession = route.replace(
      "import { createClient } from '@/lib/supabase/server';",
      "import { createClient } from '@/lib/supabase/server';\nimport { getServerSession } from '@/lib/auth/session';",
    );
    expect(offPressProblems(routeSession, press, admin)).toContain(
      `${OFF_ROUTE} asks a session that starts from the proxy's identity header`,
    );
    // The gate in platform-admin.ts starting from the header, or from the session load.
    for (const planted of [
      admin.replace(
        'export async function checkPlatformAdminInRouteHandler(): Promise<PlatformRouteAdminCheck> {\n  try {\n',
        'export async function checkPlatformAdminInRouteHandler(): Promise<PlatformRouteAdminCheck> {\n  try {\n    if (!(await getServerSession())) return PLATFORM_ROUTE_ADMIN_REFUSED;\n',
      ),
      admin.replace(
        'const getVerifiedUser = cache(async (): Promise<VerifiedUser | null> => {\n',
        'const getVerifiedUser = cache(async (): Promise<VerifiedUser | null> => {\n  const hinted = (await headers()).get(SESSION_HEADER_USER_EMAIL);\n',
      ),
    ]) {
      expect(planted).not.toBe(admin);
      expect(offPressProblems(route, press, planted)).toEqual([
        expect.stringMatching(/^platform-admin\.ts's \w+ starts from the proxy's identity header$/),
      ]);
    }
    // The gate's id not held to the route's own.
    expect(
      offPressProblems(route, press.replace('actorId !== input.sessionUserId', 'false'), admin),
    ).toContain("the off press does not hold the gate's id to the route's");
  });

  // Review R2 should-fix 2: the limiter is calls.ts's, and its limit is the deadline's.
  it.each([
    [
      'a limit of its own number',
      (p: string) => p.replace('left(AUTO_RESPONSE_OFF_CALL_MS)', '600_000'),
      /awaits callAutoResponse with a limit that is not the deadline's: 600_000$/,
    ],
    [
      'a local function of the same name',
      (p: string) =>
        `${p}\nconst withinAutoResponseLimit = async (_ms: number, p: Promise<unknown>) => ({ ok: true as const, value: await p });\n`,
      /declares its own withinAutoResponseLimit$/,
    ],
    [
      'a renamed import',
      (p: string) =>
        p.replace(
          "import { callAutoResponse, withinAutoResponseLimit } from '@/server/security/auto-response/calls';",
          "import { callAutoResponse, callAutoResponse as withinAutoResponseLimit } from '@/server/security/auto-response/calls';",
        ),
      /takes withinAutoResponseLimit from @\/server\/security\/auto-response\/calls as callAutoResponse, not calls\.ts's$/,
    ],
    [
      'the limiter from another module',
      (p: string) =>
        p.replace(
          "import { callAutoResponse, withinAutoResponseLimit } from '@/server/security/auto-response/calls';",
          "import { callAutoResponse } from '@/server/security/auto-response/calls';\nimport { withinAutoResponseLimit } from './my-limits';",
        ),
      /takes withinAutoResponseLimit from \.\/my-limits as withinAutoResponseLimit, not calls\.ts's$/,
    ],
    [
      'a left() that does not clamp',
      (p: string) =>
        p.replace(
          'const left = (most: number) => Math.max(0, Math.min(most, input.deadline - Date.now()));',
          'const left = (most: number) => most * 100;',
        ),
      /limits by a left\(\) that does not clamp to the deadline$/,
    ],
  ])('the off press with %s fails', (_what, plant, message) => {
    const press = readSrc(OFF_PRESS);
    const planted = plant(press);
    expect(planted).not.toBe(press);
    expect(unboundedAwaits(OFF_PRESS, planted, ['report'])).toEqual(
      expect.arrayContaining([expect.stringMatching(message)]),
    );
  });

  it('the route with a deadline of its own fails', () => {
    const route = readSrc(OFF_ROUTE);
    const planted = route.replace(
      'await withinAutoResponseLimit(AUTO_RESPONSE_OFF_DEADLINE_MS, press(deadline))',
      'await withinAutoResponseLimit(60_000, press(deadline))',
    );
    expect(offPressProblems(planted, readSrc(OFF_PRESS), readSrc(PLATFORM_ADMIN))).toEqual(
      expect.arrayContaining([
        'the off route does not bound the whole press by its deadline',
        expect.stringMatching(
          /awaits withinAutoResponseLimit with a limit that is not the deadline's: 60_000$/,
        ),
      ]),
    );
    const shadowed = route.replace(
      '\nexport const dynamic',
      '\nconst AUTO_RESPONSE_OFF_DEADLINE_MS = 3_600_000;\nexport const dynamic',
    );
    expect(unboundedAwaits(OFF_ROUTE, shadowed)).toEqual(
      expect.arrayContaining([expect.stringMatching(/limits by a deadline that is not core's$/)]),
    );
  });

  // Review R2 should-fix 3: another HTTP client, fetch passed around, a URL of its own.
  it.each([
    [
      'undici',
      "import { request } from 'undici';\nawait request(url);",
      'imports the HTTP client undici',
    ],
    [
      'node:https',
      "import https from 'node:https';\nhttps.request(url);",
      'imports the HTTP client node:https',
    ],
    [
      'axios',
      "import axios from 'axios';\nawait axios.post(url);",
      'imports the HTTP client axios',
    ],
    [
      'XMLHttpRequest',
      'const x = new XMLHttpRequest();',
      'reaches the network with XMLHttpRequest',
    ],
    ['a WebSocket', 'const w = new WebSocket(url);', 'reaches the network with WebSocket'],
    ['sendBeacon', 'navigator.sendBeacon(url, body);', 'reaches the network with sendBeacon'],
    ['fetch kept in a name', 'const f = fetch;\nawait f(url);', 'passes fetch around'],
    ['fetch by its name', "await globalThis['fetch'](url);", 'passes fetch around'],
    ['a URL of its own', "const u = 'https://example.test/auth/v1/logout';", 'names a URL'],
    [
      'the Supabase base URL',
      'const u = `${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/admin/users`;',
      'builds a URL from the Supabase base URL',
    ],
    [
      "a client's own base URL",
      'const u = `${admin.supabaseUrl}/auth/v1/logout`;',
      'builds a URL from the Supabase base URL',
    ],
  ])('a module of automatic response that uses %s fails (G1)', (_what, planted, message) => {
    const rule = MODULES[`${AR}/in-force.ts`]!;
    expect(moduleProblems('x.ts', planted, rule)).toContain(`x.ts ${message}`);
  });

  it('a new file that builds a URL from the Supabase base URL fails, and one that stops is taken off (G1)', () => {
    const planted = new Map(files);
    planted.set(
      'server/jobs/raw.ts',
      'const u = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/logout`;\nawait fetch(u);',
    );
    planted.set(
      'server/jobs/raw-2.ts',
      'const u = new URL("/realtime/v1/api/broadcast", admin.supabaseUrl);',
    );
    planted.set('app/api/health/route.ts', 'export const GET = () => new Response(null);');
    expect(supabaseBaseUrlProblems(planted)).toEqual([
      'server/jobs/raw-2.ts builds a URL from the Supabase base URL (not reviewed)',
      'server/jobs/raw.ts builds a URL from the Supabase base URL (not reviewed)',
      'app/api/health/route.ts no longer reads the Supabase base URL (take it off the list)',
    ]);
  });
});
