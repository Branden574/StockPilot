import 'server-only';

import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { supplierNameAsText } from '@/lib/supplier-risk/reminder-words';
import { isArmed } from '@/server/security/auto-response/armed';
import { callAutoResponse } from '@/server/security/auto-response/calls';
import { fetchAllRowsByIds, rawErrorText } from '@/server/services/lib/fetch-by-ids';

import {
  isAutoResponseUnreadableRow,
  readAutoResponseList,
  type AutoResponseKind,
  type AutoResponseListView,
  type AutoResponseOutcome,
} from '@stockpilot/core';

/**
 * AUTOMATIC RESPONSE ON THE CONSOLE (part 5, stage 5, release S5-R1): one
 * read of platform_auto_response_list() (the state, the eight kinds, the last
 * 7 days' evidence, the newest decisions and the newest changes), this
 * deployment's host setting (isArmed, read now), and the names of the people
 * on the page.
 *
 * Read with the service client: the function is granted to service_role
 * only, so this module has no gate of its own. Its doors are the section that
 * only the gated page /platform/security renders, and the console's read
 * action, which asks checkPlatformConsoleRead() first
 * (auto-response.guard.test.ts pins both).
 *
 * Names are read at display time from user_profiles' full name: never an
 * email, an address or anything typed. A name that cannot be read is left
 * out (the page says "an account" or "a platform admin"). The answer is core's
 * view of the database's answer and nothing else. Never throws.
 *
 * TEXT FROM OUTSIDE THE PLATFORM (review S8, M2): a member's full name and an
 * organization's name are typed by people the console does not trust. Each
 * is cleaned with the cleaner the vendor-risk pages use for a supplier's
 * name (supplierNameAsText: hidden, control, format and direction characters
 * out, line breaks and runs of spaces one space, cut by characters), and the
 * panel shows it inside <bdi>. A full name shaped like an address is not
 * shown. A row core could not read is passed on as such (it says so in its
 * place); it never fails the read.
 */

export const AUTO_RESPONSE_READ_BUDGET_MS = 6_000;
export const AUTO_RESPONSE_NAMES_BUDGET_MS = 3_000;
/** The newest decisions and changes the console reads at most (the function's own most). */
export const AUTO_RESPONSE_LIST_MOST = 200;

const TAG = 'platform.auto-response';

export interface AutoResponseConsoleView {
  list: AutoResponseListView;
  /** This deployment's host setting, read now. */
  hostArmed: boolean;
  /** Full names by user id, of the people on the page that have one. */
  names: Record<string, string>;
}

export type AutoResponseConsoleRead = { ok: true; view: AutoResponseConsoleView } | { ok: false };

async function namesOf(ids: string[]): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  if (ids.length === 0) return names;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const admin = createAdminClient();
    const work = fetchAllRowsByIds<{ id?: unknown; full_name?: unknown }>(
      ids,
      (batch) => (from, to) =>
        admin
          .from('user_profiles')
          .select('id, full_name')
          .in('id', batch)
          .order('id')
          .range(from, to),
    );
    work.catch(() => undefined);
    const rows = await Promise.race([
      work,
      new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), AUTO_RESPONSE_NAMES_BUDGET_MS);
      }),
    ]);
    if (rows === 'late') throw new Error('the names took too long');
    for (const row of rows) {
      const name = typeof row.full_name === 'string' ? supplierNameAsText(row.full_name) : '';
      // A name only; something shaped like an address is not shown.
      if (typeof row.id === 'string' && name && !name.includes('@')) names[row.id] = name;
    }
  } catch (err) {
    await reportError(new Error(rawErrorText(err)), {
      tag: `${TAG}.names`,
      level: 'warning',
      extra: { count: ids.length },
    });
    return {};
  } finally {
    clearTimeout(timer);
  }
  return names;
}

/** One read of the console's view. Never throws. */
export async function readAutoResponseConsole(opts: {
  kind: AutoResponseKind | null;
  outcome: AutoResponseOutcome | null;
  limit: number;
}): Promise<AutoResponseConsoleRead> {
  try {
    const admin = createAdminClient();
    const call = await callAutoResponse(AUTO_RESPONSE_READ_BUDGET_MS, (signal) =>
      admin
        .rpc('platform_auto_response_list', {
          p_limit: Math.max(1, Math.min(AUTO_RESPONSE_LIST_MOST, Math.trunc(opts.limit))),
          p_kind: opts.kind,
          p_outcome: opts.outcome,
          p_changes: 50,
        })
        .abortSignal(signal),
    );
    if (!call.ok) {
      await reportError(new Error(`platform_auto_response_list could not be read (${call.code})`), {
        tag: `${TAG}.list`,
        level: 'warning',
        extra: { code: call.code },
      });
      return { ok: false };
    }
    const read = readAutoResponseList(call.data);
    if (read === null) {
      await reportError(
        new Error('platform_auto_response_list answered a shape this build does not read'),
        {
          tag: `${TAG}.list`,
          level: 'warning',
        },
      );
      return { ok: false };
    }
    // An organization's name as the console shows it: cleaned, or none.
    const list: AutoResponseListView = {
      ...read,
      responses: read.responses.map((r) =>
        isAutoResponseUnreadableRow(r)
          ? r
          : { ...r, organizationName: supplierNameAsText(r.organizationName) || null },
      ),
    };
    const ids = new Set<string>();
    const add = (id: string | null) => {
      if (id !== null) ids.add(id);
    };
    add(list.state.allOffBy);
    for (const k of list.kinds) add(k.modeChangedBy);
    for (const r of list.responses) {
      if (isAutoResponseUnreadableRow(r)) continue;
      add(r.targetUserId);
      add(r.undoneBy);
    }
    for (const c of [...list.changes, ...list.latestChanges]) {
      if (!isAutoResponseUnreadableRow(c)) add(c.actorUserId);
    }
    return {
      ok: true,
      view: { list, hostArmed: isArmed(), names: await namesOf([...ids]) },
    };
  } catch (err) {
    await reportError(new Error(rawErrorText(err)), { tag: `${TAG}.list`, level: 'warning' });
    return { ok: false };
  }
}
