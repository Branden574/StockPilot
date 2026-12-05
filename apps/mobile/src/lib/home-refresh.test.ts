import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { refreshHome, type HomeRefresh } from './home-refresh';

/**
 * Home's pull to refresh reads the member's workspaces again (simulator walk
 * N3, step 4: a member added back to a workspace did not see it until a cold
 * start; "The pull re-read only the figures"). That an answer listing the
 * workspace puts it back in the switcher is use-workspace.re-added.test.ts.
 */

function deps(over: Partial<HomeRefresh> = {}) {
  const r = {
    workspaceShown: true,
    userId: 'u1',
    reload: vi.fn(async () => undefined),
    rereadWorkspaces: vi.fn(async (_userId: string) => undefined),
    retryWorkspace: vi.fn(async () => undefined),
    ...over,
  };
  return r;
}

describe('refreshHome', () => {
  it('with a workspace shown: the figures AND the list of workspaces are read again', async () => {
    const r = deps();
    await refreshHome(r);
    expect(r.reload).toHaveBeenCalledTimes(1);
    expect(r.rereadWorkspaces).toHaveBeenCalledWith('u1');
    expect(r.retryWorkspace).not.toHaveBeenCalled();
  });

  it('the spinner ends with the figures: the list read is not waited for', async () => {
    let answer: () => void = () => {};
    const r = deps({
      rereadWorkspaces: vi.fn(() => new Promise<void>((done) => (answer = done))),
    });
    await refreshHome(r);
    expect(r.reload).toHaveBeenCalled();
    answer();
  });

  it('a list read that fails never fails the pull', async () => {
    const r = deps({ rereadWorkspaces: vi.fn(async () => Promise.reject(new Error('offline'))) });
    await expect(refreshHome(r)).resolves.toBeUndefined();
  });

  it('nobody signed in: only the figures', async () => {
    const r = deps({ userId: null });
    await refreshHome(r);
    expect(r.rereadWorkspaces).not.toHaveBeenCalled();
    expect(r.reload).toHaveBeenCalled();
  });

  it('no workspace shown: the workspace is asked for again (it reads the list itself), nothing else', async () => {
    const r = deps({ workspaceShown: false });
    await refreshHome(r);
    expect(r.retryWorkspace).toHaveBeenCalledTimes(1);
    expect(r.reload).not.toHaveBeenCalled();
    expect(r.rereadWorkspaces).not.toHaveBeenCalled();
  });
});

const MOBILE_ROOT = path.resolve(__dirname, '../..');
/** Source with comments stripped and whitespace collapsed. */
const code = (file: string) =>
  readFileSync(path.join(MOBILE_ROOT, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ');

describe('Home runs its pull and its Refresh button through refreshHome', () => {
  const home = code('app/(drawer)/(tabs)/index.tsx');

  it('hands in the real reads', () => {
    expect(home).toContain(
      'await refreshHome({ workspaceShown: !!activeOrgId, userId: user?.id ?? null, reload: () => Promise.all([load(), refreshUnread()]), rereadWorkspaces: readSetUpInputsForHold, retryWorkspace: () => retryWorkspace(), });',
    );
    expect(home).toContain("import { readSetUpInputsForHold } from '@/lib/set-up-inputs';");
    // The pull and the button are the one function.
    expect(home).toContain('<RefreshControl refreshing={refreshing} onRefresh={onRefresh}');
    expect(home).toContain('<IconChip icon={RefreshCcw} onPress={onRefresh}');
  });
});
