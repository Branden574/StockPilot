import { describe, expect, it } from 'vitest';

import { approvePoImportSchema } from './po-imports';

const base = {
  poImportId: '11111111-1111-4111-8111-111111111111',
  warehouseId: '22222222-2222-4222-8222-222222222222',
  vendorId: '33333333-3333-4333-8333-333333333333',
  locationId: '44444444-4444-4444-8444-444444444444',
};

describe('approvePoImportSchema poNumber', () => {
  it('left out stays undefined (keep the stored number)', () => {
    expect(approvePoImportSchema.parse(base).poNumber).toBeUndefined();
  });
  it('null passes through (also keep)', () => {
    expect(approvePoImportSchema.parse({ ...base, poNumber: null }).poNumber).toBeNull();
  });
  it('an empty string is kept as an empty string (generate)', () => {
    expect(approvePoImportSchema.parse({ ...base, poNumber: '' }).poNumber).toBe('');
  });
  it('a typed number is passed to the service unchanged for its own check', () => {
    expect(approvePoImportSchema.parse({ ...base, poNumber: ' ABC-1 ' }).poNumber).toBe(' ABC-1 ');
  });
});
