import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRouter } from 'expo-router';
import * as React from 'react';
import { AccessibilityInfo, ActivityIndicator, Linking, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { Body, Display } from '@/components/ui/text';
import { api } from '@/lib/api';
import { quantityAnnouncement } from '@/lib/order-storefront/a11y';
import { storefrontSession, useStorefront, useStorefrontScope } from '@/lib/order-storefront/runtime';
import {
  SCAN_ADD_COPY,
  lookupMatches,
  scanAddPlan,
  scanLookupPath,
  SCAN_NO_MATCH_COPY,
  shouldIgnoreRepeat,
} from '@/lib/order-storefront/scan-add';
import { MIN_TAP } from '@/lib/order-storefront/layout';
import { useTheme } from '@/lib/use-theme';

/**
 * SCAN TO ADD (phone ordering F6-5). The camera reads an item's barcode or
 * SKU; the code goes to the existing lookup route and, when the item is
 * orderable in the storefront's chosen warehouse, one goes into the cart
 * through the cart's own action (so a locked cart refuses it). Anything else
 * is said and nothing changes. Done returns to the storefront. The rules are
 * lib/order-storefront/scan-add.ts (tested); needs a real phone's camera to
 * walk.
 */
export default function ScanToAdd() {
  useStorefrontScope();
  const router = useRouter();
  const { c } = useTheme();
  const session = storefrontSession();
  const snap = useStorefront();
  const [permission, requestPermission] = useCameraPermissions();
  const [status, setStatus] = React.useState<string | null>(null);
  const last = React.useRef<{ code: string; at: number } | null>(null);
  const busy = React.useRef(false);

  const say = React.useCallback((message: string) => {
    setStatus(message);
    AccessibilityInfo.announceForAccessibility(message);
  }, []);

  const onScan = React.useCallback(
    async ({ data }: { data: string }) => {
      const code = data.trim();
      const now = Date.now();
      if (!code || busy.current || shouldIgnoreRepeat(last.current, code, now)) return;
      last.current = { code, at: now };
      busy.current = true;
      try {
        let matches: ReturnType<typeof lookupMatches> = [];
        try {
          matches = lookupMatches(await api<unknown>(scanLookupPath(code)));
        } catch (e) {
          // 404 is "no item has that code"; any other failure keeps the server's words.
          if ((e as { status?: number }).status !== 404) {
            say(e instanceof Error ? e.message : 'Please try again.');
            return;
          }
        }
        const s = session.getSnapshot();
        const plan = scanAddPlan(matches, (id) => s.itemMap.has(id) && !s.notOrderable.has(id));
        if (plan.kind === 'refused') {
          say(plan.message || SCAN_NO_MATCH_COPY);
          return;
        }
        const refused = session.dispatch({ type: 'add', itemId: plan.itemId, quantity: 1 });
        if (refused) {
          say(refused);
          return;
        }
        const inCart = session.getSnapshot().cart?.lines.find((l) => l.itemId === plan.itemId)?.quantity ?? 1;
        say(quantityAnnouncement(plan.name, inCart));
      } finally {
        busy.current = false;
      }
    },
    [session, say],
  );

  if (!permission || snap === null) {
    return (
      <View style={[styles.center, { backgroundColor: c.paper }]}>
        <ActivityIndicator color={c.ink} />
      </View>
    );
  }
  if (!permission.granted) {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: c.paper }]} edges={['top']}>
        <View style={styles.center}>
          <Display size={22} accessibilityRole="header">
            Camera access needed
          </Display>
          <Body size={14} color={c.ink3} style={{ textAlign: 'center' }}>
            {permission.canAskAgain
              ? 'Scan to add uses the camera to read item barcodes.'
              : 'Camera access is off for StockPilot. Turn it on in Settings to scan to add.'}
          </Body>
          {permission.canAskAgain ? (
            <Button onPress={requestPermission}>Continue</Button>
          ) : (
            <Button onPress={() => Linking.openSettings()}>Open Settings</Button>
          )}
          <Button variant="outline" onPress={() => router.back()}>
            Done
          </Button>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: '#0a0b09' }]}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={{
          barcodeTypes: ['qr', 'ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'code93', 'codabar', 'pdf417'],
        }}
        onBarcodeScanned={(scan) => void onScan(scan)}
      />
      <SafeAreaView style={styles.fill} edges={['top', 'bottom']} pointerEvents="box-none">
        <View style={styles.top}>
          <Body size={15} color="#f4f1ea" accessibilityRole="header">
            {SCAN_ADD_COPY}
          </Body>
          <Pressable
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Done"
            style={styles.done}
          >
            <Body size={14} color="#f4f1ea">
              Done
            </Body>
          </Pressable>
        </View>
        <View style={styles.bottom} pointerEvents="none">
          <View style={styles.pill}>
            <Body size={14} color="#f4f1ea" accessibilityLiveRegion="polite">
              {status ?? 'Point the camera at an item barcode.'}
            </Body>
          </View>
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  fill: { flex: 1, justifyContent: 'space-between' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: 8 },
  done: { minHeight: MIN_TAP, minWidth: MIN_TAP, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  bottom: { alignItems: 'center', paddingBottom: 24, paddingHorizontal: 20 },
  pill: { backgroundColor: 'rgba(10, 11, 9, 0.72)', borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12 },
});
