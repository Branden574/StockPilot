import { beforeEach, describe, expect, it, vi } from 'vitest';

import { storedWorkspaceEntries } from './__fixtures__/saved-workspace';
import { SIGN_IN_AGAIN_COPY } from './api-error-body';
import { CONNECTION_FAILURE_COPY } from './connection-copy';
import {
  countPhoto,
  emptyPhotoTally,
  ITEM_PHOTO_BEING_SAVED_WAIT_MS,
  ITEM_PHOTO_FINALIZE_ATTEMPTS,
  ITEM_PHOTO_FINALIZE_TIMEOUT_MS,
  ITEM_PHOTO_PUT_TIMEOUT_MS,
  ITEM_PHOTO_UNAVAILABLE_WAIT_MS,
  ITEM_PHOTO_UNCONFIRMED_COPY,
  newItemPhotoFailureAlert,
  uploadItemPhoto,
  type PhotoTally,
} from './item-photo-upload';
import { PHOTO_PUT_FAILED_COPY } from './signed-photo-upload';
import { isUpdatePromptHeld, updatePromptHoldReasons, writesInFlight } from './update-prompt-holds';

/**
 * Stage 6c-1a: an item photo taken on the phone goes THROUGH THE SERVER.
 *
 * The three phone uploaders (new item, replace photo, scan capture) call
 * uploadItemPhoto, which resizes on the phone as before, asks the server for
 * a signed upload URL (the mint), PUTs the photo there, and asks the server
 * to finalize it (check the stored bytes, make the thumbnail, write the row).
 * The phone makes no thumbnail and writes nothing to storage or to the table
 * itself any more.
 *
 * Executed against the REAL api.ts with a recording fetch, so the order of
 * the calls, their bodies and the headers every call carries (the bearer, the
 * workspace, and the app version headers) are what the phone really sends.
 * The PUT is expo-file-system's native upload task, recorded in its place.
 * Made-up ids only.
 */

vi.hoisted(() => {
  (globalThis as Record<string, unknown>).__DEV__ = true;
});

const ITEM = '0b000000-0000-4000-8000-000000000002';
const ORG = '0a000000-0000-4000-8000-000000000001';
const MINTED_PATH = `${ORG}/items/${ITEM}/0c000000-0000-4000-8000-000000000003.jpg`;
const SIGNED_URL = 'https://storage.example.test/upload/sign/item-images/minted?token=t';
const UPDATE_ID = '0d000000-0000-4000-8000-000000000004';
const REFUSED =
  'This file did not pass our checks, so it was not added. Try exporting or saving the file again, or send it another way.';
/** The server's "being saved" 409, as it answers it: the one 409 the phone sends again. */
const BEING_SAVED = {
  status: 409,
  body: { error: 'conflict', message: 'This photo is already being saved.', details: { reason: 'being_saved' } },
} as const;

const state = vi.hoisted(() => ({
  saved: {} as Record<string, string>,
  session: { access_token: 'token-u2', user: { id: 'u2' } } as null | {
    access_token: string;
    user: { id: string };
  },
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(async (key: string) => state.saved[key] ?? null) },
}));
vi.mock('expo-constants', () => ({
  default: {
    expoConfig: { version: '1.4.0', extra: {} },
    platform: { ios: { buildNumber: '57' } },
    manifest2: { id: '0d000000-0000-4000-8000-000000000004' },
  },
}));
vi.mock('./supabase', () => ({
  supabase: { auth: { getSession: vi.fn(async () => ({ data: { session: state.session } })) } },
  readDeviceAuthSession: vi.fn(async () => ({ present: true, userId: 'u2' })),
}));
vi.mock('./account-eviction', () => ({ notifyUnauthorized: vi.fn() }));
vi.mock('./request-cancellation', () => ({ registerInFlight: vi.fn(() => vi.fn()) }));

const imageResizeMock = vi.hoisted(() => ({ resizeForUpload: vi.fn() }));
vi.mock('./image-resize', () => imageResizeMock);

const manipulatorMock = vi.hoisted(() => ({
  manipulateAsync: vi.fn(),
  SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' },
}));
vi.mock('expo-image-manipulator', () => manipulatorMock);

const fsMock = vi.hoisted(() => ({
  createUploadTask: vi.fn(),
  uploadAsync: vi.fn(),
  FileSystemUploadType: { BINARY_CONTENT: 0, MULTIPART: 1 },
  FileSystemSessionType: { BACKGROUND: 0, FOREGROUND: 1 },
}));
// The id signed-photo-upload.ts imports (the URI-string API lives in /legacy).
vi.mock('expo-file-system/legacy', () => fsMock);

/** Every step in order: a fetch to our API, or the native PUT. */
type Step =
  | { kind: 'fetch'; url: string; method: string; headers: Record<string, string>; body: unknown }
  | { kind: 'put'; url: string; uri: string; options: Record<string, unknown> };
let steps: Step[] = [];

/** 'hang': no answer until the request's own time limit aborts it (api.ts's timeout). */
type Answer = { status: number; body: unknown } | 'offline' | 'hang';
let answers: { mint: Answer; finalize: Answer };
/** Answers for the next finalize calls, in order, before `answers.finalize` is used. */
let finalizeQueue: Answer[] = [];
let putStatus = 200;

const fetchMock = vi.fn(async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
  steps.push({
    kind: 'fetch',
    url,
    method: init.method,
    headers: init.headers,
    body: init.body ? JSON.parse(init.body) : undefined,
  });
  const answer = url.endsWith('/images/upload-url')
    ? answers.mint
    : (finalizeQueue.shift() ?? answers.finalize);
  if (answer === 'offline') throw new TypeError('Network request failed');
  if (answer === 'hang') {
    await new Promise<never>((_resolve, reject) => {
      (init as { signal?: AbortSignal }).signal?.addEventListener('abort', () =>
        reject(new DOMException('aborted', 'AbortError')),
      );
    });
  }
  if (answer === 'hang') throw new Error('unreachable');
  return {
    ok: answer.status >= 200 && answer.status < 300,
    status: answer.status,
    text: async () => JSON.stringify(answer.body),
    json: async () => answer.body,
  };
});

const fetchSteps = () => steps.filter((s): s is Extract<Step, { kind: 'fetch' }> => s.kind === 'fetch');

beforeEach(() => {
  steps = [];
  finalizeQueue = [];
  putStatus = 200;
  state.saved = Object.fromEntries(storedWorkspaceEntries({ orgId: ORG, ownerId: 'u2' }));
  state.session = { access_token: 'token-u2', user: { id: 'u2' } };
  answers = {
    mint: {
      status: 200,
      body: { path: MINTED_PATH, signedUrl: SIGNED_URL, token: 't', contentType: 'image/jpeg', maxBytes: 10 },
    },
    finalize: {
      status: 200,
      body: {
        id: 'img-1',
        path: MINTED_PATH,
        thumbPath: MINTED_PATH.replace('.jpg', '-thumb.webp'),
        alreadyRecorded: false,
        replaced: 0,
      },
    },
  };
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  imageResizeMock.resizeForUpload.mockReset();
  imageResizeMock.resizeForUpload.mockResolvedValue({ uri: 'file:///resized.jpg', ext: 'jpg' });
  manipulatorMock.manipulateAsync.mockReset();
  manipulatorMock.manipulateAsync.mockResolvedValue({ uri: 'file:///converted.jpg' });
  fsMock.uploadAsync.mockReset();
  fsMock.createUploadTask.mockReset();
  fsMock.createUploadTask.mockImplementation((url: string, uri: string, options: Record<string, unknown>) => ({
    uploadAsync: async () => {
      steps.push({ kind: 'put', url, uri, options });
      return { status: putStatus, headers: {}, mimeType: null, body: '' };
    },
    cancelAsync: async () => undefined,
  }));
});

const upload = (placement: Parameters<typeof uploadItemPhoto>[0]['placement'] = { kind: 'add', primary: true }) =>
  uploadItemPhoto({ itemId: ITEM, uri: 'file:///picked.heic', placement });

describe('the order of the calls', () => {
  it('mint, then the PUT to the minted URL, then the finalize with the minted path', async () => {
    const res = await upload();
    expect(res).toEqual({
      ok: true,
      id: 'img-1',
      path: MINTED_PATH,
      thumbPath: MINTED_PATH.replace('.jpg', '-thumb.webp'),
    });
    expect(steps.map((s) => (s.kind === 'fetch' ? `${s.method} ${new URL(s.url).pathname}` : `PUT ${s.url}`))).toEqual([
      `POST /api/v1/items/${ITEM}/images/upload-url`,
      `PUT ${SIGNED_URL}`,
      `POST /api/v1/items/${ITEM}/images`,
    ]);
    const [mint, finalize] = fetchSteps();
    expect(mint!.body).toEqual({ fileExt: 'jpg' });
    expect(finalize!.body).toEqual({ path: MINTED_PATH, primary: true });
  });

  it('the PUT sends the resized file, as what it is, in a foreground session with a time limit', async () => {
    await upload();
    const put = steps.find((s): s is Extract<Step, { kind: 'put' }> => s.kind === 'put')!;
    expect(put.uri).toBe('file:///resized.jpg');
    expect(put.options).toMatchObject({
      httpMethod: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      sessionType: fsMock.FileSystemSessionType.FOREGROUND,
    });
    expect(ITEM_PHOTO_PUT_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it('no thumbnail is made or sent by the phone: one PUT, and the finalize names no thumbnail', async () => {
    await upload();
    expect(manipulatorMock.manipulateAsync).not.toHaveBeenCalled();
    expect(fsMock.uploadAsync).not.toHaveBeenCalled();
    expect(steps.filter((s) => s.kind === 'put')).toHaveLength(1);
    expect(JSON.stringify(fetchSteps()[1]!.body)).not.toMatch(/thumb/i);
  });

  it('Replace photo asks the server to replace the main photo', async () => {
    await upload({ kind: 'replace_primary' });
    expect(fetchSteps()[1]!.body).toEqual({ path: MINTED_PATH, replacePrimary: true });
  });

  it('a photo added beside others is not the main one', async () => {
    await upload({ kind: 'add', primary: false });
    expect(fetchSteps()[1]!.body).toEqual({ path: MINTED_PATH, primary: false });
  });

  it('a GIF from the library is turned into a JPEG before the mint (the bucket takes none)', async () => {
    imageResizeMock.resizeForUpload.mockResolvedValue({ uri: 'file:///small.gif', ext: 'gif' });
    await upload();
    expect(manipulatorMock.manipulateAsync).toHaveBeenCalledTimes(1);
    expect(fetchSteps()[0]!.body).toEqual({ fileExt: 'jpg' });
    expect(steps.find((s) => s.kind === 'put')).toMatchObject({ uri: 'file:///converted.jpg' });
  });

  it.each([
    ['png', 'image/png'],
    ['webp', 'image/webp'],
  ])('a %s stays a %s, declared as what it is', async (ext, mime) => {
    imageResizeMock.resizeForUpload.mockResolvedValue({ uri: `file:///small.${ext}`, ext });
    await upload();
    expect(fetchSteps()[0]!.body).toEqual({ fileExt: ext });
    expect(steps.find((s) => s.kind === 'put')).toMatchObject({ options: { headers: { 'Content-Type': mime } } });
  });
});

describe('the headers every call carries', () => {
  it('the bearer, the workspace and the app version, build and update id, on the mint and the finalize', async () => {
    await upload();
    for (const call of fetchSteps()) {
      expect(call.headers).toMatchObject({
        Authorization: 'Bearer token-u2',
        'X-Organization-Id': ORG,
        'X-App-Version': '1.4.0',
        'X-App-Build': '57',
        'X-App-Update': UPDATE_ID,
      });
    }
  });

  it('the PUT to storage carries none of our headers (only its content type)', async () => {
    await upload();
    const put = steps.find((s): s is Extract<Step, { kind: 'put' }> => s.kind === 'put')!;
    expect(put.options.headers).toEqual({ 'Content-Type': 'image/jpeg' });
  });
});

describe('a refusal reads as the server wrote it, and nothing goes further', () => {
  it("the finalize refuses the photo: not saved, with the server's own sentence", async () => {
    answers.finalize = { status: 400, body: { error: 'validation_error', message: REFUSED } };
    expect(await upload()).toEqual({ ok: false, error: REFUSED });
  });

  it('the mint refuses (no permission): no PUT, no finalize, the server sentence', async () => {
    answers.mint = { status: 403, body: { error: 'forbidden', message: 'You do not have permission to change items.' } };
    expect(await upload()).toEqual({ ok: false, error: 'You do not have permission to change items.' });
    expect(steps.map((s) => s.kind)).toEqual(['fetch']);
  });

  it('the mint limit (409): its own sentence, nothing sent', async () => {
    answers.mint = { status: 409, body: { error: 'conflict', message: 'Too many photos in the last minute. Please wait a moment and try again.' } };
    expect(await upload()).toEqual({
      ok: false,
      error: 'Too many photos in the last minute. Please wait a moment and try again.',
    });
    expect(steps.filter((s) => s.kind === 'put')).toHaveLength(0);
  });

  it('the PUT fails: no finalize, the connection sentence', async () => {
    putStatus = 400;
    expect(await upload()).toEqual({ ok: false, error: PHOTO_PUT_FAILED_COPY });
    expect(fetchSteps()).toHaveLength(1);
  });

  it('no connection at all (airplane mode before the mint): never the network layer text', async () => {
    answers.mint = 'offline';
    expect(await upload()).toEqual({ ok: false, error: CONNECTION_FAILURE_COPY });
    expect(steps.filter((s) => s.kind === 'put')).toHaveLength(0);
  });

  it('the connection drops before the finalize, every send: not saved, and the person is told to check the item', async () => {
    answers.finalize = 'offline';
    expect(await upload()).toEqual({ ok: false, error: ITEM_PHOTO_UNCONFIRMED_COPY });
  });

  it('the resize itself fails: not saved, and it never throws', async () => {
    imageResizeMock.resizeForUpload.mockRejectedValue(new Error('decode failed'));
    const res = await upload();
    expect(res.ok).toBe(false);
    expect(fetchSteps()).toHaveLength(0);
  });
});

describe('a lost answer is asked for again, never started over', () => {
  const sameRow = {
    status: 200,
    body: {
      id: 'img-1',
      path: MINTED_PATH,
      thumbPath: MINTED_PATH.replace('.jpg', '-thumb.webp'),
      alreadyRecorded: true,
      replaced: 0,
    },
  } as const;
  const finalizes = () => fetchSteps().filter((s) => s.url.endsWith(`/items/${ITEM}/images`));

  async function runWithClock(run: () => Promise<unknown>, ms: number) {
    vi.useFakeTimers();
    try {
      const done = run();
      await vi.advanceTimersByTimeAsync(ms);
      return await done;
    } finally {
      vi.useRealTimers();
    }
  }

  it('the finalize times out, the server finished anyway: the same finalize is sent again and the photo is saved, one mint, one PUT', async () => {
    finalizeQueue = ['hang', sameRow];
    const res = await runWithClock(() => upload(), ITEM_PHOTO_FINALIZE_TIMEOUT_MS + 1);
    expect(res).toEqual({ ok: true, id: 'img-1', path: MINTED_PATH, thumbPath: MINTED_PATH.replace('.jpg', '-thumb.webp') });
    expect(fetchSteps().filter((s) => s.url.endsWith('/images/upload-url'))).toHaveLength(1);
    expect(steps.filter((s) => s.kind === 'put')).toHaveLength(1);
    expect(finalizes()).toHaveLength(2);
    expect(finalizes()[1]!.body).toEqual(finalizes()[0]!.body);
    expect(finalizes()[0]!.body).toMatchObject({ path: MINTED_PATH });
  });

  it('the connection drops on the first finalize: sent again with the same path', async () => {
    finalizeQueue = ['offline', sameRow];
    expect((await upload()).ok).toBe(true);
    expect(finalizes().map((f) => (f.body as { path: string }).path)).toEqual([MINTED_PATH, MINTED_PATH]);
  });

  it('a replace is sent again as a replace', async () => {
    finalizeQueue = ['offline', sameRow];
    expect((await upload({ kind: 'replace_primary' })).ok).toBe(true);
    expect(finalizes().map((f) => f.body)).toEqual([
      { path: MINTED_PATH, replacePrimary: true },
      { path: MINTED_PATH, replacePrimary: true },
    ]);
  });

  it('the server says it is still saving this photo (409): waits, then asks again, and the photo is saved', async () => {
    finalizeQueue = [BEING_SAVED, sameRow];
    const res = await runWithClock(() => upload(), ITEM_PHOTO_BEING_SAVED_WAIT_MS);
    expect((res as { ok: boolean }).ok).toBe(true);
    expect(finalizes()).toHaveLength(2);
  });

  it('the replace was undone (409 not_replaced): its sentence once, no wait, no second send, no second photo', async () => {
    answers.finalize = {
      status: 409,
      body: {
        error: 'conflict',
        message: 'The photo could not be replaced. Try again.',
        details: { reason: 'not_replaced' },
      },
    };
    const res = await upload({ kind: 'replace_primary' });
    expect(res).toEqual({ ok: false, error: 'The photo could not be replaced. Try again.' });
    expect(finalizes()).toHaveLength(1);
    expect(steps.filter((s) => s.kind === 'put')).toHaveLength(1);
  });

  it('it never asks forever: a bounded number of sends, then a plain "could not be confirmed, check the item"', async () => {
    answers.finalize = BEING_SAVED;
    const res = await runWithClock(() => upload(), ITEM_PHOTO_BEING_SAVED_WAIT_MS * ITEM_PHOTO_FINALIZE_ATTEMPTS);
    // Never "already being saved" as the last word: nobody is still saving it as far as the phone knows.
    expect(res).toEqual({ ok: false, error: ITEM_PHOTO_UNCONFIRMED_COPY });
    expect(ITEM_PHOTO_UNCONFIRMED_COPY).toBe(
      'The photo could not be confirmed as saved. Check the item before adding it again.',
    );
    expect(ITEM_PHOTO_UNCONFIRMED_COPY).not.toMatch(/!/);
    expect(finalizes()).toHaveLength(ITEM_PHOTO_FINALIZE_ATTEMPTS);
  });

  it('a timeout, then "being saved" at the last send: the same plain sentence', async () => {
    finalizeQueue = ['offline', 'offline', 'offline', BEING_SAVED];
    expect(await upload()).toEqual({ ok: false, error: ITEM_PHOTO_UNCONFIRMED_COPY });
    expect(finalizes()).toHaveLength(ITEM_PHOTO_FINALIZE_ATTEMPTS);
  });

  it('"being saved", then a refusal at the last send: the refusal is what the person reads', async () => {
    finalizeQueue = [BEING_SAVED, { status: 400, body: { error: 'validation_error', message: REFUSED } }];
    const res = await runWithClock(() => upload(), ITEM_PHOTO_BEING_SAVED_WAIT_MS);
    expect(res).toEqual({ ok: false, error: REFUSED });
    expect(finalizes()).toHaveLength(2);
  });

  it('a 504 is sent again at once with the same path, like a timeout, and the photo is saved', async () => {
    finalizeQueue = [{ status: 504, body: { error: 'unavailable' } }, sameRow];
    expect((await upload({ kind: 'replace_primary' })).ok).toBe(true);
    expect(finalizes().map((f) => f.body)).toEqual([
      { path: MINTED_PATH, replacePrimary: true },
      { path: MINTED_PATH, replacePrimary: true },
    ]);
    expect(fetchSteps().filter((s) => s.url.endsWith('/images/upload-url'))).toHaveLength(1);
  });

  it('a 503 is sent again with the same path after a short wait (about 2 s), and the photo is saved', async () => {
    expect(ITEM_PHOTO_UNAVAILABLE_WAIT_MS).toBe(2_000);
    finalizeQueue = [{ status: 503, body: { error: 'unavailable' } }, sameRow];
    vi.useFakeTimers();
    try {
      const done = upload({ kind: 'replace_primary' });
      await vi.advanceTimersByTimeAsync(ITEM_PHOTO_UNAVAILABLE_WAIT_MS - 100);
      expect(finalizes()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(200);
      expect((await done).ok).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(finalizes().map((f) => (f.body as { path: string }).path)).toEqual([MINTED_PATH, MINTED_PATH]);
  });

  it("the server's busy answer (503 server_busy, the picture decoder was full, nothing written) is sent again with the same path, and the photo is saved once", async () => {
    finalizeQueue = [
      {
        status: 503,
        body: { error: 'server_busy', message: 'Something went wrong. Please try again.' },
      },
      sameRow,
    ];
    const res = await runWithClock(() => upload(), ITEM_PHOTO_UNAVAILABLE_WAIT_MS * 2);
    expect(res).toMatchObject({ ok: true });
    expect(finalizes().map((f) => (f.body as { path: string }).path)).toEqual([
      MINTED_PATH,
      MINTED_PATH,
    ]);
    expect(fetchSteps().filter((s) => s.url.endsWith('/images/upload-url'))).toHaveLength(1);
  });

  it('503 every time: the same cap of sends, then "The server had a problem. Try again in a moment."', async () => {
    answers.finalize = { status: 503, body: { error: 'unavailable' } };
    const res = await runWithClock(() => upload(), ITEM_PHOTO_UNAVAILABLE_WAIT_MS * ITEM_PHOTO_FINALIZE_ATTEMPTS);
    expect(res).toEqual({ ok: false, error: 'The server had a problem. Try again in a moment.' });
    expect(finalizes()).toHaveLength(ITEM_PHOTO_FINALIZE_ATTEMPTS);
  });

  it('503s with one 504 among them: the person is told to check the item (that send got no answer)', async () => {
    finalizeQueue = [
      { status: 503, body: { error: 'unavailable' } },
      { status: 504, body: { error: 'unavailable' } },
      { status: 503, body: { error: 'unavailable' } },
    ];
    answers.finalize = { status: 503, body: { error: 'unavailable' } };
    const res = await runWithClock(() => upload(), ITEM_PHOTO_UNAVAILABLE_WAIT_MS * ITEM_PHOTO_FINALIZE_ATTEMPTS);
    expect(res).toEqual({ ok: false, error: ITEM_PHOTO_UNCONFIRMED_COPY });
    expect(finalizes()).toHaveLength(ITEM_PHOTO_FINALIZE_ATTEMPTS);
  });

  it('a 409 that is not "being saved" (the per-person limit) is final: one send, the server sentence', async () => {
    answers.finalize = {
      status: 409,
      body: { error: 'conflict', message: 'Too many photos in the last minute. Please wait a moment and try again.' },
    };
    expect(await upload()).toEqual({
      ok: false,
      error: 'Too many photos in the last minute. Please wait a moment and try again.',
    });
    expect(finalizes()).toHaveLength(1);
  });

  it('"being saved", then the per-person limit: the limit sentence, never the could-not-be-confirmed one', async () => {
    finalizeQueue = [
      BEING_SAVED,
      { status: 409, body: { error: 'conflict', message: 'Too many photos in the last minute. Please wait a moment and try again.' } },
    ];
    const res = await runWithClock(() => upload(), ITEM_PHOTO_BEING_SAVED_WAIT_MS);
    expect(res).toEqual({
      ok: false,
      error: 'Too many photos in the last minute. Please wait a moment and try again.',
    });
    expect(finalizes()).toHaveLength(2);
  });

  it('a 500 is not sent again: one send, its sentence', async () => {
    answers.finalize = { status: 500, body: { error: 'internal_error', message: 'Something went wrong. Please try again.' } };
    expect(await upload()).toEqual({ ok: false, error: 'Something went wrong. Please try again.' });
    expect(finalizes()).toHaveLength(1);
  });

  it('no answer at all every time: a bounded number of sends, then "check the item"', async () => {
    answers.finalize = 'offline';
    expect(await upload()).toEqual({ ok: false, error: ITEM_PHOTO_UNCONFIRMED_COPY });
    expect(finalizes()).toHaveLength(ITEM_PHOTO_FINALIZE_ATTEMPTS);
  });

  it('every send timing out ends with "check the item" (the server may have finished)', async () => {
    answers.finalize = 'hang';
    const res = await runWithClock(() => upload(), ITEM_PHOTO_FINALIZE_TIMEOUT_MS * ITEM_PHOTO_FINALIZE_ATTEMPTS + 1);
    expect(res).toEqual({ ok: false, error: ITEM_PHOTO_UNCONFIRMED_COPY });
    expect(finalizes()).toHaveLength(ITEM_PHOTO_FINALIZE_ATTEMPTS);
  });

  it("an answer about the photo (a refusal) is final: sent once, never again", async () => {
    answers.finalize = { status: 400, body: { error: 'validation_error', message: REFUSED } };
    expect(await upload()).toEqual({ ok: false, error: REFUSED });
    expect(finalizes()).toHaveLength(1);
  });
});

describe('the app-update pop-up waits for the whole upload, on every screen that calls it', () => {
  it('held through the wait between sends, when no request is in flight; released when the upload ends', async () => {
    expect(isUpdatePromptHeld()).toBe(false);
    finalizeQueue = [
      BEING_SAVED,
      { status: 200, body: { id: 'img-1', path: MINTED_PATH, thumbPath: null, alreadyRecorded: true, replaced: 0 } },
    ];
    vi.useFakeTimers();
    try {
      const done = upload();
      // Into the wait after the 409: nothing is in flight, and the pop-up is still held.
      await vi.advanceTimersByTimeAsync(ITEM_PHOTO_BEING_SAVED_WAIT_MS / 2);
      expect(fetchSteps().filter((s) => s.url.endsWith(`/items/${ITEM}/images`))).toHaveLength(1);
      expect(writesInFlight()).toBe(0);
      expect(isUpdatePromptHeld()).toBe(true);
      expect(updatePromptHoldReasons()).toEqual(['flow']);
      await vi.advanceTimersByTimeAsync(ITEM_PHOTO_BEING_SAVED_WAIT_MS);
      expect((await done).ok).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(isUpdatePromptHeld()).toBe(false);
  });

  it('released when the upload fails too', async () => {
    answers.finalize = { status: 400, body: { error: 'validation_error', message: REFUSED } };
    expect((await upload()).ok).toBe(false);
    expect(isUpdatePromptHeld()).toBe(false);
  });

  it('held from the first step (the resize), before any request', async () => {
    let heldAtResize = false;
    imageResizeMock.resizeForUpload.mockImplementation(async () => {
      heldAtResize = isUpdatePromptHeld() && writesInFlight() === 0;
      return { uri: 'file:///resized.jpg', ext: 'jpg' };
    });
    expect((await upload()).ok).toBe(true);
    expect(heldAtResize).toBe(true);
  });
});

describe('an ended sign-in and a bare code word never reach the person', () => {
  it('the finalize answers 401 unauthenticated: "Sign in again to continue."', async () => {
    answers.finalize = { status: 401, body: { error: 'unauthenticated' } };
    expect(await upload()).toEqual({ ok: false, error: SIGN_IN_AGAIN_COPY });
    expect(SIGN_IN_AGAIN_COPY).toBe('Sign in again to continue.');
    expect(fetchSteps().filter((s) => s.url.endsWith(`/items/${ITEM}/images`))).toHaveLength(1);
  });

  it('the mint answers 401: the same sentence, nothing sent after it', async () => {
    answers.mint = { status: 401, body: { error: 'unauthenticated' } };
    expect(await upload()).toEqual({ ok: false, error: SIGN_IN_AGAIN_COPY });
    expect(steps.map((s) => s.kind)).toEqual(['fetch']);
  });

  it('an answer whose message is only its code word reads as the status sentence', async () => {
    answers.finalize = { status: 500, body: { error: 'internal_error' } };
    const res = await upload();
    expect(res).toEqual({ ok: false, error: 'The server had a problem. Try again in a moment.' });
  });

  it('a 403 with no sentence reads as no access, never the code', async () => {
    answers.mint = { status: 403, body: { error: 'forbidden' } };
    expect(await upload()).toEqual({ ok: false, error: 'You do not have access to that.' });
  });
});

describe('New item tells the person about photos that were not saved', () => {
  const tally = (attempted: number, failed: number, firstError: string | null = null): PhotoTally => ({
    attempted,
    failed,
    firstError,
  });

  it('every photo saved, or none picked: no alert', () => {
    expect(newItemPhotoFailureAlert(tally(0, 0), { sizeRun: false })).toBeNull();
    expect(newItemPhotoFailureAlert(tally(3, 0), { sizeRun: false })).toBeNull();
  });

  it('its one photo failed: says so, that the item was saved, why, and where to add it again', () => {
    const alert = newItemPhotoFailureAlert(tally(1, 1, REFUSED), { sizeRun: false })!;
    expect(alert.title).toBe('Photo not saved');
    expect(alert.body).toBe(
      `The item was saved, but its photo was not saved. ${REFUSED} Tap Add photo to add it again on the item's page.`,
    );
  });

  it('one of three failed: names one of three', () => {
    const alert = newItemPhotoFailureAlert(tally(3, 1), { sizeRun: false })!;
    expect(alert.title).toBe('Photo not saved');
    expect(alert.body).toBe(
      "The item was saved, but 1 of its 3 photos was not saved. Tap Add photo to add it again on the item's page.",
    );
  });

  it('two of three failed: names two of three, in the plural, and says what Add photo does (one photo)', () => {
    const alert = newItemPhotoFailureAlert(tally(3, 2, CONNECTION_FAILURE_COPY), { sizeRun: false })!;
    expect(alert.title).toBe('2 photos not saved');
    expect(alert.body).toBe(
      `The item was saved, but 2 of its 3 photos were not saved. ${CONNECTION_FAILURE_COPY} Tap Add photo to add one now. The others can be added on the website.`,
    );
  });

  it('all of them failed: none of its photos', () => {
    const alert = newItemPhotoFailureAlert(tally(3, 3), { sizeRun: false })!;
    expect(alert.title).toBe('3 photos not saved');
    expect(alert.body).toBe(
      'The item was saved, but none of its 3 photos were saved. Tap Add photo to add one now. The others can be added on the website.',
    );
  });

  it('a size run: the sizes were saved, counted in photo uploads, opened size by size', () => {
    const alert = newItemPhotoFailureAlert(tally(6, 2), { sizeRun: true })!;
    expect(alert.title).toBe('2 photos not saved');
    expect(alert.body).toBe(
      'The sizes were saved, but 2 of the 6 photo uploads were not saved. Open each size to add its photos again.',
    );
  });

  it('the tally counts every outcome and keeps the first reason', () => {
    const t = emptyPhotoTally();
    countPhoto(t, { ok: true, id: 'a', path: 'p', thumbPath: null });
    countPhoto(t, { ok: false, error: 'first' });
    countPhoto(t, { ok: false, error: 'second' });
    expect(t).toEqual({ attempted: 3, failed: 2, firstError: 'first' });
  });
});

// Added by wave4/phone-small-fixes (N38a): what the new-item screen says when the sizes were saved by a 409 before the
// photos picked on the form were sent. The tally comes from photosAfterSavedRefusal (item-create.ts); the sentence is the
// existing one for a run.
describe('newItemPhotoFailureAlert — sizes saved by a 409 before any photo was sent', () => {
  it('says none of the picked photos were saved, and where to add them', () => {
    expect(
      newItemPhotoFailureAlert({ attempted: 3, failed: 3, firstError: null }, { sizeRun: true }),
    ).toEqual({
      title: '3 photos not saved',
      body: 'The sizes were saved, but none of the 3 photo uploads were saved. Open each size to add its photos again.',
    });
    expect(
      newItemPhotoFailureAlert({ attempted: 1, failed: 1, firstError: null }, { sizeRun: true }),
    ).toEqual({
      title: 'Photo not saved',
      body: 'The sizes were saved, but the photo was not saved. Open each size to add its photos again.',
    });
  });
});
