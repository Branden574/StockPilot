// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * N97 (walk T11 F1 and F3) and N98 (F5).
 *
 * F1: the What's New notice is a fixed layer, so it printed over the packing
 * slip. The packing slip's own print rule makes every `body > div > div` a
 * plain white block with `display: block !important`, which beats an ordinary
 * `print:hidden`; the hide has to be `!important` too.
 *
 * F5 (root cause): the order print page's `body > div > div` rule forces every
 * shell layer to `display: block` and paints it white, which un-hides the shell's
 * mobile edge-swipe strip (a 22 px fixed, transparent, md:hidden layer) at any
 * page width. It covered the left 22 px of the slip, not clipped by the page.
 */

const WEB_ROOT = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(WEB_ROOT, p), 'utf8');
const CENTER = read('src/components/updates/update-center.tsx');
const CARD = read('src/components/updates/update-card.tsx');
const EDGE = read('src/components/dashboard/edge-swipe-opener.tsx');
const GLOBALS = read('src/app/globals.css');
const SHELL = read('src/components/dashboard/dashboard-shell.tsx');
const SLIP = read('src/app/(dashboard)/dashboard/orders/[id]/print/page.tsx');
const LABELS = read('src/components/inventory/label-sheet.tsx');
const NAV = read('src/components/dashboard/nav-progress-bar.tsx');

describe('floating chrome never prints', () => {
  it("the What's New notice wrapper is hidden in print, with !important", () => {
    const at = CENTER.indexOf('pointer-events-none fixed');
    expect(at).toBeGreaterThan(0);
    expect(CENTER.slice(at, CENTER.indexOf('"', at))).toContain('print:!hidden');
  });

  it('the shell edge-swipe strip is hidden in print, with !important', () => {
    expect(EDGE).toMatch(/className="[^"]*print:!hidden/);
  });

  it('the toast stack does not print', () => {
    const at = GLOBALS.indexOf('@media print');
    expect(at).toBeGreaterThanOrEqual(0);
    const block = GLOBALS.slice(at, GLOBALS.indexOf('\n}\n', at));
    expect(block).toContain('[data-sonner-toaster]');
    expect(block).toContain('display: none !important');
  });
});

describe("the What's New notice fits a small window (WCAG 1.4.10)", () => {
  it('the card never grows past the window and scrolls inside itself', () => {
    expect(CARD).toContain('max-h-[calc(100dvh-2rem)]');
    expect(CARD).toContain('overflow-y-auto');
  });

  it('at short heights the explanation is visually hidden (kept for screen readers) and the date line is dropped', () => {
    expect(CARD).toContain('[@media(max-height:480px)]:sr-only');
    expect(CARD).toContain('[@media(max-height:480px)]:hidden');
  });
});

describe('a printed page is not cut to one page (N103)', () => {
  // The dashboard shell locks the body with an INLINE `position: fixed; inset: 0` while it is mounted (dashboard-shell.tsx). A fixed
  // box is one viewport high and repeats on every page, so everything past the first page of paper was cut off: a label sheet of
  // 96 labels printed 8, a 60-line packing slip 12 lines. Only the print rule of the page itself can undo an inline style, and it
  // needs !important.
  const printBlock = (css: string) => {
    const at = css.indexOf('@media print');
    expect(at).toBeGreaterThanOrEqual(0);
    return css.slice(at);
  };

  it('the shell really sets the lock inline, so a print rule must beat it with !important', () => {
    expect(SHELL).toContain("body.style.position = 'fixed'");
  });

  it('the label sheet frees the body in print', () => {
    expect(printBlock(LABELS)).toMatch(/html,\s*body \{[^}]*position: static !important/);
  });

  it('a label is never split across two pages', () => {
    expect(printBlock(LABELS)).toMatch(/\.label-cell \{[^}]*break-inside: avoid/);
  });

  it('the label sheet takes the screen-reader-only text out of the printed layout', () => {
    // With the body static, an absolutely positioned box with no positioned ancestor is placed against the page. The
    // dashboard's loading status line (`<p role="status" class="sr-only">`, pending-route-skeleton.tsx) is one: it sits
    // at the sidebar's width (about 228 px), past the right edge of a 50 mm roll, and Chrome shrank the whole label to fit.
    expect(printBlock(LABELS)).toMatch(/body \.sr-only \{[^}]*display: none !important/);
  });

  it('the label sheet takes the sidebar and the top bar out of the printed layout', () => {
    // The top bar's unread badge (`span.absolute`) was a second box past the edge of a tall roll (50 x 80 mm), and the same
    // shrink-to-fit made the label two thirds size. The order print page already does this (`aside, header`).
    expect(printBlock(LABELS)).toMatch(/aside,\s*header \{[^}]*display: none !important/);
  });

  it('the order print page frees the body in print', () => {
    expect(printBlock(SLIP)).toMatch(/html, body \{[^}]*position: static !important/);
  });

  it('the notice keeps no blank space at the end of the printed page', () => {
    expect(printBlock(GLOBALS)).toMatch(
      /html\[data-sp-update-card\] #main-content \{[^}]*padding-bottom: 0 !important/,
    );
  });

  it('the navigation progress bar never prints', () => {
    expect(NAV).toContain('print:!hidden');
  });
});

describe('a focused control is scrolled clear of the notice (N130, WCAG 2.4.11)', () => {
  const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (css: string, selector: string) => {
    const at = css.indexOf(`${selector} {`);
    expect(at, `${selector} rule`).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at));
  };
  const SELECTOR = 'html[data-sp-update-card] #main-content';
  const css = noComments(GLOBALS);

  it('the scroller keeps the room the page keeps, and the scroll padding sits on the Tab-focus rule only', () => {
    const body = rule(css, SELECTOR);
    expect(body).toContain('padding-bottom: var(--sp-update-card-offset, 0px);');
    expect(body).not.toContain('scroll-padding');
    const tab = rule(css, `${'html[data-sp-update-card]'}[data-sp-tab-focus] #main-content`);
    expect(tab).toContain(
      'scroll-padding-bottom: calc(var(--sp-update-card-offset, 0px) + 1.5rem);',
    );
  });

  it('only while the notice is up: the padding is never set on the bare scroller', () => {
    const bare = css.match(/(^|\n)#main-content[^{}]*\{[^}]*\}/g) ?? [];
    expect(bare.join('')).not.toMatch(/scroll-padding/);
    expect(SHELL).not.toMatch(/scroll-p[tbxy]?-|scroll-padding|scrollPadding/);
  });

  it('the attribute and the offset are written together, and cleared together', () => {
    const sets = CENTER.match(/root\.setAttribute\('data-sp-update-card'/g) ?? [];
    const clears = CENTER.match(/root\.removeAttribute\('data-sp-update-card'/g) ?? [];
    expect(sets).toHaveLength(1);
    expect(clears).toHaveLength(2);
  });

  it('the Tab-focus attribute is set on Tab, cleared on any other key, on pointer down and on cleanup', () => {
    expect(CENTER).toMatch(
      /if \(e\.key === 'Tab'\) root\.setAttribute\('data-sp-tab-focus', ''\);\s*else root\.removeAttribute\('data-sp-tab-focus'\);/,
    );
    expect(CENTER).toMatch(/onPointerDown = \(\) => root\.removeAttribute\('data-sp-tab-focus'\)/);
    expect(CENTER).toContain("document.addEventListener('keydown', onKeyDown, true)");
    expect(CENTER).toContain("document.addEventListener('pointerdown', onPointerDown, true)");
    expect(CENTER).toContain("document.removeEventListener('keydown', onKeyDown, true)");
    expect(CENTER).toContain("document.removeEventListener('pointerdown', onPointerDown, true)");
    expect(CENTER.match(/removeAttribute\('data-sp-tab-focus'\)/g)?.length).toBeGreaterThanOrEqual(
      4,
    );
  });

  it('it costs no :has() on the scroller, and the print block does not carry it', () => {
    expect(css).not.toMatch(/#main-content[^{}]*:has\(/);
    expect(printBlock(GLOBALS)).not.toMatch(/scroll-padding/);
  });
});

function printBlock(css: string): string {
  const at = css.indexOf('@media print');
  expect(at).toBeGreaterThanOrEqual(0);
  return css.slice(at);
}
