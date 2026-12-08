import { describe, expect, it } from 'vitest';

import { parseTsx, readSource, tagOf, walkJsx } from './__fixtures__/jsx-touch-audit';

/**
 * THE SIDE MENU SCROLLS AS ONE LIST AT THE ACCESSIBILITY TEXT SIZES (B115).
 *
 * At the largest sizes the fixed header (brand and workspace chip) and the
 * fixed account footer took the whole height, and the entries' scroll between
 * them had none, so no entry could be reached. From the first accessibility
 * size up the whole menu is one scroll; below it the header and the account
 * stay where they were. The phone suite has no renderer, so these read the
 * source.
 */
const file = 'src/components/drawer-content.tsx';
const source = readSource(`${__dirname}/../../${file}`);
const flat = source.replace(/\s+/g, ' ');

describe('the side menu at the accessibility text sizes', () => {
  it('decides from the live text size with the shared threshold', () => {
    expect(source).toContain(
      "import { fontScaleKey, scrollsPinnedChrome } from '@/lib/dynamic-type-layout';",
    );
    expect(source).toContain('const { fontScale } = useWindowDimensions();');
    expect(source).toContain('const chromeScrolls = scrollsPinnedChrome(fontScale);');
  });

  it('puts the brand, the entries and the account in one ScrollView when it applies', () => {
    expect(flat).toMatch(
      /\{chromeScrolls \? \( <ScrollView[^>]*> <View style=\{\{ paddingHorizontal: 16 \}\}>\{brand\}<\/View> <View style=\{styles\.entries\}>\{entries\}<\/View> \{account\} <\/ScrollView> \) : \( <> <SafeAreaView edges=\{\['top'\]\} style=\{\{ paddingHorizontal: 16, paddingTop: 8 \}\}> \{brand\} <\/SafeAreaView> <ScrollView contentContainerStyle=\{styles\.entries\} showsVerticalScrollIndicator=\{false\}> \{entries\} <\/ScrollView> \{account\} <\/> \)\}/,
    );
  });

  it('draws each part once, in whichever layout applies', () => {
    for (const part of ['brand', 'entries', 'account']) {
      expect(source.match(new RegExp(`const ${part} = `, 'g'))).toHaveLength(1);
    }
  });

  it('has two scrollers only: one per layout', () => {
    const sf = parseTsx(source, file);
    let scrollers = 0;
    walkJsx(sf, (el) => {
      if (tagOf(el, sf) === 'ScrollView') scrollers += 1;
    });
    expect(scrollers).toBe(2);
  });

  it('keeps Sign out at the buttons ceiling so it stays button-sized', () => {
    expect(flat).toContain('maxFontSizeMultiplier={capTo(14, TYPE_CEILING.control)}');
    expect(flat).toMatch(
      /<Body size=\{14\} maxFontSizeMultiplier=\{capTo\(14, TYPE_CEILING\.control\)\} color=\{c\.critText\}[^>]*> Sign out <\/Body>/,
    );
  });

  it('leaves the workspace sheet outside both layouts, mounted once', () => {
    expect(source.match(/<WorkspaceSwitcherSheet/g)).toHaveLength(1);
  });
});
