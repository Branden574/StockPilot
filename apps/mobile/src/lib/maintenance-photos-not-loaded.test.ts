import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { photosNotLoadedLine } from './maintenance-photos-not-loaded';

describe('photosNotLoadedLine', () => {
  it('says one photo in the singular', () => {
    expect(photosNotLoadedLine(1)).toBe('1 photo could not be loaded.');
  });

  it('says a count in the plural', () => {
    expect(photosNotLoadedLine(3)).toBe('3 photos could not be loaded.');
    expect(photosNotLoadedLine(2)).toBe('2 photos could not be loaded.');
  });

  it('shows nothing for zero, absent or a value that is not a count', () => {
    expect(photosNotLoadedLine(0)).toBeNull();
    expect(photosNotLoadedLine(undefined)).toBeNull();
    expect(photosNotLoadedLine(null)).toBeNull();
    expect(photosNotLoadedLine(-2)).toBeNull();
    expect(photosNotLoadedLine(1.5)).toBeNull();
    expect(photosNotLoadedLine(Number.NaN)).toBeNull();
    expect(photosNotLoadedLine('3')).toBeNull();
  });
});

describe('the maintenance request screen', () => {
  const src = readFileSync(path.resolve(__dirname, '../../app/maintenance/[id].tsx'), 'utf8');

  it('reads the count from both loads and draws the line above the photos', () => {
    expect(src).toContain('setPhotosNotLoaded(res.photosNotLoaded)');
    expect(src.match(/setPhotosNotLoaded\(res\.photosNotLoaded\)/g)).toHaveLength(2);
    const line = src.indexOf('photosNotLoadedLine(photosNotLoaded)');
    const grid = src.indexOf('<MaintenancePhotoGrid\n              photos={requesterPhotos}');
    expect(line).toBeGreaterThan(-1);
    expect(grid).toBeGreaterThan(line);
  });
});
