import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import { declarationPin } from '@/test/stated-cache-key';

vi.mock('next/cache', () => ({ unstable_cache: vi.fn((fn: unknown) => fn) }));

import { unstable_cache } from 'next/cache';

import {
  PDF_IMAGE_DATA_URI_KEY,
  PDF_LOGO_DATA_URI_KEY,
  PDF_RETRIED_IMAGE_DATA_URI_KEY,
  PDF_SIZED_IMAGE_DATA_URI_KEY,
} from './image-prefetch';

// unstable_cache ran for all four functions when the module loaded.
const CALLS = vi.mocked(unstable_cache).mock.calls as unknown as Array<
  [(...a: unknown[]) => unknown, string[], { revalidate: number; tags: string[] }]
>;
const callFor = (key: string) => CALLS.find(([, keys]) => keys[0] === key);

const TWENTY_FIVE_DAYS = 25 * 24 * 60 * 60;

describe('image-prefetch.ts cached data-URI functions state their own keys', () => {
  it('the unsized image function answers its constant from toString, and the key part is that constant', () => {
    expect(PDF_IMAGE_DATA_URI_KEY).toBe('pdf-image-data-uri-v8');
    const call = callFor(PDF_IMAGE_DATA_URI_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(PDF_IMAGE_DATA_URI_KEY);
    expect(call![1]).toEqual([PDF_IMAGE_DATA_URI_KEY]);
    expect(call![2].tags).toEqual(['pdf-image-data-uri']);
    expect(call![2].revalidate).toBe(TWENTY_FIVE_DAYS);
  });

  it('the sized image function answers its constant from toString, and the key part is that constant', () => {
    expect(PDF_SIZED_IMAGE_DATA_URI_KEY).toBe('pdf-image-data-uri-v6');
    const call = callFor(PDF_SIZED_IMAGE_DATA_URI_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(PDF_SIZED_IMAGE_DATA_URI_KEY);
    expect(call![1]).toEqual([PDF_SIZED_IMAGE_DATA_URI_KEY]);
    expect(call![2].tags).toEqual(['pdf-image-data-uri']);
    expect(call![2].revalidate).toBe(TWENTY_FIVE_DAYS);
  });

  it('the retry function answers its constant from toString, and the key part is that constant', () => {
    expect(PDF_RETRIED_IMAGE_DATA_URI_KEY).toBe('pdf-image-data-uri-retry-v1');
    const call = callFor(PDF_RETRIED_IMAGE_DATA_URI_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(PDF_RETRIED_IMAGE_DATA_URI_KEY);
    expect(call![1]).toEqual([PDF_RETRIED_IMAGE_DATA_URI_KEY]);
    expect(call![2].tags).toEqual(['pdf-image-data-uri']);
    expect(call![2].revalidate).toBe(10 * 60);
  });

  it('the logo function answers its constant from toString, and the key part is that constant', () => {
    expect(PDF_LOGO_DATA_URI_KEY).toBe('pdf-logo-data-uri-v3');
    const call = callFor(PDF_LOGO_DATA_URI_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(PDF_LOGO_DATA_URI_KEY);
    expect(call![1]).toEqual([PDF_LOGO_DATA_URI_KEY]);
    expect(call![2].tags).toEqual(['pdf-image-data-uri']);
    expect(call![2].revalidate).toBe(TWENTY_FIVE_DAYS);
  });

  it('the four keys differ and are versioned names, and nothing else is cached here', () => {
    const keys = [
      PDF_IMAGE_DATA_URI_KEY,
      PDF_SIZED_IMAGE_DATA_URI_KEY,
      PDF_RETRIED_IMAGE_DATA_URI_KEY,
      PDF_LOGO_DATA_URI_KEY,
    ];
    expect(new Set(keys).size).toBe(4);
    for (const k of keys) expect(k).toMatch(/^[a-z]+(-[a-z0-9]+)*-v\d+$/);
    expect(CALLS).toHaveLength(4);
  });

  it('the callbacks and their keys are pinned: an edit asks, in the same commit, whether to bump a key', () => {
    // The keys no longer move with the compiled text, so a change to what a
    // function stores (or to how long an entry lives) must bump its constant
    // by hand. Update the pin with the bump, or with a note in the commit that
    // the answer is unchanged.
    // A pin change without a key bump is right only when the stored bytes
    // cannot differ; when they can, bump the key constant, or call out in the
    // commit that revalidateTag('pdf-image-data-uri') is needed.
    const pin = declarationPin(path.resolve(__dirname, 'image-prefetch.ts'), [
      'DATA_URI_CACHE_TTL_SEC',
      'PDF_UNDECODABLE_REMEMBER_SEC',
      'PDF_IMAGE_DATA_URI_KEY',
      'PDF_SIZED_IMAGE_DATA_URI_KEY',
      'PDF_RETRIED_IMAGE_DATA_URI_KEY',
      'PDF_LOGO_DATA_URI_KEY',
      'fetchImageAsDataUri',
      'dataUriOrUndecodable',
      'fetchLogoAsDataUri',
      'getCachedImageDataUri',
      'getCachedSizedImageDataUri',
      'getRetriedImageDataUri',
      'getCachedLogoDataUri',
    ]);
    expect(pin).toBe(IMAGE_PREFETCH_PIN);
  });

  // What follows pins the code that decides WHICH BYTES are stored behind each
  // key: fetching, checking, resizing and encoding a picture, in this file and
  // in every file its callbacks reach. The key no longer moves by itself, so a
  // change to a structure check or a size limit asks, in the same commit,
  // whether to bump a key (see the note above). Left out on purpose, because
  // they only log, count or schedule and never change what is stored:
  // reasonText, recordPictureFailure, summaryLine, pdfImageLogLabel, the
  // SUMMARY_ constants, PREFETCH_CONCURRENCY, dataUriFromCaches and
  // prefetchImagesAsDataUris (they read the caches), and in image-decode.ts
  // the one-at-a-time slot and its share (HEAVY_MAX_WAITING,
  // DOCUMENT_HEAVY_AT_ONCE, HEAVY_MAX_WAIT_MS, inHeavySlot, withHeavyShare,
  // heavyDecode and their state), turnsWholePicture, SLOW_DECODE_WARN_MS and
  // slowDecodeWatch: they decide when a decode runs, and a refused one throws
  // and is never stored. Types and interfaces have no runtime effect. Classes
  // are not seen by declarationPin, so classPin below hashes them in the same
  // test as the declarations.

  it('the fetch, check, resize and encode code of image-prefetch.ts is pinned: did the stored bytes change?', () => {
    // Question: can any picture now be stored differently (another size,
    // another format, another refusal) than under the same key before?
    const file = path.resolve(__dirname, 'image-prefetch.ts');
    const pin = declarationPin(file, [
      'PDF_IMAGE_TIMEOUT_MS',
      'PDF_IMAGE_MAX_BYTES',
      'PDF_PHOTO_MAX_EDGE_PX',
      'PDF_LOGO_MAX_EDGE_PX',
      'PDF_LOGO_UNCHANGED_MAX_EDGE_PX',
      'PDF_UNCHANGED_MAX_BYTES',
      'PDF_JPEG_BACKGROUND',
      'UNDECODABLE_PREFIX',
      'jpegOnWhite',
      'ensurePdfCompatibleBytes',
      'downscaleForPdf',
      'pdfImageFetchRoute',
      'readCappedBody',
      'fetchImageBody',
    ]);
    expect(pin).toBe(PREFETCH_BYTES_PIN);
    expect(classPin(file, ['UndecodableImage'])).toBe(PREFETCH_CLASS_PIN);
  });

  it('the decoder in image-decode.ts is pinned: can a picture decode to other bytes, or be refused differently?', () => {
    // Question: does any header read, size cap, pass-through structure check,
    // error classification or sharp option (autoOrient, one page, failOn,
    // icc, the time limit) now give other stored bytes, or turn a thrown
    // failure into a stored marker or the reverse (failedOnThePicture)?
    const file = path.resolve(__dirname, '..', 'image-decode.ts');
    const pin = declarationPin(file, [
      'DECODE_MAX_INPUT_PIXELS',
      'DECODE_TIMEOUT_SECONDS',
      'PNG_PASS_THROUGH_MAX_ROW_BYTES',
      'AVIF_FTYP_MAX_BYTES',
      'PNG_SIGNATURE',
      'PNG_BIT_DEPTHS',
      'PNG_CHANNELS',
      'PNG_LAST_FILTER_TYPE',
      'INT31_MAX',
      'PNG_MAX_TEXT_CHUNK_BYTES',
      'viewOf',
      'ascii',
      'readPngIhdr',
      'isFrameMarker',
      'strictJpegFrame',
      'pngHeader',
      'jpegHeader',
      'webpHeader',
      'gifHeader',
      'avifHeader',
      'hasPngSignature',
      'readImageHeader',
      'loadSharp',
      'SHARP_FILE_ERROR',
      'SHARP_RESOURCE_ERROR',
      'failedOnThePicture',
      'LIGHT_MAX_PIXELS',
      'boundedDecodeInput',
      'withCappedImage',
      'pngFitInside',
      'inflateAsync',
      'pngPassesUnchanged',
      'JPEG_MAX_PARSED_PARTS',
      'jpegFrameAsJayPegReadsIt',
      'jpegPassesUnchanged',
    ]);
    expect(pin).toBe(IMAGE_DECODE_PIN);
    expect(classPin(file, ['DecodeRefused', 'DecodeBusy'])).toBe(IMAGE_DECODE_CLASS_PIN);
  });

  it('item-image-fetch.ts is pinned: can a different address, host or redirect now be fetched?', () => {
    // Question: does a picture now come from another place (the storage
    // origin and paths, an external host, a followed redirect), so the same
    // URL could answer with other bytes or a refusal?
    const file = path.resolve(__dirname, '..', 'item-image-fetch.ts');
    const pin = declarationPin(file, [
      'storageOrigin',
      'STORAGE_READ_PATH_PREFIXES',
      'itemImageFetchRoute',
      'fetchItemImage',
    ]);
    expect(pin).toBe(ITEM_IMAGE_FETCH_PIN);
    expect(classPin(file, ['ItemImageUrlRefusedError'])).toBe(ITEM_IMAGE_FETCH_CLASS_PIN);
  });

  // The files the decoder and the fetcher call. These are pinned whole (every
  // top-level function and constant of the file, comments excluded), because
  // what they decide (the fixed limits of each format, the box walkers, the
  // hosts and addresses accepted) is reached from several places in them.
  // A pin that moves for a change to a part these callbacks do not reach is
  // answered with a note in the commit that the stored bytes cannot differ.

  it('image-decode-limits.ts is pinned: can the limits before sharp (PNG, JPEG, WebP, GIF, AVIF, ICC) accept other bytes?', () => {
    const file = path.resolve(__dirname, '..', 'image-decode-limits.ts');
    expect(wholeFilePin(file)).toBe(IMAGE_DECODE_LIMITS_PIN);
  });

  it('image-structure.ts is pinned: can the shared box and scan walkers read another size or end?', () => {
    const file = path.resolve(__dirname, '..', 'image-structure.ts');
    expect(wholeFilePin(file)).toBe(IMAGE_STRUCTURE_PIN);
  });

  it('image-signature.ts is pinned: can the format sniffer name another kind for the same bytes?', () => {
    const file = path.resolve(__dirname, '..', 'image-signature.ts');
    const pin = declarationPin(file, [
      'ISO_BMFF_AVIF_BRANDS',
      'ISO_BMFF_HEIC_BRANDS',
      'readBrand',
      'INT4_MAX',
      'isValidDimension',
      'NEEDS_MORE_BYTES',
      'sniffNeedsMoreBytes',
      'sniffImage',
      'classifyImageBytes',
    ]);
    expect(pin).toBe(IMAGE_SIGNATURE_PIN);
  });

  it('books/cover-hosts.ts is pinned: can a different external host now be fetched?', () => {
    const file = path.resolve(__dirname, '..', 'books', 'cover-hosts.ts');
    expect(wholeFilePin(file)).toBe(COVER_HOSTS_PIN);
  });

  it('ssrf-guard.ts is pinned: can a different address, redirect or private range now be fetched?', () => {
    const file = path.resolve(__dirname, '..', 'ssrf-guard.ts');
    expect(wholeFilePin(file)).toBe(SSRF_GUARD_PIN);
    expect(classPin(file, ['SsrfBlockedError', 'SsrfLookupFailedError'])).toBe(SSRF_GUARD_CLASS_PIN);
  });
});

const IMAGE_PREFETCH_PIN = '4909ca9fde2760d6f3d894576f1db8213724eb7f4b2978651e475bbb396915de';

/** The text of the named top-level classes of one file, hashed (declarationPin
 *  does not see classes). */
function classPin(file: string, names: readonly string[]): string {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: Record<string, string> = {};
  for (const st of sf.statements) {
    if (ts.isClassDeclaration(st) && st.name) out[st.name.text] = st.getText(sf);
  }
  const text = names.map((n) => {
    if (out[n] === undefined) throw new Error(`class ${n} not found in ${file}`);
    return out[n];
  });
  return createHash('sha256').update(text.join('\n')).digest('hex');
}

/** declarationPin over every top-level function and constant of one file. */
function wholeFilePin(file: string): string {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) names.push(st.name.text);
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) names.push(d.name.text);
      }
    }
  }
  return declarationPin(file, names);
}

const PREFETCH_BYTES_PIN = 'e65915a9837d9408eb9112387add063073ce75628fff9af6d6ab8f966bbbfe0f';
const PREFETCH_CLASS_PIN = 'e2b85c7cc2628b625a6a52d94123ee89c51e1cdfd05589c94a1870229eb4a4c3';
const IMAGE_DECODE_PIN = '1a8b988ec0db787d74f0ea7bb3d3d48e28c401cc209c2001edc9f61ce2c5a4c0';
const IMAGE_DECODE_CLASS_PIN = 'e4fda6ea738193a9dc1f312c52edbd649272ac515a0f3f3e7c7f11213a6f0219';
const ITEM_IMAGE_FETCH_PIN = 'fcabddfcd0ddcd91f208542dab21a5469fc97b5a65fbe68d1fd6b50e50bc82cd';
const ITEM_IMAGE_FETCH_CLASS_PIN = '6b346118877500dcb2638204a63146a2ac9d08f3d1844af9ab4bdf37deccd2dc';
const IMAGE_DECODE_LIMITS_PIN = 'c30763878f254d1aa1cc47226f0e6d7256c90c47fe813b6bc7dd156d3f9cd94c';
const IMAGE_STRUCTURE_PIN = '548e59be146393d0134ae7985484e63057463361ab77b00f4426155a1de09d14';
const IMAGE_SIGNATURE_PIN = '8de3869cdef5aef78e87769a98aa7f2018ebc99239ac0be71ed3f14dfabc1441';
const COVER_HOSTS_PIN = '94ef9828aae61cc75a210a1ccde74f2d7335bea78d81775a999028734b3c6dc1';
const SSRF_GUARD_PIN = '5afdd76508254e39acead45509d811458c41c61f4c860d3471dec92e49f3b9e0';
const SSRF_GUARD_CLASS_PIN = 'd75763c79a4fe169e41bc0fa65aa0fd9d35627449c492f3efc64b4aaccdbde74';
