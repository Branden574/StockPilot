import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The procedures list signs one poster per procedure through
 * ProcedureVideosService.signedUrls. On a cold cache every path is a storage
 * request; they now wait for a signing slot (at most 20 in flight) and a
 * failed sign is reported with a count instead of only logged per path.
 */

const { createSignedUrl, reportError } = vi.hoisted(() => ({
  createSignedUrl: vi.fn(),
  reportError: vi.fn(async (_err: unknown, _context: unknown) => {}),
}));
vi.mock('next/cache', () => ({ unstable_cache: vi.fn((fn: unknown) => fn) }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl }) } }),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

import type { ServiceContext } from './context';
import { ProcedureVideosService } from './procedure-videos';

const ctx = { organizationId: 'org-1' } as unknown as ServiceContext;

beforeEach(() => {
  createSignedUrl.mockReset();
  reportError.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('ProcedureVideosService.signedUrls', () => {
  it('keeps at most 20 signing requests in flight and reports the paths it could not sign', async () => {
    let inFlight = 0;
    let peak = 0;
    createSignedUrl.mockImplementation(async (path: string) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      return path.endsWith('0.jpg')
        ? { data: null, error: { message: 'Bad Gateway' } }
        : { data: { signedUrl: `https://signed/${path}` }, error: null };
    });
    const paths = Array.from({ length: 120 }, (_, i) => ({
      procedureId: `proc-${i}`,
      path: `org-1/proc-${i}/poster${i}.jpg`,
    }));

    const map = await new ProcedureVideosService(ctx).signedUrls(paths);

    expect(createSignedUrl).toHaveBeenCalledTimes(120);
    expect(peak).toBe(20);
    expect(map.size).toBe(108);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]![1]).toMatchObject({
      tag: 'procedure_videos.sign_failed',
      organizationId: 'org-1',
      extra: { requested: 120, failed: 12 },
    });
  });

  it('reports nothing when every path signs', async () => {
    createSignedUrl.mockImplementation(async (path: string) => ({
      data: { signedUrl: `https://signed/${path}` },
      error: null,
    }));
    const map = await new ProcedureVideosService(ctx).signedUrls([
      { procedureId: 'proc-1', path: 'org-1/proc-1/a.jpg' },
      { procedureId: 'proc-1', path: 'org-1/proc-1/b.jpg' },
    ]);
    expect(map.size).toBe(2);
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe('ProcedureVideosService signs only the member\'s own workspace paths', () => {
  const sign = async (path: string, procedureId = 'proc-1') => {
    createSignedUrl.mockImplementation(async (p: string) => ({
      data: { signedUrl: `https://signed/${p}` },
      error: null,
    }));
    const svc = new ProcedureVideosService(ctx);
    return { map: await svc.signedUrls([{ procedureId, path }]), svc };
  };

  it('signs a path of its own organization and procedure', async () => {
    const { map } = await sign('org-1/proc-1/clip.mp4');
    expect(map.get('org-1/proc-1/clip.mp4')).toBe('https://signed/org-1/proc-1/clip.mp4');
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    ['another organization', 'org-2/proc-1/clip.mp4', 'proc-1'],
    ['another procedure of the same organization', 'org-1/proc-9/clip.mp4', 'proc-1'],
    ['a path outside the procedure shape', 'org-1/proc-1/sub/clip.mp4', 'proc-1'],
    ['a path with a parent segment', 'org-1/proc-1/../../org-2/proc-1/clip.mp4', 'proc-1'],
  ])('does not sign a path from %s and reports the skip once', async (_label, path, procedureId) => {
    const { map } = await sign(path, procedureId);
    expect(createSignedUrl).not.toHaveBeenCalled();
    expect(map.size).toBe(0);
    expect(reportError).toHaveBeenCalledTimes(1);
    const context = reportError.mock.calls[0]![1] as { tag: string; organizationId: string; extra: object };
    expect(context.tag).toBe('procedure_videos.sign_skipped');
    expect(context.organizationId).toBe('org-1');
    expect(JSON.stringify(context)).not.toContain('org-2');
  });

  it('reports one skip for the whole call and still signs the paths that belong', async () => {
    createSignedUrl.mockImplementation(async (p: string) => ({
      data: { signedUrl: `https://signed/${p}` },
      error: null,
    }));
    const map = await new ProcedureVideosService(ctx).signedUrls([
      { procedureId: 'proc-1', path: 'org-1/proc-1/a.mp4' },
      { procedureId: 'proc-1', path: 'org-2/proc-1/b.mp4' },
      { procedureId: 'proc-2', path: 'org-3/proc-2/c.mp4' },
    ]);
    expect([...map.keys()]).toEqual(['org-1/proc-1/a.mp4']);
    expect(createSignedUrl).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]![1]).toMatchObject({ extra: { requested: 3, skipped: 2 } });
  });

  it('answers the single-path signer with nothing for a path that does not belong', async () => {
    const svc = new ProcedureVideosService(ctx);
    expect(await svc.signedUrlFor('proc-1', 'org-2/proc-1/clip.mp4')).toBeNull();
    expect(createSignedUrl).not.toHaveBeenCalled();
  });
});
