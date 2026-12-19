import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  maps: [] as Array<{
    opts: Record<string, unknown>;
    handlers: Record<string, (e: unknown) => void>;
    fitBounds: ReturnType<typeof vi.fn>;
    easeTo: ReturnType<typeof vi.fn>;
    canvasContainer: HTMLElement;
    container: HTMLElement;
    remove: ReturnType<typeof vi.fn>;
  }>,
  markers: [] as Array<{ lngLat: number[] | null; opts: unknown }>,
}));

vi.mock('maplibre-gl', () => {
  class Map {
    opts: Record<string, unknown>;
    handlers: Record<string, (e: unknown) => void> = {};
    fitBounds = vi.fn();
    easeTo = vi.fn();
    canvasContainer = document.createElement('div');
    container: HTMLElement;
    remove = vi.fn();
    getCanvasContainer() {
      return this.canvasContainer;
    }
    constructor(opts: Record<string, unknown>) {
      this.opts = opts;
      this.container = opts.container as HTMLElement;
      h.maps.push(this);
    }
    on(name: string, fn: (e: unknown) => void) {
      this.handlers[name] = fn;
    }
  }
  class Marker {
    rec: { lngLat: number[] | null; opts: unknown };
    constructor(opts: unknown) {
      this.rec = { lngLat: null, opts };
      h.markers.push(this.rec);
    }
    setLngLat(p: number[]) {
      this.rec.lngLat = p;
      return this;
    }
    addTo() {
      return this;
    }
  }
  return { Map, Marker, setWorkerUrl: vi.fn() };
});

import { DeliveryMap } from './delivery-map';

const payload = (over: Record<string, unknown> = {}) => ({
  available: true,
  driver: { lat: 38.5, lng: -121.5, heading: null, recordedAt: '2026-12-11T10:00:00Z' },
  destination: { lat: 38.6, lng: -121.4 },
  distanceMiles: 0.8,
  ...over,
});

function mockFetch(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => body })),
  );
}

/** Hold the component's 12 s poll timer (and only it) so a test can fire it by hand. */
function capturePoll() {
  const real = globalThis.setInterval;
  let fn: (() => void) | null = null;
  const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((
    cb: () => void,
    ms?: number,
    ...rest: unknown[]
  ) => {
    if (ms === 12_000) {
      fn = cb;
      return 0 as unknown as ReturnType<typeof setInterval>;
    }
    return (real as unknown as (...a: unknown[]) => ReturnType<typeof setInterval>)(
      cb,
      ms,
      ...rest,
    );
  }) as typeof setInterval);
  return {
    fire: async () => {
      await vi.waitFor(() => expect(fn).not.toBeNull());
      fn!();
    },
    restore: () => spy.mockRestore(),
  };
}

describe('DeliveryMap camera (N141)', () => {
  beforeEach(() => {
    h.maps.length = 0;
    h.markers.length = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('fits the driver and the destination with padding and a max zoom', async () => {
    mockFetch(payload());
    render(<DeliveryMap orderId="o1" token="t" email="a@example.com" />);
    await waitFor(() => expect(h.maps[0]?.fitBounds).toHaveBeenCalled());
    const [bounds, opts] = h.maps[0]!.fitBounds.mock.calls[0]!;
    expect(bounds).toEqual([
      [-121.5, 38.5],
      [-121.4, 38.6],
    ]);
    expect(opts.maxZoom).toBe(15);
    expect(opts.padding.top).toBeGreaterThan(0);
    expect(h.markers).toHaveLength(2);
  });

  it('keeps following the driver (centre, no fit) when there is no destination', async () => {
    mockFetch(payload({ destination: null }));
    render(<DeliveryMap orderId="o1" token="t" email="a@example.com" />);
    await waitFor(() => expect(h.maps[0]?.easeTo).toHaveBeenCalled());
    expect(h.maps[0]!.fitBounds).not.toHaveBeenCalled();
    expect(h.maps[0]!.easeTo.mock.calls[0]![0].center).toEqual([-121.5, 38.5]);
  });

  it('stops moving the camera once the visitor has dragged or zoomed, but moves the pin', async () => {
    const poll = capturePoll();
    try {
      const second = payload({
        driver: { lat: 38.55, lng: -121.45, heading: null, recordedAt: '2026-12-11T10:00:12Z' },
      });
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: async () => payload() })
        .mockResolvedValue({ ok: true, json: async () => second });
      vi.stubGlobal('fetch', fetchMock);
      render(<DeliveryMap orderId="o1" token="t" email="a@example.com" />);
      await waitFor(() => expect(h.maps[0]?.fitBounds).toHaveBeenCalledTimes(1));
      const map = h.maps[0]!;
      // a programmatic zoom has no originalEvent and must not count as the visitor
      map.handlers.zoomstart?.({});
      map.handlers.dragstart?.({ originalEvent: new MouseEvent('mousedown') });
      await poll.fire();
      await waitFor(() => expect(h.markers[0]!.lngLat).toEqual([-121.45, 38.55]));
      expect(map.fitBounds).toHaveBeenCalledTimes(1);
      expect(map.easeTo).not.toHaveBeenCalled();
    } finally {
      poll.restore();
    }
  });

  it.each([
    [
      'the keyboard arrows (movestart, no dragstart)',
      (map: (typeof h.maps)[number]) =>
        map.handlers.movestart?.({ originalEvent: new KeyboardEvent('keydown') }),
    ],
    [
      'one mouse-wheel notch (zoomstart arrives with no originalEvent)',
      (map: (typeof h.maps)[number]) => {
        map.canvasContainer.dispatchEvent(new Event('wheel'));
        map.handlers.zoomstart?.({});
      },
    ],
  ])('also holds the camera after %s', async (_name, gesture) => {
    const poll = capturePoll();
    try {
      const second = payload({
        driver: { lat: 38.55, lng: -121.45, heading: null, recordedAt: '2026-12-11T10:00:12Z' },
      });
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: async () => payload() })
        .mockResolvedValue({ ok: true, json: async () => second });
      vi.stubGlobal('fetch', fetchMock);
      render(<DeliveryMap orderId="o1" token="t" email="a@example.com" />);
      await waitFor(() => expect(h.maps[0]?.fitBounds).toHaveBeenCalledTimes(1));
      const map = h.maps[0]!;
      gesture(map);
      await poll.fire();
      await waitFor(() => expect(h.markers[0]!.lngLat).toEqual([-121.45, 38.55]));
      expect(map.fitBounds).toHaveBeenCalledTimes(1);
    } finally {
      poll.restore();
    }
  });

  it('a move of our own (no originalEvent) does not count as the visitor', async () => {
    const poll = capturePoll();
    try {
      const second = payload({
        driver: { lat: 38.55, lng: -121.45, heading: null, recordedAt: '2026-12-11T10:00:12Z' },
      });
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: async () => payload() })
        .mockResolvedValue({ ok: true, json: async () => second });
      vi.stubGlobal('fetch', fetchMock);
      render(<DeliveryMap orderId="o1" token="t" email="a@example.com" />);
      await waitFor(() => expect(h.maps[0]?.fitBounds).toHaveBeenCalledTimes(1));
      h.maps[0]!.handlers.movestart?.({});
      await poll.fire();
      await waitFor(() => expect(h.maps[0]!.fitBounds).toHaveBeenCalledTimes(2));
    } finally {
      poll.restore();
    }
  });

  it('refits on a poll while the visitor has not touched the map', async () => {
    const poll = capturePoll();
    try {
      const second = payload({
        driver: { lat: 38.55, lng: -121.45, heading: null, recordedAt: '2026-12-11T10:00:12Z' },
      });
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: async () => payload() })
        .mockResolvedValue({ ok: true, json: async () => second });
      vi.stubGlobal('fetch', fetchMock);
      render(<DeliveryMap orderId="o1" token="t" email="a@example.com" />);
      await waitFor(() => expect(h.maps[0]?.fitBounds).toHaveBeenCalledTimes(1));
      await poll.fire();
      await waitFor(() => expect(h.maps[0]!.fitBounds).toHaveBeenCalledTimes(2));
    } finally {
      poll.restore();
    }
  });

  it('draws a new map in the new box after a gap in the driver location (N153)', async () => {
    const poll = capturePoll();
    try {
      const resumed = payload({
        driver: { lat: 38.55, lng: -121.45, heading: null, recordedAt: '2026-12-11T10:09:00Z' },
      });
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: async () => payload() })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ available: false }) })
        .mockResolvedValue({ ok: true, json: async () => resumed });
      vi.stubGlobal('fetch', fetchMock);
      const view = render(<DeliveryMap orderId="o1" token="t" email="a@example.com" />);
      await waitFor(() => expect(h.maps[0]?.fitBounds).toHaveBeenCalledTimes(1));
      const first = h.maps[0]!;
      // the gap: the page keeps its own message and the old map is let go
      await poll.fire();
      await waitFor(() => expect(view.container.textContent).toContain('Live location'));
      expect(view.container.querySelector('.h-64')).toBeNull();
      // Re-pinned by test/delivery-map-test-does-not-depend-on-timing: the box leaves the page in React's commit but the effect that removes the map runs just after it, so wait for the removal
      await waitFor(() => expect(first.remove).toHaveBeenCalledTimes(1));
      // locations resume: a map must be made in the new box
      await poll.fire();
      await waitFor(() => expect(h.maps).toHaveLength(2));
      const second = h.maps[1]!;
      expect(second.container).toBe(view.container.querySelector('.h-64'));
      await waitFor(() => expect(second.fitBounds).toHaveBeenCalledTimes(1));
      expect(h.markers.at(-2)!.lngLat).toEqual([-121.45, 38.55]);
    } finally {
      poll.restore();
    }
  });

  it('uses MapTiler vector tiles when a key is set, with the same camera', async () => {
    vi.stubEnv('NEXT_PUBLIC_MAPTILER_KEY', 'test-key');
    mockFetch(payload());
    render(<DeliveryMap orderId="o1" token="t" email="a@example.com" />);
    await waitFor(() => expect(h.maps[0]?.fitBounds).toHaveBeenCalled());
    expect(String(h.maps[0]!.opts.style)).toContain('api.maptiler.com');
  });

  it('uses the no-key OpenStreetMap style otherwise', async () => {
    mockFetch(payload());
    render(<DeliveryMap orderId="o1" token="t" email="a@example.com" />);
    await waitFor(() => expect(h.maps[0]?.fitBounds).toHaveBeenCalled());
    expect(typeof h.maps[0]!.opts.style).toBe('object');
  });
});
