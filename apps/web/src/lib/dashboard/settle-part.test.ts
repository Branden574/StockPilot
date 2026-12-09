import { describe, expect, it, vi } from 'vitest';

const reportError = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

import { ForbiddenError } from '@/lib/auth/warehouse';
import { OrganizationRowUnavailableError } from '@/lib/auth/organization-row-unavailable';
import { ModulesUnavailableError } from '@/lib/modules/module-state';
import { SessionEndedError } from '@/lib/auth/session-ended';
import { ServiceError } from '@/server/services/context';

import { settlePart } from './settle-part';

describe('settlePart', () => {
  it('returns what the read returned and marks nothing', async () => {
    const failed = new Set<never>();
    expect(await settlePart(failed as never, 'summary', Promise.resolve(7), 0)).toBe(7);
    expect(failed.size).toBe(0);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a failed read gives the stand-in, marks the part and reports it as a warning', async () => {
    const failed = new Set<string>();
    const err = new Error('fetch failed');
    const out = await settlePart(failed as never, 'metrics', Promise.reject(err), { zero: true });
    expect(out).toEqual({ zero: true });
    expect([...failed]).toEqual(['metrics']);
    expect(reportError).toHaveBeenCalledWith(
      err,
      expect.objectContaining({ tag: 'dashboard.overview_part', level: 'warning' }),
    );
  });

  it('an internal service error counts as a failed part', async () => {
    const failed = new Set<string>();
    await settlePart(failed as never, 'history', Promise.reject(new ServiceError('internal_error', 'x')), 0);
    expect([...failed]).toEqual(['history']);
  });

  it.each([
    ['a refusal', () => new ForbiddenError('No.')],
    ['a service refusal', () => new ServiceError('forbidden', 'No.')],
    ['an access check that could not be read', () => new ModulesUnavailableError()],
    ['an organization row that could not be read', () => new OrganizationRowUnavailableError()],
    ['an ended session', () => new SessionEndedError()],
  ])('%s is not a failed part: it still reaches the page', async (_n, make) => {
    const failed = new Set<string>();
    const e = make();
    await expect(settlePart(failed as never, 'summary', Promise.reject(e), 0)).rejects.toBe(e);
    expect(failed.size).toBe(0);
  });
});
