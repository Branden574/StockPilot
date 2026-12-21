import { describe, expect, it } from 'vitest';

import { exceptionsByItem, findConflicts, LINKS_NONE } from './cycle-count-line-lookups';

/**
 * The count screen's two per-line lookups, built once instead of searched per
 * line (docket F11 count-open): the lines the server changed under a pending
 * local edit, and the exceptions linked to each line's item. Made-up data only.
 */

interface Fetched {
  id: string;
  counted: number | null;
}
interface Cached {
  id: string;
  counted: number | null;
  localDirty: boolean;
}

/** The screen's logic before this change, verbatim, as the reference. */
function oldConflicts(fetched: Fetched[], cachedLines: Cached[]): Fetched[] {
  return fetched.filter((s) => {
    const local = cachedLines.find((c) => c.id === s.id);
    if (!local || !local.localDirty) return false;
    if (s.counted === null) return false;
    if (s.counted === local.counted) return false;
    return true;
  });
}

interface Ex {
  occurrence: { id: string; itemId: string };
}
function oldLinks(exceptions: Ex[], itemId: string): Ex[] {
  return exceptions.filter((x) => x.occurrence.itemId === itemId);
}

/** A small deterministic generator, so the cases are the same every run. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function madeUp(n: number, seed: number) {
  const r = rng(seed);
  const fetched: Fetched[] = [];
  const cached: Cached[] = [];
  for (let i = 0; i < n; i++) {
    const id = `line-${i}`;
    const roll = r();
    fetched.push({ id, counted: roll < 0.2 ? null : Math.floor(r() * 5) });
    // some ids missing from the cache, some dirty, some not
    if (r() < 0.85) {
      cached.push({ id, counted: Math.floor(r() * 5), localDirty: r() < 0.4 });
    }
    // duplicates: a repeated id in both lists, with different values
    if (r() < 0.05) {
      fetched.push({ id, counted: Math.floor(r() * 5) });
      cached.push({ id, counted: Math.floor(r() * 5), localDirty: r() < 0.5 });
    }
  }
  return { fetched, cached };
}

describe('findConflicts', () => {
  it('gives what the old find-per-line logic gave, on made-up lines with duplicates and missing ids', () => {
    for (const seed of [1, 2, 3, 7, 11]) {
      const { fetched, cached } = madeUp(400, seed);
      expect(findConflicts(fetched, cached)).toEqual(oldConflicts(fetched, cached));
    }
  });

  it('uses the FIRST cached line of a duplicated id, as find did', () => {
    const fetched = [{ id: 'a', counted: 3 }];
    const cached = [
      { id: 'a', counted: 1, localDirty: false },
      { id: 'a', counted: 2, localDirty: true },
    ];
    expect(findConflicts(fetched, cached)).toEqual([]);
    expect(findConflicts(fetched, cached.slice().reverse())).toEqual([{ id: 'a', counted: 3 }]);
  });

  it('an empty cache or empty fetch has no conflicts', () => {
    expect(findConflicts([], [])).toEqual([]);
    expect(findConflicts([{ id: 'a', counted: 1 }], [])).toEqual([]);
  });

  it('does not go quadratic: reads each cached line once, not once per fetched line', () => {
    const n = 2000;
    const { fetched, cached } = madeUp(n, 5);
    let reads = 0;
    const counting = new Proxy(cached, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) reads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    findConflicts(fetched, counting);
    // old: about n*n/2 element reads; one pass over the list is about n
    expect(reads).toBeLessThanOrEqual(cached.length * 2);
  });
});

describe('exceptionsByItem', () => {
  const ex = (id: string, itemId: string): Ex => ({ occurrence: { id, itemId } });

  it('gives each item the same exceptions, in the same order, as filtering the list per item', () => {
    const r = rng(9);
    const exceptions: Ex[] = [];
    for (let i = 0; i < 300; i++) exceptions.push(ex(`e${i}`, `item-${Math.floor(r() * 40)}`));
    const by = exceptionsByItem(exceptions);
    for (let k = 0; k < 60; k++) {
      const itemId = `item-${k}`;
      expect(by.get(itemId) ?? LINKS_NONE).toEqual(oldLinks(exceptions, itemId));
    }
  });

  it('an item with none gets the shared empty list, not a new one each time', () => {
    const by = exceptionsByItem([ex('e1', 'a')]);
    expect(by.get('b') ?? LINKS_NONE).toBe(LINKS_NONE);
    expect(LINKS_NONE).toHaveLength(0);
  });

  it('reads the list once, whatever the number of items', () => {
    const exceptions = Array.from({ length: 500 }, (_, i) => ex(`e${i}`, `item-${i % 50}`));
    let reads = 0;
    const counting = new Proxy(exceptions, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) reads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const by = exceptionsByItem(counting);
    for (let k = 0; k < 5000; k++) by.get(`item-${k}`);
    expect(reads).toBeLessThanOrEqual(exceptions.length * 2);
  });
});
