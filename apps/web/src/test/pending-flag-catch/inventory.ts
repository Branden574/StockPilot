import type { AreaSites } from './sites';

/** Items (components/inventory): converted as a whole area in slice 2. */
export const inventory: AreaSites = {
  area: 'Items',
  folders: ['components/inventory'],
  whole: true,
  converted: [
    // Slice 1 (#801).
    { file: 'components/inventory/inventory-table.tsx', action: 'createSavedViewAction' },
    { file: 'components/inventory/inventory-table.tsx', action: 'deleteSavedViewAction' },
    // Slice 2: Items.
    { file: 'components/inventory/inventory-table.tsx', action: 'toggleSavedViewShareAction' },
    {
      file: 'components/inventory/inventory-table.tsx',
      action: 'setActiveWarehouseAction',
      busy: 'none',
    },
    { file: 'components/inventory/stock-adjust-dialog.tsx', action: 'adjustStockAction' },
    { file: 'components/inventory/stock-transfer-dialog.tsx', action: 'transferStockAction' },
    {
      file: 'components/inventory/remove-from-rack-dialog.tsx',
      action: 'removeStockFromLocationAction',
    },
    { file: 'components/inventory/place-from-staging-dialog.tsx', action: 'placeStockAction' },
    { file: 'components/inventory/bulk-place-dialog.tsx', action: 'bulkPlaceStockAction' },
    { file: 'components/inventory/bulk-actions.tsx', action: 'createDraftPosFromItemsAction' },
    { file: 'components/inventory/bulk-actions.tsx', action: 'bulkSetItemPublicVisibilityAction' },
    { file: 'components/inventory/bulk-actions.tsx', action: 'bulkUpdateInventoryAction' },
    { file: 'components/inventory/csv-import.tsx', action: 'prepareItemImportAction' },
    { file: 'components/inventory/csv-import.tsx', action: 'importItemsAction' },
    { file: 'components/inventory/image-uploader.tsx', action: 'removeImageAction', busy: 'none' },
    { file: 'components/inventory/item-activity-panel.tsx', action: 'loadOlderItemActivityAction' },
    { file: 'components/inventory/item-serials-panel.tsx', action: 'listItemSerialsAction' },
    { file: 'components/inventory/item-serials-panel.tsx', action: 'updateItemSerialAction' },
    { file: 'components/inventory/item-serials-panel.tsx', action: 'deleteItemSerialAction' },
    { file: 'components/inventory/item-serials-panel.tsx', action: 'addItemSerialsAction' },
    { file: 'components/inventory/market-price-panel.tsx', action: 'fetchItemPriceAction' },
    {
      file: 'components/inventory/product-group-rollup-list.tsx',
      action: 'loadGroupVariantsAction',
    },
    {
      file: 'components/inventory/product-group-rollup-list.tsx',
      action: 'unlinkItemsAction',
      busy: 'none',
    },
    {
      file: 'components/inventory/product-group-rollup-list.tsx',
      action: 'archiveProductGroupAction',
    },
    {
      file: 'components/inventory/product-group-rollup-list.tsx',
      action: 'restoreProductGroupAction',
    },
    {
      file: 'components/inventory/public-visibility-control.tsx',
      action: 'setItemPublicVisibilityAction',
    },
    {
      file: 'components/inventory/refresh-book-prices-button.tsx',
      action: 'refreshBookPricesAction',
    },
    {
      file: 'components/inventory/duplicate-item-dialog.tsx',
      action: 'duplicateItemAction',
      busy: 'none',
    },
    {
      file: 'components/inventory/clear-warehouse-filter-button.tsx',
      action: 'setWarehouseFilterAction',
      busy: 'none',
    },
    // Items calls that other items had already put in this shape.
    {
      file: 'components/inventory/export-builder/export-builder-dialog.tsx',
      action: 'saveSharedExportPresetAction',
    },
    {
      file: 'components/inventory/export-builder/export-builder-dialog.tsx',
      action: 'deleteSharedExportPresetAction',
    },
    {
      file: 'components/inventory/labels-from-selection.tsx',
      action: 'loadLabelItemsAction',
      busy: 'none',
    },
    {
      file: 'components/inventory/display-group-dialogs.tsx',
      action: 'applyGroupingAction',
      busy: 'none',
    },
    { file: 'components/inventory/ungroup-dialog.tsx', action: 'ungroupItemsAction', busy: 'none' },
    {
      file: 'components/inventory/ungroup-selected-dialog.tsx',
      action: 'ungroupSelectedAction',
      busy: 'none',
    },
  ],
  unconverted: [
    {
      file: 'components/inventory/add-sized-variants-button.tsx',
      action: 'bulkCreateSizedVariantsAction',
      waitsFor: 'the opening stock change to this file (S8a, web)',
    },
    {
      file: 'components/inventory/item-form.tsx',
      action: 'bulkCreateSizedVariantsAction',
      waitsFor: 'the opening stock change to this file (S8a, web)',
    },
    {
      file: 'components/inventory/item-form.tsx',
      action: 'createImageUploadAction',
      waitsFor: 'the opening stock change to this file (S8a, web)',
    },
    {
      file: 'components/inventory/item-form.tsx',
      action: 'recordImageAction',
      waitsFor: 'the opening stock change to this file (S8a, web)',
    },
    {
      file: 'components/inventory/item-form.tsx',
      action: 'setItemTagsAction',
      waitsFor: 'a sentence for an item that was saved while this step got no answer',
    },
    {
      file: 'components/inventory/item-form.tsx',
      action: 'setItemPublicVisibilityAction',
      waitsFor: 'a sentence for an item that was saved while this step got no answer',
    },
    {
      file: 'components/inventory/item-form.tsx',
      action: 'setItemPublicDisplayAction',
      waitsFor: 'a sentence for an item that was saved while this step got no answer',
    },
    {
      file: 'components/inventory/group-linking-review.tsx',
      action: 'linkFamilyAction',
      waitsFor: 'the next Items slice (a transition with no busy state of its own)',
    },
  ],
  ownShape: [
    {
      file: 'components/inventory/image-uploader.tsx',
      action: 'createImageUploadAction',
      how: "each photo's worker catches it and lists that photo as not added, with its sentence",
    },
    {
      file: 'components/inventory/image-uploader.tsx',
      action: 'recordImageAction',
      how: "each photo's worker catches it and lists that photo as not added, with its sentence",
    },
  ],
};
