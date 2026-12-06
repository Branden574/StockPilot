import { beforeEach, describe, expect, it, vi } from 'vitest';

// A production build bundles upload-checks into several route groups, and
// each copy evaluates the module again. The throttles and read slots that are
// meant to be one per server instance live on globalThis, so a second copy
// sees what the first one did.

const { reportMock } = vi.hoisted(() => ({ reportMock: vi.fn(async () => undefined) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: reportMock }));
vi.mock('@/server/security/events', () => ({ recordSecurityEvent: vi.fn(async () => undefined) }));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => {
    throw new Error('outside a request');
  }),
}));

const STATE_KEY = Symbol.for('stockpilot.upload-checks.state.v1');

/** A JPEG with a video-like tail after its end: accepted, with the image_trailer note. */
const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const JPEG = [
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x02, 0x00, 0x03, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9,
];
const MOTION_PHOTO = Uint8Array.from([
  ...JPEG,
  0, 0, 0, 0x18, ...ascii('ftypmp42'), 0, 0, 0, 0, ...ascii('isommp42'), ...new Array(40).fill(7),
]);
const base = {
  surface: 'maintenance_photo' as const,
  organizationId: '11111111-1111-4111-8111-111111111111',
  accept: ['jpeg', 'pdf'] as const,
};

type Copy = typeof import('./upload-checks');

async function twoCopies(): Promise<[Copy, Copy]> {
  vi.resetModules();
  const first = await import('./upload-checks');
  vi.resetModules();
  const second = await import('./upload-checks');
  expect(second).not.toBe(first);
  return [first, second];
}

beforeEach(() => {
  vi.clearAllMocks();
  delete (globalThis as Record<symbol, unknown>)[STATE_KEY];
});

describe('upload checks keep one state per process across module copies', () => {
  it('the note tally is shared: the second copy does not report a note the first already reported', async () => {
    const [first, second] = await twoCopies();
    expect(await first.checkUploadBytes(MOTION_PHOTO, base)).toMatchObject({ ok: true });
    expect(reportMock).toHaveBeenCalledTimes(1);
    expect(await second.checkUploadBytes(MOTION_PHOTO, base)).toMatchObject({ ok: true });
    expect(reportMock).toHaveBeenCalledTimes(1);
  });

  it('the second copy resets what the first one tallied', async () => {
    const [first, second] = await twoCopies();
    await first.checkUploadBytes(MOTION_PHOTO, base);
    second.resetUploadNotesForTests();
    await first.checkUploadBytes(MOTION_PHOTO, base);
    expect(reportMock).toHaveBeenCalledTimes(2);
  });

  it('the report clock, remembered caps and hold read slots are one object for both copies', async () => {
    const [first, second] = await twoCopies();
    const shared = (globalThis as Record<symbol, unknown>)[STATE_KEY] as {
      lastHoldReport: Map<string, number>;
      capsSeen: Map<string, number>;
      holdReadsRunning: number;
      holdReadUploaders: Set<string>;
    };
    expect(shared).toBeDefined();
    shared.lastHoldReport.set('x', 1);
    shared.capsSeen.set('global', Date.now() + 60_000);
    shared.holdReadsRunning = 2;
    shared.holdReadUploaders.add('someone');
    // Either copy's reset reaches the very same state.
    first.resetHeldMemoryForTests();
    expect(shared.lastHoldReport.size).toBe(0);
    expect(shared.capsSeen.size).toBe(0);
    expect(shared.holdReadsRunning).toBe(0);
    expect(shared.holdReadUploaders.size).toBe(0);
    shared.holdReadsRunning = 3;
    shared.holdReadUploaders.add('else');
    second.resetHeldMemoryForTests();
    expect(shared.holdReadsRunning).toBe(0);
    expect(shared.holdReadUploaders.size).toBe(0);
    expect((globalThis as Record<symbol, unknown>)[STATE_KEY]).toBe(shared);
  });
});
