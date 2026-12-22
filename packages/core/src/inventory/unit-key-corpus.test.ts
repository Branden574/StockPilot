import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { makeDisplayUnitKeyer } from './display-units';
import { sizeRunStyleKey } from './size-run';
import { UNIT_KEY_CORPUS, type UnitKeyCorpusRow } from './unit-key-corpus';

/**
 * The unit rule's parity corpus against the TypeScript rule, and the guard that holds the database's copy
 * of the corpus (supabase/tests/0631_unit_key_parity.test.sql) equal to this one.
 */
const PGTAP = fileURLToPath(
  new URL('../../../../supabase/tests/0631_unit_key_parity.test.sql', import.meta.url),
);

describe('unit key corpus: the TypeScript rule', () => {
  it('holds at least 60 rows with unique ids', () => {
    expect(UNIT_KEY_CORPUS.length).toBeGreaterThanOrEqual(60);
    expect(new Set(UNIT_KEY_CORPUS.map((r) => r.id)).size).toBe(UNIT_KEY_CORPUS.length);
  });

  it('sizeRunStyleKey gives each name its run key', () => {
    for (const r of UNIT_KEY_CORPUS) {
      expect({ name: r.name, run: sizeRunStyleKey(r.name) }).toEqual({ name: r.name, run: r.run });
    }
  });

  it('makeDisplayUnitKeyer gives each row its Items unit key over the whole list', () => {
    const rows = UNIT_KEY_CORPUS.map((r) => ({ ...r }));
    const keyOf = makeDisplayUnitKeyer(rows, { sizeRuns: true });
    for (const r of rows) {
      expect({ name: r.name, key: keyOf(r) }).toEqual({ name: r.name, key: r.items });
    }
  });

  it('makeDisplayUnitKeyer gives each row its Books unit key (size runs off)', () => {
    const rows = UNIT_KEY_CORPUS.map((r) => ({ ...r }));
    const keyOf = makeDisplayUnitKeyer(rows, { sizeRuns: false });
    for (const r of rows) {
      expect({ name: r.name, key: keyOf(r) }).toEqual({ name: r.name, key: r.books });
    }
  });

  it('covers the cases the rule is hard on', () => {
    const names = UNIT_KEY_CORPUS.map((r) => r.name);
    expect(names.some((n) => n.includes('\t'))).toBe(true);
    expect(names.some((n) => n.endsWith('\n'))).toBe(true);
    expect(names.some((n) => n.includes('  '))).toBe(true);
    expect(names.some((n) => n.includes(' '))).toBe(true);
    expect(names.some((n) => /[^\u0000-\u007f]/.test(n))).toBe(true);
    expect(names.some((n) => /- 8$|- 9$|- 10$/.test(n))).toBe(true);
    const skus = UNIT_KEY_CORPUS.map((r) => r.sku);
    expect(skus.some((s) => s === '')).toBe(true);
    expect(skus.some((s) => s.length > 0 && s.trim() === '')).toBe(true);
  });
});

describe('unit key corpus: the guard against the database copy', () => {
  it('the pgTAP file holds exactly this list between CORPUS-BEGIN and CORPUS-END', () => {
    const sql = readFileSync(PGTAP, 'utf8');
    const m = /-- CORPUS-BEGIN\n[\s\S]*?\$corpus\$([\s\S]*?)\$corpus\$[\s\S]*?-- CORPUS-END/.exec(sql);
    expect(m, 'the CORPUS-BEGIN/END block with a $corpus$ literal is missing').not.toBeNull();
    const fromSql = JSON.parse(m![1]!) as UnitKeyCorpusRow[];
    expect(fromSql).toEqual(UNIT_KEY_CORPUS);
  });
});
