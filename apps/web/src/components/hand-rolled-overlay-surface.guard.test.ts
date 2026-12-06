// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A hand-built dropdown that sits over other content must paint a solid
 * surface. `bg-popover` is a 70-74% fill in the glass look, and only the shared
 * popover, menu and select components carry the blur that makes it readable
 * (data-glass hooks), so a plain absolutely positioned `bg-popover` list let
 * the rows underneath show through (bundle component search, 2026-11-30).
 * Use `bg-[hsl(var(--popover))]`, which is opaque in every look.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'ui' ? [] : sources(p);
    return /\.tsx$/u.test(name) && !/\.test\./u.test(name) ? [p] : [];
  });
}

describe('hand-rolled overlay lists are solid', () => {
  it('no absolutely positioned list surface (overflow-hidden) outside components/ui uses bg-popover', () => {
    const hits: string[] = [];
    for (const file of sources(__dirname)) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (
            /\bbg-popover\b/u.test(line) &&
            /\babsolute\b/u.test(line) &&
            /\boverflow-hidden\b/u.test(line)
          ) {
            hits.push(`${file}:${i + 1}`);
          }
        });
    }
    expect(hits).toEqual([]);
  });
});
