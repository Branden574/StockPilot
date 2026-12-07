import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * "Security details" in a member's actions menu (S5-R2a, T1): a link to the
 * member's security details on the organization's page, read only. It is
 * never prefetched (opening the view writes a viewed_org row), it runs no
 * action, and it is offered only when the row hands its address. The menu's
 * other items are user-actions-menu.test.tsx's.
 */

const h = vi.hoisted(() => ({
  disable: vi.fn(),
  reenable: vi.fn(),
  reset: vi.fn(),
  orderItemsAccess: vi.fn(),
}));

vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: React.forwardRef(function LinkStub(
      {
        href,
        prefetch,
        children,
        ...rest
      }: {
        href: string;
        prefetch?: boolean | null;
        children?: ReactNode;
      } & AnchorHTMLAttributes<HTMLAnchorElement>,
      ref: React.Ref<HTMLAnchorElement>,
    ) {
      return React.createElement(
        'a',
        { href, ref, 'data-prefetch': String(prefetch), ...rest },
        children,
      );
    }),
  };
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: vi.fn(async () => true), modal: null }),
}));
vi.mock('@/server/actions/platform/users', () => ({
  disableUserAccountAction: (...a: unknown[]) => h.disable(...a),
  reenableUserAccountAction: (...a: unknown[]) => h.reenable(...a),
  sendUserPasswordResetAction: (...a: unknown[]) => h.reset(...a),
}));
vi.mock('@/server/actions/platform/permission-exceptions', () => ({
  setOrderItemsAccessAction: (...a: unknown[]) => h.orderItemsAccess(...a),
}));

import { UserActionsMenu } from './user-actions-menu';

const USER_ID = '0e000000-0000-4000-8000-0000000000b1';
const ORG = '0e000000-0000-4000-8000-000000000001';
const HREF = `/platform/orgs/${ORG}?tab=security&member=${USER_ID}`;

// Radix DropdownMenu leans on Pointer Capture, absent in happy-dom.
beforeAll(() => {
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {};
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
});

async function openMenu(securityDetailsHref?: string | null) {
  render(
    <UserActionsMenu
      userId={USER_ID}
      email="riley@example.test"
      disabledAt={null}
      protectedAdmin={false}
      securityDetailsHref={securityDetailsHref}
    />,
  );
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(screen.getByRole('button', { name: /user actions/i }));
  await screen.findByRole('menu');
  return user;
}

describe('UserActionsMenu: Security details', () => {
  it("a link to the member's security details, first in the menu, never prefetched", async () => {
    await openMenu(HREF);
    const item = screen.getByRole('menuitem', { name: 'Security details' });
    expect(item.tagName).toBe('A');
    expect(item).toHaveAttribute('href', HREF);
    expect(item).toHaveAttribute('data-prefetch', 'false');
    expect(screen.getAllByRole('menuitem')[0]).toBe(item);
  });

  it('choosing it runs no action', async () => {
    const user = await openMenu(HREF);
    await user.click(screen.getByRole('menuitem', { name: 'Security details' }));
    expect(h.disable).not.toHaveBeenCalled();
    expect(h.reenable).not.toHaveBeenCalled();
    expect(h.reset).not.toHaveBeenCalled();
    expect(h.orderItemsAccess).not.toHaveBeenCalled();
  });

  it('not offered when the row hands no address', async () => {
    await openMenu(null);
    expect(screen.queryByRole('menuitem', { name: 'Security details' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /password reset/i })).toBeInTheDocument();
  });
});
