import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * docket B127, the item screen (app/item/[id].tsx): it reads the item by id,
 * and a member of two workspaces reads both, so an item of workspace A opened
 * while B is shown (a row kept from before a switch, or a notification of A's
 * item) was drawn under B, and every write from it went to A. Source pins,
 * since the screen imports React Native and is not run under node: the
 * record's organization is checked against the workspace shown before
 * anything of it is read further, drawn or kept; the screen draws nothing of
 * a record of another workspace; and it reads again when the workspace
 * changes.
 */

const read = (rel: string) =>
  readFileSync(path.resolve(__dirname, '../..', rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
const flat = (src: string) => src.replace(/\s+/g, ' ');

const src = read('app/item/[id].tsx');
const code = flat(src);
const load = (() => {
  const start = code.indexOf('const load = React.useCallback(async () => {');
  const end = code.indexOf('}, [id, router, role, orgId]);', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return code.slice(start, end);
})();
const at = (needle: string) => {
  const i = load.indexOf(needle);
  expect(i, needle).toBeGreaterThan(-1);
  return i;
};

describe('item screen: only a record of the workspace shown (B127)', () => {
  it('says why in its own words, under the not-found title', () => {
    expect(src).toMatch(
      /^const ITEM_NOT_IN_WORKSPACE_COPY = 'This item is not in this workspace\.';$/m,
    );
    expect(load).toContain(
      "Alert.alert('Not found', ITEM_NOT_IN_WORKSPACE_COPY, [ { text: 'OK', onPress: () => leaveItemScreen(router) }, ]);",
    );
  });

  it('checks the organization right after the item read, before anything of the record is read further, drawn or kept', () => {
    const check = at('if (r.organization_id !== orgId) {');
    expect(at(".from('inventory_items')")).toBeLessThan(check);
    expect(at('if (!data) {')).toBeLessThan(check);
    expect(at('if (orgId === null) return;')).toBeLessThan(check);
    for (const later of [
      'await Promise.all([',
      ".from('item_images')",
      'setSerialCount(',
      'paintedItemId.current = r.id as string;',
      'reportRead(',
      'setItem({',
      'setSkuSiblings(',
      'setDisplayGroup(',
    ]) {
      expect(check, later).toBeLessThan(at(later));
    }
    // With no workspace known yet, nothing is drawn or kept either.
    expect(at('if (orgId === null) return;')).toBeLessThan(at('await Promise.all(['));
  });

  it('a record of another workspace: nothing of it is set, a refresh no longer keeps it, and the alert is raised once', () => {
    const branch = load.slice(
      at('if (r.organization_id !== orgId) {'),
      at('const cat = r.category'),
    );
    expect(branch).toContain('paintedItemId.current = null;');
    expect(branch).toContain(
      'const alertKey = `${orgId} ${id}`; if (notInWorkspaceAlertedFor.current === alertKey) return; notInWorkspaceAlertedFor.current = alertKey;',
    );
    // An item drawn before the workspace changed stays in state, undrawn (the
    // render guard below), until the screen leaves.
    expect(branch.match(/\bset[A-Z]\w*\(/g)).toBeNull();
    expect(branch.trim().endsWith('return; }')).toBe(true);
    expect(code).toContain('const notInWorkspaceAlertedFor = React.useRef<string | null>(null);');
  });

  it('reads again when the workspace changes', () => {
    expect(code).toContain('const { orgId, loading: workspaceLoading } = useOrg();');
    expect(code).toContain('}, [id, router, role, orgId]);');
    expect(code).toContain('React.useEffect(() => { void load(); }, [load]);');
  });

  it('draws nothing of an item that is not of the workspace shown, so nothing can be written from it', () => {
    const guard = code.indexOf('if (!item || item.organization_id !== orgId) { return (');
    expect(guard).toBeGreaterThan(-1);
    // The one early return for a missing item, and the first thing drawn of the record is after it.
    expect(code.match(/if \(!item\) \{ return \(/g)).toBeNull();
    expect(guard).toBeLessThan(code.indexOf('const lowStock = item.reorder_point'));
    expect(guard).toBeLessThan(
      code.indexOf(
        "<View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>",
      ),
    );
  });
});
