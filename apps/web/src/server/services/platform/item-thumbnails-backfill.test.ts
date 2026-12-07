import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const adminHolder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn(() => adminHolder.client) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));

const audit = vi.hoisted(() => ({
  recordPlatformAudit: vi.fn(async (_input: unknown): Promise<boolean> => true),
}));
vi.mock('@/server/services/platform/audit', () => audit);

import {
  countMissingThumbnails,
  readMissingThumbnailCounts,
  readThumbnailCandidates,
  runPlatformThumbnailBatch,
  THUMBNAIL_BATCH_MAX,
} from './item-thumbnails-backfill';

/**
 * The platform console's "Make missing thumbnails" (docket B31): the shared
 * thumbnail backfill, scoped to one organization when asked, recorded in the
 * platform audit trail BEFORE it reads a photo, and writing nothing on a dry
 * run. The fake is an in-memory item_images table and item-images bucket with
 * the calls the module makes.
 */

const ORG_DEMO = '0a000000-0000-4000-8000-0000000000d1';
const ORG_OTHER = '0a000000-0000-4000-8000-0000000000e2';
const ACTOR = '0d000000-0000-4000-8000-000000000001';
const ITEM_1 = '0b000000-0000-4000-8000-000000000001';
const ITEM_2 = '0b000000-0000-4000-8000-000000000002';
const ITEM_3 = '0b000000-0000-4000-8000-000000000003';
const ROW_1 = '0c000000-0000-4000-8000-000000000001';
const ROW_2 = '0c000000-0000-4000-8000-000000000002';
const ROW_3 = '0c000000-0000-4000-8000-000000000003';
const MASTER_1 = `${ORG_DEMO}/items/${ITEM_1}/a1b2c3d4e5f6.jpg`;
const MASTER_2 = `${ORG_DEMO}/items/${ITEM_2}/b1b2c3d4e5f6.jpg`;
const MASTER_3 = `${ORG_OTHER}/items/${ITEM_3}/c1b2c3d4e5f6.jpg`;

type Row = {
  id: string;
  organization_id: string;
  storage_path: string | null;
  thumb_path: string | null;
};

interface World {
  rows: Row[];
  objects: Map<string, Uint8Array>;
  uploads: string[];
  updates: string[];
  /** Every step in order, so "recorded before anything ran" can be read. */
  steps: string[];
  /** The filters each item_images read was asked for. */
  reads: Array<Record<string, unknown>>;
}

function fakeAdmin(world: World) {
  function rowsQuery() {
    const filters: Array<(r: Row) => boolean> = [];
    const asked: Record<string, unknown> = {};
    let limitN: number | null = null;
    let head = false;
    const q = {
      select(_cols: string, opts?: { count?: string; head?: boolean }) {
        head = !!opts?.head;
        return q;
      },
      eq(col: keyof Row, val: string) {
        asked[`eq:${col}`] = val;
        filters.push((r) => r[col] === val);
        return q;
      },
      gt(col: keyof Row, val: string) {
        asked[`gt:${col}`] = val;
        filters.push((r) => (r[col] as string) > val);
        return q;
      },
      in(col: keyof Row, vals: string[]) {
        filters.push((r) => vals.includes(r[col] as string));
        return q;
      },
      is(col: keyof Row, val: null) {
        asked[`is:${col}`] = val;
        filters.push((r) => r[col] === val);
        return q;
      },
      not(col: keyof Row, _op: string, val: null) {
        filters.push((r) => r[col] !== val);
        return q;
      },
      order() {
        return q;
      },
      limit(n: number) {
        asked.limit = n;
        limitN = n;
        return q;
      },
      then<A>(ok: (v: { data: unknown; error: null; count: number | null }) => A) {
        world.reads.push(asked);
        world.steps.push(head ? 'count' : 'candidates');
        let out = [...world.rows]
          .sort((a, b) => a.id.localeCompare(b.id))
          .filter((r) => filters.every((f) => f(r)));
        if (limitN !== null) out = out.slice(0, limitN);
        return Promise.resolve(
          head
            ? { data: null, error: null, count: out.length }
            : {
                data: out.map((r) => ({
                  id: r.id,
                  storage_path: r.storage_path,
                  thumb_path: r.thumb_path,
                })),
                error: null,
                count: null,
              },
        ).then(ok);
      },
    };
    return q;
  }

  function updateQuery(patch: { thumb_path: string }) {
    let id = '';
    const q = {
      eq(_c: string, v: string) {
        id = v;
        return q;
      },
      is() {
        return q;
      },
      select() {
        return q;
      },
      async maybeSingle() {
        const row = world.rows.find((r) => r.id === id);
        if (!row || row.thumb_path !== null) return { data: null, error: null };
        row.thumb_path = patch.thumb_path;
        world.updates.push(id);
        world.steps.push(`update:${id}`);
        return { data: { id }, error: null };
      },
    };
    return q;
  }

  return {
    from(table: string) {
      expect(table).toBe('item_images');
      return {
        select: (cols: string, opts?: { count?: string; head?: boolean }) =>
          rowsQuery().select(cols, opts),
        update: (patch: { thumb_path: string }) => updateQuery(patch),
      };
    },
    storage: {
      from(bucket: string) {
        expect(bucket).toBe('item-images');
        return {
          async exists(path: string) {
            world.steps.push(`exists:${path}`);
            return world.objects.has(path)
              ? { data: true, error: null }
              : { data: false, error: { message: 'Object not found', status: 400 } };
          },
          async download(path: string) {
            world.steps.push(`download:${path}`);
            const o = world.objects.get(path);
            if (!o) return { data: null, error: { message: 'Object not found' } };
            return { data: { arrayBuffer: async () => o.slice().buffer }, error: null };
          },
          async upload(path: string, bytes: Uint8Array, opts: { upsert?: boolean }) {
            world.uploads.push(path);
            world.steps.push(`upload:${path}`);
            if (world.objects.has(path) && !opts.upsert) {
              return { data: null, error: { message: 'The resource already exists' } };
            }
            world.objects.set(path, new Uint8Array(bytes));
            return { data: { path }, error: null };
          },
        };
      },
    },
  };
}

async function jpeg(): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({
      create: { width: 640, height: 480, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .jpeg()
      .toBuffer(),
  );
}

let world: World;

beforeEach(async () => {
  audit.recordPlatformAudit.mockReset();
  audit.recordPlatformAudit.mockImplementation(async () => {
    world.steps.push('audit');
    return true;
  });
  const photo = await jpeg();
  world = {
    rows: [
      { id: ROW_1, organization_id: ORG_DEMO, storage_path: MASTER_1, thumb_path: null },
      { id: ROW_2, organization_id: ORG_DEMO, storage_path: MASTER_2, thumb_path: null },
      { id: ROW_3, organization_id: ORG_OTHER, storage_path: MASTER_3, thumb_path: null },
    ],
    objects: new Map([
      [MASTER_1, photo],
      [MASTER_2, photo],
      [MASTER_3, photo],
    ]),
    uploads: [],
    updates: [],
    steps: [],
    reads: [],
  };
  adminHolder.client = fakeAdmin(world);
});

const actor = { actorUserId: ACTOR, actorEmail: 'owner@example.com' };

describe('the candidate read', () => {
  it('without an organization: every organization, first by id', async () => {
    const res = await readThumbnailCandidates(adminHolder.client as never, { limit: 60 });
    expect(res).toEqual({
      ok: true,
      rows: [
        { id: ROW_1, storage_path: MASTER_1, thumb_path: null },
        { id: ROW_2, storage_path: MASTER_2, thumb_path: null },
        { id: ROW_3, storage_path: MASTER_3, thumb_path: null },
      ],
    });
    expect(world.reads[0]).not.toHaveProperty('eq:organization_id');
  });

  it('with an organization: that organization only, filtered in the query', async () => {
    const res = await readThumbnailCandidates(adminHolder.client as never, {
      limit: 60,
      organizationId: ORG_OTHER,
    });
    expect(res.ok && res.rows.map((r) => r.id)).toEqual([ROW_3]);
    expect(world.reads[0]).toMatchObject({
      'eq:organization_id': ORG_OTHER,
      'is:thumb_path': null,
    });
  });

  it('after a row id: only the rows after it', async () => {
    const res = await readThumbnailCandidates(adminHolder.client as never, {
      limit: 60,
      afterId: ROW_1,
    });
    expect(res.ok && res.rows.map((r) => r.id)).toEqual([ROW_2, ROW_3]);
  });

  it('never more than 60 rows a call, whatever it is asked for', async () => {
    expect(THUMBNAIL_BATCH_MAX).toBe(60);
    await readThumbnailCandidates(adminHolder.client as never, { limit: 500 });
    expect(world.reads[0]!.limit).toBe(60);
  });
});

describe('the counts', () => {
  it('counts photos with no thumbnail, everywhere or in one organization', async () => {
    expect(await countMissingThumbnails(adminHolder.client as never)).toBe(3);
    expect(await countMissingThumbnails(adminHolder.client as never, ORG_DEMO)).toBe(2);
    expect(await readMissingThumbnailCounts(ORG_OTHER)).toEqual({ all: 3, organization: 1 });
    expect(await readMissingThumbnailCounts(null)).toEqual({ all: 3, organization: null });
  });
});

describe('runPlatformThumbnailBatch', () => {
  it('a dry run reports what it would do and writes nothing', async () => {
    const res = await runPlatformThumbnailBatch({
      ...actor,
      organizationId: null,
      dryRun: true,
      limit: 60,
      afterId: null,
    });
    expect(res).toMatchObject({
      ok: true,
      dryRun: true,
      processed: 3,
      counts: { created: 0, linked: 0, wouldCreate: 3, wouldLink: 0, skipped: 0, failed: 0 },
      remaining: 3,
      remainingAll: 3,
      lastId: ROW_3,
    });
    expect(world.uploads).toEqual([]);
    expect(world.updates).toEqual([]);
    expect(world.rows.every((r) => r.thumb_path === null)).toBe(true);
  });

  it('with an organization: only its photos get thumbnails, and the other organization is untouched', async () => {
    const res = await runPlatformThumbnailBatch({
      ...actor,
      organizationId: ORG_DEMO,
      dryRun: false,
      limit: 60,
      afterId: null,
    });
    expect(res).toMatchObject({
      ok: true,
      dryRun: false,
      processed: 2,
      counts: { created: 2, linked: 0, wouldCreate: 0, wouldLink: 0, skipped: 0, failed: 0 },
      remaining: 0,
      remainingAll: 1,
    });
    expect(world.updates.sort()).toEqual([ROW_1, ROW_2]);
    expect(world.rows.find((r) => r.id === ROW_3)!.thumb_path).toBeNull();
    expect(world.uploads.some((p) => p.startsWith(ORG_OTHER))).toBe(false);
  });

  it('writes one platform audit row per call, before any photo is read, with no photo bytes or paths', async () => {
    await runPlatformThumbnailBatch({
      ...actor,
      organizationId: ORG_DEMO,
      dryRun: true,
      limit: 40,
      afterId: null,
    });
    expect(audit.recordPlatformAudit).toHaveBeenCalledTimes(1);
    const input = audit.recordPlatformAudit.mock.calls[0]![0] as Record<string, unknown>;
    expect(input).toMatchObject({
      actorUserId: ACTOR,
      actorEmail: 'owner@example.com',
      action: 'item_thumbnails_made',
      targetOrganizationId: ORG_DEMO,
      detail: {
        dryRun: true,
        organizationId: ORG_DEMO,
        limit: 40,
        afterId: null,
        rowCount: 2,
        rowIds: [ROW_1, ROW_2],
      },
    });
    const detailText = JSON.stringify(input.detail);
    expect(detailText).not.toContain('/items/');
    expect(detailText).not.toContain('.jpg');
    const firstStorage = world.steps.findIndex((s) => /^(exists|download|upload):/.test(s));
    expect(world.steps.indexOf('audit')).toBeGreaterThanOrEqual(0);
    expect(world.steps.indexOf('audit')).toBeLessThan(firstStorage);
  });

  it('a record the audit trail refuses stops the run: no photo read, nothing written', async () => {
    audit.recordPlatformAudit.mockImplementation(async (input: unknown) => {
      (input as { onOutcome?: (o: string) => void }).onOutcome?.('refused');
      return false;
    });
    const res = await runPlatformThumbnailBatch({
      ...actor,
      organizationId: null,
      dryRun: false,
      limit: 60,
      afterId: null,
    });
    expect(res).toEqual({ ok: false, code: 'record_refused' });
    expect(world.steps.filter((s) => /^(exists|download|upload|update):/.test(s))).toEqual([]);
  });

  it('a record that got no answer stops the run too, and says so', async () => {
    audit.recordPlatformAudit.mockImplementation(async (input: unknown) => {
      (input as { onOutcome?: (o: string) => void }).onOutcome?.('no_answer');
      return false;
    });
    const res = await runPlatformThumbnailBatch({
      ...actor,
      organizationId: null,
      dryRun: false,
      limit: 60,
      afterId: null,
    });
    expect(res).toEqual({ ok: false, code: 'record_no_answer' });
    expect(world.uploads).toEqual([]);
    expect(world.updates).toEqual([]);
  });

  it('nothing left: still recorded, and says there was nothing to do', async () => {
    for (const r of world.rows) r.thumb_path = 'x';
    const res = await runPlatformThumbnailBatch({
      ...actor,
      organizationId: null,
      dryRun: false,
      limit: 60,
      afterId: null,
    });
    expect(res).toMatchObject({ ok: true, processed: 0, remaining: 0, lastId: null });
    expect(audit.recordPlatformAudit).toHaveBeenCalledTimes(1);
  });
});
