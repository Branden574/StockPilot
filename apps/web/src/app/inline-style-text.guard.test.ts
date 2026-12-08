import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * React and the server renderer escape tag-like text inside an inline
 * <style> element (for example "<style" becomes "<\73 tyle"), so the
 * server text and the client text differ and the page logs "Hydration
 * failed". Keep tag-like text out of inline style strings and out of CSS
 * comments inside them.
 */
const SRC = join(__dirname, '..');
const BAD = /<\/?\s*(style|script)\b|<!--|-->/i;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'node_modules') continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

/** Inline style strings: JSX <style>{`...`}</style> bodies and the
 *  CSS/STYLE template constants that feed a <style> element. */
export function inlineStyleBodies(source: string): string[] {
  const bodies: string[] = [];
  for (const m of source.matchAll(/<style\b[^>]*>\{`([\s\S]*?)`\}<\/style>/g)) {
    bodies.push(m[1] ?? '');
  }
  for (const m of source.matchAll(/\bconst\s+\w*(?:CSS|STYLE)\w*\s*=\s*`([\s\S]*?)`/g)) {
    bodies.push(m[1] ?? '');
  }
  return bodies;
}

describe('inline <style> strings hold no tag-like text', () => {
  it('detects the pattern that broke the order print page', () => {
    const bad = '<style>{`/* hit <script> / <style> tags */ a{}`}</style>';
    expect(inlineStyleBodies(bad).some((b) => BAD.test(b))).toBe(true);
  });

  it('finds no <style, </style, <script, </script or <!-- in any inline style string', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const text = readFileSync(file, 'utf8');
      if (!/<style|(?:CSS|STYLE)\w*\s*=\s*`/.test(text)) continue;
      for (const body of inlineStyleBodies(text)) {
        const hit = body.match(BAD);
        if (hit) offenders.push(`${relative(SRC, file)}: ${hit[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
