import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  DROPPED_LINE_COUNT_KEY,
  MAX_SCAN_LINES,
  droppedScanLinesSentence,
  readDroppedLineCount,
  scanDroppedNotice,
} from './po-import-scan-dropped';

/** The web's words (apps/web/src/lib/po-imports/scan-dropped.ts), word for word. */
const WEB_MANY =
  'Only the first 500 lines of this scan were kept. 37 more lines were read and left out, so this import is not the whole document. Add the rest another way, for example by scanning the remaining pages as a separate import.';
const WEB_ONE =
  'Only the first 500 lines of this scan were kept. 1 more line was read and left out, so this import is not the whole document. Add the rest another way, for example by scanning the remaining pages as a separate import.';

describe('the sentence is the web review page sentence', () => {
  it('plural', () => expect(droppedScanLinesSentence(37)).toBe(WEB_MANY));
  it('singular', () => expect(droppedScanLinesSentence(1)).toBe(WEB_ONE));
  it('the key and the limit are the web ones', () => {
    expect(DROPPED_LINE_COUNT_KEY).toBe('droppedLineCount');
    expect(MAX_SCAN_LINES).toBe(500);
  });
});

describe('readDroppedLineCount reads an untrusted shape: only a positive whole number counts', () => {
  const read = (v: unknown) => readDroppedLineCount({ droppedLineCount: v });
  it('positive whole numbers', () => {
    expect(read(1)).toBe(1);
    expect(read(37)).toBe(37);
  });
  it.each([0, -3, 2.5, NaN, Infinity, '37', null, undefined, true, [5], {}])('%s is 0', (v) => {
    expect(read(v)).toBe(0);
  });
  it('a missing key, and a parsed_json that is not an object, are 0', () => {
    expect(readDroppedLineCount({})).toBe(0);
    expect(readDroppedLineCount(null)).toBe(0);
    expect(readDroppedLineCount(undefined)).toBe(0);
    expect(readDroppedLineCount([{ droppedLineCount: 4 }])).toBe(0);
    expect(readDroppedLineCount('x')).toBe(0);
    expect(readDroppedLineCount(7)).toBe(0);
  });
});

describe('scanDroppedNotice: only for a scan, only when something was left out', () => {
  const json = { droppedLineCount: 37 };
  it('a scan with a count shows the sentence', () => {
    expect(scanDroppedNotice('scan', json)).toBe(WEB_MANY);
  });
  it.each(['pdf', 'csv', 'xlsx', 'SCAN', ''])('a %s import shows nothing even with a count', (t) => {
    expect(scanDroppedNotice(t, json)).toBeNull();
  });
  it('a scan with no count, or a bad one, shows nothing', () => {
    expect(scanDroppedNotice('scan', {})).toBeNull();
    expect(scanDroppedNotice('scan', { droppedLineCount: 0 })).toBeNull();
    expect(scanDroppedNotice('scan', { droppedLineCount: '9' })).toBeNull();
    expect(scanDroppedNotice('scan', null)).toBeNull();
  });
});

describe('po-import/[id].tsx wiring', () => {
  const screen = readFileSync(path.resolve(__dirname, '../../app/po-import/[id].tsx'), 'utf8');
  it('takes the notice from the review read that already brings parsed_json, no new column or read', () => {
    expect(screen).toMatch(/scanDroppedNotice\(r\.source_type as string, r\.parsed_json\)/);
    expect(screen.match(/parsed_json/g)!.length).toBeLessThanOrEqual(6);
  });
  it('shows it as an alert above the parsed lines', () => {
    expect(screen).toMatch(/header\.dropped_notice \? \(/);
    const at = screen.indexOf('header.dropped_notice ? (');
    expect(screen.slice(at, at + 200)).toMatch(/accessibilityRole="alert"/);
  });
});
