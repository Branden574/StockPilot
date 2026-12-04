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
  it('reads them beside the lines, and a failed read is "failed", never an error for the pick', () => {
    expect(pick).toContain('void loadRacks(); try { const detail = await getOrderDetail(orderId);');
    expect(pick).toContain('const options = await getPickRackOptions(orderId);');
    expect(pick).toMatch(/catch \{ if \(seq !== racksRead\.current\) return; setRacks\('failed'\); setRackChoice\(\(prev\) => choicesAfterRead\(prev, 'failed'\)\); \}/);
  });

  it('says so in core\'s sentence when they cannot be read, and reads them again when the connection is back', () => {
    expect(pick).toContain("{racks === 'failed' ? ( <Body size={12.5} muted> {PICK_RACKS_UNAVAILABLE_COPY} </Body> ) : null}");
    expect(pick).toContain("if (!offline && racks === 'failed') void loadRacks();");
  });

  // Mutation caught: an old answer overwriting a newer one after an add.
  it('keeps only the newest read', () => {
    expect(pick).toContain('const seq = ++racksRead.current;');
    expect(pick.match(/if \(seq !== racksRead\.current\) return;/g)).toHaveLength(2);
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
    expect(pick.match(/const chosen = chosenPickRacks\(picks, rackChoice, optionsByLine\);/g)).toHaveLength(2);
  });

  // Mutation caught: a refused completion shown as a code, or not landing.
  it('a refused Complete is said in plain words, lands on its line, and reads the racks again', () => {
    expect(pick).toContain('const refusal = pickCompleteRefusal(e, picks);');
    expect(pick).toContain('if (refusal.rereadRacks) void loadRacks();');
    expect(pick).toContain(
      "Alert.alert('Could not complete picking', refusal.message, [ { text: 'OK', onPress: () => landOn(refusal.focus) }, ]);",
    );
  });

  it('no scan path: the chooser is tap only (no camera, no scanner)', () => {
    expect(chooser).not.toMatch(/expo-camera|BarcodeScanner|onBarcodeScanned|useCameraPermissions/);
  });

  // The Classic proof (glass-classic-pins.test.ts) covers files that read the
  // look; the chooser reads none, so it draws one look and needs no pin.
  it('the chooser reads no Liquid Glass branch of its own', () => {
    expect(chooser).not.toMatch(/\buseGlass\(\)/);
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
    expect(chooser).toContain('{pickRackQty(total)} of {pickRackQty(picking)} chosen');
  });

  it('never says "book" for a quantity', () => {
    expect(chooser).not.toMatch(/\bbook\b/i);
  });
});
