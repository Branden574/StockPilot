import { describe, expect, it, vi } from 'vitest';

const reportError = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { SessionEndedError } from '@/lib/auth/session-ended';
import { ModulesUnavailableError } from '@/lib/modules/module-state';
import { ServiceError } from '@/server/services/context';

import { readInPage } from './in-page-read';

describe('readInPage', () => {
  it('hands back what the read returned', async () => {
    expect(await readInPage('t.ok', Promise.resolve(7))).toEqual({ ok: true, value: 7 });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a failed read is an answer, not a throw, and is reported as a warning', async () => {
    const err = new Error('fetch failed');
    expect(await readInPage('t.list', Promise.reject(err))).toEqual({ ok: false });
    expect(reportError).toHaveBeenCalledWith(
      err,
      expect.objectContaining({ tag: 't.list', level: 'warning' }),
    );
  });

  it('an internal service error and an unreadable module state are failed reads too', async () => {
    expect(
      await readInPage('t.a', Promise.reject(new ServiceError('internal_error', 'x'))),
    ).toEqual({ ok: false });
    expect(await readInPage('t.b', Promise.reject(new ModulesUnavailableError()))).toEqual({
      ok: false,
    });
  });

  it.each([
    ['the shell read that fails closed (#229)', () => new AccountStatusUnavailableError()],
    ['a refusal', () => new ForbiddenError('No.')],
    ['a service refusal', () => new ServiceError('forbidden', 'No.')],
    ['an ended session', () => new SessionEndedError()],
  ])('%s still reaches the page', async (_n, make) => {
    const e = make();
    await expect(readInPage('t.x', Promise.reject(e))).rejects.toBe(e);
  });
});
