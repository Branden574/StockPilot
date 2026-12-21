import { readFileSync, readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * WIRING PINS for the Done button over the number keyboard on the cycle count box. The screen imports native modules,
 * which vitest leaves out, so these read the source (the method of cycle-count-open-wiring.test.ts).
 *
 * The iOS number pad has no return key. React Native builds its own toolbar with one button for a number pad whose
 * box sets returnKeyType (RCTTextInputComponentView.mm, setDefaultInputAccessoryView). It is set on the box itself,
 * so every row has its own, and a row mounted later gets one too. Nothing is mounted at screen level: a shared
 * InputAccessoryView attaches to only the one box found when it mounts, which does not serve list rows.
 */

const root = path.resolve(__dirname, '../..');
const screen = readFileSync(path.join(root, 'app/cycle-count/[id].tsx'), 'utf8');

const rowComponent = (): string => {
  const start = screen.indexOf('const CountLineRow = React.memo(');
  expect(start).toBeGreaterThan(-1);
  const end = screen.indexOf('\nconst styles = StyleSheet.create(', start);
  expect(end).toBeGreaterThan(start);
  return screen.slice(start, end);
};

const sourcesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name.startsWith('.')) return [];
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourcesUnder(full);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });

describe('the count box carries its own Done button', () => {
  it('sets returnKeyType="done" on the numeric count box', () => {
    const row = rowComponent();
    expect(row).toContain('keyboardType="numeric"');
    expect(row).toContain('returnKeyType="done"');
  });

  it('adds no handler that a tap on Done would run beyond what blurring runs', () => {
    const row = rowComponent();
    expect(row).not.toContain('onSubmitEditing');
    expect(row).not.toContain('onEndEditing');
    expect(row).not.toContain('submitBehavior');
    expect(row).not.toContain('blurOnSubmit');
    expect(row).toContain('onBlur={() => onBlurLine(line.id)}');
  });
});

describe('nothing is mounted at screen level', () => {
  it('no source in the phone app uses InputAccessoryView or inputAccessoryViewID', () => {
    for (const file of [
      ...sourcesUnder(path.join(root, 'app')),
      ...sourcesUnder(path.join(root, 'src')),
    ]) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toContain('InputAccessoryView');
      expect(text, file).not.toContain('inputAccessoryViewID');
    }
  });

  it('the shared bar component is gone', () => {
    expect(screen).not.toContain('number-keyboard-done-bar');
    expect(screen).not.toContain('NumberKeyboardDoneBar');
  });
});

describe('the existing keyboard handling and row memo are untouched', () => {
  it('the row stays memoized and takes no new prop', () => {
    expect(screen).toContain('const CountLineRow = React.memo(function CountLineRow({');
    expect(screen).not.toMatch(/interface CountLineRowProps \{[^}]*(Accessory|Done|returnKey)/);
  });

  it('the clearance still reads the keyboard top from keyboardDidShow', () => {
    expect(screen).toContain("Keyboard.addListener('keyboardDidShow'");
    expect(screen).toContain('keyboardTop.current = e.endCoordinates.screenY;');
    expect(screen).toContain('if (keyboardTop.current !== null) keepFocusedBoxClear();');
  });
});
