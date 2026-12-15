import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { itemsLoadingText } from './items-loading-line';

/**
 * "Loading items: N so far" (the first sync of a workspace of many items):
 * the words, and where they are drawn. The screens need the native runtime to
 * render, so where they are drawn is a source-level pin, as the other screen
 * pins are.
 */

const root = path.resolve(__dirname, '../..');
const src = (rel: string) => readFileSync(path.join(root, rel), 'utf8');

describe('the words', () => {
  it('say how many are stored so far, with the thousands separator', () => {
    expect(itemsLoadingText(1)).toBe('Loading items: 1 so far');
    expect(itemsLoadingText(2000)).toBe('Loading items: 2,000 so far');
    expect(itemsLoadingText(48_250)).toBe('Loading items: 48,250 so far');
  });
});

describe('the component follows the app’s text and accessibility patterns', () => {
  const comp = src('src/components/items-loading-line.tsx');
  it('is a Body (content text, no font-size ceiling) and a polite live region', () => {
    expect(comp).toContain("import { Body } from './ui/text';");
    expect(comp).toContain('accessibilityLiveRegion="polite"');
    expect(comp).not.toMatch(/maxFontSizeMultiplier|numberOfLines/);
  });
  it('draws nothing when no paged full pull is out', () => {
    expect(comp).toContain('if (text === null) return null;');
  });
});

describe('it is drawn under the spinners that wait for the first sync, and only there', () => {
  const admin = ['audit', 'bins', 'charters', 'uom-conversions', 'users', 'vendor-mappings', 'warehouses'];
  it.each(admin)('Admin %s: while the gate waits for the pull', (name) => {
    const f = src(`app/(drawer)/admin/${name}.tsx`);
    expect(f).toContain('loadingNote={waiting ? <ItemsLoadingLine /> : undefined}');
    expect(f).toContain("import { ItemsLoadingLine } from '@/components/items-loading-line';");
  });
  it('Admin: the access check screen', () => {
    expect(src('app/(drawer)/admin/index.tsx')).toContain('loadingNote={<ItemsLoadingLine />}');
  });
  it('Settings > Integrations: the waiting spinner', () => {
    const f = src('app/(drawer)/settings/integrations.tsx');
    expect(f).toMatch(/<ActivityIndicator color=\{c\.ink\} \/>\s*<ItemsLoadingLine \/>/);
  });
  it('Bundles and a bundle: only while the pull asked for here is out', () => {
    expect(src('app/bundles/index.tsx')).toContain(
      '{body.spinner && waitingForPull ? <ItemsLoadingLine /> : null}',
    );
    expect(src('app/bundles/[id].tsx')).toContain(
      '{waitingForPull ? <ItemsLoadingLine /> : null}',
    );
  });
  it('the list screen shows the note under its spinner and nowhere else', () => {
    const f = src('src/components/data-list-screen.tsx');
    expect(f).toContain('{loading ? loadingNote : null}');
  });
});
