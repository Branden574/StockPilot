import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, TriangleAlert, WifiOff } from 'lucide-react-native';
import * as React from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { POLICY_MEMBER_COPY, POLICY_PAGE_COPY, POLICY_PHONE_COPY } from '@stockpilot/core';

import { PolicyTextItemView } from '@/components/policy-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { IconChip } from '@/components/ui/row';
import { Body, Display } from '@/components/ui/text';
import { useAuth } from '@/lib/auth-context';
import { fontScaleKey } from '@/lib/dynamic-type-layout';
import {
  acknowledgePolicy,
  policyVersionParam,
  readPolicy,
  type MobilePolicyRead,
  type PolicyTextResult,
} from '@/lib/policies-api';
import { notePoliciesChanged } from '@/lib/policies-state';
import { AGREE_START, agreeReducer, COULD_NOT_REFRESH, readAgain, sendAgreement } from '@/lib/policy-agree';
import {
  policyAgreeOffer,
  policyConfirmWords,
  policyMetaLine,
  policyMetaSpoken,
  policyNotes,
  policyScreenPath,
  policyTextItems,
  readFailureWords,
  type PolicyNote,
  type PolicyTextItem,
} from '@/lib/policy-view';
import { NOT_SYNCED_YET } from '@/lib/screen-access';
import { useOfflineRef } from '@/lib/use-policies';
import { useTheme } from '@/lib/use-theme';
import { useWorkspace } from '@/lib/use-workspace';

/**
 * ONE POLICY on the phone (security tools part 8), from GET
 * /api/v1/policies/<id> (with ?version=<n>: a version the member agreed to).
 * Top to bottom, as VoiceOver reads it: the title (the stored string, plain
 * text), the kind, version and date, any note (retired; the version the
 * member agreed to; a correction since they acknowledged, with the way to
 * both texts), the words, then "I have read and agree" or when and which
 * version they acknowledged.
 *
 * THE WORDS are drawn ONLY from core's parsePolicyText blocks
 * (policy-view.ts policyTextItems) as plain Text (components/policy-text.tsx):
 * never a link made from the text, never HTML, never a WebView.
 *
 * "I HAVE READ AND AGREE" is offered only when the route says the member can
 * acknowledge AND this phone's own check (core policyCannotShowEveryCharacter,
 * on the title and body exactly as served) finds every character showable
 * (review round 3, S2): otherwise no button, and the words say to open it on
 * the web. The button has a confirm step (core's confirm words); the
 * acknowledgement sends the version id and text hash that came WITH these
 * words and `cannotShowEveryCharacter: false`, the phone's own answer
 * (policy-view.ts acknowledgeBody builds it, and builds none when the check
 * is true). Every outcome is said in plain words (policy-view.ts
 * acknowledgeOutcomeWords): words that changed are read again and shown
 * (the old hash is never sent again); an answer that did not arrive is
 * checked by reading the policy again; nothing is ever said to be saved
 * unless the route said so.
 *
 * Not a lock: the member can leave at any time; nothing queued is touched.
 */
export default function PolicyScreen() {
  const { c } = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string; version?: string }>();
  const policyId = typeof params.id === 'string' ? params.id : '';
  const version = policyVersionParam(params.version);
  const { user } = useAuth();
  const { activeOrgId, loading: workspaceLoading } = useWorkspace();
  const offlineRef = useOfflineRef();
  const userId = user?.id ?? null;
  const who = userId && activeOrgId ? `${userId}|${activeOrgId}|${policyId}|${version ?? ''}` : null;
  const [shown, setShown] = React.useState<{ who: string; result: PolicyTextResult } | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const seqRef = React.useRef(0);
  const { fontScale } = useWindowDimensions();
  const scaleKey = fontScaleKey(fontScale);
  const insets = useSafeAreaInsets();
  // When the confirm step opens under the words, the list follows it to the
  // end once it has grown, so the whole card (and Cancel) is in view.
  // (FlatList's own scrollToEnd measures the footer as it was before it grew,
  // so the offset comes from the new content height and the list's height.)
  const listRef = React.useRef<FlatList<PolicyTextItem>>(null);
  const followEnd = React.useRef(false);
  const listHeight = React.useRef(0);

  // Reads the policy and puts the answer on screen. `keepOnFail`: after a save,
  // a read that fails leaves the words and the confirmed state as they are.
  // Answers whether the read answered and is on screen (a read overtaken by a
  // newer one counts as answered: the newer one decides what is shown).
  const load = React.useCallback(
    async (keepOnFail = false): Promise<boolean> => {
      if (!userId || !activeOrgId) return false;
      const seq = ++seqRef.current;
      const result = await readPolicy(policyId, version, { offline: () => offlineRef.current });
      if (seq !== seqRef.current) return true;
      const key = `${userId}|${activeOrgId}|${policyId}|${version ?? ''}`;
      const answered = result.state === 'ok' && result.value.organizationId === activeOrgId;
      if (!answered && keepOnFail) return false;
      if (result.state === 'ok' && !answered) {
        setShown({ who: key, result: { state: 'could_not_check' } });
        return false;
      }
      setShown({ who: key, result });
      return result.state === 'ok';
    },
    [userId, activeOrgId, policyId, version, offlineRef],
  );

  React.useEffect(() => {
    void load();
  }, [load]);

  async function refresh() {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  // The chip goes to the screen underneath (Home, when a link or the prompt
  // opened this policy), so it says "Back"; "Back to policies" on the failure
  // panel goes to the list itself (dismissTo: the one in the stack, or a new one).
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/policies' as Href);
  };
  const toList = () => router.dismissTo('/policies' as Href);

  const result = shown && shown.who === who ? shown.result : null;
  // With no workspace known the screen says so; it never spins for good
  // (no-workspace-screens.test.ts), like the list screen.
  const noWorkspace = !activeOrgId && !workspaceLoading;
  const read = result?.state === 'ok' ? result.value : null;
  const items: PolicyTextItem[] = React.useMemo(() => (read ? policyTextItems(read.policy.body) : []), [read]);

  return (
    <View style={[styles.root, { backgroundColor: c.paper }]}>
      <SafeAreaView edges={['top']} style={{ backgroundColor: c.paper }}>
        <View style={styles.topbar}>
          <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
        </View>
      </SafeAreaView>
      {read ? (
        <FlatList
          ref={listRef}
          key={`policy-${scaleKey}`}
          data={items}
          keyExtractor={(item) => item.key}
          contentContainerStyle={[styles.list, { paddingBottom: 40 + insets.bottom }]}
          onLayout={(e) => {
            listHeight.current = e.nativeEvent.layout.height;
          }}
          onContentSizeChange={(_w, h) => {
            if (!followEnd.current) return;
            followEnd.current = false;
            listRef.current?.scrollToOffset({ offset: Math.max(0, h - listHeight.current), animated: true });
          }}
          initialNumToRender={12}
          ListHeaderComponent={
            <PolicyHead
              read={read}
              onOpenVersion={(v) =>
                v === null
                  ? router.replace(policyScreenPath(read.policy.policyId) as Href)
                  : router.push(policyScreenPath(read.policy.policyId, v) as Href)
              }
            />
          }
          renderItem={({ item }) => <PolicyTextItemView item={item} />}
          ListFooterComponent={
            <AgreeSection
              key={read.policy.versionId}
              read={read}
              userId={userId!}
              offlineRef={offlineRef}
              reload={(keepOnFail) => load(keepOnFail)}
              onConfirmOpen={() => {
                followEnd.current = true;
              }}
            />
          }
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={c.ink} />
          }
        />
      ) : noWorkspace ? (
        <View style={styles.panel}>
          <TriangleAlert size={32} color={c.warnText} strokeWidth={1.3} />
          <Body style={{ marginTop: 12, textAlign: 'center', maxWidth: 340 }} accessibilityRole="alert">
            {NOT_SYNCED_YET}
          </Body>
        </View>
      ) : result === null ? (
        <ActivityIndicator color={c.ink} style={{ marginTop: 32 }} accessibilityLabel="Loading the policy" />
      ) : (
        <View style={styles.panel}>
          {result.state === 'offline' ? (
            <WifiOff size={32} color={c.ink3} strokeWidth={1.3} />
          ) : (
            <TriangleAlert size={32} color={c.warnText} strokeWidth={1.3} />
          )}
          <Body style={{ marginTop: 12, textAlign: 'center', maxWidth: 340 }} accessibilityRole="alert">
            {readFailureWords(result.state === 'ok' ? 'could_not_check' : result.state, 'policy')}
          </Body>
          {result.state === 'offline' || result.state === 'could_not_check' ? (
            <Button variant="outline" size="sm" onPress={() => void refresh()} style={{ marginTop: 14 }}>
              {POLICY_PAGE_COPY.tryAgain}
            </Button>
          ) : (
            <Button variant="outline" size="sm" onPress={toList} style={{ marginTop: 14 }}>
              {POLICY_PAGE_COPY.backToPolicies}
            </Button>
          )}
        </View>
      )}
    </View>
  );
}

/** The title, the kind, version and date, and the notes: above the words. */
function PolicyHead({
  read,
  onOpenVersion,
}: {
  read: MobilePolicyRead;
  onOpenVersion: (version: number | null) => void;
}) {
  const p = read.policy;
  const notes = policyNotes(p);
  return (
    <View style={styles.head}>
      {/* The stored title, untouched: plain text, never parsed. */}
      <Display size={26} accessibilityRole="header" style={{ lineHeight: 31 }}>
        {p.title}
      </Display>
      <Body muted size={13.5} style={{ marginTop: 8 }} accessibilityLabel={policyMetaSpoken(p)}>
        {policyMetaLine(p)}
      </Body>
      {notes.map((note, i) => (
        <NoteCard key={i} note={note} onOpenVersion={onOpenVersion} />
      ))}
    </View>
  );
}

function NoteCard({ note, onOpenVersion }: { note: PolicyNote; onOpenVersion: (version: number | null) => void }) {
  const { c } = useTheme();
  return (
    <View style={[styles.note, { backgroundColor: c.paper2, borderColor: c.hair }]}>
      {note.lines.map((line, i) => (
        <Body key={i} size={14}>
          {line}
        </Body>
      ))}
      {note.action ? (
        <Button
          variant="outline"
          size="sm"
          wrap
          onPress={() => onOpenVersion(note.action!.version)}
          style={{ alignSelf: 'flex-start', marginTop: 4 }}
        >
          {note.action.label}
        </Button>
      ) : null}
    </View>
  );
}

/**
 * Re-reads the signed-in user, so a session that owes its second step is
 * held at the code screen (mfa-reconcile.ts); the member then presses again.
 * The same call account-delete.ts makes on aal2_required.
 */
function rereadFactors(): void {
  void Promise.all([
    import('@/lib/supabase'),
    import('@/lib/mfa-reconcile'),
    import('@/lib/account-disabled-sign-out'),
  ])
    .then(([{ supabase }, { handOverLiveUser }, { readUserReadSubject, settleRefusedUserRead }]) =>
      // A session the Auth server says is gone signs out (docket B159), only
      // the session the read was made for.
      readUserReadSubject().then((subject) =>
        supabase.auth
          .getUser()
          .then(handOverLiveUser)
          .then((answer) => settleRefusedUserRead(answer, subject)),
      ),
    )
    .catch(() => undefined);
}

/** Under the words: "I have read and agree" with its confirm step, or what the member already did. */
function AgreeSection({
  read,
  userId,
  offlineRef,
  reload,
  onConfirmOpen,
}: {
  read: MobilePolicyRead;
  userId: string;
  offlineRef: React.MutableRefObject<boolean>;
  /** keepOnFail: a read that fails leaves the screen as it is (after a save). */
  reload: (keepOnFail: boolean) => Promise<boolean>;
  onConfirmOpen: () => void;
}) {
  const { c } = useTheme();
  const p = read.policy;
  const offer = policyAgreeOffer(p);
  const [state, dispatch] = React.useReducer(agreeReducer, AGREE_START);
  const ack = state.ack;
  const busy = React.useRef(false);
  const confirm = policyConfirmWords(p);

  // The logic is policy-agree.ts (run by policy-agree.test.ts).
  const send = () =>
    sendAgreement({
      policy: p,
      busy,
      dispatch,
      acknowledge: (body) =>
        acknowledgePolicy(p.policyId, read.organizationId, body, {
          offline: () => offlineRef.current,
          userId,
        }),
      reload: () => reload(true),
      notifyChanged: notePoliciesChanged,
      announce: (words) => AccessibilityInfo.announceForAccessibility(words),
      stepUp: rereadFactors,
    });

  /** Read the policy again: the new words after a change, or whether a lost answer was saved. */
  function readCurrent() {
    void readAgain({ dispatch, reload: () => reload(false) });
  }

  if (offer.kind === 'acknowledged') {
    return (
      <View style={styles.agree}>
        {ack.phase === 'saved' ? (
          <Body size={15} accessibilityRole="alert" style={{ fontWeight: '600' }}>
            {POLICY_PAGE_COPY.confirmDone}
          </Body>
        ) : null}
        <Body size={15}>{offer.line}</Body>
      </View>
    );
  }
  if (offer.kind === 'cannot_show_all') {
    // Review round 3, S2: no button on this device, ever, for these words.
    return (
      <View style={[styles.agree, styles.note, { backgroundColor: c.warnWash, borderColor: c.hair }]}>
        <Body size={15} color={c.warnText} accessibilityRole="alert">
          {offer.words}
        </Body>
      </View>
    );
  }
  if (offer.kind === 'not_current') {
    return (
      <View style={styles.agree}>
        <Body muted size={14}>
          {offer.words}
        </Body>
      </View>
    );
  }
  if (offer.kind === 'none') return <View style={styles.agree} />;

  // Saved, and the re-read has not shown it yet (or could not): the server's
  // own confirming answer, with its date, and no button.
  if (ack.phase === 'saved' && state.confirmed !== null) {
    return (
      <View style={styles.agree}>
        <Body size={15} accessibilityRole="alert" style={{ fontWeight: '600' }}>
          {POLICY_PAGE_COPY.confirmDone}
        </Body>
        <Body size={15}>{state.confirmed}</Body>
        {state.refreshFailed ? (
          <Body muted size={13.5}>
            {COULD_NOT_REFRESH}
          </Body>
        ) : null}
      </View>
    );
  }

  const failed = ack.phase === 'failed' ? ack : null;
  return (
    <View style={styles.agree}>
      {failed ? (
        <View style={[styles.note, { backgroundColor: c.warnWash, borderColor: c.hair }]}>
          <Body size={14.5} color={c.warnText} accessibilityRole="alert">
            {failed.words}
          </Body>
          {failed.next === 'reload' || failed.next === 'check' ? (
            <Button
              variant="outline"
              size="sm"
              wrap
              onPress={readCurrent}
              style={{ alignSelf: 'flex-start', marginTop: 4 }}
            >
              {failed.next === 'reload' ? POLICY_PAGE_COPY.readCurrent : POLICY_PHONE_COPY.checkAgain}
            </Button>
          ) : null}
        </View>
      ) : null}
      {ack.phase === 'confirm' || ack.phase === 'sending' ? (
        <Card padding={16}>
          <Display size={19} accessibilityRole="header">
            {confirm.title}
          </Display>
          <Body size={15} style={{ marginTop: 8 }}>
            {confirm.line}
          </Body>
          <Body muted size={14} style={{ marginTop: 8 }}>
            {confirm.records}
          </Body>
          <View style={styles.confirmButtons}>
            <Button
              block
              wrap
              disabled={ack.phase === 'sending'}
              onPress={() => void send()}
              accessibilityHint={confirm.line}
            >
              {ack.phase === 'sending' ? POLICY_MEMBER_COPY.agreeing : POLICY_MEMBER_COPY.agreeButton}
            </Button>
            <Button
              block
              wrap
              variant="outline"
              disabled={ack.phase === 'sending'}
              onPress={() => dispatch({ type: 'cancel' })}
            >
              {POLICY_PAGE_COPY.confirmCancel}
            </Button>
          </View>
        </Card>
      ) : failed && failed.next !== 'again' ? null : (
        <>
          <Body muted size={14}>
            {POLICY_PAGE_COPY.whatItRecordsMember}
          </Body>
          <Button
            block
            wrap
            onPress={() => {
              dispatch({ type: 'open_confirm' });
              onConfirmOpen();
              AccessibilityInfo.announceForAccessibility(`${confirm.title}. ${confirm.line}`);
            }}
          >
            {POLICY_MEMBER_COPY.agreeButton}
          </Button>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topbar: { paddingHorizontal: 12, paddingTop: 5, flexDirection: 'row', alignItems: 'center', marginLeft: -3 },
  head: { paddingTop: 4, paddingBottom: 10, gap: 10 },
  list: { paddingHorizontal: 20, paddingBottom: 40, gap: 12, width: '100%', maxWidth: 760, alignSelf: 'center' },
  note: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 12, gap: 6 },
  agree: { marginTop: 18, gap: 12 },
  confirmButtons: { marginTop: 14, gap: 10 },
  panel: { paddingTop: 48, paddingHorizontal: 24, alignItems: 'center' },
});
