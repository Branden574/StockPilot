import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Policy sign-off (part 8): the dashboard layout draws the owed-policy banner
 * for a signed-in member, with the person and the organization its kept
 * answer is scoped to (review 8-web S3), and never for a platform admin: an
 * act-as (support) session is only ever a platform admin's, and the banner's
 * read must never run for one. A signed-out request never reaches it (the
 * context redirects first). The mocks are layout.prefs.test.tsx's.
 */

const who = vi.hoisted(() => ({ platformAdmin: false, signedOut: false }));

const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name in jar.cookies ? { name, value: jar.cookies[name] as string } : undefined,
  }),
  headers: async () => new Headers({ 'x-pathname': '/dashboard/inventory' }),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  usePathname: () => '/dashboard/inventory',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: { href: string; children: ReactNode; prefetch?: boolean } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  useLinkStatus: () => ({ pending: false }),
}));

// The shell's live services and overlays render nothing on the server that
// these tests read; stubbed so the real shell and the real sidebar render.
vi.mock('@/components/dashboard/topbar', () => ({ Topbar: () => <header /> }));
vi.mock('@/components/updates/update-center', () => ({ UpdateCenter: () => null }));
vi.mock('@/components/dashboard/command-palette-launcher', () => ({
  CommandPaletteLauncher: () => null,
}));
vi.mock('@/components/dashboard/keyboard-shortcuts', () => ({
  KeyboardShortcutsProvider: () => null,
}));
vi.mock('@/components/dashboard/nav-progress-bar', () => ({ NavProgressBar: () => null }));
vi.mock('@/components/perf/image-diagnostics', () => ({ ImageDiagnostics: () => null }));
vi.mock('@/components/realtime/permissions-realtime', () => ({ PermissionsRealtime: () => null }));
vi.mock('@/components/realtime/session-revocation-listener', () => ({
  SessionRevocationListener: () => null,
}));
vi.mock('@/components/realtime/inventory-realtime', () => ({ InventoryRealtime: () => null }));
vi.mock('@/components/activity-beacon', () => ({ ActivityBeacon: () => null }));
vi.mock('@/components/platform/impersonation-banner', () => ({ ImpersonationBanner: () => null }));
vi.mock('@/components/dashboard/mfa-required-banner', () => ({ MfaRequiredBanner: () => null }));
vi.mock('@/server/actions/org-switcher', () => ({ switchOrganizationAction: vi.fn() }));
vi.mock('@/lib/analytics', () => ({ identify: vi.fn() }));
vi.mock('@/lib/onboarding/tour-state-cache', () => ({ forgetTourState: vi.fn() }));

vi.mock('@/lib/auth/platform-admin', () => ({
  currentUserIsPlatformAdminFromRequestHeader: async () => who.platformAdmin,
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContextForLayout: async () => {
    if (who.signedOut) throw new Error('redirect:/signin');
    return {
    organizationId: 'org-1',
    organizationName: 'Org One',
    userId: 'u1',
    email: 'a@b.com',
    fullName: 'Ann Example',
    avatarUrl: null,
    role: 'owner',
    permissions: undefined,
    };
  },
  getSessionMemberships: async () => [
    { organizationId: 'org-1', name: 'Org One', logoUrl: null, role: 'owner' },
  ],
}));
vi.mock('@/lib/dashboard/request-cache', () => ({
  getOrgRowForRequest: async () => ({
    mfa_policy: 'optional',
    logo_url: null,
    terminology: null,
    nav_overrides: null,
    order_status_config: null,
  }),
  getMfaFactorsForRequest: async () => ({ userId: 'u1', factors: [] }),
  getWarehousesForRequest: async () => [{ id: 'wh-1', name: 'Main' }],
  getModulesForRequest: async () => new Set<string>(),
}));
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccessFor: async () => ({ hasAllAccess: true, readableIds: ['wh-1'] }),
}));
vi.mock('@/lib/warehouse-filter', () => ({ getActiveWarehouseFilterFor: async () => null }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: () => {
      throw new Error('the dashboard layout must not read a table for the shell preferences');
    },
    auth: {
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: 'aal2' },
          error: null,
        }),
      },
    },
  }),
}));

import DashboardLayout from './layout';

type AnyElement = ReactElement<Record<string, unknown>>;

/** Every element of a type, by its function name, anywhere in the tree the layout returns. */
function allByTypeName(node: unknown, name: string, out: AnyElement[] = []): AnyElement[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) allByTypeName(child, name, out);
    return out;
  }
  const el = node as AnyElement;
  const type = el.type as { name?: string } | string | undefined;
  if (typeof type === 'function' && (type as { name?: string }).name === name) out.push(el);
  allByTypeName(el.props?.children, name, out);
  return out;
}

beforeEach(() => {
  jar.cookies = {};
  who.platformAdmin = false;
  who.signedOut = false;
});

describe('the owed-policy banner in the dashboard layout', () => {
  it('a member: drawn once, scoped to this person and this organization', async () => {
    const tree = await DashboardLayout({ children: <p>page</p> });
    const banners = allByTypeName(tree, 'PolicyOwedBanner');
    expect(banners).toHaveLength(1);
    expect(banners[0]!.props).toEqual({ organizationId: 'org-1', userId: 'u1' });
  });

  it('a platform admin (the only kind of account an act-as session belongs to): not drawn, nothing read', async () => {
    who.platformAdmin = true;
    const tree = await DashboardLayout({ children: <p>page</p> });
    expect(allByTypeName(tree, 'PolicyOwedBanner')).toHaveLength(0);
  });

  it('signed out: the layout never renders, so neither does the banner', async () => {
    who.signedOut = true;
    await expect(DashboardLayout({ children: <p>page</p> })).rejects.toThrow('redirect:/signin');
  });
});
