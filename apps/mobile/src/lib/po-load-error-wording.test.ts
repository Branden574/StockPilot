import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * THE PO SCREEN'S LOAD ERROR TELLS THE PERSON WHAT THEY CAN DO (this sitting).
 *
 * When the order or its lines could not be read, the screen shows the error
 * in a plain centered view with a "Try again" button under it
 * (app/po/[id].tsx). That view is not a scroll view and has no pull gesture,
 * yet the sentence said "pull to retry". The only way to retry there is the
 * button, so that is what the sentence says. Source-level, as the other PO
 * screen pins are: the screen needs the native runtime to render.
 */

const src = readFileSync(path.resolve(__dirname, '../../app/po/[id].tsx'), 'utf8');
const flat = (s: string) => s.replace(/\s+/g, ' ');

describe('the PO screen load error', () => {
  const start = src.indexOf('if (poErr || linesErr) {');
  const sentence = src.slice(start, src.indexOf('return;', start));

  it('finds the error branch', () => {
    expect(start).toBeGreaterThan(-1);
  });

  it('no longer asks for a pull on a screen that has none', () => {
    expect(sentence).not.toMatch(/pull/i);
    expect(src).not.toMatch(/pull to retry/i);
  });

  it('names the button that is there', () => {
    expect(sentence).toContain('the server may still be catching up — tap Try again.');
  });

  it('that button is under the sentence, runs the load again, and no pull gesture exists on the screen', () => {
    const shown = flat(src.slice(src.indexOf(') : loadError ? ('), src.indexOf(') : !header ? (')));
    expect(shown).toContain('<Text style={styles.errorBody}>{loadError}</Text>');
    expect(shown).toMatch(/<Button[^>]*onPress=\{\(\) => \{ setLoading\(true\); setLoadError\(null\); void load\(\); \}\}[^>]*> Try again <\/Button>/);
    expect(src).not.toMatch(/RefreshControl|onRefresh|refreshControl/);
  });
});
