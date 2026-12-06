// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { SECURITY_EVENT_CONSOLE_ONLY_REASONS } from '@stockpilot/core';
import { describe, expect, it } from 'vitest';

/**
 * The reasons read on the platform console only are left out in two places:
 * the web (server/services/security-events.ts, by packages/core
 * SECURITY_EVENT_CONSOLE_ONLY_REASONS) and the database (migration 0489's
 * bodies of security_events_for_organization and
 * security_event_totals_for_organization). This test fails when the two
 * lists differ, so a reason added to one is added to the other.
 */

const MIGRATION = path.resolve(__dirname, '../../../../../supabase/migrations/0489_sign_in_network_list.sql');

function excludedIn(sql: string, fn: string): string[] {
  const start = sql.search(new RegExp(`create or replace function public\\.${fn}\\(`));
  expect(start, fn).toBeGreaterThan(-1);
  const bodyStart = sql.indexOf('as $$', start);
  const bodyEnd = sql.indexOf('$$;', bodyStart + 5);
  const body = sql.slice(bodyStart, bodyEnd);
  const lists = [...body.matchAll(/s\.reason <> all \(array\[([^\]]*)\]\)/g)];
  expect(lists, fn).toHaveLength(1);
  return [...lists[0]![1]!.matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]!);
}

describe('the console-only reasons: the core list and the database list agree', () => {
  const sql = readFileSync(MIGRATION, 'utf8');

  it.each(['security_events_for_organization', 'security_event_totals_for_organization'])(
    '%s leaves out exactly the core list',
    (fn) => {
      expect([...excludedIn(sql, fn)].sort()).toEqual([...SECURITY_EVENT_CONSOLE_ONLY_REASONS].sort());
    },
  );

  it('the list holds the reasons this release relies on', () => {
    expect([...SECURITY_EVENT_CONSOLE_ONLY_REASONS].sort()).toEqual(['sign_in_tor_exit', 'upload_not_fully_checked']);
  });
});
