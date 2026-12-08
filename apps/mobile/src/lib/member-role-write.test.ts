import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { screenFunction } from './__fixtures__/screen-functions';
import { canChangeMemberRoles, roleChangeQuestion, roleLabel } from './member-role-write';

/**
 * SETTINGS > TEAM ON THE PHONE: THE ROLE QUESTION, AND WHAT THE SCREEN DOES
 * WITH EACH ANSWER.
 *
 * Picking a role asks "Change Dana's role to Manager?" first. "Keep role"
 * leaves it; "Change role" sends the change to the server (members-api.ts,
 * tested in members-api.test.ts) and the list shows the new role only once
 * that is known. Each category box is one request too. The screen's own
 * functions are RUN here (screen-functions.ts): vitest cannot import an app/
 * screen.
 */

const USERS = 'app/(drawer)/admin/users.tsx';
const ORG = 'a0000000-0000-4000-8000-00000000000a';
const MEMBER = '3e000000-0000-4000-8000-0000000000e1';

describe('the question', () => {
  it('is the four approved pieces, with the member’s name and the role as the picker spells it', () => {
    expect(roleChangeQuestion('Dana', 'manager')).toEqual({
      title: "Change Dana's role to Manager?",
      message: 'Their access changes right away.',
      change: 'Change role',
      keep: 'Keep role',
    });
    expect(roleChangeQuestion('Sam Lee', 'viewer').title).toBe("Change Sam Lee's role to Viewer?");
  });

  it('spells a role with a capital', () => {
    expect(['admin', 'manager', 'staff', 'viewer'].map(roleLabel)).toEqual([
      'Admin',
      'Manager',
      'Staff',
      'Viewer',
    ]);
  });
});

describe('canChangeMemberRoles', () => {
  it('follows the permission, not the role, once the saved set is read', () => {
    expect(canChangeMemberRoles('admin', new Set(['members:read'] as const))).toBe(false);
  });

  it('treats an EMPTY effective set as "not loaded", never as "revoked"', () => {
    // use-effective-permissions maps an empty persisted set back to undefined
    // for exactly this reason (no real member holds zero permissions).
    expect(canChangeMemberRoles('admin', new Set())).toBe(true);
  });

  it('allows an admin whose effective set still carries the permission', () => {
    expect(canChangeMemberRoles('admin', new Set(['members:update_role'] as const))).toBe(true);
  });

  it('falls back to the STATIC role permissions while the set is still loading', () => {
    expect(canChangeMemberRoles('admin', undefined)).toBe(true);
    expect(canChangeMemberRoles('staff', undefined)).toBe(false);
  });

  it('refuses when the role itself has not resolved yet', () => {
    expect(canChangeMemberRoles(null, undefined)).toBe(false);
  });

  it('grants a manager nothing here', () => {
    expect(canChangeMemberRoles('manager', undefined)).toBe(false);
  });
});

type Button = { text: string; style?: string; onPress?: () => void };

const dana = {
  id: MEMBER,
  user_id: 'account-dana',
  role: 'staff',
  profile: { full_name: 'Dana', email: 'dana@example.com' },
};

describe('picking a role in the sheet', () => {
  // The account and workspace on screen when the question is asked.
  const SHOWN = `account-me:${ORG}`;

  function ask(over: Record<string, unknown> = {}) {
    const alert = vi.fn();
    const changeRole = vi.fn(async () => undefined);
    const setEditing = vi.fn();
    const shownForRef = { current: SHOWN };
    const askRoleChange = screenFunction<(m: unknown, r: string) => void>(USERS, 'askRoleChange', {
      orgId: ORG,
      user: { id: 'account-me' },
      canChangeRoles: true,
      setEditing,
      Alert: { alert },
      roleChangeQuestion,
      changeRole,
      shownFor: SHOWN,
      shownForRef,
      ...over,
    });
    return { askRoleChange, alert, changeRole, setEditing, shownForRef };
  }

  it('asks first, and sends nothing until "Change role"', () => {
    const { askRoleChange, alert, changeRole } = ask();
    askRoleChange(dana, 'manager');
    expect(changeRole).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, message, buttons] = alert.mock.calls[0] as [string, string, Button[]];
    expect(title).toBe("Change Dana's role to Manager?");
    expect(message).toBe('Their access changes right away.');
    expect(buttons.map((b) => b.text)).toEqual(['Keep role', 'Change role']);
    buttons[1]!.onPress!();
    expect(changeRole).toHaveBeenCalledTimes(1);
    expect(changeRole).toHaveBeenCalledWith(dana, 'manager');
  });

  it('"Keep role" leaves it: nothing is sent', () => {
    const { askRoleChange, alert, changeRole } = ask();
    askRoleChange(dana, 'manager');
    const buttons = (alert.mock.calls[0] as [string, string, Button[]])[2];
    expect(buttons[0]).toEqual({ text: 'Keep role', style: 'cancel' });
    buttons[0]!.onPress?.();
    expect(changeRole).not.toHaveBeenCalled();
  });

  it.each([
    ['workspace', `account-me:another-workspace`],
    ['account', `account-other:${ORG}`],
    ['account to none (signed out)', `:${ORG}`],
  ])(
    '"Change role" tapped after a change of %s sends nothing and says nothing',
    (_label, now) => {
      const { askRoleChange, alert, changeRole, setEditing, shownForRef } = ask();
      askRoleChange(dana, 'manager');
      const buttons = (alert.mock.calls[0] as [string, string, Button[]])[2];
      shownForRef.current = now;
      buttons[1]!.onPress!();
      expect(changeRole).not.toHaveBeenCalled();
      expect(alert).toHaveBeenCalledTimes(1);
      expect(setEditing).not.toHaveBeenCalled();
    },
  );

  it('"Change role" sends the change when the workspace and account are the ones it was asked under', () => {
    const { askRoleChange, alert, changeRole, shownForRef } = ask();
    askRoleChange(dana, 'manager');
    // The ref is written again on every render; the same value is no change.
    shownForRef.current = SHOWN;
    (alert.mock.calls[0] as [string, string, Button[]])[2][1]!.onPress!();
    expect(changeRole).toHaveBeenCalledTimes(1);
  });

  it('names a member with no name by their email', () => {
    const { askRoleChange, alert } = ask();
    askRoleChange({ ...dana, profile: { full_name: null, email: 'dana@example.com' } }, 'viewer');
    expect(alert.mock.calls[0]![0]).toBe("Change dana@example.com's role to Viewer?");
  });

  it('the role the member already has closes the sheet and asks nothing', () => {
    const { askRoleChange, alert, changeRole, setEditing } = ask();
    askRoleChange(dana, 'staff');
    expect(alert).not.toHaveBeenCalled();
    expect(changeRole).not.toHaveBeenCalled();
    expect(setEditing).toHaveBeenCalledWith(null);
  });

  it.each([
    ['the owner’s row', { ...dana, role: 'owner' }, {}, 'Owner role'],
    ['the member’s own row', { ...dana, user_id: 'account-me' }, {}, 'Cannot change own role'],
    ['a member without the permission', dana, { canChangeRoles: false }, 'Not allowed'],
  ])('%s keeps its own alert, with no question and nothing sent', (_label, member, over, title) => {
    const { askRoleChange, alert, changeRole } = ask(over);
    askRoleChange(member, 'manager');
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![0]).toBe(title);
    // One plain alert: no buttons of its own, so nothing here can send.
    expect(alert.mock.calls[0]![2]).toBeUndefined();
    expect(changeRole).not.toHaveBeenCalled();
  });
});

describe('after "Change role"', () => {
  type ListState = { orgId: string; userId: string | null; rows: { id: string; role: string }[] } | null;

  function screen(result: unknown) {
    let list: ListState = {
      orgId: ORG,
      userId: 'account-me',
      rows: [
        { id: MEMBER, role: 'staff' },
        { id: 'other-member', role: 'viewer' },
      ],
    };
    const busy: boolean[] = [];
    let busyIds: ReadonlySet<string> = new Set();
    const alert = vi.fn();
    const load = vi.fn(async () => undefined);
    const setLoadFailed = vi.fn();
    const setEditing = vi.fn();
    const changeMemberRole = vi.fn(async (..._a: unknown[]) => {
      busy.push(busyIds.has(MEMBER));
      if (result instanceof Error) throw result;
      return result;
    });
    const client = { from: () => undefined };
    const shownForRef = { current: `account-me:${ORG}` };
    const roleInFlight = { current: new Set<string>() };
    const changeRole = screenFunction<(m: unknown, r: string) => Promise<void>>(USERS, 'changeRole', {
      orgId: ORG,
      userId: 'account-me',
      setEditing,
      shownForRef,
      roleInFlight,
      setRoleBusyIds: (f: (p: ReadonlySet<string>) => ReadonlySet<string>) => {
        busyIds = f(busyIds);
      },
      changeMemberRole,
      supabase: client,
      setList: (v: ListState | ((p: ListState) => ListState)) => {
        list = typeof v === 'function' ? v(list) : v;
      },
      setLoadFailed,
      load,
      Alert: { alert },
      console: { warn: vi.fn() },
    });
    return {
      changeRole,
      alert,
      load,
      setLoadFailed,
      setEditing,
      changeMemberRole,
      client,
      shownForRef,
      roleInFlight,
      busy,
      list: () => list,
      busyIds: () => busyIds,
    };
  }
  const roleOf = (list: ListState, id: string) => list?.rows.find((r) => r.id === id)?.role;

  it('sends the membership id, the role, and the workspace and account on screen', async () => {
    const s = screen({ kind: 'saved', role: 'manager' });
    await s.changeRole(dana, 'manager');
    expect(s.changeMemberRole).toHaveBeenCalledTimes(1);
    expect(s.changeMemberRole).toHaveBeenCalledWith(
      { memberId: MEMBER, role: 'manager', orgId: ORG, userId: 'account-me' },
      s.client,
    );
    expect(s.setEditing).toHaveBeenCalledWith(null);
  });

  it('saved: the list shows the new role for that member only, and nothing is said', async () => {
    const s = screen({ kind: 'saved', role: 'manager' });
    await s.changeRole(dana, 'manager');
    expect(roleOf(s.list(), MEMBER)).toBe('manager');
    expect(roleOf(s.list(), 'other-member')).toBe('viewer');
    expect(s.alert).not.toHaveBeenCalled();
  });

  it('the member is busy while the change is out, and never after, whatever came of it', async () => {
    const saved = screen({ kind: 'saved', role: 'manager' });
    await saved.changeRole(dana, 'manager');
    expect(saved.busy).toEqual([true]);
    expect(saved.busyIds().size).toBe(0);
    expect(saved.roleInFlight.current.size).toBe(0);

    const threw = screen(new Error('unexpected'));
    await expect(threw.changeRole(dana, 'manager')).rejects.toThrow('unexpected');
    expect(threw.busyIds().size).toBe(0);
    expect(threw.roleInFlight.current.size).toBe(0);
  });

  it('a second change for a member whose change is out is not sent', async () => {
    const s = screen({ kind: 'saved', role: 'manager' });
    s.roleInFlight.current.add(MEMBER);
    await s.changeRole(dana, 'manager');
    expect(s.changeMemberRole).not.toHaveBeenCalled();
  });

  it('refused: the server’s sentence under the screen’s title, and the role stays', async () => {
    const s = screen({ kind: 'refused', message: 'You cannot change your own role.', stale: false });
    await s.changeRole(dana, 'manager');
    expect(s.alert).toHaveBeenCalledTimes(1);
    expect(s.alert).toHaveBeenCalledWith('Could not change role', 'You cannot change your own role.');
    expect(roleOf(s.list(), MEMBER)).toBe('staff');
    expect(s.load).not.toHaveBeenCalled();
  });

  it('refused because the member changed meanwhile: the list is read again', async () => {
    const s = screen({ kind: 'refused', message: 'Member not found or already changed.', stale: true });
    await s.changeRole(dana, 'manager');
    expect(s.alert).toHaveBeenCalledWith('Could not change role', 'Member not found or already changed.');
    expect(s.load).toHaveBeenCalledTimes(1);
  });

  it('no answer, and the row read again has another role: said, and the list shows the row’s role', async () => {
    const s = screen({ kind: 'not-saved', message: 'Could not reach the server.', role: 'viewer' });
    await s.changeRole(dana, 'manager');
    expect(s.alert).toHaveBeenCalledWith('Could not change role', 'Could not reach the server.');
    expect(roleOf(s.list(), MEMBER)).toBe('viewer');
    expect(s.setLoadFailed).not.toHaveBeenCalled();
  });

  it('no answer, and the member is gone: the list is read again', async () => {
    const s = screen({ kind: 'not-saved', message: 'Could not reach the server.', role: null });
    await s.changeRole(dana, 'manager');
    expect(s.load).toHaveBeenCalledTimes(1);
    expect(roleOf(s.list(), MEMBER)).toBe('staff');
  });

  it('no answer and no row read: no role is shown as saved or as kept until the list is read', async () => {
    const s = screen({ kind: 'unconfirmed', message: 'Could not reach the server.' });
    await s.changeRole(dana, 'manager');
    expect(s.alert).toHaveBeenCalledWith('Role change not confirmed', 'Could not reach the server.');
    // The list's failed state stands in for the rows; only a read of the list
    // that answers brings them back (the screen's `load`).
    expect(s.list()).toBeNull();
    expect(s.setLoadFailed).toHaveBeenCalledWith(true);
    expect(s.load).toHaveBeenCalledTimes(1);
  });

  it('an answer that comes after the account or workspace changed says and draws nothing', async () => {
    const s = screen({ kind: 'refused', message: 'Refused.', stale: true });
    s.changeMemberRole.mockImplementationOnce(async () => {
      s.shownForRef.current = `account-other:${ORG}`;
      return { kind: 'refused', message: 'Refused.', stale: true };
    });
    await s.changeRole(dana, 'manager');
    expect(s.alert).not.toHaveBeenCalled();
    expect(s.load).not.toHaveBeenCalled();
    expect(roleOf(s.list(), MEMBER)).toBe('staff');
  });

  it('a member row with no membership id sends nothing', async () => {
    const s = screen({ kind: 'saved', role: 'manager' });
    await s.changeRole({ ...dana, id: '' }, 'manager');
    expect(s.changeMemberRole).not.toHaveBeenCalled();
  });
});

describe('a category box', () => {
  const CAT = 'ca000000-0000-4000-8000-0000000000c1';
  const OTHER = 'ca000000-0000-4000-8000-0000000000c2';

  function sheet(opts: {
    granted: string[];
    save: () => Promise<unknown>;
    failure?: { message: string; refused: boolean; stale: boolean };
    grants?: { data: string[] | null; error: { message: string } | null };
  }) {
    let grantedIds = new Set(opts.granted);
    const painted: string[][] = [];
    const alert = vi.fn();
    const setCatsFailed = vi.fn();
    const save = vi.fn(opts.save);
    const readMemberCategoryGrants = vi.fn(async (..._a: unknown[]) => opts.grants);
    const shownForRef = { current: `account-me:${ORG}` };
    const catsInFlight = { current: new Set<string>() };
    const client = { from: () => undefined };
    // The function closes over the render's `grantedIds`, as in the screen.
    const toggle = () =>
      screenFunction<(id: string) => Promise<void>>(USERS, 'toggleCategory', {
        member: dana,
        orgId: ORG,
        userId: 'account-me',
        catsInFlight,
        grantedIds,
        setGrantedIds: (v: Set<string> | ((p: Set<string>) => Set<string>)) => {
          grantedIds = typeof v === 'function' ? v(grantedIds) : v;
          painted.push([...grantedIds].sort());
        },
        shownForRef,
        saveMemberCategoryGrant: save,
        describeMemberWriteFailure: () => opts.failure,
        readMemberCategoryGrants,
        supabase: client,
        setCatsFailed,
        Alert: { alert },
        console: { warn: vi.fn() },
      });
    return {
      toggle,
      alert,
      save,
      setCatsFailed,
      readMemberCategoryGrants,
      shownForRef,
      catsInFlight,
      client,
      painted,
      granted: () => [...grantedIds].sort(),
    };
  }

  it('ticking sends one grant for that category and that member, and the box stays ticked', async () => {
    const s = sheet({ granted: [OTHER], save: async () => ({ granted: true, changed: true }) });
    await s.toggle()(CAT);
    expect(s.save).toHaveBeenCalledTimes(1);
    expect(s.save).toHaveBeenCalledWith(MEMBER, CAT, true, ORG, 'account-me');
    expect(s.granted()).toEqual([CAT, OTHER].sort());
    // Painted before the answer.
    expect(s.painted[0]).toEqual([CAT, OTHER].sort());
    expect(s.alert).not.toHaveBeenCalled();
    expect(s.catsInFlight.current.size).toBe(0);
  });

  it('unticking sends one removal, and the other boxes are untouched', async () => {
    const s = sheet({ granted: [CAT, OTHER], save: async () => ({ granted: false, changed: true }) });
    await s.toggle()(CAT);
    expect(s.save).toHaveBeenCalledWith(MEMBER, CAT, false, ORG, 'account-me');
    expect(s.granted()).toEqual([OTHER]);
  });

  it('a box whose change is out sends no second request', async () => {
    const s = sheet({ granted: [], save: async () => ({ granted: true, changed: true }) });
    s.catsInFlight.current.add(CAT);
    await s.toggle()(CAT);
    expect(s.save).not.toHaveBeenCalled();
    expect(s.painted).toEqual([]);
  });

  it.each([
    ['a grant', [] as string[], 'Could not grant access'],
    ['a removal', [CAT], 'Could not revoke access'],
  ])('a refused %s puts the box back and says the server’s sentence', async (_label, granted, title) => {
    const s = sheet({
      granted,
      save: async () => {
        throw new Error('refused');
      },
      failure: { message: 'You do not have access to do that.', refused: true, stale: false },
    });
    await s.toggle()(CAT);
    expect(s.granted()).toEqual(granted);
    expect(s.alert).toHaveBeenCalledTimes(1);
    expect(s.alert).toHaveBeenCalledWith(title, 'You do not have access to do that.');
    expect(s.readMemberCategoryGrants).not.toHaveBeenCalled();
    expect(s.catsInFlight.current.size).toBe(0);
  });

  const noAnswer = {
    save: async () => {
      throw new Error('no answer');
    },
    failure: { message: 'Could not reach the server.', refused: false, stale: false },
  };

  it.each([
    ['a grant', [] as string[], [CAT]],
    ['a removal', [CAT], [] as string[]],
  ])(
    'after no answer for %s, grants read again that show it saved: the boxes show it and nothing is said',
    async (_label, granted, read) => {
      const s = sheet({ granted, ...noAnswer, grants: { data: read, error: null } });
      await s.toggle()(CAT);
      expect(s.readMemberCategoryGrants).toHaveBeenCalledTimes(1);
      expect(s.readMemberCategoryGrants).toHaveBeenCalledWith(s.client, ORG, 'account-dana');
      expect(s.granted()).toEqual(read);
      expect(s.alert).not.toHaveBeenCalled();
      expect(s.setCatsFailed).not.toHaveBeenCalled();
      expect(s.catsInFlight.current.size).toBe(0);
    },
  );

  it.each([
    ['a grant', [] as string[], [OTHER], 'Could not grant access'],
    ['a removal', [CAT], [CAT, OTHER], 'Could not revoke access'],
  ])(
    'after no answer for %s, grants read again that do not show it: the boxes show what was read, and it is said',
    async (_label, granted, read, title) => {
      const s = sheet({ granted, ...noAnswer, grants: { data: read, error: null } });
      await s.toggle()(CAT);
      expect(s.granted()).toEqual([...read].sort());
      expect(s.alert).toHaveBeenCalledTimes(1);
      expect(s.alert).toHaveBeenCalledWith(title, 'Could not reach the server.');
      expect(s.setCatsFailed).not.toHaveBeenCalled();
    },
  );

  // The sheet can be closed before the read answers, and then its failed
  // state is never seen: the alert is what tells the person.
  it.each([
    ['a grant', [] as string[], 'Access change not confirmed'],
    ['a removal', [CAT], 'Access change not confirmed'],
  ])(
    'after no answer for %s and a read that fails, the boxes are not shown and it is said',
    async (_label, granted, title) => {
      const s = sheet({
        granted,
        ...noAnswer,
        grants: { data: null, error: { message: 'offline' } },
      });
      await s.toggle()(CAT);
      expect(s.setCatsFailed).toHaveBeenCalledTimes(1);
      expect(s.setCatsFailed).toHaveBeenCalledWith(true);
      expect(s.alert).toHaveBeenCalledTimes(1);
      expect(s.alert).toHaveBeenCalledWith(title, 'Could not reach the server.');
      expect(s.catsInFlight.current.size).toBe(0);
    },
  );

  const changedMeanwhile = {
    save: async () => {
      throw new Error('conflict');
    },
    failure: { message: 'Reload and try again.', refused: true, stale: true },
  };

  it('a grant that changed meanwhile is read again too, and said when the box is not as asked', async () => {
    const s = sheet({
      granted: [CAT],
      ...changedMeanwhile,
      grants: { data: [CAT, OTHER], error: null },
    });
    await s.toggle()(CAT);
    expect(s.granted()).toEqual([CAT, OTHER].sort());
    expect(s.alert).toHaveBeenCalledTimes(1);
    expect(s.alert).toHaveBeenCalledWith('Could not revoke access', 'Reload and try again.');
  });

  it('a grant that changed meanwhile and reads as asked says nothing', async () => {
    const s = sheet({ granted: [CAT], ...changedMeanwhile, grants: { data: [OTHER], error: null } });
    await s.toggle()(CAT);
    expect(s.granted()).toEqual([OTHER]);
    expect(s.alert).not.toHaveBeenCalled();
  });

  it('grants read again after the account or workspace changed are not drawn or said', async () => {
    const s = sheet({ granted: [], ...noAnswer, grants: { data: [OTHER], error: null } });
    s.readMemberCategoryGrants.mockImplementationOnce(async () => {
      s.shownForRef.current = `account-other:${ORG}`;
      return { data: [OTHER], error: null };
    });
    await s.toggle()(CAT);
    // Only the paint made before the answer.
    expect(s.painted).toEqual([[CAT]]);
    expect(s.alert).not.toHaveBeenCalled();
    expect(s.setCatsFailed).not.toHaveBeenCalled();
  });

  it('an answer that comes after the account or workspace changed says nothing', async () => {
    const s = sheet({
      granted: [],
      save: async () => {
        s.shownForRef.current = `account-other:${ORG}`;
        throw new Error('refused');
      },
      failure: { message: 'Refused.', refused: true, stale: false },
    });
    await s.toggle()(CAT);
    expect(s.alert).not.toHaveBeenCalled();
    expect(s.catsInFlight.current.size).toBe(0);
  });
});

/**
 * WIRING PINS, at source level: what the screen hands to the functions above.
 */
const code = readFileSync(path.resolve(__dirname, '../..', USERS), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
const flat = code.replace(/\s+/g, ' ');

describe('the screen', () => {
  it('a role picked in the sheet goes to the question, never straight to the change', () => {
    expect(flat).toContain('onSelect={(role) => { if (editing) askRoleChange(editing, role); }}');
    expect(flat.match(/changeRole\(/g)).toHaveLength(2);
    expect(flat).toContain(
      '{ text: question.change, onPress: () => { if (shownForRef.current !== askedFor) return; void changeRole(member, nextRole); }, },',
    );
    expect(flat).toContain('const askedFor = shownFor;');
  });

  it('offers the picker by members:update_role, and not for a member whose change is out', () => {
    expect(flat).toContain('const canChangeRoles = canChangeMemberRoles(role, permissions);');
    expect(flat.match(/canChangeRoles=\{canChangeRoles && !roleBusyIds\.has\(u\.id\)\}/g)).toHaveLength(2);
  });

  it('keeps each member’s membership id, the id the server is asked to change', () => {
    expect(flat).toContain('id: m.id,');
    expect(flat).not.toContain('(m as ');
  });

  it('hands the sheet the account and the account-and-workspace ref its requests are sent under', () => {
    expect(flat).toContain('userId={userId} shownForRef={shownForRef}');
  });

  it('saves neither a role nor a category grant itself', () => {
    // No table is named in the screen at all: every read and every save goes
    // through a function of members-api.ts or org-members.ts.
    expect(flat.includes('.from(')).toBe(false);
    expect(flat.includes('.rpc(')).toBe(false);
    expect(/\.(update|insert|upsert)\(/.test(flat)).toBe(false);
  });
});
