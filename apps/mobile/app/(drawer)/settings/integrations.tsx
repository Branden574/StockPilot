import { useFocusEffect, useRouter } from 'expo-router';
import {
  ArrowLeft,
  CheckCircle2,
  CircleDashed,
  Plug,
  RefreshCcw,
  XCircle,
} from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ItemsLoadingLine } from '@/components/items-loading-line';
import { Button } from '@/components/ui/button';
import { Card, Hair } from '@/components/ui/card';
import { GlassHeading, GlassSubline, GlassTile } from '@/components/ui/glass/parts';
import { glassEyebrow, glassRowSub } from '@/components/ui/glass/primitive-styles';
import { GLASS_PAGE } from '@/components/ui/glass/screens/admin';
import { GLASS_LIST, GLASS_LIST_PANEL } from '@/components/ui/glass/screens/list';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Field } from '@/components/ui/field';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { useEnabledModules } from '@/lib/enabled-modules';
import {
  disconnect as disconnectConnection,
  getConnections,
  integrationsMfaSentence,
  isForbiddenError,
  saveAccountMapping,
  type ConnectionView,
  type ConnectionStatus,
  type SyncHealthRow,
  type SyncHealthStatus,
} from '@/lib/integrations-api';
import { shouldStackRow } from '@/lib/dynamic-type-layout';
import { useAccessGate, useModulePermissionAccess } from '@/lib/use-screen-access';
import { FONT, TYPE_CEILING, capTo, type Palette } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

const PROVIDER = 'quickbooks';

/**
 * Settings → Integrations. Mobile parity for the QuickBooks Online connection:
 * monitor status + sync health, disconnect, and edit the chart-of-accounts
 * mapping. CONNECT IS WEB-ONLY (no connect button) — an inactive connection
 * shows a hint pointing to the web app.
 *
 * Gating is belt-and-suspenders: the row that links here is already gated, but
 * we re-check the `integrations` module + integrations:manage (what this
 * account saved, never the role) and render an empty state otherwise. The server is the source of truth — a 403 from any call surfaces a
 * friendly inline message regardless of what the client thinks.
 *
 * The look (redesign P5.10): the device mode's palette. A failed read is the
 * refusal tone (its words in the per-mode red on the red wash, where it was a
 * fixed red over a translucent border), the labels and the sync meta are the
 * muted ink, and each sync row's status word is a status pill in its tone
 * beside the same icon, now in the per-mode accent, amber or red.
 */
export default function IntegrationsScreen() {
  const { c } = useTheme();
  // Liquid Glass (inferred: the iOS grouped list): the scene, the glass nav
  // and large title, the status, mapping and sync health as grouped cards
  // under iOS headings; every field, button and message stays.
  const lg = useGlass();
  const router = useRouter();
  const enabled = useEnabledModules();
  // integrations:manage is the permission the web's Integrations page checks.
  // Not synced yet and unreadable access come first, then the module, then
  // the permission (use-screen-access.ts, admin-gate-view.ts): a phone that has
  // not synced holds no modules, and is never told the module is off.
  const access = useModulePermissionAccess('integrations', 'integrations:manage');
  const gate = useAccessGate(access, 'refresh');
  const waiting = gate.view.kind === 'wait';

  const allowed = gate.view.kind === 'open';

  const [loading, setLoading] = React.useState(true);
  const [, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [connection, setConnection] = React.useState<ConnectionView | null>(null);
  const [health, setHealth] = React.useState<SyncHealthRow[]>([]);

  // Mapping form
  const [billExpense, setBillExpense] = React.useState('');
  const [inventoryAsset, setInventoryAsset] = React.useState('');
  const [valuationOffset, setValuationOffset] = React.useState('');
  const [saving, setSaving] = React.useState(false);

  const applyConnection = React.useCallback((conn: ConnectionView | null) => {
    setConnection(conn);
    setBillExpense(conn?.accountIds.billExpense ?? '');
    setInventoryAsset(conn?.accountIds.inventoryAsset ?? '');
    setValuationOffset(conn?.accountIds.valuationOffset ?? '');
  }, []);

  const load = React.useCallback(
    async (signal?: AbortSignal) => {
      try {
        const data = await getConnections(signal);
        if (signal?.aborted) return;
        const qbo = data.connections.find((x) => x.providerId === PROVIDER) ?? null;
        applyConnection(qbo);
        setHealth(data.health);
        setError(null);
        setForbidden(false);
      } catch (e) {
        if (signal?.aborted) return;
        if (isForbiddenError(e)) {
          setForbidden(true);
          setError(null);
        } else {
          setError(e instanceof Error ? e.message : 'Could not load integrations.');
        }
      }
    },
    [applyConnection],
  );

  useFocusEffect(
    React.useCallback(() => {
      if (waiting || !allowed) {
        setLoading(false);
        return;
      }
      const controller = new AbortController();
      setLoading(true);
      void (async () => {
        await load(controller.signal);
        if (!controller.signal.aborted) setLoading(false);
      })();
      return () => controller.abort();
    }, [load, allowed, waiting]),
  );

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  async function onSave() {
    if (saving) return;
    if (!billExpense.trim() || !inventoryAsset.trim() || !valuationOffset.trim()) {
      Alert.alert('All three fields required', 'Paste each account id from your QuickBooks Chart of Accounts.');
      return;
    }
    setSaving(true);
    try {
      await saveAccountMapping(PROVIDER, {
        billExpense: billExpense.trim(),
        inventoryAsset: inventoryAsset.trim(),
        valuationOffset: valuationOffset.trim(),
      });
      Alert.alert('Mapping saved', 'The QuickBooks account mapping was updated.');
      await load();
    } catch (e) {
      // The MFA gate's refusal keeps the screen and says what to do
      // (integrationsMfaSentence); a refusal of access is the Access denied state.
      if (isForbiddenError(e)) {
        setForbidden(true);
      } else {
        Alert.alert(
          'Could not save',
          integrationsMfaSentence(e) ?? (e instanceof Error ? e.message : 'Unknown error'),
        );
      }
    } finally {
      setSaving(false);
    }
  }

  function onDisconnect() {
    Alert.alert(
      'Disconnect QuickBooks?',
      'This tears down the connection and deletes the stored credentials. Your inventory data is untouched. You can reconnect from the web app at any time.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Disconnect',
          style: 'destructive',
          onPress: async () => {
            try {
              await disconnectConnection(PROVIDER);
              await load();
            } catch (e) {
              if (isForbiddenError(e)) {
                setForbidden(true);
              } else {
                Alert.alert(
                  'Could not disconnect',
                  integrationsMfaSentence(e) ?? (e instanceof Error ? e.message : 'Unknown error'),
                );
              }
            }
          },
        },
      ],
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <IconChip
            icon={ArrowLeft}
            onPress={() => {
              if (router.canGoBack()) router.back();
              else router.replace('/settings');
            }}
            accessibilityLabel="Back"
            minTap
          />
          {allowed || gate.view.kind === 'message' ? (
            <IconChip
              icon={RefreshCcw}
              onPress={allowed ? refresh : gate.retry}
              accessibilityLabel="Refresh"
              minTap
            />
          ) : null}
        </View>
        <View style={lg ? GLASS_LIST.head : styles.head}>
          {lg ? null : <Eyebrow>SETTINGS · INTEGRATIONS</Eyebrow>}
          <Display
            size={34}
            style={lg ? GLASS_LIST.title : { marginTop: 12 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            QuickBooks{lg ? null : <Em>.</Em>}
          </Display>
          {lg ? <GlassSubline style={GLASS_LIST.sub}>Settings · Integrations</GlassSubline> : null}
        </View>
      </SafeAreaView>

      {!allowed ? (
        waiting ? (
          <View style={styles.center}>
            <ActivityIndicator color={c.ink} />
            <ItemsLoadingLine />
          </View>
        ) : (
          <EmptyState
            title={
              gate.view.kind === 'message'
                ? gate.view.title
                : !enabled.has('integrations')
                  ? 'Integrations is not enabled.'
                  : 'No access.'
            }
            body={
              gate.view.kind === 'message'
                ? gate.view.body
                : !enabled.has('integrations')
                  ? 'The Integrations module is off for this workspace. An owner can enable it from the web app.'
                  : 'You do not have permission to manage integrations in this workspace. Ask someone who manages roles to change your access.'
            }
          />
        )
      ) : loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={c.ink} />
        </View>
      ) : forbidden ? (
        <EmptyState
          title="Access denied."
          body="The server rejected this request (the module may be off or your access changed). Reopen this screen after your access is updated."
        />
      ) : (
        <ScrollView
          contentContainerStyle={
            lg ? GLASS_PAGE.scroll : { paddingHorizontal: 20, paddingBottom: 60 }
          }
          showsVerticalScrollIndicator={false}
        >
          {error ? (
            <Card
              padding={14}
              style={{ marginTop: 14, backgroundColor: c.critWash, borderColor: c.critWash }}
            >
              <Body size={13.5} color={c.critText}>
                {error}
              </Body>
            </Card>
          ) : null}

          <StatusCard connection={connection} />

          {connection && connection.status === 'active' ? (
            <MappingForm
              billExpense={billExpense}
              inventoryAsset={inventoryAsset}
              valuationOffset={valuationOffset}
              onBill={setBillExpense}
              onInventory={setInventoryAsset}
              onValuation={setValuationOffset}
              onSave={onSave}
              saving={saving}
            />
          ) : null}

          {connection && connection.status !== 'disconnected' ? (
            <View style={{ marginTop: 20, paddingHorizontal: 4 }}>
              <Button variant="destructive" onPress={onDisconnect}>
                Disconnect QuickBooks
              </Button>
            </View>
          ) : null}

          <HealthList health={health} />
        </ScrollView>
      )}
    </View>
  );
}

const STATUS_PILL: Record<ConnectionStatus, { label: string; status: 'ok' | 'warn' | 'crit' | 'default' }> = {
  active: { label: 'CONNECTED', status: 'ok' },
  pending: { label: 'PENDING', status: 'warn' },
  error: { label: 'ERROR', status: 'crit' },
  disconnected: { label: 'DISCONNECTED', status: 'default' },
};

function StatusCard({ connection }: { connection: ConnectionView | null }) {
  const { c } = useTheme();
  const lg = useGlass();

  if (!connection || connection.status === 'disconnected') {
    return (
      <Card padding={16} style={{ marginTop: 14 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          {lg ? (
            <GlassTile icon={Plug} fill={lg.c.ink4} />
          ) : (
            <Plug size={18} color={c.ink4} strokeWidth={1.5} />
          )}
          <Pill>NOT CONNECTED</Pill>
        </View>
        <Body size={13.5} muted style={{ marginTop: 12 }}>
          Connect QuickBooks from the web app (Settings → Integrations). Once connected, you can monitor
          sync health, edit the account mapping, and disconnect from here.
        </Body>
      </Card>
    );
  }

  const pill = STATUS_PILL[connection.status];
  return (
    <Card padding={16} style={{ marginTop: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          {lg ? (
            <GlassTile icon={Plug} fill={lg.g.okFill} />
          ) : (
            <Plug size={18} color={c.ink} strokeWidth={1.5} />
          )}
          <Body size={lg ? 17 : 15.5} style={{ fontFamily: FONT.display }}>
            QuickBooks Online
          </Body>
        </View>
        {pill.status === 'default' ? <Pill>{pill.label}</Pill> : <Pill status={pill.status}>{pill.label}</Pill>}
      </View>

      <Hair style={{ marginVertical: 14 }} />

      <DetailRow label="REALM" value={connection.externalAccountId ?? '—'} />
      <DetailRow label="LAST SYNCED" value={formatDateTime(connection.lastSyncedAt)} />
      {connection.lastError ? (
        <View style={{ marginTop: 10 }}>
          <Mono
            size={9.5}
            tracking={0.18}
            upper
            color={c.ink3}
            style={lg ? glassEyebrow(lg) : undefined}
          >
            LAST ERROR
          </Mono>
          <Body size={13} color={c.critText} style={{ marginTop: 4 }}>
            {connection.lastError}
          </Body>
        </View>
      ) : null}
    </Card>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  const { c } = useTheme();
  const lg = useGlass();
  const { fontScale } = useWindowDimensions();
  // REALM / LAST SYNCED against a realm id or a timestamp: `space-between`
  // gives neither side room, and the value is the half that was losing (it
  // carries numberOfLines={1}). Past the shared threshold it stacks under its
  // label and takes the card's full width; below it, nothing moves.
  const stacked = shouldStackRow(fontScale);
  return (
    <View
      style={[
        { gap: stacked ? 2 : 12, marginTop: 4 },
        stacked
          ? null
          : { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
      ]}
    >
      <Mono
        size={9.5}
        tracking={0.18}
        upper
        color={c.ink3}
        // The label is a fixed micro-marker; the value it names is not capped.
        // The cap's base is the size drawn: 12 in Liquid Glass (glassEyebrow).
        maxFontSizeMultiplier={capTo(lg ? 12 : 9.5, TYPE_CEILING.chrome)}
        style={lg ? [glassEyebrow(lg), { flexShrink: 1 }] : { flexShrink: 1 }}
      >
        {label}
      </Mono>
      <Mono
        size={12.5}
        tracking={0.02}
        color={c.ink}
        numberOfLines={stacked ? 2 : 1}
        style={{ flexShrink: 1, minWidth: 0, textAlign: stacked ? 'left' : 'right' }}
      >
        {value}
      </Mono>
    </View>
  );
}

function MappingForm({
  billExpense,
  inventoryAsset,
  valuationOffset,
  onBill,
  onInventory,
  onValuation,
  onSave,
  saving,
}: {
  billExpense: string;
  inventoryAsset: string;
  valuationOffset: string;
  onBill: (v: string) => void;
  onInventory: (v: string) => void;
  onValuation: (v: string) => void;
  onSave: () => void;
  saving: boolean;
}) {
  const lg = useGlass();
  return (
    <View style={lg ? GLASS_PAGE.section : { marginTop: 24 }}>
      <View style={lg ? GLASS_PAGE.sectionHead : { paddingHorizontal: 4, paddingBottom: 10 }}>
        {lg ? <GlassHeading>Account mapping</GlassHeading> : <Eyebrow>ACCOUNT MAPPING</Eyebrow>}
      </View>
      <Card padding={16}>
        <Field
          label="Bill expense account id"
          value={billExpense}
          onChangeText={onBill}
          placeholder="e.g. 63"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="number-pad"
        />
        <Field
          label="Inventory asset account id"
          value={inventoryAsset}
          onChangeText={onInventory}
          placeholder="e.g. 81"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="number-pad"
          style={{ marginTop: 14 }}
        />
        <Field
          label="Valuation offset account id"
          value={valuationOffset}
          onChangeText={onValuation}
          placeholder="e.g. 90"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="number-pad"
          style={{ marginTop: 14 }}
        />
        <Button onPress={onSave} disabled={saving} block style={{ marginTop: 18 }}>
          {saving ? 'Saving…' : 'Save mapping'}
        </Button>
      </Card>
    </View>
  );
}

const HEALTH_ICON: Record<SyncHealthStatus, { Icon: typeof CheckCircle2; status: 'ok' | 'warn' | 'crit' }> = {
  success: { Icon: CheckCircle2, status: 'ok' },
  pending: { Icon: CircleDashed, status: 'warn' },
  error: { Icon: XCircle, status: 'crit' },
  dead: { Icon: XCircle, status: 'crit' },
};

/** A sync row's icon colour: its pill's words (tones.ts pillTone), per mode. */
function healthColor(status: 'ok' | 'warn' | 'crit', c: Palette): string {
  if (status === 'ok') return c.accent;
  if (status === 'warn') return c.warnText;
  return c.critText;
}

function HealthList({ health }: { health: SyncHealthRow[] }) {
  const { c } = useTheme();
  const lg = useGlass();
  return (
    <View style={lg ? GLASS_PAGE.section : { marginTop: 24 }}>
      <View style={lg ? GLASS_PAGE.sectionHead : { paddingHorizontal: 4, paddingBottom: 10 }}>
        {lg ? <GlassHeading>Sync health</GlassHeading> : <Eyebrow>SYNC HEALTH</Eyebrow>}
      </View>
      <Card padding={0}>
        {health.length === 0 ? (
          <View style={{ padding: 16 }}>
            <Body size={13.5} muted>
              No sync activity yet. Exported documents and their status will appear here.
            </Body>
          </View>
        ) : (
          health.map((row, i) => {
            const { Icon, status } = HEALTH_ICON[row.status] ?? HEALTH_ICON.pending;
            const color = healthColor(status, c);
            return (
              <View key={`${row.topic}-${row.createdAt}-${i}`}>
                {i > 0 ? <Hair inset={16} /> : null}
                <View style={styles.healthRow}>
                  <Icon size={16} color={color} strokeWidth={1.6} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Body size={14} color={c.ink} style={{ fontFamily: FONT.display }} numberOfLines={2}>
                      {row.topic}
                    </Body>
                    <Mono
                      size={10.5}
                      tracking={0.04}
                      color={c.ink3}
                      style={lg ? glassRowSub(lg) : { marginTop: 2 }}
                      numberOfLines={2}
                    >
                      {row.externalId ? `${row.externalId} · ` : ''}
                      {row.attempts} attempt{row.attempts === 1 ? '' : 's'} · {formatDateTime(row.completedAt ?? row.createdAt)}
                    </Mono>
                    {row.lastError ? (
                      <Body size={12} color={c.critText} style={{ marginTop: 3 }} numberOfLines={2}>
                        {row.lastError}
                      </Body>
                    ) : null}
                  </View>
                  {/* The status word duplicates the icon to its left and is
                      the only non-shrinking sibling of the flex: 1 column:
                      a status pill (capped at the chrome ceiling by the
                      primitive), so the topic and its meta keep their width. */}
                  <Pill status={status} dot={false} style={{ alignSelf: 'center' }}>
                    {row.status.toUpperCase()}
                  </Pill>
                </View>
              </View>
            );
          })
        )}
      </Card>
    </View>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  const { c } = useTheme();
  const lg = useGlass();
  // N115: at the largest text sizes the head takes most of the screen and this block is
  // taller than what is left; centred in a plain View it rose over the head and ran past
  // the bottom. In a ScrollView it centres when it fits and scrolls when it does not.
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={styles.centerScroll}
      showsVerticalScrollIndicator={false}
    >
      <View
        style={{
          width: 56,
          height: 56,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: c.hair,
          alignItems: 'center',
          justifyContent: 'center',
          ...(lg ? { borderWidth: 0, backgroundColor: lg.ios.fill } : null),
        }}
      >
        <Plug
          size={lg ? GLASS_LIST_PANEL.glyph : 24}
          color={lg ? c.ink3 : c.ink4}
          strokeWidth={lg ? GLASS_LIST_PANEL.strokeWidth : 1.5}
        />
      </View>
      <Body size={16} color={c.ink} style={{ marginTop: 16, fontFamily: FONT.display, textAlign: 'center' }}>
        {title}
      </Body>
      <Body size={13.5} muted style={{ marginTop: 6, textAlign: 'center', maxWidth: 300 }}>
        {body}
      </Body>
    </ScrollView>
  );
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The chips' 44pt frames (IconChip minTap) are 3pt wider than the 38pt chip
  // on every side, so the bar takes 3pt off its padding (12, 8) and what sits
  // under it 3pt off its top: the chips and the title sit where they did.
  topbar: {
    paddingHorizontal: 9,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  head: { paddingHorizontal: 20, paddingTop: 9, paddingBottom: 4 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  centerScroll: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingVertical: 16,
  },
  healthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 13,
    paddingHorizontal: 16,
  },
});
