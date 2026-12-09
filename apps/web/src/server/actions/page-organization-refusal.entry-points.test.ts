import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * THE ACTIONS THAT ASK FOR THEIR CONTEXT OUTSIDE A try.
 *
 * A request from a page drawn for another organization is refused where the
 * context is resolved (lib/auth/page-organization.ts). Most actions ask for
 * the context inside a try, and their catch answers the refusal's own
 * sentence. These asked outside one, so the call itself rejected and the
 * page showed its "couldn't confirm" or "check your connection" sentence:
 * the customers actions (all ten, through one gate), the two digest actions,
 * the two embeddings actions and the in-app support ticket.
 *
 * Now each answers this ONE refusal in its own result shape, with the
 * refusal's sentence, and everything else that can be thrown at that point
 * still leaves the action exactly as it did (the last test of each block).
 * Made-up names throughout.
 */

const contexts = vi.hoisted(() => ({
  withContext: vi.fn(),
  requireOrgContext: vi.fn(),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ get: () => undefined, getAll: () => [], set: () => {} })),
}));
vi.mock('@/lib/env', () => ({
  env: { NEXT_PUBLIC_APP_URL: 'https://app.example.test' },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => {
    throw new Error('no database call is expected once the context is refused');
  }),
}));
vi.mock('@/lib/email/resend', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/ai/embeddings', () => ({ embedItemsBatch: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/server/services/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/context')>()),
  withContext: contexts.withContext,
}));
vi.mock('@/lib/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/session')>()),
  requireOrgContext: contexts.requireOrgContext,
}));

import { PAGE_ORGANIZATION_CHANGED_COPY } from '@/lib/page-organization/header';
import { pageOrganizationChangedError } from '@/server/services/context';

import { createCustomerAction, updateCustomerAction } from './customers';
import { sendDigestPreviewAction, setDigestPrefsAction } from './digest';
import { backfillItemEmbeddingsAction, getMissingEmbeddingsCountAction } from './embeddings';
import { submitDashboardTicketAction } from './support-tickets';

const SENTENCE =
  'You switched to another organization in another tab or window, so nothing was changed. Switch back, or reload the page.';

/** The refusal as an ActionResult. */
const REFUSED = {
  ok: false,
  error: { code: 'conflict', message: SENTENCE, details: { reason: 'organization_changed' } },
};

/** Something else thrown while the context is resolved. */
class MadeUpFault extends Error {}

function contextRefuses() {
  contexts.withContext.mockImplementation(async () => {
    throw pageOrganizationChangedError();
  });
  contexts.requireOrgContext.mockImplementation(async () => {
    throw pageOrganizationChangedError();
  });
}

function contextFaults() {
  contexts.withContext.mockImplementation(async () => {
    throw new MadeUpFault('made-up fault');
  });
  contexts.requireOrgContext.mockImplementation(async () => {
    throw new MadeUpFault('made-up fault');
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

it('the sentence is the one shared constant', () => {
  expect(PAGE_ORGANIZATION_CHANGED_COPY).toBe(SENTENCE);
});

describe('customers (every action goes through one gate)', () => {
  const CUSTOMER = { name: 'Made-up Customer', notes: null } as never;
  const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  it('New customer: answers the refusal, with its sentence', async () => {
    contextRefuses();
    expect(await createCustomerAction(CUSTOMER)).toEqual(REFUSED);
  });

  it('Edit customer: answers the refusal, with its sentence', async () => {
    contextRefuses();
    expect(
      await updateCustomerAction({ id: ID, name: 'Made-up Customer', notes: null } as never),
    ).toEqual(REFUSED);
  });

  it('anything else thrown there still leaves the action as it did', async () => {
    contextFaults();
    await expect(createCustomerAction(CUSTOMER)).rejects.toBeInstanceOf(MadeUpFault);
  });
});

describe('weekly digest settings', () => {
  it('saving a setting: answers the refusal, with its sentence', async () => {
    contextRefuses();
    expect(await setDigestPrefsAction({ optIn: true })).toEqual(REFUSED);
  });

  it('Send preview: answers the refusal, with its sentence', async () => {
    contextRefuses();
    expect(await sendDigestPreviewAction()).toEqual(REFUSED);
  });

  it('anything else thrown there still leaves the actions as it did', async () => {
    contextFaults();
    await expect(setDigestPrefsAction({ optIn: true })).rejects.toBeInstanceOf(MadeUpFault);
    await expect(sendDigestPreviewAction()).rejects.toBeInstanceOf(MadeUpFault);
  });
});

describe('search embeddings', () => {
  it('the backfill: answers the refusal, with its sentence', async () => {
    contextRefuses();
    expect(await backfillItemEmbeddingsAction({ limit: 5 })).toEqual(REFUSED);
  });

  it('the count: answers the refusal, with its sentence', async () => {
    contextRefuses();
    expect(await getMissingEmbeddingsCountAction()).toEqual(REFUSED);
  });

  it('anything else thrown there still leaves the actions as it did', async () => {
    contextFaults();
    await expect(backfillItemEmbeddingsAction()).rejects.toBeInstanceOf(MadeUpFault);
    await expect(getMissingEmbeddingsCountAction()).rejects.toBeInstanceOf(MadeUpFault);
  });
});

describe('the in-app support ticket', () => {
  const TICKET = {
    category: 'other' as const,
    subject: 'Made-up subject',
    message: 'A made-up message that is long enough.',
  };

  it('answers the refusal in its own shape, with its sentence', async () => {
    contextRefuses();
    expect(await submitDashboardTicketAction(TICKET)).toEqual({ ok: false, error: SENTENCE });
  });

  it('anything else thrown there still leaves the action as it did', async () => {
    contextFaults();
    await expect(submitDashboardTicketAction(TICKET)).rejects.toBeInstanceOf(MadeUpFault);
  });
});
