import { describe, expect, it, vi } from 'vitest';

import { CHARTER_NOT_YOURS_COPY } from '@stockpilot/core';

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));

import { ForbiddenError, WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE } from '@/lib/auth/warehouse';

import { actionErrorResult } from './action-error-result';
import { serviceErrorResponse } from './service-error-response';
import { ServiceError } from '../services/context';

/**
 * The answers a refused charter save takes on the web's action result and the
 * phone's route: the sentence as a plain refusal, and, when the member's own
 * assignments could not be read before any write, the retryable try-again
 * (the answer an unreadable warehouse access gets on the same paths).
 */
describe('a refused item save, as the web action and the phone route answer it', () => {
  it('the charter sentence is a plain refusal on both', async () => {
    const e = new ServiceError('forbidden', CHARTER_NOT_YOURS_COPY, { reason: 'charter_not_yours' });
    const res = serviceErrorResponse(e, 'api.v1.items.create');
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'forbidden', message: CHARTER_NOT_YOURS_COPY });
    expect(actionErrorResult(e, 'items.create')).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: CHARTER_NOT_YOURS_COPY },
    });
  });

  it('an unreadable check is the retryable answer on both', async () => {
    const e = new ForbiddenError(WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE, { accessUnreadable: true });
    const res = serviceErrorResponse(e, 'api.v1.items.create');
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(await res.json()).toMatchObject({ error: 'check_failed' });
    expect(actionErrorResult(e, 'items.update')).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { retryable: true } },
    });
  });

  it('an unreadable check on a path that has already written stays a final refusal', async () => {
    const e = new ForbiddenError(WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE);
    const res = serviceErrorResponse(e, 'api.v1.items.create');
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'forbidden', message: WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE });
  });
});
