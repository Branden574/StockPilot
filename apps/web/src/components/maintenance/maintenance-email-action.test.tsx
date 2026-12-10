import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Rest param on the mock itself (not the brief's literal zero-arg
// `() => {...}`) — same reason the delivery precedent's
// `recordDraftedSpy` takes one (delivery-request-action.test.tsx:20-23):
// `recordMaintenanceDraftOpenedAction(...args)` below spreads an
// `unknown[]`, and TS2556 rejects spreading a non-tuple array into a
// zero-parameter function signature. A rest param accepts the spread
// directly while keeping the exact same return behavior.
const recordAction = vi.fn(async (..._args: unknown[]) => ({ ok: true as const, openCount: 1 }));
const draftLinkAction = vi.fn(
  async (..._args: unknown[]): Promise<{ ok: true; url: string | null } | { error: { message: string } }> => ({
    ok: true as const,
    url: null,
  }),
);
vi.mock('@/server/actions/maintenance-requests', () => ({
  recordMaintenanceDraftOpenedAction: (...args: unknown[]) => recordAction(...args),
  prepareMaintenanceDraftLinkAction: (...args: unknown[]) => draftLinkAction(...args),
}));

// Minor 10: the .catch() added for IMPORTANT 1 reports a breadcrumb via
// reportError rather than letting a lost draft-opened row go completely
// unobserved. Mocked (not the real webhook/console implementation) so the
// rejection tests below can assert the breadcrumb actually fires, not just
// that the rejection was swallowed.
const reportErrorMock = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock('@/lib/error-reporter-core', () => ({
  reportError: (...args: unknown[]) => reportErrorMock(...args),
}));

import { MaintenanceEmailAction } from './maintenance-email-action';
import { MaintenanceShareLinkProvider, useMaintenanceShareLink } from './share-link-context';
import {
  brandMaintenanceRecipients,
  DRAFT_URL_LIMIT,
  SAMPLE_MAINTENANCE_RECIPIENTS,
  prepareMaintenanceEmail,
  type MaintenanceEmailContent,
  type MaintenanceEmailInput,
} from '@stockpilot/core';

/** The routing DTO every render below hands the component — the compiled
 *  sample pair, standing in for what the server resolves for a configured
 *  org, so every existing pin stays on pre-feature behavior. */
const TEST_ROUTING = {
  to: SAMPLE_MAINTENANCE_RECIPIENTS.to,
  cc: SAMPLE_MAINTENANCE_RECIPIENTS.cc,
  toName: SAMPLE_MAINTENANCE_RECIPIENTS.toName,
  ccName: SAMPLE_MAINTENANCE_RECIPIENTS.ccName,
};

/** The branded form of TEST_ROUTING, as the component builds it. */
const TEST_ROUTING_BRANDED = () => brandMaintenanceRecipients(TEST_ROUTING);

const INPUT: MaintenanceEmailContent = {
  requestNumber: 'MR-2026-000123',
  subject: 'AC broken in Room 204',
  description: 'Warm air only.',
  category: null,
  priority: 'high',
  submittedAtDisplay: 'August 5, 2026 at 9:15 AM',
  requesterName: 'Jane Smith',
  requesterEmail: null,
  requesterPhone: null,
  siteName: 'Ashton Learning Center',
  department: null,
  building: null,
  roomOrArea: null,
  accessInstructions: null,
  relatedItem: null,
  relatedOrder: null,
  relatedRental: null,
  photoCount: 0,
  shareUrl: null,
};

/**
 * A maximally-detailed request (every optional field populated at once),
 * matching the master brief's own §15 worked example verbatim. Confirmed in
 * packages/core/src/maintenance/email.test.ts ("measured reality" describe
 * block) to produce `draft.condensed === true` while `linkFits` stays
 * `true` — the CONDENSED-BUT-FITS state the condensed-notice tests below
 * need. Copied here rather than imported: the fixture is a private const in
 * that test file, not an exported one.
 */
const CONDENSED_BUT_FITS_INPUT: MaintenanceEmailContent = {
  requestNumber: 'MR-2026-000123',
  subject: 'Air conditioner is not working in Room 204',
  description:
    'The air conditioner has been blowing warm air since yesterday afternoon.\nThe room is becoming too warm for normal use.',
  category: 'Heating or air conditioning',
  priority: 'high',
  submittedAtDisplay: 'August 5, 2026 at 9:15 AM',
  requesterName: 'Jane Smith',
  requesterEmail: 'jane.smith@sampleorg.test',
  requesterPhone: '(555) 555-0199',
  siteName: 'Ashton Learning Center',
  department: 'Operations',
  building: 'Main Building',
  roomOrArea: 'Room 204',
  accessInstructions: 'Please contact the main office before entering the room.',
  relatedItem: {
    name: 'Wall-mounted HVAC unit',
    sku: 'HVAC-WALL-204',
    barcode: '012345678905',
    modelNumber: 'ACX-9000',
    warehouseName: 'Ashton Distribution Center',
    locationName: 'Room 204 Closet',
    url: 'https://stockpilotusa.com/dashboard/inventory/11111111-1111-1111-1111-111111111111',
  },
  relatedOrder: null,
  relatedRental: null,
  photoCount: 3,
  shareUrl: 'https://stockpilotusa.com/m/abcdef1234567890',
};

let openSpy: ReturnType<typeof vi.fn>;
let originalOpen: PropertyDescriptor | undefined;
let originalClipboard: PropertyDescriptor | undefined;
let assignSpy: ReturnType<typeof vi.fn>;
let originalLocation: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  originalOpen = Object.getOwnPropertyDescriptor(window, 'open');
  openSpy = vi.fn(() => ({ opener: {} }) as unknown as Window);
  Object.defineProperty(window, 'open', { value: openSpy, configurable: true, writable: true });
  originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => undefined) },
    configurable: true,
  });
  assignSpy = vi.fn();
  originalLocation = Object.getOwnPropertyDescriptor(window, 'location');
  Object.defineProperty(window, 'location', {
    value: { ...window.location, assign: assignSpy },
    configurable: true,
  });
});

afterEach(() => {
  if (originalOpen) Object.defineProperty(window, 'open', originalOpen);
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  if (originalLocation) Object.defineProperty(window, 'location', originalLocation);
});

function renderAction(overrides: Partial<Parameters<typeof MaintenanceEmailAction>[0]> = {}) {
  return render(
    <MaintenanceEmailAction
      requestId="r1"
      emailInput={INPUT}
      recipients={TEST_ROUTING}
      initialOpenCount={0}
      {...overrides}
    />,
  );
}

describe('WEB DEFAULT PIN: the no-options prepare this component performs is fitted against the WEB url it opens', () => {
  // This component calls `prepareMaintenanceEmail(emailInput)` with no
  // transport option and opens `outlookUrl` (window.open below). Since
  // 2026-08-16 the core builder also accepts `transport: 'outlook-native'`
  // for the phone; the DEFAULT must remain 'outlook-web', because that is
  // the url THIS surface hands to the browser. The fixture's full draft
  // measures over DRAFT_URL_LIMIT on the web url but under it on the native
  // url — so if the default ever flips, the prepared draft stops condensing,
  // linkFits stays true, and the url this component would open exceeds the
  // limit: both assertions below fail, naming the silent truncation that
  // flip would ship.
  const LONG_DESCRIPTION_CONTENT: MaintenanceEmailContent = {
    ...CONDENSED_BUT_FITS_INPUT,
    requestNumber: 'MR-2026-000456',
    subject: 'Hallway heater grinding and overheating near Room 118',
    description: [
      'The heating unit in the main hallway outside Room 118 has been making a loud grinding noise since Monday morning.',
      'It runs for about ten minutes, shuts off with a bang, and then restarts on its own a few minutes later.',
      'The thermostat on the wall reads 81 degrees even though it is set to 72, and the air coming out of the vent is cold.',
      'Two staff members have reported headaches from the noise, and the afternoon study group has been moved to the library as a result.',
    ].join(' '),
    accessInstructions: null,
    relatedItem: null,
    photoCount: 0,
    shareUrl: null,
  };

  // The full input the component assembles at its seam: content plus the
  // branded recipients built from the routing DTO it was handed.
  const LONG_DESCRIPTION_INPUT: MaintenanceEmailInput = {
    ...LONG_DESCRIPTION_CONTENT,
    recipients: SAMPLE_MAINTENANCE_RECIPIENTS,
  };

  it('an undeclared transport is fitted against the web url this component opens, and stays within the limit', () => {
    const prepared = prepareMaintenanceEmail(LONG_DESCRIPTION_INPUT);
    expect(prepared.transport).toBe('outlook-web');
    expect(prepared.linkFits).toBe(true);
    expect(prepared.outlookUrl.length).toBeLessThanOrEqual(DRAFT_URL_LIMIT);
  });

  it('the component really opens the url the default measured (window.open receives outlookUrl)', async () => {
    const prepared = prepareMaintenanceEmail(LONG_DESCRIPTION_INPUT);
    renderAction({ emailInput: LONG_DESCRIPTION_CONTENT });
    await userEvent.click(screen.getByRole('button', { name: /open in outlook/i }));
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0]![0]).toBe(prepared.outlookUrl);
  });
});

describe('Open in Outlook (component tests 7, 14)', () => {
  it('opens the compose URL with NO features string and severs the opener', async () => {
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(openSpy).toHaveBeenCalledTimes(1);
    const [url, target, features] = openSpy.mock.calls[0]!;
    expect(String(url)).toContain('outlook.cloud.microsoft/mail/deeplink/compose?mailtouri=');
    expect(String(url)).toContain(encodeURIComponent(encodeURIComponent('wh-a@sampleorg.test')));
    expect(target).toBe('_blank');
    expect(features).toBeUndefined(); // 'noopener' would return null even on success
    const handle = openSpy.mock.results[0]!.value as { opener: unknown };
    expect(handle.opener).toBeNull();
  });

  it('R3 ordering: the record action fires AFTER the open, never before', async () => {
    const order: string[] = [];
    openSpy.mockImplementation(() => {
      order.push('open');
      return { opener: {} } as unknown as Window;
    });
    recordAction.mockImplementation(async () => {
      order.push('record');
      return { ok: true as const, openCount: 1 };
    });
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    await waitFor(() => expect(order).toEqual(['open', 'record']));
    // Minor 4: pin the argument on the success-path call site too (not just
    // the blocked-path one below) — a hardcoded foreign UUID here would
    // still satisfy the ordering assertion above.
    expect(recordAction).toHaveBeenCalledWith('r1');
  });

  it('shows the exact accurate-status success message in an aria-live region', async () => {
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    const msg =
      'Outlook opened with your maintenance request. Review the information and click Send. You may also attach photos yourself before sending.';
    expect(await screen.findByText(msg)).toBeInTheDocument();
    expect(screen.getByText(msg).closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');
  });

  it('makes NO network call on the open click (fetch spy)', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(fetchSpy).not.toHaveBeenCalled(); // record goes through the mocked action, not fetch
    vi.unstubAllGlobals();
  });
});

describe('IMPORTANT 1 fix: recordMaintenanceDraftOpenedAction rejection is absorbed, never an unhandled rejection', () => {
  // Precedent: delivery-request-action.test.tsx's "still opens the draft
  // when the audit call rejects" (delivery-request-action.tsx:141-148's
  // `.catch()`). recordAction here is fire-and-forget (`void ...`, never
  // awaited by the click handler), so a REJECTED promise — not a resolved
  // `{ error }`, an actual network failure — has nowhere to land except a
  // process-level 'unhandledRejection' unless production code attaches its
  // own `.catch()`. This listener is the only thing in these tests that
  // observes that.
  it('success path (call site after window.open succeeds): success message still renders, no unhandled rejection', async () => {
    recordAction.mockRejectedValueOnce(new Error('offline'));
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    const msg =
      'Outlook opened with your maintenance request. Review the information and click Send. You may also attach photos yourself before sending.';
    expect(await screen.findByText(msg)).toBeInTheDocument();

    // Flush microtasks so a same-tick 'unhandledRejection' has a chance to
    // fire before we assert on `unhandled`.
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off('unhandledRejection', onUnhandledRejection);
    expect(unhandled).toEqual([]);
    // Minor 10: the rejection is still observable via the breadcrumb.
    expect(reportErrorMock).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'maintenance.draft-opened.record' }),
    );
  });

  it('blocked path (mailto fallback): recovery panel renders, and there is no record call to reject (nothing is recorded there)', async () => {
    openSpy.mockReturnValue(null as unknown as Window);
    recordAction.mockRejectedValueOnce(new Error('offline'));
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(await screen.findByText('Outlook could not be opened automatically.')).toBeInTheDocument();

    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off('unhandledRejection', onUnhandledRejection);
    expect(unhandled).toEqual([]);
    expect(recordAction).not.toHaveBeenCalled();
    expect(reportErrorMock).not.toHaveBeenCalled();
  });
});

describe('duplicate-draft protection (component test 11; brief section 21)', () => {
  it('second open shows the warning dialog with Cancel / Open Another Draft', async () => {
    renderAction({ initialOpenCount: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(openSpy).not.toHaveBeenCalled(); // dialog first, open only on confirm
    expect(
      screen.getByText(
        'A maintenance email draft was already opened for this request. Sending multiple copies may create duplicate Zendesk tickets.',
      ),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open Another Draft' }));
    expect(openSpy).toHaveBeenCalledTimes(1);
  });
  it('Cancel closes without opening anything', async () => {
    renderAction({ initialOpenCount: 2 });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(openSpy).not.toHaveBeenCalled();
  });
  it('renders a SECOND aria-live region INSIDE the duplicate-draft dialog (Radix aria-hides outside content — landmine 10)', async () => {
    renderAction({ initialOpenCount: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    const dialog = await screen.findByRole('dialog');
    // Plain DOM query, not getByText: the live region's accessible content
    // is what matters here, not its (currently empty) text — Radix's modal
    // mode aria-hides every sibling of the portalled dialog while it is
    // open, so the PAGE-LEVEL live region rendered outside DialogContent is
    // invisible to assistive tech at this moment. A second, dialog-scoped
    // region is the only one a screen reader can hear from in this state.
    const liveRegions = within(dialog).getByTestId('maintenance-email-live-dialog');
    expect(liveRegions).toHaveAttribute('aria-live', 'polite');
    expect(liveRegions).toHaveAttribute('aria-atomic', 'true');
  });
});

describe('popup blocked (component test 8; brief section 19)', () => {
  it('falls back: message, mailto once, all four recovery actions, and records NO draft (the browser cannot confirm the email app opened)', async () => {
    openSpy.mockReturnValue(null as unknown as Window);
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(await screen.findByText('Outlook could not be opened automatically.')).toBeInTheDocument();
    expect(assignSpy).toHaveBeenCalledTimes(1);
    expect(String(assignSpy.mock.calls[0]![0])).toMatch(/^mailto:wh-a@sampleorg\.test\?cc=jstone%40site1\.test/);
    for (const label of ['Try Outlook Again', 'Open in Default Email App', 'Copy Email Details']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    // "Email draft opened" (outlook_draft_opened_at, the 'draft_opened'
    // status) is recorded only for an open the browser confirmed: a mailto:
    // navigation with no registered handler is a silent no-op, and recording
    // it would silence the 24 h unsent-draft reminder (it reminds 'saved'
    // requests only) and show "Email draft opened" on an escalated exception.
    expect(recordAction).not.toHaveBeenCalled();
    // Second blocked click: no second mailto navigation, still no record.
    await userEvent.click(screen.getByRole('button', { name: 'Try Outlook Again' }));
    expect(assignSpy).toHaveBeenCalledTimes(1);
    expect(recordAction).not.toHaveBeenCalled();
  });
  it('the mailto fallback is not recorded even when the navigation throws, and a later Outlook tab that opens IS recorded', async () => {
    openSpy.mockReturnValueOnce(null as unknown as Window);
    assignSpy.mockImplementation(() => {
      throw new Error('navigation refused');
    });
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(
      await screen.findByText('Outlook could not be opened automatically.'),
    ).toBeInTheDocument();
    expect(recordAction).not.toHaveBeenCalled();
    // Try Outlook Again runs the same handler; this time the tab opens.
    await userEvent.click(screen.getByRole('button', { name: 'Try Outlook Again' }));
    expect(openSpy).toHaveBeenCalledTimes(2);
    expect(recordAction).toHaveBeenCalledTimes(1);
    // Minor 4: the count alone lets a hardcoded foreign UUID survive —
    // pin the ARGUMENT too, so recording under the wrong request id fails.
    expect(recordAction).toHaveBeenCalledWith('r1');
  });
  it('after the fallback, Open in Outlook on this page still asks first: the email app may have opened a draft', async () => {
    openSpy.mockReturnValue(null as unknown as Window);
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(
      await screen.findByText('Outlook could not be opened automatically.'),
    ).toBeInTheDocument();
    openSpy.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(openSpy).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        'A maintenance email draft was already opened for this request. Sending multiple copies may create duplicate Zendesk tickets.',
      ),
    ).toBeInTheDocument();
  });
  it('round 3 item 5 — the blocked message names Copy Email Details, like the closed-tab and timeout messages', async () => {
    openSpy.mockReturnValue(null as unknown as Window);
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(await screen.findByText('Your request is saved. Try again, or use Copy Email Details.')).toBeInTheDocument();
  });
  it('never shows the success message when blocked', async () => {
    openSpy.mockReturnValue(null as unknown as Window);
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(screen.queryByText(/Outlook opened with your maintenance request/)).toBeNull();
  });
});

describe('oversized draft (linkFits false)', () => {
  it('opens NOTHING — not even mailto — and presents the clipboard path', async () => {
    renderAction({ emailInput: { ...INPUT, requesterName: 'X'.repeat(3000) } });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(openSpy).not.toHaveBeenCalled();
    expect(assignSpy).not.toHaveBeenCalled();
    expect(screen.getByText(/too long for an email link/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy Email Details' })).toBeInTheDocument();
  });

  it('mutation self-check: never offers "Open in Default Email App" (or any other mailto trigger) when linkFits is false', () => {
    // linkFits:false means the mailto: URL is ALSO oversized (condensing
    // does not shorten a pathological requester name — see email.ts's own
    // module doc). Offering a manual mailto button here would silently
    // truncate the body exactly like the auto-navigation this state
    // deliberately skips.
    renderAction({ emailInput: { ...INPUT, requesterName: 'X'.repeat(3000) } });
    expect(screen.queryByRole('button', { name: 'Open in Default Email App' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open in Default Email App' })).toBeNull();
  });
});

describe('copy fallback (component test 9; brief section 18)', () => {
  it('copies the labelled blocks and toasts the exact instruction', async () => {
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Copy Email Details' }));
    const written = vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0] as string;
    expect(written).toContain('TO: wh-a@sampleorg.test');
    expect(written).toContain('CC: jstone@site1.test');
    expect(
      await screen.findByText(
        'Maintenance request copied. Create a new email to wh-a@sampleorg.test, CC jstone@site1.test, and paste the copied details.',
      ),
    ).toBeInTheDocument();
  });
  it('clipboard failure reveals a selectable textarea with the full content', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'));
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Copy Email Details' }));
    const area = await screen.findByRole('textbox');
    expect(area).toHaveAttribute('readonly');
    expect((area as HTMLTextAreaElement).value).toContain('TO: wh-a@sampleorg.test');
  });
  it('Minor 5: copies the FULL body even when the open-link draft is condensed (mutation self-check: rebuilding clipboard from prepared.draft.body must fail this)', async () => {
    // CONDENSED_BUT_FITS_INPUT drives prepared.draft.condensed === true, so
    // prepared.draft.body has dropped access instructions, department,
    // email/phone, category/priority/submitted, and the reply-thread
    // sentence (email.ts's condense preserve-list). prepared.clipboardText
    // is built from prepareMaintenanceEmail's separately-tracked FULL draft
    // (email.ts:355-358) — it has no URL-length limit and must always carry
    // everything, condensed or not. Access instructions is on the
    // condense-drop list, so its presence here proves the clipboard did NOT
    // come from the condensed draft.body.
    renderAction({ emailInput: CONDENSED_BUT_FITS_INPUT });
    await userEvent.click(screen.getByRole('button', { name: 'Copy Email Details' }));
    const written = vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0] as string;
    expect(written).toContain('Please contact the main office before entering the room.');
  });
});

describe('condensed-state disclosure (Task 7 review finding — mutation self-check: suppress it and this fails)', () => {
  it('surfaces a prominent notice when the emailed body is condensed but still fits a link', () => {
    renderAction({ emailInput: CONDENSED_BUT_FITS_INPUT });
    expect(screen.getByText(/shortened|condensed|summary/i)).toBeInTheDocument();
    // Must point the user at BOTH honest recovery paths: the saved request
    // and the clipboard copy — never silently drop the rest of the text.
    const notice = screen.getByText(/shortened|condensed|summary/i);
    expect(notice.textContent).toMatch(/saved/i);
    expect(notice.textContent?.toLowerCase()).toContain('copy email details');
  });
  it('shows no condensed disclosure for a normal, non-condensed request', () => {
    renderAction();
    expect(screen.queryByText(/shortened|condensed/i)).toBeNull();
  });
});

describe('honesty sweep (component test 14; brief section 20)', () => {
  // IMPORTANT 2 fix: the original sweep only ever asserted against
  // `container.textContent` — the render-target DOM node returned by RTL's
  // `render()`. Radix Dialog PORTALS its content to a node appended directly
  // under `document.body`, entirely outside `container`, so any copy that
  // only appears inside the confirm dialog was structurally unsweepable:
  // a literal "Email sent to Warehouse A." planted in DialogDescription (or any
  // dialog-only node) would pass every one of the assertions below with the
  // old `container`-scoped check. Sweeping `document.body.textContent`
  // instead covers the portal too, and still covers everything `container`
  // did (container is itself inside body). Every state the component can be
  // in is driven and swept: success, blocked, oversized (linkFits false),
  // condensed-but-fits, and the duplicate-draft dialog open.
  const BANNED_PHRASES = [
    'Ticket created',
    'Request submitted to Zendesk',
    'Warehouse A notified',
    'Ticket assigned',
    'Email sent',
  ];

  function assertHonestBody() {
    for (const banned of BANNED_PHRASES) {
      expect(document.body.textContent).not.toContain(banned);
    }
    // A named person notified, whatever the name.
    expect(document.body.textContent).not.toMatch(/\b[A-Z][a-z]+ notified\b/);
  }

  it('success state: no forbidden phrase after a successful open', async () => {
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    await screen.findByText(/Outlook opened with your maintenance request/);
    assertHonestBody();
  });

  it('blocked state: no forbidden phrase in the recovery panel', async () => {
    openSpy.mockReturnValue(null as unknown as Window);
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    await screen.findByText('Outlook could not be opened automatically.');
    assertHonestBody();
  });

  it('oversized state (linkFits false): no forbidden phrase', async () => {
    renderAction({ emailInput: { ...INPUT, requesterName: 'X'.repeat(3000) } });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    await screen.findByText(/too long for an email link/i);
    assertHonestBody();
  });

  it('condensed-but-fits state: no forbidden phrase', () => {
    renderAction({ emailInput: CONDENSED_BUT_FITS_INPUT });
    assertHonestBody();
  });

  it('dialog-open state: no forbidden phrase INSIDE the Radix portal (the state the old container-scoped sweep could not reach)', async () => {
    renderAction({ initialOpenCount: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    await screen.findByRole('dialog');
    assertHonestBody();
  });
});

describe('photo-driven behavior (photo test 11; component test 10)', () => {
  it('removing a photo updates the email content (photoCount 3 -> 0 drops the PHOTOS section)', async () => {
    const { rerender } = renderAction({
      emailInput: { ...INPUT, photoCount: 3, shareUrl: 'https://stockpilotusa.com/m/tok' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Copy Email Details' }));
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0] as string).toContain(
      '3 photos were uploaded',
    );
    rerender(
      <MaintenanceEmailAction
        requestId="r1"
        emailInput={{ ...INPUT, photoCount: 0, shareUrl: null }}
        recipients={TEST_ROUTING}
        initialOpenCount={0}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Copy Email Details' }));
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls[1]![0] as string).not.toContain(
      'photos were uploaded',
    );
  });

  it('the blocked panel offers Download Photos for Outlook when photos exist', async () => {
    openSpy.mockReturnValue(null as unknown as Window);
    renderAction({
      emailInput: { ...INPUT, photoCount: 2, shareUrl: 'https://stockpilotusa.com/m/tok' },
      photoDownloads: [
        { url: 'https://files.example.test/a.jpg', filename: 'a.jpg' },
        { url: 'https://files.example.test/b.jpg', filename: 'b.jpg' },
      ],
    });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(await screen.findByText('Outlook could not be opened automatically.')).toBeInTheDocument();
    expect(screen.getByText('Download Photos for Outlook')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'a.jpg' })).toHaveAttribute('download');
  });

  it('does not render a Download Photos group when no photoDownloads are supplied', () => {
    renderAction();
    expect(screen.queryByText('Download Photos for Outlook')).toBeNull();
  });
});

describe('the photos link: asked for when the draft is opened or copied, never at render', () => {
  const PHOTO_URL = `https://stockpilotusa.com/m/${'d'.repeat(64)}`;
  const WITH_PHOTOS: MaintenanceEmailContent = { ...INPUT, photoCount: 2, shareUrl: null };

  it('REQUIREMENT — Open in Outlook opens an EMPTY tab inside the click, asks for the link, then sends the tab to a draft that carries it; the record follows', async () => {
    const order: string[] = [];
    const handle = {
      opener: {} as unknown,
      closed: false,
      location: { replace: vi.fn((u: string) => order.push(`go:${u}`)) },
      close: vi.fn(),
    };
    openSpy.mockImplementation((...args: unknown[]) => {
      order.push(`open:${String(args[0])}`);
      return handle as unknown as Window;
    });
    draftLinkAction.mockImplementationOnce(async () => {
      order.push('ask');
      return { ok: true as const, url: PHOTO_URL };
    });
    recordAction.mockImplementation(async () => {
      order.push('record');
      return { ok: true as const, openCount: 1 };
    });
    renderAction({ emailInput: WITH_PHOTOS });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    await waitFor(() => expect(order).toContain('record'));
    expect(order[0]).toBe('open:');
    expect(order[1]).toBe('ask');
    const expected = prepareMaintenanceEmail({ ...WITH_PHOTOS, shareUrl: PHOTO_URL, recipients: TEST_ROUTING_BRANDED() });
    expect(handle.location.replace).toHaveBeenCalledWith(expected.outlookUrl);
    expect(expected.draft.body).toContain(PHOTO_URL);
    expect(handle.opener).toBeNull();
    expect(draftLinkAction).toHaveBeenCalledWith('r1');
  });

  it('no link given (share links off, no requester photo, a manager revoked it): the draft opens with today\'s text', async () => {
    const handle = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    openSpy.mockImplementation(() => handle as unknown as Window);
    draftLinkAction.mockResolvedValueOnce({ ok: true as const, url: null });
    renderAction({ emailInput: WITH_PHOTOS });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    const plain = prepareMaintenanceEmail({ ...WITH_PHOTOS, recipients: TEST_ROUTING_BRANDED() });
    await waitFor(() => expect(handle.location.replace).toHaveBeenCalledWith(plain.outlookUrl));
    expect(plain.draft.body).not.toContain('/m/');
  });

  it('ruling 5 — the ask fails (error): the tab is closed, nothing is said to have opened, no draft open is recorded, and an honest message points at Copy', async () => {
    const handle = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    openSpy.mockImplementation(() => handle as unknown as Window);
    draftLinkAction.mockRejectedValueOnce(new Error('network'));
    renderAction({ emailInput: WITH_PHOTOS });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect((await screen.findAllByText(/Outlook was not opened: the email could not be prepared/)).length).toBeGreaterThan(0);
    expect(handle.close).toHaveBeenCalled();
    expect(handle.location.replace).not.toHaveBeenCalled();
    expect(recordAction).not.toHaveBeenCalled();
    expect(screen.queryByText(/Outlook opened with your maintenance request/)).not.toBeInTheDocument();
  });

  it('ruling 5 — the person closed the tab before the answer: no navigation, no record, no success message', async () => {
    const handle = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    openSpy.mockImplementation(() => handle as unknown as Window);
    draftLinkAction.mockImplementationOnce(async () => {
      handle.closed = true;
      return { ok: true as const, url: PHOTO_URL };
    });
    renderAction({ emailInput: WITH_PHOTOS });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect((await screen.findAllByText(/the new tab was closed first/)).length).toBeGreaterThan(0);
    expect(handle.location.replace).not.toHaveBeenCalled();
    expect(recordAction).not.toHaveBeenCalled();
    expect(screen.queryByText(/Outlook opened with your maintenance request/)).not.toBeInTheDocument();
  });

  it('ruling 5 — no answer within 8 seconds: the tab is closed, no record, the honest message', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const handle = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
      openSpy.mockImplementation(() => handle as unknown as Window);
      draftLinkAction.mockImplementationOnce(() => new Promise(() => undefined));
      renderAction({ emailInput: WITH_PHOTOS });
      fireEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7999);
      });
      expect(handle.close).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(handle.close).toHaveBeenCalled();
      expect(handle.location.replace).not.toHaveBeenCalled();
      expect(recordAction).not.toHaveBeenCalled();
      expect(screen.getAllByText(/Outlook was not opened/).length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ruling 5 — the opener is severed BEFORE the tab is sent anywhere', async () => {
    const seen: unknown[] = [];
    const handle = {
      opener: {} as unknown,
      closed: false,
      location: { replace: vi.fn(() => seen.push(handle.opener)) },
      close: vi.fn(),
    };
    openSpy.mockImplementation(() => handle as unknown as Window);
    draftLinkAction.mockResolvedValueOnce({ ok: true as const, url: PHOTO_URL });
    renderAction({ emailInput: WITH_PHOTOS });
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    await waitFor(() => expect(handle.location.replace).toHaveBeenCalled());
    expect(seen).toEqual([null]);
  });

  it('ruling 3a — once the server has answered "no link", a link the card handed out earlier in this session is NOT used', async () => {
    function SeedCardLink() {
      const { setGeneratedUrl } = useMaintenanceShareLink();
      React.useEffect(() => setGeneratedUrl(PHOTO_URL), [setGeneratedUrl]);
      return null;
    }
    draftLinkAction.mockResolvedValueOnce({ ok: true as const, url: null });
    render(
      <MaintenanceShareLinkProvider>
        <SeedCardLink />
        <MaintenanceEmailAction requestId="r1" emailInput={WITH_PHOTOS} recipients={TEST_ROUTING} initialOpenCount={0} />
      </MaintenanceShareLinkProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Copy Email Details' }));
    await waitFor(() => expect(vi.mocked(navigator.clipboard.writeText)).toHaveBeenCalled());
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0] as string).not.toContain('/m/');
  });

  it('Copy Email Details asks for the link and the copied text carries it', async () => {
    draftLinkAction.mockResolvedValueOnce({ ok: true as const, url: PHOTO_URL });
    renderAction({ emailInput: WITH_PHOTOS });
    await userEvent.click(screen.getByRole('button', { name: 'Copy Email Details' }));
    await waitFor(() =>
      expect(vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0] as string).toContain(PHOTO_URL),
    );
  });

  it("REQUIREMENT — a manager's revoke sticks on the web: after the server answers no link, the next copy carries none, even though an earlier open on this page had one", async () => {
    draftLinkAction.mockResolvedValueOnce({ ok: true as const, url: PHOTO_URL });
    renderAction({ emailInput: WITH_PHOTOS });
    await userEvent.click(screen.getByRole('button', { name: 'Copy Email Details' }));
    await waitFor(() =>
      expect(vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0] as string).toContain(PHOTO_URL),
    );
    draftLinkAction.mockResolvedValueOnce({ ok: true as const, url: null });
    await userEvent.click(screen.getByRole('button', { name: 'Copy Email Details' }));
    await waitFor(() => expect(vi.mocked(navigator.clipboard.writeText).mock.calls.length).toBe(2));
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls[1]![0] as string).not.toContain('/m/');
  });

  it('a request without photos asks for nothing (the open stays inside the click, unchanged)', async () => {
    renderAction();
    await userEvent.click(screen.getByRole('button', { name: 'Open in Outlook' }));
    expect(draftLinkAction).not.toHaveBeenCalled();
    expect(String(openSpy.mock.calls[0]![0])).toContain('outlook.cloud.microsoft');
  });

  it('nothing is asked at render', () => {
    renderAction({ emailInput: WITH_PHOTOS });
    expect(draftLinkAction).not.toHaveBeenCalled();
  });
});
