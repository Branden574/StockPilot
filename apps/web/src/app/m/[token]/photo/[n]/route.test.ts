import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

/**
 * GET /m/[token]/photo/[n] is the fix for C1: the ONLY way a photo byte
 * ever reaches the public share page now (see /m/[token]/page.tsx, which
 * renders exclusively `/m/<token>/photo/<n>` URLs). This suite pins: the
 * SAME resolver funnel is used (`resolveMaintenanceSharePhoto`, which
 * shares its token-validity core with the page's own
 * `resolveMaintenanceShareToken` — see maintenance-share-links.test.ts),
 * Content-Type comes from the STORED sniffed mime type (never a client
 * input), the response never caches, and every miss — malformed token,
 * malformed/out-of-range `n`, rate-limited, unresolved token, or a failed
 * Storage download — 404s the same generic way.
 */

const clientIpFromRequestMock = vi.fn((_req: unknown) => 'unknown');
vi.mock('@/lib/client-ip', () => ({
  clientIpFromRequest: (req: unknown) => clientIpFromRequestMock(req),
}));

const checkRateLimitMock = vi.fn();
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));

const resolveMaintenanceSharePhotoMock = vi.fn();
const hashShareTokenMock = vi.fn((token: string) => `sha256:${token}`);
vi.mock('@/server/services/maintenance-share-links', () => ({
  resolveMaintenanceSharePhoto: (...args: unknown[]) => resolveMaintenanceSharePhotoMock(...args),
  hashShareToken: (token: string) => hashShareTokenMock(token),
}));

// The data cache, as Next keeps it within one process: an answer stored by
// key parts and arguments; a throw stores nothing.
const cacheStore = vi.hoisted(() => new Map<string, unknown>());
const cacheKeyParts = vi.hoisted(() => [] as string[][]);
vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: (...args: unknown[]) => Promise<unknown>, keyParts: string[]) =>
    async (...args: unknown[]) => {
      cacheKeyParts.push(keyParts);
      const key = JSON.stringify([keyParts, args]);
      if (cacheStore.has(key)) return cacheStore.get(key);
      const value = await fn(...args);
      cacheStore.set(key, value);
      return value;
    },
}));

const downloadMock = vi.fn();
const storageFromMock = vi.fn(() => ({ download: downloadMock }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ storage: { from: storageFromMock } }),
}));

import { GET } from './route';

const TOKEN = 'e'.repeat(64);

/** Location and camera details, as a phone writes them (made-up values). */
const GPS_EXIF = {
  IFD0: { Make: 'PinCam', Model: 'Privacy 1' },
  IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 46/1 30/1', GPSLongitudeRef: 'W', GPSLongitude: '122/1 25/1 10/1' },
};

/** A small real photo of `format` that still carries GPS: what an upload
 *  stored before finalize began re-encoding (#279) can look like. */
async function photoWithGps(format: 'jpeg' | 'png' | 'webp'): Promise<Uint8Array> {
  let img = sharp({ create: { width: 40, height: 20, channels: 3, background: { r: 20, g: 120, b: 200 } } });
  img = format === 'jpeg' ? img.jpeg() : format === 'png' ? img.png() : img.webp();
  return new Uint8Array(await img.withExif(GPS_EXIF).toBuffer());
}

/** A photo with no metadata: what finalize stores since #279. */
async function cleanPhoto(): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width: 40, height: 20, channels: 3, background: '#336699' } }).jpeg().toBuffer(),
  );
}

function hasGpsIfd(buf: Buffer): boolean {
  return buf.includes(Buffer.from([0x25, 0x88])) || buf.includes(Buffer.from([0x88, 0x25]));
}

function blobFor(bytes: Uint8Array) {
  return { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}

function makeRequest(): Parameters<typeof GET>[0] {
  return new Request('https://test.local/m/token/photo/0') as unknown as Parameters<typeof GET>[0];
}

function callRoute(token: string, n: string) {
  return GET(makeRequest(), { params: Promise.resolve({ token, n }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  cacheStore.clear();
  cacheKeyParts.length = 0;
  clientIpFromRequestMock.mockReturnValue('unknown');
  checkRateLimitMock.mockResolvedValue({ allowed: true, count: 1, resetAt: Date.now() + 1000 });
  hashShareTokenMock.mockImplementation((token: string) => `sha256:${token}`);
  resolveMaintenanceSharePhotoMock.mockResolvedValue(null);
  downloadMock.mockResolvedValue({ data: null, error: { message: 'not stubbed for this test' } });
});

describe('GET /m/[token]/photo/[n]', () => {
  it('streams the object bytes with the STORED mime type, an inline Content-Disposition, and Cache-Control: private, no-store', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue({
      storagePath: 'org/req/att-1.jpg',
      mimeType: 'image/jpeg',
      filename: 'break-room.jpg',
    });
    downloadMock.mockResolvedValue({ data: blobFor(await cleanPhoto()), error: null });

    const res = await callRoute(TOKEN, '0');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('content-disposition')).toBe('inline; filename="break-room-jpg.jpg"');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = Buffer.from(await res.arrayBuffer());
    // A cleaned photo is served: the same picture, as a JPEG.
    const meta = await sharp(body).metadata();
    expect(meta.format).toBe('jpeg');
    expect([meta.width, meta.height]).toEqual([40, 20]);
    expect(downloadMock).toHaveBeenCalledWith('org/req/att-1.jpg');
    expect(storageFromMock).toHaveBeenCalledWith('maintenance-photos');
  });

  it('derives the Content-Disposition extension from the STORED mime type, never trusting anything client-supplied — a .webp thumbnail gets .webp even if the filename lost its extension at upload time', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue({
      storagePath: 'org/req/att-2.webp',
      mimeType: 'image/webp',
      filename: 'hallway',
    });
    downloadMock.mockResolvedValue({ data: blobFor(await photoWithGps('webp')), error: null });

    const res = await callRoute(TOKEN, '1');

    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('content-disposition')).toBe('inline; filename="hallway.webp"');
  });

  it.each(['jpeg', 'png', 'webp'] as const)(
    'finding 5 — a stored %s that still carries GPS and camera details is served WITHOUT them (whatever its age)',
    async (format) => {
      const stored = await photoWithGps(format);
      // The fixture really carries what must not leave (a vacuous test proves nothing).
      expect(hasGpsIfd(Buffer.from(stored))).toBe(true);
      expect(Buffer.from(stored).includes(Buffer.from('PinCam'))).toBe(true);
      resolveMaintenanceSharePhotoMock.mockResolvedValue({
        storagePath: `org/req/att-old.${format}`,
        mimeType: `image/${format}`,
        filename: 'old-photo',
      });
      downloadMock.mockResolvedValue({ data: blobFor(stored), error: null });

      const res = await callRoute(TOKEN, '0');

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe(`image/${format}`);
      expect(res.headers.get('location')).toBeNull();
      const body = Buffer.from(await res.arrayBuffer());
      const meta = await sharp(body).metadata();
      expect(meta.format).toBe(format);
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.iptc).toBeUndefined();
      expect(hasGpsIfd(body)).toBe(false);
      expect(body.includes(Buffer.from('PinCam'))).toBe(false);
      expect(body.includes(Buffer.from('Exif\0\0'))).toBe(false);
    },
  );

  it('finding 5 — fails closed: bytes that cannot be re-encoded are never served (404, no body bytes, no redirect)', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue({
      storagePath: 'org/req/att-bad.jpg',
      mimeType: 'image/jpeg',
      filename: 'bad',
    });
    // A JPEG start followed by GPS-looking text: not decodable.
    const junk = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, ...Buffer.from('Exif\0\0PinCam GPS')]);
    downloadMock.mockResolvedValue({ data: blobFor(junk), error: null });
    const res = await callRoute(TOKEN, '0');
    expect(res.status).toBe(404);
    expect(res.headers.get('location')).toBeNull();
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.includes(Buffer.from('PinCam'))).toBe(false);
  });

  it('L1 — an old JPEG with GPS whose last bytes were cut off is served as a clean image, not a 404', async () => {
    const raw = Buffer.alloc(320 * 240 * 3);
    for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 7919 + (i >> 5) * 31) % 256;
    const whole = await sharp(raw, { raw: { width: 320, height: 240, channels: 3 } })
      .jpeg({ quality: 90 })
      .withExif(GPS_EXIF)
      .toBuffer();
    expect(hasGpsIfd(whole)).toBe(true);
    const cut = whole.subarray(0, whole.length - Math.floor(whole.length / 10));
    resolveMaintenanceSharePhotoMock.mockResolvedValue({ storagePath: 'org/req/att-cut.jpg', mimeType: 'image/jpeg', filename: 'cut' });
    downloadMock.mockResolvedValue({ data: blobFor(new Uint8Array(cut)), error: null });
    const res = await callRoute(TOKEN, '0');
    expect(res.status).toBe(200);
    const body = Buffer.from(await res.arrayBuffer());
    expect((await sharp(body).metadata()).exif).toBeUndefined();
    // No EXIF block at all (a two-byte tag pair can occur by chance inside
    // 50 KB of compressed pixels, so the GPS pointer is not searched here).
    expect(body.includes(Buffer.from('Exif\0\0'))).toBe(false);
    expect(body.includes(Buffer.from('PinCam'))).toBe(false);
  });

  it('finding 5 — a stored type outside JPEG, PNG and WEBP is never served', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue({
      storagePath: 'org/req/att.gif',
      mimeType: 'image/gif',
      filename: 'odd',
    });
    downloadMock.mockResolvedValue({ data: blobFor(await photoWithGps('jpeg')), error: null });
    expect((await callRoute(TOKEN, '0')).status).toBe(404);
  });

  it('finding 5 — the stored type names the output: a PNG row whose bytes are a JPEG is served as a clean PNG, never the stored bytes', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue({
      storagePath: 'org/req/att.png',
      mimeType: 'image/png',
      filename: 'mixed',
    });
    downloadMock.mockResolvedValue({ data: blobFor(await photoWithGps('jpeg')), error: null });
    const res = await callRoute(TOKEN, '0');
    expect(res.status).toBe(200);
    const body = Buffer.from(await res.arrayBuffer());
    expect((await sharp(body).metadata()).format).toBe('png');
    expect(hasGpsIfd(body)).toBe(false);
  });

  it('404s (generic) for a too-short or oversized token, BEFORE spending any rate-limit budget or resolving', async () => {
    await expect((await callRoute('short', '0')).status).toBe(404);
    await expect((await callRoute('a'.repeat(200), '0')).status).toBe(404);
    expect(checkRateLimitMock).not.toHaveBeenCalled();
    expect(resolveMaintenanceSharePhotoMock).not.toHaveBeenCalled();
  });

  it('404s for a malformed `n` (non-numeric, negative, decimal) — bounded strictly to a bare non-negative integer', async () => {
    for (const bad of ['-1', '1.5', 'abc', '', '0x1', '1e3']) {
      const res = await callRoute(TOKEN, bad);
      expect(res.status).toBe(404);
    }
    expect(resolveMaintenanceSharePhotoMock).not.toHaveBeenCalled();
  });

  it('404s when the photo does not resolve (unknown/revoked/expired token, or an out-of-range index) — resolveMaintenanceSharePhoto owns that bounds check', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue(null);
    const res = await callRoute(TOKEN, '99');
    expect(res.status).toBe(404);
    expect(downloadMock).not.toHaveBeenCalled();
  });

  it('404s when the Storage download fails — never a 500, never a partial/broken body', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue({
      storagePath: 'org/req/att-1.jpg',
      mimeType: 'image/jpeg',
      filename: 'break-room.jpg',
    });
    downloadMock.mockResolvedValue({ data: null, error: { message: 'object not found' } });
    const res = await callRoute(TOKEN, '0');
    expect(res.status).toBe(404);
  });

  it('rate-limits the SAME per-token bucket the page uses — hashed via hashShareToken, never a raw/sliced token (fix wave m6)', async () => {
    await callRoute(TOKEN, '0');
    expect(hashShareTokenMock).toHaveBeenCalledWith(TOKEN);
    expect(checkRateLimitMock).toHaveBeenCalledWith(
      `maintenance:share:token:sha256:${TOKEN}`,
      120,
      3600000,
      'closed',
    );
  });

  it('also rate-limits per IP via the repo\'s hardened clientIpFromRequest helper (fix wave I4) when the IP is known', async () => {
    clientIpFromRequestMock.mockReturnValue('203.0.113.9');
    await callRoute(TOKEN, '0');
    expect(checkRateLimitMock).toHaveBeenCalledWith('maintenance:share:ip:203.0.113.9', 60, 3600000, 'closed');
  });

  it('MUTATION GUARD (I4) — skips the IP bucket when unresolved ("unknown") rather than collapsing every such caller onto one global bucket', async () => {
    clientIpFromRequestMock.mockReturnValue('unknown');
    await callRoute(TOKEN, '0');
    const ipCalls = checkRateLimitMock.mock.calls.filter(
      (call) => typeof call[0] === 'string' && call[0].startsWith('maintenance:share:ip:'),
    );
    expect(ipCalls).toHaveLength(0);
  });

  it('MUTATION GUARD — a rate-limited token bucket 404s and never calls the resolver or Storage', async () => {
    checkRateLimitMock.mockImplementation(async (key: string) => ({
      allowed: !key.startsWith('maintenance:share:token:'),
      count: 999,
      resetAt: Date.now(),
    }));
    const res = await callRoute(TOKEN, '0');
    expect(res.status).toBe(404);
    expect(resolveMaintenanceSharePhotoMock).not.toHaveBeenCalled();
    expect(downloadMock).not.toHaveBeenCalled();
  });

  it('MUTATION GUARD — a rate-limited IP bucket 404s the same way when the IP is known', async () => {
    clientIpFromRequestMock.mockReturnValue('203.0.113.9');
    checkRateLimitMock.mockImplementation(async (key: string) => ({
      allowed: !key.startsWith('maintenance:share:ip:'),
      count: 999,
      resetAt: Date.now(),
    }));
    const res = await callRoute(TOKEN, '0');
    expect(res.status).toBe(404);
    expect(resolveMaintenanceSharePhotoMock).not.toHaveBeenCalled();
  });
});

describe('finding 5 — only the public link re-encodes on the way out; the signed-in app is unchanged', () => {
  it('stripMetadataForServing is used by this route alone (signed-in views keep their signed URLs as today)', () => {
    const src = path.resolve(__dirname, '../../../../..');
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && readFileSync(full, 'utf8').includes('stripMetadataForServing')) {
          users.push(path.relative(src, full));
        }
      }
    };
    walk(src);
    expect(users.sort()).toEqual(['app/m/[token]/photo/[n]/route.ts', 'lib/image-reencode.ts']);
  });
});

describe('a cleaned photo is kept in the data cache, behind the token check', () => {
  const PHOTO = {
    storagePath: 'org/req/att-9.jpg',
    mimeType: 'image/jpeg',
    filename: 'boiler.jpg',
    attachmentId: 'att-9',
    createdAt: '2026-08-01T10:00:00Z',
  };

  it('cleans a stored photo once: the next request for it is served from the cache without a download', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue(PHOTO);
    downloadMock.mockResolvedValue({ data: blobFor(await photoWithGps('jpeg')), error: null });
    const first = await callRoute(TOKEN, '0');
    expect(first.status).toBe(200);
    const firstBody = Buffer.from(await first.arrayBuffer());
    const second = await callRoute(TOKEN, '0');
    expect(second.status).toBe(200);
    const secondBody = Buffer.from(await second.arrayBuffer());
    expect(secondBody.equals(firstBody)).toBe(true);
    expect(hasGpsIfd(secondBody)).toBe(false);
    expect(second.headers.get('content-type')).toBe('image/jpeg');
    expect(second.headers.get('cache-control')).toBe('private, no-store');
    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(cacheKeyParts).toContainEqual(['maintenance-share-photo-v1']);
    // Keyed by the stored version, never by the token.
    expect([...cacheStore.keys()].join()).not.toContain(TOKEN);
    expect([...cacheStore.keys()][0]).toContain('att-9');
  });

  it('a link that no longer resolves stops at once: 404, the cache is not consulted', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue(PHOTO);
    downloadMock.mockResolvedValue({ data: blobFor(await cleanPhoto()), error: null });
    expect((await callRoute(TOKEN, '0')).status).toBe(200);
    resolveMaintenanceSharePhotoMock.mockResolvedValue(null);
    const cachedBefore = cacheKeyParts.length;
    const res = await callRoute(TOKEN, '0');
    expect(res.status).toBe(404);
    expect(cacheKeyParts.length).toBe(cachedBefore);
  });

  it('another version of the attachment is cleaned afresh', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue(PHOTO);
    downloadMock.mockResolvedValue({ data: blobFor(await cleanPhoto()), error: null });
    await callRoute(TOKEN, '0');
    resolveMaintenanceSharePhotoMock.mockResolvedValue({ ...PHOTO, attachmentId: 'att-10' });
    await callRoute(TOKEN, '0');
    expect(downloadMock).toHaveBeenCalledTimes(2);
  });

  it('a failure is not kept: a failed download 404s and the next request tries again', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue(PHOTO);
    downloadMock.mockResolvedValueOnce({ data: null, error: { message: 'made up' } });
    const failed = await callRoute(TOKEN, '0');
    expect(failed.status).toBe(404);
    expect(await failed.text()).toBe('Not found');
    downloadMock.mockResolvedValue({ data: blobFor(await cleanPhoto()), error: null });
    expect((await callRoute(TOKEN, '0')).status).toBe(200);
    expect(downloadMock).toHaveBeenCalledTimes(2);
  });

  it('bytes that cannot be cleaned answer the same 404 as every other miss, and are not kept', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue(PHOTO);
    downloadMock.mockResolvedValue({ data: blobFor(new Uint8Array([1, 2, 3, 4])), error: null });
    const res = await callRoute(TOKEN, '0');
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not found');
    expect(res.headers.get('content-type')).toBe(
      (await callRoute('short', '0')).headers.get('content-type'),
    );
    expect(cacheStore.size).toBe(0);
  });

  it('a photo too large for the cache is served, and cleaned again next time', async () => {
    resolveMaintenanceSharePhotoMock.mockResolvedValue({ ...PHOTO, mimeType: 'image/png' });
    const data = Buffer.alloc(800 * 600 * 3);
    let x = 3;
    for (let i = 0; i < data.length; i += 1) {
      x = (Math.imul(x, 1_103_515_245) + 12_345) >>> 0;
      data[i] = x >>> 24;
    }
    const big = new Uint8Array(
      await sharp(data, { raw: { width: 800, height: 600, channels: 3 } })
        .png()
        .toBuffer(),
    );
    downloadMock.mockResolvedValue({ data: blobFor(big), error: null });
    const first = await callRoute(TOKEN, '0');
    expect(first.status).toBe(200);
    expect((await first.arrayBuffer()).byteLength).toBeGreaterThan(1_400_000);
    const second = await callRoute(TOKEN, '0');
    expect(second.status).toBe(200);
    expect([...cacheStore.values()]).toEqual(['']);
    expect(downloadMock).toHaveBeenCalledTimes(2);
  });
});
