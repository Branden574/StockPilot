import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Serials card: the new count goes up to the item page outside any state
 * updater. Calling the parent's setter inside a `setTotal(updater)` makes React
 * log "Cannot update a component while rendering a different component".
 * The screens are not rendered under vitest, so this is a source-level pin.
 */
const src = readFileSync(path.resolve(__dirname, '../../app/item/[id].tsx'), 'utf8');

function removeRowBody(): string {
  const start = src.indexOf('function removeRow(id: string) {');
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf('\n  }\n', start);
  return src.slice(start, end);
}

describe('SerialsCard removeRow passes the count up outside the updater', () => {
  it('does not call onCountChange inside a setTotal updater', () => {
    const body = removeRowBody();
    expect(body).not.toMatch(/setTotal\(\s*\(/);
    expect(body).toContain('onCountChange(nextTotal)');
  });

  it('reads the latest total from a ref and sets state and parent in sequence', () => {
    const body = removeRowBody();
    expect(body).toMatch(/const nextTotal = Math\.max\(0, totalRef\.current - 1\);/);
    expect(body).toMatch(/setTotal\(nextTotal\);\s*onCountChange\(nextTotal\);/);
    expect(src).toMatch(/const totalRef = React\.useRef\(total\);/);
  });
});
