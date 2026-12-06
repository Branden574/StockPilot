import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// The known-malware scan's ONE shared place (stage 6e-2): the stored
// finalizes of the one upload check schedule it for an object they PASSED,
// once their answer is final, and never wait for it or let it change that
// answer. The scan itself stands in here (upload-scan.test.ts covers it);
// the coverage table is the real one. Made-up bytes and names only.
// ---------------------------------------------------------------------------

const { fetchObjectWindowMock, fetchObjectWholeMock } = vi.hoisted(() => ({
  fetchObjectWindowMock: vi.fn(),
  fetchObjectWholeMock: vi.fn(),
}));
vi.mock('@/lib/storage-object-prefix', () => ({
  fetchObjectPrefix: vi.fn(),
  fetchObjectWindow: fetchObjectWindowMock,
  fetchObjectWhole: fetchObjectWholeMock,
  STORAGE_WHOLE_READ_LIMIT_MS: 20_000,
}));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => {
    throw new Error('outside a request');
  }),
}));
vi.mock('./upload-scan', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./upload-scan')>()),
  scanStoredUploadLater: vi.fn(),
}));

import { UPLOAD_CHECK_BUDGET_MS } from '@/lib/storage-steps';
import { concat, tinyPng } from '@/test/upload-fixtures';

import {
  checkStoredUpload,
  checkStoredUploadSignature,
  UPLOAD_NOT_CHECKED_MESSAGE,
  type StoredUploadBucket,
  type UploadSurface,
} from './upload-checks';
import { scanStoredUploadLater, UPLOAD_SCAN_COVERAGE } from './upload-scan';

const scan = vi.mocked(scanStoredUploadLater);
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const PATH = `${ORG}/made-up/photo.png`;
const PNG = tinyPng();
const ascii = (s: string) => new TextEncoder().encode(s);
const MP4 = concat(
  Uint8Array.from([0, 0, 0, 0x18]),
  ascii('ftypisom'),
  Uint8Array.from([0, 0, 2, 0]),
  ascii('isommp41'),
  Uint8Array.from([0, 0, 0, 8]),
  ascii('moov'),
);
const HTML = ascii('<!DOCTYPE html><p>not an image</p>');

function bucket(): StoredUploadBucket {
  return {
    remove: vi.fn(async (paths: string[]) => ({ data: paths.map((name) => ({ name })), error: null })),
    createSignedUrl: vi.fn(),
    info: vi.fn(),
  } as unknown as StoredUploadBucket;
}

function input(surface: UploadSurface = 'po_attachment') {
  return {
    surface,
    accept: ['png', 'pdf', 'jpeg', 'webp'] as const,
    organizationId: ORG,
    maxBytes: 15 * 1024 * 1024,
    removeOnRefusal: [PATH],
    stillNamed: vi.fn(async () => false),
    removedBy: { organizationId: ORG, userId: USER },
    unreadableMessage: 'This file could not be read.',
  };
}

beforeEach(() => {
  fetchObjectWindowMock.mockResolvedValue({ prefix: PNG, totalSize: PNG.byteLength });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a passed stored object is scheduled for the scan, once, after the answer', () => {
  it('checkStoredUpload: the same store and object, its size, the surface and the server-built organization', async () => {
    const store = bucket();
    const out = await checkStoredUpload(store, PATH, input('item_photo'));
    expect(out.ok).toBe(true);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(scan).toHaveBeenCalledWith({
      store,
      path: PATH,
      sizeBytes: PNG.byteLength,
      surface: 'item_photo',
      organizationId: ORG,
      headers: null,
    });
  });

  it('never awaited: a scan that never settles does not hold the answer', async () => {
    scan.mockImplementation(() => new Promise<never>(() => undefined) as unknown as undefined);
    const out = await checkStoredUpload(bucket(), PATH, input());
    expect(out.ok).toBe(true);
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it('never changes the answer: a scan that throws leaves the very same answer', async () => {
    const plain = await checkStoredUpload(bucket(), PATH, input());
    scan.mockImplementation(() => {
      throw new Error('scheduling failed');
    });
    const withThrow = await checkStoredUpload(bucket(), PATH, input());
    expect(withThrow).toEqual(plain);
  });

  it('checkStoredUploadSignature: a video by its stated size (the window is not the whole)', async () => {
    fetchObjectWindowMock.mockResolvedValue({ prefix: MP4, totalSize: 300 * 1024 * 1024 });
    const store = bucket();
    const out = await checkStoredUploadSignature(store, `${ORG}/made-up/video.mp4`, {
      ...input('procedure_video'),
      accept: ['mp4', 'quicktime', 'webm'],
      maxBytes: 500 * 1024 * 1024,
    });
    expect(out.ok).toBe(true);
    expect(scan).toHaveBeenCalledWith(
      expect.objectContaining({ store, path: `${ORG}/made-up/video.mp4`, sizeBytes: 300 * 1024 * 1024, surface: 'procedure_video' }),
    );
  });

  it('every surface the coverage table scans at its finalize is scheduled from it', async () => {
    const atFinalize = (Object.keys(UPLOAD_SCAN_COVERAGE) as UploadSurface[]).filter(
      (s) => UPLOAD_SCAN_COVERAGE[s].how === 'at_finalize',
    );
    expect(atFinalize.length).toBeGreaterThanOrEqual(9);
    for (const surface of atFinalize) {
      scan.mockClear();
      await checkStoredUpload(bucket(), PATH, input(surface));
      expect(scan, surface).toHaveBeenCalledTimes(1);
      expect(scan.mock.calls[0]![0].surface).toBe(surface);
    }
  });

  it('a surface the table does not scan at its finalize is not scheduled from it', async () => {
    for (const surface of ['maintenance_photo', 'po_import_file', 'identify_photo'] as const) {
      scan.mockClear();
      await checkStoredUpload(bucket(), PATH, input(surface));
      expect(scan, surface).not.toHaveBeenCalled();
    }
  });
});

describe('nothing is scheduled for an object the check did not pass', () => {
  it('a refused file', async () => {
    fetchObjectWindowMock.mockResolvedValue({ prefix: HTML, totalSize: HTML.byteLength });
    const out = await checkStoredUpload(bucket(), PATH, input());
    expect(out.ok).toBe(false);
    expect(scan).not.toHaveBeenCalled();
  });

  it('an object over the ceiling, an empty one, one that cannot be read', async () => {
    fetchObjectWindowMock.mockResolvedValueOnce({ prefix: new Uint8Array(0), totalSize: 99e6, overLimit: true });
    expect((await checkStoredUpload(bucket(), PATH, input())).ok).toBe(false);
    fetchObjectWindowMock.mockResolvedValueOnce({ prefix: new Uint8Array(0), totalSize: 0 });
    expect((await checkStoredUpload(bucket(), PATH, input())).ok).toBe(false);
    fetchObjectWindowMock.mockResolvedValueOnce(null);
    expect((await checkStoredUpload(bucket(), PATH, input())).ok).toBe(false);
    expect(scan).not.toHaveBeenCalled();
  });

  it('a video with the wrong signature', async () => {
    fetchObjectWindowMock.mockResolvedValue({ prefix: HTML, totalSize: HTML.byteLength });
    const out = await checkStoredUploadSignature(bucket(), PATH, { ...input('procedure_video'), accept: ['mp4'] });
    expect(out.ok).toBe(false);
    expect(scan).not.toHaveBeenCalled();
  });

  it('a check whose deadline answered first, even when its steps pass the object later (fake timers)', async () => {
    vi.useFakeTimers();
    let release!: (v: unknown) => void;
    fetchObjectWindowMock.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    const pending = checkStoredUpload(bucket(), PATH, input());
    await vi.advanceTimersByTimeAsync(UPLOAD_CHECK_BUDGET_MS);
    const out = await pending;
    expect(out).toEqual({ ok: false, family: null, message: UPLOAD_NOT_CHECKED_MESSAGE });
    // The steps go on and pass the object after the answer was given.
    release({ prefix: PNG, totalSize: PNG.byteLength });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(scan).not.toHaveBeenCalled();
  });
});
