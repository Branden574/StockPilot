import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * CALL-SITE PINS for "the picker chooses the rack" on the phone (0495/0496).
 * The digital pick and its rack chooser import native modules, so vitest
 * cannot render them; every decision lives in lib/pick-racks.ts and
 * lib/pick-completion.ts (tested on their own), and these keep the screen
 * wired to them, each naming the mutation it catches. The chooser's words are
 * pinned to the web chooser's, so the two say the same thing.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const REPO_ROOT = path.resolve(MOBILE_ROOT, '../..');
const read = (file: string) => readFileSync(path.join(MOBILE_ROOT, file), 'utf8');

/** Source with comments stripped, so a comment cannot satisfy a pin. */
function codeOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}
/** Whitespace collapsed, so a reformat cannot break a pin. */
const squeeze = (s: string) => s.replace(/\s+/g, ' ');

const pick = squeeze(codeOnly(read('src/components/digital-pick.tsx')));
const chooser = squeeze(codeOnly(read('src/components/pick-rack-chooser.tsx')));
const webChooser = squeeze(
  readFileSync(path.join(REPO_ROOT, 'apps/web/src/components/orders/pick-rack-chooser.tsx'), 'utf8'),
);

describe('the digital pick reads the racks, and the pick never depends on them', () => {
  // Mutation caught: the racks read as part of the lines (a failed read would
  // stop the pick), or not read at all.
  // What each read does to the screen is pickRacksReducer's, tested in
  // pick-rack-session.test.ts; these keep the screen on it.
  it('reads them beside the lines, into the one reducer; a failed read is an event, never an error for the pick', () => {
    expect(pick).toContain('void loadRacks(); try { const detail = await getOrderDetail(orderId);');
    expect(pick).toContain('React.useReducer( pickRacksReducer, PICK_RACKS_SESSION_START, );');
    expect(pick).toContain(
      "const options = await getPickRackOptions(orderId); if (seq !== racksRead.current) return false; dispatchRacks({ type: 'read_ok', options }); return true;",
    );
    expect(pick).toContain(
      "catch { if (seq !== racksRead.current) return false; dispatchRacks({ type: 'read_failed' }); return false; }",
    );
  });

  // Mutation caught: core's "taken from its racks in the usual order" over a
  // kept choice that will be sent (racksUnavailableSentence, tested in
  // pick-rack-session.test.ts).
  it('says so with Tap to retry, in the sentence for what will happen, and reads them again only when the connection comes back', () => {
    expect(pick).toContain(
      '{racksUnavailable(racksSession) ? ( <View style={{ gap: 2 }}> <Body size={12.5} muted> {racksUnavailableSentence(racksSession, pickLines())} </Body> <Pressable onPress={() => void loadRacks()}',
    );
    expect(pick).not.toContain('{PICK_RACKS_UNAVAILABLE_COPY}');
    expect(pick).toContain(
      'const reread = rereadOnReconnect(wasOffline.current, offline, racksSession.read); wasOffline.current = offline; if (reread) void loadRacks();',
    );
  });

  it('the racks drawn, confirmed and checked are the session\'s; a typed quantity and a choice go through it', () => {
    expect(pick).toContain('() => racksByLine(racksOnScreen(racksSession)),');
    expect(pick).toContain('pickCompletionRacks(picks, racksForConfirm(racksSession), rackChoice),');
    expect(pick).toContain('onChangeText={(t) => typeQuantity(line, t)}');
    expect(pick).toContain("dispatchRacks({ type: 'quantity', lineId: line.id,");
    expect(pick).toContain("onChange={(next) => dispatchRacks({ type: 'choose', lineId: line.id, state: next })}");
    expect(pick).toContain("dispatchRacks({ type: 'sent' });");
  });

  // Mutation caught: an old answer overwriting a newer one after an add.
  it('keeps only the newest read', () => {
    expect(pick).toContain('const seq = ++racksRead.current;');
    expect(pick.match(/if \(seq !== racksRead\.current\) return false;/g)).toHaveLength(2);
  });
});

describe('each line shows its racks, and the choice goes with Complete', () => {
  it('a line with racks draws the chooser with what the line takes (min of entered and owed)', () => {
    expect(pick).toContain('const lineRacks = optionsByLine.get(line.id) ?? [];');
    expect(pick).toMatch(/\{lineRacks\.length > 0 \? \( <PickRackChooser itemName=\{orderLineItemName\(line\.item\)\} options=\{lineRacks\} picking=\{linePicking\(line\)\} state=\{rackChoice\[line\.id\]\}/);
    expect(pick).toContain('picking: linePicking(l),');
  });

  // Mutation caught: racks sent unchecked, or Complete sending without them.
  it('Complete checks the choice and sends it in the route body', () => {
    expect(pick).toContain('await transitionOrder(orderId, pickCompleteBody(chosen.racks));');
    expect(pick).not.toContain("transitionOrder(orderId, { action: 'complete_picking' })");
    // The check before sending (in the confirmation and again at Complete)
    // reads nothing, so it never says the racks shown are up to date: it takes
    // no say in that (chosenPickRacks has no such argument).
    expect(pick.match(/const chosen = chosenPickRacks\(picks, rackChoice, optionsByLine\);/g)).toHaveLength(2);
    expect(pick.match(/chosenPickRacks\(/g)).toHaveLength(2);
  });

  // Mutation caught: a refused completion shown as a code, or not landing; or
  // "the racks shown are up to date" said before (or without) the re-read.
  it('a refused Complete is said in plain words, lands on its line, and reads the racks again first', () => {
    expect(pick).toContain('const refusal = pickCompleteRefusal(e, picks);');
    expect(pick).toContain('const refreshed = refusal.rereadRacks ? await loadRacks() : false;');
    expect(pick).toContain(
      "Alert.alert( 'Could not complete picking', refreshed ? refusal.message : refusal.unrefreshedMessage, [{ text: 'OK', onPress: () => landOn(refusal.focus, rackChoice) }], );",
    );
    // No answer from the server: never the network text (pickCompleteRefusal
    // gives the connection sentence; nothing here reads e.message itself).
    const complete = pick.slice(pick.indexOf('async function complete() {'), pick.indexOf('function onCompleteClick() {'));
    expect(complete).toContain('} catch (e) { const refusal = pickCompleteRefusal(e, picks);');
    expect(complete).not.toContain('e.message');
    // A split lands on the rack that gives more than it holds, else its first
    // ticked rack (rackToLandOn, tested in pick-rack-session.test.ts); the
    // check before sending names that rack.
    expect(pick).toContain(
      'const rack = rackToLandOn( choices[focus.lineId], optionsByLine.get(focus.lineId) ?? [], focus.locationId, ); if (rack) rackInputs.current[focus.lineId]?.[rack]?.focus();',
    );
    expect(
      pick.split(
        "landOn({ lineId: chosen.lineId, on: 'racks', locationId: chosen.locationId }, rackChoice)",
      ).length - 1,
    ).toBe(2);
  });

  // Mutation caught: Complete sent twice (two taps, or the confirmation's
  // button and a second tap), or a guard never released.
  it('Complete runs through the guard: send once, released when it ends', () => {
    expect(pick).toContain('const gate = completeGate(); if (!gate.send()) return;');
    expect(pick).toContain('} finally { setCompleting(false); gate.done(); }');
  });

  it('no scan path: the chooser is tap only (no camera, no scanner)', () => {
    expect(chooser).not.toMatch(/expo-camera|BarcodeScanner|onBarcodeScanned|useCameraPermissions/);
  });

  // The Classic proof (glass-classic-pins.test.ts) covers files that read the
  // look; the chooser reads none, so it draws one look and needs no pin.
  it('the chooser reads no Liquid Glass branch of its own', () => {
    expect(chooser).not.toMatch(/\buseGlass\(\)/);
  });

  // The web chooser's keyboard rule, for VoiceOver (chooserFocusAfter and
  // totalAnnouncement are tested in pick-rack-session.test.ts).
  it('VoiceOver: focus moves after Split and Use suggested; an unticked quantity is dimmed; the total is said on iOS', () => {
    expect(chooser).toContain('const target = chooserFocusAfter(want, view?.effective, ordered, canSplit);');
    expect(chooser).toContain("if (node) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');");
    expect(chooser).toContain("focusAfter.current = 'split'; onChange(splitFrom(takes));");
    expect(chooser).toContain("focusAfter.current = 'suggested'; onChange(undefined);");
    expect(chooser).toContain('accessibilityState={{ disabled: disabled || !selected }}');
    // The rack controls carry their roles and states (React Native on iOS
    // says "radio button" / "checkbox" and checked in the element's value).
    expect(chooser).toContain(
      'accessibilityRole="radio" accessibilityLabel={`${spokenPlace(o)}, ${holds}`} accessibilityState={{ checked: on, disabled: off }}',
    );
    expect(chooser).toContain(
      'accessibilityRole="checkbox" accessibilityLabel={`${spokenPlace(o)}, holds ${pickRackQty(o.quantity)}`} accessibilityState={{ checked: selected, disabled }}',
    );
    expect(chooser).toContain(
      "if (say && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(say);",
    );
  });
});

describe("the chooser says what the web chooser says, word for word", () => {
  it.each([
    'Enter a quantity, then choose the rack to take it from.',
    'Suggested',
    ' · holds {',
    'and {more} more',
    'Split across racks',
    'Use suggested',
    ', not enough on its own',
    'Quantity from ${placeLabel}',
    'placeholder="Qty"',
    'Left alone, this line is taken in the usual order, which can include places not listed here. Choose a rack to take it from one you know.',
    'pickRacksUnlistedSentence(',
  ])('%s', (words) => {
    expect(webChooser).toContain(words);
    expect(chooser).toContain(words);
  });

  it('"Take N of <item> from", "Holds N" and "N of M chosen" as on the web', () => {
    expect(webChooser).toContain('Take {qty(picking)} of {itemName} from');
    expect(chooser).toContain('Take {pickRackQty(picking)} of {itemName} from');
    expect(webChooser).toContain('`Holds ${qty(o.quantity)}`');
    expect(chooser).toContain('`Holds ${pickRackQty(o.quantity)}`');
    expect(webChooser).toContain('{qty(total)} of {qty(picking)} chosen');
    expect(chooser).toContain('`${pickRackQty(view.total)} of ${pickRackQty(picking)} chosen`');
  });

  it('never says "book" for a quantity', () => {
    expect(chooser).not.toMatch(/\bbook\b/i);
  });
});

// The simulator walk's findings on the chooser (F8, F9, F10).
describe('the chooser after the first simulator walk', () => {
  it('"Split across racks" only when the item is on more than one listed rack (splitOffered)', () => {
    expect(chooser).toContain('const canSplit = splitOffered(ordered);');
    expect(chooser).toContain("{effective?.mode !== 'split' && canSplit ? ( <ChooserAction ref={splitButton}");
  });

  // The styles themselves are pinned in pick-rack-layout.test.ts; these keep
  // the chooser on them (walk-r2 N1: flexBasis on a row did not stack).
  it('largest text: the heading and each split row take their stacked styles', () => {
    expect(chooser).toContain('const stacked = shouldStackRow(useWindowDimensions().fontScale);');
    expect(chooser).toContain('const headingRow = headingRowStyles(stacked);');
    expect(chooser).toContain('const splitRow = splitRowStyles(stacked, CHECKBOX_SIZE);');
    expect(chooser).toContain(
      '<View style={headingRow.row}> <Body size={12.5} style={headingRow.heading}> Take {pickRackQty(picking)} of {itemName} from </Body> <View style={headingRow.actions}>',
    );
    expect(chooser).toContain('testID="pick-rack-split-row" style={splitRow.row}');
    expect(chooser).toContain(
      "style={[ { minHeight: MIN_TAP, flexDirection: 'row', alignItems: 'center', gap: 10 }, splitRow.label, ]}",
    );
    expect(chooser).toContain('style={{ ...splitRow.field, minWidth: PICK_QTY_FIELD_MIN_WIDTH,');
    expect(chooser).not.toContain('flexBasis');
  });

  it('at rest the racks are a plain list: no ring until a quantity is entered', () => {
    const resting = chooser.slice(
      chooser.indexOf('if (!choice || !(picking > 0)) {'),
      chooser.indexOf('const { suggestion, suggestedIds'),
    );
    expect(resting).toContain("testID={plain ? 'pick-rack-plain' : 'pick-rack-resting'}");
    expect(resting).not.toContain('<Ring');
    expect(resting).not.toContain('CheckboxMark');
  });
});

// An item on more than one line of the order (core sameItemLineIds, merged on
// the web in #754): the phone shows the web's plain list. What is sent, what
// holds the update pop-up and what the confirmation says are tested in
// pick-rack-session.test.ts.
describe('an item on more than one line: the plain list, whatever is entered', () => {
  it('the screen works the lines out over all the order\'s lines, by item_id as the web does', () => {
    expect(pick).toContain('itemId: l.item_id ?? l.item?.id ?? null,');
    expect(pick).toContain('const sameItem = sameItemLines(pickLines());');
    expect(pick).toContain('choice={!sameItem.has(line.id)}');
  });

  // Mutation caught: the plain list with no reason, so a picker cannot tell
  // why this line has no rack choice.
  it('the plain list says why, under the list', () => {
    expect(chooser).toContain(
      '{plain ? ( <Body size={12} color={c.ink3} testID="pick-rack-same-item"> {PICK_RACK_SAME_ITEM_COPY} </Body> ) : null}',
    );
  });
});

// A choice a new read dropped (reducer and choiceDropped tested in
// pick-rack-session.test.ts): the line says so under its heading.
describe('a dropped choice is said on its line', () => {
  it('the screen passes it per line, and the chooser says it under the heading', () => {
    expect(pick).toContain('choiceDropped={choiceDropped(racksSession, line.id)}');
    expect(chooser).toContain(
      '{choiceDropped ? ( <Body size={12} color={c.ink3} testID="pick-rack-choice-dropped"> {PICK_RACK_CHOICE_DROPPED_COPY} </Body> ) : null}',
    );
  });

  it('with no choice the chooser stays the list, with no hint and no "Suggested", and draws no controls', () => {
    expect(chooser).toContain(
      'const view = choice && ordered.length > 0 && picking > 0 ? chooserView(ordered, picking, state) : null;',
    );
    expect(chooser).toContain('if (!choice || !(picking > 0)) { const plain = !choice;');
    expect(chooser).toContain(
      '{plain ? null : ( <Body size={12} color={c.ink3}> Enter a quantity, then choose the rack to take it from. </Body> )}',
    );
    expect(chooser).toContain('{!plain && i === 0 && firstSuggested ? (');
    // The web's plain list, for comparison.
    expect(webChooser).toContain('if (!choice || !(picking > 0)) { const plain = !choice;');
    expect(webChooser).toContain("data-testid={plain ? 'pick-rack-plain' : 'pick-rack-resting'}");
  });
});

describe('a failed save or load says the sentence for it, never the raw error text', () => {
  // Mutation caught: e.message back on screen, which with no answer from the
  // server is the network library's text ("fetch failed: UnexpectedException:
  // ... (at ExpoModulesCore/Promise.swift:56)"). The sentences are
  // pickLineSaveSentence / pickLinesLoadSentence, tested in pick-racks.test.ts.
  it('the lines that did not load', () => {
    expect(pick).toContain('} catch (e) { setError(pickLinesLoadSentence(e)); }');
  });
  it('a line that did not save', () => {
    expect(pick).toContain("Alert.alert('Could not save pick', pickLineSaveSentence(e));");
  });
  it('no e.message reaches the screen', () => {
    expect(pick).not.toMatch(/e instanceof Error \? e\.message/);
  });
});
