import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

import { ServiceError } from '@/server/services/context';

import { exceptionsErrorResponse } from './error-response';

const CTX = { organizationId: '00000000-0000-4000-8000-000000000001' };

describe('exceptionsErrorResponse details', () => {
  it('never sends details for an internal_error', async () => {
    const res = exceptionsErrorResponse(
      new ServiceError('internal_error', 'Something went wrong.', { reason: 'raw database text' }),
      'test',
      CTX,
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('internal_error');
    expect(body).not.toHaveProperty('details');
    expect(JSON.stringify(body)).not.toContain('raw database text');
  });

  it('sends the reason of a refusal that is not an internal_error', async () => {
    const res = exceptionsErrorResponse(
      new ServiceError('conflict', 'Resolved.', { reason: 'occurrence_resolved' }),
      'test',
      CTX,
    );
    expect(await res.json()).toEqual({
      error: 'conflict',
      message: 'Resolved.',
      details: { reason: 'occurrence_resolved' },
    });
  });
});
