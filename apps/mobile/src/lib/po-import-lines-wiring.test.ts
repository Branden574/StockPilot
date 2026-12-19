import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * WIRING PINS (finding F9): the import review reads its lines in pages and
 * takes the LINES figure from an exact count, not from the array length.
 * Source-level: app/ is outside the vitest include.
 */
const screen = readFileSync(path.resolve(__dirname, '../../app/po-import/[id].tsx'), 'utf8');

describe('po-import/[id].tsx lines', () => {
  it('the first read counts exactly, pages by line number and no longer stops at a bare .limit(500)', () => {
    expect(screen).toMatch(/count: 'exact'/);
    expect(screen).not.toMatch(/\.limit\(500\)/);
    expect(screen).toMatch(/\.limit\(PO_IMPORT_LINES_PAGE\)/);
    expect(screen).toMatch(/\.gt\('line_number'/);
  });

  it('LINES is the exact count, not lines.length', () => {
    expect(screen).not.toMatch(/label="LINES" value=\{String\(lines\.length\)\}/);
    expect(screen).toMatch(/label="LINES" value=\{formatLineCount\(lineTotal \?\? lines\.length\)\}/);
  });

  it('says it when the shown lines are fewer than the import has, and offers the rest', () => {
    expect(screen).toMatch(/linesCutSentence\(/);
    expect(screen).toMatch(/showMoreLabel\(/);
  });

  it('Approve waits until every line is shown', () => {
    expect(screen).toMatch(/filter\(\(a\) => a !== 'approve' \|\| everyLineShown\)/);
    expect(screen).toMatch(/const everyLineShown = !moreLines;/);
  });
});
