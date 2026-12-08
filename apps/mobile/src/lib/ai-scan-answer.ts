/**
 * What the AI shelf scan says when it cannot run or fails: whether the module
 * is off for the workspace, and the sentence for a refused or failed scan.
 *
 * Dependency-free on purpose (no React Native import): it loads under vitest.
 */
import type { ModuleId } from '@stockpilot/core';

import { readErrorBody } from './api-error-body';

/** Said when the screen is reached with AI Shelf Scan turned off. */
export const AI_SHELF_SCAN_NOT_ON =
  'AI Shelf Scan is not turned on for your organization. Use Scan or type the counts instead.';

/** Said, under the title "Scan failed", when the server sent no sentence. */
export const AI_SCAN_FAILED_FALLBACK = 'The scan could not be finished. Try again.';

/**
 * The module is off only when this workspace's saved set was read and lacks
 * it. The default set, an unread set and a failed read never say off: the
 * server still refuses a scan for a module that is off.
 */
export function aiScanModuleOff(state: {
  answered: false | 'saved' | 'nothing-saved' | 'failed';
  modules: ReadonlySet<ModuleId | string>;
}): boolean {
  return state.answered === 'saved' && !state.modules.has('ai_shelf_scan');
}

/** The server's own sentence for a failed scan, else the fallback; never the raw body. */
export function aiScanFailureMessage(rawBody: string): string {
  const { message } = readErrorBody(rawBody);
  return message !== null && message.trim() !== '' ? message : AI_SCAN_FAILED_FALLBACK;
}
