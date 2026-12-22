import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * WIRING PINS for the count screen's open time (docket F11 count-open). The screen imports native modules at the
 * top level, which vitest leaves out, so these read the source (the method of paged-list-wiring.test.ts) and pin
 * the load-bearing parts: the lines are a virtualized list of memoized rows whose props are stable, and the two
 * per-line searches are the lookups built once (cycle-count-line-lookups.ts, tested on its own).
 */

const read = (rel: string): string => readFileSync(path.resolve(__dirname, rel), 'utf8');
const screen = read('../../app/cycle-count/[id].tsx');
const cache = read('./cycle-count-cache.ts');

const rowComponent = (): string => {
  const start = screen.indexOf('const CountLineRow = React.memo(');
  expect(start).toBeGreaterThan(-1);
  const end = screen.indexOf('\nconst styles = StyleSheet.create(', start);
  expect(end).toBeGreaterThan(start);
  return screen.slice(start, end);
};

describe('count screen: the lines are a virtualized list', () => {
  it('renders them through a FlatList, not a ScrollView that maps every line', () => {
    expect(screen).toContain('<FlatList');
    expect(screen).not.toContain('<ScrollView');
    expect(screen).not.toContain('lines.map(');
  });

  it('keeps the keyboard behaviour of the old scroll and the key that remounts a row on a text-size change', () => {
    expect(screen).toContain('automaticallyAdjustKeyboardInsets');
    expect(screen).toContain('scrollEventThrottle={16}');
    expect(screen).toMatch(/keyExtractor=\{[^}]*\}/);
    expect(screen).toMatch(/`\$\{l\.id\}-\$\{scaleKey\}`/);
  });

  it('the keyboard clearance scrolls the list by offset (a FlatList has no scrollTo)', () => {
    expect(screen).toContain('scrollRef.current?.scrollToOffset({');
    expect(screen).not.toContain('scrollRef.current?.scrollTo(');
  });

  it('only a window of rows is mounted at first', () => {
    expect(screen).toMatch(/initialNumToRender=\{\d+\}/);
    expect(screen).toMatch(/windowSize=\{\d+\}/);
  });

  it('the header, the hint, the linked notes and the footer words stay in the list, once each, in their old order', () => {
    expect(screen).toContain('ListHeaderComponent=');
    expect(screen).toContain('ListFooterComponent=');
    const header = screen.indexOf('ListHeaderComponent=');
    const hint = screen.indexOf('Expected is the system quantity when the line was counted');
    const unavailable = screen.indexOf('COUNT_LINKED_EXCEPTIONS_UNAVAILABLE_COPY}\n');
    const notes = screen.indexOf('<FinishedCountNotes');
    const footerNote = screen.indexOf('isOpen && canAdjust && footerNoteInScroll ?');
    const empty = screen.indexOf('This count has no lines yet. Add lines from the web first.');
    expect(header).toBeGreaterThan(-1);
    expect(hint).toBeGreaterThan(header);
    expect(unavailable).toBeGreaterThan(hint);
    expect(notes).toBeGreaterThan(unavailable);
    expect(screen.indexOf('ListFooterComponent=')).toBeGreaterThan(notes);
    expect(footerNote).toBeGreaterThan(screen.indexOf('ListFooterComponent='));
    expect(empty).toBeGreaterThan(footerNote);
    expect(screen.split('This count has no lines yet. Add lines from the web first.')).toHaveLength(2);
    expect(screen.split('Expected is the system quantity when the line was counted')).toHaveLength(2);
  });
});

describe('count screen: a row is memoized and its props are stable', () => {
  it('is a React.memo component outside the screen', () => {
    const row = rowComponent();
    expect(row).toContain('TextInput');
    expect(screen.indexOf('const CountLineRow = React.memo(')).toBeGreaterThan(
      screen.indexOf('export default function CycleCountDetail()'),
    );
  });

  it('gets its draft as its own string, not the whole map, and its links as the shared per-item list', () => {
    const row = rowComponent();
    expect(row).toContain('draftVal');
    expect(row).not.toContain('draft[');
    expect(row).not.toContain('.filter(');
    expect(screen).toContain('exceptionsByItem(');
    expect(screen).toContain('LINKS_NONE');
  });

  it('every function it gets is the same function from one render to the next', () => {
    // The keystroke, focus, blur, layout, ref and link handlers are created once (useCallback with no
    // dependency that changes while typing) and take the line id, so no row gets a new function per render.
    for (const name of ['onChangeDraft', 'onFocusLine', 'onBlurLine', 'onRowLayout', 'registerInput', 'onOpenException']) {
      expect(screen, name).toMatch(new RegExp(`const ${name} = React\\.useCallback\\(`));
    }
    const row = rowComponent();
    expect(row).not.toContain('setDraft');
    expect(row).not.toContain('countInputs.current');
    expect(row).not.toContain('focusedLine.current');
    expect(row).toMatch(/onChangeText=\{\(v\) => onChangeDraft\(line\.id, v\)\}/);
  });

  it('the list item renderer is memoized on what changes a row, so a keystroke renders one row', () => {
    expect(screen).toMatch(/const renderLine = React\.useCallback\(/);
    expect(screen).toMatch(/renderItem=\{renderLine\}/);
  });

  it('keeps every sentence the row said', () => {
    const row = rowComponent();
    for (const words of ['Expected: ', ' · unsynced', 'Matches expected', 'Variance ', 'Recount for ', 'Counted, ']) {
      expect(row, words).toContain(words);
    }
  });
});

describe('count screen: the per-line searches are built once', () => {
  it('the conflict check uses findConflicts, not a find per fetched line', () => {
    expect(screen).toContain('findConflicts(fetchedLines, cached.lines)');
    expect(screen).not.toContain('cached.lines.find(');
  });
});

describe('cacheCycleCount: the lines are written in chunks, not one call each', () => {
  it('writes through writeCountLines inside the same transaction, with no per-line await', () => {
    expect(cache).toContain('await writeCountLines(db, header.id, lines);');
    const body = cache.slice(cache.indexOf('export async function cacheCycleCount('), cache.indexOf('export async function writeCountLines('));
    expect(body).not.toContain('for (const line of lines)');
    expect(body).not.toContain("select local_dirty from cycle_count_lines where id = ?");
    expect(body).toContain('withDbTransaction(db, async () => {');
  });

  it('keeps the chunk under the bound-value limit of the oldest SQLite (999)', () => {
    expect(cache).toMatch(/export const COUNT_LINES_CHUNK = 50;/);
    expect(50 * 11).toBeLessThan(999);
  });
});
