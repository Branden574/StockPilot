import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_TERMINOLOGY, effectivePermissions } from '@stockpilot/core';

/**
 * The Organization settings page reads one organizations row and seeds every
 * editor from it. The labels editor saves the whole terminology object and
 * the PO terms editor saves the whole text, so editors seeded from defaults
 * while the row could not be read would write those defaults over what is
 * stored. An unreadable row shows the failed-read state and no editors.
 */

type Row = {
  terminology?: Record<string, string> | null;
  name?: string | null;
  logo_url?: string | null;
  po_terms?: string | null;
  timezone?: string | null;
};

const orgResult = vi.hoisted(() => ({
  current: {
    data: null as Row | null,
    error: null as { code: string; message: string } | null,
  },
}));
const READ_ERROR = { code: '08006', message: 'connection reset' };

const ctxHolder = vi.hoisted(() => ({
  role: 'owner' as string,
  permissions: undefined as Set<string> | undefined,
}));
const orgReads = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'user-1',
    role: ctxHolder.role,
    ...(ctxHolder.permissions ? { permissions: ctxHolder.permissions } : {}),
  })),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: (table: string) => {
      if (table !== 'organizations') throw new Error(`unexpected table ${table}`);
      orgReads.count += 1;
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => orgResult.current,
          }),
        }),
      };
    },
  }),
}));

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  useRouter: () => ({ refresh }),
  usePathname: () => '/dashboard/settings/organization',
}));

const reportError = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

const editorProps = vi.hoisted(() => ({
  logo: vi.fn(),
  name: vi.fn(),
  timezone: vi.fn(),
  terminology: vi.fn(),
  poTerms: vi.fn(),
}));
vi.mock('@/components/settings/org-logo-uploader', () => ({
  OrgLogoUploader: (p: Record<string, unknown>) => {
    editorProps.logo(p);
    return <div data-testid="org-logo-uploader" />;
  },
}));
vi.mock('@/components/settings/org-name-editor', () => ({
  OrgNameEditor: (p: Record<string, unknown>) => {
    editorProps.name(p);
    return <div data-testid="org-name-editor" />;
  },
}));
vi.mock('@/components/settings/org-timezone-editor', () => ({
  OrgTimezoneEditor: (p: Record<string, unknown>) => {
    editorProps.timezone(p);
    return <div data-testid="org-timezone-editor" />;
  },
}));
vi.mock('@/components/settings/terminology-editor', () => ({
  TerminologyEditor: (p: Record<string, unknown>) => {
    editorProps.terminology(p);
    return <div data-testid="terminology-editor" />;
  },
}));
vi.mock('@/components/settings/po-terms-editor', () => ({
  PoTermsEditor: (p: Record<string, unknown>) => {
    editorProps.poTerms(p);
    return <div data-testid="po-terms-editor" />;
  },
}));

import OrganizationSettingsPage from './page';

const EDITOR_IDS = [
  'org-logo-uploader',
  'org-name-editor',
  'org-timezone-editor',
  'terminology-editor',
  'po-terms-editor',
];

beforeEach(() => {
  vi.clearAllMocks();
  orgResult.current = { data: null, error: null };
  ctxHolder.role = 'owner';
  ctxHolder.permissions = undefined;
  orgReads.count = 0;
});

// Edit organization details (organization:update), as the warehouse and
// charter writers ask, beside the owner or admin role.
describe('organization settings access', () => {
  it.each(['owner', 'admin'] as const)('the default %s role gets the editors', async (role) => {
    ctxHolder.role = role;
    ctxHolder.permissions = effectivePermissions(role);
    render(await OrganizationSettingsPage());
    for (const id of EDITOR_IDS) expect(screen.getByTestId(id)).toBeInTheDocument();
    expect(orgReads.count).toBe(1);
  });

  it.each(['manager', 'staff', 'viewer'] as const)(
    'the default %s role is sent to Settings, nothing read',
    async (role) => {
      ctxHolder.role = role;
      ctxHolder.permissions = effectivePermissions(role);
      await expect(OrganizationSettingsPage()).rejects.toThrow('redirect:/dashboard/settings');
      expect(orgReads.count).toBe(0);
    },
  );

  it('an admin without organization:update (role-wide or per member) sees the forbidden panel, nothing read', async () => {
    ctxHolder.role = 'admin';
    ctxHolder.permissions = effectivePermissions('admin', [
      { permission: 'organization:update', granted: false },
    ]);
    render(await OrganizationSettingsPage());
    expect(screen.getByText(/Edit organization details/)).toBeInTheDocument();
    for (const id of EDITOR_IDS) expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    expect(orgReads.count).toBe(0);
  });
});

describe('organization settings read', () => {
  it('an unreadable row shows the failed-read state with Try again, never an editor', async () => {
    orgResult.current = { data: null, error: READ_ERROR };
    render(await OrganizationSettingsPage());
    expect(screen.getByText("We couldn't load this settings page")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
    for (const id of EDITOR_IDS) expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
    expect(editorProps.terminology).not.toHaveBeenCalled();
    expect(editorProps.poTerms).not.toHaveBeenCalled();
  });

  it('reports the failed read with its code', async () => {
    orgResult.current = { data: null, error: READ_ERROR };
    render(await OrganizationSettingsPage());
    expect(reportError).toHaveBeenCalledTimes(1);
    const [, context] = reportError.mock.calls[0] as unknown as [
      unknown,
      { tag: string; extra?: Record<string, unknown> },
    ];
    expect(context.tag).toBe('settings.organization.read_failed');
    expect(context.extra?.code).toBe('08006');
  });

  it('Try again asks the server for the page again', async () => {
    orgResult.current = { data: null, error: READ_ERROR };
    render(await OrganizationSettingsPage());
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('no row opens the editors with the defaults', async () => {
    orgResult.current = { data: null, error: null };
    render(await OrganizationSettingsPage());
    for (const id of EDITOR_IDS) expect(screen.getByTestId(id)).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load this settings page")).not.toBeInTheDocument();
    expect(editorProps.terminology.mock.calls[0]?.[0]).toMatchObject({
      current: DEFAULT_TERMINOLOGY,
    });
    expect(editorProps.poTerms.mock.calls[0]?.[0]).toMatchObject({ current: null });
    expect(editorProps.name.mock.calls[0]?.[0]).toMatchObject({ current: '' });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a stored row opens the editors with its own values', async () => {
    orgResult.current = {
      data: {
        terminology: { charter_singular: 'Campus', charter_plural: 'Campuses' },
        name: 'Example Co',
        logo_url: null,
        po_terms: 'Net 30. Example terms.',
        timezone: 'America/Denver',
      },
      error: null,
    };
    render(await OrganizationSettingsPage());
    expect(editorProps.terminology.mock.calls[0]?.[0]).toMatchObject({
      current: { ...DEFAULT_TERMINOLOGY, charter_singular: 'Campus', charter_plural: 'Campuses' },
    });
    expect(editorProps.poTerms.mock.calls[0]?.[0]).toMatchObject({
      current: 'Net 30. Example terms.',
    });
    expect(editorProps.name.mock.calls[0]?.[0]).toMatchObject({ current: 'Example Co' });
    expect(editorProps.timezone.mock.calls[0]?.[0]).toMatchObject({
      current: 'America/Denver',
    });
  });
});

describe('logo help text', () => {
  it('names where the logo really shows and never promises it on emails', async () => {
    render(await OrganizationSettingsPage());
    expect(
      screen.getByText(
        'Square or wordmark, max 5 MB. Shown in the sidebar, on printed orders and shared order links.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Shown in the sidebar and on outbound emails/),
    ).not.toBeInTheDocument();
  });
});
