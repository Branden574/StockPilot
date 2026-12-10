import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BROWSER_ZONE, hydrateAcrossClockShift, inZone } from '@/test/hydration';

const refreshMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: refreshMock, back: vi.fn() }),
}));

const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock('sonner', () => ({
  toast: { error: (...a: unknown[]) => toastError(...a), success: (...a: unknown[]) => toastSuccess(...a) },
}));

type ActionResult = { ok: true } | { error: { message: string } };
type IssueResult = ({ ok: true } & { url: string; expiresAt: string }) | { error: { message: string } };
const revoke = vi.fn(async (..._args: unknown[]): Promise<ActionResult> => ({ ok: true }));
const issue = vi.fn(async (..._args: unknown[]): Promise<IssueResult> => ({
  ok: true,
  url: GENERATED_URL,
  expiresAt: '2027-02-01T00:00:00.000Z',
}));
vi.mock('@/server/actions/maintenance-requests', () => ({
  revokeMaintenanceShareLinkAction: (...args: unknown[]) => revoke(...args),
  issueMaintenanceShareLinkAction: (...args: unknown[]) => issue(...args),
}));

import { ShareLinkPanel } from './share-link-panel';

// A distinctive fake token — real tokens are 64 lowercase hex chars
// (maintenance-share-link-token.ts); this fixture only needs to be unique
// enough that a stray match would be unambiguous.
const TOKEN = 'deadbeefcafe1234deadbeefcafe1234deadbeefcafe1234deadbeefcafe12';
const GENERATED_URL = `https://stockpilotusa.com/m/${TOKEN}`;
/** A live link whose address the server cannot show (made before rebuildable links). */
const STATUS = { expiresAt: '2027-01-31T00:00:00.000Z', canShow: false };
/** A live link the server can show (the one email drafts carry). The status
 *  never carries the address itself. */
const LIVE_STATUS = { expiresAt: '2027-01-31T00:00:00.000Z', canShow: true };

let originalClipboard: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  // Manual writeText stub — deliberately using the static `userEvent.click`
  // API below (not `userEvent.setup()`), which installs its own clipboard
  // emulation that clobbers a hand-defined `navigator.clipboard` before this
  // stub is ever exercised. Same idiom as maintenance-email-action.test.tsx.
  originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => undefined) },
    configurable: true,
  });
});

afterEach(() => {
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
});

// Match page.test.tsx's own "StockPilot activity timeline honesty sweep"
// word list exactly (fix wave Important 3 — Task 14's lesson carried
// forward). Radix's Dialog unmounts its content entirely while `open` is
// false, so a sweep run before ever opening the Revoke dialog can never see
// this copy — the new tests below open it FIRST.
const FORBIDDEN = [
  'Ticket created',
  'Request submitted to Zendesk',
  'Warehouse A notified',
  'Ticket assigned',
  'Email sent',
  'Zendesk comment',
];

describe('ShareLinkPanel (the live link every draft carries)', () => {
  it('no active link: the empty state, a "Create link" button, and no Copy/Revoke controls', () => {
    render(<ShareLinkPanel requestId="r1" status={null} canRevoke={true} />);
    expect(screen.getByText('No active share link.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create link' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Copy link/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
  });

  it('REQUIREMENT — a live link the server can show: no address until the explicit Get link press, then Copy writes the answer', async () => {
    render(<ShareLinkPanel requestId="r1" status={LIVE_STATUS} canRevoke={true} />);
    expect(screen.queryByRole('button', { name: /Copy link/ })).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('/m/');
    await userEvent.click(screen.getByRole('button', { name: 'Get link' }));
    expect(issue).toHaveBeenCalledWith('r1');
    await userEvent.click(await screen.findByRole('button', { name: /Copy link/ }));
    expect(vi.mocked(navigator.clipboard.writeText)).toHaveBeenCalledWith(GENERATED_URL);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it("revoked by a manager: a manager is offered Create new link; the requester is told drafts carry none and gets no button", () => {
    const { unmount } = render(<ShareLinkPanel requestId="r1" status={null} revoked canRevoke={true} />);
    expect(screen.getByText(/The share link was revoked/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create new link' })).toBeInTheDocument();
    unmount();
    render(<ShareLinkPanel requestId="r1" status={null} revoked canRevoke={false} />);
    expect(screen.getByText(/A manager revoked the share link/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create|Get|Replace/ })).not.toBeInTheDocument();
  });

  it('a live link the server cannot show: says drafts do not include it, offers Replace, and no URL anywhere', () => {
    render(<ShareLinkPanel requestId="r1" status={STATUS} canRevoke={true} />);
    expect(screen.getByText(/cannot be shown, so email drafts do not include it/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace link' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Copy link/ })).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('/m/');
  });

  it('Create asks the issue action, then offers Copy for the returned URL and refreshes the page (the draft then carries it)', async () => {
    render(<ShareLinkPanel requestId="r1" status={null} canRevoke={true} />);
    await userEvent.click(screen.getByRole('button', { name: 'Create link' }));
    expect(issue).toHaveBeenCalledWith('r1');
    expect(refreshMock).toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: /Copy link/ }));
    expect(vi.mocked(navigator.clipboard.writeText)).toHaveBeenCalledWith(GENERATED_URL);
  });

  it('never renders the raw token as visible page text — only the Copy affordance can reach it', async () => {
    render(<ShareLinkPanel requestId="r1" status={LIVE_STATUS} canRevoke={true} />);
    await userEvent.click(screen.getByRole('button', { name: 'Get link' }));
    await screen.findByRole('button', { name: /Copy link/ });
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(document.body.innerHTML).not.toContain(TOKEN);
  });

  it('says what the link is: photos without an account (later ones too), in drafts automatically, revocable', () => {
    render(<ShareLinkPanel requestId="r1" status={LIVE_STATUS} canRevoke={true} />);
    expect(screen.getByText(/including photos added later/)).toBeInTheDocument();
    expect(screen.getByText(/Email drafts include it automatically/)).toBeInTheDocument();
    expect(screen.getByText(/revoke it at any time/)).toBeInTheDocument();
  });

  it('ruling 4 — states the real rule: the end is fixed 180 days after the link was made, opening a draft does not extend it, and shows the date', async () => {
    render(<ShareLinkPanel requestId="r1" status={LIVE_STATUS} canRevoke={true} />);
    expect(
      screen.getByText(/A link stops working 180 days after it was made; opening an email draft does not extend it\./),
    ).toBeInTheDocument();
    const day = new Date(LIVE_STATUS.expiresAt).toLocaleDateString();
    expect(await screen.findByText(`Stops working on ${day}, 180 days after it was made.`)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/last included|extends? the link|after it was last/);
  });

  it('ruling 3b — links switched off in settings: says so, offers no button that makes a link, and says made links keep working', () => {
    render(<ShareLinkPanel requestId="r1" status={null} switchedOff canRevoke={true} />);
    expect(screen.getByText(/Photo share links are switched off in maintenance settings/)).toBeInTheDocument();
    expect(screen.getByText(/Links already made keep working until their end date/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create|Get|Replace/ })).not.toBeInTheDocument();
  });

  it('round 3 item 4 — links switched off with a live link: a manager can still Revoke it, and nothing that makes a link is offered', async () => {
    render(<ShareLinkPanel requestId="r1" status={LIVE_STATUS} switchedOff canRevoke={true} />);
    expect(screen.getByText(/Photo share links are switched off in maintenance settings/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create|Get|Replace/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await userEvent.click(screen.getByRole('button', { name: 'Revoke link' }));
    expect(revoke).toHaveBeenCalledWith('r1');
  });

  it('round 3 item 4 — links switched off: a requester (no revoke right) gets no Revoke button', () => {
    render(<ShareLinkPanel requestId="r1" status={LIVE_STATUS} switchedOff canRevoke={false} />);
    expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
  });

  it("ruling 8 — a manager on a request whose links were revoked earlier is told Create new link turns them back on", () => {
    render(<ShareLinkPanel requestId="r1" status={null} revoked canRevoke={true} />);
    expect(screen.getByText(/Create new link turns photo links back on for this request/)).toBeInTheDocument();
  });

  it('a failed create surfaces via toast and never shows a Copy affordance', async () => {
    issue.mockResolvedValueOnce({ error: { message: 'Missing permission: maintenance_requests:manage' } });
    render(<ShareLinkPanel requestId="r1" status={null} canRevoke={true} />);
    await userEvent.click(screen.getByRole('button', { name: 'Create link' }));
    expect(toastError).toHaveBeenCalledWith('Missing permission: maintenance_requests:manage');
    expect(screen.queryByRole('button', { name: /Copy link/ })).not.toBeInTheDocument();
  });

  it('Revoke opens a confirm dialog that says what it does (ends the link in sent emails too, drafts carry none until a manager makes a new one), then revokes and refreshes', async () => {
    render(<ShareLinkPanel requestId="r1" status={LIVE_STATUS} canRevoke={true} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(screen.getByText('Revoke this share link?')).toBeInTheDocument();
    expect(screen.getByText(/including in emails already sent/)).toBeInTheDocument();
    expect(screen.getByText(/carry no photos link until a manager creates a new one/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Revoke link' }));
    expect(revoke).toHaveBeenCalledWith('r1');
    expect(refreshMock).toHaveBeenCalled();
  });

  it('revoking right after creating drops the fresh URL — a dead link is never left copyable', async () => {
    render(<ShareLinkPanel requestId="r1" status={null} canRevoke={true} />);
    await userEvent.click(screen.getByRole('button', { name: 'Create link' }));
    await screen.findByRole('button', { name: /Copy link/ });
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await userEvent.click(screen.getByRole('button', { name: 'Revoke link' }));
    expect(screen.queryByRole('button', { name: /Copy link/ })).not.toBeInTheDocument();
  });

  it('surfaces a failed revoke via toast without refreshing', async () => {
    revoke.mockResolvedValueOnce({ error: { message: 'No active share link found for this request.' } });
    render(<ShareLinkPanel requestId="r1" status={STATUS} canRevoke={true} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await userEvent.click(screen.getByRole('button', { name: 'Revoke link' }));
    expect(toastError).toHaveBeenCalledWith('No active share link found for this request.');
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('the OPEN Revoke confirm dialog never contains forbidden ticket/notification vocabulary (a portalled dialog hides copy from a pre-open sweep)', async () => {
    render(<ShareLinkPanel requestId="r1" status={STATUS} canRevoke={true} />);
    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(screen.getByText('Revoke this share link?')).toBeInTheDocument();
    for (const banned of FORBIDDEN) {
      expect(document.body.textContent).not.toContain(banned);
    }
    // A named person notified, whatever the name.
    expect(document.body.textContent).not.toMatch(/\b[A-Z][a-z]+ notified\b/);
  });

  describe('canRevoke={false} — the owning-requester tier (fix wave Important 2)', () => {
    it('renders Replace but never a Revoke button, even with an active link', () => {
      render(<ShareLinkPanel requestId="r1" status={STATUS} canRevoke={false} />);
      expect(screen.getByRole('button', { name: 'Replace link' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
    });

    it('MUTATION GUARD — never mounts the revoke confirm dialog markup at all, so it cannot be coaxed open by any means', () => {
      render(<ShareLinkPanel requestId="r1" status={STATUS} canRevoke={false} />);
      expect(screen.queryByText('Revoke this share link?')).not.toBeInTheDocument();
    });

    it('Create + Copy still work normally in this tier', async () => {
      render(<ShareLinkPanel requestId="r1" status={null} canRevoke={false} />);
      await userEvent.click(screen.getByRole('button', { name: 'Create link' }));
      await userEvent.click(await screen.findByRole('button', { name: /Copy link/ }));
      expect(vi.mocked(navigator.clipboard.writeText)).toHaveBeenCalledWith(GENERATED_URL);
    });
  });
});

// The maintenance page server-renders this panel, and "Expires ..." printed
// the day with toLocaleDateString(): the server's zone (UTC on Vercel) while
// it renders, the viewer's while the browser hydrates. A link expiring at UTC
// midnight is the day before in Los Angeles, so React threw error #418. The
// day is printed once the page has hydrated.
describe('ShareLinkPanel hydrates with the server in UTC and the browser in Los Angeles', () => {
  it("prints the viewer's expiry day once hydrated, never the server's, with no hydration error", async () => {
    const t0 = Date.parse('2026-10-06T03:00:00.000Z');
    const run = await hydrateAcrossClockShift(
      () => <ShareLinkPanel requestId="r1" status={STATUS} canRevoke={true} />,
      { serverNow: t0, browserNow: t0 + 60_000 },
    );
    try {
      expect(run.errors).toEqual([]);
      expect(run.html).not.toContain(
        inZone('UTC', () => new Date(STATUS.expiresAt).toLocaleDateString()),
      );
      const viewerDay = inZone(BROWSER_ZONE, () => new Date(STATUS.expiresAt).toLocaleDateString());
      expect(
        within(run.container).getByText(`Stops working on ${viewerDay}, 180 days after it was made.`),
      ).toBeInTheDocument();
    } finally {
      run.unmount();
    }
  });
});

describe('redesign structure (P4.F3)', () => {
  it('is a named region with its title as a heading, and its button glyphs are hidden from screen readers', async () => {
    render(<ShareLinkPanel requestId="r1" status={STATUS} canRevoke />);
    const region = screen.getByRole('region', { name: 'Photo share link' });
    expect(
      within(region).getByRole('heading', { level: 2, name: 'Photo share link' }),
    ).toBeInTheDocument();
    const generate = within(region).getByRole('button', { name: 'Replace link' });
    expect(generate.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(within(region).getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
  });
});
