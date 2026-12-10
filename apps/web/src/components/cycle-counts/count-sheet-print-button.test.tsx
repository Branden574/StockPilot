// @vitest-environment happy-dom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { CountSheetPrintButton } from './count-sheet-print-button';

// The count sheet's print control (F14-5): one link when the sheet prints in
// one part, a menu of numbered parts of the SAME count when it is longer than
// one part (core COUNT_SHEET_PART_SIZE lines). The number of parts comes from
// the line total the caller was given, which is always the reader's own.

describe('CountSheetPrintButton', () => {
  it('is one link to the sheet when the count fits in one part', () => {
    render(<CountSheetPrintButton countId="cc-1" lineCount={1000} kind="count_sheet" />);
    const link = screen.getByRole('link', { name: 'Print count sheet' });
    expect(link.getAttribute('href')).toBe('/api/cycle-counts/cc-1/pdf');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.queryByRole('button', { name: /Print count sheet/ })).toBeNull();
  });

  it('names the variance report for a closed count', () => {
    render(<CountSheetPrintButton countId="cc-1" lineCount={3} kind="variance_report" />);
    expect(screen.getByRole('link', { name: 'Variance report PDF' })).toBeTruthy();
  });

  it('offers every part of a longer count, each once, with its lines, and says to print them together', async () => {
    const user = userEvent.setup();
    render(<CountSheetPrintButton countId="cc-1" lineCount={2500} kind="count_sheet" />);
    expect(screen.queryByRole('link', { name: 'Print count sheet' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Print count sheet/ }));
    const menu = await screen.findByRole('menu');
    expect(
      within(menu).getByText('Print all parts together. Each part shows when it was made.'),
    ).toBeTruthy();
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.getAttribute('href'))).toEqual([
      '/api/cycle-counts/cc-1/pdf?part=1',
      '/api/cycle-counts/cc-1/pdf?part=2',
      '/api/cycle-counts/cc-1/pdf?part=3',
    ]);
    expect(items.map((i) => i.textContent)).toEqual([
      'Print part 1 of 3Lines 1 to 1,000',
      'Print part 2 of 3Lines 1,001 to 2,000',
      'Print part 3 of 3Lines 2,001 to 2,500',
    ]);
    for (const i of items) expect(i.getAttribute('target')).toBe('_blank');
  });
});
