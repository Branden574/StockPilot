/**
 * Where the delivery map's camera should be (N141). The map used to centre
 * on the driver at zoom 13 and never look at the destination, so for any
 * delivery more than about half a mile out the destination pin sat off the
 * map. Pure so it can be unit-tested without a map.
 */

export interface LngLat {
  lng: number;
  lat: number;
}

/**
 * Room kept around the pins, in px. The top is larger: a pin is drawn above
 * its point. The bottom clears the attribution box (24 px tall, 10 px from the
 * edge), which otherwise covers the point of the lower pin.
 */
export const FIT_PADDING = { top: 56, bottom: 44, left: 40, right: 40 } as const;

/** Two pins on top of each other (or a few metres apart) must not zoom in to roof level. */
export const FIT_MAX_ZOOM = 15;

/** Zoom used when there is only a driver pin (no destination to fit). */
export const DRIVER_ONLY_ZOOM = 13;

export type CameraPlan =
  | { kind: 'fit'; bounds: [[number, number], [number, number]] }
  | { kind: 'follow'; center: [number, number] }
  | { kind: 'hold' };

/**
 * - the visitor has panned or zoomed: hold (never fight them; pins still move);
 * - a destination exists: fit both pins, which also follows the driver;
 * - no destination: follow the driver, as before.
 */
export function planCamera(args: {
  driver: LngLat;
  destination?: LngLat | null;
  userMoved: boolean;
}): CameraPlan {
  const { driver, destination, userMoved } = args;
  if (userMoved) return { kind: 'hold' };
  if (!destination) return { kind: 'follow', center: [driver.lng, driver.lat] };
  return {
    kind: 'fit',
    bounds: [
      [Math.min(driver.lng, destination.lng), Math.min(driver.lat, destination.lat)],
      [Math.max(driver.lng, destination.lng), Math.max(driver.lat, destination.lat)],
    ],
  };
}
