import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The nine dialogs and drawers named in B8 (Keyboard shortcuts, the command
 * palette, Count this item, Make this its own item, Deny, Cancel request,
 * Approve partial, Invite member, the narrow-screen navigation drawer) all
 * open from a plain button with no Radix trigger, so they get their focus
 * return from the shared DialogContent / SheetContent (use-opener-focus.tsx).
 * A file that reached for the Radix primitive directly would skip it.
 */
const SRC = join(__dirname, '..', '..');
const NINE: Array<[string, string]> = [
  ['dashboard/keyboard-shortcuts.tsx', '@/components/ui/dialog'],
  ['dashboard/command-palette.tsx', '@/components/ui/dialog'],
  ['exceptions/recount-dialog.tsx', '@/components/ui/dialog'],
  ['inventory/ungroup-dialog.tsx', '@/components/ui/dialog'],
  ['orders/manager-actions-panel.tsx', '@/components/ui/dialog'],
  ['orders/cancel-order-button.tsx', '@/components/ui/destructive-confirm'],
  ['orders/approve-partial-dialog.tsx', '@/components/ui/dialog'],
  ['team/team-manager.tsx', '@/components/ui/dialog'],
  ['dashboard/dashboard-shell.tsx', '@/components/ui/sheet'],
];

describe('B8 dialogs use the shared focus return', () => {
  it.each(NINE)('%s', (file, shared) => {
    const text = readFileSync(join(SRC, 'components', file), 'utf8');
    expect(text).toContain(shared);
    expect(text).not.toContain('@radix-ui/react-dialog');
  });

  it('the shared pieces install the focus return', () => {
    for (const f of ['dialog.tsx', 'sheet.tsx']) {
      const text = readFileSync(join(__dirname, f), 'utf8');
      expect(text).toContain('useOpenerFocus');
      expect(text).toContain('OpenerCapture');
    }
  });
});
