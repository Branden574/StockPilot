import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { ArrowLeft, FileCheck, TriangleAlert, WifiOff } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { POLICY_MEMBER_COPY, POLICY_PAGE_COPY, POLICY_PHONE_COPY } from '@stockpilot/core';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { Body, Display, Eyebrow } from '@/components/ui/text';
import { useAuth } from '@/lib/auth-context';
import { fontScaleKey } from '@/lib/dynamic-type-layout';
import { readPolicyList, type MobilePolicyListEntry, type PolicyListResult } from '@/lib/policies-api';
import { noteListRead, policiesReadGuard } from '@/lib/policies-state';
import {
  policyListItems,
  policyRowBadges,
  policyRowMeta,
  policyRowSpoken,
  policyRowState,
  policyScreenPath,
  readFailureWords,
  type PolicyListItem,
} from '@/lib/policy-view';
import { FONT, capTo } from '@/lib/theme';
import { NOT_SYNCED_YET } from '@/lib/screen-access';
import { useOfflineRef } from '@/lib/use-policies';
import { useTheme } from '@/lib/use-theme';
import { useWorkspace } from '@/lib/use-workspace';

/**
 * POLICIES (security tools part 8): the policies the member's organization
 * published that apply to them, from GET /api/v1/policies, in the web's
 * order: the ones that need their acknowledgement first, then the ones they
 * acknowledged, then retired ones they agreed to. A row opens the policy
 * (app/policies/[id].tsx).
 *
 * Reached from the side menu (Policies, once the member has had one in this
 * workspace), the prompt after sign-in, and every policy link (the notices,
 * the web's banner: web-path-rewrite.ts, and the cold-start shim
 * app/dashboard/policies/index.tsx).
 *
 * States in plain words: loading; offline; could not check (a 503 is never
 * "no policies") with Try again; none published; all acknowledged. Each read
 * is for the account and workspace on screen, and only the newest read
 * lands. The list is read again each time the screen comes back into view
 * (after an acknowledgement on the policy screen). Not a lock: nothing here
 * stops the member working.
 *
 * Titles are the stored strings, shown as plain text (never parsed).
 */
export default function PoliciesScreen() {
  const { c } = useTheme();
  const router = useRouter();
  const { user } = useAuth();
  const { activeOrgId, activeOrgName, loading: workspaceLoading } = useWorkspace();
  const offlineRef = useOfflineRef();
  const userId = user?.id ?? null;
  const who = userId && activeOrgId ? `${userId}|${activeOrgId}` : null;
  const [shown, setShown] = React.useState<{ who: string; result: PolicyListResult } | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const seqRef = React.useRef(0);
  const pairNow = React.useRef(who);
  React.useEffect(() => {
    pairNow.current = who;
  }, [who]);
  // A live text-size change remounts the list so each row is measured at it
  // (the DataListScreen rule, docket B10).
  const { fontScale } = useWindowDimensions();
  const scaleKey = fontScaleKey(fontScale);

  const load = React.useCallback(async () => {
    if (!userId || !activeOrgId) return;
    const seq = ++seqRef.current;
    const pair = `${userId}|${activeOrgId}`;
    const stillCurrent = policiesReadGuard(() => pairNow.current === pair);
    const result = await readPolicyList({ offline: () => offlineRef.current });
    if (seq !== seqRef.current) return;
    if (result.state === 'ok') {
      if (result.value.organizationId !== activeOrgId) {
        // An answer for another workspace (switched while it was on its way).
        setShown({ who: `${userId}|${activeOrgId}`, result: { state: 'could_not_check' } });
        return;
      }
      noteListRead(userId, activeOrgId, result.value, stillCurrent);
    }
    setShown({ who: `${userId}|${activeOrgId}`, result });
  }, [userId, activeOrgId, offlineRef]);

  useFocusEffect(
    React.useCallback(() => {
      void load();
    }, [load]),
  );

  async function refresh() {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  // Only a read for the account and workspace on screen.
  const result = shown && shown.who === who ? shown.result : null;
  const noWorkspace = !activeOrgId && !workspaceLoading;
  const items: PolicyListItem[] = result?.state === 'ok' ? policyListItems(result.value) : [];
  const insets = useSafeAreaInsets();

  return (
    <View style={[styles.root, { backgroundColor: c.paper }]}>
      <SafeAreaView edges={['top']} style={{ backgroundColor: c.paper }}>
        <View style={styles.topbar}>
          <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
        </View>
      </SafeAreaView>
      <FlatList
        key={`policies-${scaleKey}`}
        data={items}
        keyExtractor={(item) => item.key}
        contentContainerStyle={[styles.list, { paddingBottom: 32 + insets.bottom }]}
        ListHeaderComponent={
          <View style={styles.head}>
            {/* The workspace these policies belong to (they are per workspace). */}
            <Eyebrow>{(activeOrgName ?? POLICY_PAGE_COPY.adminLinkTitle).toUpperCase()}</Eyebrow>
            <Display size={30} accessibilityRole="header" style={{ marginTop: 10 }}>
              {POLICY_MEMBER_COPY.pageTitle}
            </Display>
            <Body muted style={{ marginTop: 8 }}>
              {POLICY_MEMBER_COPY.pageIntro}
            </Body>
          </View>
        }
        ListEmptyComponent={
          noWorkspace ? (
            <StatePanel kind="failed" words={NOT_SYNCED_YET} />
          ) : result === null ? (
            <ActivityIndicator
              color={c.ink}
              style={{ marginTop: 32 }}
              accessibilityLabel="Loading policies"
            />
          ) : result.state === 'ok' ? (
            <StatePanel kind="empty" words={POLICY_MEMBER_COPY.noPolicies} />
          ) : (
            <StatePanel
              kind={result.state === 'offline' ? 'offline' : 'failed'}
              words={readFailureWords(result.state, 'list')}
              onTryAgain={() => void refresh()}
            />
          )
        }
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={c.ink} />
        }
        renderItem={({ item }) => {
          if (item.kind === 'heading') {
            return (
              // 34 pt ceiling: "acknowledgement" stays whole at the largest text size.
              <Display
                size={18}
                accessibilityRole="header"
                maxFontSizeMultiplier={capTo(18, 34)}
                style={styles.groupHeading}
              >
                {item.text}
              </Display>
            );
          }
          if (item.kind === 'note') {
            return <Body>{item.text}</Body>;
          }
          return (
            <PolicyRow
              entry={item.entry}
              onOpen={() => router.push(policyScreenPath(item.entry.policyId) as Href)}
            />
          );
        }}
      />
    </View>
  );
}

function PolicyRow({ entry, onOpen }: { entry: MobilePolicyListEntry; onOpen: () => void }) {
  const { c } = useTheme();
  const badges = policyRowBadges(entry);
  return (
    <Pressable
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={policyRowSpoken(entry)}
      accessibilityHint={POLICY_PHONE_COPY.opensPolicy}
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <Card padding={14}>
        <Body size={16} color={c.ink} style={{ fontFamily: FONT.display }}>
          {entry.title}
        </Body>
        {badges.length > 0 ? (
          <View style={styles.badges}>
            {badges.map((b) => (
              <Pill key={b.text} status={b.tone}>
                {b.text}
              </Pill>
            ))}
          </View>
        ) : null}
        <Body muted size={13} style={{ marginTop: 8 }}>
          {policyRowMeta(entry)}
        </Body>
        <Body size={13} style={{ marginTop: 4 }}>
          {policyRowState(entry)}
        </Body>
      </Card>
    </Pressable>
  );
}

/** The panel in place of the rows: empty, failed, or offline, with Try again where a read can be tried again. */
function StatePanel({
  kind,
  words,
  onTryAgain,
}: {
  kind: 'empty' | 'failed' | 'offline';
  words: string;
  onTryAgain?: () => void;
}) {
  const { c } = useTheme();
  const Icon = kind === 'offline' ? WifiOff : kind === 'failed' ? TriangleAlert : FileCheck;
  return (
    <View style={styles.panel}>
      <Icon size={32} color={kind === 'failed' ? c.warnText : c.ink3} strokeWidth={1.3} />
      <Body
        style={{ marginTop: 12, textAlign: 'center', maxWidth: 340 }}
        accessibilityRole={kind === 'empty' ? undefined : 'alert'}
      >
        {words}
      </Body>
      {onTryAgain ? (
        <Button variant="outline" size="sm" onPress={onTryAgain} style={{ marginTop: 14 }}>
          {POLICY_PAGE_COPY.tryAgain}
        </Button>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The Back chip's 44pt frame is 3pt wider than the chip on every side
  // (IconChip minTap): the bar takes 3pt off its left padding.
  topbar: { paddingHorizontal: 12, paddingTop: 5, flexDirection: 'row', alignItems: 'center', marginLeft: -3 },
  head: { paddingTop: 4, paddingBottom: 8 },
  list: { paddingHorizontal: 20, paddingBottom: 32, gap: 10, width: '100%', maxWidth: 760, alignSelf: 'center' },
  groupHeading: { marginTop: 14 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  panel: { paddingTop: 32, paddingHorizontal: 12, alignItems: 'center' },
});
