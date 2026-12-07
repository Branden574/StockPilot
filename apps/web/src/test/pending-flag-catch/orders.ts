import type { AreaSites } from './sites';

/** Orders (components/orders): converted as a whole area in slice 3. */
export const orders: AreaSites = {
  area: 'Orders',
  folders: ['components/orders'],
  whole: true,
  converted: [
    // Slice 3: Orders.
    { file: 'components/orders/add-items-dialog.tsx', action: 'addOrderRequestLinesAction' },
    { file: 'components/orders/assign-delivery-dialog.tsx', action: 'assignDeliveryAction' },
    { file: 'components/orders/assign-picker-dialog.tsx', action: 'assignPickingAction' },
    { file: 'components/orders/cancel-order-button.tsx', action: 'cancelOrderRequestAction' },
    { file: 'components/orders/digital-pick.tsx', action: 'recordPickedLineAction' },
    { file: 'components/orders/digital-pick.tsx', action: 'completePickingAction' },
    { file: 'components/orders/fefo-lot-hint.tsx', action: 'recordLotPicksAction' },
    {
      file: 'components/orders/manager-actions-panel.tsx',
      action: 'releaseReturnReplacementAction',
    },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'approveOrderRequestAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'denyOrderRequestAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'generatePickSlipAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'claimPickingAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'releasePickingAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'completePickingAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'generatePackingSlipsAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'stageOrderAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'markInTransitAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'reopenPickingAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'closePartialAction' },
    {
      file: 'components/orders/manager-actions-panel.tsx',
      action: 'confirmPhysicalSignatureAction',
    },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'setOrderInternalNotesAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'suggestNeededByAction' },
    { file: 'components/orders/manager-actions-panel.tsx', action: 'setOrderNeededByAction' },
    // Add records each file inside a loop; onFiles clears the busy state in
    // its own finally, around the whole loop.
    {
      file: 'components/orders/order-attachments-panel.tsx',
      action: 'addOrderAttachmentAction',
      busy: 'none',
    },
    {
      file: 'components/orders/order-attachments-panel.tsx',
      action: 'deleteOrderAttachmentAction',
    },
    // The two line writes live in helpers that never reject; each caller
    // clears its own busy state in a finally around the helper.
    {
      file: 'components/orders/order-line-actions.tsx',
      action: 'updateOrderRequestLineQuantityAction',
      busy: 'none',
    },
    {
      file: 'components/orders/order-line-actions.tsx',
      action: 'removeOrderRequestLineAction',
      busy: 'none',
    },
    { file: 'components/orders/readiness-strip.tsx', action: 'holdOrderStockAction' },
    // Orders calls that other items had already put in this shape: each lets
    // control flow through first, then says its own sentence for no answer.
    {
      file: 'components/orders/approve-partial-dialog.tsx',
      action: 'approveOrderPartialAction',
      busy: 'none',
    },
    {
      file: 'components/orders/approve-partial-dialog.tsx',
      action: 'resumeFulfillmentAction',
      busy: 'none',
    },
    {
      file: 'components/orders/approve-partial-dialog.tsx',
      action: 'readOrderReadinessAction',
      busy: 'none',
    },
    {
      file: 'components/orders/draft-shortfall-po-dialog.tsx',
      action: 'loadShortfallPoAction',
      busy: 'none',
    },
    {
      file: 'components/orders/draft-shortfall-po-dialog.tsx',
      action: 'draftShortfallPosAction',
      busy: 'none',
    },
    {
      file: 'components/orders/revise-needed-by-dialog.tsx',
      action: 'reviseOrderNeededByAction',
      busy: 'none',
    },
    {
      file: 'components/orders/manage-items/manage-order-items.tsx',
      action: 'setOrderCatalogVisibilityAction',
      busy: 'none',
    },
  ],
  unconverted: [
    {
      file: 'components/orders/delivery-location-share.tsx',
      action: 'shareDeliveryLocationAction',
      waitsFor:
        'a decision: sent from the location watcher with no busy state, so whether one lost update stops the sharing or is passed over needs deciding before it gets a sentence',
    },
  ],
  ownShape: [
    {
      file: 'components/orders/storefront/order-submission.ts',
      action: 'createOrderRequestAction',
      how: "the submission hook's run() catches it, lets control flow through first, and maps a rejected call to core's sentences (orderCallResultFromThrown)",
    },
    {
      file: 'components/orders/storefront/order-submission.ts',
      action: 'getOrderSubmissionAction',
      how: "the submission hook's run() catches it, lets control flow through first, and maps a rejected call to core's sentences (orderCallResultFromThrown)",
    },
    {
      file: 'components/orders/storefront/order-submission.ts',
      action: 'withdrawOrderSubmissionAction',
      how: "the submission hook's run() catches it, lets control flow through first, and maps a rejected call to core's sentences (orderCallResultFromThrown)",
    },
  ],
};
