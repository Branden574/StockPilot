import { vi } from 'vitest';

/**
 * An in-memory double of Supabase Storage buckets, as storage-js 2.116 and
 * the storage server answer (stage 6b's tests; the 6a tests keep their own
 * small removes). What it models, because the code under test depends on it:
 *   - upload with upsert false onto a key that exists is refused with the
 *     server's "already exists" (an HTTP 400 whose statusCode is '409',
 *     error 'Duplicate'); nothing is overwritten;
 *   - remove answers the objects it deleted (a key that was not there is
 *     simply missing from the list, with no error);
 *   - info and download of a missing key answer "not found" (statusCode
 *     '404');
 *   - list answers one folder level, names relative to the prefix, folder
 *     entries with a null id, `search` as a name prefix, sorted and paged by
 *     offset and limit;
 *   - signed and public links are counted, so a test can say none was made.
 * A method named in `hang` never answers (a call the code must time out).
 */

export interface StoredObject {
  bytes: Uint8Array;
  contentType: string;
  createdAt: string;
}

type Method = 'upload' | 'remove' | 'info' | 'download' | 'list';

const storageError = (statusCode: string, error: string, message: string) => ({
  name: 'StorageApiError',
  status: 400,
  statusCode,
  error,
  message,
});

export class BucketDouble {
  readonly objects = new Map<string, StoredObject>();
  readonly hang = new Set<Method>();
  /** Methods that answer a storage error this many more times. */
  readonly failNext = new Map<Method, number>();
  now = () => new Date('2026-11-28T12:00:00.000Z').toISOString();

  constructor(readonly id: string) {}

  put(
    key: string,
    bytes: Uint8Array,
    createdAt?: string,
    contentType = 'application/octet-stream',
  ): void {
    this.objects.set(key, { bytes, contentType, createdAt: createdAt ?? this.now() });
  }

  private gate<T>(method: Method, answer: () => T): Promise<T | { data: null; error: unknown }> {
    if (this.hang.has(method)) return new Promise(() => undefined);
    const fails = this.failNext.get(method) ?? 0;
    if (fails > 0) {
      this.failNext.set(method, fails - 1);
      return Promise.resolve({
        data: null,
        error: storageError('500', 'internal', 'Internal Server Error'),
      });
    }
    return Promise.resolve(answer());
  }

  upload = vi.fn(
    (key: string, body: Uint8Array, options?: { contentType?: string; upsert?: boolean }) =>
      this.gate('upload', () => {
        if (this.objects.has(key) && options?.upsert !== true) {
          return {
            data: null,
            error: storageError('409', 'Duplicate', 'The resource already exists'),
          };
        }
        this.put(
          key,
          new Uint8Array(body),
          undefined,
          options?.contentType ?? 'text/plain;charset=UTF-8',
        );
        return { data: { path: key, id: `id-${key}`, fullPath: `${this.id}/${key}` }, error: null };
      }),
  );

  remove = vi.fn((keys: string[]) =>
    this.gate('remove', () => {
      const gone = keys.filter((k) => this.objects.delete(k));
      return {
        data: gone.map((name) => ({ name, id: `id-${name}`, bucket_id: this.id })),
        error: null,
      };
    }),
  );

  info = vi.fn((key: string) =>
    this.gate('info', () => {
      const o = this.objects.get(key);
      if (!o) return { data: null, error: storageError('404', 'not_found', 'Object not found') };
      return {
        data: { name: key, size: o.bytes.byteLength, contentType: o.contentType },
        error: null,
      };
    }),
  );

  download = vi.fn((key: string, _options?: unknown, _parameters?: { signal?: AbortSignal }) =>
    this.gate('download', () => {
      const o = this.objects.get(key);
      if (!o) return { data: null, error: storageError('404', 'not_found', 'Object not found') };
      return { data: new Blob([o.bytes.slice()]), error: null };
    }),
  );

  list = vi.fn(
    (
      prefix = '',
      options: {
        limit?: number;
        offset?: number;
        search?: string;
        sortBy?: { column: string; order: string };
      } = {},
      _parameters?: { signal?: AbortSignal },
    ) =>
      this.gate('list', () => {
        const folder = prefix ? `${prefix.replace(/\/$/, '')}/` : '';
        const entries = new Map<
          string,
          { name: string; id: string | null; created_at: string | null }
        >();
        for (const [key, o] of this.objects) {
          if (!key.startsWith(folder)) continue;
          const rest = key.slice(folder.length);
          const slash = rest.indexOf('/');
          if (slash === -1)
            entries.set(rest, { name: rest, id: `id-${key}`, created_at: o.createdAt });
          else
            entries.set(rest.slice(0, slash), {
              name: rest.slice(0, slash),
              id: null,
              created_at: null,
            });
        }
        const search = (options.search ?? '').toLowerCase();
        const sorted = [...entries.values()]
          .filter((e) => e.name.toLowerCase().startsWith(search))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        if (options.sortBy?.order === 'desc') sorted.reverse();
        const offset = options.offset ?? 0;
        return { data: sorted.slice(offset, offset + (options.limit ?? 100)), error: null };
      }),
  );

  createSignedUrl = vi.fn(async () => ({
    data: { signedUrl: 'https://storage.example.test/signed' },
    error: null,
  }));
  createSignedUrls = vi.fn(async () => ({ data: [], error: null }));
  getPublicUrl = vi.fn(() => ({ data: { publicUrl: 'https://storage.example.test/public' } }));
}

/** Every bucket of a project, made on first use. */
export class StorageDouble {
  readonly buckets = new Map<string, BucketDouble>();
  from = vi.fn((id: string) => this.bucket(id));

  bucket(id: string): BucketDouble {
    let b = this.buckets.get(id);
    if (!b) {
      b = new BucketDouble(id);
      this.buckets.set(id, b);
    }
    return b;
  }
}

/**
 * A PostgREST builder's answer as the code awaits it: `.abortSignal(signal)`
 * hands back the same thenable, and a signal that aborts before the answer
 * rejects with its reason (as fetch does), so a call that never answers ends
 * at its own time limit.
 */
export function rpcAnswer(answer: () => unknown | Promise<unknown>) {
  let signal: AbortSignal | undefined;
  const run = () =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      signal?.addEventListener('abort', () => reject(signal!.reason), { once: true });
      Promise.resolve().then(answer).then(resolve, reject);
    });
  const builder = {
    abortSignal(s: AbortSignal) {
      signal = s;
      return builder;
    },
    then<A, B>(onOk?: (v: unknown) => A, onErr?: (e: unknown) => B) {
      return run().then(onOk, onErr);
    },
  };
  return builder;
}
