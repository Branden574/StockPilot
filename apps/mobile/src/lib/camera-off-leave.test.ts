import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readSource } from './__fixtures__/jsx-touch-audit';

/**
 * A person whose camera access is off can always leave the screen that
 * wanted the camera.
 *
 * The count scanner opens as a full-screen modal, which has no edge swipe
 * back, and its "Camera access needed" screen drew only the sentence and
 * Open Settings: nothing took the person out. The AI shelf scan draws the
 * same screen over a pushed card, where only the edge swipe leaves. Each
 * screen below must show a Done button that runs the screen's own `leave`
 * (so the clean-up it does still runs), as the Scan to add screen does with
 * router.back().
 *
 * The suite has no React Native renderer, so the source is read as text.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');

function permissionBranch(file: string): string {
  const code = readSource(path.join(MOBILE_ROOT, file));
  const start = code.indexOf('if (!permission.granted) {');
  expect(start, `${file}: the camera-access branch`).toBeGreaterThan(-1);
  const end = code.indexOf('\n  }\n', start);
  return code.slice(start, end);
}

const LEAVING_SCREENS = [
  'app/cycle-count/scan/[id].tsx',
  'app/cycle-count/ai-scan/[id].tsx',
];

describe('the camera-access-off screens have a way back', () => {
  it.each(LEAVING_SCREENS)('%s: a Done button runs the screen\'s own leave', (file) => {
    const branch = permissionBranch(file);
    expect(branch).toMatch(
      /<Button\s+variant="outline"\s+onPress=\{leave\}[^>]*>\s*Done\s*<\/Button>/,
    );
  });

  it.each(LEAVING_SCREENS)('%s: the Done button sits in both the ask and the Settings states', (file) => {
    const branch = permissionBranch(file);
    // Outside the canAskAgain conditional, so it shows whichever CTA does.
    const afterCta = branch.slice(branch.lastIndexOf('Open Settings'));
    expect(afterCta).toMatch(/onPress=\{leave\}/);
  });

  it('Scan to add keeps its Done button', () => {
    const branch = permissionBranch('app/order/new/scan.tsx');
    expect(branch).toMatch(/onPress=\{\(\) => router\.back\(\)\}>\s*Done\s*<\/Button>/);
  });

  it.each(LEAVING_SCREENS)('%s: the leave function is the back-or-Cycle-counts one', (file) => {
    const code = readSource(path.join(MOBILE_ROOT, file));
    expect(code).toMatch(
      /function leave\(\) \{\s*if \(router\.canGoBack\(\)\) router\.back\(\);\s*else router\.replace\('\/cycle-counts'\);\s*\}/,
    );
  });

  it.each(LEAVING_SCREENS)('%s: the camera-access content scrolls when taller than the screen and stays centred when not', (file) => {
    const branch = permissionBranch(file);
    const open = branch.indexOf('<ScrollView');
    const close = branch.indexOf('</ScrollView>');
    expect(open, 'a ScrollView holds the content').toBeGreaterThan(-1);
    expect(branch.indexOf('Camera access needed')).toBeGreaterThan(open);
    expect(branch.indexOf('>\n            Done')).toBeGreaterThan(open);
    expect(branch.indexOf('>\n            Done')).toBeLessThan(close);
    expect(branch).toMatch(/contentContainerStyle=\{styles\.permScroll\}/);
    const code = readSource(path.join(MOBILE_ROOT, file));
    expect(code).toMatch(
      /permScroll: \{\s*flexGrow: 1,\s*justifyContent: 'center',\s*alignItems: 'center',\s*padding: space\.xl,\s*\},/,
    );
  });

  it('the count scanner\'s camera-granted screen is not inside a scroll view', () => {
    const code = readSource(path.join(MOBILE_ROOT, 'app/cycle-count/scan/[id].tsx'));
    const granted = code.slice(code.indexOf('const total = lines.length;'));
    expect(granted.slice(0, granted.indexOf('<KeyboardAvoidingView'))).not.toContain('<ScrollView');
    expect(granted).toContain('<KeyboardAvoidingView');
  });
});
