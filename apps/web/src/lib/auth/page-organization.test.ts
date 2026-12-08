// First: Next's request storages are real AsyncLocalStorages only when this
// loads before anything from next/* (src/test/next-als.ts).
import '@/test/next-als';

import { AsyncLocalStorage } from 'node:async_hooks';

import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external';
import { describe, expect, it } from 'vitest';

import {
  PAGE_ORGANIZATION_CHANGED_COPY,
  PAGE_ORGANIZATION_CHANGED_REASON,
  PAGE_ORGANIZATION_HEADER,
  pageOrganizationDiffers,
  pageOrganizationNamed,
} from '@/lib/page-organization/header';
import {
  pageOrganizationChangedError,
  ServiceError,
  serviceErrorStatus,
} from '@/server/services/context';
import { SETUP_NOTHING_SAVED_COPY } from '@/server/services/lib/organization-setup-gate';

import { ORDER_ORGANIZATION_CHANGED_COPY, orderRefusalCopy } from '@stockpilot/core';

import { assertPageOrganization } from './page-organization';

/**
 * A request from a page drawn for another organization is refused, in one
 * place, before anything else runs. Made-up organizations throughout.
 */

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
/** An organization the caller has no membership in. */
const ORG_ELSEWHERE = '99999999-9999-4999-8999-999999999999';

function requestNaming(value?: string): Headers {
  return new Headers(value === undefined ? {} : { [PAGE_ORGANIZATION_HEADER]: value });
}

/** True for the one refusal: a `conflict` ServiceError whose reason is organization_changed. */
function isPageOrganizationChanged(e: unknown): e is ServiceError {
  return (
    e instanceof ServiceError &&
    e.code === 'conflict' &&
    e.details?.reason === 'organization_changed'
  );
}

/** True when `fn` threw the one refusal; false when it threw nothing. Anything else is thrown on. */
function refusalOf(fn: () => void): boolean {
  try {
    fn();
    return false;
  } catch (e) {
    if (!isPageOrganizationChanged(e)) throw e;
    return true;
  }
}

/** Run `fn` as Next runs code in one phase of a request. */
function inPhase<T>(phase: 'action' | 'render' | 'after', fn: () => T): T {
  const store = { type: 'request', phase } as unknown as Parameters<
    typeof workUnitAsyncStorage.run
  >[0];
  return workUnitAsyncStorage.run(store, fn);
}

describe('pageOrganizationNamed / pageOrganizationDiffers: the comparison', () => {
  it('no header, or an empty one, names no organization and is never a difference', () => {
    for (const absent of [null, undefined, '', '   ']) {
      expect(pageOrganizationNamed(absent)).toBeNull();
      expect(pageOrganizationDiffers(absent, ORG_A)).toBe(false);
    }
  });

  it('the resolved organization is not a difference, whatever its case or padding', () => {
    expect(pageOrganizationDiffers(ORG_A, ORG_A)).toBe(false);
    expect(pageOrganizationDiffers(` ${ORG_A.toUpperCase()} `, ORG_A)).toBe(false);
  });

  it.each([
    ['another organization of the caller', ORG_B],
    ['an organization the caller does not belong to', ORG_ELSEWHERE],
    ['a value that is not an id', 'not-an-id'],
    ['two values', `${ORG_A}, ${ORG_B}`],
    ['the resolved id with something after it', `${ORG_A}x`],
  ])('%s is a difference', (_label, value) => {
    expect(pageOrganizationDiffers(value, ORG_A)).toBe(true);
  });
});

describe('assertPageOrganization: the one refusal for pages and their actions', () => {
  it('the storages are the real ones in this file', () => {
    expect(workUnitAsyncStorage).toBeInstanceOf(AsyncLocalStorage);
  });

  it('match: the request goes on', () => {
    expect(() =>
      inPhase('action', () => assertPageOrganization(requestNaming(ORG_A), ORG_A)),
    ).not.toThrow();
  });

  it('absent: the request goes on exactly as before, in every phase and outside a request', () => {
    expect(() => assertPageOrganization(requestNaming(), ORG_A)).not.toThrow();
    for (const phase of ['action', 'render', 'after'] as const) {
      expect(() =>
        inPhase(phase, () => assertPageOrganization(requestNaming(), ORG_A)),
      ).not.toThrow();
    }
  });

  it.each([
    ['another organization of the caller', ORG_B],
    ['an organization the caller does not belong to', ORG_ELSEWHERE],
    ['a malformed header', '%%%'],
  ])('mismatch (%s): refused with the one typed error', (_label, value) => {
    let thrown: unknown;
    try {
      inPhase('action', () => assertPageOrganization(requestNaming(value), ORG_A));
    } catch (e) {
      thrown = e;
    }
    expect(isPageOrganizationChanged(thrown)).toBe(true);
    // A ServiceError, so every catch that answers a refusal the app wrote
    // answers this one: its code, its words, its details.
    expect(thrown).toBeInstanceOf(ServiceError);
    const refusal = thrown as ServiceError;
    expect(refusal.code).toBe('conflict');
    expect(serviceErrorStatus(refusal.code)).toBe(409);
    expect(refusal.message).toBe(PAGE_ORGANIZATION_CHANGED_COPY);
    expect(refusal.details).toEqual({ reason: PAGE_ORGANIZATION_CHANGED_REASON });
  });

  it('the refusal names no organization: not the one sent, not the one resolved', () => {
    try {
      inPhase('action', () => assertPageOrganization(requestNaming(ORG_ELSEWHERE), ORG_A));
      expect.unreachable();
    } catch (e) {
      const text = JSON.stringify([
        (e as ServiceError).message,
        (e as ServiceError).details,
        (e as ServiceError).internalDetail ?? null,
      ]);
      expect(text).not.toContain(ORG_A);
      expect(text).not.toContain(ORG_ELSEWHERE);
    }
  });

  it('a mismatch is refused when the phase is not known (no request storage): never skipped', () => {
    expect(refusalOf(() => assertPageOrganization(requestNaming(ORG_B), ORG_A))).toBe(true);
  });

  it('a mismatch is refused in work that runs after the answer', () => {
    expect(
      refusalOf(() => inPhase('after', () => assertPageOrganization(requestNaming(ORG_B), ORG_A))),
    ).toBe(true);
  });

  it('a page being drawn is never refused: the switch itself re-draws the page for the new organization in the same request', () => {
    expect(() =>
      inPhase('render', () => assertPageOrganization(requestNaming(ORG_A), ORG_B)),
    ).not.toThrow();
  });
});

describe('isPageOrganizationChanged', () => {
  it('is true for the refusal and for nothing else', () => {
    expect(isPageOrganizationChanged(pageOrganizationChangedError())).toBe(true);
    expect(isPageOrganizationChanged(new ServiceError('conflict', 'Made-up conflict.'))).toBe(
      false,
    );
    expect(
      isPageOrganizationChanged(
        new ServiceError('forbidden', 'x', { reason: 'organization_changed' }),
      ),
    ).toBe(false);
    expect(isPageOrganizationChanged(new Error('organization_changed'))).toBe(false);
    expect(isPageOrganizationChanged(null)).toBe(false);
  });
});

describe('what the person reads', () => {
  it('is the one sentence for this refusal, character for character', () => {
    expect(PAGE_ORGANIZATION_CHANGED_COPY).toBe(
      'You switched to another organization in another tab or window, so nothing was changed. Switch back, or reload the page.',
    );
    expect(pageOrganizationChangedError().message).toBe(PAGE_ORGANIZATION_CHANGED_COPY);
  });

  it('the organization setup sentence stays its own', () => {
    // The setup services keep answering theirs for a save that changed no row.
    expect(SETUP_NOTHING_SAVED_COPY).toBe('Nothing was saved. Reload the page and try again.');
    expect(PAGE_ORGANIZATION_CHANGED_COPY).not.toBe(SETUP_NOTHING_SAVED_COPY);
  });

  it('the order screens read the reason and keep their own sentence for it', () => {
    expect(pageOrganizationChangedError().details?.reason).toBe('organization_changed');
    expect(orderRefusalCopy('organization_changed', null, { surface: 'web' } as never)).toBe(
      ORDER_ORGANIZATION_CHANGED_COPY,
    );
  });
});
