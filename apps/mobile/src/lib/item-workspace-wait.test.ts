import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ITEM_WORKSPACE_WAIT_MS, waitForWorkspace } from './item-workspace-wait';

/**
 * THE ITEM SCREEN NEVER SPINS WITHOUT A WAY OUT (review of docket B170). The
 * wait is executed here; the screen's use of it, its Back control on the
 * spinner and where OK leads are pinned below (app/item/[id].tsx).
 */

describe('waitForWorkspace', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a workspace known: never gives up', () => {
    const giveUp = vi.fn();
    expect(
      waitForWorkspace({ orgId: 'org-a', loading: false, signedIn: true }, giveUp),
    ).toBeUndefined();
    expect(
      waitForWorkspace({ orgId: 'org-a', loading: true, signedIn: true }, giveUp),
    ).toBeUndefined();
    vi.advanceTimersByTime(10 * ITEM_WORKSPACE_WAIT_MS);
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('the load ended with no workspace for the account: gives up at once', () => {
    const giveUp = vi.fn();
    waitForWorkspace({ orgId: null, loading: false, signedIn: true }, giveUp);
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('still loading: gives up after 20 seconds, not before', () => {
    expect(ITEM_WORKSPACE_WAIT_MS).toBe(20_000);
    const giveUp = vi.fn();
    waitForWorkspace({ orgId: null, loading: true, signedIn: true }, giveUp);
    vi.advanceTimersByTime(19_999);
    expect(giveUp).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('nobody signed in yet (the stored session still being read at a cold start from a link): waits, never gives up at once', () => {
    const giveUp = vi.fn();
    const cleanup = waitForWorkspace({ orgId: null, loading: false, signedIn: false }, giveUp);
    expect(giveUp).not.toHaveBeenCalled();
    // The session is read and the account's own load starts: the wait is redone.
    cleanup?.();
    waitForWorkspace({ orgId: null, loading: true, signedIn: true }, giveUp);
    vi.advanceTimersByTime(ITEM_WORKSPACE_WAIT_MS - 1);
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('nobody signed in for 20 seconds: gives up then', () => {
    const giveUp = vi.fn();
    waitForWorkspace({ orgId: null, loading: false, signedIn: false }, giveUp);
    vi.advanceTimersByTime(ITEM_WORKSPACE_WAIT_MS);
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('a workspace that arrives in time (the cleanup) drops the wait', () => {
    const giveUp = vi.fn();
    const cleanup = waitForWorkspace({ orgId: null, loading: true, signedIn: true }, giveUp);
    vi.advanceTimersByTime(15_000);
    cleanup?.();
    vi.advanceTimersByTime(ITEM_WORKSPACE_WAIT_MS);
    expect(giveUp).not.toHaveBeenCalled();
  });
});

describe('the item screen uses it, with its normal way back', () => {
  const code = readFileSync(path.resolve(__dirname, '../..', 'app/item/[id].tsx'), 'utf8').replace(
    /\s+/g,
    ' ',
  );

  it('gives up with the existing "Could not load this item" alert, once, whose OK leaves the screen', () => {
    expect(code).toContain(
      "const signedIn = user !== null; React.useEffect( () => waitForWorkspace( { orgId, loading: workspaceLoading || workspaceLoadingNow(), signedIn }, () => { if (couldNotLoadAlerted.current) return; couldNotLoadAlerted.current = true; Alert.alert('Could not load this item', 'Check your connection and try again.', [ { text: 'OK', onPress: () => leaveItemScreen(router) }, ]); }, ), [orgId, workspaceLoading, signedIn, router], );",
    );
    expect(code).toContain('const couldNotLoadAlerted = React.useRef(false);');
  });

  // Walk N (2026-12-03): at a cold start offline the failed first item read
  // and the workspace that never came each raised "Could not load this item",
  // about seven seconds apart, so OK had to be pressed twice.
  it('a failed first item read raises the same alert under the same guard: one alert at most', () => {
    const raised = code.match(/Alert\.alert\('Could not load this item'/g) ?? [];
    expect(raised).toHaveLength(2);
    expect(code).toContain(
      "if (paintedItemId.current === id) return; if (couldNotLoadAlerted.current) return; couldNotLoadAlerted.current = true; Alert.alert('Could not load this item', 'Check your connection and try again.', [ { text: 'OK', onPress: () => leaveItemScreen(router) }, ]); return;",
    );
    expect(code).not.toContain('noWorkspaceAlerted');
  });

  it('the spinner shows the Back control, which leaves the screen', () => {
    const guard = code.indexOf('if (!item || item.organization_id !== orgId) { return (');
    const end = code.indexOf('const lowStock = item.reorder_point');
    const spinner = code.slice(guard, end);
    expect(guard).toBeGreaterThan(-1);
    expect(spinner).toContain(
      '<IconChip icon={ChevronLeft} onPress={() => leaveItemScreen(router)} accessibilityLabel="Back" minTap />',
    );
    expect(spinner).toContain('<ActivityIndicator color={c.ink} />');
  });

  it('leaving goes back when there is a screen behind, and Home when there is none (a cold start from a notification)', () => {
    expect(code).toContain(
      "function leaveItemScreen(router: Router): void { if (router.canGoBack()) router.back(); else router.replace('/'); }",
    );
  });
});
