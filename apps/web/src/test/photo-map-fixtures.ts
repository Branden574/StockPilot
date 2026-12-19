/**
 * Made-up rows and a made-up storage for the photo map tests (F11-2): image
 * rows in the shape the map builders read (the embed's columns as
 * 'item.warehouse_id' and 'item.deleted_at' fields, as the fake PostgREST
 * honours them), and a createSignedUrls stand-in whose addresses are about as
 * long as the real ones (about 460 characters) and name the time they were
 * signed. Every id and word is invented. Tests only: nothing in the app
 * imports this file.
 */
import { seeded, uuidFrom } from '@/test/cache-bounds-fixtures';

export type ImageRowFixture = Record<string, unknown>;

/** Ids on the edges of the uuid slices (first digits 0, 7, 8, f and the exact boundary 8000...). */
export const EDGE_ITEM_IDS = [
  '00000000-0000-4000-8000-000000000000',
  '0fffffff-ffff-4fff-bfff-ffffffffffff',
  '7fffffff-ffff-4fff-bfff-ffffffffffff',
  '80000000-0000-0000-0000-000000000000',
  '80000000-0000-4000-8000-000000000000',
  'f0000000-0000-4000-8000-000000000000',
  'ffffffff-ffff-4fff-bfff-ffffffffffff',
] as const;

export interface MadeUpPhotos {
  rows: ImageRowFixture[];
  /** Item ids that have at least one photo with a master or thumbnail path. */
  photographed: string[];
}

export function madeUpPhotoRows(opts: {
  organizationId: string;
  warehouseId: string;
  count: number;
  seed?: number;
  fixedIds?: readonly string[];
  /** Every item gets this first hex digit (a skewed warehouse). */
  firstHexDigit?: string;
  /** Every third item has a second, non-primary photo; every fifth a third. */
  several?: boolean;
  /** A photo-less row with only a blur, every 29th item. */
  lqipOnly?: boolean;
}): MadeUpPhotos {
  const rand = seeded(opts.seed ?? 3);
  const rows: ImageRowFixture[] = [];
  const photographed: string[] = [];
  for (let i = 0; i < opts.count; i += 1) {
    let id = opts.fixedIds?.[i] ?? uuidFrom(rand);
    if (opts.firstHexDigit && !opts.fixedIds?.[i]) id = `${opts.firstHexDigit}${id.slice(1)}`;
    const base = {
      organization_id: opts.organizationId,
      'item.warehouse_id': opts.warehouseId,
      'item.deleted_at': null,
      item_id: id,
    };
    const lqipOnly = opts.lqipOnly && i % 29 === 7;
    const photo = (n: number, primary: boolean, sort: number, rowId: string): ImageRowFixture => ({
      ...base,
      id: rowId,
      lqip: lqipOnly ? `data:image/jpeg;base64,blur${i}` : null,
      thumb_path: lqipOnly ? null : `${opts.organizationId}/items/${id}/thumb-${n}.jpg`,
      storage_path: lqipOnly ? null : `${opts.organizationId}/items/${id}/m${n}.jpg`,
      is_primary: primary,
      sort_order: sort,
    });
    // The primary photo is NOT the first row by id: its id sorts after the others.
    rows.push(photo(1, true, 5, `zz-${id}`));
    if (!lqipOnly) photographed.push(id);
    if (opts.several && i % 3 === 0) rows.push(photo(2, false, 0, `aa-${id}`));
    if (opts.several && i % 5 === 0) rows.push(photo(3, false, 0, `ab-${id}`));
  }
  return { rows, photographed };
}

/** The address the fake storage signs for a path: about 460 characters, with the signing time in it. */
export function signedAddress(path: string, signedAtMs: number): string {
  const head = `https://made-up.example/storage/v1/object/sign/item-images/${path}?token=t${signedAtMs}.`;
  return head + 'x'.repeat(Math.max(0, 458 - head.length));
}

export function createFakeStorage(now: () => number = () => Date.now()) {
  const calls: string[][] = [];
  const lifetimes: number[] = [];
  /** A call number (from 0) mapped to a message: that whole call fails. */
  const failCalls = new Map<number, string>();
  /** A path that is answered with a per-path error. */
  const failPaths = new Set<string>();
  /** A predicate: a path it matches fails its own sign (per-path error). */
  let failWhen: ((path: string) => boolean) | null = null;
  const createSignedUrls = async (paths: string[], lifetime: number) => {
    const n = calls.length;
    calls.push(paths);
    lifetimes.push(lifetime);
    if (paths.length > 1000) return { data: null, error: { message: 'body/paths must NOT have more than 1000 items' } };
    const message = failCalls.get(n);
    if (message) return { data: null, error: { message } };
    const at = now();
    return {
      data: paths.map((p) =>
        failPaths.has(p) || failWhen?.(p)
          ? { path: p, signedUrl: null, error: 'could not sign' }
          : { path: p, signedUrl: signedAddress(p, at), error: null },
      ),
      error: null,
    };
  };
  return {
    storage: { from: () => ({ createSignedUrls }) },
    calls,
    lifetimes,
    failCalls,
    failPaths,
    setFailWhen(fn: ((path: string) => boolean) | null) {
      failWhen = fn;
    },
    signedPaths: () => calls.flat(),
    reset() {
      calls.length = 0;
      lifetimes.length = 0;
      failCalls.clear();
      failPaths.clear();
      failWhen = null;
    },
  };
}

/** True when the item a storage path belongs to ({org}/items/{item}/{file}) has its id in the slice. */
export function pathInSlice(path: string, slice: { gte: string | null; lt: string | null }): boolean {
  const id = /\/items\/([0-9a-f-]{36})\//.exec(path)?.[1];
  if (!id) return false;
  return (slice.gte === null || id >= slice.gte) && (slice.lt === null || id < slice.lt);
}
