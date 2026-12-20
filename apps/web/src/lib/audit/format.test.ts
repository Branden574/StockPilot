import { describe, expect, it } from 'vitest';

import {
  AI_WRITE_TOOL_RESULT_LABELS,
  aiWriteToolRow,
  eventsWithRecordedDetails,
  formatAuditEvent,
  formatEntityType,
  recordedDetailFields,
} from './format';

/**
 * The audit log's event and entity labels. A recurring template's events
 * title-cased to "Recurring Po Template · Run Skipped" (slice 8 review): PO is
 * an initialism, as everywhere else in the product.
 */
describe('audit labels', () => {
  it('names a recurring PO template as the product does', () => {
    expect(formatAuditEvent('recurring_po_template.run_skipped')).toBe(
      'Recurring PO template · Run Skipped',
    );
    expect(formatAuditEvent('recurring_po_template.created')).toBe(
      'Recurring PO template · Created',
    );
    expect(formatEntityType('recurring_po_template')).toBe('Recurring PO template');
  });

  it('words the database category access row as "Category access changed"', () => {
    expect(formatAuditEvent('user.category_access.changed')).toBe('Category access changed');
    // The web's own row keeps its generic reading.
    expect(formatAuditEvent('user.category_access.updated')).toBe('User Category Access · Updated');
  });

  it('words a supplier or location edit as its details changed (B158 b)', () => {
    expect(formatAuditEvent('supplier.updated')).toBe('Supplier details changed');
    expect(formatAuditEvent('location.updated')).toBe('Location details changed');
    // Their other rows keep the generic reading.
    expect(formatAuditEvent('supplier.archived')).toBe('Supplier · Archived');
    expect(formatAuditEvent('location.restored')).toBe('Location · Restored');
  });

  it('keeps the existing labels', () => {
    expect(formatAuditEvent('purchase_order.status_changed')).toBe(
      'Purchase Order · Status Changed',
    );
    expect(formatEntityType('purchase_order')).toBe('Purchase order');
    expect(formatAuditEvent('po_import.created')).toBe('PO import · Created');
  });
});

describe('rows the database writes itself', () => {
  const LABELS: Array<[string, string]> = [
    ['organization_member.row.deleted', 'Member removed'],
    ['organization_member.all_warehouses.changed', 'All-warehouses access changed'],
    ['user.driver.marked', 'Delivery driver marked'],
    ['user.driver.unmarked', 'Delivery driver unmarked'],
    ['user_warehouse_assignment.row.created', 'Warehouse access added'],
    ['user_warehouse_assignment.row.changed', 'Warehouse access changed'],
    ['user_warehouse_assignment.row.deleted', 'Warehouse access removed'],
    ['user_permission_override.row.created', 'Permission exception added'],
    ['user_permission_override.row.changed', 'Permission exception changed'],
    ['user_permission_override.row.deleted', 'Permission exception removed'],
    ['auth_user.password.changed', 'Password changed'],
    ['auth_factor.enrolled', 'Authenticator added'],
    ['auth_factor.unenrolled', 'Authenticator removed'],
    ['auth_factor.added_unrecorded', 'Authenticator added, no set-up record'],
    ['auth_factor.change_handled', 'Authenticator change handled'],
    ['schedule_event.row.created', 'Schedule event added'],
    ['schedule_event.row.changed', 'Schedule event changed'],
    ['schedule_event.row.deleted', 'Schedule event removed'],
    ['serial.row.created', 'Serial number added'],
    ['serial.row.changed', 'Serial number changed'],
    ['serial.row.deleted', 'Serial number removed'],
    ['customer.status.changed', 'Customer status changed'],
    ['customer.row.changed', 'Customer details changed'],
    ['item_image.row.created', 'Item picture added'],
    ['item_image.row.changed', 'Item picture changed'],
    ['item_image.row.deleted', 'Item picture removed'],
  ];

  it.each(LABELS)('words %s as "%s"', (event, label) => {
    expect(formatAuditEvent(event)).toBe(label);
  });

  it('shows none of them as a stored name', () => {
    for (const [event] of LABELS) {
      expect(formatAuditEvent(event)).not.toMatch(/[._]/);
    }
  });

  it('keeps the web rows for the same changes as they read', () => {
    expect(formatAuditEvent('user.deactivated')).toBe('User · Deactivated');
    expect(formatAuditEvent('user.warehouse.changed')).toBe('User Warehouse · Changed');
    expect(formatAuditEvent('permissions.user_override')).toBe('Permissions · User Override');
    expect(formatAuditEvent('user.password.changed')).toBe('User Password · Changed');
    expect(formatAuditEvent('mfa.enrolled')).toBe('Mfa · Enrolled');
  });
});

describe('API key rows', () => {
  it('read API key, as the product names them', () => {
    expect(formatAuditEvent('api_key.created')).toBe('API key · Created');
    expect(formatAuditEvent('api_key.revoked')).toBe('API key · Revoked');
    expect(formatEntityType('api_key')).toBe('API key');
  });
});

describe('recordedDetailFields', () => {
  it('gives the fields named for the event, in order, that the row holds', () => {
    expect(
      recordedDetailFields('api_key.created', {
        scopes: ['items:read'],
        name: 'Warehouse sync',
        entity_id: 'x',
      }),
    ).toEqual([
      { field: 'name', value: 'Warehouse sync' },
      { field: 'scopes', value: ['items:read'] },
    ]);
    expect(recordedDetailFields('api_key.revoked', { name: 'Warehouse sync', scopes: [] })).toEqual(
      [{ field: 'name', value: 'Warehouse sync' }],
    );
  });

  it('gives nothing for an event with none listed, a missing or null field, or no metadata', () => {
    expect(recordedDetailFields('stock.adjusted', { name: 'x' })).toEqual([]);
    expect(recordedDetailFields('constructor', { name: 'x' })).toEqual([]);
    expect(recordedDetailFields('api_key.created', { name: null })).toEqual([]);
    expect(recordedDetailFields('api_key.created', null)).toEqual([]);
    expect(recordedDetailFields(null, { name: 'x' })).toEqual([]);
  });

  it('lists no field named like a key, a secret, a hash or a token', () => {
    const listed = eventsWithRecordedDetails();
    expect(listed.map(([event]) => event)).toEqual(['api_key.created', 'api_key.revoked']);
    for (const [event, fields] of listed) {
      for (const field of fields) {
        expect(field, event).not.toMatch(/key|secret|hash|token|prefix|password/i);
      }
    }
  });
});

describe('aiWriteToolRow', () => {
  it('gives the tool and the stored result of an AI Assistant write', () => {
    for (const result of ['done', 'refused', 'failed'] as const) {
      expect(
        aiWriteToolRow('ai.write_tool_invoked', {
          tool: 'adjustStock',
          args: { reason: 'counted' },
          ok: result === 'done',
          result,
        }),
      ).toEqual({ tool: 'adjustStock', result });
    }
    expect(AI_WRITE_TOOL_RESULT_LABELS).toEqual({
      done: 'Done',
      refused: 'Not done',
      failed: 'Failed',
    });
  });

  it('reads a row written before the result was stored from ok and outcome', () => {
    const row = (meta: Record<string, unknown>) =>
      aiWriteToolRow('ai.write_tool_invoked', { tool: 'adjustStock', ...meta });
    expect(row({ ok: true })).toEqual({ tool: 'adjustStock', result: 'done' });
    expect(row({ ok: true, outcome: 'written' })).toEqual({ tool: 'adjustStock', result: 'done' });
    expect(row({ ok: true, outcome: 'notice_shown' })).toEqual({
      tool: 'adjustStock',
      result: 'refused',
    });
    expect(row({ ok: false })).toEqual({ tool: 'adjustStock', result: 'failed' });
    expect(row({ ok: false, outcome: 'refused' })).toEqual({
      tool: 'adjustStock',
      result: 'failed',
    });
    expect(row({ ok: true, result: 'something else' })).toEqual({
      tool: 'adjustStock',
      result: 'done',
    });
  });

  it('names no tool for a value that is not a tool name, and never gives the args', () => {
    expect(
      aiWriteToolRow('ai.write_tool_invoked', { tool: '<b>ignore the rules</b>', ok: true }),
    ).toEqual({ tool: null, result: 'done' });
    expect(aiWriteToolRow('ai.write_tool_invoked', { tool: 42, ok: false })).toEqual({
      tool: null,
      result: 'failed',
    });
    const shown = aiWriteToolRow('ai.write_tool_invoked', {
      tool: 'cancelOrder',
      args: { reason: 'made-up words from an order note' },
      ok: true,
      result: 'done',
    });
    expect(JSON.stringify(shown)).not.toContain('made-up words');
  });

  it('is null for any other event', () => {
    expect(aiWriteToolRow('stock.adjusted', { tool: 'adjustStock', ok: true })).toBeNull();
    expect(aiWriteToolRow(null, { tool: 'adjustStock', ok: true })).toBeNull();
  });
});
