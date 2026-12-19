import { describe, expect, it } from 'vitest';

import { formatAuditEvent, formatEntityType } from './format';

describe('audit labels - an item export', () => {
  it('names the event in plain words', () => {
    expect(formatAuditEvent('inventory.exported')).toBe('Items exported to a file');
  });
  it('names the record type in plain words', () => {
    expect(formatEntityType('inventory')).not.toMatch(/^inventory$/);
  });
});
