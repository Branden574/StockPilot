import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

vi.mock('@react-pdf/renderer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@react-pdf/renderer')>()),
  renderToBuffer: vi.fn(),
}));

import * as shared from '../../../../cycle-counts/[id]/pdf/route';
import * as v1 from './route';

describe('GET /api/v1/cycle-counts/[id]/pdf (F14: the phone prints the count sheet)', () => {
  it('is the same handler as /api/cycle-counts/[id]/pdf (same gate, limit, read and audit)', () => {
    expect(v1.GET).toBe(shared.GET);
  });

  it('declares its own runtime and dynamic config inline (a re-export does not carry them)', () => {
    expect(v1.runtime).toBe('nodejs');
    expect(v1.dynamic).toBe('force-dynamic');
    const src = readFileSync(path.join(__dirname, 'route.tsx'), 'utf8');
    expect(src).toMatch(/^export const runtime = 'nodejs';$/m);
    expect(src).toMatch(/^export const dynamic = 'force-dynamic';$/m);
  });

  it('exports nothing but GET and the segment config', () => {
    expect(Object.keys(v1).sort()).toEqual(['GET', 'dynamic', 'runtime']);
  });

  it('gets the same function settings as the web path (vercel.json)', () => {
    const cfg = JSON.parse(readFileSync(path.join(__dirname, '../../../../../../../vercel.json'), 'utf8')) as {
      functions: Record<string, { memory?: number; maxDuration?: number }>;
    };
    const web = cfg.functions['src/app/api/cycle-counts/**/route.tsx'];
    expect(web).toBeDefined();
    expect(cfg.functions['src/app/api/v1/cycle-counts/**/route.tsx']).toEqual(web);
  });
});
