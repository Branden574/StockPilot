import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { classicFlat } from './__fixtures__/classic-projection';

/**
 * Settings > Delete my account confirms the way the website does: it opens
 * the delete sheet (delete-account-confirm-sheet.tsx), which asks for the
 * password or an emailed code with the typed word for an account with no
 * authenticator, and the typed word alone for one whose session entered its
 * authenticator code (account-delete.ts). Settings itself never posts a
 * deletion, so the typed word is never sent alone from here.
 *
 * Read as source (the suite has no React Native renderer:
 * sheet-a11y-structure.test.ts). The sheet's own behaviour is pinned in
 * account-delete.test.ts, account-delete.api.test.ts and
 * delete-account-confirm-sheet-structure.test.ts; the simulator rows prove
 * the screen in Classic and Liquid Glass.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const SETTINGS = 'app/(drawer)/settings.tsx';
const raw = readFileSync(path.join(MOBILE_ROOT, SETTINGS), 'utf8');
const code = raw
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
const flat = code.replace(/\s+/g, ' ');

describe('Settings: Delete my account', () => {
  it('opens the password-or-code delete sheet, which the screen renders once', () => {
    expect(flat).toContain(
      "import { useDeleteAccountConfirm } from '@/components/delete-account-confirm-sheet';",
    );
    expect(flat.match(/useDeleteAccountConfirm\(/g)).toHaveLength(1);
    expect(flat).toContain('const deleteAccount = useDeleteAccountConfirm({ signOut });');
    expect(flat.match(/\{deleteAccount\.sheet\}/g)).toHaveLength(1);
  });

  it('the row opens the sheet, in Classic and in Liquid Glass alike (one row, one handler)', () => {
    expect(flat.match(/title="Delete my account"/g)).toHaveLength(1);
    expect(flat).toContain(
      'title="Delete my account" detail="Permanent" chevron onPress={deleteAccount.open}',
    );
    // Classic runs the same row and handler.
    const classic = classicFlat(raw, SETTINGS);
    expect(classic).toContain('onPress={deleteAccount.open}');
    expect(classic).toContain('{deleteAccount.sheet}');
  });

  it('never sends the typed word alone: Settings posts no deletion of its own', () => {
    expect(flat).not.toMatch(/account\/delete/);
    // Nor can it build one from the flow's own path (REVIEW-1 N5): Settings
    // never imports the flow's module, and api() is reached once, inside
    // Send test push, for the test push route only.
    expect(raw).not.toMatch(/['"]@\/lib\/account-delete['"]/);
    expect(raw).not.toMatch(/ACCOUNT_DELETE_/);
    expect(raw).not.toMatch(/from '@\/lib\/api'/);
    expect(flat.match(/import\('@\/lib\/api'\)/g)).toHaveLength(1);
    expect(flat.match(/\bapi\s*[<(]/g)).toHaveLength(1);
    expect(flat).toContain(
      "const { api } = await import('@/lib/api'); const res = await api<{ delivered: number }>( '/api/v1/push/test',",
    );
    expect(flat).not.toMatch(/confirm: 'DELETE'/);
    expect(flat).not.toMatch(/performDelete|promptDeleteConfirmation|confirmDeleteAccount/);
    expect(flat).not.toMatch(/Alert\.prompt\(/);
    expect(flat).not.toContain("'Delete forever'");
  });

  it('the sign-out after a deletion is the sheet\'s (it discards queued work only on the "gone" answer)', () => {
    expect(flat).not.toContain('afterAccountDeleted: true');
  });
});
