import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { LINE_EDIT_RESERVATION_SYNC_COPY } from '../components/edit-order-line';
import { earlierReplacementLinks, replacementOrderLines } from './returns-view';
import type { MobileReturnExchange } from './returns-api';

/**
 * B21 phone leftovers (owner's yes 2026-12-08): the return action sheet's reason boxes, Release
 * with no live replacement, earlier replacements as links, and the line-edit hold sentence.
 * The screens are not rendered under vitest, so the screens are read as source.
 */
const SRC = path.resolve(__dirname, '..');
const sheet = readFileSync(path.join(SRC, 'components/return-action-sheet.tsx'), 'utf8');
const view = readFileSync(path.join(SRC, 'components/return-workbench-view.tsx'), 'utf8');

const HISTORY: MobileReturnExchange['history'] = [
  { orderId: '0b000000-0000-0000-0000-000000000098', orderNumber: 98, status: 'cancelled' },
  { orderId: '0b000000-0000-0000-0000-000000000097', orderNumber: 97, status: 'staged_for_pickup' },
];

describe('earlier replacements are links (B21)', () => {
  it('each earlier replacement is a link to its order, in the words the line used', () => {
    expect(earlierReplacementLinks(HISTORY)).toEqual([
      { key: 'earlier-0b000000-0000-0000-0000-000000000098', text: 'SO-000098 (cancelled)', href: '/order/0b000000-0000-0000-0000-000000000098' },
      { key: 'earlier-0b000000-0000-0000-0000-000000000097', text: 'SO-000097 (staged (pickup))', href: '/order/0b000000-0000-0000-0000-000000000097' },
    ]);
    expect(earlierReplacementLinks([])).toEqual([]);
    // Never a raw status code.
    expect(earlierReplacementLinks([{ orderId: '0b000000-0000-0000-0000-000000000096', orderNumber: 96, status: 'some_new_status' }])[0]!.text).toBe('SO-000096');
  });

  it('the plain text line is gone from the replacement lines', () => {
    const lines = replacementOrderLines({ exchange: { kind: 'exchange', status: 'in_progress', history: HISTORY, replacement: null } as never }, true);
    expect(lines.some((l) => l.key === 'earlier')).toBe(false);
  });

  it('the workbench draws each one as a link that opens the order', () => {
    expect(view).toMatch(/earlierReplacementLinks\(/);
    expect(view).toMatch(/accessibilityRole="link"[\s\S]{0,200}earlier|earlier[\s\S]{0,600}accessibilityRole="link"/);
    expect(view).toMatch(/router\.push\(link\.href as Href\)/);
  });
});

describe('Release with no live replacement is a stale screen (B21)', () => {
  it('closes the sheet and reloads the workbench instead of keeping an in-sheet error', () => {
    const branch = sheet.slice(sheet.indexOf("if (mode === 'release') {"), sheet.indexOf("if (mode === 'close_as_return_only')"));
    expect(branch).toMatch(/if \(!shownOrderId\) \{[\s\S]*?onDone\(\{ message: RETURN_ERROR_WORDS\.returnChanged, workbench: null \}\)/);
    expect(branch).not.toMatch(/setError\(RETURN_ERROR_WORDS\.returnChanged\)/);
  });
});

describe('the reason boxes (B21)', () => {
  const review = sheet.slice(sheet.indexOf("{v.kind === 'change' || v.kind === 'decline' ? ("), sheet.indexOf('/* end review reason */') > 0 ? sheet.indexOf('/* end review reason */') : undefined);
  const reviewBox = review.slice(0, review.indexOf(') : null}') + 9);

  it('a review box is named once: a label above, no placeholder repeating it', () => {
    expect(reviewBox).toMatch(/<FieldLabel>/);
    expect(reviewBox).not.toMatch(/placeholder=/);
    expect(reviewBox).toMatch(/accessibilityLabel=/);
  });

  it('a review box shows the help under it and reads it as the hint', () => {
    expect(reviewBox).toMatch(/\{RETURNS_COPY\.replacementReasonHelp\}/);
    expect(reviewBox).toMatch(/accessibilityHint=\{RETURNS_COPY\.replacementReasonHelp\}/);
  });

  it('the replacement actions show the same help and hint on their reason box; Deny reads its help as the hint', () => {
    const main = sheet.slice(sheet.indexOf("{mode === 'deny' || mode === 'cancel' || reasonRequired ? ("), sheet.indexOf('styles.input', sheet.indexOf("{mode === 'deny' || mode === 'cancel' || reasonRequired ? (")) + 40);
    expect(main).toMatch(/replacementReasonHelp/);
    expect(main).toMatch(/accessibilityHint=\{/);
    expect(main).toMatch(/denyHelp\(wb\)/);
  });
});

describe('the line-edit hold sentence copies the web (B21)', () => {
  it('says when picking is complete or the order is cancelled, never delivered', () => {
    expect(LINE_EDIT_RESERVATION_SYNC_COPY).toContain('picking is complete or the order is cancelled');
    expect(LINE_EDIT_RESERVATION_SYNC_COPY).not.toContain('delivered or cancelled');
  });
});
