import { describe, expect, it } from 'vitest';

import {
  PO_IMPORT_LINES_PAGE,
  appendLinePage,
  formatLineCount,
  lineCursor,
  linesCutSentence,
  moreLinesExist,
  showMoreLabel,
} from './po-import-lines';

const line = (n: number) => ({ id: `id-${n}`, line_number: n });
const table = (count: number) => Array.from({ length: count }, (_, i) => line(i + 1));

/** What `.gt('line_number', after).order('line_number').limit(PAGE)` answers. */
function readPage(all: ReturnType<typeof table>, after: number | null) {
  return all.filter((l) => after === null || l.line_number > after).slice(0, PO_IMPORT_LINES_PAGE);
}

/** The screen's loop: first page, then Show more until nothing is left. */
function readEverything(all: ReturnType<typeof table>) {
  let shown: ReturnType<typeof table> = [];
  let pages = 0;
  let last = -1;
  while (pages < 50) {
    const page = readPage(all, lineCursor(shown));
    pages++;
    shown = appendLinePage(shown, page);
    last = page.length;
    if (!moreLinesExist({ total: all.length, shown: shown.length, lastPageSize: last })) break;
  }
  return { shown, pages };
}

describe('the page is 500 lines', () => {
  it('is the number the screen read before, so a small import costs the same one read', () => {
    expect(PO_IMPORT_LINES_PAGE).toBe(500);
  });
});

describe('boundaries at 500 and 501 lines', () => {
  it('500 lines: one page, no sentence, no button, nothing more', () => {
    expect(linesCutSentence(500, 500)).toBeNull();
    expect(moreLinesExist({ total: 500, shown: 500, lastPageSize: 500 })).toBe(false);
    const { shown, pages } = readEverything(table(500));
    expect(shown).toHaveLength(500);
    expect(pages).toBe(1);
  });

  it('501 lines: the first page says it is the first 500 of 501 and offers the one more', () => {
    expect(linesCutSentence(500, 501)).toBe('Showing the first 500 of 501 lines.');
    expect(moreLinesExist({ total: 501, shown: 500, lastPageSize: 500 })).toBe(true);
    expect(showMoreLabel(500, 501)).toBe('Show 1 more line');
  });

  it('501 lines: after the second page every line is shown once, in line order', () => {
    const { shown, pages } = readEverything(table(501));
    expect(pages).toBe(2);
    expect(shown.map((l) => l.line_number)).toEqual(table(501).map((l) => l.line_number));
  });

  it('1,203 lines: three pages, none twice, none missed', () => {
    const { shown, pages } = readEverything(table(1203));
    expect(pages).toBe(3);
    expect(shown).toHaveLength(1203);
    expect(new Set(shown.map((l) => l.id)).size).toBe(1203);
    expect(shown.map((l) => l.line_number)).toEqual(table(1203).map((l) => l.line_number));
  });

  it('0 lines: nothing to show, nothing more', () => {
    expect(linesCutSentence(0, 0)).toBeNull();
    expect(moreLinesExist({ total: 0, shown: 0, lastPageSize: 0 })).toBe(false);
  });

  it('1,001 lines: the sentence counts what is shown so far; the label never names more than a page', () => {
    expect(linesCutSentence(500, 1001)).toBe('Showing the first 500 of 1,001 lines.');
    expect(showMoreLabel(500, 1001)).toBe('Show 500 more lines');
    expect(linesCutSentence(1000, 1001)).toBe('Showing the first 1,000 of 1,001 lines.');
    expect(showMoreLabel(1000, 1001)).toBe('Show 1 more line');
  });
});

describe('the cursor', () => {
  it('is null before any line and the last line number after', () => {
    expect(lineCursor([])).toBeNull();
    expect(lineCursor(table(7))).toBe(7);
  });
});

describe('appendLinePage', () => {
  it('adds only lines not already shown, so a repeated page changes nothing', () => {
    const first = table(500);
    const again = appendLinePage(first, table(500));
    expect(again).toBe(first);
  });

  it('keeps line order when a page overlaps the end of the shown lines', () => {
    const merged = appendLinePage(table(3), [line(3), line(4), line(5)]);
    expect(merged.map((l) => l.line_number)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('when the count could not be read', () => {
  it('a full last page means there may be more; a short one means there is not', () => {
    expect(moreLinesExist({ total: null, shown: 500, lastPageSize: 500 })).toBe(true);
    expect(moreLinesExist({ total: null, shown: 620, lastPageSize: 120 })).toBe(false);
    expect(linesCutSentence(500, null)).toBeNull();
  });
});

describe('the LINES figure and the sentence write the count the same way (C4)', () => {
  it('thousands commas', () => {
    expect(formatLineCount(0)).toBe('0');
    expect(formatLineCount(999)).toBe('999');
    expect(formatLineCount(1000)).toBe('1,000');
    expect(formatLineCount(1203)).toBe('1,203');
    expect(formatLineCount(1234567)).toBe('1,234,567');
  });
  it('is the count the sentence prints', () => {
    expect(linesCutSentence(500, 1203)).toContain(`of ${formatLineCount(1203)} lines`);
  });
});
