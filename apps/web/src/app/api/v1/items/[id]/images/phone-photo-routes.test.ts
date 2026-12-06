// @vitest-environment node
// Node, not a DOM: the routes read the request's own headers.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * SECURITY TEST (stage 6c-1a): the phone's item photo routes, the mint
 * (POST /api/v1/items/[id]/images/upload-url) and the finalize
 * (POST /api/v1/items/[id]/images), run for real behind the REAL API context
 * wrapper (withApiContext on its legacy reads, apiContextGate) and the real
 * ItemImagesService and upload check. Only the lowest-level inputs are
 * doubles: the database (src/test/legacy-api-context.ts for the context
 * reads, a small in-memory item_images / inventory_items here), storage
 * (src/test/storage-double.ts, with its signed URLs served by a stubbed fetch
 * that honours a Range read), the rate limiter (an in-memory count) and the
 * service-role client that holds a refused file.
 *
 * What it holds:
 *   - a member who can change items is answered one signed URL for a path
 *     the server chose, and a finalize that writes one row, with the
 *     thumbnail and the blur placeholder the SERVER made from the stored bytes;
 *   - a member without items:update, a member of another organization, an
 *     item of another organization and a signed-out caller are refused before
 *     any storage read or write;
 *   - a finalize whose path the mint did not make is refused before anything
 *     is read;
 *   - a refused file leaves no row and no object where it was uploaded (it is
 *     held, as the website's finalize holds it), with one security event;
 *   - a finalize sent again makes one row; two at once make one row;
 *   - the app version headers are recorded on the audit event, and garbage
 *     in them is recorded as nothing.
 * Made-up ids, addresses and tiny images built here only.
 */

const refs = vi.hoisted(() => ({
  client: null as unknown,
  admin: null as unknown,
  /** The request being served, for next/headers (as in a real request). */
  requestHeaders: null as Headers | null,
  /** Made-up values: the client double ignores both. */
  projectUrl: 'https://example.supabase.co',
  publicValue: 'test-public-value',
  /**
   * Throws when the request running now was started by an EARLIER test (see
   * serve()): every double calls it first, so a request that outlives its
   * test can never read or change the next test's database, storage, limiter
   * or headers.
   */
  guard: (): void => undefined,
}));

/** The limiter's counts: a key is refused once its count reaches its limit. */
const limiter = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  calls: [] as unknown[][],
  released: [] as string[],
  /** Set by the Replace photo interleaving tests: a count waits here for its turn. */
  gate: null as null | ((key: string) => Promise<void> | undefined),
}));

vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: refs.projectUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: refs.publicValue,
  },
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    refs.guard();
    return refs.client;
  },
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => {
    refs.guard();
    return refs.client;
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    refs.guard();
    return refs.admin;
  },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('next/headers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/headers')>()),
  headers: vi.fn(async () => {
    refs.guard();
    return refs.requestHeaders ?? new Headers();
  }),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async (key: string, limit: number, windowMs: number, mode?: string) => {
    refs.guard();
    await limiter.gate?.(key);
    limiter.calls.push([key, limit, windowMs, mode]);
    const used = limiter.counts.get(key) ?? 0;
    if (used >= limit) return { allowed: false, count: used, resetAt: Date.now() + windowMs };
    limiter.counts.set(key, used + 1);
    return { allowed: true, count: used + 1, resetAt: Date.now() + windowMs };
  }),
  releaseRateLimitClaim: vi.fn(async (key: string) => {
    limiter.released.push(key);
    limiter.counts.delete(key);
    return true;
  }),
}));
// The picture decoder's one-at-a-time slot, full when `on` (DecodeBusy).
const decoderBusy = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/image-decode', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/image-decode')>();
  return {
    ...real,
    withCappedImage: (...args: Parameters<typeof real.withCappedImage>) =>
      decoderBusy.on
        ? Promise.reject(new real.DecodeBusy('made-up full slot'))
        : real.withCappedImage(...args),
  };
});

import { reportError } from '@/lib/error-reporter';
import { STORAGE_STEP_LIMIT_MS } from '@/lib/storage-steps';
import { ITEM_IMAGE_MAX_BYTES } from '@/lib/upload-size-limits';
import { recordSecurityEvent } from '@/server/security/events';
import {
  resetHeldMemoryForTests,
  UPLOAD_REFUSED_MESSAGE,
  UPLOAD_WRONG_TYPE_MESSAGE,
} from '@/server/security/upload-checks';
import { audit } from '@/server/services/audit';
import {
  LEGACY_ORG_ID,
  LEGACY_USER_ID,
  legacyContextClient,
  legacyContextWorld,
  legacyPhoneHeaders,
  routeWork,
  type LegacyContextWorld,
} from '@/test/legacy-api-context';
import { BucketDouble, rpcAnswer, StorageDouble } from '@/test/storage-double';
import { expectOneRefusal, HTML_PAGE, PNG_WITH_ARCHIVE, TINY_JPEG } from '@/test/upload-fixtures';

import { POST as FINALIZE } from './route';
import { POST as MINT } from './upload-url/route';

const ORG = LEGACY_ORG_ID;
const USER = LEGACY_USER_ID;
const OTHER_ORG = '77777777-0000-4000-8000-00000000000b';
const ITEM = '22222222-0000-4000-8000-000000000004';
const SECOND_ITEM = '44444444-0000-4000-8000-000000000006';
const OTHER_ORG_ITEM = '33333333-0000-4000-8000-000000000005';
const DELETED_ITEM = '66666666-0000-4000-8000-000000000008';
const FILE = '55555555-0000-4000-8000-000000000007';
const PATH = `${ORG}/items/${ITEM}/${FILE}.jpg`;
const THUMB = `${ORG}/items/${ITEM}/${FILE}-thumb.webp`;
const STORAGE = 'https://storage.example.test';
const HELD = 'held-uploads';
const UPDATE_ID = '0d000000-0000-4000-8000-000000000004';

/** The headers the phone sends with every call (lib/app-version-headers.ts). */
const APP = { 'x-app-version': '1.4.0', 'x-app-build': '57', 'x-app-update': UPDATE_ID };

// ── The database: the context reads (legacy double) and two tables here ──

type Row = Record<string, unknown>;

interface Db {
  inventory_items: Row[];
  item_images: Row[];
  /** The item_images insert answers an error. */
  failImageInsert: boolean;
  /** The next this-many item_images updates answer an error (nothing changes). */
  failImageUpdates: number;
  /** Every item_images delete answers an error (nothing is deleted). */
  failImageDelete: boolean;
  /** An item_images read (not a write's read-back) whose columns this answers true for answers an error. */
  failImageRead: ((columns: string) => boolean) | null;
  /** What item_image_item_writable answers for the caller (the database's own write rule). */
  writable: boolean;
  /** The item_image_item_writable answer is an error. */
  writableFails: boolean;
}

/**
 * A PostgREST-shaped builder over one in-memory table: eq / neq / in / is
 * filters, limit, insert, update, delete, and the item embed every item_images read
 * carries (`!inner`: rows whose item exists and is not deleted). Like the
 * table, it takes a second row for a path already recorded: only the
 * finalize's own look and claim keep a retry or a second finalize to one row.
 */
function tableBuilder(db: Db, table: string, gate?: () => Promise<void> | undefined): unknown {
  const rows = ((db as unknown as Record<string, Row[] | undefined>)[table] ??= []);
  const filters: Array<(r: Row) => boolean> = [];
  let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
  let payload: Row[] = [];
  let patch: Row = {};
  let embedsItem = false;
  let columns = '';
  let limit: number | null = null;

  const matching = () => {
    let out = rows.filter((r) => filters.every((f) => f(r)));
    if (embedsItem) {
      out = out
        .filter((r) =>
          db.inventory_items.some(
            (i) => i.id === r.item_id && i.organization_id === r.organization_id && !i.deleted_at,
          ),
        )
        .map((r) => ({ ...r, item: { id: r.item_id } }));
    }
    return limit === null ? out : out.slice(0, limit);
  };

  const run = (): { data: unknown; error: unknown } => {
    if (op === 'insert') {
      if (table === 'item_images' && db.failImageInsert) {
        return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
      }
      const written: Row[] = [];
      for (const p of payload) {
        // created_at as the table's default (now()), one microsecond apart so the order is the write order.
        createdSeq += 1;
        const created_at = `2026-11-29T12:00:00.${String(createdSeq).padStart(6, '0')}+00:00`;
        const row = { id: randomUUID(), sort_order: 0, alt: null, created_at, ...p };
        rows.push(row);
        written.push({ ...row });
      }
      return { data: written, error: null };
    }
    if (op === 'update') {
      if (table === 'item_images' && db.failImageUpdates > 0) {
        db.failImageUpdates -= 1;
        return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
      }
      const hit = matching();
      const ids = new Set(hit.map((r) => r.id));
      for (const r of rows) if (ids.has(r.id)) Object.assign(r, patch);
      return { data: hit.map((r) => ({ id: r.id, item: r.item })), error: null };
    }
    if (op === 'delete') {
      if (table === 'item_images' && db.failImageDelete) {
        return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
      }
      const hit = matching();
      const gone = new Set(hit.map((r) => r.id));
      for (let i = rows.length - 1; i >= 0; i -= 1) if (gone.has(rows[i]!.id)) rows.splice(i, 1);
      return { data: hit.map((r) => ({ id: r.id })), error: null };
    }
    if (table === 'item_images' && db.failImageRead?.(columns)) {
      return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
    }
    return { data: matching().map((r) => ({ ...r })), error: null };
  };

  const builder = {
    select(cols?: string) {
      columns = String(cols ?? '');
      if (columns.includes('inventory_items!item_id!inner')) embedsItem = true;
      return builder;
    },
    eq(column: string, value: unknown) {
      filters.push((r) => r[column] === value);
      return builder;
    },
    neq(column: string, value: unknown) {
      filters.push((r) => r[column] !== value);
      return builder;
    },
    in(column: string, values: unknown[]) {
      filters.push((r) => values.includes(r[column]));
      return builder;
    },
    is(column: string, value: unknown) {
      filters.push((r) => (r[column] ?? null) === value);
      return builder;
    },
    limit(n: number) {
      limit = n;
      return builder;
    },
    order() {
      return builder;
    },
    abortSignal() {
      return builder;
    },
    insert(value: Row | Row[]) {
      op = 'insert';
      payload = Array.isArray(value) ? value : [value];
      return builder;
    },
    update(value: Row) {
      op = 'update';
      patch = value;
      return builder;
    },
    delete() {
      op = 'delete';
      return builder;
    },
    async maybeSingle() {
      await gate?.();
      const answer = run();
      if (answer.error) return answer;
      return { data: (answer.data as Row[])[0] ?? null, error: null };
    },
    async single() {
      await gate?.();
      const answer = run();
      if (answer.error) return answer;
      const first = (answer.data as Row[])[0];
      return first ? { data: first, error: null } : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
    },
    then(ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) {
      return Promise.resolve()
        .then(() => gate?.())
        .then(run)
        .then(ok, fail);
    },
  };
  return builder;
}

/** The write order behind the double's created_at. */
let createdSeq = 0;

// ── Interleavings: finalizes run one step at a time, in a chosen order ──

/** Which finalize the running code belongs to (a name per finalize, kept across its awaits). */
const finalizeName = new AsyncLocalStorage<string>();

/**
 * Runs named finalizes one STEP at a time. A step is one item_images read or
 * write of the caller's session (and, where the service takes one, its claim
 * on the item's main photo). Each step waits here; once every running
 * finalize is waiting, ONE goes on: the one `choose` names. Between two steps
 * only that finalize runs, so one sequence of choices is one exact
 * interleaving, and every interleaving can be reached.
 */
class Turns {
  private readonly waiting = new Map<string, () => void>();
  private readonly running = new Set<string>();
  /** Each point where more than one finalize could go on, and which one did. */
  readonly choices: Array<{ options: string[]; chosen: string }> = [];

  constructor(private readonly choose: (options: string[], index: number) => string) {}

  start(name: string): void {
    this.running.add(name);
  }

  step(name: string): Promise<void> {
    return new Promise((go) => {
      this.waiting.set(name, go);
      this.pump();
    });
  }

  finish(name: string): void {
    this.running.delete(name);
    this.pump();
  }

  private pump(): void {
    if (this.waiting.size === 0) return;
    // One is still on its way to its next step: wait for it.
    for (const name of this.running) if (!this.waiting.has(name)) return;
    const options = [...this.waiting.keys()].sort();
    let chosen = options[0]!;
    if (options.length > 1) {
      const pick = this.choose(options, this.choices.length);
      if (options.includes(pick)) chosen = pick;
      this.choices.push({ options, chosen });
    }
    const go = this.waiting.get(chosen)!;
    this.waiting.delete(chosen);
    go();
  }
}

let turns: Turns | null = null;

/** The step gate of the finalize running now (none outside the interleaving tests). */
function stepGate(): Promise<void> | undefined {
  const name = finalizeName.getStore();
  return turns && name ? turns.step(name) : undefined;
}

// ── Storage: one project's buckets, its signed URLs served by fetch ──

let world: LegacyContextWorld;
let db: Db;
let storage: StorageDouble;
let images: BucketDouble;
let held: BucketDouble;
let adminCalls: string[];
/** The arguments of each item_image_item_writable call. */
let writableAsked: unknown[];
let signedOut: boolean;
let fetchMock: ReturnType<typeof vi.fn>;
const createSignedUploadUrl = vi.fn(async (path: string) => ({
  data: { signedUrl: `${STORAGE}/object/upload/sign/item-images/${path}?token=made-up`, token: 'made-up', path },
  error: null,
}));
const holdRecord = vi.fn(async (_args: unknown) => ({
  data: {
    held: true,
    already_held: false,
    refused: null,
    id: randomUUID(),
    held_key: randomUUID(),
    held_bucket: HELD,
    original_bucket: 'item-images',
    releasable: true,
    held_at: '2026-11-29T12:00:00.000Z',
  },
  error: null,
}));

/** A signed URL read, as storage serves it: a Range read answers 206 with its Content-Range. */
async function storageFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  refs.guard();
  const url = new URL(String(input));
  const m = url.pathname.match(/^\/sign\/([^/]+)\/(.+)$/);
  const obj = m ? storage.bucket(m[1]!).objects.get(decodeURIComponent(m[2]!)) : undefined;
  if (!obj) return new Response('not found', { status: 404 });
  const total = obj.bytes.byteLength;
  const range = new Headers(init?.headers).get('range')?.match(/^bytes=(\d+)-(\d+)$/);
  if (range) {
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), total - 1);
    return new Response(obj.bytes.slice(start, end + 1), {
      status: 206,
      headers: { 'content-range': `bytes ${start}-${end}/${total}` },
    });
  }
  return new Response(obj.bytes.slice(), { status: 200, headers: { 'content-length': String(total) } });
}

function memberClient() {
  const legacy = legacyContextClient(world);
  return {
    ...legacy,
    from(table: string) {
      refs.guard();
      if (table === 'inventory_items' || table === 'item_images') {
        world.calls.push(`from:${table}`);
        return tableBuilder(db, table, table === 'item_images' ? stepGate : undefined);
      }
      return legacy.from(table);
    },
    async rpc(name: string, args?: unknown) {
      refs.guard();
      if (name !== 'item_image_item_writable') return legacy.rpc(name);
      world.calls.push(`rpc:${name}`);
      writableAsked.push(args);
      if (db.writableFails) return { data: null, error: { message: 'unavailable' } };
      return { data: db.writable, error: null };
    },
    auth: {
      getUser: async () =>
        signedOut
          ? { data: { user: null }, error: { status: 401, message: 'invalid token' } }
          : legacy.auth.getUser(),
    },
    storage,
  };
}

/** Every storage call of the request (reads, writes, signed URLs, the fetches behind them). */
function storageCalls(): number {
  let n = fetchMock.mock.calls.length + storage.from.mock.calls.length;
  for (const b of storage.buckets.values()) {
    n +=
      b.upload.mock.calls.length +
      b.remove.mock.calls.length +
      b.info.mock.calls.length +
      b.download.mock.calls.length +
      b.list.mock.calls.length +
      b.createSignedUrl.mock.calls.length +
      b.createSignedUrls.mock.calls.length;
  }
  return n + createSignedUploadUrl.mock.calls.length;
}

let photo: Buffer;
/** A small photo for the interleaving runs (hundreds of finalizes): the same checks, less work. */
let smallPhoto: Buffer;
beforeAll(async () => {
  photo = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#4a7' } })
    .jpeg()
    .toBuffer();
  smallPhoto = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#a74' } })
    .jpeg()
    .toBuffer();
});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  resetHeldMemoryForTests();
  limiter.counts = new Map();
  limiter.calls = [];
  limiter.released = [];
  limiter.gate = null;
  turns = null;
  createdSeq = 0;
  signedOut = false;
  world = legacyContextWorld({ role: 'staff' });
  db = {
    inventory_items: [
      { id: ITEM, organization_id: ORG, deleted_at: null },
      { id: SECOND_ITEM, organization_id: ORG, deleted_at: null },
      { id: DELETED_ITEM, organization_id: ORG, deleted_at: '2026-11-01T00:00:00.000Z' },
      { id: OTHER_ORG_ITEM, organization_id: OTHER_ORG, deleted_at: null },
    ],
    item_images: [],
    failImageInsert: false,
    failImageUpdates: 0,
    failImageDelete: false,
    failImageRead: null,
    writable: true,
    writableFails: false,
  };
  storage = new StorageDouble();
  images = storage.bucket('item-images');
  held = storage.bucket(HELD);
  for (const b of [images, held]) {
    Object.assign(b, {
      createSignedUrl: vi.fn(async (path: string) => ({
        data: { signedUrl: `${STORAGE}/sign/${b.id}/${encodeURIComponent(path)}` },
        error: null,
      })),
    });
  }
  Object.assign(images, { createSignedUploadUrl });
  adminCalls = [];
  writableAsked = [];
  refs.client = memberClient();
  refs.admin = {
    from(table: string) {
      refs.guard();
      adminCalls.push(`from:${table}`);
      return tableBuilder(db, table);
    },
    rpc(name: string, args?: unknown) {
      refs.guard();
      adminCalls.push(`rpc:${name}`);
      return rpcAnswer(() =>
        name === 'held_upload_record' ? holdRecord(args) : { data: null, error: { message: 'unknown function' } },
      );
    },
    storage,
  };
  fetchMock = vi.fn(storageFetch);
  vi.stubGlobal('fetch', fetchMock);
  // The doubles' own calls are counted per request: none so far.
  storage.from.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  refs.requestHeaders = null;
  const left = unanswered.size;
  unanswered.clear();
  // From here on, anything still running belongs to an earlier test: fenced off (refs.guard).
  testNumber += 1;
  expect(left, 'every request a test starts has answered before the test ends').toBe(0);
});

// ── Requests ──

/** Which test started the request running now (see serve()). */
const startedBy = new AsyncLocalStorage<number>();
/** The test running now (moved on after each test). */
let testNumber = 0;
/** The requests the running test started that have not answered yet. */
const unanswered = new Set<Promise<unknown>>();

/**
 * Every route call goes through here: it is marked as the running test's, and
 * tracked until it answers. A test whose request is still running when it
 * ends fails (afterEach), and that request can no longer touch anything of a
 * later test: every double asks refs.guard first, which throws for it.
 */
function serve<T>(call: () => Promise<T>): Promise<T> {
  const answer = startedBy.run(testNumber, call);
  unanswered.add(answer);
  const settled = () => void unanswered.delete(answer);
  answer.then(settled, settled);
  return answer;
}

refs.guard = () => {
  const by = startedBy.getStore();
  if (by !== undefined && by !== testNumber) throw new Error('A request outlived the test that started it.');
};

function phonePost(url: string, body: unknown, headers: Record<string, string> = {}): NextRequest {
  const req = new NextRequest(`https://app.example.test${url}`, {
    method: 'POST',
    headers: { ...legacyPhoneHeaders({ 'content-type': 'application/json', ...APP }), ...headers },
    body: JSON.stringify(body),
  });
  refs.requestHeaders = req.headers;
  return req;
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

function mint(itemId = ITEM, fileExt = 'jpg', headers: Record<string, string> = {}) {
  const req = phonePost(`/api/v1/items/${itemId}/images/upload-url`, { fileExt }, headers);
  return serve(() => MINT(req, params(itemId)));
}

function finalize(body: Record<string, unknown>, itemId = ITEM, headers: Record<string, string> = {}) {
  const req = phonePost(`/api/v1/items/${itemId}/images`, body, headers);
  return serve(() => FINALIZE(req, params(itemId)));
}

/** The phone's whole upload: the mint, its PUT to the signed URL, the finalize. */
async function upload(bytes: Uint8Array, opts: { body?: Record<string, unknown>; fileExt?: string } = {}) {
  const minted = await mint(ITEM, opts.fileExt ?? 'jpg');
  expect(minted.status).toBe(200);
  const ticket = (await minted.json()) as { path: string; contentType: string };
  images.put(ticket.path, new Uint8Array(bytes), undefined, ticket.contentType);
  const res = await finalize({ path: ticket.path, primary: true, ...(opts.body ?? {}) });
  return { res, path: ticket.path, stem: ticket.path.replace(/\.[a-z]+$/, '') };
}

const photoAddedAudits = () =>
  vi
    .mocked(audit)
    .mock.calls.map(([p]) => p as { event: string; entityId?: string; extra?: Record<string, unknown> })
    .filter((p) => p.event === 'inventory.item.updated' && p.extra?.image_added === true);

/** Who is calling, for the refusals that must reach no storage. */
const REFUSED_CALLERS: Array<[string, () => void, string, number]> = [
  ['a member without items:update (a viewer)', () => void (world.role = 'viewer'), ITEM, 403],
  [
    'a member of another organization only',
    () => void (world.memberships = [{ organization_id: OTHER_ORG, role: 'admin' }]),
    ITEM,
    401,
  ],
  ['a member asking about an item of another organization', () => {}, OTHER_ORG_ITEM, 404],
  ['a member asking about a deleted item', () => {}, DELETED_ITEM, 404],
  ['a signed-out caller', () => void (signedOut = true), ITEM, 401],
];

describe('POST /api/v1/items/[id]/images/upload-url (the mint)', () => {
  it('a member who can change items: ONE signed URL, for a path the server chose, and nothing else', async () => {
    const res = await mint();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = await res.json();
    expect(body).toEqual({
      path: expect.stringMatching(
        new RegExp(`^${ORG}/items/${ITEM}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}\\.jpg$`),
      ),
      signedUrl: expect.stringContaining('/object/upload/sign/item-images/'),
      token: 'made-up',
      contentType: 'image/jpeg',
      maxBytes: ITEM_IMAGE_MAX_BYTES,
    });
    // One upload URL, for the photo only: no thumbnail URL (the server makes it).
    expect(createSignedUploadUrl.mock.calls).toEqual([[body.path]]);
    expect(storageCalls()).toBe(2); // storage.from and the one signed upload URL
    expect(images.objects.size).toBe(0);
    expect(routeWork(world)).toEqual(['from:inventory_items', 'rpc:item_image_item_writable']);
    expect(writableAsked).toEqual([{ p_org: ORG, p_item: ITEM }]);
    expect(adminCalls).toEqual([]);
    expect(limiter.calls).toContainEqual([`item-images:mint:${USER}`, 240, 60_000, 'closed']);
  });

  it.each([
    ['jpg', 'image/jpeg'],
    ['jpeg', 'image/jpeg'],
    ['png', 'image/png'],
    ['webp', 'image/webp'],
    ['.JPG', 'image/jpeg'],
  ])('the extension %s is taken, as %s', async (ext, type) => {
    const res = await mint(ITEM, ext);
    expect(res.status).toBe(200);
    expect((await res.json()).contentType).toBe(type);
  });

  it.each(['heic', 'gif', 'svg', 'html', 'valueOf', 'toString'])(
    'the extension %s is refused with a plain sentence, before any storage call',
    async (ext) => {
      const res = await mint(ITEM, ext);
      expect(res.status).toBe(400);
      expect((await res.json()).message).toBe(
        'Photos must be JPEG, PNG or WEBP. HEIC is converted on your device before upload.',
      );
      expect(storageCalls()).toBe(0);
    },
  );

  it.each(['', 'constructor', '__proto__'])('the extension "%s" (empty or too long) is refused before any storage call', async (ext) => {
    const res = await mint(ITEM, ext);
    expect(res.status).toBe(400);
    expect(storageCalls()).toBe(0);
  });

  it.each(REFUSED_CALLERS)('%s is refused before any storage call', async (_who, arrange, itemId, status) => {
    arrange();
    const res = await mint(itemId);
    expect(res.status).toBe(status);
    expect(storageCalls()).toBe(0);
    expect(adminCalls).toEqual([]);
    expect(routeWork(world).filter((c) => c !== 'from:inventory_items')).toEqual([]);
    expect(writableAsked).toEqual([]);
  });

  it('the per-person limit answers 409 with a plain sentence, and mints nothing', async () => {
    limiter.counts.set(`item-images:mint:${USER}`, 240);
    const res = await mint();
    expect(res.status).toBe(409);
    expect((await res.json()).message).toBe(
      'Too many photos in the last minute. Please wait a moment and try again.',
    );
    expect(createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it('a body that is not JSON, or an id that is not a uuid: 400, before any storage call', async () => {
    const bad = new NextRequest(`https://app.example.test/api/v1/items/${ITEM}/images/upload-url`, {
      method: 'POST',
      headers: legacyPhoneHeaders({ 'content-type': 'application/json' }),
      body: '{',
    });
    expect((await serve(() => MINT(bad, params(ITEM)))).status).toBe(400);
    expect((await mint('not-an-item')).status).toBe(400);
    expect(storageCalls()).toBe(0);
  });
});

describe('POST /api/v1/items/[id]/images (the finalize)', () => {
  it('end to end: one row, the thumbnail and the placeholder made by the server, and the audit event with the app version', async () => {
    const { res, path, stem } = await upload(photo);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      id: expect.any(String),
      path,
      thumbPath: `${stem}-thumb.webp`,
      alreadyRecorded: false,
      replaced: 0,
    });

    expect(db.item_images).toHaveLength(1);
    const row = db.item_images[0]!;
    expect(row).toMatchObject({
      id: body.id,
      organization_id: ORG,
      item_id: ITEM,
      storage_path: path,
      thumb_path: `${stem}-thumb.webp`,
      is_primary: true,
    });

    // The thumbnail is the server's: a 200 px WEBP made from the stored photo.
    const thumb = images.objects.get(`${stem}-thumb.webp`);
    expect(thumb?.contentType).toBe('image/webp');
    const meta = await sharp(Buffer.from(thumb!.bytes)).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 200, 150]);
    // The placeholder is the server's too: a tiny WEBP data URL.
    expect(String(row.lqip)).toMatch(/^data:image\/webp;base64,[A-Za-z0-9+/=]+$/);
    const lqip = await sharp(Buffer.from(String(row.lqip).split(',')[1]!, 'base64')).metadata();
    expect([lqip.format, lqip.width, lqip.height]).toEqual(['webp', 16, 12]);
    // The photo itself stays as uploaded.
    expect(Buffer.from(images.objects.get(path)!.bytes).equals(photo)).toBe(true);

    expect(photoAddedAudits()).toEqual([
      expect.objectContaining({
        entityId: ITEM,
        extra: {
          changed_keys: ['images'],
          image_added: true,
          via: 'phone',
          app_version: '1.4.0',
          app_build: '57',
          app_update: UPDATE_ID,
        },
      }),
    ]);
    expect(recordSecurityEvent).not.toHaveBeenCalled();
    // The finalize's claim on this one upload, closed.
    expect(limiter.calls).toContainEqual([`item-images:finalize-upload:${stem}`, 1, 15 * 60 * 1000, 'closed']);
  });

  it('garbage in the app version headers is recorded as nothing, and changes nothing else', async () => {
    const minted = await (await mint()).json();
    images.put(minted.path, new Uint8Array(photo));
    const res = await finalize({ path: minted.path, primary: false }, ITEM, {
      'x-app-version': '1.4.0 beta; drop',
      'x-app-build': '9'.repeat(200),
      'x-app-update': 'versión',
    });
    expect(res.status).toBe(200);
    expect(db.item_images[0]).toMatchObject({ storage_path: minted.path, is_primary: false });
    expect(photoAddedAudits()[0]!.extra).toMatchObject({
      via: 'phone',
      app_version: null,
      app_build: null,
      app_update: null,
    });
  });

  it('no app headers at all (an older build): the photo is saved, the version recorded as unknown', async () => {
    const minted = await (await mint()).json();
    images.put(minted.path, new Uint8Array(photo));
    const req = new NextRequest(`https://app.example.test/api/v1/items/${ITEM}/images`, {
      method: 'POST',
      headers: legacyPhoneHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ path: minted.path, primary: true }),
    });
    refs.requestHeaders = req.headers;
    expect((await serve(() => FINALIZE(req, params(ITEM)))).status).toBe(200);
    expect(photoAddedAudits()[0]!.extra).toMatchObject({ app_version: null, app_build: null, app_update: null });
  });

  it.each(REFUSED_CALLERS)('%s is refused before any storage read or write', async (_who, arrange, itemId, status) => {
    const path = `${ORG}/items/${itemId}/${FILE}.jpg`;
    images.put(path, new Uint8Array(photo));
    arrange();
    const res = await finalize({ path, primary: true }, itemId);
    expect(res.status).toBe(status);
    expect(storageCalls()).toBe(0);
    expect(adminCalls).toEqual([]);
    expect(writableAsked).toEqual([]);
    expect(routeWork(world).filter((c) => c !== 'from:inventory_items')).toEqual([]);
    expect(images.objects.has(path)).toBe(true);
    expect(db.item_images).toEqual([]);
  });

  it.each([
    ['a name the phone chose (the old way)', `${ORG}/items/${ITEM}/abc123def456.jpg`],
    ["another item's folder", `${ORG}/items/${SECOND_ITEM}/${FILE}.jpg`],
    ["another organization's folder", `${OTHER_ORG}/items/${ITEM}/${FILE}.jpg`],
    ['a thumbnail name', THUMB],
    ['a type the bucket does not take', `${ORG}/items/${ITEM}/${FILE}.gif`],
    ['a step out of the folder', `${ORG}/items/${ITEM}/../${SECOND_ITEM}/${FILE}.jpg`],
    ['a path with no folder', `${FILE}.jpg`],
    ['a sub-folder', `${ORG}/items/${ITEM}/x/${FILE}.jpg`],
  ])('a path the mint did not make (%s) is refused before anything is read', async (_what, path) => {
    images.put(path, new Uint8Array(photo));
    const res = await finalize({ path, primary: true });
    expect(res.status).toBe(403);
    expect((await res.json()).message).toBe('Invalid upload path.');
    expect(storageCalls()).toBe(0);
    expect(adminCalls).toEqual([]);
    expect(images.objects.has(path)).toBe(true);
    expect(db.item_images).toEqual([]);
  });

  it('a path of the right shape that nothing was uploaded to: a plain sentence, no row, nothing removed', async () => {
    const res = await finalize({ path: PATH, primary: true });
    expect(res.status).toBe(400);
    expect((await res.json()).message).toBe('This photo could not be read. Try uploading it again.');
    expect(db.item_images).toEqual([]);
    expect(images.remove).not.toHaveBeenCalled();
    expect(recordSecurityEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['a web page called a photo', HTML_PAGE, 'upload_wrong_type', UPLOAD_WRONG_TYPE_MESSAGE],
    ['an archive after a picture', PNG_WITH_ARCHIVE, 'upload_hidden_file', UPLOAD_REFUSED_MESSAGE],
  ])(
    'a refused file (%s): the plain sentence, no row, nothing left where it was uploaded, held as the website holds it, one event',
    async (_what, bytes, reason, sentence) => {
      const { res, path, stem } = await upload(bytes);
      expect(res.status).toBe(400);
      expect((await res.json()).message).toBe(sentence);
      expect(db.item_images).toEqual([]);
      expect(images.objects.has(path)).toBe(false);
      expect(images.objects.has(`${stem}-thumb.webp`)).toBe(false);
      // Held: one copy of exactly those bytes in the held bucket, recorded as an item photo.
      expect([...held.objects.values()].map((o) => Buffer.from(o.bytes).equals(Buffer.from(bytes)))).toEqual([
        true,
      ]);
      expect(holdRecord).toHaveBeenCalledTimes(1);
      expect(holdRecord.mock.calls[0]![0]).toMatchObject({
        p_organization_id: ORG,
        p_surface: 'item_photo',
        p_uploaded_by: USER,
      });
      expectOneRefusal(
        vi.mocked(recordSecurityEvent),
        { reason, organizationId: ORG, source: 'phone' },
        [path, ITEM, 'items/'],
      );
      expect(photoAddedAudits()).toEqual([]);
    },
  );

  it('a finalize sent again after the photo was recorded answers the same row: one row, nothing read or written again', async () => {
    const { res, path } = await upload(photo);
    const first = await res.json();
    const fetchesBefore = fetchMock.mock.calls.length;
    const uploadsBefore = images.upload.mock.calls.length;

    const again = await finalize({ path, primary: true });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ...first, alreadyRecorded: true });
    expect(db.item_images).toHaveLength(1);
    expect(fetchMock.mock.calls.length).toBe(fetchesBefore);
    expect(images.upload.mock.calls.length).toBe(uploadsBefore);
    expect(images.remove).not.toHaveBeenCalled();
    expect(photoAddedAudits()).toHaveLength(1);
  });

  it('two finalizes of one upload at once: one row; the other is refused before it reads or removes anything', async () => {
    const minted = await (await mint()).json();
    images.put(minted.path, new Uint8Array(photo));
    const answers = await Promise.all([
      finalize({ path: minted.path, primary: true }),
      finalize({ path: minted.path, primary: true }),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    const refused = answers.find((r) => r.status === 409)!;
    // The one 409 the phone sends again: marked so.
    expect(await refused.json()).toEqual({
      error: 'conflict',
      message: 'This photo is already being saved.',
      details: { reason: 'being_saved' },
    });
    expect(db.item_images).toHaveLength(1);
    expect(images.objects.has(minted.path)).toBe(true);
    expect(images.remove).not.toHaveBeenCalled();
  });

  it("this upload's name already recorded for another item (a duplicated item's row): refused, and the file a row names is kept", async () => {
    images.put(PATH, new Uint8Array(photo));
    db.item_images.push({
      id: randomUUID(),
      organization_id: ORG,
      item_id: SECOND_ITEM,
      storage_path: PATH,
      thumb_path: null,
      lqip: null,
      is_primary: true,
    });
    const res = await finalize({ path: PATH, primary: true });
    expect(res.status).toBe(403);
    expect(db.item_images).toHaveLength(1);
    expect(images.objects.has(PATH)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("another extension of this upload's name recorded: refused, the recorded file kept, this upload's own file removed", async () => {
    const recordedPng = `${ORG}/items/${ITEM}/${FILE}.png`;
    images.put(recordedPng, new Uint8Array(photo));
    images.put(PATH, new Uint8Array(photo));
    db.item_images.push({
      id: randomUUID(),
      organization_id: ORG,
      item_id: ITEM,
      storage_path: recordedPng,
      thumb_path: THUMB,
      lqip: null,
      is_primary: true,
    });
    const res = await finalize({ path: PATH, primary: true });
    expect(res.status).toBe(403);
    expect(db.item_images).toHaveLength(1);
    expect(images.objects.has(recordedPng)).toBe(true);
    expect(images.objects.has(PATH)).toBe(false);
    expect(images.upload).not.toHaveBeenCalled();
  });

  it("Replace photo: the new photo is the item's main photo, and only then is the earlier one removed, by the website's removal", async () => {
    const OLD = `${ORG}/items/${ITEM}/${randomUUID()}.jpg`;
    const OLD_THUMB = OLD.replace(/\.jpg$/, '-thumb.webp');
    const oldId = randomUUID();
    images.put(OLD, new Uint8Array(photo));
    images.put(OLD_THUMB, new Uint8Array(TINY_JPEG));
    db.item_images.push({
      id: oldId,
      organization_id: ORG,
      item_id: ITEM,
      storage_path: OLD,
      thumb_path: OLD_THUMB,
      lqip: null,
      is_primary: true,
    });

    const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(200);
    expect((await res.json()).replaced).toBe(1);
    expect(db.item_images).toEqual([expect.objectContaining({ storage_path: path, is_primary: true })]);
    expect(images.objects.has(OLD)).toBe(false);
    expect(images.objects.has(OLD_THUMB)).toBe(false);
    const removals = vi
      .mocked(audit)
      .mock.calls.map(([p]) => p as { extra?: Record<string, unknown> })
      .filter((p) => p.extra?.image_added === false);
    expect(removals).toHaveLength(1);
  });

  it('Replace photo with a refused file: nothing of the earlier main photo is touched', async () => {
    const OLD = `${ORG}/items/${ITEM}/${randomUUID()}.jpg`;
    images.put(OLD, new Uint8Array(photo));
    db.item_images.push({
      id: randomUUID(),
      organization_id: ORG,
      item_id: ITEM,
      storage_path: OLD,
      thumb_path: null,
      lqip: null,
      is_primary: true,
    });
    const { res } = await upload(HTML_PAGE, { body: { replacePrimary: true } });
    expect(res.status).toBe(400);
    expect(db.item_images).toEqual([expect.objectContaining({ storage_path: OLD, is_primary: true })]);
    expect(images.objects.has(OLD)).toBe(true);
  });

  it('a photo the server cannot make a thumbnail of is still saved, with no thumbnail', async () => {
    const { res, path } = await upload(TINY_JPEG);
    expect(res.status).toBe(200);
    expect((await res.json()).thumbPath).toBeNull();
    expect(db.item_images[0]).toMatchObject({ storage_path: path, thumb_path: null, lqip: null });
  });

  it('a busy picture decoder: 503 server_busy with Retry-After, nothing saved, removed or recorded as refused, the claim given back; the same finalize then saves it', async () => {
    const minted = await (await mint()).json();
    images.put(minted.path, new Uint8Array(photo));
    const stem = String(minted.path).replace(/\.[a-z]+$/, '');
    decoderBusy.on = true;
    let res: Response;
    try {
      res = await finalize({ path: minted.path, primary: true });
    } finally {
      decoderBusy.on = false;
    }
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(await res.json()).toEqual({
      error: 'server_busy',
      message: 'Something went wrong. Please try again.',
    });
    expect(db.item_images).toEqual([]);
    expect(images.objects.has(minted.path)).toBe(true);
    expect(images.objects.has(`${stem}-thumb.webp`)).toBe(false);
    expect(recordSecurityEvent).not.toHaveBeenCalled();
    expect(photoAddedAudits()).toEqual([]);
    expect(limiter.released).toEqual([`item-images:finalize-upload:${stem}`]);

    // The phone sends the same finalize again: saved once, with its thumbnail.
    const again = await finalize({ path: minted.path, primary: true });
    expect(again.status).toBe(200);
    expect(db.item_images).toHaveLength(1);
    expect(db.item_images[0]).toMatchObject({
      storage_path: minted.path,
      thumb_path: `${stem}-thumb.webp`,
    });
  });

  it('a thumbnail that cannot be stored never costs the photo: saved without one, reported', async () => {
    images.failNext.set('upload', 1);
    const { res, path } = await upload(photo);
    expect(res.status).toBe(200);
    expect((await res.json()).thumbPath).toBeNull();
    expect(db.item_images[0]).toMatchObject({ storage_path: path, thumb_path: null });
    expect(vi.mocked(reportError)).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'item_images.phone_thumb_failed' }),
    );
  });

  it("a row that cannot be written leaves no file behind and never sends the database's words", async () => {
    db.failImageInsert = true;
    const { res, path, stem } = await upload(photo);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('statement timeout');
    expect(db.item_images).toEqual([]);
    expect(images.objects.has(path)).toBe(false);
    expect(images.objects.has(`${stem}-thumb.webp`)).toBe(false);
    expect(photoAddedAudits()).toEqual([]);
  });

  // ── S1: Replace photo, a failure at each step ──

  /** An earlier main photo of the item, with both its objects. */
  function earlierMain() {
    const OLD = `${ORG}/items/${ITEM}/${randomUUID()}.jpg`;
    const OLD_THUMB = OLD.replace(/\.jpg$/, '-thumb.webp');
    const id = randomUUID();
    images.put(OLD, new Uint8Array(photo));
    images.put(OLD_THUMB, new Uint8Array(TINY_JPEG));
    db.item_images.push({
      id,
      organization_id: ORG,
      item_id: ITEM,
      storage_path: OLD,
      thumb_path: OLD_THUMB,
      lqip: null,
      is_primary: true,
    });
    return { id, OLD, OLD_THUMB };
  }
  const mains = () => db.item_images.filter((r) => r.is_primary === true);
  /** No row names an object that is gone. */
  const noRowPointsAtMissingFiles = () => {
    for (const r of db.item_images) {
      expect(images.objects.has(String(r.storage_path))).toBe(true);
      if (r.thumb_path) expect(images.objects.has(String(r.thumb_path))).toBe(true);
    }
  };

  it('Replace photo: the earlier photo is set to not-main before it is removed (one update, then the removal)', async () => {
    const old = earlierMain();
    const order: string[] = [];
    const realRemove = images.remove.getMockImplementation()!;
    images.remove.mockImplementation(async (paths: string[]) => {
      // At the moment the files go, the row is already gone and the new photo is the only main one.
      order.push(`remove files; rows=${db.item_images.length}; mains=${mains().length}`);
      return realRemove(paths);
    });
    const { res } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(200);
    expect(order).toEqual(['remove files; rows=1; mains=1']);
    expect(mains()).toHaveLength(1);
    expect(images.objects.has(old.OLD)).toBe(false);
  });

  it('Replace photo, the set-to-not-main step fails: the new photo is taken back and the earlier one stays the only main photo', async () => {
    const old = earlierMain();
    db.failImageUpdates = 1;
    const { res, path, stem } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(409);
    // The careful sentence reaches the caller, marked so the phone does not send again; nothing internal.
    const answer = await res.json();
    expect(answer).toEqual({
      error: 'conflict',
      message: 'The photo could not be replaced. Try again.',
      details: { reason: 'not_replaced' },
    });
    expect(JSON.stringify(answer)).not.toContain('statement timeout');
    expect(db.item_images.map((r) => r.id)).toEqual([old.id]);
    expect(mains().map((r) => r.id)).toEqual([old.id]);
    expect(images.objects.has(old.OLD)).toBe(true);
    expect(images.objects.has(old.OLD_THUMB)).toBe(true);
    expect(images.objects.has(path)).toBe(false);
    expect(images.objects.has(`${stem}-thumb.webp`)).toBe(false);
    noRowPointsAtMissingFiles();
    expect(photoAddedAudits()).toEqual([]);
  });

  it('Replace photo, the set-to-not-main step fails and the new row cannot be deleted: still exactly one main photo, no row points at a missing file', async () => {
    const old = earlierMain();
    db.failImageUpdates = 1;
    db.failImageDelete = true;
    const { res } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(409);
    expect(db.item_images).toHaveLength(2);
    expect(mains().map((r) => r.id)).toEqual([old.id]);
    noRowPointsAtMissingFiles();
  });

  it('Replace photo, the earlier row cannot be deleted: saved, the new photo is the only main one, the earlier row and its files are intact', async () => {
    const old = earlierMain();
    db.failImageDelete = true;
    const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(200);
    expect((await res.json()).replaced).toBe(0);
    expect(db.item_images).toHaveLength(2);
    expect(mains().map((r) => r.storage_path)).toEqual([path]);
    expect(images.objects.has(old.OLD)).toBe(true);
    expect(images.objects.has(old.OLD_THUMB)).toBe(true);
    noRowPointsAtMissingFiles();
  });

  it('Replace photo, the earlier files cannot be removed: saved, the earlier row is gone, so no row points at a missing file', async () => {
    const old = earlierMain();
    images.failNext.set('remove', 1);
    const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(200);
    expect(db.item_images.map((r) => r.storage_path)).toEqual([path]);
    expect(mains()).toHaveLength(1);
    noRowPointsAtMissingFiles();
    // The files stay behind with no row (harmless orphans).
    expect(images.objects.has(old.OLD)).toBe(true);
    // N4: reported, with the ids and the storage error's code only.
    const reports = vi.mocked(reportError).mock.calls.filter(([, c]) => c.tag === 'item_images.remove_files_failed');
    expect(reports).toEqual([
      [
        expect.any(Error),
        {
          tag: 'item_images.remove_files_failed',
          level: 'warning',
          organizationId: ORG,
          extra: { image_id: old.id, item_id: ITEM, objects: 2, code: '500' },
        },
      ],
    ]);
    const said = JSON.stringify(reports) + String((reports[0]![0] as Error).message);
    for (const secret of [old.OLD, old.OLD_THUMB, 'sign', 'token', 'http']) expect(said).not.toContain(secret);
  });

  it('Replace photo, the earlier files removal throws: saved all the same, reported once, nothing else fails', async () => {
    const old = earlierMain();
    images.remove.mockImplementationOnce(async () => {
      throw new TypeError('fetch failed');
    });
    const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(200);
    expect((await res.json()).replaced).toBe(1);
    expect(db.item_images.map((r) => r.storage_path)).toEqual([path]);
    expect(vi.mocked(reportError)).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        tag: 'item_images.remove_files_failed',
        extra: { image_id: old.id, item_id: ITEM, objects: 2, code: 'TypeError' },
      }),
    );
  });

  // ── N1: Replace photo decides the main photo by what it read first ──

  it('Replace photo claims the newest main photo it read (closed), and sets only the photos it read to not-main', async () => {
    const old = earlierMain();
    const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(200);
    expect(limiter.calls).toContainEqual([`item-images:replace-main:${ITEM}:${old.id}`, 1, 30 * 1000, 'closed']);
    expect(db.item_images.map((r) => [r.storage_path, r.is_primary])).toEqual([[path, true]]);
  });

  it('Replace photo with two earlier main photos claims the newer one', async () => {
    earlierMain();
    const newer = earlierMain();
    db.item_images[1]!.created_at = '2026-11-20T00:00:00.000000+00:00';
    db.item_images[0]!.created_at = '2026-11-10T00:00:00.000000+00:00';
    const { res } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(200);
    expect(limiter.calls.map((c) => c[0])).toContain(`item-images:replace-main:${ITEM}:${newer.id}`);
  });

  it('Replace photo on an item with no main photo: claimed as "none", and the photo is the main photo', async () => {
    const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(200);
    expect((await res.json()).replaced).toBe(0);
    expect(limiter.calls.map((c) => c[0])).toContain(`item-images:replace-main:${ITEM}:none`);
    expect(mains().map((r) => r.storage_path)).toEqual([path]);
  });

  it('Replace photo while another Replace of the same main photo holds the claim: not_replaced, nothing written, its files removed', async () => {
    const old = earlierMain();
    limiter.counts.set(`item-images:replace-main:${ITEM}:${old.id}`, 1);
    const { res, path, stem } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'conflict',
      message: 'The photo could not be replaced. Try again.',
      details: { reason: 'not_replaced' },
    });
    expect(db.item_images.map((r) => [r.id, r.is_primary])).toEqual([[old.id, true]]);
    expect(images.objects.has(path)).toBe(false);
    expect(images.objects.has(`${stem}-thumb.webp`)).toBe(false);
    expect(images.objects.has(old.OLD)).toBe(true);
    expect(photoAddedAudits()).toEqual([]);
  });

  it('Replace photo, the claim cannot be counted (limiter down, closed): not_replaced, nothing written', async () => {
    const old = earlierMain();
    const { checkRateLimit } = await import('@/lib/rate-limit');
    const real = vi.mocked(checkRateLimit).getMockImplementation()!;
    vi.mocked(checkRateLimit).mockImplementation(async (key, ...rest) =>
      key.startsWith('item-images:replace-main:')
        ? { allowed: false, count: 1, resetAt: 0, failed: true }
        : real(key, ...rest),
    );
    try {
      const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: 'conflict',
        message: 'The photo could not be replaced. Try again.',
        details: { reason: 'not_replaced' },
      });
      expect(db.item_images.map((r) => r.id)).toEqual([old.id]);
      expect(images.objects.has(path)).toBe(false);
    } finally {
      vi.mocked(checkRateLimit).mockImplementation(real);
    }
  });

  it('Replace photo, the main photos cannot be read first: not_replaced, nothing claimed or written, its files removed', async () => {
    const old = earlierMain();
    db.failImageRead = (columns) => columns.startsWith('id, created_at');
    const { res, path, stem } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(409);
    expect((await res.json()).details).toEqual({ reason: 'not_replaced' });
    expect(limiter.calls.map((c) => String(c[0])).some((k) => k.startsWith('item-images:replace-main:'))).toBe(false);
    expect(db.item_images.map((r) => [r.id, r.is_primary])).toEqual([[old.id, true]]);
    expect(images.objects.has(path)).toBe(false);
    expect(images.objects.has(`${stem}-thumb.webp`)).toBe(false);
  });

  it('Replace photo, the look after the row is written cannot be answered: the new photo is taken back, the earlier one stays the main photo', async () => {
    const old = earlierMain();
    db.failImageRead = (columns) => columns === 'id, item:inventory_items!item_id!inner(id)';
    const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(409);
    expect((await res.json()).details).toEqual({ reason: 'not_replaced' });
    expect(db.item_images.map((r) => [r.id, r.is_primary])).toEqual([[old.id, true]]);
    expect(images.objects.has(path)).toBe(false);
    expect(images.objects.has(old.OLD)).toBe(true);
    noRowPointsAtMissingFiles();
  });

  it('Replace photo, another new main photo appeared since the read: this one steps back, the other is kept', async () => {
    const old = earlierMain();
    // Another Replace's row lands between this one's read and its write.
    const other = { id: randomUUID(), storage_path: `${ORG}/items/${ITEM}/${randomUUID()}.jpg` };
    let landed = false;
    const realFrom = (refs.client as { from: (t: string) => unknown }).from;
    (refs.client as { from: unknown }).from = (table: string) => {
      const b = realFrom(table) as { insert: (v: unknown) => unknown };
      if (table === 'item_images' && !landed) {
        const insert = b.insert.bind(b);
        b.insert = (v: unknown) => {
          landed = true;
          images.put(other.storage_path, new Uint8Array(photo));
          db.item_images.push({ ...other, organization_id: ORG, item_id: ITEM, thumb_path: null, lqip: null, is_primary: true });
          return insert(v);
        };
      }
      return b;
    };
    const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(409);
    expect(mains().map((r) => r.id).sort()).toEqual([old.id, other.id].sort());
    expect(db.item_images.some((r) => r.storage_path === path)).toBe(false);
    expect(images.objects.has(path)).toBe(false);
    expect(images.objects.has(other.storage_path)).toBe(true);
  });

  it('Replace photo, the last look cannot be answered: saved (the row was the main photo), and reported', async () => {
    earlierMain();
    db.failImageRead = (columns) => columns.startsWith('id, is_primary');
    const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(200);
    expect(mains().map((r) => r.storage_path)).toEqual([path]);
    expect(vi.mocked(reportError)).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'item_images.replace_confirm_failed' }),
    );
  });

  // ── A Replace sent again: "saved" only while its row is the only main photo ──

  it('Replace photo sent again after its row is written but before the earlier main photo is set aside: being saved (409), then saved once the first send is done', async () => {
    const old = earlierMain();
    const minted = (await (await mint()).json()) as { path: string };
    images.put(minted.path, new Uint8Array(photo), undefined, 'image/jpeg');
    const body = { path: minted.path, replacePrimary: true };
    // The second send arrives at the first send's set-aside step (its row is written, both are main).
    let second: { status: number; body: unknown; mainsThen: number } | null = null;
    const realFrom = (refs.client as { from: (t: string) => unknown }).from;
    (refs.client as { from: unknown }).from = (table: string) => {
      const b = realFrom(table) as Record<string, unknown> & { update: (v: unknown) => unknown };
      if (table === 'item_images' && second === null) {
        const update = b.update.bind(b);
        b.update = (v: unknown) => {
          const chained = update(v) as { then: (ok: unknown, fail: unknown) => unknown };
          const then = chained.then.bind(chained);
          chained.then = (ok: unknown, fail: unknown) =>
            (async () => {
              if (second === null) {
                const mainsThen = mains().length;
                const res = await finalize(body);
                second = { status: res.status, body: await res.json(), mainsThen };
              }
            })().then(() => then(ok, fail));
          return chained;
        };
      }
      return b;
    };
    const first = await finalize(body);
    (refs.client as { from: unknown }).from = realFrom;
    expect(second).toEqual({
      status: 409,
      body: { error: 'conflict', message: 'This photo is already being saved.', details: { reason: 'being_saved' } },
      mainsThen: 2,
    });
    expect(first.status).toBe(200);
    const saved = await first.json();
    // Sent again after the first send finished: the same row, saved.
    const again = await finalize(body);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ...saved, alreadyRecorded: true, replaced: 0 });
    expect(db.item_images.map((r) => [r.storage_path, r.is_primary])).toEqual([[minted.path, true]]);
    expect(db.item_images.some((r) => r.id === old.id)).toBe(false);
  });

  it('Replace photo sent again whose row is no longer a main photo (another Replace went ahead): not_replaced', async () => {
    const winner = earlierMain();
    images.put(PATH, new Uint8Array(photo));
    db.item_images.push({
      id: randomUUID(),
      organization_id: ORG,
      item_id: ITEM,
      storage_path: PATH,
      thumb_path: null,
      lqip: null,
      is_primary: false,
    });
    const res = await finalize({ path: PATH, replacePrimary: true });
    expect(res.status).toBe(409);
    expect((await res.json()).details).toEqual({ reason: 'not_replaced' });
    expect(mains().map((r) => r.id)).toEqual([winner.id]);
  });

  it('Replace photo sent again, the main photos cannot be read: being saved (ask again), never "saved"', async () => {
    images.put(PATH, new Uint8Array(photo));
    db.item_images.push({
      id: randomUUID(),
      organization_id: ORG,
      item_id: ITEM,
      storage_path: PATH,
      thumb_path: null,
      lqip: null,
      is_primary: true,
    });
    db.failImageRead = (columns) => columns === 'id, item:inventory_items!item_id!inner(id)';
    const res = await finalize({ path: PATH, replacePrimary: true });
    expect(res.status).toBe(409);
    expect((await res.json()).details).toEqual({ reason: 'being_saved' });
  });

  it('a plain add sent again keeps answering its row, main or not (unchanged)', async () => {
    earlierMain();
    images.put(PATH, new Uint8Array(photo));
    const id = randomUUID();
    db.item_images.push({
      id,
      organization_id: ORG,
      item_id: ITEM,
      storage_path: PATH,
      thumb_path: null,
      lqip: null,
      is_primary: false,
    });
    const res = await finalize({ path: PATH, primary: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, alreadyRecorded: true });
  });

  it('Replace photo: an earlier main photo removed meanwhile (not found) counts as gone, with no report', async () => {
    const old = earlierMain();
    // Someone removes the earlier photo between its set-aside and its removal.
    const realFrom = (refs.client as { from: (t: string) => unknown }).from;
    let done = false;
    (refs.client as { from: unknown }).from = (table: string) => {
      const b = realFrom(table) as Record<string, unknown> & { update: (v: unknown) => unknown };
      if (table === 'item_images' && !done) {
        const update = b.update.bind(b);
        b.update = (v: unknown) => {
          const chained = update(v) as { then: (ok: (x: unknown) => unknown, fail: unknown) => unknown };
          const then = chained.then.bind(chained);
          chained.then = (ok: (x: unknown) => unknown, fail: unknown) =>
            then((answer: unknown) => {
              done = true;
              db.item_images = db.item_images.filter((r) => r.id !== old.id);
              return ok(answer);
            }, fail);
          return chained;
        };
      }
      return b;
    };
    const { res } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    (refs.client as { from: unknown }).from = realFrom;
    expect(res.status).toBe(200);
    expect((await res.json()).replaced).toBe(0);
    expect(vi.mocked(reportError).mock.calls.map(([, c]) => c.tag)).not.toContain('item_images.replace_remove_failed');
  });

  it('Replace photo with two earlier main photos: both go, one main photo is left', async () => {
    earlierMain();
    earlierMain();
    const { res, path } = await upload(photo, { body: { primary: false, replacePrimary: true } });
    expect(res.status).toBe(200);
    expect((await res.json()).replaced).toBe(2);
    expect(db.item_images.map((r) => r.storage_path)).toEqual([path]);
    expect(mains()).toHaveLength(1);
  });

  // ── N1: Replace photo of one item by two (or three) people at the same moment ──

  describe('Replace photo of one item, several at once, in every order of their steps', () => {
    type Answer = { status: number; body: Record<string, unknown> };
    /** One photo's row and files. */
    type PhotoState = { row: boolean; main: boolean; photo: boolean; thumb: boolean };
    const GONE: PhotoState = { row: false, main: false, photo: false, thumb: false };

    const thumbOf = (p: string) => p.replace(/\.[a-z]+$/, '-thumb.webp');
    const photoState = (p: string): PhotoState => {
      const row = db.item_images.find((r) => r.storage_path === p);
      return {
        row: !!row,
        main: row?.is_primary === true,
        photo: images.objects.has(p),
        thumb: images.objects.has(thumbOf(p)),
      };
    };

    interface Outcome {
      names: readonly string[];
      old: ReturnType<typeof earlierMain>;
      paths: Record<string, string>;
      answers: Record<string, Answer>;
      /** Each photo's row and files at the moment its finalize was answered. */
      atAnswer: Record<string, PhotoState>;
      answered: string[];
      choices: string;
    }

    /**
     * An item with one main photo, one uploaded photo per name, and the
     * Replace finalizes of all of them run at once, one step at a time in
     * the order `choose` gives.
     */
    async function replaceAtOnce(
      names: readonly string[],
      choose: (options: string[], index: number) => string,
    ): Promise<Outcome> {
      db.item_images = [];
      images.objects.clear();
      held.objects.clear();
      limiter.counts = new Map();
      resetHeldMemoryForTests();
      const old = earlierMain();
      const paths: Record<string, string> = {};
      for (const n of names) {
        const ticket = (await (await mint()).json()) as { path: string };
        images.put(ticket.path, new Uint8Array(smallPhoto), undefined, 'image/jpeg');
        paths[n] = ticket.path;
      }
      const t = new Turns(choose);
      turns = t;
      limiter.gate = (key) => (key.startsWith('item-images:replace-main:') ? stepGate() : undefined);
      const answers: Record<string, Answer> = {};
      const atAnswer: Record<string, PhotoState> = {};
      const answered: string[] = [];
      for (const n of names) t.start(n);
      try {
        await Promise.all(
          names.map((n) =>
            finalizeName.run(n, async () => {
              try {
                const res = await finalize({ path: paths[n], replacePrimary: true });
                answers[n] = { status: res.status, body: (await res.json()) as Record<string, unknown> };
                // The others are waiting at a step: this is the item as the answer left it.
                atAnswer[n] = photoState(paths[n]!);
                answered.push(n);
              } finally {
                t.finish(n);
              }
            }),
          ),
        );
      } finally {
        turns = null;
        limiter.gate = null;
      }
      return { names, old, paths, answers, atAnswer, answered, choices: t.choices.map((c) => c.chosen).join('') };
    }

    /**
     * The enumerations below run thousands of finalizes. They assert nothing about time: this
     * limit only stops a hang, set far above what a loaded machine takes (about 20 s idle).
     */
    const ENUMERATION_TIMEOUT_MS = 600_000;

    /** The outcome every order must have. */
    function expectOneNewMainPhoto(r: Outcome): void {
      const where = `order of steps ${r.choices || '(no choice)'}`;
      const saved = r.answered.filter((n) => r.answers[n]!.status === 200);
      expect(saved.length, where).toBeGreaterThan(0);
      for (const n of r.names) {
        const a = r.answers[n]!;
        if (a.status === 200) {
          // Told saved: at that moment its row was THE main photo, with its files.
          expect(r.atAnswer[n], where).toEqual({
            row: true,
            main: true,
            photo: true,
            thumb: a.body.thumbPath !== null,
          });
        } else {
          // Refused with the existing not_replaced 409, and nothing of its photo left.
          expect(a, where).toEqual({
            status: 409,
            body: {
              error: 'conflict',
              message: 'The photo could not be replaced. Try again.',
              details: { reason: 'not_replaced' },
            },
          });
          expect(r.atAnswer[n], where).toEqual(GONE);
          expect(photoState(r.paths[n]!), where).toEqual(GONE);
        }
      }
      // Exactly one main photo, a new one, row and files intact: the last one told saved.
      expect(mains().length, where).toBe(1);
      const winner = saved[saved.length - 1]!;
      expect(mains()[0]!.storage_path, where).toBe(r.paths[winner]);
      expect(photoState(r.paths[winner]!), where).toMatchObject({ row: true, main: true, photo: true });
      // The earlier main photo is gone, and no other photo is left on the item.
      expect(db.item_images.map((x) => x.storage_path), where).toEqual([r.paths[winner]]);
      expect(images.objects.has(r.old.OLD), where).toBe(false);
      expect(images.objects.has(r.old.OLD_THUMB), where).toBe(false);
      noRowPointsAtMissingFiles();
    }

    it('A then B (each step of A first): one main photo, nobody told saved for a photo that is not stored', async () => {
      expectOneNewMainPhoto(await replaceAtOnce(['A', 'B'], () => 'A'));
    });

    it('B then A (each step of B first): the same', async () => {
      expectOneNewMainPhoto(await replaceAtOnce(['A', 'B'], () => 'B'));
    });

    it('A and B in turn, one step each, both ways round', async () => {
      expectOneNewMainPhoto(await replaceAtOnce(['A', 'B'], (_o, i) => (i % 2 === 0 ? 'A' : 'B')));
      expectOneNewMainPhoto(await replaceAtOnce(['A', 'B'], (_o, i) => (i % 2 === 0 ? 'B' : 'A')));
    });

    it('every interleaving of two Replaces, at every step', async () => {
      // Depth first over every choice point: each run follows a known prefix of
      // choices, then takes the first option and records the others to try.
      const todo: string[][] = [[]];
      let runs = 0;
      while (todo.length > 0) {
        const plan = todo.pop()!;
        const r = await replaceAtOnce(['A', 'B'], (options, i) => plan[i] ?? options[0]!);
        runs += 1;
        expectOneNewMainPhoto(r);
        const chosen = r.choices.split('');
        for (let i = plan.length; i < chosen.length; i += 1) {
          const other = chosen[i] === 'A' ? 'B' : 'A';
          todo.push([...chosen.slice(0, i), other]);
        }
      }
      // 4070 orders at the time of writing; at least this many are expected.
      expect(runs).toBeGreaterThan(100);
    }, ENUMERATION_TIMEOUT_MS);

    it('three Replaces at once: round robin both ways, and a fixed sample of orders', async () => {
      const names = ['A', 'B', 'C'] as const;
      expectOneNewMainPhoto(await replaceAtOnce(names, (o, i) => o[i % o.length]!));
      expectOneNewMainPhoto(await replaceAtOnce(names, (o, i) => o[(o.length - 1 - (i % o.length)) % o.length]!));
      // A small fixed generator (no Math.random): the same orders every run.
      let seed = 7;
      const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
      for (let k = 0; k < 40; k += 1) {
        expectOneNewMainPhoto(await replaceAtOnce(names, (o) => o[next() % o.length]!));
      }
    }, ENUMERATION_TIMEOUT_MS);
  });

  // ── S2: the thumbnail write has a time limit ──

  it('a thumbnail write that never answers is skipped at the step limit: the photo is saved without one', async () => {
    const minted = await (await mint()).json();
    images.put(minted.path, new Uint8Array(photo));
    // The thumbnail write never answers, and says when it has started.
    let writeStarted!: () => void;
    const thumbnailWriteStarted = new Promise<void>((resolve) => (writeStarted = resolve));
    images.upload.mockImplementationOnce(() => {
      writeStarted();
      return new Promise<never>(() => {});
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const answer = finalize({ path: minted.path, primary: true });
      // Up to the write, only real work runs (the photo's check, the thumbnail): no timer has to fire, so
      // however slow the machine, nothing is skipped. An answer first would mean the write never started.
      await Promise.race([
        thumbnailWriteStarted,
        answer.then(() => {
          throw new Error('answered before the thumbnail write started');
        }),
      ]);
      // The write's step limit started with it: spend exactly that, on the fake clock.
      await vi.advanceTimersByTimeAsync(STORAGE_STEP_LIMIT_MS);
      const res = await answer;
      expect(res.status).toBe(200);
      expect((await res.json()).thumbPath).toBeNull();
      expect(db.item_images[0]).toMatchObject({ storage_path: minted.path, thumb_path: null });
      expect(vi.mocked(reportError)).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ tag: 'item_images.phone_thumb_failed' }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('a finalize sent again after its first answer was lost (the server finished): one row, the same row answered', async () => {
    const minted = await (await mint()).json();
    images.put(minted.path, new Uint8Array(photo));
    // The first call finished on the server; its answer never reached the phone.
    const first = await finalize({ path: minted.path, primary: true });
    expect(first.status).toBe(200);
    const again = await finalize({ path: minted.path, primary: true });
    expect(again.status).toBe(200);
    const body = await again.json();
    expect(body.alreadyRecorded).toBe(true);
    expect(body.id).toBe((await first.json()).id);
    expect(db.item_images).toHaveLength(1);
  });

  // ── S3: write permission on the item, before any storage call ──

  it('a member who can read the item but not write its warehouse: the mint is refused 403, nothing signed', async () => {
    db.writable = false;
    const res = await mint();
    expect(res.status).toBe(403);
    expect((await res.json()).message).toBe("You do not have permission to change this item's photos.");
    expect(storageCalls()).toBe(0);
    expect(writableAsked).toEqual([{ p_org: ORG, p_item: ITEM }]);
    expect(adminCalls).toEqual([]);
  });

  it('a member who can read the item but not write its warehouse: the finalize is refused 403, no storage call, no thumbnail, no claim', async () => {
    images.put(PATH, new Uint8Array(photo));
    db.writable = false;
    const res = await finalize({ path: PATH, primary: true });
    expect(res.status).toBe(403);
    expect(storageCalls()).toBe(0);
    expect(adminCalls).toEqual([]);
    expect(images.upload).not.toHaveBeenCalled();
    expect(images.remove).not.toHaveBeenCalled();
    expect(db.item_images).toEqual([]);
    expect(images.objects.has(PATH)).toBe(true);
    expect(limiter.calls.map((c) => String(c[0])).some((k) => k.startsWith('item-images:finalize-upload:'))).toBe(false);
  });

  it.each([
    ['mint', () => mint()],
    ['finalize', () => finalize({ path: PATH, primary: true })],
  ])('the write check cannot be answered (%s): 500 with a fixed sentence, no storage call', async (_name, call) => {
    db.writableFails = true;
    const res = await call();
    expect(res.status).toBe(500);
    expect(storageCalls()).toBe(0);
    expect(adminCalls).toEqual([]);
  });

  it('a row that cannot be written: the thumbnail the server wrote is removed by the server (admin), the photo by the caller', async () => {
    db.failImageInsert = true;
    const { res, stem } = await upload(photo);
    expect(res.status).toBe(500);
    expect(images.objects.has(`${stem}-thumb.webp`)).toBe(false);
    expect(adminCalls).toContain('from:item_images');
  });

  // ── S4: the per-person limit is the first thing the finalize takes ──

  it('the finalize takes the per-person limit FIRST, and a finalize past it is refused before any read, claim or storage call', async () => {
    images.put(PATH, new Uint8Array(photo));
    const res = await finalize({ path: PATH, primary: true });
    expect(res.status).toBe(200);
    expect(limiter.calls[0]).toEqual([`item-images:record:${USER}`, 240, 60_000, 'closed']);
    expect(limiter.calls.findIndex((c) => String(c[0]).startsWith('item-images:finalize-upload:'))).toBeGreaterThan(0);

    limiter.counts.set(`item-images:record:${USER}`, 240);
    limiter.calls = [];
    world.calls.length = 0;
    adminCalls.length = 0;
    const calls = storageCalls();
    const refused = await finalize({ path: `${ORG}/items/${ITEM}/${randomUUID()}.jpg`, primary: true });
    expect(refused.status).toBe(409);
    expect(limiter.calls.map((c) => c[0])).toEqual([`item-images:record:${USER}`]);
    expect(routeWork(world)).toEqual([]);
    expect(storageCalls()).toBe(calls);
    expect(adminCalls).toEqual([]);
  });

  it('a loop of finalizes with fresh names writes no per-upload claim once the per-person limit is spent', async () => {
    limiter.counts.set(`item-images:record:${USER}`, 240);
    for (let i = 0; i < 20; i += 1) {
      const res = await finalize({ path: `${ORG}/items/${ITEM}/${randomUUID()}.jpg`, primary: true });
      expect(res.status).toBe(409);
    }
    expect([...limiter.counts.keys()].filter((k) => k.startsWith('item-images:finalize-upload:'))).toEqual([]);
  });

  it('the mint takes its per-person limit before it reads the item', async () => {
    limiter.counts.set(`item-images:mint:${USER}`, 240);
    const res = await mint();
    expect(res.status).toBe(409);
    expect(routeWork(world)).toEqual([]);
    expect(storageCalls()).toBe(0);
  });

  // ── S8: the server decides whether the photo is the main one ──

  it('primary hinted but the item already has a main photo: the new photo is NOT a second main photo', async () => {
    const old = earlierMain();
    const { res, path } = await upload(photo, { body: { primary: true } });
    expect(res.status).toBe(200);
    expect(mains().map((r) => r.id)).toEqual([old.id]);
    expect(db.item_images.find((r) => r.storage_path === path)).toMatchObject({ is_primary: false });
  });

  it('primary hinted and the item has no main photo: it is the main photo', async () => {
    const { res, path } = await upload(photo, { body: { primary: true } });
    expect(res.status).toBe(200);
    expect(db.item_images.find((r) => r.storage_path === path)).toMatchObject({ is_primary: true });
  });

  it('no hint: never a main photo, whatever the rows say', async () => {
    const { path } = await upload(photo, { body: { primary: false } });
    expect(db.item_images.find((r) => r.storage_path === path)).toMatchObject({ is_primary: false });
  });

  it('the main-photo read cannot be answered: nothing is claimed, checked or written', async () => {
    const minted = await (await mint()).json();
    images.put(minted.path, new Uint8Array(photo));
    const realFrom = (refs.client as { from: (t: string) => unknown }).from;
    (refs.client as { from: unknown }).from = (table: string) => {
      const b = realFrom(table) as { limit: (n: number) => unknown };
      if (table !== 'item_images') return b;
      const limit = b.limit.bind(b);
      b.limit = (n: number) => {
        void limit(n);
        return { then: (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: null, error: { message: 'x' } })) };
      };
      return b;
    };
    const res = await finalize({ path: minted.path, primary: true });
    expect(res.status).toBe(500);
    expect(db.item_images).toEqual([]);
    expect(limiter.calls.map((c) => String(c[0])).some((k) => k.startsWith('item-images:finalize-upload:'))).toBe(false);
    expect(images.upload).not.toHaveBeenCalled();
  });

  it('a body without the path is refused before anything is read', async () => {
    expect((await finalize({ primary: true })).status).toBe(400);
    expect(storageCalls()).toBe(0);
  });

  it("a thumbnail name sent by the phone is not part of the body: ignored, the server's own name used", async () => {
    images.put(PATH, new Uint8Array(photo));
    const sent = `${ORG}/items/${ITEM}/${randomUUID()}-thumb.webp`;
    const res = await finalize({ path: PATH, primary: true, thumbPath: sent });
    expect(res.status).toBe(200);
    expect((await res.json()).thumbPath).toBe(THUMB);
    expect(images.objects.has(sent)).toBe(false);
  });
});
