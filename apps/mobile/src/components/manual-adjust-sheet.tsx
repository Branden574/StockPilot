import * as React from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import {
  checkManualStockReason,
  purchaseOrderIdsShown,
  stockDirectionOf,
  type OpenPurchaseOrderWarning,
} from '@stockpilot/core';

import {
  chosenStockReason,
  EMPTY_STOCK_REASON,
  OpenPurchaseOrderNotice,
  StockReasonFields,
  type StockReasonDraft,
} from '@/components/stock-reason-fields';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { Body, Display, Eyebrow, Mono } from '@/components/ui/text';
import type { ItemAdjustOutcome, StockReasonChoice } from '@/lib/item-adjust';
import { FONT, SHADOW } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

/**
 * The screen's save: the change with the chosen reason, and the ids of the
 * orders the warning showed when the person chose "Add by hand anyway" (empty
 * on a first send).
 */
export type ManualAdjustSubmit = (
  delta: number,
  reason: StockReasonChoice,
  acknowledgedPurchaseOrderIds: readonly string[],
) => Promise<ItemAdjustOutcome | null>;

/**
 * THE SCAN TAB'S ADJUST SHEET (2026-12). The quick buttons (-1, +1, +5, +25)
 * used to save at once with the fixed words "Mobile scan"; every by-hand
 * change now needs a reason (core manual-stock-reason.ts), so a button opens
 * this sheet with its change filled in, and Confirm sends it once a reason is
 * chosen. An add answered with the open purchase order warning shows the
 * orders here (nothing was written); "Add by hand anyway" sends it again with
 * the ids of the orders shown (an order not shown brings the warning back).
 *
 * The screen keeps everything about the answer (the alerts, the total it
 * paints, the unconfirmed label): `onSubmit` is its adjust(). The sheet closes
 * on a saved or unconfirmed answer and stays open on a refusal or a warning,
 * as the item screen's sheet does.
 *
 * The look: the app's bottom sheet on the card colour (as the cycle count
 * release sheet), with the shared primitives inside. VoiceOver: the backdrop
 * is a sibling behind the card, a button named Close; the sheet is modal and
 * the escape scrub closes it.
 */
export function ManualAdjustSheet({
  visible,
  itemName,
  unitOfMeasure,
  quantityOnHand,
  delta,
  busy,
  onClose,
  onSubmit,
  onOpenOrder,
}: {
  visible: boolean;
  itemName: string;
  unitOfMeasure: string | null;
  quantityOnHand: number;
  /** The change the tapped button stands for. */
  delta: number;
  busy: boolean;
  onClose: () => void;
  onSubmit: ManualAdjustSubmit;
  onOpenOrder: (purchaseOrderId: string) => void;
}) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Reset-by-remount: every open starts with no reason chosen. */}
      <SheetContent
        key={`${String(visible)}:${delta}`}
        itemName={itemName}
        unitOfMeasure={unitOfMeasure}
        quantityOnHand={quantityOnHand}
        delta={delta}
        busy={busy}
        onClose={onClose}
        onSubmit={onSubmit}
        onOpenOrder={onOpenOrder}
      />
    </Modal>
  );
}

function SheetContent({
  itemName,
  unitOfMeasure,
  quantityOnHand,
  delta,
  busy,
  onClose,
  onSubmit,
  onOpenOrder,
}: {
  itemName: string;
  unitOfMeasure: string | null;
  quantityOnHand: number;
  delta: number;
  busy: boolean;
  onClose: () => void;
  onSubmit: ManualAdjustSubmit;
  onOpenOrder: (purchaseOrderId: string) => void;
}) {
  const { c, mode } = useTheme();
  const [reason, setReason] = React.useState<StockReasonDraft>(EMPTY_STOCK_REASON);
  const [warning, setWarning] = React.useState<OpenPurchaseOrderWarning | null>(null);
  // Set from the tap to the answer, so a second tap in the same frame (before
  // `busy` disables the button) cannot send the change twice.
  const inFlight = React.useRef(false);

  const direction = stockDirectionOf(delta);
  const code = chosenStockReason(reason, direction);
  const reasonOk = checkManualStockReason({
    quantityChange: delta,
    reasonCode: code,
    reasonText: reason.details,
  }).ok;
  const signed = delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`;

  async function confirm() {
    if (!code || !reasonOk || inFlight.current) return;
    inFlight.current = true;
    try {
      const outcome = await onSubmit(
        delta,
        { code, details: reason.details },
        purchaseOrderIdsShown(warning),
      );
      if (outcome?.kind === 'open_po') setWarning(outcome.warning);
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1 }}
    >
      <View
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        style={{ flex: 1, justifyContent: 'flex-end' }}
      >
        <Pressable
          onPress={onClose}
          onAccessibilityTap={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: mode === 'dark' ? 'rgba(0,0,0,0.6)' : 'rgba(14,15,13,0.4)' },
          ]}
        />
        <View style={[styles.sheet, { backgroundColor: c.card }, SHADOW.sheet]}>
          <View style={styles.grabberRow}>
            <View style={[styles.grabber, { backgroundColor: c.hair2 }]} />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Eyebrow>ADJUST STOCK</Eyebrow>
            <Display size={22} style={{ marginTop: 8 }}>
              {itemName}
            </Display>
            <Mono size={11.5} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
              on hand {quantityOnHand}
              {unitOfMeasure ? ` ${unitOfMeasure}` : ''}
            </Mono>
            <View style={styles.changeRow}>
              <Body size={15} color={c.ink2}>
                Change
              </Body>
              <Mono size={24} color={c.ink} style={{ fontFamily: FONT.display }}>
                {signed}
              </Mono>
            </View>

            <View style={{ marginTop: 16 }}>
              <StockReasonFields
                direction={direction}
                value={reason}
                onChange={(next) => {
                  setReason(next);
                  setWarning(null);
                }}
              />
            </View>

            {warning ? (
              <View style={{ marginTop: 14 }}>
                <OpenPurchaseOrderNotice warning={warning} onOpenOrder={onOpenOrder} />
              </View>
            ) : null}
          </ScrollView>

          <View style={styles.actions}>
            <View style={{ flex: 1 }}>
              <Button block variant="ghost" onPress={onClose}>
                Cancel
              </Button>
            </View>
            <View style={{ flex: 1 }}>
              <Button block wrap onPress={() => void confirm()} disabled={!reasonOk || busy}>
                {busy ? 'Saving…' : warning ? 'Add by hand anyway' : 'Confirm'}
              </Button>
            </View>
          </View>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 12,
    paddingBottom: 36,
    paddingHorizontal: 22,
    maxHeight: '90%',
  },
  grabberRow: { alignItems: 'center', marginBottom: 16 },
  grabber: { width: 36, height: 5, borderRadius: 100 },
  changeRow: {
    marginTop: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: 8,
  },
  actions: { flexDirection: 'row', gap: 10, marginTop: 18 },
});
