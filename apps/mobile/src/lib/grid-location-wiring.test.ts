import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * N57 review F1: at the largest text sizes an expanded Items placement read
 * "Rack…", because its rack was joined into the one-line `sub`. The rack now
 * goes through `place` and the charter or site through `site`, which stack and
 * wrap, and `sub` itself wraps when stacked (a Books placement's bare rack
 * label still rides in it). These read the source: the phone suite has no
 * renderer; the walk re-shot items-grid-ax5-expanded.
 */
const read = (p: string) =>
  readFileSync(path.resolve(__dirname, '../..', p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('the expanded Items placement card', () => {
  const src = read('app/(drawer)/(tabs)/inventory.tsx');
  const grid = src.slice(
    src.indexOf('const renderGridItem'),
    src.indexOf('return (', src.indexOf('<PhotoGridCell')),
  );
  const cell = src.slice(
    src.indexOf('<PhotoGridCell'),
    src.indexOf('/>', src.indexOf('<PhotoGridCell')),
  );

  it('hands the rack to place and the charter or site to site, never joined into sub', () => {
    expect(cell).toContain('sub={placement ? null : row.item.sku}');
    expect(cell).toContain('place={placeFor(row.item)}');
    expect(cell).toContain('site={placement ? placementSiteFor(row.item) : siteFor(row.item)}');
    expect(grid).toContain('const placement = row.placementLabel !== null;');
  });
});

describe('the size-run card on the Items Grid (N65)', () => {
  const src = read('app/(drawer)/(tabs)/inventory.tsx');
  const grid = src.slice(src.indexOf('const renderGridItem'));
  const run = grid.slice(
    grid.indexOf("if (row.kind === 'header')"),
    grid.indexOf("if (row.kind === 'explicit-header'"),
  );

  it('names the racks its sizes sit on and wraps them when stacked, as the other group cards', () => {
    expect(run).toContain('places={row.places}');
    expect(run).toContain('stacked={stackRows}');
  });
});

describe('the shared cell', () => {
  const src = read('src/components/photo-grid-cell.tsx');
  it('wraps the secondary line when stacked', () => {
    expect(src).toMatch(
      /<Mono\s+size=\{11\}\s+color=\{c\.ink3\}\s+tracking=\{0\.04\}\s+numberOfLines=\{stacked \? undefined : 1\}/,
    );
  });
});
