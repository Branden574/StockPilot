// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { cssRules, normaliseQuotes } from './glass-css';

/**
 * Walk 2026-12-08 (re-walk notes). In Liquid Glass:
 *  - the first-visit "new look" notice (a sonner toast with two buttons) wrapped
 *    its sentence into about seven very short lines, because both buttons hold
 *    their width in the same row and left the text about 40 px. A toast with
 *    both a cancel and an action button now lets its text take a full line and
 *    puts the buttons on the next one.
 *  - the keyboard ring on a photo's open button (components/inventory/
 *    image-uploader.tsx) was the accent green with no light edge, so it
 *    vanished on a green photo. It is now two bands, ink and chrome, which
 *    one of the two always contrasts with, in both themes.
 * CSS values are read from globals.glass.css; the browser walk checks the look.
 */
const rules = cssRules('globals.glass.css');
/** The selector on one line, quotes single, no space inside parentheses. */
const flat = (s: string) =>
  normaliseQuotes(s).replace(/\s+/gu, ' ').replace(/\( /gu, '(').replace(/ \)/gu, ')');
const find = (needle: RegExp) => rules.filter((r) => r.selectors.some((s) => needle.test(flat(s))));

const TWO_BUTTON_TOAST = /li\[data-sonner-toast\].*:has\(\[data-cancel\]\)/u;

describe('Liquid Glass first-visit notice layout', () => {
  it('a toast with a cancel and an action button wraps its buttons onto their own line', () => {
    const toast = find(
      /\[data-styled='true'\]:has\(\[data-cancel\]\):has\(\[data-button\]:not\(\[data-cancel\]\)\)$/u,
    );
    expect(toast.length).toBeGreaterThan(0);
    expect(toast.some((r) => r.decls['flex-wrap'] === 'wrap')).toBe(true);
  });

  it('the text of that toast takes the full first line', () => {
    const content = find(/\[data-content\]$/u).filter((r) =>
      r.selectors.some((s) =>
        TWO_BUTTON_TOAST.test(
          normaliseQuotes(s).replace(/\s+/gu, ' ').replace(/\( /gu, '(').replace(/ \)/gu, ')'),
        ),
      ),
    );
    expect(content.length).toBeGreaterThan(0);
    expect(content.some((r) => /^1 1 100%$/u.test(r.decls['flex'] ?? ''))).toBe(true);
  });

  it('only the cancel button keeps the auto left margin, so the pair sits together at the right', () => {
    // Sonner gives every toast button margin-left: auto, which would split the
    // free space between the two. The cancel button keeps it (pushing the pair
    // to the right); the action button sits right against it.
    const cancel = find(
      /\[data-styled='true'\]:has\(\[data-cancel\]\):has\(\[data-button\]:not\(\[data-cancel\]\)\) \[data-cancel\]$/u,
    );
    const action = find(
      /\[data-styled='true'\]:has\(\[data-cancel\]\):has\(\[data-button\]:not\(\[data-cancel\]\)\) \[data-button\]:not\(\[data-cancel\]\)$/u,
    );
    expect(cancel.some((r) => r.decls['margin-left'] === 'auto')).toBe(true);
    expect(action.length).toBeGreaterThan(0);
    expect(action.some((r) => /^0(px)?$/u.test(r.decls['margin-left'] ?? ''))).toBe(true);
  });
});

describe('Liquid Glass photo focus ring', () => {
  const ring = find(/button\.group\\\/open:focus-visible > span\[aria-hidden='true'\]$/u);

  it('draws a two-band ring from the existing ink and chrome tokens', () => {
    expect(ring.length).toBeGreaterThan(0);
    const shadow = ring.map((r) => r.decls['box-shadow'] ?? '').join(' ');
    expect(shadow).toContain('var(--lg-ink)');
    expect(shadow).toContain('var(--lg-chrome)');
    expect(shadow).not.toContain('--lg-focus');
    expect(shadow).not.toMatch(/#|rgb|hsl/u);
  });
});
