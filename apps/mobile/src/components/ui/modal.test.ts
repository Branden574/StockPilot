import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * B152 (2): a sheet that opens by itself at launch (the app tour's "New here?
 * Take a quick tour", What's New, any other) was presented over the cold-launch
 * animation, its dimming backdrop darkening it (the 11-14 cold-launch
 * recording, signed in: the tour sheet 150 to 200 ms after the animation
 * started). A React Native Modal is a native view presented above the root
 * view, so the splash, which is a view in the root, cannot cover it.
 *
 * Every Modal in the app is the shared one (update-prompt-wiring.test.ts pins
 * that), so it is held there: while the splash is on screen a sheet asked to
 * be visible is not presented, and it is presented the moment the splash has
 * gone. Its own state is untouched, and the phone update pop-up still waits
 * for it as before.
 */

const gate = { splashActive: false, splashOnScreen: false };
const holds: [boolean, string][] = [];

vi.mock('react-native', () => ({ Modal: 'NativeModal' }));
vi.mock('@/lib/update-prompt-holds', () => ({
  useHoldUpdatePrompt: (visible: boolean, kind: string) => {
    holds.push([visible, kind]);
  },
}));
vi.mock('@/lib/cold-launch-gate', () => ({ useColdLaunchGate: () => gate }));

const { Modal } = await import('./modal');

type Rendered = { type: unknown; props: Record<string, unknown> };
const render = (props: Record<string, unknown>) =>
  (Modal as unknown as (p: Record<string, unknown>) => Rendered)(props);

beforeEach(() => {
  gate.splashActive = false;
  gate.splashOnScreen = false;
  holds.length = 0;
});

describe('the shared Modal waits for the cold-launch splash', () => {
  it('a sheet asked to be visible is not presented while the splash is on screen', () => {
    gate.splashActive = true;
    gate.splashOnScreen = true;
    const el = render({ visible: true, transparent: true });
    expect(el.type).toBe('NativeModal');
    expect(el.props.visible).toBe(false);
    expect(el.props.transparent).toBe(true);
  });

  it('nor during the splash dissolve, after its hand-off', () => {
    gate.splashActive = false;
    gate.splashOnScreen = true;
    expect(render({ visible: true }).props.visible).toBe(false);
  });

  it('it is presented once the splash has gone, and on a warm start (no splash)', () => {
    expect(render({ visible: true }).props.visible).toBe(true);
  });

  it("an omitted visible is React Native's default, visible: held, then shown", () => {
    gate.splashOnScreen = true;
    expect(render({}).props.visible).toBe(false);
    gate.splashOnScreen = false;
    expect(render({}).props.visible).toBe(true);
  });

  it('a closed sheet stays closed', () => {
    expect(render({ visible: false }).props.visible).toBe(false);
    gate.splashOnScreen = true;
    expect(render({ visible: false }).props.visible).toBe(false);
  });

  it('the phone update pop-up waits for what was asked, as before', () => {
    gate.splashOnScreen = true;
    render({ visible: true });
    render({});
    render({ visible: false });
    expect(holds).toEqual([
      [true, 'sheet'],
      [true, 'sheet'],
      [false, 'sheet'],
    ]);
  });
});

describe('the root tells the gate how long the splash is on screen', () => {
  const MOBILE_ROOT = path.resolve(__dirname, '../../..');
  const flat = (rel: string) =>
    readFileSync(path.join(MOBILE_ROOT, rel), 'utf8')
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\s+/g, ' ');

  it('from the first frame to the end of the dissolve (splashVisible), around RootGate', () => {
    const layout = flat('app/_layout.tsx');
    expect(layout).toContain(
      '<ColdLaunchGateProvider splashActive={splashActive} splashOnScreen={splashVisible}>',
    );
    expect(layout).toContain('onDone={() => setSplashVisible(false)}');
  });

  it('with no provider (a warm start) nothing is held', () => {
    const gateSrc = flat('src/lib/cold-launch-gate.tsx');
    expect(gateSrc).toContain(
      'React.createContext<ColdLaunchGate>({ splashActive: false, splashOnScreen: false, })',
    );
  });
});
