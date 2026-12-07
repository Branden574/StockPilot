/**
 * HOME'S PULL TO REFRESH (and its Refresh button).
 *
 * With a workspace shown: the figures and the unread count are read again,
 * and so is the member's list of workspaces (set-up-inputs.ts
 * readSetUpInputsForHold, through use-workspace.ts loadOrgs). Before the
 * phone follow-up (2026-12) the pull read only the figures, so a member added
 * back to a workspace saw it in the switcher only after a return to the
 * foreground or a cold start (simulator walk N3, step 4: "The pull re-read
 * only the figures"). The answer puts it back in the switcher
 * (followListedWorkspaces), or leaves a workspace the member was removed
 * from (leaveRemovedWorkspace). The list's read is not waited for: the
 * spinner ends with the figures, and the list follows when it answers.
 *
 * With no workspace shown: the workspace is asked for again (retryWorkspace),
 * which reads the list itself; its arrival loads the figures.
 *
 * Dependency-free: the screen hands in its own reads.
 */
export interface HomeRefresh {
  /** A workspace is shown (the screen's activeOrgId). */
  workspaceShown: boolean;
  /** The signed-in member, or null. */
  userId: string | null;
  /** The figures and the unread count, read again. */
  reload: () => Promise<unknown>;
  /** The member's workspaces, read again (readSetUpInputsForHold). Never rejects. */
  rereadWorkspaces: (userId: string) => Promise<void>;
  /** The workspace asked for again (use-workspace.ts retryWorkspace). */
  retryWorkspace: () => Promise<void>;
}

export async function refreshHome(r: HomeRefresh): Promise<void> {
  if (!r.workspaceShown) {
    await r.retryWorkspace();
    return;
  }
  if (r.userId) void r.rereadWorkspaces(r.userId).catch(() => undefined);
  await r.reload();
}
