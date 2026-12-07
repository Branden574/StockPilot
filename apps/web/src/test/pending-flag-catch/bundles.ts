import type { AreaSites } from './sites';

/** Bundles (components/bundles): converted as a whole area in slice 7. */
export const bundles: AreaSites = {
  area: 'Bundles',
  folders: ['components/bundles'],
  whole: true,
  converted: [
    // Slice 7.
    { file: 'components/bundles/archive-bundle-button.tsx', action: 'archiveBundleAction' },
    { file: 'components/bundles/assemble-bundle-modal.tsx', action: 'assembleBundleAction' },
    // Save changes and Create bundle share one try, catch and finally.
    { file: 'components/bundles/bundle-form.tsx', action: 'updateBundleAction' },
    { file: 'components/bundles/bundle-form.tsx', action: 'createBundleAction' },
    {
      file: 'components/bundles/distribute-bundle-modal.tsx',
      action: 'previewBundleDistributionAction',
    },
    { file: 'components/bundles/distribute-bundle-modal.tsx', action: 'distributeBundleAction' },
    { file: 'components/bundles/restore-bundle-button.tsx', action: 'restoreBundleAction' },
  ],
  unconverted: [],
  ownShape: [],
};
