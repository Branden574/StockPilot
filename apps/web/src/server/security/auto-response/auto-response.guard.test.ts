// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { autoResponseCapChangeNeedsCode, autoResponseModeChangeNeeds } from '@stockpilot/core';

/**
 * Security invariant: release S5-R1 of automatic response is the foundation,
 * and NOTHING ACTS. No detector asks for a decision, no enforcement exists,
 * and no module of automatic response reaches anything that acts on a person,
 * a session, a source or an organization.
 *
 * WHAT THIS GUARD IS: A TRIPWIRE, NOT A PROOF (as the security alerts' guard,
 * alerts-record-only.guard.test.ts). It reads text and names, not what runs:
 * it fails CI when a change adds a way to act, or a way around the switches,
 * that it recognises, so an accidental or careless change is caught before
 * anyone relies on review alone. Code written on purpose to get past it can.
 * A reviewer still reads every change to these modules and to this guard;
 * that review is the control.
 *
 * WHAT IT HOLDS (design 2.6 G1 to G8, as CONTRACT section 6 amends G7):
 *   G1. ACTING DOORS: the files that name each door that ends sessions or
 *       revokes access are exactly the reviewed ones; a new one fails. No
 *       module of automatic response names any door, and each imports exactly
 *       the modules on its list (so none imports one that acts).
 *   G2. enforce/ holds no module in this release; only decide.ts may import
 *       from it, and decide.ts's table of enforcements is empty.
 *   G3. CALLERS: each database function of migration 0484 is named only in
 *       the module this release gives it; the internal ones nowhere; outside
 *       those modules no string names the family at all.
 *   G4. NO CALLER YET: the in-force read and the decision module are
 *       imported by nothing but their tests; the network note only by the
 *       console's layout, after its gate.
 *   G5. Only armed.ts (and its own test) names the host setting's variable,
 *       and no configuration in the repository sets it.
 *   G6. Every console press that loosens asks for a fresh code first; only
 *       the all-off press, the lowering and the restriction undo are one tap.
 *   G7. CONTRACT 6: no migration after 0484, and not the seed, changes,
 *       disables, drops, grants or writes past automatic response's guards;
 *       and 0484's two guard-compared statements each appear exactly twice.
 *   G8. Self-tests plant one violation of each kind, and each must be found.
 *
 * WHAT IT DOES NOT COVER: what a name holds at run time, modules more than
 * one import away, the packages, and anything outside the repository.
 *
 * THE RELEASE THAT WIRES A DETECTOR OR AN ENFORCEMENT CHANGES THESE LISTS ON
 * PURPOSE, by name, with its own review; never by widening a rule.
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
}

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
      'server/services/platform/auto-response.ts',
      'server/actions/platform/auto-response.ts',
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
    ],
    rpc: [
      'platform_auto_response_kinds_read',
      'platform_auto_response_decide',
      'platform_auto_response_followup',
    ],
    tables: [],
    // No detector asks for a decision in this release.
    importers: [],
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
  'components/platform/platform-auto-response-section.tsx': {
    imports: [
      '@/server/services/platform/auto-response',
      '@stockpilot/core',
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
const AR_FILES = [
  'admin-network.ts',
  'armed.ts',
  'calls.ts',
  'decide.ts',
  'enforce/.gitkeep',
  'in-force.ts',
  'mode-signature.ts',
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
 * A door is a function that ends a person's sessions or a sign-in. A new
 * file that names one fails, and so does a module of automatic response that
 * names any. The release that adds enforce/ modules adds them here, by name.
 */
const DOORS: Record<string, string[]> = {
  revokeAllSessionsForUser: [
    'app/api/v1/account/delete/route.ts',
    'server/actions/auth.ts',
    'server/actions/profile.ts',
    'server/services/platform/account-status.ts',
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
    'server/services/sessions.ts',
  ],
  admin_revoke_user_sessions: ['server/services/platform/sessions.ts', 'server/services/team.ts'],
  passkey_end_bridge_session: ['server/security/passkey-detector.ts'],
  admin_revoke_session: [],
};
/** Any enforcement function of a later release (platform_auto_response_<kind>_apply): named nowhere yet. */
const APPLY = /platform_auto_response_[a-z_]+_apply/;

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

interface Facts {
  /** Every module imported or re-exported, and dynamic imports ('<not a literal>' when not written out). */
  imports: Array<{ spec: string; typeOnly: boolean }>;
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

function factsOf(name: string, text: string): Facts {
  const facts: Facts = {
    imports: [],
    strings: [],
    rpc: [],
    from: [],
    writes: [],
    getOrHead: false,
    identifiers: new Set(),
  };
  const literal = (e: ts.Expression | undefined) =>
    e && ts.isStringLiteralLike(e) ? e.text : null;
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const typeOnly = ts.isImportDeclaration(node)
        ? Boolean(node.importClause?.isTypeOnly) ||
          Boolean(
            node.importClause &&
            !node.importClause.name &&
            node.importClause.namedBindings &&
            ts.isNamedImports(node.importClause.namedBindings) &&
            node.importClause.namedBindings.elements.length > 0 &&
            node.importClause.namedBindings.elements.every((e) => e.isTypeOnly),
          )
        : Boolean(node.isTypeOnly);
      facts.imports.push({ spec: node.moduleSpecifier.text, typeOnly });
    } else if (ts.isImportEqualsDeclaration(node)) {
      facts.imports.push({ spec: '<import equals>', typeOnly: false });
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        facts.imports.push({
          spec: literal(node.arguments[0]) ?? '<not a literal>',
          typeOnly: false,
        });
      } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        facts.imports.push({
          spec: literal(node.arguments[0]) ?? '<not a literal>',
          typeOnly: false,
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
  return problems;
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

/** Who imports each module, exactly as listed (G4: decide and in-force by no one yet). */
function importerProblems(files: Files): string[] {
  const found = new Map<string, Set<string>>(
    Object.keys(MODULES).map((m) => [noExt(m), new Set()]),
  );
  const enforce = new Set<string>();
  for (const [file, text] of files) {
    for (const { spec } of factsOf(file, text).imports) {
      const target = resolve(file, spec);
      if (target === null) continue;
      if (target.startsWith(`${AR}/enforce`)) enforce.add(file);
      found.get(target)?.add(file);
    }
  }
  const problems: string[] = [];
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
  if (!/process\.env\.STOCKPILOT_AUTO_RESPONSE\s*===\s*'armed'/.test(armed)) {
    problems.push('armed.ts does not compare the variable exactly with armed');
  }
  if ((armed.match(/STOCKPILOT_AUTO_RESPONSE/g) ?? []).length < 1)
    problems.push('armed.ts does not read it');
  return problems;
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
    // The one press that is one tap by design: the safe direction only.
    turnAllAutoResponseOffAction:
      /const g = await gate\(false, tag\);[\s\S]*name: 'all_off', kind: null, value: true/,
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
  if (/value: false/.test(bodyOf(text, 'turnAllAutoResponseOffAction') ?? '')) {
    problems.push('the one-tap press releases all-off');
  }
  const exported = [...text.matchAll(/export async function (\w+)\(/g)].map((m) => m[1]!).sort();
  const known = [...Object.keys(presses), 'readAutoResponseAction'].sort();
  if (exported.join() !== known.join()) problems.push(`the presses are ${exported.join(', ')}`);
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
 * The allowlist of later files that may touch the guards, each with the
 * review that read it attacker-minded. Empty: no later file may.
 */
const TRIPWIRE_ALLOWED: Array<{ file: string; review: string }> = [];
const REVIEW = /^REVIEW-[0-9]{4}(-[0-9]{1,3})?$/;

/** Lowercased, whitespace collapsed, quotes off identifiers, public. dropped. */
function normalise(sql: string): string {
  return sql
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/"([a-z_][a-z0-9_]*)"/g, '$1')
    .replace(/\bpublic\s*\.\s*/g, '');
}
const either = (names: string[]) => `(?:${names.join('|')})`;
/** Each statement of a normalised file (up to the next ;). */
const statements = (n: string) => n.split(';');

/** The rules of CONTRACT section 6 a file breaks. */
function tripwireProblems(file: string, sql: string): string[] {
  const n = normalise(sql);
  const problems: string[] = [];
  const say = (rule: number, what: string) => problems.push(`${file}: rule ${rule}: ${what}`);
  if (
    new RegExp(
      `\\b(?:create or replace|create|alter|drop) function (?:if exists )?${either(RULE1_FUNCTIONS)}\\b`,
    ).test(n)
  ) {
    say(1, 'creates, alters or drops a guarded function');
  }
  for (const st of statements(n)) {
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

/** The files the tripwire reads: migrations numbered after 0484, and the seed. */
function laterFiles(): Array<{ file: string; sql: string }> {
  const out = readdirSync(MIGRATIONS)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && Number(f.slice(0, 4)) > 484)
    .map((f) => ({
      file: `supabase/migrations/${f}`,
      sql: readFileSync(path.join(MIGRATIONS, f), 'utf8'),
    }));
  const seed = path.join(REPO, 'supabase/seed.sql');
  if (existsSync(seed)) out.push({ file: 'supabase/seed.sql', sql: readFileSync(seed, 'utf8') });
  return out;
}

function allowlistProblems(
  list: Array<{ file: string; review: string }>,
  exists: (f: string) => boolean,
): string[] {
  return list.flatMap((e) => [
    ...(REVIEW.test(e.review) ? [] : [`${e.file}: the review ${e.review} is not REVIEW-nnnn`]),
    ...(exists(e.file) ? [] : [`${e.file}: on the allowlist and not there`]),
  ]);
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
const SQL_0484 = () =>
  readFileSync(path.join(MIGRATIONS, '0484_platform_auto_response.sql'), 'utf8');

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

describe('release S5-R1 of automatic response acts on nothing', () => {
  const files = allFiles();

  it.each(Object.keys(MODULES))(
    '%s imports exactly its list, names only its functions, writes nothing',
    (file) => {
      expect(moduleProblems(file, readSrc(file), MODULES[file]!)).toEqual([]);
    },
  );

  it('each module is imported by exactly its listed files: the decision and the in-force read by none yet (G4)', () => {
    expect(importerProblems(files)).toEqual([]);
  });

  it('outside its modules, no code names the family of 0484 functions (G3)', () => {
    expect(familyProblems(files)).toEqual([]);
  });

  it('the files that name each acting door are exactly the reviewed ones; no enforcement function is named (G1)', () => {
    expect(doorProblems(files)).toEqual([]);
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

  it('no migration after 0484, and not the seed, reaches past the guards (CONTRACT 6, G7)', () => {
    const allowed = new Set(TRIPWIRE_ALLOWED.map((e) => e.file));
    const problems = laterFiles()
      .filter((f) => !allowed.has(f.file))
      .flatMap((f) => tripwireProblems(f.file, f.sql));
    expect(problems).toEqual([]);
    expect(allowlistProblems(TRIPWIRE_ALLOWED, (f) => existsSync(path.join(REPO, f)))).toEqual([]);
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
      'server/security/passkey-detector.ts',
      `import { scheduleAutoResponseDecision } from '@/server/security/auto-response/decide';\n${files.get('server/security/passkey-detector.ts')}`,
    );
    planted.set(
      'server/lib/export.ts',
      "import { autoResponseInForce } from '../security/auto-response/in-force';",
    );
    expect(importerProblems(planted)).toEqual(
      expect.arrayContaining([
        `server/security/passkey-detector.ts imports ${AR}/decide.ts (not on its list)`,
        `server/lib/export.ts imports ${AR}/in-force.ts (not on its list)`,
      ]),
    );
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

  it('a later migration that only reads, or names another table, passes', () => {
    expect(
      tripwireProblems(
        'supabase/migrations/0999_fine.sql',
        "create table public.other (id uuid); select mode from public.platform_auto_response_kinds where kind = 'x'; grant select on public.other to authenticated;",
      ),
    ).toEqual([]);
  });

  it('an allowlist entry whose file is not there, or whose review is not REVIEW-nnnn', () => {
    expect(
      allowlistProblems(
        [
          { file: 'supabase/migrations/0999_gone.sql', review: 'REVIEW-0001' },
          { file: 'supabase/migrations/0484_platform_auto_response.sql', review: 'reviewed by me' },
        ],
        (f) => existsSync(path.join(REPO, f)),
      ),
    ).toEqual([
      'supabase/migrations/0999_gone.sql: on the allowlist and not there',
      'supabase/migrations/0484_platform_auto_response.sql: the review reviewed by me is not REVIEW-nnnn',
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
});
