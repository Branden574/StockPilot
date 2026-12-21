import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * WIRING PINS for the long-list read in the two list screens (F11-7). The screens import native modules at the
 * top level, which the vitest config leaves out, so the pure seams are tested in inventory-paged-read.ts and
 * these source-level assertions pin the load-bearing WIRING to them (the method of inventory-list-wiring.test.ts).
 *
 * The regime: a list of 1,000 rows or fewer is read and shown exactly as before (one request, grouped and
 * paged on the phone); only a list whose exact count passes the server's cap is read in pages.
 */

const read = (rel: string): string => readFileSync(path.resolve(__dirname, rel), 'utf8');

const books = read('../../app/(drawer)/(tabs)/books.tsx');
const inventory = read('../../app/(drawer)/(tabs)/inventory.tsx');
const screens: [string, string][] = [
  ['books', books],
  ['inventory', inventory],
];

const loadBody = (src: string): string => {
  const start = src.indexOf('const load = React.useCallback(');
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf('React.useEffect(', start);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
};

describe('both lists — a list past the server cap is read in pages', () => {
  for (const [name, src] of screens) {
    it(`${name}: the one-request read is still first, and a COMPLETE read never asks for pages`, () => {
      const body = loadBody(src);
      expect(body).toContain('.limit(POSTGREST_MAX_ROWS)');
      // the paged read sits behind the completeness test of the same read
      const complete = body.indexOf('readIsComplete(');
      const paged = body.search(/readPagedFirstPage</);
      expect(complete).toBeGreaterThan(-1);
      expect(paged).toBeGreaterThan(complete);
      expect(body).toMatch(/if \(!\w*[cC]omplete\b/);
    });

    it(`${name}: a load ends the walk of the list before it when its own answer replaces the rows, and not while it waits`, () => {
      const body = loadBody(src);
      const clear = body.indexOf('pagedClear()');
      expect(clear).toBeGreaterThan(-1);
      // not before the read (the old rows and their Load more stay until the answer arrives), but before the
      // plain path sets its rows
      expect(clear).toBeGreaterThan(body.indexOf('.limit(POSTGREST_MAX_ROWS)'));
      expect(clear).toBeLessThan(body.indexOf('setTruncated(\n'));
    });

    it(`${name}: a walk begins only from a page that read, and stores the filters it was read with`, () => {
      const body = loadBody(src);
      expect(body).toContain('pagedBegin(');
      expect(body).toContain('buildPagedFilters(');
    });

    it(`${name}: a long list is not "the first 1,000": the cut note and the client 'low' pass are for the plain read only`, () => {
      const body = loadBody(src);
      expect(body).toContain('setTruncated(false)');
      expect(src).toMatch(/truncated && !headScrolls/);
    });

    it(`${name}: rows of a later page are added under the rows shown, dropping any already shown`, () => {
      expect(src).toContain('appendDroppingSeen(');
      expect(src).toContain('usePagedList');
    });

    it(`${name}: the footer is "Showing N of M" with Load more, not the numbered pager`, () => {
      expect(src).toContain('<PagedFooter');
      expect(src).toContain('<Paginator');
      expect(src).toMatch(/paged\.walk \? \(\s*<PagedFooter/);
      // all loaded units sit on one page: no numbered jumps past the cap
      expect(src).toContain('groupsPerPage: Math.max(units.length, 1)');
      expect(src).toContain('paginateGroups(units, { page, groupsPerPage: GROUPS_PER_PAGE })');
    });

    it(`${name}: Start again from the top reads the list again from its first page`, () => {
      expect(src).toMatch(/onRestart: \(\) => (\{\s*if \(orgId\) )?void load\(/);
    });

    it(`${name}: the function and the rows are read as the member, never the admin client`, () => {
      const body = loadBody(src);
      expect(body).toContain('client: supabase as never');
      expect(src).not.toMatch(/createAdminClient|service_role/);
    });
  }

  it('the long Items search says so when more than 8 words were typed', () => {
    expect(inventory).toContain('searchCut={pagedSearchCut}');
    expect(inventory).toContain('setPagedSearchCut(searchCut)');
    expect(read('../components/paged-footer.tsx')).toContain('PAGED_SENTENCES.searchCut');
  });

  it('the Books search sends the phrase as the Books screen reads it', () => {
    expect(books).toContain("view: 'books'");
    expect(inventory).toContain("view: 'items'");
  });
});

describe('a walk that ends short, and a new walk starts at the top', () => {
  const footer = read('../components/paged-footer.tsx');
  it('the footer takes its state from the one rule, not from a condition of its own', () => {
    expect(footer).toContain('walkShownState(walkAsRead, shown)');
  });
  for (const [name, src] of screens) {
    it(`${name}: a walk that begins scrolls the list to the top`, () => {
      const body = loadBody(src);
      const begin = body.indexOf('pagedBegin(');
      expect(begin).toBeGreaterThan(-1);
      const scroll = body.indexOf(
        'listRef.current?.scrollToOffset({ offset: 0, animated: false })',
        begin,
      );
      expect(scroll).toBeGreaterThan(begin);
    });
  }
});

describe('the footer and the hook', () => {
  const footer = read('../components/paged-footer.tsx');
  const hook = read('./use-paged-list.ts');

  it('the footer says Showing N of M, offers Load more, and shows the three plain sentences', () => {
    expect(footer).toContain('pagedShowingLine(');
    expect(footer).toContain('PAGED_SENTENCES.loadMore');
    expect(footer).toContain('PAGED_SENTENCES.failed');
    expect(footer).toContain('PAGED_SENTENCES.changed');
    expect(footer).toContain('PAGED_SENTENCES.startAgain');
    expect(footer).toContain('PAGED_SENTENCES.plainNote');
  });

  it('the hook is the controller, which drops a page that arrives after the walk it belonged to ended', () => {
    expect(hook).toContain('new PagedWalkController');
  });
});
