// Re-pinned by web/gate-canary-min-all
// Re-pinned by web/gate-canary-min-writes
import { describe, expect, it } from 'vitest';

import { GATE_STAGES, MIN_GATE_STAGE, classifyGateHeader } from './gate-canary';

/**
 * The gate canary's reading of the X-SP-Gate header: one case for each row of
 * the header table (the Data API's pre-request function says its stage word,
 * a flag after it when its premise check fails, nothing when it is not
 * loaded). The expected stage is the constant MIN_GATE_STAGE.
 */

describe('MIN_GATE_STAGE', () => {
  it('is one of the stage words, weakest first', () => {
    expect(GATE_STAGES).toEqual(['report', 'writes', 'all']);
    expect(GATE_STAGES).toContain(MIN_GATE_STAGE);
  });

  it('ships at all (the deployer raises it after each database stage is pushed)', () => {
    expect(MIN_GATE_STAGE).toBe('all');
  });

  it('the default expectation: report and writes are below, all is ok', () => {
    expect(classifyGateHeader('report', 200)).toEqual({ kind: 'below', stage: 'report' });
    expect(classifyGateHeader('writes', 200)).toEqual({ kind: 'below', stage: 'writes' });
    expect(classifyGateHeader('all', 200)).toEqual({ kind: 'ok', stage: 'all' });
  });
});

describe('classifyGateHeader', () => {
  it.each([
    ['report', 'report', 'report'],
    ['report', 'writes', 'writes'],
    ['report', 'all', 'all'],
    ['writes', 'writes', 'writes'],
    ['writes', 'all', 'all'],
    ['all', 'all', 'all'],
  ] as const)('expects %s: the word %s at or above it is ok', (min, word, stage) => {
    expect(classifyGateHeader(word, 200, min)).toEqual({ kind: 'ok', stage });
  });

  it.each([
    ['writes', 'report'],
    ['all', 'report'],
    ['all', 'writes'],
  ] as const)('expects %s: the earlier word %s is below', (min, word) => {
    expect(classifyGateHeader(word, 200, min)).toEqual({ kind: 'below', stage: word });
  });

  it('the word off (the kill switch) is below whatever is expected', () => {
    expect(classifyGateHeader('off', 200, 'report')).toEqual({ kind: 'below', stage: 'off' });
  });

  it.each([null, '', '   '])('no header (%j) on an answer is absent', (value) => {
    expect(classifyGateHeader(value, 200)).toEqual({ kind: 'absent' });
    expect(classifyGateHeader(value, 204)).toEqual({ kind: 'absent' });
  });

  it.each(['catalog', 'blind', 'error'] as const)('a stage with the flag %s is flagged', (flag) => {
    expect(classifyGateHeader(`report;${flag}`, 200)).toEqual({ kind: 'flagged', stage: 'report', flag });
    expect(classifyGateHeader(`all;${flag}`, 200, 'report')).toEqual({ kind: 'flagged', stage: 'all', flag });
  });

  it('a flag is an alarm even below the expected stage', () => {
    expect(classifyGateHeader('report;blind', 200, 'all').kind).toBe('flagged');
  });

  it.each(['REPORT', 'nonsense', 'report;', 'report;other', 'report;catalog;x', 'writes;'])(
    'a value the code does not know (%j) is unknown',
    (value) => {
      expect(classifyGateHeader(value, 200).kind).toBe('unknown');
    },
  );

  it('the value is cut to 40 characters in the answer', () => {
    const s = classifyGateHeader('x'.repeat(100), 200);
    expect(s).toEqual({ kind: 'unknown', value: 'x'.repeat(40) });
  });

  it.each([301, 400, 401, 403, 404, 406, 429])(
    'a %i answer with no header is refused (the probe itself was not answered), never absent',
    (status) => {
      expect(classifyGateHeader(null, status)).toEqual({ kind: 'refused', status });
      expect(classifyGateHeader('', status)).toEqual({ kind: 'refused', status });
    },
  );

  it('no answer at all (status 0) is unreachable, whatever the header', () => {
    expect(classifyGateHeader(null, 0)).toEqual({ kind: 'unreachable', detail: 'no_answer' });
    expect(classifyGateHeader('report', 0).kind).toBe('unreachable');
  });

  it.each([500, 502, 503, 504])('a %i answer is unreachable, never absent', (status) => {
    expect(classifyGateHeader(null, status)).toEqual({ kind: 'unreachable', detail: `status_${status}` });
    expect(classifyGateHeader('report', status).kind).toBe('unreachable');
  });
});
