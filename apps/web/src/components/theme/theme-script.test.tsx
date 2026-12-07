// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from './theme-provider';
import { THEME_FIRST_PAINT_SCRIPT } from './theme-script';

/**
 * Docket B17 step 2: the light/dark first-paint script is our own text
 * (THEME_FIRST_PAINT_SCRIPT, rendered by app/layout.tsx), so its sha256 can sit
 * in the stricter Content Security Policy (lib/security/csp.ts). next-themes'
 * own copy is still rendered but as `type="text/plain"`: a browser neither
 * runs it nor checks it against the policy. Pinned here:
 *   1. our ThemeProvider renders no script a browser would run;
 *   2. our script does exactly what next-themes' copy (with our provider's
 *      props, read from that text/plain copy) does, for every stored theme and
 *      system setting, so the first paint is the same as before.
 */

function scriptsIn(markup: string): Array<{ attrs: string; text: string }> {
  return [...markup.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu)].map((m) => ({
    attrs: m[1]!,
    text: m[2]!,
  }));
}

const providerMarkup = () =>
  renderToStaticMarkup(
    <ThemeProvider>
      <p>page</p>
    </ThemeProvider>,
  );

/** next-themes' first-paint script for our provider's props (rendered, not run). */
function nextThemesScript(): string {
  const scripts = scriptsIn(providerMarkup());
  expect(scripts).toHaveLength(1);
  return scripts[0]!.text;
}

const html = () => document.documentElement;

function reset() {
  html().className = '';
  html().removeAttribute('style');
  html().removeAttribute('class');
  window.localStorage.clear();
}

/** What a script leaves on <html>. */
function run(script: string): { className: string; colorScheme: string; style: string | null } {
  new Function(script)();
  return {
    className: html().className,
    colorScheme: html().style.colorScheme,
    style: html().getAttribute('style'),
  };
}

function stubSystem(dark: boolean) {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: dark && query === '(prefers-color-scheme: dark)',
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        onchange: null,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  reset();
});

describe('the ThemeProvider renders no script a browser would run', () => {
  it("next-themes' copy is type=text/plain, so it is neither run nor checked by the policy", () => {
    const scripts = scriptsIn(providerMarkup());
    expect(scripts).toHaveLength(1);
    expect(scripts[0]!.attrs).toMatch(/\stype="text\/plain"/u);
    // Still next-themes' script, with our props: what the equivalence below reads.
    expect(scripts[0]!.text).toContain('"class","theme","system"');
  });
});

describe("THEME_FIRST_PAINT_SCRIPT does what next-themes' script does", () => {
  const stored = [null, '', 'light', 'dark', 'system', 'sepia', 'two words'] as const;
  const systems = [false, true] as const;
  const preset = ['', 'light', 'dark', 'light dark other'] as const;

  for (const value of stored) {
    for (const dark of systems) {
      for (const before of preset) {
        it(`stored ${JSON.stringify(value)}, system ${dark ? 'dark' : 'light'}, <html class="${before}">`, () => {
          const results = [nextThemesScript(), THEME_FIRST_PAINT_SCRIPT].map((script) => {
            reset();
            stubSystem(dark);
            if (before) html().className = before;
            if (value !== null) window.localStorage.setItem('theme', value);
            return run(script);
          });
          expect(results[1]).toEqual(results[0]);
        });
      }
    }
  }

  it('sets the class and color-scheme it should (not only "the same as next-themes")', () => {
    stubSystem(true);
    expect(run(THEME_FIRST_PAINT_SCRIPT)).toMatchObject({ className: 'dark', colorScheme: 'dark' });
    reset();
    stubSystem(true);
    window.localStorage.setItem('theme', 'light');
    expect(run(THEME_FIRST_PAINT_SCRIPT)).toMatchObject({
      className: 'light',
      colorScheme: 'light',
    });
  });

  it('blocked storage: both leave <html> alone', () => {
    const results = [nextThemesScript(), THEME_FIRST_PAINT_SCRIPT].map((script) => {
      reset();
      stubSystem(false);
      vi.stubGlobal('localStorage', {
        getItem() {
          throw new Error('blocked');
        },
      });
      const out = run(script);
      vi.unstubAllGlobals();
      return out;
    });
    expect(results[1]).toEqual(results[0]);
    expect(results[1]!.className).toBe('');
  });
});

describe('the provider cannot be given settings the head script does not know (B17 review N2)', () => {
  it('ThemeProvider takes children only', () => {
    // @ts-expect-error forcedTheme is not a prop: the head script could not follow it.
    void (<ThemeProvider forcedTheme="dark">x</ThemeProvider>);
    // @ts-expect-error storageKey is not a prop either.
    void (<ThemeProvider storageKey="other">x</ThemeProvider>);
    expect(nextThemesScript()).toContain(
      '("class","theme","system",null,["light","dark"],null,true,true)',
    );
  });
});
