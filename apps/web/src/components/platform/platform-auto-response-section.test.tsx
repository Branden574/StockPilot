import { render, screen } from '@testing-library/react';
import {
  Children,
  cloneElement,
  isValidElement,
  Suspense,
  type ReactElement,
  type ReactNode,
} from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTO_RESPONSE_KINDS,
  AUTO_RESPONSE_KIND_CAP_DEFAULTS,
  AUTO_RESPONSE_STATE_CAP_DEFAULTS,
  AUTO_RESPONSE_WORDS as W,
} from '@stockpilot/core';

/**
 * The automatic response section (review M1). Pinned: "Turn all automatic
 * response off" is at the top of the section, outside the record's
 * <Suspense> and fed by nothing the read answers, so it is there while the
 * read is pending, when it fails, and when a row could not be read; the
 * restore line stands beside it. Made-up ids only.
 */

type Read = { ok: true; view: unknown } | { ok: false };

const h = vi.hoisted(() => ({
  read: vi.fn<(opts: unknown) => Promise<Read>>(),
}));

vi.mock('@/server/services/platform/auto-response', () => ({
  readAutoResponseConsole: (opts: unknown) => h.read(opts),
}));
vi.mock('@/server/actions/platform/auto-response', () => ({
  readAutoResponseAction: vi.fn(),
  releaseAllOffAction: vi.fn(),
  setAutoResponseModeAction: vi.fn(),
  resumeAutoResponseKindAction: vi.fn(),
  setAutoResponseCapAction: vi.fn(),
  undoAutoResponseAction: vi.fn(),
  undoEverythingInForceAction: vi.fn(),
}));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: vi.fn(), modal: null }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { AutoResponseOffControl } from './auto-response/auto-response-off-control';
import { PlatformAutoResponseSection } from './platform-auto-response-section';

const ROW = '0d000000-0000-4000-8000-000000000001';

function goodView(responses: unknown[]) {
  return {
    hostArmed: false,
    names: {},
    list: {
      generatedAt: '2026-11-28T12:00:00.000Z',
      clusterEpoch: '7000000000000000001:1',
      state: {
        allOff: false,
        allOffAt: null,
        allOffBy: null,
        allOffVia: null,
        allOffReleasedAt: null,
        caps: { ...AUTO_RESPONSE_STATE_CAP_DEFAULTS },
        lastSweepAt: null,
        lastSweep: null,
      },
      kinds: AUTO_RESPONSE_KINDS.map((kind) => ({
        kind,
        mode: 'off',
        modeChangedAt: null,
        modeChangedBy: null,
        modeEpoch: null,
        reviewRef: null,
        recordOnlySince: null,
        recordOnlyDays: null,
        trippedAt: null,
        trippedCap: null,
        runawayAt: null,
        caps: { ...AUTO_RESPONSE_KIND_CAP_DEFAULTS[kind] },
        inForce: 0,
      })),
      evidence: [],
      responses,
      responsesTruncated: false,
      changes: [],
      changesTruncated: false,
      latestChanges: [],
    },
  };
}

/** Every element of a tree, each with the elements around it. */
function walk(
  node: ReactNode,
  inside: ReactElement[] = [],
  out: Array<{ el: ReactElement; inside: ReactElement[] }> = [],
) {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    out.push({ el: child, inside });
    walk((child.props as { children?: ReactNode }).children, [...inside, child], out);
  });
  return out;
}

/** The tree with each element `match` finds swapped for `to`. */
function swap(node: ReactNode, match: (el: ReactElement) => boolean, to: ReactNode): ReactNode {
  return Children.map(node, (child) => {
    if (!isValidElement(child)) return child;
    if (match(child)) return to;
    const kids = (child.props as { children?: ReactNode }).children;
    return kids === undefined ? child : cloneElement(child, undefined, swap(kids, match, to));
  });
}

const section = () => PlatformAutoResponseSection({ timeZone: null });
const isRecord = (el: ReactElement) =>
  typeof el.type === 'function' && el.type.name === 'AutoResponseRecord';

/** A child that suspends for good: the read never answers. */
function Pending(): ReactNode {
  throw new Promise(() => undefined);
}

/** The section as it shows once its read answered (the record's server half run here). */
async function answered(): Promise<ReactNode> {
  const tree = section();
  const record = walk(tree).find((e) => isRecord(e.el))!.el as ReactElement<{
    timeZone: string | null;
  }>;
  const shown = await (record.type as (p: { timeZone: string | null }) => Promise<ReactNode>)(
    record.props,
  );
  return swap(tree, isRecord, shown);
}

beforeEach(() => {
  h.read.mockReset();
});

describe('the off switch', () => {
  it("is first in the section, outside the record's <Suspense>, and takes nothing the read answers", () => {
    const all = walk(section());
    const off = all.find((e) => e.el.type === AutoResponseOffControl)!;
    const boundary = all.find((e) => e.el.type === Suspense)!;
    expect(off).toBeDefined();
    expect(off.inside.some((el) => el.type === Suspense)).toBe(false);
    expect(Object.keys(off.el.props as object)).toEqual([]);
    expect(all.indexOf(off)).toBeLessThan(all.indexOf(boundary));
    // The record (and only the record) waits in the boundary.
    expect(walk(boundary.el).some((e) => isRecord(e.el))).toBe(true);
    expect(walk(boundary.el).some((e) => e.el.type === AutoResponseOffControl)).toBe(false);
  });

  it('cannot widen the page on a phone: the section clips its own sideways overflow', () => {
    const root = section() as ReactElement<{ className?: string }>;
    const cls = root.props.className ?? '';
    expect(cls).toContain('min-w-0');
    expect(cls).toContain('max-w-full');
    expect(cls).toContain('overflow-x-clip');
  });

  it('shows while the read is pending', () => {
    h.read.mockImplementation(() => new Promise(() => undefined));
    render(<>{swap(section(), isRecord, <Pending />)}</>);
    expect(screen.getByRole('button', { name: W.turnAllOff })).toBeEnabled();
    expect(screen.getByText(W.loading)).toBeInTheDocument();
    expect(screen.getByText(W.restoreFirst)).toBeInTheDocument();
  });

  it('shows when the read failed', async () => {
    h.read.mockResolvedValue({ ok: false });
    render(<>{await answered()}</>);
    expect(screen.getByRole('button', { name: W.turnAllOff })).toBeEnabled();
    expect(screen.getByText(W.readFailed)).toBeInTheDocument();
  });

  it('shows when a row could not be read, and the rest of the record shows', async () => {
    h.read.mockResolvedValue({
      ok: true,
      view: goodView([{ unreadable: true, id: ROW }]),
    });
    render(<>{await answered()}</>);
    expect(screen.getByRole('button', { name: W.turnAllOff })).toBeEnabled();
    expect(screen.getByText(W.rowUnreadable)).toBeInTheDocument();
    expect(screen.getByText(W.allOffOff)).toBeInTheDocument();
  });
});
