import { describe, expect, it } from 'vitest';

import {
  MAINTENANCE_PHOTO_ROWS_MAX,
  maintenancePhotoFolder,
  maintenanceThumbPath,
} from './maintenance-photo-paths';

const ORG = 'aaaaaaaa-1111-4111-8111-111111111111';
const REQ = 'bbbbbbbb-2222-4222-8222-222222222222';
const NAME = 'cccccccc-3333-4333-8333-333333333333';
const PHOTO = `${ORG}/${REQ}/${NAME}.jpg`;

describe('maintenancePhotoFolder', () => {
  const folder = maintenancePhotoFolder(ORG, REQ);

  it('keeps a photo of the request, of each type an upload records', () => {
    for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
      const path = `${ORG}/${REQ}/${NAME}.${ext}`;
      expect(folder.photo(path)).toBe(path);
    }
  });

  it.each([
    ['a different first folder', `${REQ}/${REQ}/${NAME}.jpg`],
    ['a different second folder', `${ORG}/${ORG}/${NAME}.jpg`],
    ['more folders than an upload has', `${ORG}/${REQ}/extra/${NAME}.jpg`],
    ['a folder that is not a name', `${ORG}/./${REQ}/${NAME}.jpg`],
    ['a name an upload never has', `${ORG}/${REQ}/cover.jpg`],
    ['a thumbnail name', `${ORG}/${REQ}/${NAME}-thumb.webp`],
    ['an empty path', ''],
  ])('does not keep %s', (_what, path) => {
    expect(folder.photo(path)).toBeNull();
  });

  it('does not keep a value that is not text', () => {
    expect(folder.photo(null)).toBeNull();
    expect(folder.photo(undefined)).toBeNull();
    expect(folder.photo([PHOTO])).toBeNull();
  });

  it('keeps a thumbnail only when it is the photo’s own', () => {
    expect(folder.thumb(`${ORG}/${REQ}/${NAME}-thumb.webp`, PHOTO)).toBe(`${ORG}/${REQ}/${NAME}-thumb.webp`);
    expect(maintenanceThumbPath(PHOTO)).toBe(`${ORG}/${REQ}/${NAME}-thumb.webp`);
    expect(folder.thumb(PHOTO, PHOTO)).toBeNull();
    expect(folder.thumb(`${ORG}/${REQ}/dddddddd-3333-4333-8333-333333333333-thumb.webp`, PHOTO)).toBeNull();
    expect(folder.thumb(`${ORG}/${ORG}/${NAME}-thumb.webp`, PHOTO)).toBeNull();
    expect(folder.thumb(null, PHOTO)).toBeNull();
  });

  it('compares the ids in lowercase', () => {
    const typed = maintenancePhotoFolder(ORG.toUpperCase(), REQ.toUpperCase());
    expect(typed.photo(PHOTO)).toBe(PHOTO);
    // The stored path itself is never changed or matched loosely.
    expect(typed.photo(PHOTO.toUpperCase())).toBeNull();
  });

  it('the row bound covers both kinds with room, far below one signing call’s limit', () => {
    expect(MAINTENANCE_PHOTO_ROWS_MAX).toBe(64);
    expect(MAINTENANCE_PHOTO_ROWS_MAX * 2).toBeLessThan(1000);
  });
});
