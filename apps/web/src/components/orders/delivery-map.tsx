'use client';
import * as React from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import { DRIVER_ONLY_ZOOM, FIT_MAX_ZOOM, FIT_PADDING, planCamera } from './delivery-map-camera';
import type { Map as MlMap, Marker as MlMarker, StyleSpecification } from 'maplibre-gl';

// maplibre-gl v6 runs its tile pipeline in a Worker that must be served from
// public/ (see scripts/copy-maplibre-worker.mjs for why Turbopack cannot emit
// it). This path is pinned to that script's destination by
// delivery-map.worker-wiring.test.ts, so the two cannot drift apart silently.
export const MAPLIBRE_WORKER_URL = '/maplibre/maplibre-gl-worker.mjs';

interface LocationPayload {
  available: boolean;
  driver?: { lat: number; lng: number; heading: number | null; recordedAt: string };
  destination?: { lat: number; lng: number } | null;
  distanceMiles?: number | null;
}

// Basemap: a real street map. Falls back to no-key OpenStreetMap raster tiles so
// it works with zero setup, and auto-upgrades to MapTiler vector tiles (nicer +
// higher rate limits) the moment NEXT_PUBLIC_MAPTILER_KEY is set. The previous
// demotiles.maplibre.org style was a coarse world overview with NO streets at
// delivery zoom, so the customer saw a marker on a blank map.
const OSM_RASTER_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© OpenStreetMap contributors',
    },
  },
  layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
};

function resolveBasemapStyle(): StyleSpecification | string {
  const key = process.env.NEXT_PUBLIC_MAPTILER_KEY;
  return key
    ? `https://api.maptiler.com/maps/streets-v2/style.json?key=${key}`
    : OSM_RASTER_STYLE;
}

export function DeliveryMap({ orderId, token, email }: { orderId: string; token: string; email: string }) {
  const mapRef = React.useRef<HTMLDivElement>(null);
  const [payload, setPayload] = React.useState<LocationPayload | null>(null);

  // Poll the token-scoped endpoint every 12s.
  React.useEffect(() => {
    let cancelled = false;
    const url = `/api/v1/public/order-requests/${orderId}/location?token=${encodeURIComponent(token)}&email=${encodeURIComponent(email)}`;
    async function tick() {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as LocationPayload;
        if (!cancelled) setPayload(data);
      } catch {
        /* keep last payload on a transient failure */
      }
    }
    void tick();
    const t = setInterval(() => void tick(), 12_000);
    return () => { cancelled = true; clearInterval(t); };
  }, [orderId, token, email]);

  // Lazy-init MapLibre + update markers when the payload changes.
  const mapObj = React.useRef<MlMap | null>(null);
  // Set once the visitor pans or zooms; after that the camera is theirs (N141).
  const userMoved = React.useRef(false);
  const markers = React.useRef<{ driver?: MlMarker; dest?: MlMarker }>({});
  React.useEffect(() => {
    if (!payload?.available || !payload.driver || !mapRef.current) return;
    let disposed = false;
    void (async () => {
      try {
        // v6 is ESM-only with no default export: use the namespace.
        const maplibregl = await import('maplibre-gl');
        maplibregl.setWorkerUrl(MAPLIBRE_WORKER_URL);
        if (disposed || !mapRef.current) return;
        const d = payload.driver!;
        if (!mapObj.current) {
          mapObj.current = new maplibregl.Map({
            container: mapRef.current,
            style: resolveBasemapStyle(),
            center: [d.lng, d.lat],
            zoom: DRIVER_ONLY_ZOOM,
          });
          // A user gesture carries an originalEvent; our own fit and ease do not.
          const markMoved = (e: { originalEvent?: unknown }) => {
            if (e.originalEvent) userMoved.current = true;
          };
          const m = mapObj.current;
          // movestart covers the keyboard arrows, which pan without a dragstart.
          m.on('movestart', markMoved);
          m.on('dragstart', markMoved);
          m.on('zoomstart', markMoved);
          m.on('rotatestart', markMoved);
          m.on('pitchstart', markMoved);
          // A single mouse-wheel notch reaches MapLibre's zoom events with no
          // originalEvent (its scroll handler only records the wheel event in
          // a burst), so hear the wheel itself.
          m.getCanvasContainer().addEventListener(
            'wheel',
            () => {
              userMoved.current = true;
            },
            { passive: true },
          );
        }
        const map = mapObj.current;
        const firstFit = !markers.current.driver;
        const setMarker = (key: 'driver' | 'dest', lng: number, lat: number, color: string) => {
          const existing = markers.current[key];
          if (existing) existing.setLngLat([lng, lat]);
          else markers.current[key] = new maplibregl.Marker({ color }).setLngLat([lng, lat]).addTo(map);
        };
        setMarker('driver', d.lng, d.lat, '#2563eb');
        if (payload.destination) setMarker('dest', payload.destination.lng, payload.destination.lat, '#16a34a');
        // N141: fit the driver and the destination together (with room for the
        // pins and a zoom cap), which also keeps following the driver on every
        // poll; no destination keeps the old follow-the-driver centring; a
        // visitor who has moved the map is left alone.
        const plan = planCamera({
          driver: d,
          destination: payload.destination,
          userMoved: userMoved.current,
        });
        if (plan.kind === 'fit') {
          map.fitBounds(plan.bounds, {
            padding: FIT_PADDING,
            maxZoom: FIT_MAX_ZOOM,
            animate: !firstFit,
          });
        } else if (plan.kind === 'follow') {
          map.easeTo({ center: plan.center });
        }
      } catch (err) {
        // Don't let a map-init failure become a silent unhandled rejection —
        // the customer just won't see the map, but we want it in the logs.
        console.error('[delivery-map] failed to initialize map', err);
      }
    })();
    return () => { disposed = true; };
  }, [payload]);

  // N153: the map's box is only in the page while a driver location is
  // available. When locations stop (older than the server's limit), the box
  // goes and the page shows its own message; the map must go with it, or a
  // fresh point later makes a new empty box that the old map (still bound to
  // the removed one) never draws into. A map made after the gap is a new view,
  // so the visitor's "I moved it" and the old pins start over too.
  const available = Boolean(payload?.available && payload.driver);
  const releaseMap = React.useCallback(() => {
    mapObj.current?.remove();
    mapObj.current = null;
    markers.current = {};
    userMoved.current = false;
  }, []);
  React.useEffect(() => {
    if (!available) releaseMap();
  }, [available, releaseMap]);

  // Tear the map down on unmount.
  React.useEffect(() => releaseMap, [releaseMap]);

  if (!payload) return null;
  if (!payload.available) {
    return <p className="text-muted-foreground mt-3 text-[13.5px]">Live location isn&apos;t available right now.</p>;
  }
  return (
    <div className="mt-4">
      <div ref={mapRef} className="border-border h-64 w-full overflow-hidden rounded-lg border" />
      <p className="text-muted-foreground mt-2 text-[13.5px]">
        {payload.distanceMiles != null ? `Driver is about ${payload.distanceMiles} mi away` : 'Driver en route'}
        {payload.driver ? ` · updated ${new Date(payload.driver.recordedAt).toLocaleTimeString()}` : ''}
      </p>
    </div>
  );
}
