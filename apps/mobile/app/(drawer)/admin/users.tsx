import { Check, ChevronRight, Mail, Users } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { plainAddressMailtoUrl } from '@stockpilot/core';

import { Card } from '@/components/ui/card';
import { CheckboxMark } from '@/components/ui/checkbox';
import { DataListScreen } from '@/components/data-list-screen';
import { GlassSheetBackdrop } from '@/components/ui/glass/parts';
import {
  GLASS_SHEET_CARD,
  glassGrabber,
  glassRowSub,
  glassScrim,
} from '@/components/ui/glass/primitive-styles';
import {
  GLASS_BARE_CARD,
  GlassJoinedRow,
  GlassMonogram,
} from '@/components/ui/glass/screens/admin';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Modal } from '@/components/ui/modal';
import { Pill } from '@/components/ui/pill';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { useAuth } from '@/lib/auth-context';
import { canChangeMemberRoles, interpretMemberRoleWrite } from '@/lib/member-role-write';
import { joinMemberProfiles, loadOrgMembers } from '@/lib/org-members';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useOrg } from '@/lib/use-org';
import { ADMIN_NOT_AVAILABLE, ADMIN_RESTRICTED_TITLE } from '@/lib/admin-gate-view';
import { createSequenceGuard } from '@/lib/debounced-list-load';
import { useRole } from '@/lib/use-role';
import { useAdminGate } from '@/lib/use-screen-access';
import { supabase } from '@/lib/supabase';
import { FONT, SHADOW } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';
import { shouldShowDisabledBadge } from '@/lib/user-admin-badges';

interface UserRow {
  user_id: string;
  role: string;
  accepted_at: string | null;
  invited_email: string | null;
  created_at: string;
  profile: {
    full_name: string | null;
    avatar_url: string | null;
    email: string | null;
    // Set when a platform god-admin disabled this account (mig 0308).
    // STATUS ONLY — disabled_reason/disabled_by are never fetched here;
    // 0311 keeps those columns service-role-only, and this screen has no
    // business showing a colleague's disable reason or who disabled them.
    // Disable doesn't remove org membership, so the row stays listed.
    disabled_at: string | null;
  } | null;
}

const NO_ROWS: UserRow[] = [];

const ROLE_PILL: Record<string, { label: string; status: 'ok' | 'warn' | 'crit' | 'default' }> = {
  owner: { label: 'OWNER', status: 'ok' },
  admin: { label: 'ADMIN', status: 'ok' },
  manager: { label: 'MANAGER', status: 'default' },
  staff: { label: 'STAFF', status: 'default' },
  writer: { label: 'WRITER', status: 'default' },
  viewer: { label: 'VIEWER', status: 'default' },
};

// Roles assignable from the role picker. `owner` is intentionally
// excluded — ownership transfers must go through a separate flow with
// stronger guardrails (mirrors the web app's behavior).
const ASSIGNABLE_ROLES = ['admin', 'manager', 'staff', 'viewer'] as const;
type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

const ROLE_DESCRIPTION: Record<AssignableRole, string> = {
  admin: 'Full access — invite, remove, edit roles, change settings.',
  manager: 'Manage inventory, warehouses, POs, and counts. No member admin.',
  staff: 'Day-to-day inventory operations. Cannot change settings.',
  viewer: 'Read-only access to categories they\'re granted on the web.',
};

/**
 * Admin · Users: org members with their roles, the role picker and the
 * viewer category access. Owners and admins only; a role change also needs
 * members:update_role, and applies on tap as before.
 *
 * The look (redesign P5.10): the device mode's palette; a failed member read
 * is the list's failed state (its words, a warning glyph, an alert), never
 * "No users yet." and never a role change offered on it. The role picker is
 * the sheet every other phone sheet is: a "Close" scrim beside the card,
 * VoiceOver kept inside, each role a radio with its state, each category a
 * checkbox with the shared box and its state, and Done a named button in a
 * 44pt frame. A member's email link, unreachable for VoiceOver inside the
 * card, is offered as an action on the card.
 */
export default function UsersAdmin() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  // Liquid Glass (inferred from Routes-Gallery-2's team rows): the members as
  // one grouped surface, and the role picker as the iOS sheet.
  const lg = useGlass();
  const { orgId } = useOrg();
  const { role } = useRole();
  // Opens for the member the side menu offers it to (organization:update,
  // the permission the web's Admin pages check), never by role
  // (use-screen-access.ts useAdminGate).
  const gate = useAdminGate('/admin/users');
  const allowed = gate.view.kind === 'open';
  const waiting = gate.view.kind === 'wait';
  // Effective (override-aware) permission set — the same source the drawer
  // gates its nav on. See canChangeMemberRoles for why the role is the
  // fallback while it loads.
  const permissions = useEffectivePermissions();
  const canChangeRoles = canChangeMemberRoles(role, permissions);
  // The rows with the workspace and the account they were read for, drawn
  // only for both: after a switch, never the previous workspace's members
  // while this one's read is out, or after it failed; and never one
  // account's read for the next (a sign-in with the screen still open).
  const [list, setList] = React.useState<{
    orgId: string;
    userId: string | null;
    rows: UserRow[];
  } | null>(null);
  const rows =
    list !== null && list.orgId === orgId && list.userId === userId ? list.rows : NO_ROWS;
  // Only the newest read changes the list: an older one that lands last
  // (the previous workspace's, or a slow refresh) is dropped.
  const guard = React.useRef(createSequenceGuard());
  // The member list did not load. An empty list here is then an error, not
  // "No users yet.", and no row (so no role change) is offered. Set by every
  // load that completes (not cleared at its start, which would flash "No
  // users yet." during a pull-to-refresh).
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  // The member whose role sheet is open, with the workspace and the account it
  // was opened in: a switch, or another account's sign-in, closes it.
  const [editingFor, setEditingFor] = React.useState<{
    orgId: string;
    userId: string | null;
    row: UserRow;
  } | null>(null);
  function roleSheetRow(): UserRow | null {
    return editingFor !== null && editingFor.orgId === orgId && editingFor.userId === userId
      ? editingFor.row
      : null;
  }
  const editing = roleSheetRow();
  const setEditing = (row: UserRow | null) =>
    setEditingFor(row !== null && orgId ? { orgId, userId, row } : null);
  // The account and workspace on screen: a role change answered after either
  // changed says nothing to the next account.
  const shownFor = `${userId ?? ''}:${orgId ?? ''}`;
  const shownForRef = React.useRef(shownFor);
  React.useLayoutEffect(() => {
    shownForRef.current = shownFor;
  });

  const load = React.useCallback(async () => {
    const token = guard.current.next();
    if (!orgId || !allowed) {
      setLoading(false);
      return;
    }
    const forOrg = orgId;
    const forUser = userId;
    // The embed `profile:user_profiles!user_id (...)` previously resolved
    // to zero rows because `organization_members` has TWO foreign keys
    // into `user_profiles` (`user_id` and `invited_by`). PostgREST
    // ambiguity made the embed return null silently and we dropped the
    // whole row. Two-step fetch avoids the ambiguity entirely.
    // `invited_email` lives on `organization_invites`, not on
    // `organization_members` — including it here previously crashed the
    // whole query with `column ... does not exist` and returned zero
    // rows.
    //
    // Both reads live in loadOrgMembers: paged, batched, and THROWING on
    // either failure. A failed profile read used to render every member as
    // "Unnamed" with no DISABLED badge while still offering the role picker.
    try {
      const { members, profiles } = await loadOrgMembers<{
        id: string;
        full_name: string | null;
        avatar_url: string | null;
        email: string | null;
        disabled_at: string | null;
      }>(supabase, orgId, { profileColumns: 'id, full_name, avatar_url, email, disabled_at' });
      if (!guard.current.isCurrent(token)) return;
      setList({
        orgId: forOrg,
        userId: forUser,
        rows: joinMemberProfiles(members, profiles).map(({ member: m, profile: p }) => ({
          user_id: m.user_id,
          role: m.role,
          accepted_at: m.accepted_at,
          invited_email: null,
          created_at: m.created_at ?? '',
          profile: p
            ? {
                full_name: p.full_name ?? null,
                avatar_url: p.avatar_url ?? null,
                email: p.email ?? null,
                disabled_at: p.disabled_at ?? null,
              }
            : null,
        })),
      });
      setLoadFailed(false);
    } catch (e) {
      if (!guard.current.isCurrent(token)) return;
      console.warn('[admin/users] members load failed:', e instanceof Error ? e.message : e);
      setList(null);
      setLoadFailed(true);
    }
    setLoading(false);
  }, [orgId, userId, allowed]);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount: every set is post-await except the pre-await guard that resolves loading for the unauthorized; the effect synchronizes with the server
    if (!waiting) void load();
  }, [load, waiting]);

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  if (gate.view.kind === 'restricted') {
    return (
      <DataListScreen
        eyebrow={lg ? 'Admin · Users' : 'ADMIN · USERS'}
        title="Users"
        italic="."
        emptyIcon={Users}
        emptyTitle={ADMIN_RESTRICTED_TITLE}
        emptyBody={ADMIN_NOT_AVAILABLE['/admin/users']}
        centerStateHeadings
        data={[]}
        loading={false}
        keyExtractor={() => ''}
        renderItem={() => <View />}
      />
    );
  }

  // Not synced yet for this member, or the saved access could not be read:
  // said under the screen's own title; a pull syncs or reads it again.
  if (gate.view.kind === 'message') {
    return (
      <DataListScreen
        eyebrow={lg ? 'Admin · Users' : 'ADMIN · USERS'}
        title="Users"
        italic="."
        emptyIcon={Users}
        emptyTitle=""
        emptyBody=""
        failed={{ title: gate.view.title, body: gate.view.body }}
        centerStateHeadings
        data={[]}
        loading={false}
        refreshing={gate.retrying}
        onRefresh={gate.retry}
        keyExtractor={() => ''}
        renderItem={() => <View />}
      />
    );
  }

  const accepted = rows.filter((r) => r.accepted_at).length;
  const pending = rows.length - accepted;

  async function changeRole(member: UserRow, nextRole: AssignableRole) {
    if (!orgId) return;
    if (member.role === nextRole) {
      setEditing(null);
      return;
    }
    if (member.role === 'owner') {
      Alert.alert(
        'Owner role',
        'Ownership transfers are handled in a separate flow on the web app.',
      );
      return;
    }
    if (member.user_id === user?.id) {
      Alert.alert(
        'Cannot change own role',
        'Ask another admin to change your role — this prevents accidentally locking yourself out.',
      );
      return;
    }
    // Parity with the web service's assertPermission(ctx, 'members:update_role').
    // The table's RLS (0140) only asks for the admin ROLE, so an admin whose
    // members:update_role was revoked by a 0207 override is refused on web and
    // used to succeed here. This gate is app-layer parity, not enforcement —
    // see member-role-write.ts for what closing it properly requires.
    if (!canChangeRoles) {
      Alert.alert(
        'Not allowed',
        'Your account does not have permission to change member roles.',
      );
      setEditing(null);
      return;
    }
    setEditing(null);
    const startedFor = shownForRef.current;
    // ROW-PROOF (recurring pattern #2). PostgREST answers a row-count-0 UPDATE
    // with 204 and error === null, so the previous `const { error } = await …`
    // treated an RLS refusal — or a member removed a moment earlier — as
    // success. `.select('user_id').maybeSingle()` makes the returned row the
    // proof, and the list is painted only after that proof arrives: the old
    // code painted the new role BEFORE the write, so a silent failure stayed on
    // screen looking saved.
    const written = await supabase
      .from('organization_members')
      .update({ role: nextRole })
      .eq('organization_id', orgId)
      .eq('user_id', member.user_id)
      .select('user_id')
      .maybeSingle();
    if (shownForRef.current !== startedFor) return;
    const result = interpretMemberRoleWrite(written);
    if (!result.ok) {
      console.warn('[admin/users] role update failed:', result.message);
      Alert.alert('Could not change role', result.message);
      return;
    }
    // Only into the list of the workspace the change was made in.
    const changedIn = orgId;
    setList((prev) =>
      prev !== null && prev.orgId === changedIn && prev.userId === userId
        ? {
            ...prev,
            rows: prev.rows.map((r) =>
              r.user_id === member.user_id ? { ...r, role: nextRole } : r,
            ),
          }
        : prev,
    );
  }

  return (
    <>
      <DataListScreen
        eyebrow={
          lg
            ? loadFailed
              ? 'Admin · Users'
              : `Admin · ${accepted} ${accepted === 1 ? 'member' : 'members'}${pending > 0 ? ` · ${pending} pending` : ''}`
            : loadFailed
              ? 'ADMIN · USERS'
              : `ADMIN · ${accepted} MEMBERS${pending > 0 ? ` · ${pending} PENDING` : ''}`
        }
        title="Users"
        italic="."
        emptyTitle="No users yet."
        emptyBody="Invite teammates on the web — pending and active members show here."
        emptyIcon={Users}
        failed={
          loadFailed
            ? {
                title: 'Could not load users.',
                body: 'Check your connection and pull down to try again.',
              }
            : null
        }
        data={rows}
        loading={loading || waiting}
        refreshing={refreshing}
        onRefresh={refresh}
        keyExtractor={(u, i) => u.user_id || `pending-${i}`}
        renderItem={
          lg
            ? (u, i) => (
                <GlassJoinedRow lg={lg} index={i} count={rows.length}>
                  <UserCard
                    user={u}
                    isSelf={u.user_id === user?.id}
                    canChangeRoles={canChangeRoles}
                    onPress={() => setEditing(u)}
                  />
                </GlassJoinedRow>
              )
            : (u) => (
                <UserCard
                  user={u}
                  isSelf={u.user_id === user?.id}
                  // Same gate changeRole enforces — an admin without
                  // members:update_role should not be offered the picker at all.
                  canChangeRoles={canChangeRoles}
                  onPress={() => setEditing(u)}
                />
              )
        }
      />
      <RolePickerSheet
        // Reset-by-remount: each open (and each member) is a fresh session, so
        // the sheet's category state starts from its useState initial values
        // instead of an on-open reset effect.
        key={editing ? editing.user_id : 'closed'}
        member={editing}
        orgId={orgId}
        onDismiss={() => setEditing(null)}
        onSelect={(role) => {
          if (editing) void changeRole(editing, role);
        }}
      />
    </>
  );
}

function UserCard({
  user,
  isSelf,
  canChangeRoles,
  onPress,
}: {
  user: UserRow;
  isSelf: boolean;
  canChangeRoles: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  const pending = !user.accepted_at;
  // Screen-level access gate (see UsersAdmin above) already decides who
  // reaches this card at all — same predicate the row's edit affordance
  // (canEdit below) relies on. No further per-row gate needed for a status
  // pill that isn't itself an admin action.
  const disabled = shouldShowDisabledBadge(user.profile);
  const name = user.profile?.full_name ?? user.profile?.email ?? user.invited_email ?? 'Unnamed';
  const email = user.profile?.email ?? user.invited_email;
  // A link only for one plain address (core plainAddressMailtoUrl). Before,
  // `mailto:${email}` opened whatever was stored, so an address such as
  // "a@b.com?bcc=x@y.z" or one with an invisible character opened a message
  // to someone the card does not show. Any other text is shown, not linked,
  // and VoiceOver is not offered an Email action for it.
  const mailto = plainAddressMailtoUrl(email);
  const avatar = user.profile?.avatar_url ?? null;
  const initials = name
    .split(/[\s._-]+/)
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const pill = ROLE_PILL[user.role] ?? { label: user.role.toUpperCase(), status: 'default' as const };
  // Owner role and self both block role editing — owner needs the
  // transferOwnership flow, self-edit is blocked to avoid lockout.
  const canEdit = canChangeRoles && user.role !== 'owner' && !isSelf;
  // The email link under the name is a real 44pt frame (it was its 15pt line
  // alone), the line centred in it by the row's alignItems; the frame's own
  // space stands in for the 3pt gap under the name, so the card grows about
  // 27pt and the frame lies over neither the name nor the card's padding.
  const openEmail = () => {
    if (mailto) Linking.openURL(mailto).catch(() => undefined);
  };
  return (
    <Pressable
      onPress={canEdit ? onPress : undefined}
      disabled={!canEdit}
      accessibilityRole={canEdit ? 'button' : undefined}
      // iOS folds the card's children into the card for VoiceOver, so the
      // email link inside it is offered as an action here (swipe up or
      // down); a double tap still opens the role picker where it did.
      accessibilityActions={userCardActions(canEdit, mailto ? email : null)}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'email') openEmail();
        else if (e.nativeEvent.actionName === 'activate' && canEdit) onPress();
      }}
      style={({ pressed }) =>
        lg
          ? { transform: [{ scale: pressed && canEdit ? 0.98 : 1 }] }
          : { opacity: pressed && canEdit ? 0.85 : 1 }
      }
    >
      <Card padding={14} style={lg ? GLASS_BARE_CARD : undefined}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: lg ? 12 : 14 }}>
        {avatar ? (
          <Image
            source={{ uri: avatar }}
            style={
              lg
                ? { width: 36, height: 36, borderRadius: 18 }
                : { width: 40, height: 40, borderRadius: 20 }
            }
          />
        ) : lg ? (
          <GlassMonogram initials={initials || '··'} name={name} />
        ) : (
          <View
            style={{
              width: 40,
              height: 40,
              borderRadius: 20,
              borderWidth: 1.4,
              borderColor: c.ink3,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Mono size={11} tracking={0.04} color={c.ink}>
              {initials || '··'}
            </Mono>
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Body size={15} color={c.ink} style={{ fontFamily: FONT.display }}>
            {name}
          </Body>
          {email && mailto ? (
            <Pressable
              onPress={openEmail}
              style={({ pressed }) => ({
                minHeight: 44,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Mail
                size={lg ? 13 : 11}
                color={lg ? c.ink3 : c.ink4}
                strokeWidth={lg ? 1.8 : 1.5}
              />
              <Mono size={11} tracking={0.04} color={c.ink3} style={lg ? glassRowSub(lg) : undefined}>
                {email}
              </Mono>
            </Pressable>
          ) : email ? (
            // Not one plain address: the same words in the same frame, with
            // no touchable and no Mail glyph, so nothing offers to open Mail.
            <View style={{ minHeight: 44, justifyContent: 'center' }}>
              <Mono size={11} tracking={0.04} color={c.ink3} style={lg ? glassRowSub(lg) : undefined}>
                {email}
              </Mono>
            </View>
          ) : null}
        </View>
          <View style={{ alignItems: 'flex-end', gap: 6 }}>
            {pill.status === 'default' ? (
              <Pill>{pill.label}</Pill>
            ) : (
              <Pill status={pill.status}>{pill.label}</Pill>
            )}
            {disabled ? <Pill status="crit">DISABLED</Pill> : null}
            {pending ? <Pill status="warn">PENDING</Pill> : null}
          </View>
          {canEdit ? (
            <ChevronRight
              size={lg ? 14 : 16}
              color={lg ? lg.ios.l2 : c.ink4}
              strokeWidth={lg ? 1.8 : 1.5}
              style={{ marginLeft: 4 }}
            />
          ) : null}
        </View>
      </Card>
    </Pressable>
  );
}

/**
 * The card's VoiceOver actions: open the role picker (when the member's role
 * can be changed here) and email the member (when there is an address).
 */
function userCardActions(
  canEdit: boolean,
  email: string | null | undefined,
): { name: string; label?: string }[] | undefined {
  const actions: { name: string; label?: string }[] = [];
  if (canEdit) actions.push({ name: 'activate' });
  if (email) actions.push({ name: 'email', label: `Email ${email}` });
  return actions.length > 0 ? actions : undefined;
}

interface CategoryRow {
  id: string;
  name: string;
}

function RolePickerSheet({
  member,
  orgId,
  onSelect,
  onDismiss,
}: {
  member: UserRow | null;
  orgId: string | null;
  onSelect: (role: AssignableRole) => void;
  onDismiss: () => void;
}) {
  const { c, mode } = useTheme();
  // Liquid Glass: the iOS sheet (.ios-sheet.glass-strong), each role a
  // grouped option with the accent mark, as the app's other glass sheets.
  const lg = useGlass();
  const [categories, setCategories] = React.useState<CategoryRow[]>([]);
  const [grantedIds, setGrantedIds] = React.useState<Set<string>>(new Set());
  // Either read failed: said, never "No categories yet." and never a list of
  // clear boxes that may not be what this viewer can read.
  const [catsFailed, setCatsFailed] = React.useState(false);

  // Only viewers actually use the per-category grant table; load it lazily
  // when the sheet opens for a viewer member.
  const showCategoryAccess = member?.role === 'viewer';

  // The parent keys this sheet per open (key={member.user_id}), so a fresh
  // mount IS the "sheet opened" moment: catsLoading starts true exactly when
  // the effect below will fetch, instead of a synchronous set-on-open.
  const [catsLoading, setCatsLoading] = React.useState(
    Boolean(member && orgId && showCategoryAccess),
  );

  React.useEffect(() => {
    if (!member || !orgId || !showCategoryAccess) return;
    let cancelled = false;
    void (async () => {
      const [catsResp, grantsResp] = await Promise.all([
        supabase
          .from('categories')
          .select('id, name')
          .eq('organization_id', orgId)
          // Deleting a category soft-deletes it, so without this the picker
          // lists the tombstone alongside its live replacement and every
          // re-created category reads as a duplicate. Web has always filtered
          // here (dashboard/team/page.tsx); this screen was the one that did not.
          .is('deleted_at', null)
          .order('name', { ascending: true }),
        supabase
          .from('user_category_assignments')
          .select('category_id')
          .eq('organization_id', orgId)
          .eq('user_id', member.user_id),
      ]);
      if (cancelled) return;
      if (catsResp.error) console.warn('[admin/users] categories fetch:', catsResp.error.message);
      if (grantsResp.error) console.warn('[admin/users] grants fetch:', grantsResp.error.message);
      if (catsResp.error || grantsResp.error) {
        setCatsFailed(true);
        setCatsLoading(false);
        return;
      }
      setCategories((catsResp.data ?? []) as CategoryRow[]);
      setGrantedIds(
        new Set(((grantsResp.data ?? []) as { category_id: string }[]).map((g) => g.category_id)),
      );
      setCatsLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [member, orgId, showCategoryAccess]);

  async function toggleCategory(categoryId: string) {
    if (!member || !orgId) return;
    const isGranted = grantedIds.has(categoryId);
    const next = new Set(grantedIds);
    if (isGranted) next.delete(categoryId);
    else next.add(categoryId);
    setGrantedIds(next);
    if (isGranted) {
      const { error } = await supabase
        .from('user_category_assignments')
        .delete()
        .eq('organization_id', orgId)
        .eq('user_id', member.user_id)
        .eq('category_id', categoryId);
      if (error) {
        console.warn('[admin/users] revoke category failed:', error.message);
        Alert.alert('Could not revoke access', error.message);
        setGrantedIds(grantedIds);
      }
    } else {
      const { error } = await supabase.from('user_category_assignments').insert({
        organization_id: orgId,
        user_id: member.user_id,
        category_id: categoryId,
      });
      if (error) {
        console.warn('[admin/users] grant category failed:', error.message);
        Alert.alert('Could not grant access', error.message);
        setGrantedIds(grantedIds);
      }
    }
  }

  if (!member) return null;
  const name = member.profile?.full_name ?? member.profile?.email ?? 'this user';
  return (
    <Modal visible animationType="slide" transparent onRequestClose={onDismiss}>
      {/* accessibilityViewIsModal keeps VoiceOver inside the open sheet;
          onAccessibilityTap makes a VoiceOver double-tap on the scrim close
          it directly (iOS otherwise taps the scrim's centre, which the card
          covers); the two-finger scrub closes it too. */}
      <View
        style={pickerStyles.container}
        accessibilityViewIsModal
        onAccessibilityEscape={onDismiss}
      >
        <Pressable
          onPress={onDismiss}
          onAccessibilityTap={onDismiss}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: mode === 'dark' ? 'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)' },
            lg && glassScrim(lg),
          ]}
        />
        <View
          style={[
            pickerStyles.sheet,
            { backgroundColor: c.card, borderColor: c.hair },
            SHADOW.sheet,
            lg && GLASS_SHEET_CARD,
          ]}
        >
          {lg ? <GlassSheetBackdrop /> : null}
          <View
            style={[pickerStyles.grabber, { backgroundColor: c.ink5 }, lg && glassGrabber(lg)]}
          />
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 12 }}
          >
            <Eyebrow>CHANGE ROLE</Eyebrow>
            <Display size={22} style={{ marginTop: 8 }}>
              Set role for <Em>{name}.</Em>
            </Display>
            <View style={{ marginTop: 18, gap: 8 }}>
              {ASSIGNABLE_ROLES.map((role) => {
                const selected = member.role === role;
                return (
                  <Pressable
                    key={role}
                    onPress={() => onSelect(role)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    style={({ pressed }) => [
                      pickerStyles.option,
                      {
                        borderColor: selected ? c.ink : c.hair2,
                        backgroundColor: selected ? c.sunk : 'transparent',
                        opacity: pressed ? 0.8 : 1,
                      },
                      lg && {
                        borderRadius: 16,
                        borderColor: selected ? lg.g.accent : lg.g.cardLine,
                        backgroundColor: selected ? lg.g.selFill : lg.g.cardFill,
                        opacity: 1,
                        transform: [{ scale: pressed ? 0.98 : 1 }],
                      },
                    ]}
                  >
                    <View style={{ flex: 1 }}>
                      <Body size={15} color={c.ink} style={{ fontFamily: FONT.display }}>
                        {role[0].toUpperCase() + role.slice(1)}
                      </Body>
                      <Body size={12.5} muted style={{ marginTop: 2 }}>
                        {ROLE_DESCRIPTION[role]}
                      </Body>
                    </View>
                    {selected ? (
                      <Check size={16} color={lg ? lg.g.accentText : c.ink} strokeWidth={2} />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>

            {showCategoryAccess ? (
              <View style={{ marginTop: 22 }}>
                <Eyebrow>VIEWER ACCESS · CATEGORIES</Eyebrow>
                <Body size={12.5} muted style={{ marginTop: 8 }}>
                  Pick which categories this viewer can read. Items in unchecked categories stay
                  hidden from them.
                </Body>
                {catsLoading ? (
                  <ActivityIndicator color={c.ink} style={{ marginTop: 18 }} />
                ) : catsFailed ? (
                  <Body
                    size={12.5}
                    color={c.critText}
                    accessibilityRole="alert"
                    style={{ marginTop: 12 }}
                  >
                    Could not load the categories. Close this sheet and open it again.
                  </Body>
                ) : categories.length === 0 ? (
                  <Body size={12.5} muted style={{ marginTop: 12 }}>
                    No categories yet. Create one on the web first.
                  </Body>
                ) : (
                  <View style={{ marginTop: 10, gap: 6 }}>
                    {categories.map((cat) => {
                      const granted = grantedIds.has(cat.id);
                      return (
                        <Pressable
                          key={cat.id}
                          onPress={() => toggleCategory(cat.id)}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: granted }}
                          accessibilityLabel={cat.name}
                          style={({ pressed }) => [
                            pickerStyles.catRow,
                            {
                              borderColor: granted ? c.ink : c.hair2,
                              backgroundColor: granted ? c.sunk : 'transparent',
                              opacity: pressed ? 0.8 : 1,
                            },
                            lg && {
                              borderRadius: 14,
                              borderColor: granted ? lg.g.accent : lg.g.cardLine,
                              backgroundColor: granted ? lg.g.selFill : lg.g.cardFill,
                              opacity: 1,
                              transform: [{ scale: pressed ? 0.98 : 1 }],
                            },
                          ]}
                        >
                          <CheckboxMark checked={granted} />
                          <Body
                            size={14}
                            color={c.ink}
                            style={{ flex: 1, fontFamily: FONT.display }}
                          >
                            {cat.name}
                          </Body>
                        </Pressable>
                      );
                    })}
                  </View>
                )}
              </View>
            ) : null}

            <Pressable
              onPress={onDismiss}
              accessibilityRole="button"
              style={({ pressed }) => [pickerStyles.cancel, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Mono
                size={lg ? 17 : 13}
                tracking={lg ? 0 : 0.04}
                color={lg ? lg.g.accentText : c.ink3}
                style={lg ? lg.font.displaySemi : { fontFamily: FONT.display }}
              >
                Done
              </Mono>
            </Pressable>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const pickerStyles = StyleSheet.create({
  // Fills the modal; the scrim and the sheet are both pinned inside it, the
  // sheet to the bottom edge as before.
  container: { flex: 1 },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '85%',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 36,
  },
  // Decoration only (the sheet has no drag): the faintest ink, per mode.
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginBottom: 14,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    gap: 12,
  },
  catRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    minHeight: 44,
    gap: 10,
  },
  // A 44pt frame around the word (it was the word and 10pt of padding).
  cancel: {
    marginTop: 16,
    alignSelf: 'center',
    padding: 10,
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
