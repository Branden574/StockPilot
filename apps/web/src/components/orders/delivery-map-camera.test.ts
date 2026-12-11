import { describe, expect, it } from 'vitest';

import { FIT_MAX_ZOOM, FIT_PADDING, planCamera } from './delivery-map-camera';

const driver = { lng: -121.5, lat: 38.5 };

describe('planCamera (N141)', () => {
  it('fits both pins when there is a destination', () => {
    const plan = planCamera({ driver, destination: { lng: -121.4, lat: 38.6 }, userMoved: false });
    expect(plan).toEqual({
      kind: 'fit',
      bounds: [
        [-121.5, 38.5],
        [-121.4, 38.6],
      ],
    });
  });

  it('orders the corners whichever pin is further south-west', () => {
    const plan = planCamera({ driver, destination: { lng: -122, lat: 37 }, userMoved: false });
    expect(plan).toEqual({
      kind: 'fit',
      bounds: [
        [-122, 37],
        [-121.5, 38.5],
      ],
    });
  });

  it('follows the driver when there is no destination', () => {
    expect(planCamera({ driver, destination: null, userMoved: false })).toEqual({
      kind: 'follow',
      center: [-121.5, 38.5],
    });
  });

  it('holds the camera once the visitor has panned or zoomed', () => {
    expect(
      planCamera({ driver, destination: { lng: -121.4, lat: 38.6 }, userMoved: true }),
    ).toEqual({ kind: 'hold' });
    expect(planCamera({ driver, destination: null, userMoved: true })).toEqual({ kind: 'hold' });
  });

  it('caps the zoom and keeps room for the pin above its point', () => {
    expect(FIT_MAX_ZOOM).toBeLessThanOrEqual(16);
    expect(FIT_PADDING.top).toBeGreaterThan(FIT_PADDING.bottom);
    // The attribution box is 24 px tall and sits 10 px above the bottom edge.
    expect(FIT_PADDING.bottom).toBeGreaterThanOrEqual(40);
  });
});
