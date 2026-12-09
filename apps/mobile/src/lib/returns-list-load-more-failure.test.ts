import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { screenCallback, screenFunction, stateInitializer } from './__fixtures__/screen-functions';
import { createSequenceGuard } from './debounced-list-load';

/**
 * A FAILED NEXT PAGE ON THE RETURNS LIST STOPS THERE (B158 k).
 *
 * A next page that failed left the cursor set and the list asked again at
 * once, for ever (333 requests in 13 seconds), saying nothing at the end of
 * the list. Now the failure is kept, the list does not ask again by itself,
 * and the end of the list says the failure with a "Try again" that asks
 * again. A refresh or a new first-page read clears it. The list's own `load`
 * and `loadMore` run here, compiled from app/(drawer)/returns.tsx.
 */

const LIST = 'app/(drawer)/returns.tsx';

interface Page {
  rows: { id: string }[];
  nextCursor: string | null;
}

function list() {
  const state = {
    rows: [] as { id: string }[],
    cursor: null as string | null,
    moreError: null as string | null,
    loadingMore: false,
    calls: 0,
    answered: null as string | null,
  };
  const guard = stateInitializer<() => ReturnType<typeof createSequenceGuard>>(LIST, 'guard', {
    createSequenceGuard,
  })();
  const moreGuard = stateInitializer<() => ReturnType<typeof createSequenceGuard>>(
    LIST,
    'moreGuard',
    { createSequenceGuard },
  )();
  const setters = {
    setLoading: () => undefined,
    setRefreshing: () => undefined,
    setLoadError: () => undefined,
    setMoreError: (v: string | null) => {
      state.moreError = v;
    },
    setLoadingMore: (v: boolean) => {
      state.loadingMore = v;
    },
    setRows: (v: { id: string }[] | ((prev: { id: string }[]) => { id: string }[])) => {
      state.rows = typeof v === 'function' ? v(state.rows) : v;
    },
    setCursor: (v: string | null) => {
      state.cursor = v;
    },
    setAnswered: (v: string | null) => {
      state.answered = v;
    },
    describeReturnError: () => 'The returns could not be read.',
    returnsQueryKey: screenFunction(LIST, 'returnsQueryKey', {}),
  };
  function render(listReturns: (a: { cursor?: string }) => Promise<Page>, filter = 'all') {
    const counted = (a: { cursor?: string }) => {
      state.calls += 1;
      return listReturns(a);
    };
    const load = screenCallback<() => Promise<void>>(LIST, 'load', {
      ...setters,
      enabled: true,
      canRead: true,
      guard,
      moreGuard,
      listReturns: counted,
      filter: 'all',
      q: '',
    });
    const loadMore = screenFunction<(retry?: boolean) => Promise<void>>(LIST, 'loadMore', {
      ...setters,
      cursor: state.cursor,
      loadingMore: false,
      loading: false,
      moreError: state.moreError,
      moreGuard,
      listReturns: counted,
      answered: state.answered,
      filter,
      q: '',
    });
    return { load, loadMore };
  }
  return { state, render };
}

const first = async (): Promise<Page> => ({ rows: [{ id: 'rma-1' }], nextCursor: 'c1' });
const down = async (): Promise<Page> => {
  throw new Error('down');
};

describe('the Returns list after a next page failed (B158 k)', () => {
  it('keeps the failure and the rows, and does not ask again by itself', async () => {
    const l = list();
    await l.render(first).load();
    await l.render(down).loadMore();
    expect(l.state.moreError).toBe('The returns could not be read.');
    expect(l.state.rows).toEqual([{ id: 'rma-1' }]);
    const before = l.state.calls;
    // The list reaching its end again (what onEndReached does) sends nothing.
    await l.render(down).loadMore();
    await l.render(down).loadMore();
    expect(l.state.calls).toBe(before);
  });

  it('Try again asks again and a good page clears the failure', async () => {
    const l = list();
    await l.render(first).load();
    await l.render(down).loadMore();
    await l.render(async () => ({ rows: [{ id: 'rma-2' }], nextCursor: null })).loadMore(true);
    expect(l.state.moreError).toBeNull();
    expect(l.state.rows).toEqual([{ id: 'rma-1' }, { id: 'rma-2' }]);
  });

  it('a read of the first page clears the failure', async () => {
    const l = list();
    await l.render(first).load();
    await l.render(down).loadMore();
    await l.render(first).load();
    expect(l.state.moreError).toBeNull();
  });

  it('a next page that failed while a new first page was loading leaves no note over the fresh rows', async () => {
    const l = list();
    await l.render(first).load();
    let land: (p: Page) => void = () => undefined;
    const slowFirst = () => new Promise<Page>((resolve) => (land = resolve));
    // A filter change starts a first-page read that has not answered yet.
    const pending = l.render(slowFirst).load();
    // The end of the old rows is reached and that next page fails first.
    await l.render(down).loadMore();
    expect(l.state.moreError).toBe('The returns could not be read.');
    land({ rows: [{ id: 'rma-9' }], nextCursor: 'c9' });
    await pending;
    expect(l.state.rows).toEqual([{ id: 'rma-9' }]);
    expect(l.state.moreError).toBeNull();
  });

  // N49 (simulator walk 2026-12-09): a filter chip changes the filter at once, the first page of the new
  // filter is still being read, and reaching the end of the OLD rows sent one request for the old list's
  // next page (the old cursor, the new filter).
  it('after the filter changed and before its first page answered, the old rows ask for no next page (N49)', async () => {
    const l = list();
    await l.render(first).load();
    expect(l.state.cursor).toBe('c1');
    const before = l.state.calls;
    await l.render(first, 'received').loadMore();
    expect(l.state.calls).toBe(before);
    expect(l.state.moreError).toBeNull();
  });

  it('a next page still loading when the filter changes is not added to the new list (N49)', () => {
    const code = readFileSync(path.resolve(__dirname, '../..', LIST), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\s+/g, ' ');
    expect(code).toContain('if (answered !== returnsQueryKey(filter, q)) return;');
    expect(code).toMatch(/React\.useEffect\(\(\) => \{ moreGuard\.next\(\); \}, \[filter, q, moreGuard\]\);/);
  });

  it('wiring: the end of the list says the failure with Try again that asks again', () => {
    const code = readFileSync(path.resolve(__dirname, '../..', LIST), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\s+/g, ' ');
    expect(code).toContain('if (moreError && !retry) return;');
    expect(code).toContain('onPress={() => void loadMore(true)}');
    expect(code).toContain('onEndReached={() => void loadMore()}');
    const footer = code.slice(code.indexOf('ListFooterComponent='), code.indexOf('renderItem='));
    expect(footer).toContain('moreError ?');
    expect(footer).toContain('{moreError}');
  });
});
