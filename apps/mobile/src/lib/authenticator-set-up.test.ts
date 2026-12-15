import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  authenticatorSetUpView,
  loadAuthenticatorSetUp,
} from './authenticator-set-up';

/**
 * The Team screen's read-only Authenticator set-up list (database function
 * members_without_authenticator, 0628), the same list and words as the web's
 * Team page. Offered only to an owner or admin who holds Invite members; the
 * function is not called for anyone else. The rows carry ids, role and the
 * setting's answer; the person is matched from the member list the screen
 * already loads, by account id.
 */

const ORG = '0f1e2d3c-4b5a-4968-8776-655443322110';
const ROW = {
  member_id: 'aaaaaaaa-0000-4000-8000-000000000001',
  user_id: 'bbbbbbbb-0000-4000-8000-000000000001',
  role: 'staff',
  accepted_at: '2026-11-20T10:15:00+00:00',
  asked: true,
};

function client(result: { data: unknown; error: unknown } | Error) {
  const rpc = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  return { rpc };
}

describe('loadAuthenticatorSetUp', () => {
  it('does not call the database when the person is not offered the list', async () => {
    const db = client({ data: [ROW], error: null });
    expect(await loadAuthenticatorSetUp(db, ORG, false)).toBeNull();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('calls the function with the workspace only, and maps the rows', async () => {
    const db = client({ data: [ROW], error: null });
    const out = await loadAuthenticatorSetUp(db, ORG, true);
    expect(db.rpc.mock.calls).toEqual([['members_without_authenticator', { p_organization_id: ORG }]]);
    expect(out).toEqual({
      kind: 'ok',
      rows: [
        { memberId: ROW.member_id, userId: ROW.user_id, role: 'staff', acceptedAt: ROW.accepted_at, asked: true },
      ],
    });
  });

  it('an error answer, a thrown read and an unreadable list are each a failed read, never a throw', async () => {
    expect(await loadAuthenticatorSetUp(client({ data: null, error: { code: '42501' } }), ORG, true)).toEqual({
      kind: 'failed',
    });
    expect(await loadAuthenticatorSetUp(client(new Error('offline')), ORG, true)).toEqual({ kind: 'failed' });
    expect(await loadAuthenticatorSetUp(client({ data: { x: 1 }, error: null }), ORG, true)).toEqual({
      kind: 'failed',
    });
  });
});

describe('authenticatorSetUpView', () => {
  const people = [
    { userId: ROW.user_id, name: 'Pat Example', email: 'pat@example.test' },
  ];

  it('absent: nothing when the screen holds no state', () => {
    expect(authenticatorSetUpView(null, people)).toBeNull();
  });

  it('rows: heading, lead line, and per row the person, the role and the status in the web words', () => {
    const view = authenticatorSetUpView(
      {
        kind: 'ok',
        rows: [
          { memberId: 'm1', userId: ROW.user_id, role: 'admin', acceptedAt: null, asked: true },
          { memberId: 'm2', userId: 'unknown-user', role: 'viewer', acceptedAt: null, asked: false },
        ],
      },
      people,
    );
    expect(view).toEqual({
      kind: 'rows',
      heading: 'Authenticator set-up',
      lead: 'These members have not set up an authenticator.',
      rows: [
        { key: 'm1', name: 'Pat Example', email: 'pat@example.test', role: 'admin', status: 'Needed by your setting' },
        { key: 'm2', name: '—', email: null, role: 'viewer', status: 'Not needed by your setting' },
      ],
    });
  });

  it('a person with no name shows the email as the name', () => {
    const view = authenticatorSetUpView(
      { kind: 'ok', rows: [{ memberId: 'm1', userId: 'u', role: 'staff', acceptedAt: null, asked: true }] },
      [{ userId: 'u', name: null, email: 'sam@example.test' }],
    );
    expect(view).toMatchObject({ rows: [{ name: 'sam@example.test', email: 'sam@example.test' }] });
  });

  // Re-pinned by feat/admins-list-members-without-authenticator (the failed sentence says to pull down, the way this screen retries)
  it('empty and failed say the web words', () => {
    expect(authenticatorSetUpView({ kind: 'ok', rows: [] }, people)).toEqual({
      kind: 'empty',
      heading: 'Authenticator set-up',
      text: 'Every member has set up an authenticator.',
    });
    expect(authenticatorSetUpView({ kind: 'failed' }, people)).toEqual({
      kind: 'failed',
      heading: 'Authenticator set-up',
      text: 'Could not load this list. Pull down to try again.',
    });
  });
});

describe('the Team screen', () => {
  const MOBILE = path.resolve(__dirname, '../..');
  const strip = (file: string) =>
    readFileSync(path.join(MOBILE, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
  const team = strip('app/(drawer)/team.tsx');
  const hook = strip('src/lib/use-authenticator-set-up.ts');

  it('reads the list in its own effect beside the members, never inside the member read', () => {
    expect(team).toContain('useAuthenticatorSetUp(orgId, userId, refreshing)');
    expect(team).not.toContain('loadAuthenticatorSetUp');
    expect(hook).toContain('canSeeAuthenticatorSetUp(role, permissions)');
    expect(hook).toContain('loadAuthenticatorSetUp(supabase, orgId, offered)');
    expect(hook).not.toContain('loadOrgMembers');
  });

  it('draws the section in the list footer, from the view the lib builds', () => {
    expect(team).toContain('authenticatorSetUpView(');
    expect(team).toContain('footer={setUpView ?');
  });
  it('Liquid Glass: the rows are one joined glass panel like the member list, with the member rows email style', () => {
    const card = team.slice(team.indexOf('function AuthenticatorSetUpCard'), team.indexOf('function MemberCard'));
    expect(card).toContain('GlassJoinedRow');
    expect(card).toMatch(/<GlassJoinedRow[^>]*count=\{view\.rows\.length\}/);
    expect(card).toContain('GLASS_BARE_CARD');
    expect(card).toContain('glassRowSub(lg)');
    // The sub-line colour the screen's own subtitle uses (GlassSubline: ink-2).
    expect(card).toContain('c.ink2');
  });

  it('Liquid Glass: the rows sit in the 10pt gap the list frame has, so the joined rows (marginTop -10) meet instead of overlapping', () => {
    const card = team.slice(team.indexOf('function AuthenticatorSetUpCard'), team.indexOf('function MemberCard'));
    // The member list's rows are in GLASS_LIST.list (gap 10) and every joined row after the first takes it back.
    expect(card).toContain('<GlassJoinedRow');
    expect(card).toMatch(/<View style=\{\{ gap: 10 \}\}>\s*\{view\.rows\.map/);
    expect(card).not.toContain('lg ? undefined : { gap: 10 }');
  });

  it('Classic keeps the bordered cards and the monospace email', () => {
    const card = team.slice(team.indexOf('function AuthenticatorSetUpCard'), team.indexOf('function MemberCard'));
    expect(card).toMatch(/lg\s*\?\s*\(/);
    expect(card).toMatch(/<Mono\s+size=\{11\.5\}/);
    expect(card).toMatch(/<Card key=\{row\.key\} padding=\{14\}/);
  });

  it('a pull to refresh reads the list again, after a failed read too', () => {
    expect(hook).toMatch(/if \(pulling\) void reload\(\)/);
    expect(hook).not.toMatch(/held[^;\n]*kind === 'failed'[^;\n]*return/);
  });
});
