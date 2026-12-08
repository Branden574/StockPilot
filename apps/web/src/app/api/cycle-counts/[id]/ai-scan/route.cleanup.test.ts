import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { claudeGenerateJsonString } from '@/lib/ai/claude';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { checkUploadBytes } from '@/server/security/upload-checks';

import { POST } from './route';

/**
 * POST /api/cycle-counts/[id]/ai-scan: a scan that fails after its photo was
 * stored removes the photo, unless a scan row already names it. The
 * service, the model, storage and the upload check are stubbed.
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

describe('POST /api/cycle-counts/[id]/ai-scan cleans up a failed scan', () => {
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

  const uploadedPath = () => h.upload.mock.calls[0]![0] as string;

  it('a successful scan removes nothing', async () => {
    const { req, params } = scanRequest();
    const res = await POST(req, params);
    expect(res.status).toBe(200);
    expect(h.remove).not.toHaveBeenCalled();
  });

  it('a model failure removes the stored photo', async () => {
    vi.mocked(claudeGenerateJsonString).mockRejectedValue(new Error('vendor down'));
    const { req, params } = scanRequest();
    const res = await POST(req, params);
    expect(res.status).toBe(502);
    expect(h.remove).toHaveBeenCalledWith([uploadedPath()]);
  });

  it('a failed signing removes the stored photo', async () => {
    h.sign.mockResolvedValue({ data: null, error: { message: 'no' } });
    const { req, params } = scanRequest();
    await POST(req, params);
    expect(h.remove).toHaveBeenCalledWith([uploadedPath()]);
  });

  it('a refused scan row removes the stored photo when no row names it', async () => {
    h.insertAiScan.mockRejectedValue(new Error('closed'));
    const { req, params } = scanRequest();
    await POST(req, params);
    expect(h.remove).toHaveBeenCalledWith([uploadedPath()]);
  });

  it('keeps the photo when a scan row already names it, or the look cannot tell', async () => {
    h.insertAiScan.mockRejectedValue(new Error('answer lost'));
    h.existing.mockResolvedValue({ data: { id: 'scan-9' }, error: null });
    await POST(...Object.values(scanRequest()) as Parameters<typeof POST>);
    expect(h.remove).not.toHaveBeenCalled();
    h.existing.mockResolvedValue({ data: null, error: { message: 'down' } });
    await POST(...Object.values(scanRequest()) as Parameters<typeof POST>);
    expect(h.remove).not.toHaveBeenCalled();
  });

  it('reports a removal that failed, and still answers the original refusal', async () => {
    vi.mocked(claudeGenerateJsonString).mockRejectedValue(new Error('vendor down'));
    h.remove.mockResolvedValue({ error: { message: 'storage down' } });
    const { req, params } = scanRequest();
    const res = await POST(req, params);
    expect(res.status).toBe(502);
    expect(reportError).toHaveBeenCalledTimes(2);
  });
});
