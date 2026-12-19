import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * WIRING PINS (realtime ruling 2a): the Notifications screen reads once per
 * burst of realtime events. Source-level, as the other screen pins: app/ is
 * outside the vitest include. The timing itself is proven in burst-reader.test.ts.
 */
const screen = readFileSync(
  path.resolve(__dirname, '../../app/(drawer)/notifications.tsx'),
  'utf8',
);

describe('notifications.tsx realtime reads', () => {
  it('the realtime handler asks the burst reader, not load() directly', () => {
    const at = screen.indexOf("table: 'notifications'");
    expect(at).toBeGreaterThan(-1);
    const handler = screen.slice(at, screen.indexOf('.subscribe()', at));
    expect(handler).toMatch(/burst\.request\(\)/);
    expect(handler).not.toMatch(/load\(\)/);
  });

  it('unmounting cancels the pending read', () => {
    expect(screen).toMatch(/burst\.cancel\(\)/);
  });

  it('pull to refresh reads at once through the reader', () => {
    const at = screen.indexOf('async function refresh()');
    expect(at).toBeGreaterThan(-1);
    expect(screen.slice(at, at + 300)).toMatch(/\.now\(\)/);
  });

  it('reads only while the screen is the focused one: the focus signal feeds the reader', () => {
    expect(screen).toMatch(/useIsFocused/);
    expect(screen).toMatch(/burst\.setActive\(/);
    expect(screen).toMatch(/\.setActive\(focused\)/);
  });

  it('the unread badge does not depend on this screen: Home counts it itself and again on its own focus', () => {
    const home = readFileSync(path.resolve(__dirname, '../../app/(drawer)/(tabs)/index.tsx'), 'utf8');
    expect(home).toMatch(/\.from\('notifications'\)\s*\.select\('id', \{ count: 'exact', head: true \}\)/);
    expect(home).toMatch(/useFocusEffect\(\s*React\.useCallback\(\(\) => \{\s*void refreshUnread\(\);/);
    expect(screen).not.toMatch(/setUnread/);
  });
});
