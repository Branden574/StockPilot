import { describe, expect, it } from 'vitest';

import { MOVEMENTS_EXPORT_ROW_CAP, movementsExportCutCopy } from './movements-export-limit';

describe('movementsExportCutCopy', () => {
  it('keeps the export at 10,000 rows', () => {
    expect(MOVEMENTS_EXPORT_ROW_CAP).toBe(10_000);
  });

  it('says nothing when the file holds every matching movement', () => {
    expect(movementsExportCutCopy(null)).toBeNull();
    expect(movementsExportCutCopy(0)).toBeNull();
    expect(movementsExportCutCopy(10_000)).toBeNull();
  });

  it('says how many of how many the file holds, one row past the cap', () => {
    expect(movementsExportCutCopy(10_001)).toBe(
      'Export CSV holds the newest 10,000 of the 10,001 movements that match. The last line of the file says how many were left out.',
    );
  });

  it('writes the total with thousands separators', () => {
    expect(movementsExportCutCopy(12_948)).toBe(
      'Export CSV holds the newest 10,000 of the 12,948 movements that match. The last line of the file says how many were left out.',
    );
  });
});
