import { readFileSync } from 'node:fs';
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
 * The core and migration 0483 hold the same rules (the 0482 parity pattern):
 * read the migration and compare. A change to one side only fails here.
 */
const SQL = readFileSync(
  fileURLToPath(new URL('../../../../supabase/migrations/0483_held_uploads.sql', import.meta.url)),
  'utf8',
);
const fnBody = (name: string) => {
  const start = SQL.indexOf(`create function public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const open = SQL.indexOf('$$', start);
  const close = SQL.indexOf('$$', open + 2);
  return SQL.slice(open + 2, close);
};

describe('core and migration 0483 agree', () => {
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
