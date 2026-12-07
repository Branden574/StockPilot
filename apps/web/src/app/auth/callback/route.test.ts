import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';

const exchangeCodeForSession = vi.fn(async () => ({ error: null }));
const createClient = vi.fn(async (_options?: unknown) => ({ auth: { exchangeCodeForSession } }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: (options?: unknown) => createClient(options),
}));

import { GET } from './route';

describe('GET /auth/callback', () => {
  it('opens the session with the browser agent, so Active sessions can name it', async () => {
    const res = await GET(
      new NextRequest('https://app.example.test/auth/callback?code=abc&next=/dashboard', {
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Firefox/145.0' },
      }),
    );
    expect(createClient).toHaveBeenCalledWith({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/145.0',
    });
    expect(exchangeCodeForSession).toHaveBeenCalledWith('abc');
    expect(res.headers.get('location')).toBe('https://app.example.test/dashboard');
  });
});
