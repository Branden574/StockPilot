import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { cycleCountHeaderView } from './cycle-count-header';
import {
  COUNT_LINES_TOTAL_SET_SQL,
  PO_LINE_UPSERT_SQL,
  partialCountSentence,
  POST_PARTIAL_LINES_SENTENCE,
  readLinesCut,
  scanNotInCountMessage,
} from './lines-cut';

/**
 * C16: what the phone reads of `linesCut` / `lineCount` (the snapshot marks an
 * order or a count whose lines were not read in full), and what it says.
 */

describe('readLinesCut: the mark on a snapshot parent', () => {
  const lines = [{}, {}, {}];
  it('only a boolean true marks the parent', () => {
    expect(readLinesCut({ linesCut: true, lineCount: 6200, lines })).toEqual({ cut: true, total: 6200 });
    for (const linesCut of [false, 'true', 1, null, undefined]) {
      expect(readLinesCut({ linesCut, lineCount: 6200, lines })).toEqual({ cut: false, total: null });
    }
  });
  it('the total is the exact count only when it is a whole number above the lines carried', () => {
    for (const lineCount of [undefined, null, 'many', 2.5, NaN, Infinity, 3, 2, 0, -5]) {
      expect(readLinesCut({ linesCut: true, lineCount, lines })).toEqual({ cut: true, total: null });
    }
    expect(readLinesCut({ linesCut: true, lineCount: 4, lines })).toEqual({ cut: true, total: 4 });
  });
});

describe('the statements', () => {
  it('the total is written beside the count; a whole count writes null', () => {
    expect(COUNT_LINES_TOTAL_SET_SQL).toContain('update cycle_counts set lines_total = ? where id = ?');
  });
  it('an order line is upserted by its id, never deleted', () => {
    expect(PO_LINE_UPSERT_SQL).toContain('insert into po_lines');
    expect(PO_LINE_UPSERT_SQL).toContain('on conflict(id) do update set');
    expect(PO_LINE_UPSERT_SQL).not.toContain('delete');
  });
});

describe('what a person reads', () => {
  it('the partial list, in plain words', () => {
    expect(partialCountSentence(1000, 6200)).toBe('This count has 6,200 lines; this phone has 1,000 of them.');
    expect(partialCountSentence(1000, 1001)).toBe('This count has 1,001 lines; this phone has 1,000 of them.');
  });
  it('nothing is said when the phone holds all of it, or the total is not known', () => {
    expect(partialCountSentence(6200, 6200)).toBeNull();
    expect(partialCountSentence(7000, 6200)).toBeNull();
    expect(partialCountSentence(1000, null)).toBeNull();
  });
  it('the scan screen’s "Not in this count", for a partial list, says the item may be among the lines this phone does not have', () => {
    expect(scanNotInCountMessage(null, 'whole words')).toBe('whole words');
    expect(scanNotInCountMessage('This count has 6,200 lines; this phone has 1,000 of them.', 'whole words')).toBe(
      'This count has 6,200 lines; this phone has 1,000 of them. The item may be one of the others. ' +
        'Open the count with a connection to load all of its lines.',
    );
  });
  it('the Post confirm', () => {
    expect(POST_PARTIAL_LINES_SENTENCE).toBe(
      'Lines that are not on this phone are applied only if they have been counted.',
    );
  });
});

describe('the count screen’s header', () => {
  const header = { countNumber: 12, warehouseId: 'w', warehouseName: 'Main', status: 'in_progress' };
  it('says the list is partial under the progress', () => {
    const v = cycleCountHeaderView(header, { loading: false, scope: null, countedCount: 3, lineTotal: 1000, linesTotal: 6200 });
    expect(v.kind === 'known' && v.progress).toBe(
      '3/1000 counted. This count has 6,200 lines; this phone has 1,000 of them.',
    );
  });
  it('is as it was for a whole list', () => {
    for (const linesTotal of [null, undefined, 1000, 900]) {
      const v = cycleCountHeaderView(header, { loading: false, scope: null, countedCount: 3, lineTotal: 1000, linesTotal });
      expect(v.kind === 'known' && v.progress).toBe('3/1000 counted');
    }
  });
});

describe('the screens read it (source pins)', () => {
  const src = (f: string) => readFileSync(path.join(__dirname, '..', '..', f), 'utf8').replace(/\s+/g, ' ');
  it('the count screen passes the stored total to its header and says it in the Post confirm', () => {
    const s = src('app/cycle-count/[id].tsx');
    expect(s).toContain('linesTotal: header?.linesTotal ?? null');
    expect(s).toContain('POST_PARTIAL_LINES_SENTENCE');
    expect(s).toMatch(/partialCountSentence\(lines\.length, header\.linesTotal \?\? null\) !== null/);
    // With a partial list the confirm never says "All lines".
    expect(s).toContain("partialList ? POST_PARTIAL_LINES_SENTENCE : 'All lines will be applied as adjustments to inventory.'");
  });
  it('the scan screen says it when a code matches no line', () => {
    const s = src('app/cycle-count/scan/[id].tsx');
    expect(s).toContain('setLinesTotal(snap.header.linesTotal ?? null);');
    expect(s).toContain('scanNotInCountMessage( partialCountSentence(lines.length, linesTotal),');
    // With the whole list, the words it always had.
    expect(s).toContain('No item with barcode/SKU "${code}" in this cycle count\'s scope.');
  });
  it('the pull reads the mark', () => {
    const s = src('src/lib/sync.ts');
    expect(s).toContain('readLinesCut(c)');
    expect(s).toContain('readLinesCut(p)');
  });
});
