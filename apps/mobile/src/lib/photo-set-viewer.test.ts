import { describe, expect, it } from 'vitest';

import {
  clampPhotoIndex,
  initialPhotoLoad,
  openPhotoLabel,
  photoErrored,
  photoLoaded,
  photoRetried,
  photoStepped,
  photoTimedOut,
  stepPhotoIndex,
  viewerCaption,
  PHOTO_LOAD_TIMEOUT_MS,
  viewerNoun,
  viewerPosition,
} from './photo-set-viewer';


describe('photo set viewer helpers', () => {
  it('clamps the index into the set', () => {
    expect(clampPhotoIndex(-3, 4)).toBe(0);
    expect(clampPhotoIndex(9, 4)).toBe(3);
    expect(clampPhotoIndex(2, 4)).toBe(2);
    expect(clampPhotoIndex(2, 0)).toBe(0);
    expect(clampPhotoIndex(Number.NaN, 4)).toBe(0);
  });
  it('steps without wrapping', () => {
    expect(stepPhotoIndex(0, 3, -1)).toBeNull();
    expect(stepPhotoIndex(2, 3, 1)).toBeNull();
    expect(stepPhotoIndex(1, 3, 1)).toBe(2);
    expect(stepPhotoIndex(1, 3, -1)).toBe(0);
    expect(stepPhotoIndex(0, 1, 1)).toBeNull();
  });
  it('labels thumbnails and the viewer', () => {
    expect(openPhotoLabel(2, 3, 'request')).toBe('Open photo 2 of 3 larger');
    expect(openPhotoLabel(1, 2, 'resolution')).toBe('Open resolution proof photo 1 of 2 larger');
    expect(openPhotoLabel(1, 1, 'request')).toBe('Open photo larger');
    expect(viewerCaption(2, 3, 'resolution')).toBe('Resolution proof photo 2 of 3');
    expect(viewerCaption(1, 1, 'request')).toBe('Photo');
  });
});

describe('photo load state', () => {
  it('starts loading and loads', () => {
    expect(initialPhotoLoad.status).toBe('loading');
    expect(photoLoaded(initialPhotoLoad).status).toBe('loaded');
  });
  it('fails by error and by timeout, with the reason', () => {
    expect(photoErrored(initialPhotoLoad)).toMatchObject({ status: 'failed', reason: 'error' });
    expect(photoTimedOut(initialPhotoLoad)).toMatchObject({ status: 'failed', reason: 'timeout' });
  });
  it('a loaded photo ignores a late error or timeout', () => {
    const loaded = photoLoaded(initialPhotoLoad);
    expect(photoErrored(loaded)).toBe(loaded);
    expect(photoTimedOut(loaded)).toBe(loaded);
  });
  it('a photo that arrives after the timeout wins', () => {
    expect(photoLoaded(photoTimedOut(initialPhotoLoad)).status).toBe('loaded');
  });
  it('retry reloads the same photo with a new attempt, only from failed', () => {
    const failed = photoTimedOut(initialPhotoLoad);
    expect(photoRetried(failed)).toEqual({ status: 'loading', reason: null, attempt: 1 });
    expect(photoRetried(photoErrored(photoRetried(failed)))).toMatchObject({ attempt: 2 });
    expect(photoRetried(initialPhotoLoad)).toBe(initialPhotoLoad);
  });
  it('stepping to another photo resets everything', () => {
    const failed = photoRetried(photoErrored(initialPhotoLoad));
    expect(photoStepped()).toEqual(initialPhotoLoad);
    expect(failed.attempt).toBe(1);
  });
  it('waits about fifteen seconds', () => {
    expect(PHOTO_LOAD_TIMEOUT_MS).toBe(15000);
  });
  it('splits the caption into position first and name', () => {
    expect(viewerPosition(2, 2)).toBe('2 of 2');
    expect(viewerPosition(1, 1)).toBeNull();
    expect(viewerNoun('resolution')).toBe('Resolution proof photo');
    expect(viewerNoun('request')).toBe('Photo');
  });
});
