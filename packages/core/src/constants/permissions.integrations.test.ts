import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { FULLY_GRANTABLE_PERMISSIONS } from './permissions';

describe('FULLY_GRANTABLE_PERMISSIONS: the integration keys', () => {
  it.each(['integrations:manage', 'shipping:manage'] as const)('includes %s', (key) => {
    expect(FULLY_GRANTABLE_PERMISSIONS.has(key)).toBe(true);
  });
});

// The set holds only while the integration tables' row rules ask
// has_permission (through rls_orgs_with_permission) and no role. The newest
// definition of each rule is read from the migrations, so the set and the
// database cannot drift apart.
describe('integrations:manage and shipping:manage: the row rules ask for the key', () => {
  const MIGRATIONS = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../supabase/migrations',
  );
  const files = readdirSync(MIGRATIONS)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort();
  const sqlOf = (f: string) => readFileSync(join(MIGRATIONS, f), 'utf8').replace(/--[^\n]*/g, '');
  /** The text of the newest `create policy <name> on public.<table>`, up to its `;`. */
  const newestPolicy = (name: string, table: string): string | null => {
    const head = new RegExp(`create policy ${name}\\s+on public\\.${table}\\b[^;]*;`, 'gi');
    let found: string | null = null;
    for (const f of files) {
      for (const m of sqlOf(f).matchAll(head)) found = m[0];
    }
    return found;
  };
  /** Whether the newest statement about the policy drops it. */
  const droppedLast = (name: string, table: string): boolean => {
    const stmt = new RegExp(
      `(create|drop) policy (?:if exists )?${name}\\s+on public\\.${table}\\b`,
      'gi',
    );
    let last: string | null = null;
    for (const f of files) {
      for (const m of sqlOf(f).matchAll(stmt)) last = m[1]!.toLowerCase();
    }
    return last === 'drop';
  };
  const I = "rls_orgs_with_permission('integrations:manage')";
  const S = "rls_orgs_with_permission('shipping:manage')";

  it.each([
    ['org_connections_insert', 'org_connections', [I, S]],
    ['org_connections_update', 'org_connections', [I, S]],
    ['connection_sync_log_replay', 'connection_sync_log', [I, S]],
    ['integration_endpoints_manage', 'integration_endpoints', [I]],
    ['integration_deliveries_select', 'integration_deliveries', [I]],
  ] as const)('%s asks for the key and no role', (name, table, keys) => {
    const policy = newestPolicy(name, table);
    expect(policy, name).not.toBeNull();
    for (const key of keys) expect(policy).toContain(key);
    expect(policy).not.toMatch(/has_org_role|is_org_member/i);
  });

  it.each([
    ['org_connections_write', 'org_connections'],
    ['connection_sync_log_admin_replay', 'connection_sync_log'],
    ['integration_endpoints_admin_all', 'integration_endpoints'],
    ['integration_deliveries_admin_read', 'integration_deliveries'],
    ['connection_mappings_write', 'connection_mappings'],
    ['carrier_shipments_write', 'carrier_shipments'],
  ] as const)('%s is not a rule of its table', (name, table) => {
    expect(droppedLast(name, table)).toBe(true);
  });
});
