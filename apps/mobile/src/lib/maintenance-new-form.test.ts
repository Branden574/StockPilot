import { describe, expect, it } from 'vitest';

import { MAINTENANCE_FORM_REQUIRED_MESSAGES as M } from '@stockpilot/core';

import {
  addQueuedPhotos,
  checkNewMaintenanceRequest,
  photoFailureMessage,
  removeQueuedPhoto,
  requiredLabel,
} from './maintenance-new-form';

const SITE = '8a0f4c1e-0000-4000-8000-000000000001';
const full = {
  subject: 'Air conditioner is not working',
  description: 'It has been warm in the room since Monday morning.',
  category: 'HVAC',
  priority: 'normal',
  charterId: SITE,
  building: 'Main building',
  roomOrArea: 'Room 204',
  department: 'Science',
  requesterPhone: '(555) 555-0100',
};

describe('checkNewMaintenanceRequest', () => {
  it('accepts a full request', () => {
    expect(checkNewMaintenanceRequest(full, true).ok).toBe(true);
  });
  it.each([
    ['charterId', M.site],
    ['category', M.category],
    ['building', M.building],
    ['roomOrArea', M.roomOrArea],
    ['department', M.department],
    ['requesterPhone', M.requesterPhone],
  ])('refuses a missing %s with the web sentence', (field, message) => {
    const r = checkNewMaintenanceRequest({ ...full, [field]: null }, true);
    expect(r).toEqual({ ok: false, message });
  });
  it('refuses a phone with fewer than 7 digits', () => {
    expect(checkNewMaintenanceRequest({ ...full, requesterPhone: '555-01' }, true)).toEqual({
      ok: false,
      message: M.requesterPhone,
    });
  });
  it('does not need a site when the organization has none', () => {
    expect(checkNewMaintenanceRequest({ ...full, charterId: null }, false).ok).toBe(true);
    expect(checkNewMaintenanceRequest({ ...full, charterId: null }, true).ok).toBe(false);
  });
});

describe('required marks', () => {
  it('adds the mark only when required', () => {
    expect(requiredLabel('BUILDING', true)).toBe('BUILDING *');
    expect(requiredLabel('BUILDING', false)).toBe('BUILDING');
  });
});

describe('photo queue', () => {
  let n = 0;
  const key = () => `k${++n}`;
  it('adds, caps at 8 and removes', () => {
    const a = addQueuedPhotos([], [{ uri: 'file:///a.jpg', fileName: 'a.jpg' }], key);
    expect(a.ok && a.queue).toHaveLength(1);
    const many = Array.from({ length: 9 }, (_, i) => ({ uri: `file:///${i}.jpg` }));
    expect(addQueuedPhotos([], many, key)).toEqual({ ok: false, message: 'A request can carry at most 8 photos.' });
    if (a.ok) expect(removeQueuedPhoto(a.queue, a.queue[0].key)).toEqual([]);
  });
  it('names a failed photo and says the request is saved', () => {
    expect(photoFailureMessage('a.jpg', 'Network lost.')).toBe('a.jpg did not upload (the request is saved): Network lost.');
    expect(photoFailureMessage(undefined, 'x')).toContain('A photo did not upload');
  });
});
