import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Sports variant extraction (Task 13).
 *
 * These drive the REAL `extractPoFromMedia` with a stubbed model response, so
 * the assertions cover the whole post-parse path the scan route uses: JSON
 * round-trip → defensive normalization → the (NEW)+ISBN dedupe. That matters
 * because the normalizer rebuilds every line from a WHITELIST — a field it
 * does not name is silently dropped no matter what the model returned.
 */

const { mockClaudeJson } = vi.hoisted(() => ({ mockClaudeJson: vi.fn() }));

vi.mock('@/lib/ai/claude', () => ({ claudeGenerateJsonString: mockClaudeJson }));
vi.mock('@/lib/ai/provider', () => ({ resolveAiProvider: () => 'claude' }));
vi.mock('@/lib/env', () => ({
  env: {
    ANTHROPIC_API_KEY: 'test-key',
    ANTHROPIC_PO_SCAN_MODEL: 'claude-sonnet-5',
    GEMINI_API_KEY: '',
    GEMINI_MODEL: 'gemini-2.0-flash',
  },
}));

import {
  IMPORT_MAPPING_CONFIDENCE_THRESHOLD,
  lineNeedsMappingConfirmation,
} from '@stockpilot/core';

import { ServiceError } from '@/server/services/context';

import { extractPoFromMedia, MAX_SCAN_TEXT_LEN, PO_SCHEMA } from './extract';

const MEDIA = [{ base64: 'AAAA', mimeType: 'image/jpeg' }];

/** Feeds the extractor a raw model payload as a JSON STRING, as the API does. */
function respond(payload: Record<string, unknown>) {
  mockClaudeJson.mockResolvedValue(JSON.stringify(payload));
}

function po(lines: Array<Record<string, unknown>>) {
  return {
    poNumber: 'PO-77',
    vendorName: 'Team Outfitters',
    vendorAddress: '',
    orderDate: '2026-07-27',
    expectedDate: '',
    subtotal: 0,
    tax: 0,
    freight: 0,
    grandTotal: 0,
    overallConfidence: 0.95,
    lines,
  };
}

function baseLine(extra: Record<string, unknown> = {}) {
  return {
    lineNumber: 1,
    description: 'Falcons Home Jersey',
    vendorSku: 'FHJ-2026',
    quantity: 3,
    uom: 'EA',
    unitPrice: 42,
    lineTotal: 126,
    lineType: 'inventory',
    confidence: 0.94,
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('extractPoFromMedia — variant fields survive the normalizer', () => {
  it('carries every variant field through the whitelist rebuild', async () => {
    respond(
      po([
        baseLine({
          size: '10.5',
          sizeSystem: 'us_mens',
          width: '2E',
          colorway: 'Black/White',
          jerseyNumber: '07',
          playerName: 'J. Stone',
          groupHint: 'Nike Pegasus 41 FD2722',
          mappingConfidence: 0.72,
        }),
      ]),
    );

    const out = await extractPoFromMedia(MEDIA);
    const l = out.lines[0]!;

    expect(l.size).toBe('10.5');
    // The one normalization we DO apply: the size SYSTEM is an enumerator.
    expect(l.sizeSystem).toBe('US_MENS');
    expect(l.width).toBe('2E');
    expect(l.colorway).toBe('Black/White');
    expect(l.jerseyNumber).toBe('07');
    expect(l.playerName).toBe('J. Stone');
    expect(l.groupHint).toBe('Nike Pegasus 41 FD2722');
    expect(l.mappingConfidence).toBe(0.72);
  });

  it('keeps a leading-zero jersey number as a STRING end to end', async () => {
    respond(
      po([
        baseLine({ lineNumber: 1, jerseyNumber: '07' }),
        baseLine({ lineNumber: 2, jerseyNumber: '00', description: 'Jersey 00' }),
        baseLine({ lineNumber: 3, jerseyNumber: '0', description: 'Jersey 0' }),
      ]),
    );

    const out = await extractPoFromMedia(MEDIA);

    expect(out.lines.map((l) => l.jerseyNumber)).toEqual(['07', '00', '0']);
    for (const l of out.lines) expect(typeof l.jerseyNumber).toBe('string');
  });

  it('never coerces a numeric jerseyNumber into the field (7 is not 07)', async () => {
    // A model that ignores the "as text" instruction must NOT produce a
    // silently-wrong number: the value is dropped, not cast.
    respond(po([baseLine({ jerseyNumber: 7 })]));

    const out = await extractPoFromMedia(MEDIA);

    expect(out.lines[0]!.jerseyNumber).toBe('');
  });

  it('missing stays missing — absent variant fields become empty, never invented', async () => {
    respond(po([baseLine()]));

    const out = await extractPoFromMedia(MEDIA);
    const l = out.lines[0]!;

    expect(l.size).toBe('');
    expect(l.sizeSystem).toBe('');
    expect(l.width).toBe('');
    expect(l.colorway).toBe('');
    expect(l.jerseyNumber).toBe('');
    expect(l.playerName).toBe('');
    expect(l.groupHint).toBe('');
    // The GATE is not a "missing value" — an absent mapping confidence is no
    // confidence at all, never "no opinion" (which read as nothing-to-confirm
    // and switched the confirmation step off for the line).
    expect(l.mappingConfidence).toBe(0);
  });

  it('trims whitespace but preserves the printed size characters', async () => {
    respond(po([baseLine({ size: '  XL  ', playerName: '  J. Stone ' })]));

    const out = await extractPoFromMedia(MEDIA);

    expect(out.lines[0]!.size).toBe('XL');
    expect(out.lines[0]!.playerName).toBe('J. Stone');
  });

  it('clamps mappingConfidence to 0..1 and reads a non-numeric one as ZERO', async () => {
    respond(
      po([
        baseLine({ lineNumber: 1, mappingConfidence: 1.4 }),
        baseLine({ lineNumber: 2, mappingConfidence: -3 }),
        baseLine({ lineNumber: 3, mappingConfidence: 'high' }),
        baseLine({ lineNumber: 4, mappingConfidence: null }),
      ]),
    );

    const out = await extractPoFromMedia(MEDIA);

    expect(out.lines.map((l) => l.mappingConfidence)).toEqual([1, 0, 0, 0]);
  });

  it('does not regress the (NEW)+ISBN $0 dedupe when variant fields are present', async () => {
    respond(
      po([
        baseLine({
          lineNumber: 1,
          description: 'Persepolis',
          vendorSku: 'N/A',
          unitPrice: 106.5,
          quantity: 10,
        }),
        baseLine({
          lineNumber: 2,
          description: '(NEW)PERSEPOLIS',
          vendorSku: '9780375714573',
          unitPrice: 0,
          lineTotal: 0,
          quantity: 10,
        }),
      ]),
    );

    const out = await extractPoFromMedia(MEDIA);

    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]!.description).toBe('Persepolis');
    expect(out.lines[0]!.vendorSku).toBe('9780375714573');
  });
});

describe('PO extraction prompt — anti-invention discipline', () => {
  it('tells the model never to invent a serial, number, size, quantity, SKU, team or player', async () => {
    respond(po([baseLine()]));
    await extractPoFromMedia(MEDIA);

    const system = (mockClaudeJson.mock.calls[0]![0] as { system: string }).system;
    expect(system).toMatch(/[Nn]ever invent/);
    expect(system).toMatch(/jersey number/i);
    expect(system).toMatch(/missing value must stay missing/i);
    expect(system).toMatch(/mappingConfidence/);
  });

  it('leaves the model enough output budget for the wider line shape', async () => {
    // Eight more keys per line shrinks how many lines fit in one response. A
    // 40-line book PO used to fit in 4096 and must still fit, or it fails as
    // "AI returned non-JSON" on a truncated payload.
    respond(po([baseLine()]));
    await extractPoFromMedia(MEDIA);

    const { maxTokens } = mockClaudeJson.mock.calls[0]![0] as { maxTokens: number };
    expect(maxTokens).toBeGreaterThanOrEqual(8192);
  });

  it('declares every variant field in the schema handed to the model', async () => {
    respond(po([baseLine()]));
    await extractPoFromMedia(MEDIA);

    const schema = (mockClaudeJson.mock.calls[0]![0] as { schema: Record<string, unknown> })
      .schema as {
      properties: { lines: { items: { properties: Record<string, { type: string }> } } };
    };
    const props = schema.properties.lines.items.properties;

    for (const key of [
      'size',
      'sizeSystem',
      'width',
      'colorway',
      'jerseyNumber',
      'playerName',
      'groupHint',
      'mappingConfidence',
    ]) {
      expect(props[key]).toBeDefined();
    }
    // The jersey number MUST be declared as a string, or the model returns 7
    // for "07" before our normalizer ever sees it.
    expect(props.jerseyNumber!.type).toBe('string');
    expect(props.mappingConfidence!.type).toBe('number');
  });
});

// ---------------------------------------------------------------------------
// Final-review wave C: mappingConfidence is the GATE, so a model that simply
// omits it must not be able to switch the gate off.
// ---------------------------------------------------------------------------

describe('mappingConfidence is required of the model', () => {
  it('is in the line schema’s required list', () => {
    const required = (
      PO_SCHEMA.properties.lines.items as { required: readonly string[] }
    ).required;
    expect(required).toContain('mappingConfidence');
  });

  it('defaults conservative LOW, so an omitted value still routes a sports line to review', async () => {
    respond(po([baseLine({ jerseyNumber: '12' })]));
    const out = await extractPoFromMedia(MEDIA);
    const l = out.lines[0]!;
    expect(l.mappingConfidence).toBe(0);
    expect(l.mappingConfidence).toBeLessThan(IMPORT_MAPPING_CONFIDENCE_THRESHOLD);
    expect(lineNeedsMappingConfirmation({
      mapping_confidence: l.mappingConfidence,
      jersey_number: l.jerseyNumber,
    })).toBe(true);
  });

  it('leaves an ordinary non-sports line approvable at the same default', async () => {
    respond(po([baseLine()]));
    const out = await extractPoFromMedia(MEDIA);
    const l = out.lines[0]!;
    expect(
      lineNeedsMappingConfirmation({ mapping_confidence: l.mappingConfidence }),
    ).toBe(false);
  });
});

describe('extractPoFromMedia: apparel names a size run can group', () => {
  it('drops the leading count and moves the size to the end on inventory lines', async () => {
    // The invoice shape seen 2026-08-20: "<qty> - <size> : <colour>". The
    // scan also reads each line's size into its own field.
    respond(
      po([
        baseLine({
          lineNumber: 1,
          description: '25 - Small : Carolina Blue, Carolina Blue',
          quantity: 25,
          size: 'Small',
        }),
        baseLine({
          lineNumber: 2,
          description: '30 - Medium : Carolina Blue, Carolina Blue',
          quantity: 30,
          size: 'Medium',
        }),
        baseLine({ lineNumber: 3, description: 'Setup charge', lineType: 'fee', quantity: 1 }),
      ]),
    );

    const out = await extractPoFromMedia(MEDIA);

    expect(out.lines.map((l) => l.description)).toEqual([
      'Carolina Blue, Carolina Blue - S',
      'Carolina Blue, Carolina Blue - M',
      'Setup charge',
    ]);
  });

  it('never makes a description longer than the scan bound', async () => {
    // 499 printed characters; moving the size would make 501.
    const printed = `S:${'B'.repeat(497)}`;
    respond(po([baseLine({ description: printed, quantity: 4, size: 'S' })]));

    const out = await extractPoFromMedia(MEDIA);

    expect(out.lines[0]!.description).toBe(printed);
    expect(out.lines[0]!.description.length).toBeLessThanOrEqual(MAX_SCAN_TEXT_LEN);
  });

  it('keeps the printed words when the line printed no size, or is a book', async () => {
    respond(
      po([
        // A title whose first part reads as a size, on a line with no size.
        baseLine({ lineNumber: 1, description: 'M: Son of the Century', quantity: 2 }),
        // A number joined to the name by a hyphen, equal to the quantity.
        baseLine({ lineNumber: 2, description: '3-Ring Binder, 1 inch', quantity: 3 }),
        // A book (its vendor number is an ISBN) the scan read a size for.
        baseLine({
          lineNumber: 3,
          description: 'M: Son of the Century',
          quantity: 2,
          vendorSku: '9780000000019',
          size: 'M',
        }),
      ]),
    );

    const out = await extractPoFromMedia(MEDIA);

    expect(out.lines.map((l) => l.description)).toEqual([
      'M: Son of the Century',
      '3-Ring Binder, 1 inch',
      'M: Son of the Century',
    ]);
  });
});

describe('extractPoFromMedia: a page that is not a purchase order', () => {
  it('is refused with the sentence written for the person, as a ServiceError the scan route answers as it is', async () => {
    respond({ ...po([]), overallConfidence: 0.1 });
    const err = await extractPoFromMedia(MEDIA).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err).toMatchObject({
      code: 'validation_error',
      message:
        "This doesn't look like a purchase order — try a clearer photo of the full document.",
    });
  });

  it('still reads a page with no lines when the model is confident it is a purchase order', async () => {
    respond({ ...po([]), overallConfidence: 0.3 });
    const out = await extractPoFromMedia(MEDIA);
    expect(out.lines).toEqual([]);
  });
});

/**
 * A scan keeps at most MAX_SCAN_LINES lines. What it cut is counted and kept
 * with the import (parsed_json.droppedLineCount) so the review page can say
 * so; a count the document's own text put there is never believed.
 */
describe('extractPoFromMedia: lines past the limit', () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      baseLine({ lineNumber: i + 1, description: `Item ${i + 1}`, vendorSku: `SKU-${i + 1}` }),
    );

  it('counts the lines it left out', async () => {
    respond(po(many(700)));
    const out = await extractPoFromMedia(MEDIA);
    expect(out.lines).toHaveLength(500);
    expect(out.droppedLineCount).toBe(200);
  });

  it('records nothing when every line fits, at the limit and below', async () => {
    for (const n of [499, 500]) {
      respond(po(many(n)));
      const out = await extractPoFromMedia(MEDIA);
      expect(out.lines).toHaveLength(n);
      expect('droppedLineCount' in out).toBe(false);
    }
  });

  it('counts one line over', async () => {
    respond(po(many(501)));
    expect((await extractPoFromMedia(MEDIA)).droppedLineCount).toBe(1);
  });

  it('ignores a count the model wrote itself', async () => {
    respond({ ...po(many(3)), droppedLineCount: 999 });
    const out = await extractPoFromMedia(MEDIA);
    expect('droppedLineCount' in out).toBe(false);
    respond({ ...po(many(600)), droppedLineCount: 5 });
    expect((await extractPoFromMedia(MEDIA)).droppedLineCount).toBe(100);
  });
});
