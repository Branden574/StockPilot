import * as path from 'node:path';
import * as vm from 'node:vm';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { countFromText } from '@stockpilot/core';

import { AA_TEXT, AA_UI, contrast } from '../components/ui/__fixtures__/contrast';
import { buttonTone, meterColor, meterTrack, pillTone } from '../components/ui/tones';
import {
  TOUCHABLE_TAG,
  attrText,
  parseTsx,
  readSource,
  tagOf,
  walkJsx,
  type JsxNode,
} from './__fixtures__/jsx-touch-audit';
import { printClassic } from './__fixtures__/classic-projection';
import { notACountMessage, reviewNotACountMessage } from './count-box-words';
import { palette, type Palette } from './theme';

/**
 * THE PHONE'S CYCLE-COUNT SCREENS, READ AS SOURCE (redesign package P5.9a).
 *
 * The Counts tab, the count picker (cycle-count/new), the count screen
 * (cycle-count/[id]) with its Release and Reassign sheets, and the AI shelf
 * scan took the redesign look on the per-mode palette: the count screen, the
 * AI scan and the two sheets came off the light-only legacy `theme` alias,
 * the AI scan's camera bars took the count scanner's always-dark recipe, and
 * the picker rows draw the shared CheckboxMark. The look is what moved. These
 * pin what had to survive it: every word, spoken name, role and state, the
 * gates, the offline rules (count capture works offline, Post is blocked
 * while this count has unsynced edits), the Release and Reassign reasons,
 * the AI review, and the shared count selection; and the four fixes made on
 * the way (the keyboard over the count boxes and the Notes box, the Post
 * button over the home indicator, the unnamed count boxes, the unnamed X
 * buttons on the picker).
 *
 * The mobile suite has no React Native renderer, so the files are read with
 * the TypeScript parser, as scanner-structure.test.ts and
 * header-chip-a11y.test.ts read theirs, and every colour pair the screens
 * draw is measured with the palette it comes from, in both modes.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');

const COUNTS_TAB = 'app/(drawer)/(tabs)/cycle-counts.tsx';
const PICKER = 'app/cycle-count/new.tsx';
const COUNT = 'app/cycle-count/[id].tsx';
const AI_SCAN = 'app/cycle-count/ai-scan/[id].tsx';
const RELEASE = 'src/components/cycle-count-release-sheet.tsx';
const REASSIGN = 'src/components/cycle-count-reassign-sheet.tsx';
/** P3.8's count scanner: read only, as the camera recipe the AI scan matches. */
const COUNT_SCANNER = 'app/cycle-count/scan/[id].tsx';

const FILES = [COUNTS_TAB, PICKER, COUNT, AI_SCAN, RELEASE, REASSIGN];

const LIGHT = palette('light');
const DARK = palette('dark');
const MODES: [string, Palette][] = [
  ['light', LIGHT],
  ['dark', DARK],
];

function sourceOf(file: string): string {
  return readSource(path.join(MOBILE_ROOT, file));
}

function treeOf(file: string): ts.SourceFile {
  return parseTsx(sourceOf(file), file);
}

/** Code with comments stripped and every whitespace run one space. */
function flatCode(src: string): string {
  return codeOnly(src).replace(/\s+/g, ' ');
}

/** Source with comments stripped, so a comment can never satisfy a pin. */
function codeOnly(src: string): string {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** The body of `function name(...)` (or `async function`), comments dropped. */
function functionBody(file: string, name: string): string {
  const sf = treeOf(file);
  let body: string | null = null;
  const visit = (n: ts.Node) => {
    if (ts.isFunctionDeclaration(n) && n.name?.text === name && n.body) body = n.body.getText(sf);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  expect(body, `function ${name} not found in ${file}`).not.toBeNull();
  return codeOnly(body!);
}

/** Every element of a file that matches. */
/**
 * The file as Classic runs it: every Liquid Glass branch folded away
 * (classic-projection.ts). A pin on Classic's exact shape reads this, so a
 * glass entry beside a Classic value cannot hide or break it.
 */
function classicTreeOf(file: string): ts.SourceFile {
  return parseTsx(printClassic(sourceOf(file), file), file);
}

function classicElements(file: string, match: (el: JsxNode, sf: ts.SourceFile) => boolean) {
  const sf = classicTreeOf(file);
  const els: JsxNode[] = [];
  walkJsx(sf, (el) => {
    if (match(el, sf)) els.push(el);
  });
  return { sf, els };
}

function elements(file: string, match: (el: JsxNode, sf: ts.SourceFile) => boolean) {
  const sf = treeOf(file);
  const els: JsxNode[] = [];
  walkJsx(sf, (el) => {
    if (match(el, sf)) els.push(el);
  });
  return { sf, els };
}

/** The words an element shows: its JSX text, children joined. */
function textOf(el: JsxNode, sf: ts.SourceFile): string {
  const parts: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n)) parts.push(n.getText(sf).replace(/\s+/g, ' ').trim());
    ts.forEachChild(n, visit);
  };
  visit(el);
  return parts.filter(Boolean).join(' ');
}

/** The touchables of a file whose words are exactly `words`. */
function touchablesSaying(file: string, words: string) {
  const { sf, els } = elements(file, (el, s) => TOUCHABLE_TAG.test(tagOf(el, s)));
  return { sf, els: els.filter((el) => textOf(el, sf) === words) };
}

/**
 * Everything a person can read or hear in a file: JSX text and every string
 * and template literal (comments are not literals, so they never count).
 */
function wordsOf(file: string): string[] {
  const sf = treeOf(file);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n)) {
      const t = n.getText(sf).replace(/\s+/g, ' ').trim();
      if (t) out.push(t);
    } else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      out.push(n.text);
    } else if (ts.isTemplateExpression(n)) {
      out.push(n.head.text, ...n.templateSpans.map((s) => s.literal.text));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The body of one `name: { ... }` entry of a file's StyleSheet. */
function styleBlock(file: string, name: string): string {
  const block = new RegExp(`\\n {2}${name}: \\{([^}]*)\\}`).exec(sourceOf(file))?.[1];
  expect(block, `${file} has no style ${name}`).toBeDefined();
  return block!;
}

/** Named imports a file takes from a module. */
function importsFrom(file: string, module: string): string[] {
  const sf = treeOf(file);
  const names: string[] = [];
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    if (st.moduleSpecifier.text !== module) continue;
    const b = st.importClause?.namedBindings;
    if (b && ts.isNamedImports(b))
      for (const el of b.elements) names.push((el.propertyName ?? el.name).text);
  }
  return names;
}

/** `name: 'value'` or `name: CAMERA_PALETTE.token` inside a file's `const CAMERA = {...}`. */
function cameraTokens(file: string): Record<string, string> {
  const block = /const CAMERA = \{([\s\S]*?)\n\} as const;/.exec(sourceOf(file))?.[1];
  expect(block, `${file} has no CAMERA block`).toBeDefined();
  const out: Record<string, string> = {};
  for (const m of codeOnly(block!).matchAll(
    /\n\s*(\w+):\s*(?:'([^']+)'|CAMERA_PALETTE\.(\w+)),/g,
  )) {
    const [, name, literal, token] = m;
    out[name!] = literal ?? DARK[token as keyof Palette];
  }
  return out;
}

/**
 * Top-level helper functions of a screen, compiled from the repository's own
 * source (never from input) and run in an empty context: the pure helpers
 * whose answers are the behaviour (what a box counts as), as
 * scanner-structure.test.ts runs the Scan tab's.
 */
function screenFunctions(
  file: string,
  names: string[],
  /** Top-level constants the functions read (taken from the same source). */
  consts: string[] = [],
  /** What the functions import, by name (the real imports, from the test). */
  imports: Record<string, unknown> = {},
): Record<string, (...args: unknown[]) => unknown> {
  const sf = treeOf(file);
  const constParts = sf.statements
    .filter(
      (st): st is ts.VariableStatement =>
        ts.isVariableStatement(st) &&
        st.declarationList.declarations.some(
          (d) => ts.isIdentifier(d.name) && consts.includes(d.name.text),
        ),
    )
    .map((st) => st.getText(sf));
  expect(constParts, `${consts.join(', ')} in ${file}`).toHaveLength(consts.length);
  const parts = sf.statements
    .filter(
      (st): st is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(st) && !!st.name && names.includes(st.name.text),
    )
    .map((st) => st.getText(sf));
  expect(parts, `${names.join(', ')} in ${file}`).toHaveLength(names.length);
  const js = ts.transpileModule(
    `${[...constParts, ...parts].join('\n')}\n({ ${names.join(', ')} });`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  return new vm.Script(js).runInNewContext({ ...imports }) as Record<
    string,
    (...args: unknown[]) => unknown
  >;
}

/** An opaque colour laid at `alpha` over another, as '#rrggbb'. */
function over(top: string, alpha: number, under: string): string {
  const ch = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round(ch(top, i) * alpha + ch(under, i) * (1 - alpha))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

// ── The palette ──────────────────────────────────────────────────────────

describe('every cycle-count screen draws in the device mode', () => {
  it.each(FILES)('%s: off the light-only legacy alias, on useTheme()', (file) => {
    const code = codeOnly(sourceOf(file));
    expect(importsFrom(file, '@/lib/theme')).not.toContain('theme');
    expect(code).not.toMatch(/\btheme\./);
    expect(importsFrom(file, '@/lib/use-theme')).toEqual(['useTheme']);
    expect(code).toContain('useTheme()');
  });

  // ACCENT's single values fall under AA as words in one mode or the other;
  // paper2 is the card colour in dark mode, so a fill of it shows nothing.
  it.each(FILES)('%s: no mode-independent accent, no paper2 fill', (file) => {
    const code = codeOnly(sourceOf(file));
    expect(code).not.toMatch(/\bACCENT\b/);
    expect(code).not.toContain('paper2');
  });

  // The always-dark camera surface is the one fixed colour (DESIGN-SPEC 10).
  it.each(FILES)('%s: no hard-coded colour but the camera surface', (file) => {
    const hexes = codeOnly(sourceOf(file)).match(/['"]#[0-9a-fA-F]{3,8}['"]/g) ?? [];
    expect(hexes).toEqual(file === AI_SCAN ? ["'#0a0b09'"] : []);
    // The only translucent colours: the app's sheet scrim (per mode) on the
    // two sheets, the hint's scrim on the AI scan's camera.
    const rgbas = codeOnly(sourceOf(file)).match(/'rgba\([^']*\)'/g) ?? [];
    expect(rgbas).toEqual(
      file === RELEASE || file === REASSIGN
        ? ["'rgba(0,0,0,0.6)'", "'rgba(14,15,13,0.4)'"]
        : file === AI_SCAN
          ? ["'rgba(10, 11, 9, 0.72)'"]
          : [],
    );
  });

  // ink4 and ink5 hold words under AA; ink4 stays for marks only.
  it.each(FILES)(
    '%s: no word in ink4 or ink5 (the picker keeps ink4 on its " · " separator)',
    (file) => {
      const code = codeOnly(sourceOf(file));
      const uses = code.match(/c\.ink[45]\b/g) ?? [];
      if (file === PICKER) {
        expect(uses).toEqual(['c.ink4']);
        expect(code).toMatch(/<Mono size=\{12\.5\} color=\{c\.ink4\}>\s*\{' · '\}\s*<\/Mono>/);
      } else {
        expect(uses).toEqual([]);
      }
    },
  );

  it.each(FILES)('%s: every placeholder is the muted ink (at AA)', (file) => {
    const { sf, els } = elements(file, (el, s) => tagOf(el, s) === 'TextInput');
    for (const input of els) {
      if (attrText(input, 'placeholder', sf) === undefined) continue;
      expect(attrText(input, 'placeholderTextColor', sf)).toBe('c.ink3');
    }
  });

  // A tap target VoiceOver outlines is the one a finger can hit.
  it.each(FILES)('%s: no hitSlop on any control', (file) => {
    const { sf, els } = elements(file, (el, s) => TOUCHABLE_TAG.test(tagOf(el, s)));
    expect(els.filter((el) => attrText(el, 'hitSlop', sf) !== undefined)).toEqual([]);
  });
});

// ── The count screen (M-CA-03) ───────────────────────────────────────────

describe('count screen: every word, name and role survives the restyle', () => {
  const words = wordsOf(COUNT);

  // S75: the read-failed state's title comes from countReadFailedView
  // (count-read-failed.ts), which keeps "Could not load this count" for every
  // failed read but a refusal and a phone not synced yet.
  it('says "Could not load this count" through countReadFailedView', () => {
    expect(sourceOf(COUNT)).toContain('{failedView.title}');
    expect(
      sourceOf('src/lib/count-read-failed.ts').match(/title: 'Could not load this count'/g),
    ).toHaveLength(2);
  });

  it.each([
    '← Back',
    'Back',
    'CYCLE COUNT',
    'Cycle count',
    'Long press to copy the reference',
    'AI Scan',
    'Scan',
    'Assigned to another employee',
    'Release',
    'Reassign',
    'Dismiss',
    'Expected is the system quantity when the line was counted (the quantity at session start until then). Stock that moves after a line is counted is kept when the count is posted.',
    'Expected:',
    '· unsynced',
    'Matches expected',
    'Variance ',
    'Recount for ',
    'an exception',
    'This count has no lines yet. Add lines from the web first.',
    'Check again',
    'If the app was just updated, the server may still be catching up.',
    'This count could not be read on this phone.',
    'Not cached for offline use',
    'Open this cycle count once while online to use it offline next time.',
    'Retry',
    'Offline',
    'Reconnect to post this cycle count. Your counts are saved locally and will sync first.',
    'Sync first',
    'There are unsynced edits. Wait for sync to finish (or tap the badge to retry) before posting.',
    'Post cycle count?',
    'All lines will be applied as adjustments to inventory.',
    ' not counted will be skipped (no variance applied).',
    'Post',
    'Cancel',
    'Could not post',
    'Posted',
    'Variance adjustments applied.',
    // B4(a): a box that holds something that is not a count.
    'Check the counts',
  ])('says "%s"', (word) => {
    expect(words).toContain(word);
  });

  // The check mark that led "Matches expected" became an icon.
  it('no check-mark glyph in the words; the icon draws it', () => {
    expect(words.some((w) => /✓/.test(w))).toBe(false);
    expect(codeOnly(sourceOf(COUNT))).toMatch(
      /\{variance === 0 \? <Check size=\{14\} color=\{c\.ink3\} strokeWidth=\{2\} \/> : null\}/,
    );
  });

  it('the reference is mono, selectable, and named for VoiceOver', () => {
    const code = codeOnly(sourceOf(COUNT));
    expect(code).toMatch(
      /<Text\s+style=\{\[styles\.title, styles\.reference, \{ color: c\.ink \}\]\}\s+selectable\s+accessibilityLabel=\{`Cycle count \$\{headerView\.reference\}`\}\s+accessibilityHint="Long press to copy the reference"/,
    );
    expect(styleBlock(COUNT, 'reference')).toContain('fontFamily: FONT.mono');
  });

  // Each was a pressable with words and no role (VoiceOver read the words but
  // not that they act), and Release / Reassign were 32pt with hitSlop.
  it.each(['AI Scan', 'Scan', 'Release', 'Reassign', 'Check again', 'Dismiss'])(
    '"%s" is a button in a frame at least 44pt tall',
    (word) => {
      const { sf, els } = touchablesSaying(COUNT, word);
      expect(els).toHaveLength(1);
      const el = els[0]!;
      expect(attrText(el, 'accessibilityRole', sf)).toBe('button');
      const styleNames = [...(attrText(el, 'style', sf) ?? '').matchAll(/styles\.(\w+)/g)].map(
        (m) => m[1]!,
      );
      expect(styleNames.some((n) => /minHeight: MIN_TAP\b/.test(styleBlock(COUNT, n)))).toBe(true);
    },
  );

  it('the four header actions keep the chrome cap, so the title keeps its width', () => {
    const code = codeOnly(sourceOf(COUNT));
    expect(code).toContain('const SCAN_LABEL_CAP = capTo(13, TYPE_CEILING.chrome);');
    for (const word of ['AI Scan', 'Scan', 'Release', 'Reassign']) {
      expect(code).toMatch(
        new RegExp(`maxFontSizeMultiplier=\\{SCAN_LABEL_CAP\\}\\s*>\\s*${word}\\s*</Text>`),
      );
    }
  });

  // F14-6 added Print count sheet (Variance report on a closed count), a sixth outline button.
  it('AI Scan, Scan, Release, Reassign, Print count sheet and Check again are outline buttons: the one ink button is Post', () => {
    const code = codeOnly(sourceOf(COUNT));
    expect(code).toContain("const outline = buttonTone('outline', c);");
    expect(code).toContain("const post = buttonTone('primary', c);");
    expect(code.match(/backgroundColor: outline\.bg, borderColor: outline\.border/g)).toHaveLength(
      6,
    );
    expect(code.match(/backgroundColor: post\.bg, borderColor: post\.border/g)).toHaveLength(1);
    // The purple AI Scan fill is gone.
    expect(code).not.toContain('aiScanBtn');
  });
});

describe('count screen: the gates are unchanged', () => {
  const code = codeOnly(sourceOf(COUNT));

  it('AI Scan and Scan only on an open count this reader can count; otherwise who holds it', () => {
    expect(code).toMatch(
      /\{header && canAdjust && isOpen \? \([\s\S]*?router\.push\(`\/cycle-count\/ai-scan\/\$\{header\.id\}`\)[\s\S]*?router\.push\(`\/cycle-count\/scan\/\$\{header\.id\}`\)[\s\S]*?\) : header && isOpen && !isAssignee && !canManage \? \(/,
    );
    expect(code).toContain('const canAdjust = canWrite && (isAssignee || canManage);');
  });

  it('Release for the assignee or a manager; Reassign for a manager; both only on an open count', () => {
    expect(code).toMatch(
      /\{isOpen && !!header\?\.assignedTo && \(header\.assignedTo === user\?\.id \|\| canManage\) \? \(\s*<Pressable\s+onPress=\{\(\) => setReleaseOpen\(true\)\}/,
    );
    expect(code).toMatch(
      /\{isOpen && canManage \? \(\s*<Pressable\s+onPress=\{\(\) => setReassignOpen\(true\)\}/,
    );
  });

  it('the count boxes are frozen unless the count is open and this reader can count', () => {
    expect(code).toContain('const lineEditable = isOpen && canAdjust;');
    expect(code).toContain('editable={editable}');
    // The footer, pinned or (its words, at the accessibility sizes) at the end
    // of the lines, under the same gate.
    expect(code).toMatch(
      /\{!loading && lines\.length > 0 && isOpen && canAdjust && !footerNoteInScroll && \(/,
    );
    expect(code).toMatch(/\{lines\.length > 0 && isOpen && canAdjust && footerNoteInScroll \? \(/);
  });
});

describe('count screen: offline capture and the Post rule', () => {
  const src = sourceOf(COUNT);

  // Post is refused offline, then while THIS count has unsynced edits (a
  // count still waiting for its save among them), and only then asks to
  // confirm and posts.
  it('Post is blocked offline, while a box holds something that is not a count, and while this count has unsynced edits', () => {
    const body = functionBody(COUNT, 'postCount');
    const offline = body.indexOf("if (syncSnapshot.status === 'offline') {");
    const notCount = body.indexOf('const notCounts = linesNotACount(draft, lines);');
    const unsaved = body.indexOf('const unsaved = hasUnsavedEdit(draft);');
    const flush = body.indexOf('if (unsaved) lineSaver.flushAll();');
    const read = body.indexOf('pending = await pendingCountFor(header.id);');
    const pending = body.indexOf('if (unsaved || pending > 0) {');
    const confirm = body.indexOf("'Post cycle count?'");
    const post = body.indexOf('await postCycleCount(header.id);');
    expect(offline).toBeGreaterThan(-1);
    expect(notCount).toBeGreaterThan(offline);
    expect(body).toMatch(
      /if \(notCounts\.length > 0\) \{\s*Alert\.alert\('Check the counts', notACountMessage\(notCounts\.map\(\(l\) => l\.itemName\)\)\);\s*return;\s*\}/,
    );
    expect(unsaved).toBeGreaterThan(notCount);
    expect(flush).toBeGreaterThan(unsaved);
    expect(read).toBeGreaterThan(flush);
    expect(pending).toBeGreaterThan(read);
    expect(confirm).toBeGreaterThan(pending);
    expect(post).toBeGreaterThan(confirm);
    expect(body).toMatch(
      /if \(unsaved \|\| pending > 0\) \{\s*Alert\.alert\(\s*'Sync first',[\s\S]*?\);\s*return;\s*\}/,
    );
    // The tally starts from the one on screen, so an outbox that cannot be
    // read blocks exactly as before, never less.
    expect(body).toContain('let pending = pendingForThis;');
  });

  // Fix: a count typed within SAVE_DEBOUNCE_MS (300 ms) of tapping Post was
  // neither saved nor queued, so Post was not blocked; the post could reach
  // the server before that line's count, which then posted without it and
  // had its queued count refused. The screen's own rules, run: what a box
  // counts as, and whether an edit is still waiting for its save.
  //
  // Every count box reads by core countFromText: a plain number of zero or
  // more, never the number in front of a second point or a comma (parseFloat
  // saved "1.2.3" as 1.2 and "2,5" as 2), and never a sign, exponent or other
  // base (the web's Number() saved "1e3" as 1000).
  it('a box holds a count only when it holds a plain number of zero or more', () => {
    const { countFromBox } = screenFunctions(COUNT, ['isEmptyBox', 'countFromBox'], [], {
      countFromText,
    });
    const verdicts = Object.fromEntries(
      [
        '',
        '   ',
        '0',
        ' 0 ',
        '12',
        '2.5',
        '.25',
        '-1',
        '-',
        'abc',
        '.',
        '1.2.3',
        '2,5',
        '1e3',
        '0x10',
        '+5',
        '5abc',
      ].map((raw) => [raw, countFromBox!(raw)]),
    );
    expect(verdicts).toEqual({
      '': null,
      '   ': null,
      '0': 0,
      ' 0 ': 0,
      '12': 12,
      '2.5': 2.5,
      '.25': 0.25,
      '-1': null,
      '-': null,
      abc: null,
      '.': null,
      '1.2.3': null,
      '2,5': null,
      '1e3': null,
      '0x10': null,
      '+5': null,
      '5abc': null,
    });
    expect(importsFrom(COUNT, '@stockpilot/core')).toContain('countFromText');
    expect(codeOnly(src)).not.toMatch(/parseFloat/);
  });

  // B4(a): a box's draft is dropped only once its own save has finished (the
  // pins below: setDraft(withoutSavedDraft) runs after the awaited
  // updateLocalLine or clearLocalLine, whose transaction queues the outbox
  // row), so any draft left is a save still waiting or running, and Post
  // waits for it. Post used to judge an emptied box by the count the line
  // showed, which is set only when its save finishes: a count typed and then
  // emptied while that count's write still waited its turn (behind a
  // snapshot pull) counted as nothing to save, Post listed the line as "not
  // counted will be skipped", and the count was queued and sent after.
  it('any box whose edit has not finished saving blocks Post, whatever its line shows', () => {
    const { hasUnsavedEdit } = screenFunctions(COUNT, ['hasUnsavedEdit']);
    expect(hasUnsavedEdit!({})).toBe(false);
    // A count waiting for its save, a count of 0 among them.
    expect(hasUnsavedEdit!({ l1: '7' })).toBe(true);
    expect(hasUnsavedEdit!({ l1: '0' })).toBe(true);
    // An emptied box: its clear is waiting where the line has a count, and
    // where the line is still shown uncounted, the count typed a moment ago
    // may still be on its way to the phone's store (the window above).
    expect(hasUnsavedEdit!({ l1: '' })).toBe(true);
    expect(hasUnsavedEdit!({ l2: '   ' })).toBe(true);
    // The line's count on screen plays no part: the rule takes no lines.
    expect(functionBody(COUNT, 'hasUnsavedEdit')).toBe(
      '{\n  return Object.keys(draft).length > 0;\n}',
    );
    // Post asks it of the drafts alone, after naming the boxes that hold
    // something that is not a count (a lone minus is never saved, so its
    // draft stays: Post names it rather than waiting on it).
    expect(functionBody(COUNT, 'postCount')).toContain('const unsaved = hasUnsavedEdit(draft);');
    expect(codeOnly(src)).not.toMatch(/hasUnsavedCount/);
  });

  // B4(a): a box holding something that is not a count saves nothing, so its
  // line kept the count saved before and Post applied a number the box did
  // not show (emptying a box and then tapping the point key left it that
  // way). Post now names those lines and waits. The screen's own rules, run.
  it('Post names the boxes that hold something that is not a count, and says what to do', () => {
    const { linesNotACount } = screenFunctions(
      COUNT,
      ['isEmptyBox', 'countFromBox', 'linesNotACount'],
      [],
      { countFromText },
    );
    const lines = [
      { id: 'l1', itemName: 'Pencils', counted: 5 },
      { id: 'l2', itemName: 'Erasers', counted: null },
      { id: 'l3', itemName: 'Rulers', counted: 2 },
    ];
    const named = (draft: Record<string, string>) =>
      (linesNotACount!(draft, lines) as { id: string }[]).map((l) => l.id);
    // A count, an emptied box and an untouched box: nothing to name.
    expect(named({ l1: '7', l2: '', l3: ' ' })).toEqual([]);
    expect(named({})).toEqual([]);
    // A stray point, a lone minus, a negative number, words: named, in the
    // screen's order.
    expect(named({ l3: '-', l1: '.' })).toEqual(['l1', 'l3']);
    expect(named({ l2: '-4', l1: 'abc' })).toEqual(['l1', 'l2']);
    // A second point or a comma: named, never saved as the number before it.
    expect(named({ l1: '1.2.3', l2: '2,5', l3: '4' })).toEqual(['l1', 'l2']);
    // The words, shared with the AI review (count-box-words.ts).
    expect(importsFrom(COUNT, '@/lib/count-box-words')).toEqual(['notACountMessage']);
    expect(notACountMessage(['Pencils'])).toBe(
      'The count box for Pencils does not hold a number. Type the count, or empty the box to leave the line uncounted.',
    );
    expect(notACountMessage(['Pencils', 'Erasers'])).toBe(
      'The count boxes for Pencils and Erasers do not hold a number. Type each count, or empty a box to leave its line uncounted.',
    );
    expect(notACountMessage(['A', 'B', 'C'])).toBe(
      'The count boxes for A, B and C do not hold a number. Type each count, or empty a box to leave its line uncounted.',
    );
    expect(notACountMessage(['A', 'B', 'C', 'D', 'E'])).toBe(
      'The count boxes for A, B, C and 2 more do not hold a number. Type each count, or empty a box to leave its line uncounted.',
    );
  });

  // A finished save used to drop its box's draft unconditionally, so a box
  // typed in again while the save ran (emptied right after a count was
  // saved, say) flicked back to the older value until the newer save
  // landed, and did not count as unsaved meanwhile.
  it("a finished save drops its box's draft only while the box still holds what was saved", () => {
    const { withoutSavedDraft } = screenFunctions(COUNT, ['withoutSavedDraft']);
    const draft = { l1: '5', l2: '9' };
    expect(withoutSavedDraft!(draft, 'l1', '5')).toEqual({ l2: '9' });
    // Typed again while the save ran: the newer text stays, the same object.
    expect(withoutSavedDraft!(draft, 'l1', '')).toBe(draft);
    expect(withoutSavedDraft!({ l1: '' }, 'l1', '')).toEqual({});
    expect(withoutSavedDraft!({}, 'l1', '5')).toEqual({});
  });

  // Re-pinned by phone/long-counts-open-quickly
  // The live variance reads a box by the same rule, so a negative number
  // (which the saver never saves) shows no variance it will never apply.
  it('the live variance reads the box by the saver’s rule', () => {
    expect(codeOnly(src)).toContain(
      'const effectiveCounted = isDrafting ? countFromBox(draftVal) : line.counted;',
    );
    expect(codeOnly(src)).not.toContain('Number.parseFloat(draftVal)');
  });

  // Re-pinned by docket B10 (the save was a bare `await updateLocalLine`): a
  // count the phone did not save is said, and the box keeps it
  // (count-save-refusal.test.ts runs the saver). Merged with B4a: an emptied
  // box clears the line's saved count first (pinned below).
  it('a typed count is saved on the phone first and queued, never posted from the box', () => {
    expect(codeOnly(src)).toMatch(
      // S75: a line no longer on this phone (updateLocalLine answers null) is
      // said and never marked saved (count-line-gone.test.ts runs it).
      /createDraftDebouncer\(SAVE_DEBOUNCE_MS, \(lineId, raw\) => \{[\s\S]*?const num = countFromBox\(raw\);\s*if \(num === null\) \{[\s\S]*?return;\s*\}\s*let queued: Awaited<ReturnType<typeof updateLocalLine>>;\s*try \{\s*queued = await updateLocalLine\(lineId, num\);\s*\} catch \(e\) \{[\s\S]*?return;\s*\}\s*if \(!stillHere\(\)\) return;\s*if \(queued === null\) \{[\s\S]*?return;\s*\}\s*setLines\([\s\S]*?\);\s*setDraft\(\(d\) => withoutSavedDraft\(d, lineId, raw\)\);\s*await cycleCountSync\.refreshPendingCount\(\);\s*void cycleCountSync\.forceSync\(\);/,
    );
    expect(codeOnly(src)).toContain('onChangeText={(v) => onChangeDraft(line.id, v)}');
  });

  // B4(a): an emptied box kept the line's saved count (the saver returned
  // on it), and Post applied that count while the box showed nothing. The
  // saver now clears it, as the web count screen does: clearLocalLine writes
  // the line uncounted and unsynced and queues the clear in one transaction
  // (only when there is a count to clear), and the clear syncs like a count.
  // Anything else that is not a count still saves nothing. Re-pinned by
  // docket B10 (was a bare `await clearLocalLine`): the clear is queued by
  // the same writer as a count, so it is refused in the same cases, and a
  // refusal is said while the box keeps its draft (count-save-refusal.test.ts
  // runs the saver).
  it("an emptied box clears the line's saved count, which syncs like a count; a lone minus saves nothing", () => {
    expect(importsFrom(COUNT, '@/lib/cycle-count-cache')).toContain('clearLocalLine');
    expect(codeOnly(src)).toMatch(
      /const num = countFromBox\(raw\);\s*if \(num === null\) \{\s*if \(!isEmptyBox\(raw\)\) return;\s*let cleared: Awaited<ReturnType<typeof clearLocalLine>>;\s*try \{\s*cleared = await clearLocalLine\(lineId\);\s*\} catch \(e\) \{[\s\S]*?countNotClearedAlert\(e\)[\s\S]*?return;\s*\}\s*if \(!stillHere\(\)\) return;\s*if \(cleared\) \{\s*setLines\(\(curr\) =>\s*curr\.map\(\(l\) =>\s*l\.id === lineId\s*\? \{ \.\.\.l, counted: null, localDirty: true, offlineCapturedAt: null \}\s*: l,\s*\),\s*\);\s*\}\s*setDraft\(\(d\) => withoutSavedDraft\(d, lineId, raw\)\);\s*if \(!cleared\) return;\s*await cycleCountSync\.refreshPendingCount\(\);\s*void cycleCountSync\.forceSync\(\);\s*return;\s*\}/,
    );
    // The box then shows the line's saved count, which is none.
    expect(codeOnly(src)).toMatch(
      /const display = isDrafting\s*\? draftVal\s*: line\.counted !== null\s*\? String\(line\.counted\)\s*: '';/,
    );
  });

  // Every box that holds a count is saved before the confirm, so the lines
  // the post skips are the ones with no saved count (an emptied box among
  // them; it used to be left out of "not counted").
  it('"not counted will be skipped" counts every line with no saved count', () => {
    const body = functionBody(COUNT, 'postCount');
    expect(body).toContain('const uncounted = lines.filter((l) => l.counted === null);');
    expect(body.indexOf('const uncounted')).toBeGreaterThan(
      body.indexOf('if (unsaved || pending > 0) {'),
    );
  });

  // Fix: load() is fire-and-forget, so a throw from the phone's store left
  // the screen loading for good. Offline, a store that cannot be read is
  // said ("not cached" would be untrue); online, the fetch still runs.
  it('a copy on the phone that cannot be read is said, never an endless spinner', () => {
    const code = codeOnly(src);
    expect(code).toMatch(
      /let cacheUnreadable = false;\s*if \(mayReadStored\) \{\s*try \{\s*cached = await getCycleCount\(id\);\s*\} catch \{\s*cacheUnreadable = true;\s*\}\s*if \(!stillHere\(\)\) return;\s*\}/,
    );
    // S75: not synced yet for this member says so in place of "not cached".
    // The linked exceptions are read online only, so none are kept offline.
    expect(code).toMatch(
      /if \(!online\) \{\s*(?:\/\/[^\n]*\n\s*)*setLinked\(\{ kind: 'none' \}\);\s*if \(!cached\) \{\s*if \(cacheUnreadable\) \{\s*setReadError\(COUNT_UNREADABLE_ON_PHONE\);\s*setEmptyState\('read-failed'\);\s*\} else if \(access === 'not-synced'\) \{\s*setReadError\(NOT_SYNCED_YET\);\s*setEmptyState\('read-failed'\);\s*\} else \{\s*setEmptyState\('offline-uncached'\);\s*\}\s*setLoading\(false\);/,
    );
    expect(code).toContain(
      "const COUNT_UNREADABLE_ON_PHONE = 'This count could not be read on this phone.';",
    );
  });

  it('the Post button: its role and disabled state for VoiceOver, its words from the footer, wrapping', () => {
    // Classic's button, read off the Classic projection (Liquid Glass lays
    // the iOS primary button over the same entries in branches of its own).
    const { sf, els } = classicElements(
      COUNT,
      (el, s) => tagOf(el, s) === 'Pressable' && attrText(el, 'onPress', s) === 'postCount',
    );
    expect(els).toHaveLength(1);
    const btn = els[0]!;
    expect(attrText(btn, 'accessibilityRole', sf)).toBe('button');
    expect(attrText(btn, 'accessibilityState', sf)).toBe('{ disabled: footer.disabled }');
    expect(attrText(btn, 'disabled', sf)).toBe('footer.disabled');
    // A partial post keeps its warning fill, as before, with words in the
    // page colour (measured below).
    expect(attrText(btn, 'style', sf)).toContain(
      'footer.partial && { backgroundColor: c.warnText, borderColor: c.warnText }',
    );
    const label = classicElements(
      COUNT,
      (el, s) => tagOf(el, s) === 'Text' && el.getText(s).includes('{footer.label}'),
    ).els;
    expect(label).toHaveLength(1);
    expect(attrText(label[0]!, 'numberOfLines', sf)).toBeUndefined();
    // Re-pinned by fix/n154-cycle-count-ax5 (N154: the Post label takes the control cap from the first accessibility size up, through postLabelCapped).
    expect(attrText(label[0]!, 'maxFontSizeMultiplier', sf)).toBe(
      'postLabelCapped(fontScale) ? POST_LABEL_CAP : undefined',
    );
    expect((attrText(label[0]!, 'style', sf) ?? '').replace(/\s+/g, ' ')).toMatch(
      /^\[ ?styles\.postBtnText, \{ color: post\.fg \},? ?\]$/,
    );
    // Liquid Glass keeps the same button, role, state and words; its fill and
    // words are the iOS primary button's, and a partial post still takes the
    // warning fill over them.
    const glass = elements(
      COUNT,
      (el, s) => tagOf(el, s) === 'Pressable' && attrText(el, 'onPress', s) === 'postCount',
    );
    expect(glass.els).toHaveLength(1);
    const glassStyle = attrText(glass.els[0]!, 'style', glass.sf) ?? '';
    expect(glassStyle.indexOf('lg && glassCountStyles(lg).postBtn')).toBeGreaterThan(-1);
    expect(glassStyle.indexOf('lg && glassCountStyles(lg).postBtn')).toBeLessThan(
      glassStyle.indexOf('footer.partial && {'),
    );
  });

  // Fix: the footer is pinned to the bottom of the screen and the Post
  // button sat over the home indicator. The measured reservation follows it.
  it('the footer stands clear of the home indicator, and the list reserves its measured height', () => {
    const code = codeOnly(src);
    expect(code).toContain('const insets = useSafeAreaInsets();');
    // Classic's footer, read off the Classic projection.
    expect(printClassic(src, COUNT)).toMatch(
      /paddingBottom: space\.md \+ insets\.bottom,?\s*\},?\s*\]\}\s*onLayout=\{\(e\) => setFooterHeight\(e\.nativeEvent\.layout\.height\)\}/,
    );
    // Liquid Glass's floating entry card clears the home indicator too.
    expect(code).toContain('lg && { paddingBottom: Math.max(14, insets.bottom - 8) },');
    // No pinned footer while its words scroll with the lines: only the floor.
    expect(code).toContain(
      'paddingBottom: footerReservation(footerNoteInScroll ? null : footerHeight, 140),',
    );
  });

  // Fix: a count box opens a number pad, which covered the lower lines with
  // no way to scroll the last ones above it.
  it('the lines scroll clear of the keyboard', () => {
    const { sf, els } = elements(COUNT, (el, s) => tagOf(el, s) === 'FlatList');
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'automaticallyAdjustKeyboardInsets', sf)).toBe('true');
  });

  // Fix: VoiceOver read only a box's value, never which item it counts.
  it('each count box is named for its line, numeric, recessed and mono', () => {
    const { sf, els } = elements(COUNT, (el, s) => tagOf(el, s) === 'TextInput');
    expect(els).toHaveLength(1);
    const box = els[0]!;
    expect(attrText(box, 'accessibilityLabel', sf)).toBe('`Counted, ${line.itemName}`');
    expect(attrText(box, 'keyboardType', sf)).toBe('numeric');
    expect(attrText(box, 'placeholder', sf)).toBe('—');
    expect(attrText(box, 'style', sf)).toContain('backgroundColor: c.sunk, borderColor: c.hair2');
    expect(styleBlock(COUNT, 'countInput')).toContain('fontFamily: FONT.mono');
    // A 44pt target (it was about 36pt), grown, never fixed.
    expect(styleBlock(COUNT, 'countInput')).toMatch(/minHeight: MIN_TAP\b/);
    expect(styleBlock(COUNT, 'countInput')).not.toMatch(/(^|[^a-zA-Z])height:/);
    // The typed number is content: never capped.
    expect(attrText(box, 'maxFontSizeMultiplier', sf)).toBeUndefined();
  });

  it('variance: more in the accent, less in the refusal red, a match in muted ink', () => {
    expect(codeOnly(src)).toContain(
      'color: variance > 0 ? c.accent : variance < 0 ? c.critText : c.ink3,',
    );
  });

  it('the sync badge stays in the header, drawn for the device mode the screen now follows', () => {
    const { sf, els } = classicElements(COUNT, (el, s) => tagOf(el, s) === 'SyncStatusBadge');
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'surface', sf)).toBeUndefined();
    // Liquid Glass draws it once, in the nav (the board's sync capsule), and
    // Classic's place in the badge row is then empty.
    const glass = elements(COUNT, (el, s) => tagOf(el, s) === 'SyncStatusBadge');
    // Re-pinned by fix/n158-count-header-ax5 (N158: with the header scrolling at the first accessibility size the newer look draws the capsule in the stacked nav; three places in the source, one drawn at a time).
    expect(glass.els).toHaveLength(3);
    for (const el of glass.els) expect(attrText(el, 'surface', glass.sf)).toBeUndefined();
    expect(flatCode(src)).toContain('{lg ? <View /> : <SyncStatusBadge />}');
  });

  it('the progress bar draws the same counted-of-total the header says, never a new number', () => {
    expect(codeOnly(src)).toMatch(
      /\{headerView\.kind === 'known' && lines\.length > 0 \? \(\s*<View style=\{styles\.progress\}>\s*<StockBar value=\{countedCount\} max=\{lines\.length\} height=\{4\} \/>/,
    );
  });

  it('a linked exception is a link in a 44pt frame around the warning chip', () => {
    const { sf, els } = elements(
      COUNT,
      (el, s) => tagOf(el, s) === 'Pressable' && attrText(el, 'accessibilityRole', s) === 'link',
    );
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'style', sf)).toBe('styles.linkFrame');
    expect(styleBlock(COUNT, 'linkFrame')).toMatch(/minHeight: MIN_TAP\b/);
    expect(codeOnly(src)).toContain("const warnPill = pillTone('warn', c);");
    expect(codeOnly(src)).toContain(
      '{ backgroundColor: warnPill.bg, borderColor: warnPill.border }',
    );
  });

  it('the lines are one hairline card: the first row draws the top, the last the bottom', () => {
    const code = codeOnly(src);
    expect(code).toMatch(
      /styles\.line,\s*\{ backgroundColor: c\.card, borderColor: c\.hair \},\s*index === 0 && styles\.lineFirst,\s*isLast && styles\.lineLast,/,
    );
    expect(styleBlock(COUNT, 'lineFirst')).toContain('borderTopWidth: 1');
  });

  it('reads nothing new (the organization and the count, as before)', () => {
    expect([...codeOnly(src).matchAll(/\.from\('(\w+)'\)/g)].map((m) => m[1])).toEqual([
      'organizations',
      'cycle_counts',
    ]);
  });
});

// ── Release and Reassign (M-CA-03a) ──────────────────────────────────────

/** The sheet's parts: the scrim, its container and the card beside it. */
function sheetShape(file: string) {
  const sf = treeOf(file);
  let scrim: JsxNode | null = null;
  let container: JsxNode | null = null;
  walkJsx(sf, (el, ancestors) => {
    if (tagOf(el, sf) !== 'Pressable' || attrText(el, 'accessibilityLabel', sf) !== 'Close') return;
    scrim = el;
    container = ancestors[ancestors.length - 1] ?? null;
  });
  expect(scrim, `${file}: no Close scrim`).not.toBeNull();
  return { sf, scrim: scrim! as JsxNode, container: container! as JsxNode };
}

describe.each([
  [RELEASE, 'Release this cycle count?'],
  [REASSIGN, 'Reassign this count'],
])('%s: a sheet VoiceOver can use', (file, title) => {
  it('the backdrop is a childless sibling named Close that closes, on a tap and a VoiceOver double tap', () => {
    const { sf, scrim, container } = sheetShape(file);
    expect(ts.isJsxSelfClosingElement(scrim)).toBe(true);
    expect(attrText(scrim, 'onPress', sf)).toBe('onClose');
    expect(attrText(scrim, 'onAccessibilityTap', sf)).toBe('onClose');
    expect(attrText(scrim, 'accessibilityRole', sf)).toBe('button');
    expect(attrText(scrim, 'style', sf)).toContain('StyleSheet.absoluteFill');
    expect(attrText(scrim, 'style', sf)).toContain(
      "mode === 'dark' ? 'rgba(0,0,0,0.6)' : 'rgba(14,15,13,0.4)'",
    );
    expect(tagOf(container, sf)).toBe('View');
    expect(attrText(container, 'accessibilityViewIsModal', sf)).toBe('true');
    expect(attrText(container, 'onAccessibilityEscape', sf)).toBe('onClose');
    expect(attrText(container, 'style', sf)).toContain("justifyContent: 'flex-end'");
  });

  it('the card is a plain View on the card colour; its title is a header', () => {
    const code = codeOnly(sourceOf(file));
    expect(code).toContain(
      '<View style={[styles.sheet, { backgroundColor: c.card }, SHADOW.sheet]}>',
    );
    expect(code).toMatch(
      new RegExp(
        `<Text accessibilityRole="header" style=\\{\\[styles\\.title, \\{ color: c\\.ink \\}\\]\\}>\\s*${title.replace('?', '\\?')}\\s*</Text>`,
      ),
    );
  });

  it('starts blank every time it opens (remounted per opening), and fades in', () => {
    const code = codeOnly(sourceOf(file));
    expect(code).toContain('key={String(visible)}');
    expect(code).toMatch(
      /<Modal\s+visible=\{visible\}\s+transparent\s+animationType="fade"\s+onRequestClose=\{onClose\}\s+statusBarTranslucent/,
    );
  });

  it('Cancel is the outline button and the commit the ink one; both buttons with a disabled state', () => {
    const code = codeOnly(sourceOf(file));
    expect(code).toContain("const cancelTone = buttonTone('outline', c);");
    expect(code).toMatch(/const (releaseTone|reassignTone) = buttonTone\('primary', c\);/);
    const { sf, els } = elements(
      file,
      (el, s) =>
        tagOf(el, s) === 'Pressable' &&
        attrText(el, 'style', s)?.includes('styles.action') === true,
    );
    expect(els.map((el) => textOf(el, sf))).toEqual([
      'Cancel',
      file === RELEASE ? 'Release count' : 'Reassign',
    ]);
    for (const el of els) {
      expect(attrText(el, 'accessibilityRole', sf)).toBe('button');
      expect(attrText(el, 'accessibilityState', sf)).toMatch(/^\{ disabled: /);
    }
    // The commit keeps its words beside the spinner.
    expect(els[1]!.getText(sf)).toMatch(
      /\{submitting \? <ActivityIndicator color=\{\w+Tone\.fg\} \/> : null\}\s*<Text/,
    );
    expect(styleBlock(file, 'action')).toContain('minHeight: 52');
  });

  it('a refusal is said in the refusal red, as an alert', () => {
    expect(codeOnly(sourceOf(file))).toMatch(
      /<Text accessibilityRole="alert" style=\{\[styles\.error, \{ color: c\.critText \}\]\}>\s*\{error\}/,
    );
  });
});

describe('Release: the reasons and the rule', () => {
  const code = codeOnly(sourceOf(RELEASE));

  it('the nine owner-approved reasons, in order', () => {
    const block = /const REASON_CATEGORIES = \[([\s\S]*?)\] as const;/.exec(code)?.[1] ?? '';
    expect([...block.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual([
      'Shift ending',
      'Unable to locate inventory',
      'Equipment unavailable',
      'Scanner or device problem',
      'Safety issue',
      'Wrong assignment',
      'Workload conflict',
      'Need manager assistance',
      'Other',
    ]);
  });

  it('"Other" needs a note; any other reason may carry one', () => {
    expect(code).toContain("const needsNotes = category === 'Other';");
    expect(code).toContain(
      'const canSubmit = !!category && (!needsNotes || notes.trim().length > 0) && !submitting;',
    );
    expect(code).toContain(
      "const notePrompt = needsNotes ? 'Add a note (required)' : 'Add a note (optional)';",
    );
    expect(code).toMatch(
      /category === 'Other'\s*\? notes\.trim\(\)\s*: notes\.trim\(\)\s*\? `\$\{category\} — \$\{notes\.trim\(\)\}`\s*: category;/,
    );
    expect(code).toMatch(
      /api\(`\/api\/v1\/cycle-counts\/\$\{cycleCountId\}\/release`, \{\s*method: 'POST',\s*body: \{ reason \},/,
    );
  });

  // They were pressables with no role or state: VoiceOver could not tell
  // which reason was chosen. A 44pt target (they were 40pt).
  it('each reason is a button that says whether it is chosen, a 44pt target', () => {
    const { sf, els } = elements(
      RELEASE,
      (el, s) =>
        tagOf(el, s) === 'Pressable' && attrText(el, 'onPress', s) === '() => setCategory(cat)',
    );
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'accessibilityRole', sf)).toBe('button');
    expect(attrText(els[0]!, 'accessibilityState', sf)).toBe('{ selected }');
    expect(styleBlock(RELEASE, 'reason')).toMatch(/minHeight: MIN_TAP\b/);
    expect(code).toContain('borderColor: selected ? c.ink : c.hair2,');
    expect(code).toContain('backgroundColor: selected ? c.ink : c.card,');
    expect(code).toContain('color: selected ? c.paper : c.ink,');
  });
});

describe('Reassign: the members and the rule', () => {
  const code = codeOnly(sourceOf(REASSIGN));

  it('a member and a reason are both required; the request is unchanged', () => {
    expect(code).toContain(
      'const canSubmit = !!selected && reason.trim().length > 0 && !submitting;',
    );
    expect(code).toMatch(
      /api\(`\/api\/v1\/cycle-counts\/\$\{cycleCountId\}\/reassign`, \{\s*method: 'POST',\s*body: \{ assignedTo: selected, reason: reason\.trim\(\) \},/,
    );
    expect(code).toContain('.filter((m) => m.userId !== currentAssigneeId)');
  });

  it('each member is a button that says whether it is chosen', () => {
    const { sf, els } = elements(
      REASSIGN,
      (el, s) =>
        tagOf(el, s) === 'Pressable' &&
        attrText(el, 'onPress', s) === '() => setSelected(m.userId)',
    );
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'accessibilityRole', sf)).toBe('button');
    expect(attrText(els[0]!, 'accessibilityState', sf)).toBe('{ selected: sel }');
  });

  it('a failed member read says so with Try again, a 44pt button; never "no other members"', () => {
    const { sf, els } = touchablesSaying(REASSIGN, 'Try again');
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'onPress', sf)).toBe('retryMembers');
    expect(attrText(els[0]!, 'accessibilityRole', sf)).toBe('button');
    expect(styleBlock(REASSIGN, 'retry')).toMatch(/minHeight: MIN_TAP\b/);
    expect(code).toMatch(
      /<Text accessibilityRole="alert" style=\{\[styles\.failed, \{ color: c\.critText \}\]\}>\s*Could not load team members\./,
    );
  });

  it.each([
    'Reassign this count',
    'Assign to',
    'Reason (required)',
    'No other team members to assign.',
    'Could not reassign the count. Try again.',
  ])('says "%s"', (word) => {
    expect(wordsOf(REASSIGN)).toContain(word);
  });
});

// ── The count picker (M-CA-02) ───────────────────────────────────────────

describe('count picker: the shared selection, as checkbox rows', () => {
  const code = codeOnly(sourceOf(PICKER));

  it.each([
    ' ITEM',
    ' SELECTED',
    'New',
    'count.',
    'Search and check the items to count — picks made from the Items or Books tabs show up here too.',
    'Inventory',
    'Books',
    'Search books by title, SKU, barcode',
    'Search items by name, SKU, barcode',
    'Search items to count',
    'Clear search',
    'Couldn&rsquo;t load',
    '. Check your connection and try again.',
    'Try again',
    'on hand',
    'Load more (',
    'remaining)',
    'selected',
    'Clear',
    ' — check at least one item to start a count',
    'PRODUCTS · ',
    'BOOKS · ',
    'Notes (optional)',
    'e.g. Spot count · Rack 3',
    'Start count',
    'Count started',
    'Could not start count',
    // A failed start's words come from countStartFailureMessage since B42
    // ('Please try again.' when the failure is no error); its test runs them.
  ])('says "%s"', (word) => {
    expect(wordsOf(PICKER)).toContain(word);
  });

  // P2.5b's rule: the row is the press target and VoiceOver's checkbox; it
  // draws the shared mark alone.
  it('each row draws CheckboxMark, toggles the shared store, and is a checkbox with its state', () => {
    const { sf, els } = elements(
      PICKER,
      (el, s) =>
        tagOf(el, s) === 'Pressable' && attrText(el, 'accessibilityRole', s) === 'checkbox',
    );
    expect(els).toHaveLength(1);
    const row = els[0]!;
    expect(attrText(row, 'onPress', sf)).toBe('() => countSelection.toggle(pickFromRow(row))');
    expect(attrText(row, 'accessibilityState', sf)).toBe('{ checked: picked }');
    expect(attrText(row, 'accessibilityLabel', sf)).toBe('`Select ${row.name}`');
    expect(row.getText(sf)).toContain('<CheckboxMark checked={picked} />');
    expect(code).toContain('const picked = useIsPicked(row.id);');
    expect(code).toContain('const PickerRow = React.memo(function PickerRow(');
    expect(code).not.toMatch(/\bCheckCircle2\b|\bCircle\b/);
  });

  // DESIGN-SPEC 6.21 and the Items / Books rows: paper2 showed nothing in
  // dark mode, where it is the card colour. The list's card clips to its
  // corners, so a picked first or last row never paints square ones.
  it('a picked row takes the accent wash, inside the card’s rounded corners', () => {
    expect(code).toContain("backgroundColor: picked ? c.accentWash : 'transparent'");
    expect(code).toContain('<Card padding={0} style={styles.pickerCard}>');
    expect(styleBlock(PICKER, 'pickerCard')).toContain("overflow: 'hidden'");
  });

  it('Load more keeps its words as its name while the spinner stands in for them', () => {
    const { sf, els } = elements(
      PICKER,
      (el, s) =>
        tagOf(el, s) === 'Pressable' && attrText(el, 'onPress', s) === '() => void loadMore()',
    );
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'accessibilityLabel', sf)).toBe(
      '`Load more (${remaining} remaining)`',
    );
    expect(attrText(els[0]!, 'accessibilityState', sf)).toBe(
      '{ disabled: loadingMore, busy: loadingMore }',
    );
  });

  // A PostgREST error's details and hint can quote row values.
  it('a failed read logs its message only', () => {
    expect(code).toContain("console.warn('count picker', error.message);");
    expect(code).not.toContain("console.warn('count picker', error);");
  });

  // B4(c): a failed read told the person to "pull back in", but the screen
  // had no pull-to-refresh and no button, so the only way to read again was
  // to leave and come back. Try again now runs the page-1 read again for the
  // same tab, search and workspace. Mutations caught: the button's press not
  // bumping the attempt, or the attempt missing from the read's dependencies.
  it('a failed read offers Try again, which runs the page-1 read again', () => {
    const { sf, els } = elements(
      PICKER,
      (el, s) => tagOf(el, s) === 'Button' && textOf(el, s) === 'Try again',
    );
    expect(els).toHaveLength(1);
    const retry = els[0]!;
    // The shared small Button, which frames itself at 44pt (P2.5c).
    expect(attrText(retry, 'size', sf)).toBe('sm');
    expect(attrText(retry, 'variant', sf)).toBe('outline');
    expect(attrText(retry, 'onPress', sf)).toBe('() => setAttempt((n) => n + 1)');
    // Only on the failed read, under its sentence.
    expect(code).toMatch(
      /status === 'failed' \? \(\s*<View style=\{styles\.failed\}>\s*<Body muted size=\{13\} style=\{styles\.failedText\}>\s*Couldn&rsquo;t load \{noun\}\. Check your connection and try again\.\s*<\/Body>\s*<Button variant="outline" size="sm" onPress=\{\(\) => setAttempt\(\(n\) => n \+ 1\)\}>\s*Try again\s*<\/Button>\s*<\/View>\s*\) : rows\.length === 0/,
    );
    // The bump runs the page-1 read again: the effect that shows the spinner
    // and reads page 1 depends on it.
    expect(code).toContain('const [attempt, setAttempt] = React.useState(0);');
    expect(code).toMatch(
      /setStatus\('loading'\);\s*const t = setTimeout\(\(\) => \{\s*void \(async \(\) => \{\s*const res = await fetchPage\(0\);[\s\S]*?\}, \[fetchPage, activeOrgId, attempt\]\);/,
    );
    // Nothing offers a pull the screen does not have.
    expect(wordsOf(PICKER).join(' ')).not.toMatch(/\bpull\b/i);
  });

  it('the tabs are tabs (role and selected state), 44pt segments on a recessed track', () => {
    const { sf, els } = elements(
      PICKER,
      (el, s) => tagOf(el, s) === 'Pressable' && attrText(el, 'accessibilityRole', s) === 'tab',
    );
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'accessibilityState', sf)).toBe('{ selected: active }');
    expect(styleBlock(PICKER, 'tabBtn')).toMatch(/minHeight: MIN_TAP\b/);
    expect(styleBlock(PICKER, 'tabBtn')).toContain('flexShrink: 1');
    expect(code).toContain('<View style={[styles.tabs, { backgroundColor: c.sunk }]}>');
    expect(code).toContain("borderColor: active ? c.ink3 : 'transparent',");
  });

  // Start count commits the count: the ink button, a button to VoiceOver
  // (it was a pressable on the ink colour with no role).
  // B42: and off for anyone who cannot start a count, who reads why above it.
  it('Start count is the shared ink Button, off with no picks or while starting', () => {
    const { sf, els } = elements(PICKER, (el, s) => tagOf(el, s) === 'Button');
    // Start count, and Try again on a failed read (below).
    expect(els.map((el) => textOf(el, sf))).toEqual(['Start count', 'Try again']);
    const start = els.find((el) => textOf(el, sf) === 'Start count')!;
    expect(attrText(start, 'variant', sf)).toBeUndefined();
    expect(attrText(start, 'onPress', sf)).toBe('start');
    expect(attrText(start, 'disabled', sf)).toBe('busy || picks.length === 0 || managerOnly');
    expect(attrText(start, 'leading', sf)).toBe(
      'busy ? <ActivityIndicator color={c.paper} /> : undefined',
    );
    expect(code).not.toMatch(/<Pressable[^>]*onPress=\{start\}/);
  });

  it('the start sends the picks once, clears them when the count starts, and says what it left out', () => {
    const body = functionBody(PICKER, 'start');
    expect(body).toMatch(/if \(picks\.length === 0 \|\| busy \|\| managerOnly\) return;/);
    expect(body).toMatch(
      /scope: 'selection',\s*itemIds: picks\.map\(\(p\) => p\.id\),\s*notes: notes\.trim\(\) \|\| null,/,
    );
    expect(body.indexOf('countSelection.clear();')).toBeGreaterThan(
      body.indexOf("await api<StartResult>('/api/v1/cycle-counts'"),
    );
    expect(body).toContain(
      "router.replace({ pathname: '/cycle-count/[id]', params: { id: res.id } });",
    );
  });

  // Each was an unnamed X (VoiceOver found an icon with no words) or words
  // with no role, with hitSlop.
  it('the X buttons say what they remove, and every small control is a 44pt button', () => {
    const { sf, els } = elements(PICKER, (el, s) => TOUCHABLE_TAG.test(tagOf(el, s)));
    const byPress = (press: string) => els.find((el) => attrText(el, 'onPress', sf) === press)!;
    expect(attrText(byPress("() => setQ('')"), 'accessibilityLabel', sf)).toBe('Clear search');
    expect(attrText(byPress('() => countSelection.remove(p.id)'), 'accessibilityLabel', sf)).toBe(
      '`Remove ${p.name}`',
    );
    for (const press of [
      "() => setQ('')",
      '() => countSelection.remove(p.id)',
      '() => void loadMore()',
      '() => countSelection.clear()',
    ]) {
      const el = byPress(press);
      expect(attrText(el, 'accessibilityRole', sf), press).toBe('button');
    }
    for (const name of ['clearFrame', 'removeFrame', 'loadMore', 'clearPicks']) {
      expect(styleBlock(PICKER, name), name).toMatch(/minHeight: MIN_TAP\b/);
    }
  });

  // Dynamic Type: the box was a fixed 44pt and the text a 100% height, so
  // the typed words clipped at the larger sizes.
  it('the search box grows with its words (minHeight, never a fixed height)', () => {
    expect(styleBlock(PICKER, 'searchBox')).toMatch(/minHeight: MIN_TAP\b/);
    expect(styleBlock(PICKER, 'searchBox')).not.toMatch(/\bheight:/);
    expect(styleBlock(PICKER, 'searchInput')).not.toMatch(/\bheight:/);
  });

  // Fix: the Notes box sits at the foot of the form and the keyboard
  // covered it.
  it('the form scrolls clear of the keyboard, and the Notes box is named', () => {
    const { sf, els } = elements(PICKER, (el, s) => tagOf(el, s) === 'ScrollView');
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'automaticallyAdjustKeyboardInsets', sf)).toBe('true');
    const notes = elements(
      PICKER,
      (el, s) => tagOf(el, s) === 'TextInput' && attrText(el, 'value', s) === 'notes',
    ).els;
    expect(attrText(notes[0]!, 'accessibilityLabel', sf)).toBe('Notes (optional)');
    expect(attrText(notes[0]!, 'maxLength', sf)).toBe('2000');
  });
});

// ── The Counts tab (M-CA-01) ─────────────────────────────────────────────

describe('Counts tab: words, the filters and the offline view', () => {
  const code = codeOnly(sourceOf(COUNTS_TAB));

  it.each([
    'Start a cycle count',
    'Pick what you want to count, then tap Select.',
    'Pick items',
    'Pick books',
    'OFFLINE · ',
    ' DOWNLOADED',
    'OFFLINE',
    ' IN PROGRESS',
    'Offline · searching downloaded counts only',
    'TODAY',
    'started',
    'ACTIVE',
    'in progress',
    'PENDING',
    'to sync',
    'Search count #, warehouse, or notes…',
    'Search cycle counts',
    'Clear search',
    'All',
    'Cycle counts did not load.',
    'Trying again…',
    'Try again',
    'Clear search and filters',
    'No counts are downloaded to this device',
    'Nothing downloaded to this device matches. Older counts are searchable when you are back online.',
    'No counts match your search.',
    'Open counts download when you are online. Connect to see your full history.',
    'Tap ＋ to start a count — pick items or books, tap Select, then Review. Or start one from the web.',
    // B42: said to anyone who cannot start a count (staff included).
    'Counts a manager starts appear here.',
    'Previous',
    'Next',
    'POSTED',
    'CANCELED',
    'DOWNLOADED',
    'SYNCED',
    'Ready to post · not finished',
    '% counted',
    'Opens the count',
    'Searching downloaded counts only',
    'Showing downloaded counts only',
  ])('says "%s"', (word) => {
    expect(wordsOf(COUNTS_TAB)).toContain(word);
  });

  // The shared Chip has a 44pt frame too since P2.5c, but draws the picker
  // chip (mono 12.5, radius 8, the sunk fill); the status filters stay the
  // reference's filter chip (6.6) at 44pt, with the same role, state and
  // words.
  it('the status filters are 44pt chips: All and every status, each a button with its selected state', () => {
    expect(code).toMatch(
      /\{\[null, \.\.\.CYCLE_COUNT_STATUSES\]\.map\(\(s\) => \(\s*<FilterChip\s+key=\{s \?\? 'all'\}\s+label=\{s \? CYCLE_COUNT_STATUS_LABELS\[s\] : 'All'\}\s+active=\{view\.status === s\}\s+onPress=\{\(\) => setStatus\(s\)\}/,
    );
    expect(importsFrom(COUNTS_TAB, '@/components/ui/chip')).toEqual([]);
    const body = functionBody(COUNTS_TAB, 'FilterChip');
    expect(body).toContain('accessibilityRole="button"');
    expect(body).toContain('accessibilityState={{ selected: active }}');
    expect(body).toContain("backgroundColor: active ? c.ink : 'transparent',");
    expect(body).toContain('borderColor: active ? c.ink : c.hair2,');
    expect(body).toContain('color={active ? c.paper : c.ink2}');
    expect(styleBlock(COUNTS_TAB, 'filterChip')).toMatch(/minHeight: MIN_TAP\b/);
  });

  // B4(d): the prompt offered Pick books with no module check, so in an
  // organization without the Books module it opened a Books screen that is
  // not in its tab bar: a dead end. Books is offered, and named in the empty
  // list's hint, only where the module is on, read from the module set the
  // tab bar and the side menu gate with. The screen's own helpers, run.
  it('Start a cycle count offers Books only where the Books module is on', () => {
    const { startCountChoices, startCountHint } = screenFunctions(COUNTS_TAB, [
      'startCountChoices',
      'startCountHint',
    ]);
    expect(startCountChoices!(true)).toEqual([
      { text: 'Pick items', path: '/inventory' },
      { text: 'Pick books', path: '/books' },
    ]);
    expect(startCountChoices!(false)).toEqual([{ text: 'Pick items', path: '/inventory' }]);
    expect(startCountHint!(true)).toBe(
      'Tap ＋ to start a count — pick items or books, tap Select, then Review. Or start one from the web.',
    );
    expect(startCountHint!(false)).toBe(
      'Tap ＋ to start a count — pick items, tap Select, then Review. Or start one from the web.',
    );
    // The prompt and the hint both follow the Books module, read from the
    // module set the tab bar gates with.
    expect(importsFrom(COUNTS_TAB, '@/lib/enabled-modules')).toEqual(['useEnabledModules']);
    expect(code).toContain('const enabledModules = useEnabledModules();');
    expect(code).toContain("const booksOn = enabledModules.has('books');");
    expect(code).toMatch(
      /Alert\.alert\('Start a cycle count', 'Pick what you want to count, then tap Select\.', \[\s*\.\.\.startCountChoices\(booksOn\)\.map\(\(choice\) => \(\{\s*text: choice\.text,\s*onPress: \(\) => router\.push\(choice\.path\),\s*\}\)\),\s*\{ text: 'Cancel', style: 'cancel' \},\s*\]\)/,
    );
    expect(code).toContain('const startHint = startCountHint(booksOn);');
    expect(code).toMatch(/: canStartCount\s*\? startHint\s*:/);
    // No other way from this tab to the Books screen.
    expect(code).not.toMatch(/router\.push\('\/books'\)/);
  });

  // P5.4b: the shared small Button now frames itself at 44pt, so a button
  // whose 44pt was for the target alone draws at 36pt in that frame; the
  // error card's full-width Try again keeps its drawn 44pt (TAP).
  it('every small Button is a 44pt target; the full-width Try again is drawn at 44pt', () => {
    const { sf, els } = elements(COUNTS_TAB, (el, s) => tagOf(el, s) === 'Button');
    expect(els.length).toBeGreaterThan(0);
    for (const el of els) {
      expect(attrText(el, 'size', sf)).toBe('sm');
      expect([undefined, 'TAP']).toContain(attrText(el, 'style', sf));
    }
    const retry = els.filter((el) => attrText(el, 'style', sf) === 'TAP');
    expect(retry).toHaveLength(1);
    // Try again asks for the workspace first when none is known
    // (no-workspace-screens.test.ts runs it).
    expect(attrText(retry[0]!, 'onPress', sf)).toBe('() => void tryAgain()');
    expect(code).toContain('const TAP = { minHeight: MIN_TAP };');
    // The 44pt target is the shared small Button's own frame (P2.5c; drawn
    // and measured in components/ui/touch-target.test.ts).
    const smFrame = readSource(path.join(MOBILE_ROOT, 'src/components/ui/button.tsx'));
    expect(smFrame).toContain("const framed = size === 'sm';");
    expect(smFrame).toContain('export const BUTTON_MIN_TARGET = 44;');
    expect(smFrame).toMatch(
      /frame: \{\s*minHeight: BUTTON_MIN_TARGET,\s*minWidth: BUTTON_MIN_TARGET,/,
    );
  });

  it('Clear search is a 44pt frame and the pager buttons need no hitSlop', () => {
    expect(styleBlock(COUNTS_TAB, 'clearFrame')).toMatch(
      /minWidth: MIN_TAP,\s*minHeight: MIN_TAP,/,
    );
    expect(styleBlock(COUNTS_TAB, 'pagerButton')).toMatch(/minHeight: 44\b/);
    const body = functionBody(COUNTS_TAB, 'PagerButton');
    expect(body).toContain('accessibilityLabel={`${label} page`}');
    expect(body).toContain('accessibilityState={{ disabled }}');
    expect(body).toContain('backgroundColor: c.card,');
    expect(body).toContain('borderColor: c.hair2,');
  });

  it('PENDING is the per-mode warning, and the reference is mono', () => {
    expect(code).toContain(
      "const valueColor = kind === 'mint' ? c.accent : kind === 'warn' ? c.warnText : c.ink;",
    );
    expect(code).toMatch(
      /<Mono size=\{15\.5\} tracking=\{0\.01\} color=\{c\.ink\}>\s*\{reference\}\s*<\/Mono>/,
    );
  });

  // Fix: a failed read of the phone's unsynced lines was an unhandled
  // rejection that left PENDING at "0 to sync" and every open card SYNCED,
  // claims made from a store that was never read.
  it('unsynced lines that cannot be read are unknown: PENDING shows a dash and no card claims SYNCED', () => {
    expect(code).toMatch(
      /React\.useState<Map<string, number> \| null>\(\s*\(\) => new Map\(\),\s*\)/,
    );
    expect(code).toMatch(
      /void dirtyLineCounts\(\)\.then\(\s*\(dirty\) => \{\s*if \(guard\.current\.isCurrent\(token\)\) setPendingByCount\(dirty\);\s*\},\s*\(\) => \{\s*if \(guard\.current\.isCurrent\(token\)\) setPendingByCount\(null\);\s*\},\s*\);/,
    );
    expect(code).toMatch(
      /try \{\s*const dirty = await dirtyLineCounts\(\);\s*setPendingByCount\(dirty\);\s*\} catch \{\s*setPendingByCount\(null\);\s*\}/,
    );
    expect(code).toContain("value={pendingTotal === null ? '—' : String(pendingTotal)}");
    expect(code).toContain('pending={pendingByCount ? (pendingByCount.get(item.id) ?? 0) : null}');
    const card = functionBody(COUNTS_TAB, 'CountCard');
    expect(card).toContain('const syncUnknown = pending === null;');
    expect(card).toMatch(
      /: !syncUnknown && pending > 0 \? \(\s*<Pill status="warn">PENDING<\/Pill>\s*\) : row\.source === 'downloaded' \? \(\s*<Pill>DOWNLOADED<\/Pill>\s*\) : syncUnknown \? null : \(\s*<Pill status="ok">SYNCED<\/Pill>\s*\);/,
    );
  });

  it('the offline banner is a recessed panel, never claiming "none downloaded" about an unread store', () => {
    expect(code).toContain(
      '<View style={[styles.offlineBanner, { backgroundColor: c.sunk, borderColor: c.hair }]}>',
    );
    expect(code).toMatch(/const empty = shownError \? \(\s*downloaded \? \(/);
  });
});

// ── The AI shelf scan (M-CA-05) ──────────────────────────────────────────

describe('AI shelf scan: every word, name and step survives the restyle', () => {
  const code = codeOnly(sourceOf(AI_SCAN));

  it.each([
    'Camera access needed',
    'AI Shelf Scan uses the camera to identify books on the shelf.',
    'Camera access is off for StockPilot. Turn it on in Settings to use AI Shelf Scan.',
    'Continue',
    'Open Settings',
    'Cancel',
    'AI Shelf Scan',
    'book',
    'books',
    'in this count',
    'Frame one shelf row from straight on',
    'Capture photo',
    'Capturing…',
    'Analyzing photo…',
    'Tap to capture',
    '← Back',
    'Back',
    'Review AI counts',
    'High confidence',
    'Tap to override if needed',
    'Low confidence — needs review',
    'Enter a count to confirm',
    'Not detected',
    "AI didn't see these — enter manually if needed",
    'Saving…',
    'Confirm counts',
    'Expected',
    ' · AI ',
    '%',
    'Nothing to save',
    'Tap a line to confirm the AI count or enter a manual value.',
    'Check the counts',
    'No cached lines',
    'Open this cycle count from the list once while online so it can be cached for AI scanning.',
    'Could not load this count',
    'This count could not be read on this phone.',
    'Capture failed',
    'Scan failed',
    'This count has no books to scan.',
    'Partially saved',
    'Save failed',
  ])('says "%s"', (word) => {
    expect(wordsOf(AI_SCAN)).toContain(word);
  });

  // Fix: a throw from the phone's store was an unhandled rejection that left
  // "0 books in this count" over a camera with nothing to match.
  it('lines on the phone that cannot be read are said, and the screen goes back', () => {
    expect(code).toMatch(
      /try \{\s*snap = await getCycleCount\(cycleCountId\);\s*\} catch \{\s*if \(!stillHere\(\)\) return;\s*openNotice\.say\(\s*'Could not load this count',\s*'This count could not be read on this phone\.',\s*leave,\s*\);\s*return;\s*\}\s*if \(!stillHere\(\)\) return;\s*if \(!snap\) \{\s*openNotice\.say\(\s*'No cached lines',/,
    );
  });

  it('the review never writes an AI count the person did not approve', () => {
    expect(code).toContain('const AI_CONFIDENCE_THRESHOLD = 0.85;');
    const body = functionBody(AI_SCAN, 'onConfirm');
    expect(body).toMatch(
      /for \(const rl of phase\.reviewLines\) \{\s*const count = lineCountToWrite\(rl\);\s*if \(count !== null\) toWrite\.push\(\{ lineId: rl\.line\.id, count \}\);\s*\}/,
    );
  });

  // Fix: Number('') is 0, so a box the person emptied (to retype it, or to
  // drop the AI's number) recorded a count of 0, which a post applies as the
  // loss of every one expected; the count scanner had the same defect (P3.8).
  // The screen's own rule, run on each kind of line.
  it('what Confirm writes per line: their number, else a confident AI count, else nothing; never 0 for an emptied box', () => {
    const { lineCountToWrite } = screenFunctions(
      AI_SCAN,
      ['lineCountToWrite'],
      ['AI_CONFIDENCE_THRESHOLD'],
      { countFromText },
    );
    const write = (override: string | null, result?: { count: number; confidence: number }) =>
      lineCountToWrite!({
        line: { id: 'l1' },
        override,
        result: result && { sku: 'S', notes: undefined, ...result },
      });
    const sure = { count: 5, confidence: 0.9 };
    const unsure = { count: 5, confidence: 0.5 };
    // Left alone: the confident AI count only.
    expect(write(null, sure)).toBe(5);
    expect(write(null, unsure)).toBeNull();
    expect(write(null)).toBeNull();
    // Typed: the person's number wins, as typed.
    expect(write('7', unsure)).toBe(7);
    expect(write('0', sure)).toBe(0);
    expect(write(' 3 ')).toBe(3);
    // B4(b): decimals are kept, as the count screen keeps them (they were
    // rounded down: 2.7 wrote 2, and 0.5 wrote a count of 0).
    expect(write('2.7', sure)).toBe(2.7);
    expect(write('2.9')).toBe(2.9);
    expect(write('0.5')).toBe(0.5);
    expect(write('.25')).toBe(0.25);
    expect(write('12.5', unsure)).toBe(12.5);
    // Emptied, or not a count: nothing at all, never 0 and never the AI's.
    expect(write('', sure)).toBeNull();
    expect(write('   ', unsure)).toBeNull();
    expect(write('', undefined)).toBeNull();
    expect(write('-1', sure)).toBeNull();
    expect(write('abc')).toBeNull();
    // A second point, a comma, an exponent or another base: nothing, never
    // a number read out of them (Number() wrote "1e3" as 1000).
    expect(write('1.2.3', sure)).toBeNull();
    expect(write('2,5')).toBeNull();
    expect(write('1e3', unsure)).toBeNull();
    expect(write('0x10')).toBeNull();
    expect(importsFrom(AI_SCAN, '@stockpilot/core')).toEqual(['countFromText']);
  });

  // B4(b): the review writes a typed number as the count screen saves the
  // same box. Both screens' own rules, run on the same words. Mutation
  // caught: any rounding (Math.floor, Math.round, toFixed) on the review.
  it('a typed number is written as the count screen saves it, decimals and all', () => {
    const { lineCountToWrite } = screenFunctions(
      AI_SCAN,
      ['lineCountToWrite'],
      ['AI_CONFIDENCE_THRESHOLD'],
      { countFromText },
    );
    const { countFromBox } = screenFunctions(COUNT, ['isEmptyBox', 'countFromBox'], [], {
      countFromText,
    });
    for (const raw of ['0', '1', '2.7', '0.5', '.25', '12.5', '3.1416', ' 4.2 ', '1000000']) {
      const written = lineCountToWrite!({ line: { id: 'l1' }, override: raw });
      expect(written, raw).toBe(countFromBox!(raw));
      expect(written, raw).toBe(Number(raw));
    }
    // And nothing where the count screen saves nothing.
    for (const raw of ['', ' ', '-', '-2', '.', '1.2.3', '2,5', '1e3', '+5', 'abc']) {
      expect(lineCountToWrite!({ line: { id: 'l1' }, override: raw }), raw).toBeNull();
      expect(countFromBox!(raw), raw).toBeNull();
    }
  });

  // x3: a box typed over with something that is not a number writes nothing,
  // and Confirm used to say nothing of it, so the line silently kept its old
  // count while the person read their own number in the box. Confirm now
  // names those lines and waits, as the count screen's Post does. The
  // screen's own rule, run, and where Confirm asks it.
  it('Confirm names the boxes typed over with something that is not a number, and writes nothing', () => {
    const { overrideNotACount } = screenFunctions(AI_SCAN, ['overrideNotACount'], [], {
      countFromText,
    });
    const notACount = (override: string | null) =>
      overrideNotACount!({ line: { id: 'l1' }, override });
    // Left alone, emptied, or a count: nothing to name.
    for (const override of [null, '', '   ', '0', '7', '2.5', '.25'])
      expect(notACount(override), String(override)).toBe(false);
    // Typed over with something that is not a number: named.
    for (const override of ['-', '-1', '.', '1.2.3', '2,5', '1e3', 'abc'])
      expect(notACount(override), override).toBe(true);
    const body = functionBody(AI_SCAN, 'onConfirm');
    expect(body).toMatch(
      /const notCounts = phase\.reviewLines\.filter\(overrideNotACount\);\s*if \(notCounts\.length > 0\) \{\s*Alert\.alert\(\s*'Check the counts',\s*reviewNotACountMessage\(notCounts\.map\(\(rl\) => rl\.line\.itemName\)\),\s*\);\s*return;\s*\}/,
    );
    // Before anything is decided or written.
    expect(body.indexOf('const notCounts = ')).toBeLessThan(body.indexOf('const toWrite'));
    expect(body.indexOf('const notCounts = ')).toBeLessThan(
      body.indexOf("setPhase({ kind: 'saving' })"),
    );
    expect(importsFrom(AI_SCAN, '@/lib/count-box-words')).toEqual(['reviewNotACountMessage']);
    expect(reviewNotACountMessage(['Atlas'])).toBe(
      'The count box for Atlas does not hold a number. Type the count, or empty the box to save nothing for that line.',
    );
    expect(reviewNotACountMessage(['Atlas', 'Bible', 'Codex', 'Dune'])).toBe(
      'The count boxes for Atlas, Bible, Codex and 1 more do not hold a number. Type each count, or empty a box to save nothing for its line.',
    );
  });

  it('Confirm counts is the one ink Button, off while saving', () => {
    const { sf, els } = elements(
      AI_SCAN,
      (el, s) => tagOf(el, s) === 'Button' && attrText(el, 'onPress', s) === 'onConfirm',
    );
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'variant', sf)).toBeUndefined();
    expect(attrText(els[0]!, 'disabled', sf)).toBe('saving');
    expect(els[0]!.getText(sf)).toContain("{saving ? 'Saving…' : 'Confirm counts'}");
  });

  it('the three confidence sections keep their order, each with its rail in a tone that reads (3:1)', () => {
    expect(code).toMatch(
      /title="High confidence"\s+subtitle="Tap to override if needed"\s+color=\{c\.accent\}[\s\S]*title="Low confidence — needs review"\s+subtitle="Enter a count to confirm"\s+color=\{c\.warnText\}[\s\S]*title="Not detected"\s+subtitle="AI didn't see these — enter manually if needed"\s+color=\{c\.ink3\}/,
    );
  });

  // Fix: the boxes were unnamed (VoiceOver read the number alone) and a
  // fixed 70pt wide; the number pad covered the lower lines.
  it('each line box is named for its book, grows with its number, and scrolls clear of the keyboard', () => {
    const { sf, els } = elements(AI_SCAN, (el, s) => tagOf(el, s) === 'TextInput');
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'accessibilityLabel', sf)).toBe('`Counted, ${rl.line.itemName}`');
    expect(attrText(els[0]!, 'keyboardType', sf)).toBe('numeric');
    expect(attrText(els[0]!, 'editable', sf)).toBe('!disabled');
    expect(styleBlock(AI_SCAN, 'rowQty')).toMatch(/minWidth: 70\b/);
    expect(styleBlock(AI_SCAN, 'rowQty')).not.toMatch(/\bwidth: 70\b/);
    // A 44pt target (it was about 29pt tall).
    expect(styleBlock(AI_SCAN, 'rowQty')).toMatch(/minHeight: 44\b/);
    // Re-pinned by phone/scan-camera-off-back
    const scroll = elements(
      AI_SCAN,
      (el, s) => tagOf(el, s) === 'ScrollView' && attrText(el, 'contentContainerStyle', s) !== 'styles.permScroll',
    ).els;
    expect(scroll).toHaveLength(1);
    expect(attrText(scroll[0]!, 'automaticallyAdjustKeyboardInsets', sf)).toBe('true');
  });

  it('the permission screen keeps the neutral Continue, or Open Settings once iOS will not ask again', () => {
    expect(code).toMatch(
      /\{permission\.canAskAgain \? \(\s*<Button onPress=\{requestPermission\}[^>]*>\s*Continue\s*<\/Button>\s*\) : \(\s*<Button onPress=\{\(\) => Linking\.openSettings\(\)\}[^>]*>\s*Open Settings\s*<\/Button>\s*\)\}/,
    );
  });

  it('the shelf photo sits on the photo ground with a hairline edge', () => {
    expect(code).toContain(
      'style={[styles.reviewPhoto, { backgroundColor: PHOTO_BACKGROUND, borderColor: c.hair }]}',
    );
    expect(code).toContain('resizeMode="cover"');
  });
});

describe('AI shelf scan: the camera chrome is the count scanner’s, dark in both modes', () => {
  const src = sourceOf(AI_SCAN);
  const code = codeOnly(src);

  it('its CAMERA block matches the count scanner’s for every token they share', () => {
    const mine = cameraTokens(AI_SCAN);
    const scanner = cameraTokens(COUNT_SCANNER);
    for (const name of [
      'surface',
      'ink',
      'ink2',
      'ink3',
      'chip',
      'chipBorder',
      'reticle',
      'scrim',
    ]) {
      expect(mine[name], name).toBeDefined();
      expect(mine[name], name).toBe(scanner[name]);
    }
  });

  it('the bars are solid (they were translucent black over the picture)', () => {
    for (const name of ['root', 'barArea', 'topBar', 'bottomBar', 'viewfinder']) {
      expect(styleBlock(AI_SCAN, name), name).toContain('backgroundColor: CAMERA.surface');
    }
    expect(code).not.toMatch(/rgba\(0,\s*0,\s*0/);
    // The chrome never reads the device palette.
    for (const name of [
      'closeBtn',
      'closeText',
      'headerLabel',
      'headerSub',
      'corner',
      'hintPill',
      'hint',
      'captureBtn',
      'captureBtnInner',
      'captureCaption',
    ]) {
      expect(styleBlock(AI_SCAN, name), name).not.toMatch(/\bc\./);
      expect(styleBlock(AI_SCAN, name), name).toMatch(/CAMERA\./);
    }
  });

  it('the sync badge is drawn for the camera bar', () => {
    const { sf, els } = elements(AI_SCAN, (el, s) => tagOf(el, s) === 'SyncStatusBadge');
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'surface', sf)).toBe('camera');
  });

  // Fix: in light mode the root's dark clock and battery sat on the dark bar.
  it('light status-bar words over the camera only; the review and the permission screen follow the device', () => {
    expect(code.match(/<StatusBar style="light" \/>/g)).toHaveLength(1);
    expect(functionBody(AI_SCAN, 'ReviewView')).not.toContain('StatusBar');
    const screen = functionBody(AI_SCAN, 'AiScanScreen');
    expect(screen.indexOf('<StatusBar')).toBeGreaterThan(screen.indexOf('<ReviewView'));
    expect(screen.indexOf('<StatusBar')).toBeGreaterThan(screen.indexOf('Camera access needed'));
  });

  it('the finder is four mint corner brackets in the shelf-row frame, with no scan line', () => {
    const body = functionBody(AI_SCAN, 'ShelfFrame');
    expect(body.match(/styles\.corner, styles\.corner(TL|TR|BL|BR)/g)).toHaveLength(4);
    expect(code).not.toContain('scanLine');
    expect(styleBlock(AI_SCAN, 'frame')).toContain('width: 280, height: 360');
  });

  it('the shutter keeps its name, role and state, and Cancel its 44pt frame', () => {
    const { sf, els } = elements(
      AI_SCAN,
      (el, s) => tagOf(el, s) === 'Pressable' && attrText(el, 'onPress', s) === 'onCapture',
    );
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'accessibilityLabel', sf)).toBe('Capture photo');
    expect(attrText(els[0]!, 'disabled', sf)).toBe("phase.kind !== 'idle'");
    expect(styleBlock(AI_SCAN, 'closeFrame')).toMatch(/minHeight: 44, minWidth: 44/);
  });
});

// ── Contrast, both modes ─────────────────────────────────────────────────

describe('the colours the cycle-count screens draw, measured in both modes', () => {
  it.each(MODES)('%s: words at AA, marks at 3:1', (_mode, c) => {
    const words: [string, string, string][] = [
      // The count screen.
      ['Post words on the ink fill', buttonTone('primary', c).fg, buttonTone('primary', c).bg],
      [
        'a partial Post: page-colour words on the warning fill',
        buttonTone('primary', c).fg,
        c.warnText,
      ],
      ['outline button words', buttonTone('outline', c).fg, buttonTone('outline', c).bg],
      ['eyebrow and subtitle on the page', c.ink3, c.paper],
      ['SKU, Expected and capture time on the card', c.ink3, c.card],
      ['the variant on the card', c.ink2, c.card],
      ['a variance over, in the accent', c.accent, c.card],
      ['a variance under, in the refusal red', c.critText, c.card],
      ['unsynced, in the warning', c.warnText, c.card],
      ['a typed count in its recessed box', c.ink, c.sunk],
      ['the box placeholder', c.ink3, c.sunk],
      ['the linked-exception chip', pillTone('warn', c).fg, pillTone('warn', c).bg],
      ['the conflict banner', c.ink, c.warnWash],
      ['Dismiss on the banner', c.warnText, c.warnWash],
      // The Counts tab and the picker.
      ['an idle filter chip on the page', c.ink2, c.paper],
      ['a chosen filter chip', c.paper, c.ink],
      ['a chosen segment', c.ink, c.card],
      ['an idle segment on its track', c.ink3, c.sunk],
      ['a picked row', c.ink, c.accentWash],
      ['a picked row’s SKU and on hand', c.ink3, c.accentWash],
      ['PENDING in the warning', c.warnText, c.card],
      ['the offline banner', c.ink3, c.sunk],
      // The sheets.
      ['a chosen reason or member', c.paper, c.ink],
      ['an idle reason or member', c.ink, c.card],
      ['a refusal on the sheet', c.critText, c.card],
      ['the reason box placeholder', c.ink3, c.sunk],
      // The AI review.
      ['a review line’s Expected and AI confidence', c.ink3, c.card],
    ];
    for (const [what, fg, bg] of words) {
      expect(contrast(fg, bg), what).toBeGreaterThanOrEqual(AA_TEXT);
    }
    const marks: [string, string, string][] = [
      ['the count progress fill on its track', meterColor('ok', c), meterTrack(c)],
      ['the chosen segment’s ring on the track', c.ink3, c.sunk],
      ['the chosen segment’s ring on its card fill', c.ink3, c.card],
      ['a ticked box on a picked row', c.ink, c.accentWash],
      ['the high-confidence rail', c.accent, c.paper],
      ['the low-confidence rail', c.warnText, c.paper],
      ['the not-detected rail', c.ink3, c.paper],
    ];
    for (const [what, fg, bg] of marks) {
      expect(contrast(fg, bg), what).toBeGreaterThanOrEqual(AA_UI);
    }
  });

  // The camera chrome is the same in both modes.
  it('the AI scan’s camera bars', () => {
    const cam = cameraTokens(AI_SCAN);
    expect(contrast(cam.ink!, cam.surface!)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrast(cam.ink2!, cam.surface!)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrast(cam.ink!, cam.chip!)).toBeGreaterThanOrEqual(AA_TEXT); // Cancel
    expect(contrast(cam.chipBorder!, cam.surface!)).toBeGreaterThanOrEqual(AA_UI);
    expect(contrast(cam.reticle!, cam.surface!)).toBeGreaterThanOrEqual(AA_UI);
    // The shutter's ring on the bar, and its disc in the ring.
    expect(contrast(cam.ink!, cam.surface!)).toBeGreaterThanOrEqual(AA_UI);
    expect(contrast(cam.ink!, cam.chip!)).toBeGreaterThanOrEqual(AA_UI);
    // The hint over the live picture, on its scrim over white and over black.
    const [hex, alpha] = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/
      .exec(cam.scrim!)!
      .slice(1)
      .reduce<[string, number]>(
        (acc, v, i) =>
          i < 3 ? [acc[0] + Number(v).toString(16).padStart(2, '0'), acc[1]] : [acc[0], Number(v)],
        ['#', 0],
      );
    expect(contrast(cam.ink2!, over(hex, alpha, '#ffffff'))).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrast(cam.ink2!, over(hex, alpha, '#000000'))).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

// ── AI Scan follows the module; a failed scan says so plainly (B95, B89) ──

describe('AI Scan follows the AI Shelf Scan module, and a failed scan is a plain sentence', () => {
  const count = codeOnly(sourceOf(COUNT));
  const scan = codeOnly(sourceOf(AI_SCAN));

  it('the count screen leaves AI Scan out only when the saved module set says it is off', () => {
    expect(count).toContain('const aiScanOff = aiScanModuleOff(useEnabledModulesState());');
    expect(count).toMatch(
      /\{aiScanOff \? null : \(\s*<Pressable\s+onPress=\{\(\) => router\.push\(`\/cycle-count\/ai-scan\/\$\{header\.id\}`\)\}/,
    );
  });

  it('the AI scan screen says the recorded sentence and draws no camera while the module is off or unread', () => {
    expect(scan).toContain('aiScanModuleOff(modulesState)');
    expect(scan).toContain("openNotice.say('Not available', AI_SHELF_SCAN_NOT_ON, leave)");
    const screen = functionBody(AI_SCAN, 'AiScanScreen');
    expect(screen).toContain('if (!permission || !modulesState.read || moduleOff) {');
    expect(screen.indexOf('!modulesState.read')).toBeLessThan(screen.indexOf('<CameraView ref'));
  });

  it('a failed scan shows the server sentence or the fallback, never the status or the raw reply', () => {
    expect(scan).toContain('throw new Error(aiScanFailureMessage(text));');
    expect(scan).not.toContain('Scan failed (');
    expect(scan).toContain("'Scan failed'");
  });
});
