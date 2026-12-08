import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { shellAccessFilter, type ShellAccess } from '@/lib/navigation/shell-access';

import { DemoScenarios } from './demo-scenarios';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

/** The modules the five pages ask for, all switched on. */
const MODULES = ['orders', 'po_imports', 'ai'];
const as = (role: ShellAccess['role'], enabledModules: string[] = MODULES) =>
  shellAccessFilter({ role, enabledModules });

const hrefs = () => screen.getAllByRole('link').map((a) => a.getAttribute('href'));

const SENTENCE =
  'This organization is sample data — try anything, break nothing. Guided scenarios:';

/** The Demo Co scenario card: its name, its words, and the guided links a member can open. */
describe('DemoScenarios', () => {
  it('an owner: the labelled section, its heading, its sentence and the five ?tour= links', () => {
    render(<DemoScenarios canOpen={as('owner')} />);
    expect(screen.getByRole('region', { name: 'Demo scenarios' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Explore the demo' })).toBeInTheDocument();
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
    expect(hrefs()).toEqual([
      '/dashboard/inventory/new?tour=new-item-form',
      '/dashboard/purchase-orders/imports?tour=po-imports',
      '/dashboard/orders/new?tour=order-create',
      '/dashboard/settings?tour=settings-hub',
      '/dashboard/ai?tour=ai-assistant',
    ]);
    expect(screen.getByRole('link', { name: /Fulfill an order/ })).toHaveTextContent(
      'Start an order →',
    );
  });

  it('a view-only member: no New item, PO imports or AI assistant link; the same sentence', () => {
    render(<DemoScenarios canOpen={as('viewer')} />);
    expect(hrefs()).toEqual([
      '/dashboard/orders/new?tour=order-create',
      '/dashboard/settings?tour=settings-hub',
    ]);
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
  });

  it('staff: every link but PO imports', () => {
    render(<DemoScenarios canOpen={as('staff')} />);
    expect(hrefs()).toEqual([
      '/dashboard/inventory/new?tour=new-item-form',
      '/dashboard/orders/new?tour=order-create',
      '/dashboard/settings?tour=settings-hub',
      '/dashboard/ai?tour=ai-assistant',
    ]);
  });

  it('a module that is off: its link is not offered, to an owner either', () => {
    render(<DemoScenarios canOpen={as('owner', ['po_imports', 'ai'])} />);
    expect(hrefs()).not.toContain('/dashboard/orders/new?tour=order-create');
    expect(hrefs()).toHaveLength(4);
  });

  it('asks about the page each link opens', () => {
    const canOpen = vi.fn((_href: string) => true);
    render(<DemoScenarios canOpen={canOpen} />);
    expect(canOpen.mock.calls.map(([href]) => href)).toEqual([
      '/dashboard/inventory/new',
      '/dashboard/purchase-orders/imports',
      '/dashboard/orders/new',
      '/dashboard/settings',
      '/dashboard/ai',
    ]);
  });

  it('no link left: the card is not drawn', () => {
    const { container } = render(<DemoScenarios canOpen={() => false} />);
    expect(container).toBeEmptyDOMElement();
  });
});
