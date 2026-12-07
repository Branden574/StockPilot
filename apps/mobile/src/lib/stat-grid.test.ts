import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { listTsx } from './__fixtures__/jsx-touch-audit';
import { statGridRows } from './stat-grid';

/**
 * B70: the stat cards (Home's ITEMS / VALUE / LOW / OUT in Classic and in
 * Liquid Glass, and Reports' same four) sat in ONE wrapping row of
 * `flexBasis: '48%'` (Liquid Glass: '47%') columns. Yoga keeps a percentage
 * flex basis it has resolved until the node is dirtied
 * (ReactCommon/yoga/yoga/algorithm/CalculateLayout.cpp
 * computeFlexBasisForChild resolves it again only while the cached
 * computedFlexBasis is undefined), and turning an iPad dirties nothing in the
 * grid. After landscape and back each card kept its landscape basis (48% of
 * the wider row), two of those and the gap no longer fit the portrait row, and
 * the four cards stacked in one column until the next launch.
 *
 * The cards now sit in rows of two `flex: 1` cells (StatGrid): a zero POINT
 * basis, which no width change can make stale, and the space is shared out
 * from the row's current width on every layout. The screens cannot render
 * under this node test environment, so the layout is pinned at source level,
 * and the pairing is a pure function.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(path.join(MOBILE_ROOT, rel), 'utf8');

/** Source with comments stripped, so a comment cannot satisfy a pin. */
function codeOnly(src: string): string {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe('statGridRows', () => {
  it('pairs the cards two to a row, in order', () => {
    expect(statGridRows(['ITEMS', 'VALUE', 'LOW', 'OUT'])).toEqual([
      ['ITEMS', 'VALUE'],
      ['LOW', 'OUT'],
    ]);
  });

  it('leaves an odd card alone on the last row, and draws no row for none', () => {
    expect(statGridRows(['A', 'B', 'C'])).toEqual([['A', 'B'], ['C']]);
    expect(statGridRows([])).toEqual([]);
  });
});

describe('the stat grid', () => {
  it('lays the cards out in rows of two flex: 1 cells, never a wrapping row', () => {
    const grid = codeOnly(read('src/components/ui/stat-grid.tsx'));
    expect(grid).toContain('export function StatGrid(');
    expect(grid).toContain('statGridRows(React.Children.toArray(children))');
    expect(grid).toMatch(/row: \{\s*flexDirection: 'row',\s*\}/);
    expect(grid).toMatch(/cell: \{\s*flex: 1,\s*minWidth: 0,\s*\}/);
    // An odd last card keeps half the row (the old wrap grew it to the full row).
    expect(grid).toContain('{row.length === 1 ? <View style={styles.cell} /> : null}');
    expect(grid).not.toContain('flexWrap');
    expect(grid).not.toContain('flexBasis');
  });

  it.each([
    ['Home (Classic)', 'app/(drawer)/(tabs)/index.tsx', 12],
    ['Reports', 'src/screens/reports.tsx', 12],
    ['Home (Liquid Glass)', 'src/components/ui/glass/screens/home.tsx', 10],
  ])('%s draws its four cards through StatGrid, at its own gap', (_name, file, gap) => {
    const code = codeOnly(read(file));
    expect(code.match(/<StatGrid\b/g)).toHaveLength(1);
    expect(code).toMatch(
      new RegExp(
        `<StatGrid gap=\\{${gap}\\}[^>]*>\\s*<StatCard[\\s\\S]*?label="ITEMS"[\\s\\S]*?<StatCard label="VALUE"[\\s\\S]*?label="LOW"[\\s\\S]*?label="OUT"[\\s\\S]*?</StatGrid>`,
      ),
    );
    expect(code).not.toMatch(/flexWrap: 'wrap'/);
  });

  // The defect class: any percentage flex basis is cached until its node is
  // dirtied, so a screen that can turn (every iPad screen) keeps the basis of
  // the width it had. None is left in the app.
  it('no screen or component sets a percentage flex basis', () => {
    const offenders = listTsx(path.join(MOBILE_ROOT, 'app'), path.join(MOBILE_ROOT, 'src'))
      .filter((file) => /flexBasis:\s*['"`][\d.]+%['"`]/.test(codeOnly(readFileSync(file, 'utf8'))))
      .map((file) => path.relative(MOBILE_ROOT, file));
    expect(offenders).toEqual([]);
  });
});
