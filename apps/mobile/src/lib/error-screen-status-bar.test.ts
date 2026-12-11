import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * N117: the "Something went wrong" screen is always drawn on the dark palette,
 * but the root StatusBar follows the theme, so in the light theme the clock,
 * signal and battery were dark on that black screen. The screen now sets its
 * own light status bar, which holds in either theme and either look.
 */
const root = path.resolve(__dirname, '../..');
const boundary = readFileSync(path.join(root, 'src/components/error-boundary.tsx'), 'utf8');
const layout = readFileSync(path.join(root, 'app/_layout.tsx'), 'utf8');

describe('error screen status bar', () => {
  it('the root status bar follows the theme (the cause: dark in the light theme)', () => {
    expect(layout).toContain("mode === 'dark' ? 'light' : 'dark'");
  });

  it('the fallback draws a light status bar of its own, inside the fallback only', () => {
    const fallback = boundary.slice(boundary.indexOf('if (this.state.error) {'));
    expect(fallback).toContain('<StatusBar style="light" />');
    // Not in the healthy path, so the theme's bar is untouched everywhere else.
    expect(fallback.indexOf('<StatusBar')).toBeLessThan(
      fallback.indexOf('return this.props.children'),
    );
    expect(boundary.match(/<StatusBar/g)).toHaveLength(1);
  });

  it('the screen stays on a fixed dark palette, in both themes', () => {
    expect(boundary).toContain("const SCREEN = palette('dark');");
  });
});
