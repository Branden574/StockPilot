import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * B61 part 2: at the largest text sizes on a 375 pt phone a Movements row
 * broke its words mid-word, because the change and date column kept its width
 * and left the words almost none. Past the stack threshold the figures sit
 * under the words instead. Source-level pin: the screen cannot render under
 * this node test environment.
 */
const src = readFileSync(path.resolve(__dirname, '../screens/movements.tsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
const row = src.slice(src.indexOf('function LedgerRow'));

describe('Movements row at the accessibility text sizes (B61 part 2)', () => {
  it('reads the live font scale and decides with shouldStackRow', () => {
    expect(src).toContain("import { shouldStackRow } from '@/lib/dynamic-type-layout';");
    expect(row).toContain('const { fontScale } = useWindowDimensions();');
    expect(row).toContain('const stacked = shouldStackRow(fontScale);');
  });

  it('puts the change and date under the words when stacked, beside them otherwise', () => {
    expect(row).toMatch(/\{stacked \? figures : null\}/);
    expect(row).toMatch(/\{stacked \? null : figures\}/);
  });
});
