import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { attr, parseTsx, tagOf, walkJsx, type JsxNode } from './__fixtures__/jsx-touch-audit';

/**
 * POLICY SIGN-OFF ON THE PHONE (security tools part 8): source pins for the
 * two screens, the words' renderer, the prompt and their wiring. Mobile tests
 * are pure node, so the element trees are read with the TypeScript compiler
 * (no regex over markup), as phone-shell-structure.test.ts does.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const RENDERER = 'src/components/policy-text.tsx';
const DETAIL = 'app/policies/[id].tsx';
const LIST = 'app/policies/index.tsx';
const PROMPT = 'src/components/policy-prompt.tsx';
const ROOT_LAYOUT = 'app/_layout.tsx';

const source = (f: string) => readFileSync(path.join(MOBILE_ROOT, f), 'utf8');
/** The code without comments, so a word in a comment never passes or fails a pin. */
const code = (f: string) =>
  source(f)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

function elements(f: string): { sf: ts.SourceFile; els: JsxNode[] } {
  const sf = parseTsx(source(f), f);
  const els: JsxNode[] = [];
  walkJsx(sf, (el) => els.push(el));
  return { sf, els };
}

/** Anything that could make a policy's words open something. */
const LINK_PROPS = [
  'onPress',
  'onLongPress',
  'onPressIn',
  'onPressOut',
  'dataDetectorType',
  'dataDetectorTypes',
  'selectable',
  'href',
  'onLinkPress',
  'source',
  'dangerouslySetInnerHTML',
];
const LINK_WORDS = /\b(Linking|openURL|WebView|react-native-webview|markdown|Markdown|dangerouslySetInnerHTML|innerHTML|Pressable|Touchable\w*)\b/;

describe('the words are text, never a link (RED CHECK R3)', () => {
  // RED CHECK R3 (part 8 phone): text never rendered as a link. Every element
  // of the renderer is a Text or a View (or the Body and Display text
  // primitives), none carries a prop that could open something, no role says
  // "link", and the file names no way to open a URL. Mutation caught: an
  // onPress or a Linking.openURL on a paragraph, dataDetectorType on a Text,
  // a Pressable around a bullet, accessibilityRole="link".
  it('the renderer draws Text and View only, with no prop that could open anything', () => {
    const { sf, els } = elements(RENDERER);
    expect(els.length).toBeGreaterThan(0);
    for (const el of els) {
      const tag = tagOf(el, sf);
      expect(['Text', 'View', 'Body', 'Display'], tag).toContain(tag);
      for (const p of LINK_PROPS) expect(attr(el, p, sf), `${tag} ${p}`).toBeUndefined();
      const role = attr(el, 'accessibilityRole', sf)?.initializer?.getText(sf) ?? '';
      expect(role).not.toMatch(/link/);
      const rolePlain = attr(el, 'role', sf);
      expect(rolePlain).toBeUndefined();
    }
    expect(code(RENDERER)).not.toMatch(LINK_WORDS);
  });

  it('the policy screen draws the body only through core\'s parser and that renderer', () => {
    const src = code(DETAIL);
    expect(src).toContain('policyTextItems(read.policy.body)');
    expect(src).toContain('renderItem={({ item }) => <PolicyTextItemView item={item} />}');
    // policyTextItems is core's parsePolicyText and nothing else.
    const view = code('src/lib/policy-view.ts');
    expect(view).toMatch(/return parsePolicyText\(body\)\.map\(/);
    for (const f of [DETAIL, LIST, PROMPT]) {
      expect(code(f), f).not.toMatch(/\b(Linking|openURL|WebView|react-native-webview|dangerouslySetInnerHTML|markdown)\b/);
    }
    // The body string reaches nothing else on the screen.
    expect(src.match(/\.body\b/g)?.length).toBe(1);
  });

  it('the title is the stored string, drawn as is', () => {
    expect(code(DETAIL)).toMatch(/<Display size=\{26\} accessibilityRole="header"[^>]*>\s*\{p\.title\}\s*<\/Display>/);
    expect(code(LIST)).toMatch(/>\s*\{entry\.title\}\s*</);
  });
});

describe('"I have read and agree" on the policy screen', () => {
  it('the button exists only on the button offer; the send builds its body from the device\'s check', () => {
    const src = code(DETAIL);
    expect(src).toContain('const offer = policyAgreeOffer(p);');
    expect(src).toContain("if (offer.kind === 'cannot_show_all') {");
    // The send is policy-agree.ts sendAgreement (RUN by policy-agree.test.ts): it asks
    // acknowledgeBody (the device's check) and sends nothing without a body.
    expect(src).toContain('sendAgreement({');
    const agree = code('src/lib/policy-agree.ts');
    expect(agree).toMatch(/const body = acknowledgeBody\(d\.policy\);\s*if \(!body\) \{/);
    expect(agree.indexOf('acknowledgeBody(d.policy)')).toBeLessThan(agree.indexOf('d.acknowledge(body)'));
    expect(src).toContain('acknowledgePolicy(p.policyId, read.organizationId, body,');
    // No screen spells the boolean itself: only policy-view.ts and policies-api.ts do.
    for (const f of [DETAIL, LIST, PROMPT]) expect(code(f), f).not.toContain('cannotShowEveryCharacter');
  });

  it('has a confirm step with core\'s words before anything is sent', () => {
    const src = code(DETAIL);
    expect(src).toContain("dispatch({ type: 'open_confirm' });");
    expect(src).toContain('{confirm.title}');
    expect(src).toContain('{confirm.line}');
    expect(src).toContain('{confirm.records}');
    // The first press only opens the confirm step; only the confirm's button sends.
    expect(src.match(/onPress=\{\(\) => void send\(\)\}/g)?.length).toBe(1);
  });
});

describe('the prompt after sign-in', () => {
  const layout = code(ROOT_LAYOUT);

  it('comes after every gate, over the Stack, never in its place', () => {
    const gates = [
      'return <AccountDisabledScreen />;',
      'return <PasskeyOnlyNotice />;',
      'return <MfaChallengeScreen />;',
      'return <BiometricLockScreen />;',
      'return <AuthenticatorSetUpScreen state={setUpHold} />;',
    ];
    const at = layout.indexOf('policyPrompt(segments)');
    expect(at).toBeGreaterThan(-1);
    for (const g of gates) {
      expect(layout.indexOf(g), g).toBeGreaterThan(-1);
      expect(layout.indexOf(g), g).toBeLessThan(at);
    }
    expect(at).toBeGreaterThan(layout.indexOf('</Stack>'));
    expect(layout).toContain(
      '{session && !loading && !mfaRequired && !locked ? policyPrompt(segments) : null}',
    );
    // Not an early return: RootGate never returns the prompt instead of the app
    // (the one `return <PolicyPrompt` is inside the policyPrompt helper).
    expect(layout).not.toMatch(/return policyPrompt\(/);
    expect(layout.match(/return <PolicyPrompt/g)?.length).toBe(1);
    expect(layout.indexOf('return <PolicyPrompt')).toBeLessThan(layout.indexOf('function RootGate()'));
  });

  it('is required off the launch path, not imported at the top', () => {
    expect(layout).not.toMatch(/^import[^;]*policy-prompt/m);
    expect(layout).toContain("require('@/components/policy-prompt')");
  });

  it('only the card takes touches, and it never touches queued work, the sync or a cache', () => {
    const src = code(PROMPT);
    expect(src.match(/pointerEvents="box-none"/g)?.length).toBe(2);
    expect(src).toContain('onPress={hide}');
    for (const f of [PROMPT, 'src/lib/use-policies.ts', 'src/lib/use-policies-menu.ts', 'src/lib/policies-state.ts']) {
      expect(code(f), f).not.toMatch(/from '\.\/(queue|outbox-scope|sync|db|use-sync|cycle-count-sync)'|@\/lib\/(queue|sync|db)'/);
    }
  });

  // Found on the simulator walk (iPad): the prompt sat over the open side
  // menu and its Sign out. The menu's content reports open and closed (and
  // closed when it goes away); the prompt draws nothing while it is open.
  it('steps aside while the side menu is open', () => {
    const drawer = code('src/components/drawer-content.tsx');
    expect(drawer).toMatch(/React\.useEffect\(\(\) => \{\s*noteDrawerOpen\(drawerOpen\);\s*\}, \[drawerOpen\]\);/);
    expect(drawer).toContain('React.useEffect(() => () => noteDrawerOpen(false), []);');
    expect(code(PROMPT)).toContain('policyPromptShownOn(segments)');
    expect(code('src/lib/use-policies.ts')).toMatch(/s\.drawerOpen \|\| promptHidden\(s, userId, orgId\) \? null :/);
  });

  // The root Stack's list is pinned by phone-shell-structure.test.ts (a
  // redesign pin, 25 screens): the two policy routes are not listed and take
  // the Stack's defaults (a card push), as expo-router adds any child route.
  it('the two screens are root routes the Stack adds with its defaults', () => {
    expect(layout).not.toMatch(/<Stack\.Screen name="policies/);
    expect(source(LIST)).toMatch(/export default function PoliciesScreen\(\)/);
    expect(source(DETAIL)).toMatch(/export default function PolicyScreen\(\)/);
  });
});

// S4 of the review: with no workspace the policy screen says so, as the list does
// (no-workspace-screens.test.ts: a screen never spins for good).
describe('the policy screen with no workspace', () => {
  it('says so before it would show the spinner', () => {
    const src = code(DETAIL);
    expect(src).toContain('const noWorkspace = !activeOrgId && !workspaceLoading;');
    expect(src.indexOf(') : noWorkspace ? (')).toBeGreaterThan(-1);
    expect(src.indexOf(') : noWorkspace ? (')).toBeLessThan(src.indexOf(') : result === null ? ('));
  });

  it('uses the not-synced words (waiting a minute will not help), on the screen and the list', () => {
    for (const file of [DETAIL, LIST]) {
      const src = code(file);
      expect(src).toContain("import { NOT_SYNCED_YET } from '@/lib/screen-access';");
      expect(src).toContain('NOT_SYNCED_YET');
    }
    const after = code(DETAIL).slice(code(DETAIL).indexOf(') : noWorkspace ? ('));
    expect(after.slice(0, after.indexOf(') : result === null ? ('))).not.toContain('readFailureWords');
  });
});
