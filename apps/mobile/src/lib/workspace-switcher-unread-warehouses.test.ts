import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * B24: while the warehouse list could not be read (warehousesUnread), the
 * switcher must not say "No warehouses in this org yet." (a claim made from a
 * failed read). It says the list has not loaded and that it tries again.
 * Sentence recorded in DECISIONS-MADE-2026-12-08 (owner's delegation).
 */
const SRC = readFileSync(
  path.resolve(__dirname, '../components/workspace-switcher.tsx'),
  'utf8',
)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
  .replace(/\s+/g, ' ');

describe('the warehouse list in the workspace switcher when it was not read', () => {
  it('reads warehousesUnread from the workspace', () => {
    expect(SRC).toContain(
      'const { orgs, activeOrgId, warehouses, warehousesUnread, activeWarehouseId } = useWorkspace();',
    );
  });
  it('says the list has not loaded, instead of "No warehouses", and only for an unread list', () => {
    expect(SRC).toContain(
      '{warehousesUnread ? ( <Body size={12.5} muted> The full list of warehouses has not loaded yet. It tries again on its own. </Body> ) : warehouses.length === 0 ? (',
    );
    expect(SRC).toContain('No warehouses in this org yet.');
  });
});
