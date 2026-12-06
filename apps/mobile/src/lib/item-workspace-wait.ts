/**
 * THE ITEM SCREEN'S WAIT FOR A WORKSPACE (review of docket B170). The item
 * screen (app/item/[id].tsx) draws nothing of an item until the workspace
 * shown is known (docket B127), and showed a spinner with no way out while
 * none was: at a cold start from a notification, with no workspace for the
 * account, it spun for good. Now it gives up, and says it could not load the
 * item, when the workspace load has ended with no workspace, or when none is
 * known within ITEM_WORKSPACE_WAIT_MS.
 *
 * A LEAF: no imports.
 */

/** How long the item screen waits for a workspace before it gives up. */
export const ITEM_WORKSPACE_WAIT_MS = 20_000;

/**
 * For the screen's effect on the workspace (`orgId`, whether its load is
 * running, and whether anyone is signed in yet): calls `giveUp` at once when
 * the load has ended with none for the account signed in, or after `waitMs`
 * while it is still loading; nothing when one is known. Returns the effect's
 * cleanup (the wait is dropped when the workspace changes or the screen
 * leaves).
 *
 * NOBODY SIGNED IN YET IS STILL WAITING (simulator walk N, 2026-12-03). A
 * link opens this screen at a cold start while the stored session is still
 * being read, and until then the workspace says "none, not loading"
 * (use-workspace.ts noWorkspace). Read as an ended load, it gave up before
 * the account's own load had begun. With nobody signed in once the session
 * is read, the app goes to sign-in and the screen leaves.
 */
export function waitForWorkspace(
  workspace: { orgId: string | null; loading: boolean; signedIn: boolean },
  giveUp: () => void,
  waitMs: number = ITEM_WORKSPACE_WAIT_MS,
): (() => void) | undefined {
  if (workspace.orgId !== null) return undefined;
  if (!workspace.loading && workspace.signedIn) {
    giveUp();
    return undefined;
  }
  const timer = setTimeout(giveUp, waitMs);
  return () => clearTimeout(timer);
}
