import type { AreaSites } from './sites';

/**
 * Maintenance. Slice 7 converted the request page's own buttons
 * (app/(dashboard)/dashboard/maintenance). components/maintenance is left to
 * the maintenance items: add that folder here when its calls are converted.
 */
export const maintenance: AreaSites = {
  area: 'Maintenance',
  folders: ['app/(dashboard)/dashboard/maintenance'],
  whole: true,
  converted: [
    // Slice 7.
    {
      file: 'app/(dashboard)/dashboard/maintenance/[id]/detail-client.tsx',
      action: 'archiveMaintenanceRequestAction',
    },
    {
      file: 'app/(dashboard)/dashboard/maintenance/[id]/detail-client.tsx',
      action: 'cancelMaintenanceRequestAction',
    },
  ],
  unconverted: [
    {
      file: 'app/(dashboard)/dashboard/maintenance/new/escalate-request-client.tsx',
      action: 'escalateExceptionAction',
      waitsFor:
        'the maintenance items: this is the submit handed to the shared request form ' +
        '(components/maintenance/maintenance-request-form.tsx), which owns the busy state and ' +
        'what a submit that got no answer says',
    },
  ],
  ownShape: [],
};
