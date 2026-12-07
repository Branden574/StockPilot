import type { AreaSites } from './sites';

/**
 * Admin (components/admin, categories, locations, tags): converted as a whole
 * area in slice 6.
 */
export const admin: AreaSites = {
  area: 'Admin',
  folders: ['components/admin', 'components/categories', 'components/locations', 'components/tags'],
  whole: true,
  converted: [
    // Slice 6: Admin.
    { file: 'components/admin/bins-manager.tsx', action: 'createBinAction' },
    { file: 'components/admin/bins-manager.tsx', action: 'archiveBinAction' },
    { file: 'components/admin/charters-manager.tsx', action: 'archiveCharterAction' },
    { file: 'components/admin/charters-manager.tsx', action: 'restoreCharterAction' },
    { file: 'components/admin/support-triage.tsx', action: 'updateSupportTicketAction' },
    { file: 'components/admin/uom-conversions-manager.tsx', action: 'upsertUomConversionAction' },
    { file: 'components/admin/uom-conversions-manager.tsx', action: 'deleteUomConversionAction' },
    {
      file: 'components/admin/vendor-mappings-manager.tsx',
      action: 'upsertVendorItemMappingAction',
    },
    {
      file: 'components/admin/vendor-mappings-manager.tsx',
      action: 'deleteVendorItemMappingAction',
    },
    { file: 'components/admin/warehouses-manager.tsx', action: 'archiveWarehouseAction' },
    { file: 'components/admin/warehouses-manager.tsx', action: 'restoreWarehouseAction' },
    { file: 'components/categories/categories-manager.tsx', action: 'archiveCategoryAction' },
    { file: 'components/categories/categories-manager.tsx', action: 'restoreCategoryAction' },
    { file: 'components/categories/categories-manager.tsx', action: 'setupSportsCategoriesAction' },
    {
      file: 'components/categories/categories-manager.tsx',
      action: 'setCategoryPublicVisibilityAction',
    },
    { file: 'components/locations/locations-manager.tsx', action: 'archiveLocationAction' },
    { file: 'components/locations/locations-manager.tsx', action: 'restoreLocationAction' },
    { file: 'components/tags/tags-manager.tsx', action: 'deleteTagAction' },
    // The dialogs' submits (react-hook-form): isSubmitting clears itself, so
    // there is no busy state to clear, but a rejected call used to reach the
    // error page.
    {
      file: 'components/admin/charters-manager.tsx',
      action: 'updateCharterAction',
      busy: 'none',
    },
    {
      file: 'components/admin/charters-manager.tsx',
      action: 'createCharterAction',
      busy: 'none',
    },
    {
      file: 'components/admin/warehouses-manager.tsx',
      action: 'updateWarehouseAction',
      busy: 'none',
    },
    {
      file: 'components/admin/warehouses-manager.tsx',
      action: 'createWarehouseAction',
      busy: 'none',
    },
    {
      file: 'components/categories/categories-manager.tsx',
      action: 'updateCategoryAction',
      busy: 'none',
    },
    {
      file: 'components/categories/categories-manager.tsx',
      action: 'createCategoryAction',
      busy: 'none',
    },
    {
      file: 'components/locations/locations-manager.tsx',
      action: 'updateLocationAction',
      busy: 'none',
    },
    {
      file: 'components/locations/locations-manager.tsx',
      action: 'createLocationAction',
      busy: 'none',
    },
    { file: 'components/tags/tags-manager.tsx', action: 'updateTagAction', busy: 'none' },
    { file: 'components/tags/tags-manager.tsx', action: 'createTagAction', busy: 'none' },
    // Already in this shape from its own item: a read, and a rejected call
    // shows the dialog's own "could not be checked" state.
    {
      file: 'components/locations/location-recount-button.tsx',
      action: 'listItemsRecountTargetsAction',
      busy: 'none',
    },
  ],
  unconverted: [
    {
      file: 'components/admin/create-org-for-form.tsx',
      action: 'createOrgForCustomerAction',
      waitsFor:
        'a decision on where to look: the form is the platform staff tool for creating an organization and sending its first invite (a transition, no busy state), and a second press may create a second organization, so it needs shape (b) with the name of the list a staff member should check',
    },
  ],
  ownShape: [],
};
