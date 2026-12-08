import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import {
  ExportMenu,
  Pagination,
  SaveCurrentViewButton,
  SortMenu,
  SparkModeToggle,
} from './inventory-table';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/dashboard/inventory',
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    scroll: _scroll,
    replace: _replace,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    prefetch?: boolean;
    scroll?: boolean;
    replace?: boolean;
  }) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

/**
 * An open popover is a dialog and needs a spoken name. Each takes the name its
 * own opener already has on screen (no new wording).
 */
describe('Items toolbar popovers are named when open', () => {
  it('Save view', async () => {
    const user = userEvent.setup();
    render(<SaveCurrentViewButton scope="inventory" currentState={{} as never} />);
    await user.click(screen.getByRole('button', { name: /save view/i }));
    expect(screen.getByRole('dialog', { name: 'Save view' })).toBeInTheDocument();
  });

  it('Sort', async () => {
    const user = userEvent.setup();
    render(<SortMenu value="updated_desc" onChange={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: /^Sort by/ });
    await user.click(trigger);
    expect(
      screen.getByRole('dialog', { name: trigger.getAttribute('aria-label')! }),
    ).toBeInTheDocument();
  });

  it('Export', async () => {
    const user = userEvent.setup();
    render(<ExportMenu params={new URLSearchParams()} itemType="product" />);
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect(screen.getByRole('dialog', { name: 'Export' })).toBeInTheDocument();
  });

  it('Jump to page', async () => {
    const user = userEvent.setup();
    render(<Pagination page={1} pageSize={50} total={150} buildHref={(p) => `/x?page=${p}`} />);
    await user.click(screen.getByRole('button', { name: 'Jump to page' }));
    expect(screen.getByRole('dialog', { name: 'Jump to page' })).toBeInTheDocument();
  });

  it('Sparkline mode', async () => {
    const user = userEvent.setup();
    render(<SparkModeToggle mode="qty" onChange={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: /^Sparkline mode/ });
    await user.click(trigger);
    expect(
      screen.getByRole('dialog', { name: trigger.getAttribute('aria-label')! }),
    ).toBeInTheDocument();
  });
});

describe('Jump to page closes when a page is chosen', () => {
  it('closes on a click on a page and puts focus back on the opener', async () => {
    const user = userEvent.setup();
    render(<Pagination page={1} pageSize={50} total={150} buildHref={(p) => `/x?page=${p}`} />);
    const opener = screen.getByRole('button', { name: 'Jump to page' });
    await user.click(opener);
    await user.click(screen.getByRole('link', { name: '2' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('closes when a page is chosen with the keyboard', async () => {
    const user = userEvent.setup();
    render(<Pagination page={1} pageSize={50} total={150} buildHref={(p) => `/x?page=${p}`} />);
    await user.click(screen.getByRole('button', { name: 'Jump to page' }));
    screen.getByRole('link', { name: '3' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
