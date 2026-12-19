// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DOWNLOAD_STOPPED_COPY, downloadInventoryExport } from './download-export';

// A streamed CSV that errors after it began: the read of the body rejects,
// the dialog gets the sentence, and no file is saved.
function brokenStreamResponse(): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode('name,sku\n'));
    },
    pull(c) {
      c.error(new TypeError('network error'));
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/csv' } });
}

beforeEach(() => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('downloadInventoryExport - a stream that stops', () => {
  it('throws the stopped sentence, saves nothing and never reports done', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => brokenStreamResponse()));
    const stages: string[] = [];
    await expect(
      downloadInventoryExport({ format: 'csv', scope: 'all' }, { onStage: (s) => stages.push(s) }),
    ).rejects.toThrow(DOWNLOAD_STOPPED_COPY);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(stages).toEqual(['preparing', 'downloading']);
  });

  it('the sentence says what happened and what to do', () => {
    expect(DOWNLOAD_STOPPED_COPY).toBe(
      'The download stopped before the end, so no file was saved. Try again, or narrow the filters.',
    );
  });
});
