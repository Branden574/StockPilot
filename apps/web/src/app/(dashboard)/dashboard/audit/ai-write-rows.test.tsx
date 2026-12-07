import { render, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * AI Assistant write rows on the Audit log (ai.write_tool_invoked). Each row
 * names its tool and whether the write was Done, Not done or Failed, so a
 * failed or refused attempt no longer reads the same as one that went
 * through. The arguments the row stores are never shown. Made-up people and
 * values only.
 */

vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u1',
    role: 'manager',
  })),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));
vi.mock('@/server/services/context', () => ({
  ServiceError: class ServiceError extends Error {
    constructor(
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
const auditList = vi.fn();
vi.mock('@/server/services/audit-log', () => ({
  AuditLogService: { forCurrentUser: vi.fn(async () => ({ list: auditList })) },
}));
vi.mock('@/lib/nav-labels', () => ({
  effectiveNavLabel: vi.fn(async (_href: string, fallback: string) => fallback),
}));

import AuditLogPage from './page';

const actor = { fullName: 'Dana Lee', email: 'dana@example.com', avatarUrl: null };
const ARGS_TEXT = 'made-up words from an order note';

function aiRow(id: string, extra: Record<string, unknown>) {
  return {
    id,
    createdAt: '2026-12-02T21:00:00.000Z',
    event: 'ai.write_tool_invoked',
    ip: null,
    actor,
    actorDeleted: false,
    metadata: {
      entity_type: 'ai_tool',
      entity_id: null,
      warehouse_id: null,
      before: null,
      after: null,
      reason: null,
      ...extra,
    },
  };
}

async function eventCell(id: string): Promise<HTMLElement> {
  const { container } = render(await AuditLogPage({ searchParams: Promise.resolve({}) }));
  const row = container.querySelector(`[data-audit-row="${id}"]`) as HTMLElement | null;
  expect(row, `row ${id}`).not.toBeNull();
  return row!;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AI Assistant write rows on the Audit log', () => {
  it.each([
    ['done', 'Done'],
    ['refused', 'Not done'],
    ['failed', 'Failed'],
  ] as const)('a %s write names its tool and says %s', async (result, words) => {
    auditList.mockResolvedValue({
      rows: [
        aiRow('w1', {
          tool: 'adjustStock',
          args: { itemId: 'i-1', delta: -2, reason: ARGS_TEXT },
          ok: result === 'done',
          result,
        }),
      ],
      total: 1,
    });
    const row = await eventCell('w1');
    expect(within(row).getByText('Ai · Write Tool Invoked')).toBeInTheDocument();
    expect(within(row).getByText('Tool: Adjust stock')).toBeInTheDocument();
    expect(within(row).getByText(words)).toBeInTheDocument();
    expect(row.textContent).not.toContain(ARGS_TEXT);
    expect(document.body.textContent).not.toContain(ARGS_TEXT);
  });

  it('a row written before the result was stored reads failed when the tool threw', async () => {
    auditList.mockResolvedValue({
      rows: [
        aiRow('w2', { tool: 'cancelOrder', args: { reason: ARGS_TEXT }, ok: false }),
        aiRow('w3', { tool: 'approveOrder', args: { note: ARGS_TEXT }, ok: true }),
      ],
      total: 2,
    });
    const { container } = render(await AuditLogPage({ searchParams: Promise.resolve({}) }));
    const failed = container.querySelector('[data-audit-row="w2"]') as HTMLElement;
    const done = container.querySelector('[data-audit-row="w3"]') as HTMLElement;
    expect(within(failed).getByText('Tool: Cancel order')).toBeInTheDocument();
    expect(within(failed).getByText('Failed')).toBeInTheDocument();
    expect(within(done).getByText('Tool: Approve order')).toBeInTheDocument();
    expect(within(done).getByText('Done')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(ARGS_TEXT);
    // No details row: the arguments are not offered behind a toggle either.
    expect(failed.nextElementSibling?.getAttribute('data-audit-row')).toBe('w3');
  });

  it('other rows show no tool or result', async () => {
    auditList.mockResolvedValue({
      rows: [
        {
          ...aiRow('s1', {}),
          event: 'stock.adjusted',
          metadata: { entity_type: 'inventory_item', entity_id: null, before: null, after: null },
        },
      ],
      total: 1,
    });
    const row = await eventCell('s1');
    expect(within(row).queryByText(/^Tool:/)).toBeNull();
    expect(within(row).queryByText(/^(Done|Not done|Failed)$/)).toBeNull();
  });
});
