/**
 * Shared audit-event formatting helpers used by the global audit log
 * page and the per-entity timeline component.
 *
 * Event names follow the dotted convention from server/services/audit.ts
 * (e.g. `inventory.item.created`, `stock.adjusted`). We render them as
 * "Subject · Action" where the subject is the leading domain words and
 * the action is the trailing verb.
 */

const SUBJECT_OVERRIDES: Record<string, string> = {
  user: 'User',
  inventory: 'Inventory',
  stock: 'Stock',
  warehouse: 'Warehouse',
  warehouse_charters: 'Warehouse charters',
  charter: 'Charter',
  report: 'Report',
  po_import: 'PO import',
  vendor_item_mapping: 'Vendor item mapping',
  idempotency: 'Idempotency',
  uom_conversion: 'UoM conversion',
  item: 'Item',
  lot: 'Lot',
  serial: 'Serial',
  cycle_count: 'Cycle count',
  bundle: 'Bundle',
  order_request: 'Order request',
  recurring_po_template: 'Recurring PO template',
  api_key: 'API key',
};

const ENTITY_OVERRIDES: Record<string, string> = {
  inventory_item: 'Inventory item',
  purchase_order: 'Purchase order',
  cycle_count: 'Cycle count',
  order_request: 'Order request',
  vendor_item_mapping: 'Vendor item mapping',
  uom_conversion: 'UoM conversion',
  warehouse_charters: 'Warehouse charters',
  recurring_po_template: 'Recurring PO template',
  api_key: 'API key',
};

/**
 * Whole-event labels for events whose generic "Subject · Action" reading is
 * not what the row means. user.category_access.changed is written by the
 * database (0503), one row per category grant given, taken away or moved.
 * supplier.updated and location.updated are an edit of the record's details
 * (SuppliersService.update, LocationsService.update; B158 b).
 */
const EVENT_LABELS: Readonly<Record<string, string>> = {
  'user.category_access.changed': 'Category access changed',
  'supplier.updated': 'Supplier details changed',
  'location.updated': 'Location details changed',
  'inventory.exported': 'Items exported to a file',
  // Rows the authenticator change mails write (server/security/authenticator-change-mails.ts).
  'auth_factor.added_unrecorded': 'Authenticator added, no set-up record',
  'auth_factor.change_handled': 'Authenticator change handled',
  'mfa.recovery.platform_cleared': 'Authenticators cleared by a platform administrator',
  // Rows the database writes itself (membership, sign-in and member-write
  // recorders). Plain words, never the stored name.
  'organization_member.row.deleted': 'Member removed',
  'organization_member.all_warehouses.changed': 'All-warehouses access changed',
  'user.driver.marked': 'Delivery driver marked',
  'user.driver.unmarked': 'Delivery driver unmarked',
  'user_warehouse_assignment.row.created': 'Warehouse access added',
  'user_warehouse_assignment.row.changed': 'Warehouse access changed',
  'user_warehouse_assignment.row.deleted': 'Warehouse access removed',
  'user_permission_override.row.created': 'Permission exception added',
  'user_permission_override.row.changed': 'Permission exception changed',
  'user_permission_override.row.deleted': 'Permission exception removed',
  'auth_user.password.changed': 'Password changed',
  'auth_factor.enrolled': 'Authenticator added',
  'auth_factor.unenrolled': 'Authenticator removed',
  'schedule_event.row.created': 'Schedule event added',
  'schedule_event.row.changed': 'Schedule event changed',
  'schedule_event.row.deleted': 'Schedule event removed',
  'serial.row.created': 'Serial number added',
  'serial.row.changed': 'Serial number changed',
  'serial.row.deleted': 'Serial number removed',
  'customer.status.changed': 'Customer status changed',
  'customer.row.changed': 'Customer details changed',
  'item_image.row.created': 'Item picture added',
  'item_image.row.changed': 'Item picture changed',
  'item_image.row.deleted': 'Item picture removed',
};

function titleCase(s: string): string {
  return s
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => (w.length > 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/**
 * Turns `inventory.item.created` into `Inventory item · Created`.
 * Falls back gracefully for unknown shapes (no dot ⇒ title-cased whole).
 */
export function formatAuditEvent(event: string): string {
  if (!event) return '—';
  if (Object.prototype.hasOwnProperty.call(EVENT_LABELS, event)) {
    return EVENT_LABELS[event] as string;
  }
  const parts = event.split('.');
  if (parts.length === 1) return titleCase(parts[0] ?? event);
  const action = parts[parts.length - 1] ?? '';
  const subjectParts = parts.slice(0, -1);
  const head = subjectParts[0] ?? '';
  const subjectFromOverride = SUBJECT_OVERRIDES[subjectParts.join('.')]
    ?? SUBJECT_OVERRIDES[head];
  const subject = subjectFromOverride
    ? subjectParts.length > 1 && !SUBJECT_OVERRIDES[subjectParts.join('.')]
      ? `${subjectFromOverride} ${titleCase(subjectParts.slice(1).join(' '))}`
      : subjectFromOverride
    : titleCase(subjectParts.join(' '));
  return `${subject} · ${titleCase(action)}`;
}

/** Friendly label for an entity_type stored in audit metadata. */
export function formatEntityType(entityType: string | null | undefined): string {
  if (!entityType) return '';
  return ENTITY_OVERRIDES[entityType] ?? titleCase(entityType);
}

/** First 8 chars of a UUID — enough to identify a row in an admin context. */
export function shortId(id: string | null | undefined): string {
  if (!id) return '';
  return id.length > 8 ? id.slice(0, 8) : id;
}

/**
 * Fields a row stores beside its before/after that the audit log shows as the
 * row's details, named one by one per event. Only what is listed here is
 * shown, so a field the writer never meant for the page (and anything named
 * like a key, a secret, a hash or a token) stays off it whatever else the
 * metadata holds.
 *
 * API keys (server/services/api-keys.ts): created stores the key's name and
 * scopes, revoked its name. Neither row holds the key, its prefix or its hash.
 */
const RECORDED_DETAIL_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'api_key.created': ['name', 'scopes'],
  'api_key.revoked': ['name'],
};

/** The details named for `event`, in their listed order, for the ones the row holds. */
export function recordedDetailFields(
  event: string | null | undefined,
  metadata: Record<string, unknown> | null | undefined,
): Array<{ field: string; value: unknown }> {
  // Own keys only: an event named `constructor` is not a list.
  const fields =
    event && Object.prototype.hasOwnProperty.call(RECORDED_DETAIL_FIELDS, event)
      ? RECORDED_DETAIL_FIELDS[event]
      : undefined;
  if (!fields || !metadata) return [];
  return fields
    .filter((field) => Object.prototype.hasOwnProperty.call(metadata, field))
    .map((field) => ({ field, value: metadata[field] }))
    .filter(({ value }) => value !== null && value !== undefined);
}

/** What became of an AI Assistant write, as the Audit log names it. */
export type AiWriteToolRowResult = 'done' | 'refused' | 'failed';

/**
 * The words the Audit log shows for each result. `refused` (the stored value)
 * reads "Not done": the app said no, or the tool returned having written
 * nothing (lib/ai/chat.ts aiWriteToolResult).
 */
export const AI_WRITE_TOOL_RESULT_LABELS: Readonly<Record<AiWriteToolRowResult, string>> = {
  done: 'Done',
  refused: 'Not done',
  failed: 'Failed',
};

/** A tool's name as the assistant's tool list spells them (adjustStock). */
const AI_TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function isAiWriteToolRowResult(value: unknown): value is AiWriteToolRowResult {
  return value === 'done' || value === 'refused' || value === 'failed';
}

/**
 * The tool and the result an `ai.write_tool_invoked` row shows on the Audit
 * log; null for any other event. The row stores { tool, args, ok, result }
 * (lib/ai/chat.ts executeToolCall). Only the tool's name and the result are
 * read here: args are never shown (they can quote text from anywhere), and the
 * row holds no error text to show.
 *
 * result is done, refused (shown as Not done) or failed. A row written before
 * result existed is read from `ok` (did the tool return) and `outcome`
 * (adjustStock's): a row that returned is done, or refused when its outcome
 * says nothing was written (notice_shown); a row that threw is failed, since
 * the old row cannot tell a refusal from a failure. A tool value that is not a
 * tool's name reads as null.
 */
export function aiWriteToolRow(
  event: string | null | undefined,
  metadata: Record<string, unknown> | null | undefined,
): { tool: string | null; result: AiWriteToolRowResult } | null {
  if (event !== 'ai.write_tool_invoked') return null;
  const meta = metadata ?? {};
  const tool = typeof meta.tool === 'string' && AI_TOOL_NAME.test(meta.tool) ? meta.tool : null;
  if (isAiWriteToolRowResult(meta.result)) return { tool, result: meta.result };
  if (meta.ok === true) {
    const outcome = meta.outcome;
    return {
      tool,
      result:
        outcome === undefined || outcome === null || outcome === 'written' ? 'done' : 'refused',
    };
  }
  return { tool, result: 'failed' };
}

/** Every event that has details listed, for the tests that read the list. */
export function eventsWithRecordedDetails(): Array<[string, readonly string[]]> {
  return Object.entries(RECORDED_DETAIL_FIELDS);
}
