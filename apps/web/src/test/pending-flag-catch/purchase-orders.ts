import type { AreaSites } from './sites';

/**
 * Purchase orders, PO imports, receiving and suppliers (components/po,
 * components/po-imports, components/suppliers): converted as a whole area in
 * slice 4. Receiving has no folder of its own: its dialog and the receipt
 * history live in components/po.
 *
 * Not seen by the guard, which reads `await someAction(` only, and converted
 * all the same (their own tests hold them):
 *   - the vendor review's writes go through sendWithStepUp
 *     (components/suppliers/risk/review-form.tsx: save draft, finish, discard;
 *     review-items.tsx: save the item);
 *   - the two reads the Create items window starts when it opens
 *     (components/po-imports/create-items-modal.tsx: the duplicate scan and
 *     the line verdicts) are promise chains with a catch of their own.
 */
export const purchaseOrders: AreaSites = {
  area: 'Purchase orders, PO imports and receiving',
  folders: ['components/po', 'components/po-imports', 'components/suppliers'],
  whole: true,
  converted: [
    // Slice 4: the purchase order's page.
    {
      file: 'components/po/make-recurring-button.tsx',
      action: 'seedRecurringTemplateFromPoAction',
    },
    { file: 'components/po/po-actions.tsx', action: 'updatePoStatusAction' },
    // Attach file records each file inside a loop; onFiles clears the busy
    // state in its own finally, around the whole loop.
    {
      file: 'components/po/po-attachments-panel.tsx',
      action: 'addPoAttachmentAction',
      busy: 'none',
    },
    { file: 'components/po/po-attachments-panel.tsx', action: 'deletePoAttachmentAction' },
    { file: 'components/po/po-form.tsx', action: 'updatePoAction' },
    { file: 'components/po/po-form.tsx', action: 'createPoAction' },
    { file: 'components/po/po-notes-editor.tsx', action: 'updatePoNotesAction' },
    { file: 'components/po/po-rename-button.tsx', action: 'renamePoNumberAction' },
    { file: 'components/po/po-set-destination.tsx', action: 'setPoDestinationWarehouseAction' },
    // Receiving.
    { file: 'components/po/po-receive-dialog.tsx', action: 'postReceiptAction' },
    { file: 'components/po/receipt-history.tsx', action: 'reverseReceiptAction' },
    // Recurring purchase orders.
    {
      file: 'components/po/recurring-templates-panel.tsx',
      action: 'setRecurringTemplateEnabledAction',
    },
    {
      file: 'components/po/recurring-templates-panel.tsx',
      action: 'deleteRecurringTemplateAction',
    },
    {
      file: 'components/po/recurring-templates-panel.tsx',
      action: 'updateRecurringTemplateAction',
    },
    {
      file: 'components/po/recurring-templates-panel.tsx',
      action: 'createRecurringTemplateAction',
    },
    // PO imports.
    {
      file: 'components/po-imports/create-items-modal.tsx',
      action: 'createItemsFromPoLinesAction',
    },
    {
      file: 'components/po-imports/mapping-confirmation.tsx',
      action: 'confirmPoImportMappingsAction',
    },
    { file: 'components/po-imports/po-import-detail.tsx', action: 'parsePoImportAction' },
    { file: 'components/po-imports/po-import-detail.tsx', action: 'cancelPoImportAction' },
    // Approve was put in this shape by an earlier item, with its own sentence.
    { file: 'components/po-imports/po-import-detail.tsx', action: 'approvePoImportAction' },
    { file: 'components/po-imports/po-import-rename-button.tsx', action: 'renamePoImportAction' },
    // Upload & parse: the three steps share one try, and its catch says which
    // step got no answer.
    { file: 'components/po-imports/po-upload-form.tsx', action: 'presignPoUploadAction' },
    { file: 'components/po-imports/po-upload-form.tsx', action: 'recordPoUploadAction' },
    { file: 'components/po-imports/po-upload-form.tsx', action: 'parsePoImportAction' },
    // Suppliers.
    { file: 'components/suppliers/suppliers-manager.tsx', action: 'archiveSupplierAction' },
    { file: 'components/suppliers/suppliers-manager.tsx', action: 'restoreSupplierAction' },
    // The supplier form is a react-hook-form submit: isSubmitting clears
    // itself, so there is no busy state to clear in a finally.
    {
      file: 'components/suppliers/suppliers-manager.tsx',
      action: 'updateSupplierAction',
      busy: 'none',
    },
    {
      file: 'components/suppliers/suppliers-manager.tsx',
      action: 'createSupplierAction',
      busy: 'none',
    },
    // Show the other version reads it; its own state says whether it is
    // loading, so there is no busy state to clear in a finally.
    {
      file: 'components/suppliers/risk/review-form.tsx',
      action: 'loadSupplierRiskLatestAction',
      busy: 'none',
    },
  ],
  unconverted: [],
  ownShape: [],
};
