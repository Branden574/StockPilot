import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// The record-only scan of a stored upload (stage 6e-2): scheduling, the
// ceilings, the link, the answer's record, and what is never in a record or a
// report. Every value is made up (scanner.example.com, storage.example.com, a
// dull shared value under a neutral name).
// ---------------------------------------------------------------------------

const SHARED_VALUE = 'abcdefghijklmnopqrstuvwxyz0123456789';

const settings = vi.hoisted(() => ({
  env: {
    UPLOAD_SCANNER_URL: '',
    UPLOAD_SCANNER_SECRET: '',
    NEXT_PUBLIC_SUPABASE_URL: 'https://storage.example.com',
  },
}));
vi.mock('@/lib/env', () => settings);

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => {
    throw new Error('outside a request');
  }),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, resetAt: 0 })),
}));

const db = vi.hoisted(() => ({
  rpc: vi.fn(),
  abortSignal: vi.fn(async (): Promise<{ data: unknown; error: unknown }> => ({ data: true, error: null })),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(() => ({
    rpc: (...args: unknown[]) => {
      db.rpc(...args);
      return { abortSignal: db.abortSignal };
    },
  })),
}));

vi.mock('@/server/services/lib/defer', () => ({ defer: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));

vi.mock('./upload-scan-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./upload-scan-client')>()),
  requestUploadScan: vi.fn(),
}));

import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { defer } from '@/server/services/lib/defer';

import {
  resetUploadScanReportsForTests,
  runStoredUploadScan,
  scanStoredUploadLater,
  UPLOAD_SCAN_COVERAGE,
  UPLOAD_SCAN_LINK_SECONDS,
  UPLOAD_SCAN_MAX_BYTES,
  UPLOAD_SCAN_RECORD_FIELDS,
  UPLOAD_SCAN_TIMEOUT_MS,
  UPLOAD_SCANS_PER_DAY,
  UPLOAD_SCANS_PER_ORGANIZATION_PER_DAY,
  type StoredUploadScanJob,
} from './upload-scan';
import { requestUploadScan, type UploadScanAnswer } from './upload-scan-client';

const ORG = '11111111-1111-4111-8111-111111111111';
const PATH = `${ORG}/made-up-item/photo.png`;
const LINK = `https://storage.example.com/storage/v1/object/sign/item-images/${PATH}?token=made-up`;
const ENGINE = 'ClamAV 1.4.6';
const LIBRARY = '2026-11-29T08:51:00Z';

const ask = vi.mocked(requestUploadScan);
const limit = vi.mocked(checkRateLimit);
const report = vi.mocked(reportError);
const deferMock = vi.mocked(defer);

function storeLinking(link: string | null = LINK) {
  return {
    createSignedUrl: vi.fn(async () =>
      link === null
        ? { data: null, error: { message: `Object not found: ${PATH}` } }
        : { data: { signedUrl: link }, error: null },
    ),
  };
}

function job(extra: Partial<StoredUploadScanJob> = {}): StoredUploadScanJob {
  return { store: storeLinking(), path: PATH, sizeBytes: 2048, surface: 'item_photo', organizationId: ORG, ...extra };
}

function configure(on: boolean) {
  settings.env.UPLOAD_SCANNER_URL = on ? 'https://scanner.example.com' : '';
  settings.env.UPLOAD_SCANNER_SECRET = on ? SHARED_VALUE : '';
}

/** The one record written: the database function and its arguments. */
function written(): Record<string, unknown> {
  expect(db.rpc).toHaveBeenCalledTimes(1);
  const [fn, args] = db.rpc.mock.calls[0] as [string, Record<string, unknown>];
  expect(fn).toBe('record_upload_scan');
  return args;
}

beforeEach(() => {
  configure(true);
  resetUploadScanReportsForTests();
  db.abortSignal.mockImplementation(async () => ({ data: true, error: null }));
  ask.mockImplementation(async () => ({ verdict: 'clean', engine: ENGINE, libraryDate: LIBRARY }));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('scheduling: never in the upload’s way', () => {
  it('not configured: nothing is scheduled, counted, signed, sent or recorded', async () => {
    configure(false);
    const j = job();
    expect(scanStoredUploadLater(j)).toBeUndefined();
    expect(deferMock).not.toHaveBeenCalled();
    await runStoredUploadScan(j);
    expect(limit).not.toHaveBeenCalled();
    expect(j.store.createSignedUrl).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('configured: returns at once, handing the scan to after() (defer); nothing runs until then', async () => {
    const j = job();
    expect(scanStoredUploadLater(j)).toBeUndefined();
    expect(deferMock).toHaveBeenCalledTimes(1);
    expect(limit).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    const deferred = deferMock.mock.calls[0]![0];
    await deferred();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(written().p_verdict).toBe('clean');
  });

  it('BEFORE 0488 (pin): with the two settings unset, no surface schedules anything and nothing calls record_upload_scan', async () => {
    configure(false);
    for (const surface of Object.keys(UPLOAD_SCAN_COVERAGE) as StoredUploadScanJob['surface'][]) {
      scanStoredUploadLater(job({ surface }));
      await runStoredUploadScan(job({ surface }));
    }
    expect(deferMock).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });

  it('BEFORE 0488 (pin): only these files name 0488’s functions; the scan and the card reach theirs only while the settings are set (the tests above and the card’s), the retention route its purge, which tolerates it missing', () => {
    const root = path.resolve(__dirname, '..', '..');
    const named: Record<string, string[]> = {};
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
        const src = readFileSync(full, 'utf8');
        for (const fn of ['record_upload_scan', 'upload_scan_summary', 'purge_upload_scans']) {
          if (new RegExp(`\\.rpc\\(\\s*'${fn}'`).test(src)) {
            (named[fn] ??= []).push(path.relative(root, full).split(path.sep).join('/'));
          }
        }
      }
    };
    walk(root);
    expect(named).toEqual({
      record_upload_scan: ['server/security/upload-scan.ts'],
      upload_scan_summary: ['server/services/platform/upload-scans.ts'],
      purge_upload_scans: ['app/api/cron/security-events-retention/route.ts'],
    });
  });

  it('an address whose host is not a public name: treated as not configured, and reported once per process in fixed words', async () => {
    for (const address of ['https://127.0.0.1', 'https://scanner.internal']) {
      settings.env.UPLOAD_SCANNER_URL = address;
      scanStoredUploadLater(job());
      await runStoredUploadScan(job({ surface: 'avatar' }));
    }
    expect(deferMock).not.toHaveBeenCalled();
    expect(limit).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledTimes(1);
    expect((report.mock.calls[0]![0] as Error).message).toBe('upload scan: the scanner address is refused');
    expect(report.mock.calls[0]![1]).toEqual({
      tag: 'upload-scan',
      level: 'warning',
      extra: { problem: 'address_host_not_public' },
    });
    expect(JSON.stringify(report.mock.calls)).not.toContain('127.0.0.1');
  });

  it('scheduling itself never throws, even when after() would', () => {
    deferMock.mockImplementationOnce(() => {
      throw new Error('after() outside a request');
    });
    expect(() => scanStoredUploadLater(job())).not.toThrow();
  });
});

describe('what is sent', () => {
  it('a link minted now for the object itself, alive 60 s, its own size as the most to read, and the app’s deadline', async () => {
    const j = job({ sizeBytes: 4096 });
    await runStoredUploadScan(j);
    expect(j.store.createSignedUrl).toHaveBeenCalledWith(PATH, UPLOAD_SCAN_LINK_SECONDS);
    expect(UPLOAD_SCAN_LINK_SECONDS).toBe(60);
    expect(ask).toHaveBeenCalledTimes(1);
    const req = ask.mock.calls[0]![0];
    expect(req.link).toBe(LINK);
    expect(req.maxBytes).toBe(4096);
    expect(req.timeoutMs).toBe(UPLOAD_SCAN_TIMEOUT_MS);
    expect(req.settings).toEqual({ state: 'on', endpoint: 'https://scanner.example.com/scan', secret: SHARED_VALUE });
    expect(req.trustedSourceToken).toBeNull();
  });

  it('the platform token from the request, when the request has one', async () => {
    await runStoredUploadScan(job({ headers: new Headers({ 'x-vercel-oidc-token': 'made.up.token' }) }));
    expect(ask.mock.calls[0]![0].trustedSourceToken).toBe('made.up.token');
  });

  it('the platform token only in its own form: a value with a space, a control character, a slash or over 8192 characters is never passed on', async () => {
    const from = (value: string) => ({ get: (name: string) => (name === 'x-vercel-oidc-token' ? value : null) });
    for (const bad of ['made.up token', 'made.up\rtoken', 'made.up\ntoken', 'made/up.token', 'a'.repeat(8193)]) {
      vi.clearAllMocks();
      await runStoredUploadScan(job({ headers: from(bad) }));
      expect(ask.mock.calls[0]![0].trustedSourceToken, JSON.stringify(bad.slice(0, 20))).toBeNull();
    }
    vi.clearAllMocks();
    await runStoredUploadScan(job({ headers: from('a'.repeat(8192)) }));
    expect(ask.mock.calls[0]![0].trustedSourceToken).toBe('a'.repeat(8192));
    vi.clearAllMocks();
    await runStoredUploadScan(job({ headers: from('made-up_token.1') }));
    expect(ask.mock.calls[0]![0].trustedSourceToken).toBe('made-up_token.1');
  });

  it('a link to anything but our own storage’s signed-object route is never sent', async () => {
    for (const other of [
      'https://elsewhere.example.com/storage/v1/object/sign/item-images/x?token=t',
      'https://storage.example.com/storage/v1/object/public/item-images/x',
      'https://user@storage.example.com/storage/v1/object/sign/item-images/x?token=t',
      'not a link',
    ]) {
      vi.clearAllMocks();
      await runStoredUploadScan(job({ store: storeLinking(other) }));
      expect(ask).not.toHaveBeenCalled();
      expect(written()).toMatchObject({ p_verdict: 'not_scanned', p_reason: 'link_failed' });
    }
  });

  it('no link (the object is gone): not_scanned / link_failed, nothing sent', async () => {
    await runStoredUploadScan(job({ store: storeLinking(null) }));
    expect(ask).not.toHaveBeenCalled();
    expect(written()).toMatchObject({ p_verdict: 'not_scanned', p_reason: 'link_failed' });
  });

  it('storage that does not answer the link in time: not_scanned / link_failed after 5 s (fake timers)', async () => {
    vi.useFakeTimers();
    const store = { createSignedUrl: vi.fn(() => new Promise<never>(() => undefined)) };
    const pending = runStoredUploadScan(job({ store }));
    await vi.advanceTimersByTimeAsync(5_000);
    await pending;
    expect(ask).not.toHaveBeenCalled();
    expect(written()).toMatchObject({ p_verdict: 'not_scanned', p_reason: 'link_failed' });
  });

  it('over 64 MiB is never sent and counts against no ceiling; exactly 64 MiB is sent', async () => {
    await runStoredUploadScan(job({ sizeBytes: UPLOAD_SCAN_MAX_BYTES + 1 }));
    expect(limit).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(written()).toMatchObject({ p_verdict: 'not_scanned', p_reason: 'too_large', p_size_bytes: UPLOAD_SCAN_MAX_BYTES + 1 });
    vi.clearAllMocks();
    await runStoredUploadScan(job({ sizeBytes: UPLOAD_SCAN_MAX_BYTES }));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(UPLOAD_SCAN_MAX_BYTES).toBe(64 * 1024 * 1024);
  });

  it('misconfigured: every file recorded not_scanned / misconfigured, nothing counted or sent', async () => {
    settings.env.UPLOAD_SCANNER_URL = 'http://scanner.example.com';
    expect(scanStoredUploadLater(job())).toBeUndefined();
    expect(deferMock).toHaveBeenCalledTimes(1);
    await runStoredUploadScan(job());
    expect(limit).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(written()).toMatchObject({ p_verdict: 'not_scanned', p_reason: 'misconfigured' });
  });
});

describe('the ceilings (the app’s own limiter, per UTC day, closed)', () => {
  it('the organization’s first, then everyone’s, each a day long', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-30T10:00:00Z'), toFake: ['Date'] });
    await runStoredUploadScan(job());
    expect(limit.mock.calls).toEqual([
      [`upload-scan:org:${ORG}:2026-11-30`, UPLOAD_SCANS_PER_ORGANIZATION_PER_DAY, 86_400_000, 'closed'],
      ['upload-scan:all:2026-11-30', UPLOAD_SCANS_PER_DAY, 86_400_000, 'closed'],
    ]);
    expect([UPLOAD_SCANS_PER_ORGANIZATION_PER_DAY, UPLOAD_SCANS_PER_DAY]).toEqual([50, 200]);
  });

  it('an organization past its own ceiling never counts against everyone’s', async () => {
    limit.mockResolvedValueOnce({ allowed: false, count: 51, resetAt: 0 });
    await runStoredUploadScan(job());
    expect(limit).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
    expect(written()).toMatchObject({ p_verdict: 'not_scanned', p_reason: 'organization_ceiling' });
  });

  it('everyone’s ceiling: not_scanned / global_ceiling (the card shows it)', async () => {
    limit.mockResolvedValueOnce({ allowed: true, count: 3, resetAt: 0 });
    limit.mockResolvedValueOnce({ allowed: false, count: 201, resetAt: 0 });
    await runStoredUploadScan(job());
    expect(ask).not.toHaveBeenCalled();
    expect(written()).toMatchObject({ p_verdict: 'not_scanned', p_reason: 'global_ceiling' });
  });

  it('a limiter that cannot count sends nothing: not_scanned / ceiling_unavailable', async () => {
    limit.mockResolvedValueOnce({ allowed: false, count: 50, resetAt: 0, failed: true });
    await runStoredUploadScan(job());
    expect(ask).not.toHaveBeenCalled();
    expect(written()).toMatchObject({ p_verdict: 'not_scanned', p_reason: 'ceiling_unavailable' });
    vi.clearAllMocks();
    limit.mockResolvedValueOnce({ allowed: true, count: 1, resetAt: 0 });
    limit.mockResolvedValueOnce({ allowed: false, count: 200, resetAt: 0, failed: true });
    await runStoredUploadScan(job());
    expect(written()).toMatchObject({ p_verdict: 'not_scanned', p_reason: 'ceiling_unavailable' });
  });

  it('no organization: its own key, never another organization’s', async () => {
    await runStoredUploadScan(job({ organizationId: null }));
    expect(limit.mock.calls[0]![0]).toMatch(/^upload-scan:org:none:\d{4}-\d{2}-\d{2}$/);
  });
});

describe('the record: each answer, and exactly these fields', () => {
  const recordOf = async (answer: UploadScanAnswer) => {
    ask.mockResolvedValueOnce(answer);
    await runStoredUploadScan(job({ surface: 'po_attachment', sizeBytes: 777 }));
    return written();
  };

  it('clean, found, unscannable, and an error as not_scanned with its reason', async () => {
    expect(await recordOf({ verdict: 'clean', engine: ENGINE, libraryDate: LIBRARY })).toEqual({
      p_surface: 'po_attachment',
      p_size_bytes: 777,
      p_verdict: 'clean',
      p_reason: null,
      p_signature: null,
      p_engine: ENGINE,
      p_library_date: LIBRARY,
      p_organization_id: ORG,
    });
    vi.clearAllMocks();
    expect(
      await recordOf({ verdict: 'found', signature: 'Win.Test.EICAR_HDB-1', engine: ENGINE, libraryDate: LIBRARY }),
    ).toMatchObject({ p_verdict: 'found', p_reason: null, p_signature: 'Win.Test.EICAR_HDB-1' });
    vi.clearAllMocks();
    expect(
      await recordOf({ verdict: 'unscannable', reason: 'macros', engine: ENGINE, libraryDate: LIBRARY }),
    ).toMatchObject({ p_verdict: 'unscannable', p_reason: 'macros', p_signature: null });
    vi.clearAllMocks();
    expect(await recordOf({ verdict: 'error', reason: 'library_stale', engine: null, libraryDate: LIBRARY })).toEqual({
      p_surface: 'po_attachment',
      p_size_bytes: 777,
      p_verdict: 'not_scanned',
      p_reason: 'library_stale',
      p_signature: null,
      p_engine: null,
      p_library_date: LIBRARY,
      p_organization_id: ORG,
    });
    vi.clearAllMocks();
    expect(await recordOf({ verdict: 'error', reason: 'no_answer', engine: null, libraryDate: null })).toMatchObject({
      p_verdict: 'not_scanned',
      p_reason: 'no_answer',
    });
  });

  it('THE RECORD GUARD: these eight fields and no other (a name, a path, a link or content would fail here)', async () => {
    expect([...UPLOAD_SCAN_RECORD_FIELDS]).toEqual([
      'surface',
      'sizeBytes',
      'verdict',
      'reason',
      'signature',
      'engine',
      'libraryDate',
      'organizationId',
    ]);
    const args = await recordOf({ verdict: 'found', signature: 'Eicar-Signature', engine: ENGINE, libraryDate: LIBRARY });
    expect(Object.keys(args).sort()).toEqual([
      'p_engine',
      'p_library_date',
      'p_organization_id',
      'p_reason',
      'p_signature',
      'p_size_bytes',
      'p_surface',
      'p_verdict',
    ]);
    // Exactly one field may name the organization: its id, from the job's
    // server-built context. Every other field still may not name a user, an
    // organization, a file, a path, a link, a key, a token, a hash or content.
    const ORGANIZATION_FIELDS = new Set(['organizationId', 'p_organization_id']);
    for (const field of [...UPLOAD_SCAN_RECORD_FIELDS, ...Object.keys(args)]) {
      if (ORGANIZATION_FIELDS.has(field)) continue;
      expect(field).not.toMatch(/name$|path|url|link|key|content|file|org|user|token|hash/i);
    }
    expect(args.p_organization_id).toBe(ORG);
    const { p_organization_id: _organization, ...rest } = args;
    const text = JSON.stringify(rest);
    for (const never of [PATH, LINK, 'made-up-item', 'photo.png', ORG, SHARED_VALUE]) expect(text).not.toContain(never);
    expect(JSON.stringify(args)).not.toContain(PATH);
  });

  it('the organization is the job’s own, or none: never one from the object’s path', async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    await runStoredUploadScan(job({ organizationId: OTHER }));
    expect(written().p_organization_id).toBe(OTHER);
    vi.clearAllMocks();
    await runStoredUploadScan(job({ organizationId: null }));
    expect(written().p_organization_id).toBeNull();
    vi.clearAllMocks();
    // A record that never reached the scanner carries it too (the console counts organizations at their ceiling).
    limit.mockResolvedValueOnce({ allowed: false, count: 51, resetAt: 0 });
    await runStoredUploadScan(job());
    expect(written()).toMatchObject({ p_reason: 'organization_ceiling', p_organization_id: ORG });
  });

  it('found in record mode: recorded, and nothing else happens to the file', async () => {
    const j = job();
    ask.mockResolvedValueOnce({ verdict: 'found', signature: 'Eicar-Signature', engine: ENGINE, libraryDate: LIBRARY });
    await runStoredUploadScan(j);
    expect(written()).toMatchObject({ p_verdict: 'found' });
    // The only storage call is the link: no move, no removal, no copy.
    expect(Object.keys(j.store)).toEqual(['createSignedUrl']);
    expect(j.store.createSignedUrl).toHaveBeenCalledTimes(1);
  });
});

describe('trouble is reported in fixed words, never thrown, never naming the file', () => {
  it('a step that throws (with the link in its message): one report, no link, no path, no rethrow', async () => {
    ask.mockRejectedValueOnce(new Error(`connect failed for ${LINK}`));
    await expect(runStoredUploadScan(job())).resolves.toBeUndefined();
    expect(report).toHaveBeenCalledTimes(1);
    const [err, ctx] = report.mock.calls[0]!;
    expect((err as Error).message).toBe('upload scan: a scan step failed');
    expect(ctx).toEqual({ tag: 'upload-scan', level: 'warning', extra: { surface: 'item_photo', step: 'scan', error: 'Error' } });
    const text = JSON.stringify([String(err), (err as Error).stack ?? '', ctx]);
    for (const never of [PATH, LINK, 'photo.png', SHARED_VALUE]) expect(text).not.toContain(never);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('a record that is not written: reported once a while, with the database’s code only', async () => {
    db.abortSignal.mockImplementation(async () => ({ data: null, error: { code: '57014', message: `canceling statement near ${PATH}` } }));
    await runStoredUploadScan(job());
    await runStoredUploadScan(job());
    expect(report).toHaveBeenCalledTimes(1);
    const [err, ctx] = report.mock.calls[0]!;
    expect((err as Error).message).toBe('upload scan: a scan record was not written');
    expect(ctx).toEqual({ tag: 'upload-scan', level: 'warning', extra: { surface: 'item_photo', code: '57014' } });
  });

  it.each(['42883', 'PGRST202'])(
    'BEFORE 0488 (%s, the function missing): the upload never sees it, and it is reported once per process in fixed words',
    async (code) => {
      vi.useFakeTimers({ now: Date.parse('2026-11-30T10:00:00Z'), toFake: ['Date'] });
      db.abortSignal.mockImplementation(async () => ({
        data: null,
        error: { code, message: `Could not find the function public.record_upload_scan near ${PATH}` },
      }));
      await expect(runStoredUploadScan(job())).resolves.toBeUndefined();
      // Past the while that other trouble waits: still once per process.
      vi.setSystemTime(Date.parse('2026-11-30T11:00:00Z'));
      await expect(runStoredUploadScan(job({ surface: 'avatar' }))).resolves.toBeUndefined();
      expect(report).toHaveBeenCalledTimes(1);
      const [err, ctx] = report.mock.calls[0]!;
      expect((err as Error).message).toBe('upload scan: the scan record is not available yet');
      expect(ctx).toEqual({ tag: 'upload-scan', level: 'warning', extra: { surface: 'item_photo', code } });
      expect(JSON.stringify([String(err), ctx])).not.toContain(PATH);
    },
  );

  it('a row the database did not keep (false: refused, or the record’s daily bound): once per process, the surface only', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-30T10:00:00Z'), toFake: ['Date'] });
    db.abortSignal.mockImplementation(async () => ({ data: false, error: null }));
    await runStoredUploadScan(job());
    vi.setSystemTime(Date.parse('2026-11-30T12:00:00Z'));
    await runStoredUploadScan(job());
    expect(report).toHaveBeenCalledTimes(1);
    expect((report.mock.calls[0]![0] as Error).message).toBe('upload scan: a scan record was not kept');
    expect(report.mock.calls[0]![1]).toEqual({ tag: 'upload-scan', level: 'warning', extra: { surface: 'item_photo' } });
    // A row that was kept (true) reports nothing.
    vi.clearAllMocks();
    resetUploadScanReportsForTests();
    db.abortSignal.mockImplementation(async () => ({ data: true, error: null }));
    await runStoredUploadScan(job());
    expect(report).not.toHaveBeenCalled();
  });

  it('a writer that throws is caught too', async () => {
    db.abortSignal.mockImplementation(async () => {
      throw new Error(`socket hang up ${LINK}`);
    });
    await expect(runStoredUploadScan(job())).resolves.toBeUndefined();
    expect(report.mock.calls[0]![1]).toEqual({ tag: 'upload-scan', level: 'warning', extra: { surface: 'item_photo', step: 'record', error: 'Error' } });
  });
});
