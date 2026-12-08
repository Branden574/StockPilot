import { describe, expect, it } from 'vitest';

import {
  AI_SHELF_SCAN_NOT_ON,
  AI_SCAN_FAILED_FALLBACK,
  aiScanFailureMessage,
  aiScanModuleOff,
} from './ai-scan-answer';

describe('aiScanModuleOff: only a saved set that lacks the module says it is off', () => {
  it('is off when the saved set does not hold ai_shelf_scan', () => {
    expect(aiScanModuleOff({ answered: 'saved', modules: new Set(['items']) })).toBe(true);
  });
  it('is on when the saved set holds it', () => {
    expect(aiScanModuleOff({ answered: 'saved', modules: new Set(['ai_shelf_scan']) })).toBe(false);
  });
  it('is never decided from the default, an unread set or a failed read', () => {
    for (const answered of [false, 'nothing-saved', 'failed'] as const) {
      expect(aiScanModuleOff({ answered, modules: new Set() })).toBe(false);
    }
  });
});

describe('aiScanFailureMessage: the server sentence, else the fallback, never the raw body', () => {
  it('shows the server sentence', () => {
    const sentence =
      "You don't have access to this warehouse. Ask an admin to add you to it on the Team page.";
    const body = JSON.stringify({ error: 'forbidden', message: sentence });
    expect(aiScanFailureMessage(body)).toBe(sentence);
  });
  it('falls back when the body has no sentence', () => {
    expect(aiScanFailureMessage(JSON.stringify({ error: 'rate_limited' }))).toBe(
      'The scan could not be finished. Try again.',
    );
    expect(aiScanFailureMessage('<html>Bad gateway</html>')).toBe(AI_SCAN_FAILED_FALLBACK);
    expect(aiScanFailureMessage('')).toBe(AI_SCAN_FAILED_FALLBACK);
    expect(aiScanFailureMessage(JSON.stringify({ message: '  ' }))).toBe(AI_SCAN_FAILED_FALLBACK);
  });
  it('never carries a status or braces', () => {
    const out = aiScanFailureMessage('{"error":"x","details":{"a":1}}');
    expect(out).not.toMatch(/[{}]|\(\d{3}\)/);
  });
});

describe('the sentence for a module that is off', () => {
  it('is the recorded one', () => {
    expect(AI_SHELF_SCAN_NOT_ON).toBe(
      'AI Shelf Scan is not turned on for your organization. Use Scan or type the counts instead.',
    );
  });
});
