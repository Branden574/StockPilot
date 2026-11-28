import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  HELD_UPLOAD_BUCKET_OF,
  HELD_UPLOAD_KEY_FORMS,
  HELD_UPLOAD_KEY_MAX,
  HELD_UPLOAD_KINDS,
  HELD_UPLOAD_LIMITS,
  HELD_UPLOAD_REASONS,
  HELD_UPLOAD_SURFACES,
  HELD_UPLOADS_BUCKET,
} from './held-uploads';

/**
 * The core and the database hold the same rules (the 0482 parity pattern):
 * read the migrations and compare. A change to one side only fails here.
 *
 * Each function is read as the database has it now (review S9): its NEWEST
 * definition across every migration in order (0483 first defines them; a
 * later migration that replaces one is the one read), and a function a later
 * migration drops without defining it again fails.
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

/** The body of the newest definition of public.<name>, and the file it is in. */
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

describe('core and the newest definition of each function agree', () => {
  it('the twelve surfaces and their buckets (_held_upload_bucket_of)', () => {
    const body = fnBody('_held_upload_bucket_of');
    const pairs = [...body.matchAll(/when '([a-z_]+)'\s+then '([a-z-]+)'/g)].map((m) => [
      m[1],
      m[2],
    ]);
    expect(Object.fromEntries(pairs)).toEqual(HELD_UPLOAD_BUCKET_OF);
    expect(pairs.map((p) => p[0])).toEqual([...HELD_UPLOAD_SURFACES]);
  });

  it('the strict key forms (_held_upload_key_ok), surface by surface', () => {
    const body = fnBody('_held_upload_key_ok');
    const u = body.match(/u constant text := '([^']+)';/)?.[1];
    expect(u).toBe('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}');
    expect(body).toContain(`pg_catalog.length(p_key) > ${HELD_UPLOAD_KEY_MAX}`);
    const sqlForms: Record<string, string> = {};
    for (const m of body.matchAll(/when '([a-z_]+)'\s+then p_key ~ \((.+)\)\s*$/gm)) {
      // ('^' || u || '/items/' || ...): each part a literal or u.
      const parts = m[2]!.split('||').map((p) => p.trim());
      sqlForms[m[1]!] = parts.map((p) => (p === 'u' ? u : p.replace(/^'(.*)'$/, '$1'))).join('');
    }
    const tsForms = Object.fromEntries(
      Object.entries(HELD_UPLOAD_KEY_FORMS).filter(([, form]) => form !== null),
    );
    expect(sqlForms).toEqual(tsForms);
    // The three never kept are not in the function at all (it answers false).
    for (const surface of ['avatar', 'org_logo', 'support_screenshot']) {
      expect(body).not.toContain(`'${surface}'`);
    }
  });

  it('the limits (_held_upload_limits)', () => {
    const body = fnBody('_held_upload_limits');
    const json = JSON.parse(body.slice(body.indexOf("'") + 1, body.lastIndexOf("'")));
    expect(json).toEqual({
      max_object_bytes: HELD_UPLOAD_LIMITS.maxObjectBytes,
      uploader_rows: HELD_UPLOAD_LIMITS.uploaderRows,
      uploader_bytes: HELD_UPLOAD_LIMITS.uploaderBytes,
      organization_rows: HELD_UPLOAD_LIMITS.organizationRows,
      organization_bytes: HELD_UPLOAD_LIMITS.organizationBytes,
      global_rows: HELD_UPLOAD_LIMITS.globalRows,
      global_bytes: HELD_UPLOAD_LIMITS.globalBytes,
      keep_days: HELD_UPLOAD_LIMITS.keepDays,
      claim_minutes: HELD_UPLOAD_LIMITS.claimMinutes,
      refusal_days: HELD_UPLOAD_LIMITS.refusalDays,
    });
  });

  it('reads every migration in order, and finds 0483 for a function no later one replaces', () => {
    expect(SQL_FILES.length).toBeGreaterThan(400);
    expect(SQL_FILES.some((f) => f.file === '0483_held_uploads.sql')).toBe(true);
    expect(newestDefinition('_held_upload_limits')?.file).toMatch(/^\d{4}_/);
    expect(newestDefinition('held_upload_no_such_function')).toBeNull();
    // A later migration that replaces a function is the one read; a later drop leaves none.
    const planted = [
      { file: '0483_a.sql', sql: 'create function public.f(x int) returns int as $$ old $$;' },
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

  it('the kinds and the reasons held_upload_record takes, and the bucket it names', () => {
    const body = fnBody('held_upload_record');
    const kinds = body.match(/p_kind not in \(([^)]+)\)/)?.[1];
    expect(kinds?.match(/'([a-z0-9]+)'/g)?.map((k) => k.slice(1, -1))).toEqual([
      ...HELD_UPLOAD_KINDS,
    ]);
    const reasons = body.match(/p_reason not in \(([^)]+)\)/)?.[1];
    expect(reasons?.match(/'([a-z_]+)'/g)?.map((k) => k.slice(1, -1))).toEqual([
      ...HELD_UPLOAD_REASONS,
    ]);
    expect(body).toContain(`'held_bucket', '${HELD_UPLOADS_BUCKET}'`);
  });
});
