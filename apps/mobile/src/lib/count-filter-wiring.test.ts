import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  TOUCHABLE_TAG,
  attrText,
  parseTsx,
  tagOf,
  walkJsx,
  type JsxNode,
} from './__fixtures__/jsx-touch-audit';

/**
 * F14-6 WIRING PINS: the phone's filtered count (New count's Filter
 * inventory mode), Print count sheet on the count screen, and the count's
 * filter line under its title.
 *
 * The screens cannot render under this node test environment (app/ imports
 * native modules at load), so the wiring is pinned at source level, as
 * count-start-wiring.test.ts and cycle-count-screens-structure.test.ts pin
 * theirs. The rules themselves are pure and tested in count-filter.test.ts
 * and count-sheet-print.test.ts.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const NEW = 'app/cycle-count/new.tsx';
const FORM = 'src/components/count-filter-form.tsx';
const COUNT = 'app/cycle-count/[id].tsx';

const read = (rel: string) => readFileSync(path.join(MOBILE_ROOT, rel), 'utf8');

/** Source with comments stripped, so a comment cannot satisfy a pin. */
function codeOnly(src: string): string {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** Code with every whitespace run one space. */
const flat = (rel: string) => codeOnly(read(rel)).replace(/\s+/g, ' ');

function elements(rel: string, match: (el: JsxNode, sf: ReturnType<typeof parseTsx>) => boolean) {
  const sf = parseTsx(read(rel), rel);
  const els: JsxNode[] = [];
  walkJsx(sf, (el) => {
    if (match(el, sf)) els.push(el);
  });
  return { sf, els };
}

describe('New count: the Filter inventory mode', () => {
  const code = flat(NEW);

  it('offers Selected items and Filter inventory as a segmented switch, to someone who can start a count', () => {
    expect(code).toContain("const [mode, setMode] = React.useState<CountStartMode>('selection');");
    expect(code).toMatch(
      /\{managerOnly \? null : \( <View style=\{\[styles\.tabs, \{ backgroundColor: c\.sunk \}\]\}> <PickerTab label=\{COUNT_MODE_SELECTION_LABEL\} active=\{mode === 'selection'\} onPress=\{\(\) => setMode\('selection'\)\} \/> <PickerTab label=\{COUNT_MODE_FILTER_LABEL\} active=\{mode === 'filter'\} onPress=\{\(\) => setMode\('filter'\)\} \/> <\/View> \)\}/,
    );
  });

  // Review of #1032, finding 3: a role that arrives late, or a demotion, while Filter inventory is
  // chosen must not leave the person in the form with no switch.
  it('falls back to Selected items whenever the person cannot start a count', () => {
    expect(code).toContain("const filterMode = mode === 'filter' && !managerOnly;");
    expect(code).not.toMatch(/\{mode === 'filter' \?/);
    expect(code).not.toMatch(/mode === 'filter' \? COUNT_FILTER_NOTES_PLACEHOLDER/);
    expect(code).toContain('const filter = useCountFilter({ enabled: filterMode, managerOnly });');
  });

  it('the filter form replaces the picker in filter mode; the Counter and Notes serve both', () => {
    expect(code).toMatch(
      /\{filterMode \? \( <CountFilterForm filter=\{filter\} \/> \) : \( <> <ItemPicker selectedCount=\{picks\.length\} \/>/,
    );
    expect(code).toMatch(/\{managerOnly \? null : \( <CounterPicker/);
    expect(code).toContain(
      "placeholder={filterMode ? COUNT_FILTER_NOTES_PLACEHOLDER : 'e.g. Spot count · Rack 3'}",
    );
  });

  it('the footer starts the filtered count in filter mode, and keeps the selection Start count otherwise', () => {
    expect(code).toMatch(
      /\{filterMode \? \( <CountFilterStartBar filter=\{filter\} managerOnly=\{managerOnly\} onStart=\{startFiltered\} \/> \) : \( <Button block onPress=\{start\} disabled=\{busy \|\| picks\.length === 0 \|\| managerOnly\}/,
    );
  });

  it('a filtered start sends the Counter, its name for the alert, the notes and who is asking', () => {
    expect(code).toMatch(
      /function startFiltered\(\) \{ void filter\.start\(\{ notes, asked: counterAssignedTo\(counter, meId\), askedName: counterName, meId, \}\); \}/,
    );
    expect(code).toContain('onChange(o.isMe ? null : o.userId, o.name)');
    expect(code).toContain('setCounter(userId); setCounterName(name);');
  });
});

describe('the filter form', () => {
  const code = flat(FORM);

  it('reads its warehouses from the workspace and its books choice from the saved modules', () => {
    expect(code).toContain('useWorkspace()');
    expect(code).toContain("const booksOffered = modules.modules.has('books');");
    expect(code).toContain('retryWorkspace()');
  });

  it('asks nothing offline, with no warehouse or with a bad quantity (the plan decides)', () => {
    expect(code).toContain('const offline = isOfflineState(useNetworkState());');
    expect(code).toContain('countFilterPlan(draft, { booksOffered, offline })');
    // The read runs only for a request plan.
    expect(code).toContain("const request = plan?.kind === 'request' ? plan : null;");
    expect(code).toContain('if (!reqKey || !reqWarehouseId || !reqTypes || !orgId) return;');
  });

  it('drops a late answer: one for older filters, and one from a workspace left', () => {
    expect(code).toContain('if (seq !== seqRef.current) return;');
    expect(code).toContain('if (answer.organizationId !== orgId) return;');
  });

  it('never retries on its own: Try again is a tap, and Retry-After is never looped on', () => {
    expect(code).not.toMatch(/retry-?after/i);
    expect(code).not.toContain('setInterval');
    const { sf, els } = elements(
      FORM,
      (el, s) => tagOf(el, s) === 'Button' && attrText(el, 'onPress', s) === 'filter.retry',
    );
    expect(els).toHaveLength(1);
    expect(attrText(els[0]!, 'size', sf)).toBe('sm');
    expect(attrText(els[0]!, 'variant', sf)).toBe('outline');
  });

  it('starts once per tap with one kept key, and hands the alert to the count it opens', () => {
    expect(code).toContain('if (busyRef.current) return;');
    expect(code).toMatch(
      /const k = countFilterStartKey\(keyRef\.current, sig, randomRequestUuid\); keyRef\.current = k;/,
    );
    expect(code).toMatch(
      /await api<FilterStartResult>\('\/api\/v1\/cycle-counts', \{ method: 'POST', body: countFilterStartBody\(/,
    );
    const replace = code.indexOf("router.replace({ pathname: '/cycle-count/[id]', params: { id: res.id } });");
    const remember = code.indexOf('rememberFilterStartNotice(');
    expect(remember).toBeGreaterThan(-1);
    expect(replace).toBeGreaterThan(remember);
    // A failed start keeps the key (only a success or a change replaces it).
    expect(code).toMatch(/keyRef\.current = null; rememberFilterStartNotice\(/);
    expect(code).toContain("Alert.alert('Could not start count', failure.message);");
  });

  // Review of #1032, finding 1: released in a finally, busy came back while New count was still on
  // screen after a success, and a tap in those frames made a new key and a second count. Only a
  // failure gives Start count back, as the selection start does.
  it('after a success Start count stays off until the screen is gone; only a failure releases it', () => {
    const body = /async function start\(o: [\s\S]*?\n  \}\n/.exec(codeOnly(read(FORM)))?.[0] ?? '';
    expect(body).not.toBe('');
    expect(body).not.toContain('finally');
    expect(body.replace(/\s+/g, ' ')).toMatch(
      /\} catch \(e\) \{ busyRef\.current = false; setBusy\(false\); const failure = countFilterStartFailure\(e\);/,
    );
    expect(body.match(/busyRef\.current = false/g)).toHaveLength(1);
  });

  it('every choice is a radio button with its state, in a 44pt frame', () => {
    const { sf, els } = elements(FORM, (el, s) => TOUCHABLE_TAG.test(tagOf(el, s)));
    const radios = els.filter((el) => attrText(el, 'accessibilityRole', sf) === 'radio');
    expect(radios).toHaveLength(1);
    expect(attrText(radios[0]!, 'accessibilityState', sf)).toBe('{ checked: selected }');
    expect(code).toMatch(/chip: \{[^}]*minHeight: MIN_TAP/);
    for (const el of els) {
      expect(attrText(el, 'accessibilityRole', sf), el.getText(sf).slice(0, 60)).toBeDefined();
    }
  });

  it('the threshold is a numeric field named Units, its error said as an alert', () => {
    expect(code).toContain('keyboardType="number-pad"');
    expect(code).toContain('accessibilityLabel="Units"');
    expect(code).toMatch(/accessibilityRole="alert"[^>]*>\s*\{filter\.thresholdAlert\}/);
  });

  it('follows the Dynamic Type policy: no caps, no shrinking, rows stack at the largest sizes', () => {
    expect(code).not.toContain('maxFontSizeMultiplier');
    expect(code).not.toContain('adjustsFontSizeToFit');
    expect(code).not.toContain('allowFontScaling');
    expect(code).toContain('shouldStackRow(');
    expect(code).toContain('fontScaleKey(');
  });
});

describe('the count screen: its filter and Print count sheet', () => {
  const code = flat(COUNT);

  // Review of #1032, finding 2: a workspace switch cleared the scope but left the old filter line.
  it('clears the filter with the scope when the count on screen changes account or workspace', () => {
    expect(code).toContain('setScope(null); setCriteria(null);');
  });

  it("reads the count's filter with the header and says it under the title, by the filter's own warehouse", () => {
    expect(code).toMatch(/warehouse_id, assigned_to, notes, scope, filter_criteria,/);
    expect(code).toContain('setCriteria(parseCountFilterCriteria(ccRow.filter_criteria ?? null));');
    expect(code).toContain('countFilterLabel(criteria, warehouseNameById)');
    expect(code).not.toMatch(/countFilterLabel\([^)]*header/);
  });

  it('prints the sheet of an open count, the variance report of a closed one, through the share sheet', () => {
    expect(code).toContain('const printLabels = countSheetPrintLabels(isOpen);');
    expect(code).toMatch(
      /await exportAndShareReport\(\{ orgId, path: countSheetPrintPath\(countId, part\), format: 'pdf',/,
    );
    expect(code).toContain('Alert.alert(printLabels.failedTitle, describeCountSheetPrintError(e));');
    expect(code).toContain('if (printingRef.current) return;');
  });

  it('a count past one part offers each part, with the print-together sentence', () => {
    expect(code).toContain('const choices = countSheetPartChoices(lineTotal);');
    expect(code).toMatch(/ActionSheetIOS\.showActionSheetWithOptions\(\s*\{[^}]*message: COUNT_SHEET_PRINT_TOGETHER_COPY/);
  });

  it('the part count is the lines this phone read for the count, never a stored total', () => {
    expect(code).toContain('onPress={() => openPrint(lines.length)}');
  });

  it('Android says to print from the web', () => {
    expect(code).toContain("const canShareSheet = bookReportExportMode(Platform.OS) === 'share';");
    expect(code).toContain('{COUNT_SHEET_PRINT_ON_WEB_COPY}');
  });

  it("shows New count's alert once, for this count, with Print count sheet beside OK", () => {
    expect(code).toContain('const notice = takeFilterStartNotice(id);');
    expect(code).toMatch(/text: COUNT_START_PRINT_LABEL, onPress: \(\) => printRef\.current\(notice\.lineCount\)/);
  });
});
