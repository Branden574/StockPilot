import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { claudeGenerateJsonString } from '@/lib/ai/claude';
import { checkRateLimit } from '@/lib/rate-limit';
import { checkUploadBytes } from '@/server/security/upload-checks';

import { POST } from './route';

/**
 * POST /api/cycle-counts/[id]/ai-scan: a daily cap on shelf scans for the
 * whole organization (F8.4), 200 a day, checked only for a request that has
 * passed the count's own gate and carries a readable photo, and before the
 * photo is stored or a model is called. The service, the model, storage and
 * the upload check are stubbed.
 */

const h = vi.hoisted(() => ({
  env: { GEMINI_API_KEY: 'configured-in-test', GEMINI_MODEL: 'test-model' },
  getLineSet: vi.fn(),
  insertAiScan: vi.fn(),
  upload: vi.fn(),
  sign: vi.fn(),
  remove: vi.fn(),
  existing: vi.fn(),
}));

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: h.env }));
vi.mock('@/lib/ai/provider', () => ({ resolveAiProvider: () => 'claude' }));
vi.mock('@/lib/ai/claude', () => ({ claudeGenerateJsonString: vi.fn() }));
vi.mock('@/server/security/upload-checks', () => ({ checkUploadBytes: vi.fn() }));
vi.mock('@/server/security/upload-scan', () => ({ scanStoredUploadLater: vi.fn() }));
vi.mock('@/server/services/cycle-counts', () => ({
  CycleCountsService: class {
    getLineSetForAiScan = h.getLineSet;
    insertAiScan = h.insertAiScan;
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    storage: {
      from: () => ({ upload: h.upload, createSignedUrl: h.sign, remove: h.remove }),
    },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: h.existing }) }),
    }),
  }),
}));

const CC = '11111111-1111-4111-8111-111111111111';

function scanRequest() {
  const form = new FormData();
  form.append('image', new File(['photo'], 'scan.jpg', { type: 'image/jpeg' }));
  return {
    req: new Request(`https://test.local/api/cycle-counts/${CC}/ai-scan`, {
      method: 'POST',
      body: form,
    }) as unknown as Parameters<typeof POST>[0],
    params: { params: Promise.resolve({ id: CC }) },
  };
}

const SENTENCE =
  "Your organization has reached today's limit for AI shelf scans. Count by hand or try again tomorrow.";

describe('POST /api/cycle-counts/[id]/ai-scan organization daily cap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(withApiContext).mockResolvedValue({
      organizationId: 'org-1',
      userId: 'u-1',
      role: 'staff',
    } as never);
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, resetAt: 0 });
    vi.mocked(checkUploadBytes).mockResolvedValue({ ok: true, mime: 'image/jpeg' } as never);
    h.getLineSet.mockResolvedValue([{ id: 'l1', sku: 'A', title: 'A', expected: 1 }]);
    h.upload.mockResolvedValue({ error: null });
    h.sign.mockResolvedValue({ data: { signedUrl: 'https://signed.test/p' }, error: null });
    h.remove.mockResolvedValue({ error: null });
    h.existing.mockResolvedValue({ data: null, error: null });
    vi.mocked(claudeGenerateJsonString).mockResolvedValue('{"results":[]}');
    h.insertAiScan.mockResolvedValue({ id: 'scan-1' });
  });

  it('counts each scan against 200 a day for the organization', async () => {
    const { req, params } = scanRequest();
    const res = await POST(req, params);
    expect(res.status).toBe(200);
    expect(checkRateLimit).toHaveBeenCalledWith('ai-shelf-scan-org:org-1', 200, 24 * 60 * 60 * 1000, 'closed');
  });

  it('past the cap: 429 in plain words, and no photo is stored and no model is called', async () => {
    vi.mocked(checkRateLimit).mockImplementation(async (key: string) =>
      key.startsWith('ai-shelf-scan-org:')
        ? { allowed: false, count: 201, resetAt: 1_800_000_000_000 }
        : { allowed: true, count: 1, resetAt: 0 },
    );
    const { req, params } = scanRequest();
    const res = await POST(req, params);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: 'rate_limited_org',
      message: SENTENCE,
      retryAt: 1_800_000_000_000,
    });
    expect(h.upload).not.toHaveBeenCalled();
    expect(claudeGenerateJsonString).not.toHaveBeenCalled();
    expect(h.insertAiScan).not.toHaveBeenCalled();
  });

  it('a limiter that cannot count: 503 feature_unavailable, no limit sentence, nothing stored or sent', async () => {
    vi.mocked(checkRateLimit).mockImplementation(async (key: string) =>
      key.startsWith('ai-shelf-scan-org:')
        ? { allowed: false, count: 200, resetAt: 1_800_000_000_000, failed: true }
        : { allowed: true, count: 1, resetAt: 0 },
    );
    const { req, params } = scanRequest();
    const res = await POST(req, params);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'feature_unavailable' });
    expect(h.upload).not.toHaveBeenCalled();
    expect(claudeGenerateJsonString).not.toHaveBeenCalled();
    expect(h.insertAiScan).not.toHaveBeenCalled();
  });

  it('a request the count refuses does not use the cap', async () => {
    h.getLineSet.mockRejectedValue(new Error('refused'));
    const { req, params } = scanRequest();
    await POST(req, params);
    const keys = vi.mocked(checkRateLimit).mock.calls.map((c) => c[0]);
    expect(keys).not.toContain('ai-shelf-scan-org:org-1');
  });

  it('a photo that fails the upload check does not use the cap', async () => {
    vi.mocked(checkUploadBytes).mockResolvedValue({ ok: false, message: 'No.' } as never);
    const { req, params } = scanRequest();
    const res = await POST(req, params);
    expect(res.status).toBe(422);
    const keys = vi.mocked(checkRateLimit).mock.calls.map((c) => c[0]);
    expect(keys).not.toContain('ai-shelf-scan-org:org-1');
  });
});
