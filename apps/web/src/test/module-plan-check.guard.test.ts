/**
 * GUARD: the database's module plan check agrees with the module registry
 * about the customer portal, and about every module it names.
 *
 * Turning a module on is decided in two places. The web switch
 * (setModuleEnabledAction) reads `minPlan` from MODULE_REGISTRY
 * (packages/core/src/modules/registry.ts). The write policies on
 * organization_modules ask public.org_can_enable_module, which keeps its own
 * list: a CASE on the module key giving each named module a plan rank, and
 * `else 0` for the rest. Migration 0529 (docket B126) added the customer
 * portal, `b2b_portal`, to both.
 *
 * What this file checks, on the function's LAST definition across the
 * migrations (version order; a later CREATE OR REPLACE replaces an earlier
 * one):
 *   1. The plan ranks in its `case public.org_effective_tier(...)` follow
 *      PLAN_IDS.
 *   2. Every module its `case p_module` names is a registry module whose
 *      minPlan has that rank, named once.
 *   3. `b2b_portal` is named.
 *   4. The other way round: every registry module with a minPlan is named in
 *      the function, except the modules in KNOWN_UNNAMED below. That list
 *      can only shrink: a listed module that the function does name fails
 *      the test until it is taken off the list.
 * The reader is checked on made-up text too, so a parse that finds nothing
 * cannot pass for a match.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { MODULE_REGISTRY, PLAN_IDS, type ModuleId, type PlanId } from '@stockpilot/core';

import { MIGRATION_FILE } from './migration-grants';

const MIGRATIONS_DIR = path.resolve(__dirname, '../../../../supabase/migrations');
const DEFINES =
  /create\s+(?:or\s+replace\s+)?function\s+(?:public\s*\.\s*)?org_can_enable_module\s*\(/gi;

/** SQL without `--` comments (the only kind these definitions carry). */
function code(sql: string): string {
  return sql.replace(/--[^\n]*/g, '');
}

interface Definition {
  file: string;
  body: string;
}

/** The last dollar-quoted definition of the function, files in version order. */
function latestDefinition(files: Array<{ file: string; text: string }>): Definition | null {
  const version = (file: string): bigint => BigInt(MIGRATION_FILE.exec(file)![1]!);
  const ordered = files
    .filter(({ file }) => MIGRATION_FILE.test(file))
    .sort((a, b) => (version(a.file) < version(b.file) ? -1 : version(a.file) > version(b.file) ? 1 : 0));
  let found: Definition | null = null;
  for (const { file, text } of ordered) {
    const sql = code(text);
    for (const m of sql.matchAll(DEFINES)) {
      const after = sql.slice((m.index ?? 0) + m[0].length);
      const open = /\bas\s+(\$\w*\$)/i.exec(after);
      if (!open) throw new Error(`${file}: org_can_enable_module is not written with a dollar-quoted body`);
      const start = open.index + open[0].length;
      const end = after.indexOf(open[1]!, start);
      if (end === -1) throw new Error(`${file}: org_can_enable_module's body does not close`);
      found = { file, body: after.slice(start, end) };
    }
  }
  return found;
}

/** The `when '<key>' then <n>` arms of the CASE that opens with `head`, in order. */
function caseArms(body: string, head: RegExp): Array<{ key: string; rank: number }> {
  const open = head.exec(body);
  if (!open) throw new Error(`no CASE matching ${head} in the body`);
  const rest = body.slice(open.index + open[0].length);
  const end = /\bend\b/i.exec(rest);
  if (!end) throw new Error('the CASE does not end');
  return [...rest.slice(0, end.index).matchAll(/when\s+'([^']+)'\s+then\s+(\d+)/gi)].map((m) => ({
    key: m[1]!,
    rank: Number(m[2]),
  }));
}

/**
 * Registry modules that have a minPlan and no line in the database function
 * yet, each with its reason. Remove an entry when the line is added; the test
 * below fails if an entry is no longer a gap, and for any gap not listed here.
 */
const KNOWN_UNNAMED: Record<string, string> = {
  instant_size_count:
    'Known gap carried by the older draft PR #525, which restates the function; not part of the customer portal change.',
};

const TIER_CASE = /case\s+public\s*\.\s*org_effective_tier\s*\(\s*org_id\s*\)/i;
const MODULE_CASE = /case\s+p_module\b/i;

function readMigrations(): Array<{ file: string; text: string }> {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .map((file) => ({ file, text: readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8') }));
}

describe('org_can_enable_module and the module registry', () => {
  const latest = latestDefinition(readMigrations());

  it('has a definition this guard can read', () => {
    expect(latest).not.toBeNull();
    expect(caseArms(latest!.body, MODULE_CASE).length).toBeGreaterThan(0);
  });

  it('ranks the plans in the order of PLAN_IDS', () => {
    const arms = caseArms(latest!.body, TIER_CASE);
    expect(arms.map((a) => a.key)).toEqual(PLAN_IDS.filter((id) => id !== 'free'));
    for (const arm of arms) expect(arm.rank).toBe(PLAN_IDS.indexOf(arm.key as PlanId));
  });

  it('names each module once, at the rank of its minimum plan in the registry', () => {
    const arms = caseArms(latest!.body, MODULE_CASE);
    expect(new Set(arms.map((a) => a.key)).size).toBe(arms.length);
    for (const arm of arms) {
      const def = MODULE_REGISTRY[arm.key as ModuleId] as (typeof MODULE_REGISTRY)[ModuleId] | undefined;
      expect(def, `${latest!.file}: '${arm.key}' is not a registry module`).toBeDefined();
      expect(def!.minPlan, `${latest!.file}: '${arm.key}' has no minPlan in the registry`).toBeDefined();
      expect(arm.rank, `${latest!.file}: '${arm.key}'`).toBe(PLAN_IDS.indexOf(def!.minPlan!));
    }
  });

  it('names every registry module that has a minimum plan, apart from the listed gaps', () => {
    const named = new Set(caseArms(latest!.body, MODULE_CASE).map((a) => a.key));
    const withPlan = (Object.keys(MODULE_REGISTRY) as ModuleId[]).filter(
      (id) => MODULE_REGISTRY[id].minPlan !== undefined,
    );
    const missing = withPlan.filter((id) => !named.has(id) && !(id in KNOWN_UNNAMED));
    expect(missing, `${latest!.file} has no line for these modules that have a minPlan in the registry`).toEqual([]);
    for (const id of Object.keys(KNOWN_UNNAMED)) {
      expect(withPlan, `${id} is listed as a gap but has no minPlan in the registry`).toContain(id);
      expect(named.has(id), `${id} is now named in ${latest!.file}: take it off KNOWN_UNNAMED`).toBe(false);
    }
  });

  it('names the customer portal at the plan the registry gives it', () => {
    const arm = caseArms(latest!.body, MODULE_CASE).find((a) => a.key === 'b2b_portal');
    expect(MODULE_REGISTRY.b2b_portal.minPlan).toBe('business');
    expect(arm, `${latest!.file} does not name b2b_portal`).toBeDefined();
    expect(arm!.rank).toBe(PLAN_IDS.indexOf('business'));
  });
});

describe('the reader, on made-up migrations', () => {
  const fn = (arms: string) => `
    create or replace function public.org_can_enable_module(org_id uuid, p_module text)
    returns boolean language sql as $$
      select (case public.org_effective_tier(org_id) when 'pro' then 1 else 0 end)
          >= (case p_module ${arms} else 0 end);
    $$;`;

  it('takes the definition in the highest-numbered file, whatever order the files come in', () => {
    const latest = latestDefinition([
      { file: '0900_later.sql', text: fn("when 'beta' then 2") },
      { file: '0100_first.sql', text: fn("when 'alpha' then 1") },
      { file: 'notes.sql', text: fn("when 'gamma' then 3") },
    ]);
    expect(latest?.file).toBe('0900_later.sql');
    expect(caseArms(latest!.body, MODULE_CASE)).toEqual([{ key: 'beta', rank: 2 }]);
  });

  it('does not read an arm or a definition inside a comment', () => {
    const latest = latestDefinition([
      { file: '0100_first.sql', text: fn("when 'alpha' then 1\n -- when 'hidden' then 2\n") },
      { file: '0200_note.sql', text: `-- ${fn("when 'beta' then 2").replace(/\n/g, ' ')}` },
    ]);
    expect(latest?.file).toBe('0100_first.sql');
    expect(caseArms(latest!.body, MODULE_CASE)).toEqual([{ key: 'alpha', rank: 1 }]);
  });

  it('finds nothing where the function is not defined, and refuses a body it cannot read', () => {
    expect(latestDefinition([{ file: '0100_other.sql', text: 'select 1;' }])).toBeNull();
    expect(() =>
      latestDefinition([
        {
          file: '0100_quoted.sql',
          text: "create function public.org_can_enable_module(org_id uuid, p_module text) returns boolean language sql as 'select true';",
        },
      ]),
    ).toThrow(/dollar-quoted/);
    expect(() => caseArms('select 1', MODULE_CASE)).toThrow(/no CASE/);
  });
});
