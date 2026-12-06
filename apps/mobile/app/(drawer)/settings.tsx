import Constants from 'expo-constants';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import * as Updates from 'expo-updates';
import {
  ArrowLeft,
  Bell,
  ChevronLeft,
  FileText,
  FileWarning,
  Fingerprint,
  HelpCircle,
  LayoutGrid,
  Lock,
  LogOut,
  Mail,
  Menu,
  Moon,
  Plug,
  RefreshCcw,
  Shield,
  Sparkles,
  Trash2,
  User,
  Warehouse,
  WifiOff,
  type LucideIcon,
} from 'lucide-react-native';
import * as React from 'react';
import {
  Alert,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from '@/components/ui/avatar';
import { Card, Hair } from '@/components/ui/card';
import { GlassHeading, GlassSubline, GlassTile } from '@/components/ui/glass/parts';
import { glassRowSub } from '@/components/ui/glass/primitive-styles';
import {
  GLASS_PAGE,
  GLASS_TILED_INSET,
  glassSettingDetail,
  glassSettingTitle,
  glassSettingTone,
  glassTileFill,
} from '@/components/ui/glass/screens/admin';
import { sentenceCase } from '@/components/ui/glass/screens/item';
import { GLASS_LIST } from '@/components/ui/glass/screens/list';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { Toggle } from '@/components/ui/toggle';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { appearanceLabel } from '@/lib/appearance/labels';
import { useAppearance } from '@/lib/appearance/provider';
import { useAuth } from '@/lib/auth-context';
import { getBiometricCapability, type BiometricCapability } from '@/lib/biometric';
import { deleteOrgData } from '@/lib/db';
import { DELETE_ACCOUNT_CONFIRM_COPY } from '@/lib/deleted-user-labels';
import { shouldStackRow } from '@/lib/dynamic-type-layout';
import { useEnabledModules } from '@/lib/enabled-modules';
import { clearOfflineCache } from '@/lib/offline-cache';
import { countHeld, countRejected, countUnconfirmedAdjust } from '@/lib/queue';
import { unsentWorkDetail } from '@/lib/rejected-work';
import { goBackFromReturn } from '@/lib/return-path';
import { isOnline, syncNow } from '@/lib/sync';
import { settingsRolePill } from '@/lib/role-pill';
import { refreshEffectivePermissions } from '@/lib/use-effective-permissions';
import { useProfile } from '@/lib/use-profile';
import { useRole } from '@/lib/use-role';
import { usePermissionAccess } from '@/lib/use-screen-access';
import { FONT } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';
import { refreshWarehouseScope } from '@/lib/warehouse-scope';
import { webLink } from '@/lib/web-links';

/**
 * Live version footer — was a hardcoded string that went stale (shipped
 * reading "v3.0.4 · build 2026.05.27" while the store build was 1.1.0).
 * `expoConfig.version` travels with the RUNNING bundle (embedded or OTA), and
 * `Updates.createdAt` is the publish time of the running OTA (null when on
 * the binary's embedded bundle). expo-application isn't in the binary, so the
 * native build number is intentionally not shown — never import it here via
 * OTA.
 */
const APP_VERSION = Constants.expoConfig?.version ?? '1.1.0';
const OTA_DATE = Updates.createdAt
  ? new Date(Updates.createdAt).toISOString().slice(0, 10)
  : null;
// Short unique id of the RUNNING OTA bundle — the date alone is ambiguous
// when several updates ship the same day; this is the ground truth for
// "is the fix on this phone yet" checks (null = embedded store bundle).
const OTA_ID = Updates.updateId ? Updates.updateId.slice(0, 8) : null;

/**
 * Settings — moved from a bottom tab into the drawer per design. Organised
 * by section (Account / Security / App / About) with mono eyebrows above
 * each card group. Sign-out is a destructive inline button at the bottom,
 * NOT a full-width red CTA.
 *
 * The look (redesign P5.10): the device mode's palette throughout; a row's
 * detail, the email under the name and the version footer are the muted ink
 * (information, so AA; the faint ink they had was about 3.3:1); Sign out is
 * the per-mode refusal red. Every row is announced as a button. The Face ID
 * switch is reachable on its own: while it can be turned on it is no longer
 * inside an outer touchable, which VoiceOver read as one element whose double
 * tap did nothing, so the switch could not be flipped without sight. The
 * Unsent work row shows no detail after a count that failed, where it said
 * "None" over work the device could not read.
 */
export default function Settings() {
  const { signOut, biometricEnabled, enableBiometric, disableBiometric } = useAuth();
  const profile = useProfile();
  const { c } = useTheme();
  // Liquid Glass (inferred: Routes-Gallery-2's settings panel as the iOS
  // Settings list): the scene, the glass nav, the large title, each section
  // as an iOS heading over one grouped surface of tiled iOS rows. Every row,
  // switch, link, alert and the sign out stay.
  const lg = useGlass();
  const appearance = useAppearance();
  const router = useRouter();
  const { role } = useRole();
  const rolePill = settingsRolePill(role);
  const enabledModules = useEnabledModules();
  // The Integrations row shows with the module on and integrations:manage
  // held (the permission the web's Integrations page checks), from what this
  // account saved, never by role (use-screen-access.ts).
  const canManageIntegrations = usePermissionAccess('integrations:manage') === 'allowed';
  const showIntegrations = enabledModules.has('integrations') && canManageIntegrations;
  const navigation = useNavigation();
  const { fontScale } = useWindowDimensions();
  // The identity Card is a fixed three-up row — Avatar, name/email column,
  // role Pill — and the name is the only shrinkable part, so past the shared
  // threshold it starves and iOS breaks the glyph run ("StockPil / ot").
  // Stacking hands the name the card's full interior; same threshold as
  // SettingRow below and every other stacking decision in this pass.
  const identityStacked = shouldStackRow(fontScale);
  const { return: returnPath } = useLocalSearchParams<{ return?: string }>();
  const [cap, setCap] = React.useState<BiometricCapability | null>(null);
  const [pending, setPending] = React.useState(false);
  const [rejectedCount, setRejectedCount] = React.useState(0);
  const [heldCount, setHeldCount] = React.useState(0);
  // Of rejectedCount: stock adjustments whose answer never came back, which
  // may have been applied (adjust-outbox.ts). Not called "never sent".
  const [unconfirmedCount, setUnconfirmedCount] = React.useState(0);
  // The last read of the three counts had one that failed: the Unsent work
  // row then shows no detail, never "None" over work it could not read.
  const [countsFailed, setCountsFailed] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      const probed = await getBiometricCapability();
      if (!cancelled) setCap(probed);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Count the terminally-rejected outbox rows so the row can say how many there
  // are without opening the screen. Re-read on focus: coming back from the list
  // after clearing it must not leave a stale count behind. Never fatal, and
  // never "None" over a read that failed (the failed-read class of D25): a
  // count that throws leaves the row with no detail, as the Unsent work screen
  // it opens says the failure, until all three counts answer again.
  useFocusEffect(
    React.useCallback(() => {
      let cancelled = false;
      void (async () => {
        let failed = false;
        try {
          const n = await countRejected();
          if (!cancelled) setRejectedCount(n);
        } catch (e) {
          console.warn('[settings] rejected count failed', e);
          failed = true;
        }
        // Work queued here by ANOTHER account, held for them: only the Unsent
        // work screen can discard it, so the row must not read "None" over it.
        try {
          const n = await countHeld();
          if (!cancelled) setHeldCount(n);
        } catch (e) {
          console.warn('[settings] held count failed', e);
          failed = true;
        }
        try {
          const n = await countUnconfirmedAdjust();
          if (!cancelled) setUnconfirmedCount(n);
        } catch (e) {
          console.warn('[settings] unconfirmed count failed', e);
          failed = true;
        }
        if (!cancelled) setCountsFailed(failed);
      })();
      return () => {
        cancelled = true;
      };
    }, []),
  );

  async function toggleBiometric(next: boolean) {
    if (pending) return;

    // Surface the underlying capability state up front — silently
    // ignoring "no hardware" / "not enrolled" is what burned the user
    // last session ("setting won't enable").
    if (next) {
      if (!cap?.hasHardware) {
        Alert.alert(
          'Biometric not available',
          'This device doesn’t report biometric hardware. Touch ID / Face ID / Fingerprint can’t be enabled here.',
        );
        return;
      }
      if (!cap.isEnrolled) {
        Alert.alert(
          `Set up ${cap.label} first`,
          `${cap.label} isn’t enrolled on this device. Open Settings · ${cap.label} on your device, enroll, then come back here to enable it for StockPilot.`,
        );
        return;
      }
    }

    setPending(true);
    if (next) {
      const ok = await enableBiometric();
      if (!ok) {
        Alert.alert(
          `${cap?.label ?? 'Biometric'} not enabled`,
          'The biometric prompt was cancelled or failed. Try again any time.',
        );
      }
    } else {
      await disableBiometric();
    }
    setPending(false);
  }

  const biometricSupported = !!cap?.hasHardware && !!cap?.isEnrolled;
  const biometricLabel = cap?.label ?? 'Face ID';
  const fullName = profile.fullName ?? profile.email ?? 'Account';

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <IconChip
            icon={ArrowLeft}
            onPress={() => goBackFromReturn(router, returnPath)}
            accessibilityLabel="Back"
            minTap
          />
          <View style={lg ? GLASS_LIST.navGroup : { flexDirection: 'row', gap: 2 }}>
            <IconChip
              icon={Menu}
              onPress={() => (navigation as { openDrawer?: () => void }).openDrawer?.()}
              accessibilityLabel="Open menu"
              minTap
            />
            <IconChip
              icon={HelpCircle}
              accessibilityLabel="Email StockPilot support"
              minTap
              onPress={() =>
                Linking.openURL(
                  'mailto:hello@stockpilot.app?subject=StockPilot%20mobile%20support',
                ).catch(() => undefined)
              }
            />
          </View>
        </View>
        <View style={lg ? GLASS_LIST.head : styles.head}>
          {lg ? null : <Eyebrow>SETTINGS</Eyebrow>}
          <Display
            size={34}
            style={lg ? GLASS_LIST.title : { marginTop: 12 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            Account{lg ? null : <Em>.</Em>}
          </Display>
          {lg ? <GlassSubline style={GLASS_LIST.sub}>Settings</GlassSubline> : null}
        </View>
      </SafeAreaView>

      <ScrollView
        contentContainerStyle={
          lg ? GLASS_PAGE.scroll : { paddingHorizontal: 20, paddingBottom: 60 }
        }
        showsVerticalScrollIndicator={false}
      >
        <Card
          padding={16}
          style={identityStacked ? [styles.identity, styles.identityStacked] : styles.identity}
        >
          <Avatar size={52} />
          <View style={identityStacked ? styles.identityColStacked : styles.identityCol}>
            <Body size={16} style={{ fontFamily: FONT.display }}>
              {fullName}
            </Body>
            <Mono
              size={11.5}
              tracking={0.04}
              color={c.ink3}
              style={lg ? [glassRowSub(lg), { marginTop: 3 }] : { marginTop: 3 }}
            >
              {profile.email ?? ''}
            </Mono>
          </View>
          {/* Below the threshold the badge sits beside the name and needs
              flexShrink, or it claims its full intrinsic width and starves the
              identity column. Past it the badge owns its own line, where
              shrinking it would only wrap a label that already fits. */}
          {rolePill === null ? null : identityStacked ? (
            <Pill status={rolePill.status}>{rolePill.label}</Pill>
          ) : (
            <Pill status={rolePill.status} style={{ flexShrink: 1 }}>
              {rolePill.label}
            </Pill>
          )}
        </Card>

        <Section label="ACCOUNT">
          <SettingRow
            icon={Warehouse}
            title="Workspaces"
            detail="View sites"
            chevron
            onPress={() => router.push('/locations?return=/settings')}
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={User}
            title="Profile"
            chevron
            onPress={() =>
              Linking.openURL(webLink('/dashboard/settings/profile')).catch(
                () => undefined,
              )
            }
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={Mail}
            title="Email"
            detail={profile.email ?? undefined}
            chevron
            onPress={() => router.push('/settings/change-email' as never)}
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={Bell}
            title="Notifications"
            detail="Push, email"
            chevron
            onPress={() => router.push('/notifications?return=/settings')}
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={Bell}
            title="Send test push"
            detail="To this device"
            chevron
            onPress={async () => {
              try {
                const { api } = await import('@/lib/api');
                const res = await api<{ delivered: number }>(
                  '/api/v1/push/test',
                  { method: 'POST', body: {} },
                );
                Alert.alert(
                  res.delivered > 0 ? 'Sent' : 'No registered devices',
                  res.delivered > 0
                    ? `Push sent to ${res.delivered} ${
                        res.delivered === 1 ? 'device' : 'devices'
                      }. Check your lock screen.`
                    : 'No push tokens are registered for this account yet. Open the app on a real iPhone (sim doesn’t register tokens), grant the notifications permission when prompted, then try again.',
                );
              } catch (e) {
                Alert.alert('Test push failed', e instanceof Error ? e.message : String(e));
              }
            }}
          />
        </Section>

        {showIntegrations ? (
          <Section label="INTEGRATIONS">
            <SettingRow
              icon={Plug}
              title="Integrations"
              detail="QuickBooks"
              chevron
              onPress={() => router.push('/settings/integrations' as never)}
            />
          </Section>
        ) : null}

        <Section label="SECURITY">
          {/* Supported: the switch is its own VoiceOver element, named for
              what it turns on (an outer touchable folded it into one element
              whose double tap did nothing). Not supported yet: the whole row
              is the button that says why (no hardware, or enrol first). */}
          {biometricSupported ? (
            <SettingRow
              icon={Fingerprint}
              title={`${biometricLabel} unlock`}
              trailing={
                <Toggle
                  value={biometricEnabled && biometricSupported}
                  onValueChange={toggleBiometric}
                  accessibilityLabel={`${biometricLabel} unlock`}
                />
              }
            />
          ) : (
            <Pressable
              onPress={() => toggleBiometric(true)}
              accessibilityRole="button"
              style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
            >
              <SettingRow
                icon={Fingerprint}
                title={`${biometricLabel} unlock`}
                detail={cap && !cap.hasHardware ? 'No hardware' : 'Tap to enrol'}
                // Folded into the row's button, which reads the title and the
                // reason; a name here would only be said twice.
                trailing={
                  <Toggle
                    value={biometricEnabled && biometricSupported}
                    onValueChange={toggleBiometric}
                  />
                }
              />
            </Pressable>
          )}
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={Lock}
            title="Change password"
            chevron
            onPress={() =>
              Linking.openURL(webLink('/dashboard/settings/security')).catch(
                () => undefined,
              )
            }
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={Shield}
            title="Two-factor"
            detail="Authenticator"
            chevron
            onPress={() =>
              Linking.openURL(webLink('/dashboard/settings/security')).catch(
                () => undefined,
              )
            }
          />
        </Section>

        <Section label="APP">
          <SettingRow
            icon={LayoutGrid}
            title="Customize tab bar"
            detail="Home + up to 5"
            chevron
            onPress={() => router.push('/settings/customize-tabs' as never)}
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          {/* Liquid Glass rollout opt-in or default: Appearance, the Design
              (Liquid Glass or Classic) and the Theme (Light, Dark or System),
              e.g. "Liquid Glass · System". Every signed-in person can change
              their own; it is a personal preference, not a permission. With
              the kill switch off: today's row and alert, verbatim (item 37). */}
          {appearance.glassEnabled ? (
            <SettingRow
              icon={Moon}
              title="Appearance"
              detail={appearanceLabel(
                appearance.chosenStyle,
                appearance.chosenTheme,
                appearance.rollout,
              )}
              chevron
              onPress={() => router.push('/settings/appearance' as never)}
            />
          ) : (
            <SettingRow
              icon={Moon}
              title="Theme"
              detail="Auto"
              chevron
              onPress={() =>
                Alert.alert(
                  'Theme',
                  'Mobile follows your device appearance (Light or Dark) automatically.',
                )
              }
            />
          )}
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={RefreshCcw}
            title="Sync"
            detail="Wi-Fi + cellular"
            chevron
            onPress={() =>
              Alert.alert(
                'Sync',
                'Cycle counts and stock movements sync automatically every 60 seconds while the app is open. Cellular sync can be toggled in iOS Settings → StockPilot.',
              )
            }
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          {/* The record of work that was queued on this device and can never be
              sent — today, whatever was in the outbox when the account was
              disabled. Those rows are kept deliberately and excluded from every
              drain, which also excluded them from the "N pending" badge: without
              a surface the operator was simply never told. */}
          <SettingRow
            icon={FileWarning}
            title="Unsent work"
            // No detail while the last read of the counts failed: never
            // "None" over work the device could not read.
            detail={
              countsFailed
                ? undefined
                : unsentWorkDetail({
                    rejected: rejectedCount,
                    held: heldCount,
                    unconfirmed: unconfirmedCount,
                  })
            }
            chevron
            onPress={() => router.push('/settings/rejected-work' as never)}
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={WifiOff}
            title="Offline cache"
            detail="Tap to clear"
            chevron
            onPress={() =>
              Alert.alert(
                'Clear offline cache?',
                'The items, counts and orders saved on this phone are downloaded again from the server. Changes that have not synced yet are kept.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Clear',
                    style: 'destructive',
                    // It used to show "Cleared" and delete nothing (2026-09-24).
                    onPress: () => {
                      void (async () => {
                        try {
                          const res = await clearOfflineCache({
                            isOnline,
                            deleteOrgData,
                            syncNow,
                            refreshEffectivePermissions,
                            refreshWarehouseScope,
                          });
                          if (!res.ok) {
                            Alert.alert(
                              'You are offline',
                              'Connect to the internet first, so the phone can download a fresh copy. Nothing was cleared.',
                            );
                            return;
                          }
                          Alert.alert('Cleared', 'A fresh copy was downloaded from the server. Unsynced changes were kept.');
                        } catch (e) {
                          Alert.alert(
                            'Could not clear',
                            e instanceof Error ? e.message : 'Something went wrong. Try again.',
                          );
                        }
                      })();
                    },
                  },
                ],
              )
            }
          />
        </Section>

        <Section label="DANGER ZONE">
          <SettingRow
            icon={Trash2}
            title="Delete my account"
            detail="Permanent"
            chevron
            onPress={() => confirmDeleteAccount(signOut)}
          />
        </Section>

        <Section label="ABOUT">
          <SettingRow
            icon={HelpCircle}
            title="Help & contact"
            chevron
            onPress={() =>
              Linking.openURL('mailto:hello@stockpilot.app?subject=StockPilot%20mobile%20support').catch(
                () => undefined,
              )
            }
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={Shield}
            title="Privacy Policy"
            chevron
            onPress={() =>
              Linking.openURL(webLink('/privacy')).catch(() => undefined)
            }
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={FileText}
            title="Terms of Service"
            chevron
            onPress={() =>
              Linking.openURL(webLink('/terms')).catch(() => undefined)
            }
          />
          <Hair inset={lg ? GLASS_TILED_INSET : 70} />
          <SettingRow
            icon={Sparkles}
            title="What's new"
            detail={`v${APP_VERSION}`}
            chevron
            onPress={() =>
              Alert.alert(
                'What’s new',
                `v${APP_VERSION} — Document scanner for PO attachments, customizable bottom tab bar (Settings → Customize tabs), transfer and receiving history now show real quantities and PO numbers, plus speed improvements.`,
              )
            }
          />
        </Section>

        <View style={styles.signoutBar}>
          <Pressable
            onPress={() => void signOut()}
            hitSlop={10}
            accessibilityRole="button"
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingVertical: 10,
              minHeight: MIN_TAP,
              flexShrink: 1,
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <LogOut size={lg ? 18 : 16} color={c.critText} strokeWidth={lg ? 1.8 : 1.5} />
            <Body
              size={lg ? 17 : 14.5}
              color={c.critText}
              style={{ fontFamily: FONT.display, flexShrink: 1 }}
            >
              Sign out
            </Body>
          </Pressable>
          <Mono
            size={10}
            tracking={0.1}
            color={c.ink3}
            style={
              lg
                ? [glassRowSub(lg), { flexShrink: 1, minWidth: 0, marginTop: 0 }]
                : { flexShrink: 1, minWidth: 0 }
            }
          >
            {OTA_DATE ? `v${APP_VERSION} · ${OTA_DATE}${OTA_ID ? ` · #${OTA_ID}` : ''}` : `v${APP_VERSION}`}
          </Mono>
        </View>
      </ScrollView>
    </View>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  const lg = useGlass();
  return (
    <View style={lg ? GLASS_PAGE.section : { marginTop: 24 }}>
      <View style={lg ? GLASS_PAGE.sectionHead : { paddingHorizontal: 4, paddingBottom: 10 }}>
        {lg ? <GlassHeading>{sentenceCase(label)}</GlassHeading> : <Eyebrow>{label}</Eyebrow>}
      </View>
      <Card padding={0} style={lg ? GLASS_PAGE.group : undefined}>
        {children}
      </Card>
    </View>
  );
}

function SettingRow({
  icon: Icon,
  title,
  detail,
  trailing,
  chevron = false,
  onPress,
}: {
  icon: LucideIcon;
  title: string;
  detail?: string;
  trailing?: React.ReactNode;
  chevron?: boolean;
  onPress?: () => void;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  const { fontScale } = useWindowDimensions();
  // Title and detail are both content and neither can be clamped, but they
  // share one row with a fixed icon well, a Toggle and a chevron. Past the
  // shared threshold the detail moves under the title and takes the full
  // column instead of splitting it. Below it, nothing moves.
  const stacked = shouldStackRow(fontScale);
  const detailNode = detail ? (
    <Body
      size={lg ? 15 : 13.5}
      color={c.ink3}
      style={[
        stacked
          ? { marginTop: 3 }
          : { flexShrink: 1, textAlign: 'right', marginRight: chevron ? 6 : 0 },
        lg && glassSettingDetail(lg),
      ]}
    >
      {detail}
    </Body>
  ) : null;
  const inner = (
    <View style={[rowStyles.row, lg && GLASS_PAGE.row]}>
      {lg ? (
        <GlassTile icon={Icon} fill={glassTileFill(lg, glassSettingTone(title))} />
      ) : (
        <View style={[rowStyles.iconWell, { borderColor: c.hair }]}>
          <Icon size={16} color={c.ink} strokeWidth={1.5} />
        </View>
      )}
      <View style={rowStyles.labelCol}>
        <Body
          size={lg ? 16 : 15.5}
          style={lg ? glassSettingTitle(lg) : { fontFamily: FONT.display }}
        >
          {title}
        </Body>
        {stacked ? detailNode : null}
      </View>
      {stacked ? null : detailNode}
      {trailing}
      {chevron ? (
        <ChevronLeft
          size={14}
          color={lg ? lg.ios.l2 : c.ink4}
          strokeWidth={lg ? 1.8 : 1.5}
          style={{ transform: [{ rotate: '180deg' }] }}
        />
      ) : null}
    </View>
  );
  if (!onPress) return inner;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      android_ripple={{ color: c.hair }}
      style={({ pressed }) =>
        lg
          ? { backgroundColor: pressed ? lg.ios.fill : 'transparent' }
          : { opacity: pressed ? 0.7 : 1 }
      }
    >
      {inner}
    </Pressable>
  );
}

/**
 * Two-step destructive confirm for the App Store-required in-app
 * account deletion. Apple requires that the user can fully delete
 * their account from inside the app — not via a website link.
 *
 * Step 1: warn what will happen, offer Cancel.
 * Step 2: type-DELETE prompt — calls /api/v1/account/delete, which asks
 *         the database first and then deletes the auth user (0388).
 * On success, the auth context is torn down via signOut so the app
 * lands back at the sign-in screen. Any refusal (the only owner of an
 * organization with other members, a platform admin, try again, a failed
 * delete) arrives as a non-2xx with a message: it is shown and the app
 * stays signed in. Since 0393 every member can delete their account; the
 * last owner is pointed to the web Team page (O-A3-8).
 */
/** useAuth().signOut: after a deletion it is called to discard, not to ask. */
type SignOutFn = (opts?: { afterAccountDeleted?: boolean }) => Promise<void> | void;

function confirmDeleteAccount(signOut: SignOutFn): void {
  Alert.alert(
    'Delete your account?',
    DELETE_ACCOUNT_CONFIRM_COPY,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Continue',
        style: 'destructive',
        onPress: () => promptDeleteConfirmation(signOut),
      },
    ],
  );
}

async function performDelete(signOut: SignOutFn) {
  try {
    const { api } = await import('@/lib/api');
    await api<{ ok: true }>('/api/v1/account/delete', {
      method: 'POST',
      body: { confirm: 'DELETE' },
    });
    // The account is gone, so its queued changes can never be sent: nothing
    // to ask about, they are discarded with the sign-out.
    await signOut({ afterAccountDeleted: true });
    Alert.alert('Account deleted', 'Your account has been removed. Thanks for trying StockPilot.');
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Unknown error';
    Alert.alert('Could not delete account', msg);
  }
}

function promptDeleteConfirmation(signOut: SignOutFn): void {
  // Alert.prompt is iOS-only — RN's Android impl is a no-op. On
  // Android we substitute a second yes/no confirm with the same
  // safety phrasing (App Store cares about iOS; Android Play Store
  // requires deletion but doesn't mandate the type-to-confirm UX).
  if (Platform.OS === 'ios') {
    Alert.prompt(
      'Type DELETE to confirm',
      'This is your last chance to back out. Type DELETE (all caps) to permanently delete your account.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete forever',
          style: 'destructive',
          // `input?: string` is annotated, not inferred: RN 0.81 widened
          // AlertButton.onPress to a UNION of `(value?: string) => void` and
          // `(value?: {login,password}) => void` (for 'login-password'
          // prompts). TypeScript cannot contextually type a parameter against
          // a union of signatures, so an un-annotated `input` is an implicit
          // `any` under `strict`. This prompt is 'plain-text', so string.
          onPress: (input?: string) => {
            if ((input ?? '').trim() !== 'DELETE') {
              Alert.alert('Not deleted', 'You did not type DELETE exactly. Your account is unchanged.');
              return;
            }
            void performDelete(signOut);
          },
        },
      ],
      'plain-text',
    );
  } else {
    Alert.alert(
      'Final confirmation',
      'Tap “Delete forever” to permanently remove your account. There is no undo.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete forever',
          style: 'destructive',
          onPress: () => void performDelete(signOut),
        },
      ],
    );
  }
}

/** The iOS minimum tap target, in points. */
const MIN_TAP = 44;

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The chips' 44pt frames (IconChip minTap) are 3pt wider than the 38pt chip
  // on every side, so the bar takes 3pt off its padding (12, 8) and what sits
  // under it 3pt off its top: the chips and the title sit where they did (gap between chips 8 -> 2).
  topbar: {
    paddingHorizontal: 9,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  head: { paddingHorizontal: 20, paddingTop: 9, paddingBottom: 4 },
  identity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 14,
  },
  // Stacked, the Avatar, the name/email column and the role badge each take a
  // line of their own, so the name is measured against the card's full
  // interior rather than what the badge leaves behind. `flex-start` keeps the
  // 52pt Avatar circular and the badge pill-width instead of stretching both.
  identityStacked: {
    flexDirection: 'column',
    alignItems: 'flex-start',
  },
  identityCol: { flex: 1, minWidth: 0 },
  // In a column parent `flex: 1` would divide HEIGHT; `stretch` gives the
  // width. Same correction as inventory.tsx's `nameColStacked`.
  identityColStacked: { alignSelf: 'stretch', minWidth: 0 },
  signoutBar: {
    marginTop: 22,
    paddingHorizontal: 4,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    // Sign out and the version/OTA string cannot both fit one line once the
    // label grows; wrapping keeps Sign out on screen and tappable.
    flexWrap: 'wrap',
    gap: 8,
  },
});

const rowStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 16,
    minHeight: 52,
  },
  labelCol: { flex: 1, minWidth: 0 },
  iconWell: {
    width: 32,
    height: 32,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
});
