import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  AUTO_RESPONSE_ADMIN_EMAILS_MOST,
  AUTO_RESPONSE_ADMIN_NETWORKS_MOST,
  AUTO_RESPONSE_DECIDE_REFUSALS,
  AUTO_RESPONSE_FAMILIES,
  AUTO_RESPONSE_FOLLOWUP_REFUSALS,
  AUTO_RESPONSE_FOLLOWUP_WORDS,
  AUTO_RESPONSE_IN_FORCE_KEYS,
  AUTO_RESPONSE_IN_FORCE_REFUSALS,
  AUTO_RESPONSE_IN_FORCE_WHY_NOT,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_KIND_CAP_RANGES,
  AUTO_RESPONSE_KIND_FACTS,
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_LIST_REFUSALS,
  AUTO_RESPONSE_ONE_AT_A_TIME_HOURS,
  AUTO_RESPONSE_OWN_CEILING,
  AUTO_RESPONSE_OWN_FLAG,
  AUTO_RESPONSE_RECORD_ONLY_DAYS,
  AUTO_RESPONSE_REVIEW_REF,
  AUTO_RESPONSE_SET_REFUSALS,
  AUTO_RESPONSE_SKIPPED_WHY,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
  AUTO_RESPONSE_STATE_CAP_RANGES,
  AUTO_RESPONSE_UNDO_REFUSALS,
  AUTO_RESPONSE_WOULD_HAVE_WHY,
  autoResponseSignedPayload,
} from './auto-response';

/**
 * Core and the database hold the same rules (the 0482 and 0483 parity
 * pattern): read the migrations and compare. A change to one side only fails
 * here.
 *
 * Each function is read as the database has it now: its NEWEST definition
 * across every migration in order (0484 first defines them; a later
 * migration that replaces one is the one read), and a function a later
 * migration drops without defining it again fails. The seeds (the eight kinds'
 * caps and the state's caps) are read from the migration that writes them.
 */
const MIGRATIONS = fileURLToPath(new URL('../../../../supabase/migrations/', import.meta.url));
const SQL_FILES = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
  .sort()
  // Whole-line comments out: a migration's commented rollback names its drops.
  .map((f) => ({
    file: f,
    sql: readFileSync(join(MIGRATIONS, f), 'utf8').replace(/^\s*--.*$/gm, ''),
  }));

function newestDefinition(
  name: string,
  files: ReadonlyArray<{ file: string; sql: string }> = SQL_FILES,
): { file: string; body: string } | null {
  const define = new RegExp(
    `create\\s+(?:or\\s+replace\\s+)?function\\s+public\\.${name}\\(`,
    'gi',
  );
  const drop = new RegExp(`drop\\s+function\\s+(?:if\\s+exists\\s+)?public\\.${name}\\b`, 'gi');
  let found: { file: string; body: string } | null = null;
  for (const { file, sql } of files) {
    const steps = [
      ...[...sql.matchAll(define)].map((m) => ({ at: m.index!, defines: true })),
      ...[...sql.matchAll(drop)].map((m) => ({ at: m.index!, defines: false })),
    ].sort((a, b) => a.at - b.at);
    for (const step of steps) {
      if (!step.defines) {
        found = null;
        continue;
      }
      const open = sql.indexOf('$$', step.at);
      const close = sql.indexOf('$$', open + 2);
      found = { file, body: sql.slice(open + 2, close) };
    }
  }
  return found;
}

const fnBody = (name: string) => {
  const found = newestDefinition(name);
  expect(found, name).not.toBeNull();
  return found!.body;
};

/** A jsonb constant written as `<name> constant jsonb := '<json>';` in a body. */
function jsonConstant(body: string, name: string): unknown {
  const m = new RegExp(`${name}\\s+constant\\s+jsonb\\s*:=\\s*'([\\s\\S]*?)';`).exec(body);
  expect(m, name).not.toBeNull();
  return JSON.parse(m![1]!);
}

/** A text[] constant written as `<name> constant text[] := array['a', 'b'];`. */
function arrayConstant(body: string, name: string): string[] {
  const m = new RegExp(`${name}\\s+constant\\s+text\\[\\]\\s*:=\\s*array\\[([^\\]]*)\\]`).exec(
    body,
  );
  expect(m, name).not.toBeNull();
  return [...m![1]!.matchAll(/'([a-z_.]+)'/g)].map((x) => x[1]!);
}

/** A scalar constant: `<name> constant <type> := <value>;`. */
function scalarConstant(body: string, name: string): string {
  const m = new RegExp(`${name}\\s+constant\\s+[a-z]+\\s*:=\\s*([^;]+);`).exec(body);
  expect(m, name).not.toBeNull();
  return m![1]!.trim();
}

/** Every word a body answers as `jsonb_build_object('refused', '<word>'` (a word list is not an answer). */
function refusalsOf(body: string): string[] {
  return [
    ...new Set(
      [...body.matchAll(/jsonb_build_object\(\s*'refused',\s*'([a-z_]+)'/g)].map((m) => m[1]!),
    ),
  ].sort();
}

const sorted = (xs: readonly string[]) => [...xs].sort();

describe('core and the newest definition of each 0484 function agree', () => {
  it('reads every migration in order, and finds 0484 for a function no later one replaces', () => {
    expect(SQL_FILES.length).toBeGreaterThan(400);
    expect(SQL_FILES.some((f) => f.file === '0484_platform_auto_response.sql')).toBe(true);
    expect(newestDefinition('platform_auto_response_decide')?.file).toMatch(/^\d{4}_/);
    expect(newestDefinition('platform_auto_response_no_such_function')).toBeNull();
    const planted = [
      { file: '0484_a.sql', sql: 'create function public.f(x int) returns int as $$ old $$;' },
      {
        file: '0490_b.sql',
        sql: 'create or replace function public.f(x int) returns int as $$ new $$;',
      },
    ];
    expect(newestDefinition('f', planted)).toEqual({ file: '0490_b.sql', body: ' new ' });
    expect(
      newestDefinition('f', [
        ...planted,
        { file: '0491_c.sql', sql: 'drop function if exists public.f(int);' },
      ]),
    ).toBeNull();
  });

  it("the eight kinds: action, target, longest life, pool and signal words (decide's c_kinds)", () => {
    const kinds = jsonConstant(fnBody('platform_auto_response_decide'), 'c_kinds') as Record<
      string,
      { action: string; target: string; max_life: number; pool: string; reasons: string[] }
    >;
    expect(Object.keys(kinds)).toEqual([...AUTO_RESPONSE_KINDS]);
    for (const kind of AUTO_RESPONSE_KINDS) {
      const facts = AUTO_RESPONSE_KIND_FACTS[kind];
      expect(kinds[kind], kind).toEqual({
        action: facts.action,
        target: facts.target,
        max_life: facts.maxLifeSeconds,
        pool: facts.pool,
        reasons: [...facts.reasons],
      });
      // The two preservations are the preserve pool; the single act is the one with no life.
      expect(facts.preservation, kind).toBe(facts.pool === 'preserve');
      expect(facts.singleAct, kind).toBe(facts.maxLifeSeconds === 0);
    }
  });

  it("decide's pools, organization kinds, families and constants", () => {
    const body = fnBody('platform_auto_response_decide');
    const pool = (p: string) =>
      AUTO_RESPONSE_KINDS.filter((k) => AUTO_RESPONSE_KIND_FACTS[k].pool === p);
    expect(arrayConstant(body, 'c_source_kinds')).toEqual(pool('source'));
    expect(arrayConstant(body, 'c_people_kinds')).toEqual(pool('people'));
    expect(arrayConstant(body, 'c_org_kinds')).toEqual([
      'prove_again_new_place',
      'prove_again_export_burst',
    ]);
    expect(arrayConstant(body, 'c_families')).toEqual([...AUTO_RESPONSE_FAMILIES]);
    expect(AUTO_RESPONSE_FAMILIES).not.toContain('password_reset');
    expect(AUTO_RESPONSE_FAMILIES).not.toContain('sign_in_alert');
    expect(scalarConstant(body, 'c_own_flag')).toBe(String(AUTO_RESPONSE_OWN_FLAG));
    expect(scalarConstant(body, 'c_own_ceiling')).toBe(String(AUTO_RESPONSE_OWN_CEILING));
    expect(scalarConstant(body, 'c_max_emails')).toBe(String(AUTO_RESPONSE_ADMIN_EMAILS_MOST));
    expect(scalarConstant(body, 'c_max_networks')).toBe(String(AUTO_RESPONSE_ADMIN_NETWORKS_MOST));
    // The D1 families are the D1 signal words without their _paused.
    expect(AUTO_RESPONSE_KIND_FACTS.slow_public_source.reasons).toEqual(
      AUTO_RESPONSE_FAMILIES.map((f) => `${f}_paused`),
    );
  });

  it("decide's refusal words, and the record's outcome words", () => {
    expect(refusalsOf(fnBody('platform_auto_response_decide'))).toEqual(
      sorted(AUTO_RESPONSE_DECIDE_REFUSALS),
    );
    const file = SQL_FILES.find((f) => f.file === '0484_platform_auto_response.sql')!.sql;
    const check =
      /constraint platform_auto_responses_outcome check \(([\s\S]*?)\),\n\s+constraint/.exec(
        file,
      )?.[1];
    expect(check).toBeDefined();
    const words = (outcome: string) =>
      [
        ...new RegExp(`when '${outcome}' then why_not in \\(([^)]*)\\)`)
          .exec(check!)![1]!
          .matchAll(/'([a-z_]+)'/g),
      ].map((m) => m[1]!);
    expect(words('would_have')).toEqual([...AUTO_RESPONSE_WOULD_HAVE_WHY]);
    // kind_off is an answer only: a kind that is off writes no row.
    expect(words('skipped')).toEqual(AUTO_RESPONSE_SKIPPED_WHY.filter((w) => w !== 'kind_off'));
    expect(fnBody('platform_auto_response_decide')).toContain("'why_not', 'kind_off'");
  });

  it("the setter's ranges, refusals and rules (c_kind_ranges, c_state_ranges)", () => {
    const body = fnBody('platform_auto_response_set');
    expect(jsonConstant(body, 'c_kind_ranges')).toEqual(AUTO_RESPONSE_KIND_CAP_RANGES);
    expect(jsonConstant(body, 'c_state_ranges')).toEqual(AUTO_RESPONSE_STATE_CAP_RANGES);
    expect(refusalsOf(body)).toEqual(sorted(AUTO_RESPONSE_SET_REFUSALS));
    expect(scalarConstant(body, 'c_record_only')).toBe(`'${AUTO_RESPONSE_RECORD_ONLY_DAYS} days'`);
    expect(scalarConstant(body, 'c_one_at_a_time')).toBe(
      `'${AUTO_RESPONSE_ONE_AT_A_TIME_HOURS} hours'`,
    );
    expect(arrayConstant(body, 'c_preserve')).toEqual(
      AUTO_RESPONSE_KINDS.filter((k) => AUTO_RESPONSE_KIND_FACTS[k].preservation),
    );
    expect(body).toContain(`'${AUTO_RESPONSE_REVIEW_REF.source}'`);
  });

  it('the undo, the follow-up, the in-force read and the list: their words', () => {
    const undo = fnBody('platform_auto_response_undo');
    expect(refusalsOf(undo)).toEqual(sorted(AUTO_RESPONSE_UNDO_REFUSALS));
    expect(arrayConstant(undo, 'c_preserve')).toEqual(['keep_restore_point', 'pause_auto_delete']);
    const followup = fnBody('platform_auto_response_followup');
    expect(refusalsOf(followup)).toEqual(sorted(AUTO_RESPONSE_FOLLOWUP_REFUSALS));
    expect(arrayConstant(followup, 'c_words')).toEqual([...AUTO_RESPONSE_FOLLOWUP_WORDS]);
    const inForce = fnBody('platform_auto_response_in_force');
    expect(refusalsOf(inForce)).toEqual(sorted(AUTO_RESPONSE_IN_FORCE_REFUSALS));
    const whyNot = [
      ...new Set([
        ...[...inForce.matchAll(/'why_not',\s*'([a-z_]+)'/g)].map((m) => m[1]!),
        // cannot_tell and admin_target travel in a variable.
        ...[...inForce.matchAll(/v_admin := '([a-z_]+)'/g)].map((m) => m[1]!),
      ]),
    ].sort();
    expect(whyNot).toEqual(sorted(AUTO_RESPONSE_IN_FORCE_WHY_NOT));
    expect(arrayConstant(inForce, 'c_kinds')).toEqual([...AUTO_RESPONSE_KINDS]);
    expect(refusalsOf(fnBody('platform_auto_response_list'))).toEqual(
      sorted(AUTO_RESPONSE_LIST_REFUSALS),
    );
    expect(arrayConstant(fnBody('platform_auto_response_kinds_read'), 'c_kinds')).toEqual([
      ...AUTO_RESPONSE_KINDS,
    ]);
  });

  it('the in-force targets each kind takes (v_want)', () => {
    const body = fnBody('platform_auto_response_in_force');
    const want = /v_want := case p_kind([\s\S]*?)end;/.exec(body)?.[1];
    expect(want).toBeDefined();
    const arrays = (text: string) =>
      [...text.matchAll(/array\[([^\]]*)\]/g)].map((m) =>
        [...m[1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!),
      );
    for (const kind of AUTO_RESPONSE_KINDS) {
      // A branch runs to the next kind's line or to the final else (R1's own
      // case has an inner else of its own).
      const branch = new RegExp(
        `when '${kind}' then ([\\s\\S]*?)(?=\\n\\s*when '[a-z_]+' then|\\n\\s*else array\\['user_id'\\])`,
      ).exec(want!)?.[1];
      const sets = branch === undefined ? [['user_id']] : arrays(branch);
      expect(sets.map((s) => s.join()).sort(), kind).toEqual(
        AUTO_RESPONSE_IN_FORCE_KEYS[kind].map((s) => s.join()).sort(),
      );
    }
  });

  it('the seeds: every kind starts off with the default caps, and the state with the pool caps', () => {
    const file = SQL_FILES.find((f) => f.file === '0484_platform_auto_response.sql')!.sql;
    const insert =
      /insert into public\.platform_auto_response_kinds \(kind, caps\) values([\s\S]*?);/.exec(
        file,
      )?.[1];
    expect(insert).toBeDefined();
    const seeded = Object.fromEntries(
      [...insert!.matchAll(/\('([a-z_]+)',\s*'(\{[^']*\})'::jsonb\)/g)].map((m) => [
        m[1]!,
        JSON.parse(m[2]!),
      ]),
    );
    expect(seeded).toEqual(AUTO_RESPONSE_KIND_CAP_DEFAULTS);
    // No mode in the insert: the column's default, off.
    expect(insert).not.toMatch(/'on'|'record_only'/);
    expect(file).toMatch(/mode\s+text\s+not null default 'off'/);
    const caps = /caps\s+jsonb\s+not null default '(\{[\s\S]*?\})'::jsonb,/.exec(file)?.[1];
    expect(JSON.parse(caps!)).toEqual(AUTO_RESPONSE_STATE_CAP_DEFAULTS);
    // Every default sits in its range.
    for (const kind of AUTO_RESPONSE_KINDS) {
      for (const [name, value] of Object.entries(AUTO_RESPONSE_KIND_CAP_DEFAULTS[kind])) {
        const [lo, hi] = AUTO_RESPONSE_KIND_CAP_RANGES[kind][name as 'per_hour'];
        expect(value, `${kind}.${name}`).toBeGreaterThanOrEqual(lo);
        expect(value, `${kind}.${name}`).toBeLessThanOrEqual(hi);
      }
      expect(AUTO_RESPONSE_KIND_CAP_DEFAULTS[kind].life_seconds).toBe(
        AUTO_RESPONSE_KIND_FACTS[kind].maxLifeSeconds,
      );
    }
  });

  it('the signed text: kinds_read and in_force write exactly what core builds (v2, the epoch now)', () => {
    const sample = {
      kind: 'prove_again_new_place' as const,
      changedAt: '2026-11-28T10:11:12.345Z',
      actorUserId: '0a000000-0000-4000-8000-000000000001',
      changeId: '0c000000-0000-4000-8000-000000000002',
      clusterEpoch: '7713328385526435877:1',
    };
    /** Evaluates the body's concatenation with the sample's values. */
    const evaluate = (expression: string, row: string, epoch: string) =>
      expression
        .split('||')
        .map((part) => part.trim())
        .map((part) => {
          if (/^'[^']*'$/.test(part)) return part.slice(1, -1);
          if (part === `${row}.kind`) return sample.kind;
          if (
            part === `pg_catalog.to_char(${row}.mode_changed_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
          ) {
            return sample.changedAt;
          }
          if (part === `${row}.mode_changed_by::text`) return sample.actorUserId;
          if (part === `${row}.mode_change_id::text`) return sample.changeId;
          if (part === epoch) return sample.clusterEpoch;
          throw new Error(`a part this test does not know: ${part}`);
        })
        .join('');
    const kindsRead = fnBody('platform_auto_response_kinds_read').replace(/\s+/g, ' ');
    const fromKindsRead = /then ('auto-response\/mode\/v2\|' \|\| .*? \|\| v_epoch) end/.exec(
      kindsRead,
    )?.[1];
    expect(fromKindsRead).toBeDefined();
    const inForce = fnBody('platform_auto_response_in_force').replace(/\s+/g, ' ');
    const fromInForce =
      /'kind_signed_payload', ('auto-response\/mode\/v2\|' \|\| .*? \|\| v_epoch)\);/.exec(
        inForce,
      )?.[1];
    expect(fromInForce).toBeDefined();
    const expected = autoResponseSignedPayload(sample);
    expect(expected).toBe(
      'auto-response/mode/v2|prove_again_new_place|on|2026-11-28T10:11:12.345Z|0a000000-0000-4000-8000-000000000001|0c000000-0000-4000-8000-000000000002|7713328385526435877:1',
    );
    expect(evaluate(fromKindsRead!, 'k', 'v_epoch')).toBe(expected);
    expect(evaluate(fromInForce!, 'v_kr', 'v_epoch')).toBe(expected);
    // Both sign over the epoch read NOW, never the stored one.
    expect(kindsRead).toContain('v_epoch := public._platform_auto_response_cluster_epoch();');
    expect(inForce).toContain('v_epoch := public._platform_auto_response_cluster_epoch();');
  });
});
