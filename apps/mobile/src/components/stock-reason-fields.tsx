import * as React from 'react';
import { View } from 'react-native';

import {
  describeOpenPurchaseOrder,
  MANUAL_STOCK_REASON_DETAILS_MAX,
  manualStockReasonNeedsDetails,
  manualStockReasonsFor,
  RECEIVE_MANAGER_ONLY_COPY,
  type ManualStockReasonCode,
  type OpenPurchaseOrderWarning,
  type StockDirection,
} from '@stockpilot/core';

import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Field } from '@/components/ui/field';
import { Body, FieldLabel } from '@/components/ui/text';
import { FONT, RADIUS } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

/**
 * THE REASON FOR A BY-HAND STOCK CHANGE, AND THE OPEN PURCHASE ORDER NOTICE,
 * on the phone (core manual-stock-reason.ts has the why; the web's Adjust
 * stock dialog asks the same).
 *
 * Shared by the item screen's adjust sheet and the scan tab's adjust sheet,
 * so both offer the same choices in the same words. Built only from the
 * shared primitives (Chip, Field, Button, Body, FieldLabel), which draw the
 * Liquid Glass look themselves; this file reads no look of its own.
 */

/** What the person has chosen so far: a reason (or none yet) and their words. */
export interface StockReasonDraft {
  code: ManualStockReasonCode | null;
  details: string;
}

export const EMPTY_STOCK_REASON: StockReasonDraft = { code: null, details: '' };

/** The reason the draft holds for this direction, or null (one offered only the other way reads as none). */
export function chosenStockReason(
  draft: StockReasonDraft,
  direction: StockDirection,
): ManualStockReasonCode | null {
  if (!draft.code) return null;
  return manualStockReasonsFor(direction).some((r) => r.code === draft.code) ? draft.code : null;
}

export function StockReasonFields({
  direction,
  value,
  onChange,
}: {
  direction: StockDirection;
  value: StockReasonDraft;
  onChange: (next: StockReasonDraft) => void;
}) {
  const reasons = manualStockReasonsFor(direction);
  const chosen = chosenStockReason(value, direction);
  const needsDetails = manualStockReasonNeedsDetails(chosen);
  const detailsLabel = needsDetails ? 'Details (required)' : 'Details (optional)';
  return (
    <View style={{ gap: 6 }}>
      <FieldLabel>REASON</FieldLabel>
      {/* One of the list, each a 44pt chip that says whether it is chosen;
          the row wraps, so a long reason at a large text size takes its own
          line instead of being cut. */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}>
        {reasons.map((r) => (
          <Chip
            key={r.code}
            label={r.label}
            active={chosen === r.code}
            onPress={() => onChange({ ...value, code: r.code })}
          />
        ))}
      </View>
      <Field
        label={detailsLabel}
        value={value.details}
        onChangeText={(details) => onChange({ ...value, details })}
        placeholder="What happened, in a few words"
        accessibilityLabel={detailsLabel}
        maxLength={MANUAL_STOCK_REASON_DETAILS_MAX}
        style={{ marginTop: 8 }}
      />
    </View>
  );
}

/**
 * The warning shown when the server refused a by-hand ADD because the item is
 * on an open purchase order this person may open. Nothing was written. Each
 * order has its own button to the purchase order (where it is received); the
 * caller's own button sends the change again as "Add by hand anyway".
 */
export function OpenPurchaseOrderNotice({
  warning,
  onOpenOrder,
}: {
  warning: OpenPurchaseOrderWarning;
  onOpenOrder: (purchaseOrderId: string) => void;
}) {
  const { c } = useTheme();
  const one = warning.purchaseOrders.length === 1;
  return (
    <View
      accessibilityRole="alert"
      style={{
        gap: 8,
        padding: 12,
        borderRadius: RADIUS.card,
        borderWidth: 1,
        borderColor: c.warnText,
        backgroundColor: c.warnWash,
      }}
    >
      <Body size={14.5} color={c.ink} style={{ fontFamily: FONT.displaySemi }}>
        {one ? 'This item is on an open purchase order.' : 'This item is on open purchase orders.'}
      </Body>
      <Body size={13.5} color={c.ink2}>
        {`If this stock came in on ${one ? 'that order' : 'one of them'}, receive it on the purchase order instead, so it is not counted twice.`}
      </Body>
      {warning.purchaseOrders.map((po) => (
        <View key={po.id} style={{ gap: 6 }}>
          <Body size={13.5} color={c.ink}>
            {describeOpenPurchaseOrder(po)}
          </Body>
          <Button variant="outline" size="sm" wrap onPress={() => onOpenOrder(po.id)}>
            {warning.canReceive ? `Receive on ${po.poNumber}` : `Open ${po.poNumber}`}
          </Button>
        </View>
      ))}
      {warning.canReceive ? null : (
        <Body size={13.5} color={c.ink2}>
          {RECEIVE_MANAGER_ONLY_COPY}
        </Body>
      )}
    </View>
  );
}
