import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

// ── next/navigation: notFound must THROW (never render), useRouter is what
// every nested client component (AssignOwnerSelect, ShareLinkPanel,
// MaintenanceNotesPanel, detail-client's wrappers) calls on mount. ──────────
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('notFound');
  }),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

// ── module gate, mirroring the list page's own test idiom ──────────────────
const moduleAccess = vi.hoisted(() => ({ current: { enabled: true, canManage: false } }));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async () => moduleAccess.current),
}));
const moduleNotEnabledProps = vi.fn();
vi.mock('@/components/dashboard/module-not-enabled', () => ({
  ModuleNotEnabled: (props: Record<string, unknown>) => {
    moduleNotEnabledProps(props);
    return <div data-testid="module-not-enabled" />;
  },
}));

// ── ServiceError must be a REAL-shaped class (code + message) so the page's
// `e instanceof ServiceError` / `e.code === 'not_found'` checks work exactly
// as they do in production — same idiom as po-detail-destination.test.tsx /
// auditor-read-gates.test.tsx. withContext is the seam every persona test
// configures per-case. ──────────────────────────────────────────────────────
vi.mock('@/server/services/context', () => ({
  ServiceError: class ServiceError extends Error {
    constructor(
      public code: string,
      message: string,
    ) {
      super(message);
      this.name = 'ServiceError';
    }
  },
  withContext: vi.fn(),
}));

const get = vi.fn();
const listNotes = vi.fn();
const emailInput = vi.fn();
const listTimelineEvents = vi.fn();
vi.mock('@/server/services/maintenance-requests', () => ({ MaintenanceRequestsService: vi.fn() }));

const signedViewUrls = vi.fn();
const photosNotLoaded = { count: 0 };
vi.mock('@/server/services/maintenance-attachments', () => ({ MaintenanceAttachmentsService: vi.fn() }));

const getActiveLinkStatus = vi.fn();
const ensureDraftLink = vi.fn();
const issueLink = vi.fn();
// The page reads getLinkState; the shipped tests wire the live part through
// getActiveLinkStatus.
const getLinkState = vi.fn(async (id: string) => ({ live: (await getActiveLinkStatus(id)) ?? null, revoked: false }));
// Only the CLASS is mocked (getActiveLinkStatus is wired per-test below) —
// maintenanceShareLinksEnabled stays the REAL implementation, which reads
// `ctx.supabase`'s own 'organization_modules.select' canning, the exact
// org-setting read this page used to duplicate locally before Task 4 lifted
// it into this shared module.
vi.mock('@/server/services/maintenance-share-links', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/services/maintenance-share-links')>();
  return { ...actual, MaintenanceShareLinksService: vi.fn() };
});

// Every server action any nested client component might call — none of
// these fire on a plain render, but importing the REAL module would pull in
// `server-only`-guarded services under happy-dom (same reason
// maintenance-review.test.tsx mocks recordMaintenanceDraftOpenedAction).
vi.mock('@/server/actions/maintenance-requests', () => ({
  createMaintenanceRequestAction: vi.fn(async () => ({ ok: true })),
  updateMaintenanceRequestAction: vi.fn(async () => ({ ok: true })),
  archiveMaintenanceRequestAction: vi.fn(async () => ({ ok: true })),
  cancelMaintenanceRequestAction: vi.fn(async () => ({ ok: true })),
  assignMaintenanceOwnerAction: vi.fn(async () => ({ ok: true })),
  addMaintenanceNoteAction: vi.fn(async () => ({ ok: true, id: 'note-1' })),
  recordMaintenanceDraftOpenedAction: vi.fn(async () => ({ ok: true, openCount: 0 })),
  revokeMaintenanceShareLinkAction: vi.fn(async () => ({ ok: true })),
}));

import { ServiceError, withContext } from '@/server/services/context';
import { MaintenanceAttachmentsService } from '@/server/services/maintenance-attachments';
import { MaintenanceRequestsService } from '@/server/services/maintenance-requests';
import { MaintenanceShareLinksService } from '@/server/services/maintenance-share-links';
import { checkModuleAccess } from '@/lib/modules/module-gate';

import MaintenanceRequestDetailPage from './page';

const VALID_ID = '11111111-1111-1111-1111-111111111111';
const BAD_ID = 'not-a-uuid';

/** Every field of the REAL MaintenanceRequestDetail interface, matching
 *  maintenance-review.test.tsx's own fixture convention — a future
 *  rename/removal breaks this fixture, not just an inference. */
function detailFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: VALID_ID,
    requestNumber: 42,
    createdAt: '2026-08-01T12:00:00.000Z',
    subject: 'AC not working in Room 204',
    status: 'saved',
    priority: 'high',
    category: 'Heating or air conditioning',
    siteName: 'Warehouse A Delivery',
    requesterName: 'Jane Smith',
    requesterUserId: 'other-user',
    photoCount: 0,
    draftOpened: false,
    localOwnerUserId: null,
    description: 'Warm air only.',
    requesterEmail: 'jane@example.com',
    requesterPhone: null,
    charterId: null,
    warehouseId: null,
    building: null,
    roomOrArea: null,
    department: null,
    accessInstructions: null,
    relatedItemId: null,
    relatedOrderRequestId: null,
    relatedRentalId: null,
    relatedLocationId: null,
    outlookDraftOpenedAt: null,
    outlookDraftOpenCount: 0,
    archivedAt: null,
    cancelledAt: null,
    // Maintenance Resolved (spec §1.1) detail fields — real, non-optional
    // members of MaintenanceRequestDetail (server/services/maintenance-
    // requests.ts) as of Task 4.
    resolvedAt: null,
    resolvedByName: null,
    resolutionNote: null,
    updatedAt: '2026-08-01T12:00:00.000Z',
    ...overrides,
  };
}

function buildCtx(
  opts: { userId?: string; permissions?: string[]; membersData?: unknown[]; settings?: Record<string, unknown> } = {},
) {
  const stub = makeSupabaseStub({
    'organization_modules.select': { data: { settings: opts.settings ?? {} }, error: null },
    'organization_members.select': { data: opts.membersData ?? [], error: null },
  });
  return makeServiceContext(stub.client, {
    userId: opts.userId ?? 'u-1',
    permissions: new Set(opts.permissions ?? []),
  });
}

function args(searchParams: Record<string, string> = {}) {
  return { params: Promise.resolve({ id: VALID_ID }), searchParams: Promise.resolve(searchParams) };
}

beforeEach(() => {
  vi.clearAllMocks();
  moduleAccess.current = { enabled: true, canManage: false };
  get.mockReset();
  listNotes.mockReset();
  emailInput.mockReset();
  signedViewUrls.mockReset();
  photosNotLoaded.count = 0;
  getActiveLinkStatus.mockReset();
  ensureDraftLink.mockReset();
  issueLink.mockReset();
  listTimelineEvents.mockReset();

  get.mockResolvedValue(detailFixture());
  listNotes.mockResolvedValue([]);
  signedViewUrls.mockResolvedValue([]);
  listTimelineEvents.mockResolvedValue([]);
  // The real emailInput() returns { content, emailRouting } since per-org
  // email routing (migration 0337); routing resolves 'valid' with the
  // compiled sample pair, standing in for a configured org's stored routing,
  // so every existing pin stays on pre-feature behavior.
  emailInput.mockImplementation(async (_id: string, opts: { shareUrl: string | null }) => ({
    content: {
      requestNumber: 'MR-2026-000042',
      subject: 'AC not working in Room 204',
      description: 'Warm air only.',
      category: 'Heating or air conditioning',
      priority: 'high',
      submittedAtDisplay: 'Aug 1, 2026',
      requesterName: 'Jane Smith',
      requesterEmail: 'jane@example.com',
      requesterPhone: null,
      siteName: 'Warehouse A Delivery',
      department: null,
      building: null,
      roomOrArea: null,
      accessInstructions: null,
      relatedItem: null,
      relatedOrder: null,
      relatedRental: null,
      photoCount: 0,
      shareUrl: opts.shareUrl,
    },
    emailRouting: {
      state: 'valid',
      recipients: {
        to: 'wh-a@sampleorg.test',
        cc: 'jstone@site1.test',
        toName: 'Warehouse A Delivery',
        ccName: 'Jordan Stone',
      },
    },
  }));

  vi.mocked(MaintenanceRequestsService).mockImplementation(function () {
    return { get, listNotes, emailInput, listTimelineEvents } as unknown as InstanceType<
      typeof MaintenanceRequestsService
    >;
  });
  vi.mocked(MaintenanceAttachmentsService).mockImplementation(function () {
    // viewPhotos answers the photos these tests hand signedViewUrls, and how
    // many could not be loaded (B110; none unless a test says so).
    return {
      viewPhotos: async (id: string) => ({
        photos: await signedViewUrls(id),
        notLoadedCount: photosNotLoaded.count,
      }),
    } as unknown as InstanceType<typeof MaintenanceAttachmentsService>;
  });
  vi.mocked(MaintenanceShareLinksService).mockImplementation(function () {
    return { getLinkState, ensureDraftLink, issueLink } as unknown as InstanceType<typeof MaintenanceShareLinksService>;
  });
  vi.mocked(withContext).mockResolvedValue(buildCtx() as never);
});

describe('RSC param safety (recurring pattern #1 / Task 8 forward requirement)', () => {
  it('a malformed id calls notFound() before checkModuleAccess or any service call — never renders, never 500s', async () => {
    await expect(
      MaintenanceRequestDetailPage({ params: Promise.resolve({ id: BAD_ID }), searchParams: Promise.resolve({}) }),
    ).rejects.toThrow('notFound');
    expect(checkModuleAccess).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('a well-formed id the caller cannot see (get() throws not_found) calls notFound(), never an error-boundary crash', async () => {
    get.mockRejectedValueOnce(new ServiceError('not_found', 'Maintenance request not found'));
    await expect(MaintenanceRequestDetailPage(args())).rejects.toThrow('notFound');
  });

  it('a non-not_found ServiceError from get() propagates instead of becoming notFound', async () => {
    get.mockRejectedValueOnce(new ServiceError('internal_error', 'boom'));
    await expect(MaintenanceRequestDetailPage(args())).rejects.toThrow('boom');
  });
});

describe('module gate', () => {
  it('refuses the page (renders ModuleNotEnabled) without ever calling get() when the module is disabled', async () => {
    moduleAccess.current = { enabled: false, canManage: true };
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByTestId('module-not-enabled')).toBeInTheDocument();
    expect(get).not.toHaveBeenCalled();
    expect(moduleNotEnabledProps).toHaveBeenCalledWith(
      expect.objectContaining({ moduleId: 'maintenance_requests', canManage: true }),
    );
  });
});

describe('internal notes gating (brief §5/§23 — manage-only, never a requester)', () => {
  it('a requester (submit only, no manage) never triggers listNotes and never sees the notes panel', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1' }));
    render(await MaintenanceRequestDetailPage(args()));
    expect(listNotes).not.toHaveBeenCalled();
    expect(screen.queryByText('Internal StockPilot notes')).not.toBeInTheDocument();
  });

  it('a read_all-only viewer (not the requester, not manage) also never triggers listNotes or sees notes', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'viewer-1', permissions: ['maintenance_requests:read_all'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    render(await MaintenanceRequestDetailPage(args()));
    expect(listNotes).not.toHaveBeenCalled();
    expect(screen.queryByText('Internal StockPilot notes')).not.toBeInTheDocument();
  });

  it('a manage-holder triggers listNotes and sees the resolved notes', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({
        userId: 'mgr-1',
        permissions: ['maintenance_requests:manage'],
        membersData: [{ user_id: 'mgr-1', user: { id: 'mgr-1', full_name: 'Jordan Stone', email: 'jordan@example.org' } }],
      }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    listNotes.mockResolvedValueOnce([
      { id: 'n1', authorUserId: 'mgr-1', body: 'Ordered a replacement part.', createdAt: '2026-08-01T00:00:00.000Z' },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    expect(listNotes).toHaveBeenCalledWith(VALID_ID);
    expect(screen.getByText('Internal StockPilot notes')).toBeInTheDocument();
    expect(screen.getByText('Ordered a replacement part.')).toBeInTheDocument();
  });
});

describe('the side panel', () => {
  it('is named "Request details"', async () => {
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByRole('complementary', { name: 'Request details' })).toBeInTheDocument();
  });
});

describe('share-link status read degrades gracefully (Task 10 I3 / Task 11 adjudication; mig 0330 — no render-time mint)', () => {
  it('a read_all-only viewer of a foreign request still gets a working page when getActiveLinkStatus refuses', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'viewer-1', permissions: ['maintenance_requests:read_all'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    signedViewUrls.mockResolvedValueOnce([
      { id: 'p1', originalFilename: 'ac.jpg', url: 'https://signed/ac.jpg', thumbUrl: null, width: 800, height: 600 },
    ]);
    getActiveLinkStatus.mockRejectedValueOnce(
      new ServiceError('forbidden', 'Missing permission: maintenance_requests:manage'),
    );

    // The read must not fail — this is the exact mutation self-check named
    // in this task: "fail the whole page when the status read is refused".
    render(await MaintenanceRequestDetailPage(args()));

    expect(emailInput).toHaveBeenCalledWith(VALID_ID, { shareUrl: null });
    // Not a manager — the ShareLinkPanel affordance is not mounted for this
    // viewer at all, independent of the mint outcome.
    expect(screen.queryByText('Photo share link')).not.toBeInTheDocument();
  });

  it('a non-ServiceError failure from getActiveLinkStatus propagates instead of silently degrading', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'viewer-1', permissions: ['maintenance_requests:read_all'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    signedViewUrls.mockResolvedValueOnce([
      { id: 'p1', originalFilename: 'ac.jpg', url: 'https://signed/ac.jpg', thumbUrl: null, width: 800, height: 600 },
    ]);
    getActiveLinkStatus.mockRejectedValueOnce(new Error('boom'));
    await expect(MaintenanceRequestDetailPage(args())).rejects.toThrow('boom');
  });

  it('never reads share-link status when the request has zero photos', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture());
    signedViewUrls.mockResolvedValueOnce([]);
    render(await MaintenanceRequestDetailPage(args()));
    expect(getActiveLinkStatus).not.toHaveBeenCalled();
  });

  it('REQUIREMENT — rendering makes no link and puts no address in the page: a manage-holder with photos sees the panel, emailInput gets shareUrl null, and no /m/ URL exists anywhere in the page HTML', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture());
    signedViewUrls.mockResolvedValueOnce([
      { id: 'p1', originalFilename: 'ac.jpg', url: 'https://signed/ac.jpg', thumbUrl: null, width: 800, height: 600 },
    ]);
    getActiveLinkStatus.mockResolvedValueOnce({ expiresAt: '2027-01-01T00:00:00.000Z', canShow: true });
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByText('Photo share link')).toBeInTheDocument();
    expect(ensureDraftLink).not.toHaveBeenCalled();
    expect(issueLink).not.toHaveBeenCalled();
    expect(emailInput).toHaveBeenCalledWith(VALID_ID, { shareUrl: null });
    expect(document.body.innerHTML).not.toContain('/m/');
    // A live link whose address can be shown: the explicit Get link button.
    expect(screen.getByRole('button', { name: 'Get link' })).toBeInTheDocument();
  });

  it('ruling 3b + round 3 item 4 — links switched off: the card says so, offers nothing that makes a link, and a manager can still Revoke the live link', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({
        userId: 'mgr-1',
        permissions: ['maintenance_requests:manage'],
        settings: { includeShareLinksInEmail: false },
      }) as never,
    );
    get.mockResolvedValueOnce(detailFixture());
    signedViewUrls.mockResolvedValueOnce([
      { id: 'p1', originalFilename: 'ac.jpg', url: 'https://signed/ac.jpg', thumbUrl: null, width: 800, height: 600 },
    ]);
    getLinkState.mockResolvedValueOnce({ live: { expiresAt: '2027-06-01T00:00:00.000Z', canShow: true }, revoked: false });
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByText(/Photo share links are switched off in maintenance settings/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create link|Get link|Replace link/ })).not.toBeInTheDocument();
    expect(getLinkState).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('/m/');
  });

  it('round 3 item 4 — links switched off: a requester gets no link state read and no Revoke', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({
        userId: 'u-1',
        permissions: ['maintenance_requests:submit'],
        settings: { includeShareLinksInEmail: false },
      }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1' }));
    signedViewUrls.mockResolvedValueOnce([
      { id: 'p1', originalFilename: 'ac.jpg', url: 'https://signed/ac.jpg', thumbUrl: null, width: 800, height: 600 },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByText(/Photo share links are switched off in maintenance settings/)).toBeInTheDocument();
    expect(getLinkState).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
  });

  it("after a manager's revoke the requester is told drafts carry no photos link, with no button to turn it back on", async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1' }));
    signedViewUrls.mockResolvedValueOnce([
      { id: 'p1', originalFilename: 'ac.jpg', url: 'https://signed/ac.jpg', thumbUrl: null, width: 800, height: 600 },
    ]);
    getLinkState.mockResolvedValueOnce({ live: null, revoked: true });
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByText(/A manager revoked the share link/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create/ })).not.toBeInTheDocument();
  });
});

describe('share-link affordance tier (fix wave Important 2 — issueLink admits the owning requester, so the panel must too)', () => {
  it('Minor fold-in: the owning requester with photos sees the panel (Replace for a live link that cannot be shown), never Revoke', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1' }));
    signedViewUrls.mockResolvedValueOnce([
      { id: 'p1', originalFilename: 'ac.jpg', url: 'https://signed/ac.jpg', thumbUrl: null, width: 800, height: 600 },
    ]);
    getActiveLinkStatus.mockResolvedValueOnce({ expiresAt: '2027-01-01T00:00:00.000Z' });
    render(await MaintenanceRequestDetailPage(args()));

    expect(getActiveLinkStatus).toHaveBeenCalledWith(VALID_ID);
    expect(emailInput).toHaveBeenCalledWith(VALID_ID, { shareUrl: null });
    expect(screen.getByText('Photo share link')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace link' })).toBeInTheDocument();
    // MUTATION GUARD (3): a non-manage owning requester must never see
    // Revoke — revoke() (maintenance-share-links.ts) is genuinely
    // manage-only server-side, so a Revoke button here would only 403.
    expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
  });

  it('a manage-holder still sees BOTH Replace and Revoke (unchanged tier)', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    signedViewUrls.mockResolvedValueOnce([
      { id: 'p1', originalFilename: 'ac.jpg', url: 'https://signed/ac.jpg', thumbUrl: null, width: 800, height: 600 },
    ]);
    getActiveLinkStatus.mockResolvedValueOnce({ expiresAt: '2027-01-01T00:00:00.000Z' });
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByRole('button', { name: 'Replace link' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
  });

  it('a read_all-only non-owner sees no panel at all, even when a link happens to resolve for someone else\'s request', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'viewer-1', permissions: ['maintenance_requests:read_all'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    signedViewUrls.mockResolvedValueOnce([
      { id: 'p1', originalFilename: 'ac.jpg', url: 'https://signed/ac.jpg', thumbUrl: null, width: 800, height: 600 },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.queryByText('Photo share link')).not.toBeInTheDocument();
  });
});

describe('StockPilot activity timeline honesty sweep (brief §20/§23)', () => {
  const FORBIDDEN = [
    'Ticket created',
    'Request submitted to Zendesk',
    'Warehouse A notified',
    'Ticket assigned',
    'Email sent',
    'Zendesk comment',
  ];

  it('shows only real StockPilot rows — draft-opened xN, owner assigned, archived — and never a forbidden phrase', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(
      detailFixture({
        outlookDraftOpenedAt: '2026-08-02T00:00:00.000Z',
        outlookDraftOpenCount: 3,
        localOwnerUserId: 'mgr-1',
        archivedAt: '2026-08-03T00:00:00.000Z',
        status: 'archived',
      }),
    );
    render(await MaintenanceRequestDetailPage(args()));

    expect(screen.getByText('StockPilot activity')).toBeInTheDocument();
    expect(screen.getByText('Request saved')).toBeInTheDocument();
    expect(screen.getByText(/Outlook draft opened/)).toBeInTheDocument();
    expect(screen.getByText(/×3/)).toBeInTheDocument();
    expect(screen.getByText('Local owner assigned')).toBeInTheDocument();
    expect(screen.getByText('Request archived')).toBeInTheDocument();

    // Sweep the WHOLE document body (Task 14's lesson: a portalled dialog
    // can hide banned copy from a container-scoped check).
    for (const banned of FORBIDDEN) {
      expect(document.body.textContent).not.toContain(banned);
    }
    // A named person notified, whatever the name.
    expect(document.body.textContent).not.toMatch(/\b[A-Z][a-z]+ notified\b/);
  });

  it('a cancelled request shows "Request cancelled", never "Request archived"', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(
      detailFixture({ requesterUserId: 'u-1', cancelledAt: '2026-08-04T00:00:00.000Z', status: 'cancelled' }),
    );
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByText('Request cancelled')).toBeInTheDocument();
    expect(screen.queryByText('Request archived')).not.toBeInTheDocument();
  });

  it('a fresh request with no draft/owner/close events shows only "Request saved"', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1' }));
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByText('Request saved')).toBeInTheDocument();
    expect(screen.queryByText(/Outlook draft opened/)).not.toBeInTheDocument();
    expect(screen.queryByText('Local owner assigned')).not.toBeInTheDocument();
    expect(screen.queryByText('Request archived')).not.toBeInTheDocument();
    expect(screen.queryByText('Request cancelled')).not.toBeInTheDocument();
  });
});

describe('activity timeline — audit-log driven rows (fix wave Important 1)', () => {
  it('renders a "Photo uploaded" row per attachment_added event, with its real timestamp — never the previous "unobtainable" justification', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture());
    listTimelineEvents.mockResolvedValueOnce([
      { event: 'maintenance_request.attachment_added', createdAt: '2026-08-01T13:00:00.000Z', extra: {} },
      { event: 'maintenance_request.attachment_added', createdAt: '2026-08-01T14:00:00.000Z', extra: {} },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    expect(listTimelineEvents).toHaveBeenCalledWith(VALID_ID);
    expect(screen.getAllByText('Photo uploaded')).toHaveLength(2);
  });

  it('renders a REAL timestamp on "Local owner assigned" from the owner_assigned event — never the previous em-dash placeholder', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ localOwnerUserId: 'mgr-1' }));
    listTimelineEvents.mockResolvedValueOnce([
      { event: 'maintenance_request.owner_assigned', createdAt: '2026-08-02T00:00:00.000Z', extra: {} },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    const row = screen.getByText('Local owner assigned').closest('div');
    expect(row?.textContent).not.toContain('—');
  });

  it('takes the MOST RECENT owner_assigned event when the owner was reassigned more than once', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ localOwnerUserId: 'mgr-1' }));
    listTimelineEvents.mockResolvedValueOnce([
      { event: 'maintenance_request.owner_assigned', createdAt: '2026-01-01T00:00:00.000Z', extra: {} },
      { event: 'maintenance_request.owner_assigned', createdAt: '2026-08-02T00:00:00.000Z', extra: {} },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    // formatRelative renders a relative string, not the raw ISO stamp — the
    // MUTATION-relevant assertion is ONE row, not two duplicated ones, and
    // it must not fall back to the em-dash placeholder.
    const row = screen.getByText('Local owner assigned').closest('div');
    expect(row?.textContent).not.toContain('—');
  });

  it('an event type NOT on the allow-list never renders — the page only ever recognizes attachment_added and owner_assigned', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture());
    // The service itself allow-lists at the query AND the JS-filter layer
    // (maintenance-requests.test.ts pins both), so this array is not
    // achievable from a real call — this test instead proves the PAGE has
    // its own independent, second allow-list: even handed a disallowed
    // event directly (as if the service's own guard were ever bypassed),
    // the page must not render anything for it.
    listTimelineEvents.mockResolvedValueOnce([
      { event: 'maintenance_request.note_added', createdAt: '2026-08-01T00:00:00.000Z', extra: {} },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.queryByText('Photo uploaded')).not.toBeInTheDocument();
    // Substring check on the whole body — a raw event-kind fallback (e.g.
    // literally rendering `ev.event`) would produce a text node CONTAINING
    // "note_added" even though it isn't an exact match for it, so an exact
    // getByText('note_added') alone would miss that mutation.
    expect(document.body.textContent).not.toContain('note_added');
    // "Request saved" is the only row a fresh request (no draft/owner/close
    // events) should show — an unlisted event must add NO extra row at all.
    expect(screen.getByText('Request saved')).toBeInTheDocument();
  });

  it('never fetches the timeline in ?review=1 mode', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1' }));
    render(await MaintenanceRequestDetailPage(args({ review: '1' })));
    expect(listTimelineEvents).not.toHaveBeenCalled();
  });
});

describe('?review=1 mode (Task 13 post-save redirect target)', () => {
  it('renders MaintenanceReview in place of the two-column detail layout', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1' }));
    render(await MaintenanceRequestDetailPage(args({ review: '1' })));
    expect(screen.getByText('Review maintenance request')).toBeInTheDocument();
    expect(screen.queryByText('StockPilot activity')).not.toBeInTheDocument();
  });
});

describe('archive/cancel affordance gating', () => {
  it('the owning requester sees Cancel but not Archive', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1' }));
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByRole('button', { name: 'Cancel request' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
  });

  it('a manage-holder who is not the requester sees Archive but not Cancel', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByRole('button', { name: 'Archive' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel request' })).not.toBeInTheDocument();
  });

  it('a closed request shows neither button', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit', 'maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1', archivedAt: '2026-08-03T00:00:00.000Z' }));
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel request' })).not.toBeInTheDocument();
  });
});

// B104: the photo panel offers Remove only to whoever the server lets remove
// (MaintenanceAttachmentsService.remove): the request's requester or a holder
// of maintenance_requests:manage. A manager whose manage permission is
// switched off still sees the photos of other members' requests (read_all).
describe('photo Remove affordance (B104): the requester or a manage holder', () => {
  async function openRequestPhotos(
    viewer: { userId: string; permissions: string[] },
    requesterUserId: string,
  ) {
    vi.mocked(withContext).mockResolvedValue(buildCtx(viewer) as never);
    get.mockResolvedValueOnce(detailFixture({ requesterUserId }));
    signedViewUrls.mockResolvedValueOnce([
      {
        id: 'p1',
        originalFilename: 'leak.jpg',
        url: 'https://signed/leak.jpg',
        thumbUrl: null,
        kind: 'requester',
      },
    ]);
    getActiveLinkStatus.mockResolvedValueOnce(null);
    render(await MaintenanceRequestDetailPage(args()));
    return screen.getByText('Photos (1)').closest('section') as HTMLElement;
  }

  it("a manager whose manage permission is switched off sees another member's photo with no Remove", async () => {
    const section = await openRequestPhotos(
      {
        userId: 'mgr-2',
        permissions: ['maintenance_requests:submit', 'maintenance_requests:read_all'],
      },
      'someone-else',
    );
    expect(within(section).getByRole('button', { name: 'View leak.jpg' })).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: 'Remove leak.jpg' })).toBeNull();
  });

  it.each([
    ['the requester', { userId: 'u-1', permissions: ['maintenance_requests:submit'] }, 'u-1'],
    [
      'a manage holder who did not file the request',
      {
        userId: 'mgr-1',
        permissions: [
          'maintenance_requests:submit',
          'maintenance_requests:read_all',
          'maintenance_requests:manage',
        ],
      },
      'someone-else',
    ],
  ])('%s keeps Remove', async (_who, viewer, requesterUserId) => {
    const section = await openRequestPhotos(viewer, requesterUserId);
    expect(within(section).getByRole('button', { name: 'Remove leak.jpg' })).toBeInTheDocument();
  });
});

// Maintenance Resolved (Task 7 Step 1 test 9) — the full gating matrix from
// the brief. `closed` on the page now widens to include `resolvedAt`;
// `showArchive` narrows to `!detail.archivedAt` only (D1 re-bucket — Archive
// stays available on resolved AND cancelled rows).
describe('Maintenance Resolved — button-visibility matrix (Task 7 Step 1 test 9)', () => {
  it('resolved + manage: Archive visible, Resolve absent, Cancel absent (D1 re-bucket)', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(
      detailFixture({
        requesterUserId: 'someone-else',
        status: 'resolved',
        resolvedAt: '2026-08-05T00:00:00.000Z',
        resolvedByName: 'Dana Keeler',
        resolutionNote: 'Fixed it.',
      }),
    );
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByRole('button', { name: 'Archive' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel request' })).not.toBeInTheDocument();
  });

  it('open + manage (not the owning requester): Resolve + Archive show, no Cancel', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel request' })).not.toBeInTheDocument();
  });

  it('open + manage-holder who is ALSO the owning requester: Resolve + Archive + Cancel all show (the matrix\'s "unless owner")', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({
        userId: 'u-1',
        permissions: ['maintenance_requests:manage', 'maintenance_requests:submit'],
      }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1' }));
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel request' })).toBeInTheDocument();
  });

  it('open + owning-requester with no manage: Cancel only', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'u-1' }));
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByRole('button', { name: 'Cancel request' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
  });

  it('cancelled + manage: Archive visible (D1 re-bucket), Resolve absent', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(
      detailFixture({
        requesterUserId: 'someone-else',
        status: 'cancelled',
        cancelledAt: '2026-08-05T00:00:00.000Z',
      }),
    );
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByRole('button', { name: 'Archive' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument();
  });

  // Fix wave (Minor 3): the matrix above never covered a resolved/cancelled
  // request viewed by its OWNING requester who holds no manage permission —
  // `closed` hides Cancel, and `canManage` being false hides both Resolve
  // and Archive regardless of `closed`, so all three must be absent.
  it('resolved + owning-requester WITHOUT manage: Cancel, Resolve, and Archive are all hidden', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(
      detailFixture({
        requesterUserId: 'u-1',
        status: 'resolved',
        resolvedAt: '2026-08-05T00:00:00.000Z',
        resolvedByName: 'Dana Keeler',
        resolutionNote: 'Fixed it.',
      }),
    );
    render(await MaintenanceRequestDetailPage(args()));
    // MUTATION GUARD (c): showing Cancel on a resolved row fails this.
    expect(screen.queryByRole('button', { name: 'Cancel request' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
  });

  it('cancelled + owning-requester WITHOUT manage: Cancel, Resolve, and Archive are all hidden', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'u-1', permissions: ['maintenance_requests:submit'] }) as never,
    );
    get.mockResolvedValueOnce(
      detailFixture({
        requesterUserId: 'u-1',
        status: 'cancelled',
        cancelledAt: '2026-08-05T00:00:00.000Z',
      }),
    );
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.queryByRole('button', { name: 'Cancel request' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
  });
});

describe('Maintenance Resolved — resolution surfaces on the detail page (Task 7 Step 1 test 8)', () => {
  it('renders the Resolution card verbatim (multi-line preserved), the resolver-name line, the "Marked resolved" timeline row, and splits photos by kind (counts pinned)', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(
      detailFixture({
        requesterUserId: 'someone-else',
        status: 'resolved',
        resolvedAt: '2026-08-05T00:00:00.000Z',
        resolvedByName: 'Dana Keeler',
        resolutionNote: 'Replaced the leaking\nroof tile.',
      }),
    );
    signedViewUrls.mockResolvedValueOnce([
      {
        id: 'req-1',
        originalFilename: 'before.jpg',
        url: 'https://signed/before.jpg',
        thumbUrl: null,
        width: 800,
        height: 600,
        kind: 'requester',
      },
      {
        id: 'req-2',
        originalFilename: 'before2.jpg',
        url: 'https://signed/before2.jpg',
        thumbUrl: null,
        width: 800,
        height: 600,
        kind: 'requester',
      },
      {
        id: 'proof-1',
        originalFilename: 'after.jpg',
        url: 'https://signed/after.jpg',
        thumbUrl: null,
        width: 800,
        height: 600,
        kind: 'resolution',
      },
    ]);
    render(await MaintenanceRequestDetailPage(args()));

    // Note VERBATIM — a raw textContent comparison (not RTL's normalized
    // string matcher, which collapses whitespace and would mask a mutation
    // that strips the embedded newline) proves the newline itself survives,
    // and the `whitespace-pre-wrap` class proves it is rendered, not hidden.
    const noteEl = screen.getByText((_content, el) => el?.textContent === 'Replaced the leaking\nroof tile.');
    expect(noteEl).toBeInTheDocument();
    expect(noteEl).toHaveClass('whitespace-pre-wrap');
    expect(screen.getByText(/Marked resolved by Dana Keeler/)).toBeInTheDocument();

    // Timeline row.
    expect(screen.getByText('Marked resolved')).toBeInTheDocument();

    // Counts pinned: the requester card excludes the resolution-kind photo,
    // and the resolution proof card lists it exclusively.
    expect(screen.getByText('Photos (2)')).toBeInTheDocument();
    expect(screen.getByText('Resolution proof (1)')).toBeInTheDocument();
    expect(screen.getByText('Added by the team when this request was marked resolved.')).toBeInTheDocument();
    expect(screen.getByAltText('after.jpg')).toBeInTheDocument();

    const photosSection = screen.getByText('Photos (2)').closest('section');
    expect(photosSection).not.toBeNull();
    expect(within(photosSection as HTMLElement).queryByAltText('after.jpg')).not.toBeInTheDocument();
    expect(within(photosSection as HTMLElement).getByAltText('before.jpg')).toBeInTheDocument();
    expect(within(photosSection as HTMLElement).getByAltText('before2.jpg')).toBeInTheDocument();
  });

  it('an open (never-resolved) request renders neither the Resolution card nor the Resolution proof section', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    signedViewUrls.mockResolvedValueOnce([
      {
        id: 'req-1',
        originalFilename: 'before.jpg',
        url: 'https://signed/before.jpg',
        thumbUrl: null,
        width: 800,
        height: 600,
        kind: 'requester',
      },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.queryByText('Resolution')).not.toBeInTheDocument();
    expect(screen.queryByText(/Resolution proof/)).not.toBeInTheDocument();
    expect(screen.queryByText('Marked resolved')).not.toBeInTheDocument();
  });
});

// Fix wave (Important 1): the "Resolution proof" card intentionally renders
// STRAY kind='resolution' rows even on a still-open request (a manager
// staged proof photos in the Resolve dialog, then cancelled out — spec
// §12.5's pre-flip staging, designed/disclosed behavior). Hiding those rows
// from the requester would be worse than showing them, but the caption must
// never claim resolution happened when `detail.resolvedAt` says it hasn't.
describe('Fix wave 1 — resolution-proof caption honesty (Important 1)', () => {
  it('stray resolution photos on a still-open (never-resolved) request render the STAGED caption, never the resolved-claim one', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    // resolvedAt stays null (detailFixture's default) — this is the
    // cancelled-Resolve-dialog scenario, not a resolved request.
    get.mockResolvedValueOnce(detailFixture({ requesterUserId: 'someone-else' }));
    signedViewUrls.mockResolvedValueOnce([
      {
        id: 'proof-1',
        originalFilename: 'staged.jpg',
        url: 'https://signed/staged.jpg',
        thumbUrl: null,
        width: 800,
        height: 600,
        kind: 'resolution',
      },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByText('Resolution proof (1)')).toBeInTheDocument();
    expect(
      screen.getByText('Staged by the team while preparing to mark this request resolved.'),
    ).toBeInTheDocument();
    // MUTATION GUARD (a): making the caption unconditional again (the
    // resolved-state sentence rendering regardless of detail.resolvedAt)
    // fails this — the false completion claim must never appear here.
    expect(
      screen.queryByText('Added by the team when this request was marked resolved.'),
    ).not.toBeInTheDocument();

    // Extends the §GC-4 forbidden-vocabulary sweep discipline (Task 7 Step 1
    // test 10, below) to this new copy path: on an unresolved page, the
    // resolved-state caption itself joins the banned-phrase list, alongside
    // the Zendesk vocabulary that surface already sweeps for.
    const FORBIDDEN_ON_UNRESOLVED = [
      'Added by the team when this request was marked resolved.',
      'Ticket resolved',
      'Zendesk ticket resolved',
      'Issue verified fixed',
    ];
    for (const banned of FORBIDDEN_ON_UNRESOLVED) {
      expect(document.body.textContent).not.toContain(banned);
    }
  });

  it('a resolved request with proof photos renders the RESOLVED caption, never the staged one', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(
      detailFixture({
        requesterUserId: 'someone-else',
        status: 'resolved',
        resolvedAt: '2026-08-05T00:00:00.000Z',
        resolvedByName: 'Dana Keeler',
        resolutionNote: 'Fixed it.',
      }),
    );
    signedViewUrls.mockResolvedValueOnce([
      {
        id: 'proof-1',
        originalFilename: 'after.jpg',
        url: 'https://signed/after.jpg',
        thumbUrl: null,
        width: 800,
        height: 600,
        kind: 'resolution',
      },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByText('Added by the team when this request was marked resolved.')).toBeInTheDocument();
    expect(
      screen.queryByText('Staged by the team while preparing to mark this request resolved.'),
    ).not.toBeInTheDocument();
  });
});

describe('Maintenance Resolved — §GC-4 forbidden-vocabulary sweep on a resolved-state page (Task 7 Step 1 test 10)', () => {
  const FORBIDDEN = [
    'Ticket created',
    'Request submitted to Zendesk',
    'Warehouse A notified',
    'Ticket assigned',
    'Email sent',
    'Zendesk comment',
    'Ticket closed',
    'Ticket resolved',
    'Zendesk ticket closed',
    'Zendesk ticket updated',
    'Zendesk ticket resolved',
    'Issue verified fixed',
  ];

  it('a fully resolved request with proof photos never renders forbidden vocabulary anywhere on the page', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    get.mockResolvedValueOnce(
      detailFixture({
        requesterUserId: 'someone-else',
        status: 'resolved',
        resolvedAt: '2026-08-05T00:00:00.000Z',
        resolvedByName: 'Dana Keeler',
        resolutionNote: 'Replaced the leaking roof tile.',
      }),
    );
    signedViewUrls.mockResolvedValueOnce([
      {
        id: 'proof-1',
        originalFilename: 'after.jpg',
        url: 'https://signed/after.jpg',
        thumbUrl: null,
        width: 800,
        height: 600,
        kind: 'resolution',
      },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    for (const banned of FORBIDDEN) {
      expect(document.body.textContent).not.toContain(banned);
    }
    // A named person notified, whatever the name.
    expect(document.body.textContent).not.toMatch(/\b[A-Z][a-z]+ notified\b/);
  });
});

/**
 * F1-5: a request made from an exception names the location it is about
 * (emailInput().relatedLocation, read from related_location_id). The detail
 * page and the review screen show it in the email's own words.
 */
describe('related location (F1-5)', () => {
  function withLocation(relatedLocation: { name: string; warehouseName: string | null } | null) {
    const base = emailInput.getMockImplementation()!;
    emailInput.mockImplementation(async (id: string, opts: { shareUrl: string | null }) => {
      const r = await base(id, opts);
      return { ...r, content: { ...r.content, relatedLocation } };
    });
  }

  // Mutation caught: the row left off the Details list.
  it('the detail page shows the related location with its warehouse', async () => {
    withLocation({ name: 'Staging', warehouseName: 'Warehouse A' });
    render(await MaintenanceRequestDetailPage(args()));
    const row = screen.getByText('Related location').closest('div')!;
    expect(within(row).getByText('Staging (Warehouse A)')).toBeInTheDocument();
  });

  it('no related location, no row', async () => {
    withLocation(null);
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.queryByText('Related location')).toBeNull();
  });

  it('the review screen (?review=1) names it under the related record as "Related location", as the detail page and the email do', async () => {
    withLocation({ name: '12-B', warehouseName: null });
    render(await MaintenanceRequestDetailPage(args({ review: '1' })));
    // Never a bare "Location:": the email's item block has its own
    // "Location" (the item's primary location), a different place.
    expect(screen.getByText('Related location: 12-B')).toBeInTheDocument();
    expect(screen.queryByText('Location: 12-B')).toBeNull();
    expect(screen.getByText('Related StockPilot record')).toBeInTheDocument();
  });
});

/**
 * Redesign (P4.F3): the detail page's cards are the shared titled card and
 * label / value rows. These pin the structure the restyle relies on, and the
 * one markup defect it fixed.
 */
describe('redesign structure (P4.F3)', () => {
  it('a non-manager sees "StockPilot owner: Assigned" as a dt/dd pair inside a description list (it used to sit outside any dl)', async () => {
    vi.mocked(withContext).mockResolvedValue(buildCtx({ userId: 'other-user' }) as never);
    get.mockResolvedValueOnce(detailFixture({ localOwnerUserId: 'mgr-1' }));
    render(await MaintenanceRequestDetailPage(args()));
    const term = screen.getByText('StockPilot owner');
    expect(term.tagName).toBe('DT');
    expect(term.closest('dl')).not.toBeNull();
    expect(within(term.closest('div') as HTMLElement).getByText('Assigned').tagName).toBe('DD');
  });

  it('every Details value is a dd beside its dt label', async () => {
    get.mockResolvedValueOnce(detailFixture({ building: 'North wing', roomOrArea: 'Room 204' }));
    render(await MaintenanceRequestDetailPage(args()));
    for (const [label, value] of [
      ['Requester', 'Jane Smith'],
      ['Site', 'Warehouse A Delivery'],
      ['Building', 'North wing'],
      ['Room or area', 'Room 204'],
    ]) {
      const term = screen.getByText(label!, { selector: 'dt' });
      expect(
        within(term.parentElement as HTMLElement).getByText(value!, { selector: 'dd' }),
      ).toBeInTheDocument();
    }
    // A blank field still leaves its row out.
    expect(screen.queryByText('Department', { selector: 'dt' })).toBeNull();
  });

  it('the cards are titled sections with h2 headings, and the page has one h1 (the request number)', async () => {
    vi.mocked(withContext).mockResolvedValue(
      buildCtx({ userId: 'mgr-1', permissions: ['maintenance_requests:manage'] }) as never,
    );
    render(await MaintenancePageWithPhotos());
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual([
      'MR-2026-000042',
    ]);
    const h2s = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(h2s).toEqual(
      expect.arrayContaining([
        'Description',
        'Photos (1)',
        'Email',
        'Details',
        'StockPilot activity',
        'Photo share link',
        'Internal StockPilot notes',
      ]),
    );
    expect(screen.getByRole('region', { name: 'StockPilot activity' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← Back to maintenance requests' })).toHaveAttribute(
      'href',
      '/dashboard/maintenance',
    );
  });

  it('a closed request shows its photos read-only, each with its file name as the image text', async () => {
    get.mockResolvedValueOnce(
      detailFixture({ archivedAt: '2026-08-03T00:00:00.000Z', status: 'archived' }),
    );
    signedViewUrls.mockResolvedValueOnce([
      {
        id: 'p1',
        originalFilename: 'leak.jpg',
        url: 'https://signed/leak.jpg',
        thumbUrl: 'https://signed/leak-t.jpg',
        kind: 'requester',
      },
    ]);
    render(await MaintenanceRequestDetailPage(args()));
    const section = screen.getByText('Photos (1)').closest('section') as HTMLElement;
    expect(within(section).getByAltText('leak.jpg')).toHaveAttribute(
      'src',
      'https://signed/leak-t.jpg',
    );
    expect(within(section).queryByRole('button', { name: /Add photos|Remove/ })).toBeNull();
    expect(
      within(section).getByText(
        'This request is closed. Photos can no longer be added or removed.',
      ),
    ).toBeInTheDocument();
  });
});

async function MaintenancePageWithPhotos() {
  signedViewUrls.mockResolvedValueOnce([
    {
      id: 'p1',
      originalFilename: 'leak.jpg',
      url: 'https://signed/leak.jpg',
      thumbUrl: null,
      kind: 'requester',
    },
  ]);
  getActiveLinkStatus.mockResolvedValueOnce(null);
  return MaintenanceRequestDetailPage(args());
}

/**
 * B110: one photo that could not be loaded made the whole request fail to
 * open ("Something broke loading this page"). The request opens with the
 * photos that loaded, and the Photos card says how many did not.
 */
describe('a request whose photo could not be loaded still opens (B110)', () => {
  const PHOTO = { id: 'p1', originalFilename: 'ac.jpg', url: 'https://signed/ac.jpg', thumbUrl: null, width: 800, height: 600 };

  it('says "1 photo could not be loaded." above the photos that did load', async () => {
    get.mockResolvedValueOnce(detailFixture());
    signedViewUrls.mockResolvedValueOnce([PHOTO]);
    photosNotLoaded.count = 1;
    render(await MaintenanceRequestDetailPage(args()));
    const line = screen.getByText('1 photo could not be loaded.');
    expect(line).toHaveAttribute('role', 'status');
    expect(screen.getByRole('heading', { name: 'Photos (1)' })).toBeInTheDocument();
  });

  it('says how many when several could not be loaded', async () => {
    get.mockResolvedValueOnce(detailFixture());
    signedViewUrls.mockResolvedValueOnce([PHOTO]);
    photosNotLoaded.count = 3;
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.getByText('3 photos could not be loaded.')).toBeInTheDocument();
  });

  it('says nothing when every photo loaded', async () => {
    get.mockResolvedValueOnce(detailFixture());
    signedViewUrls.mockResolvedValueOnce([PHOTO]);
    render(await MaintenanceRequestDetailPage(args()));
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
  });
});
