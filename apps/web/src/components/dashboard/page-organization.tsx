'use client';

import * as React from 'react';

import {
  clearPageOrganization,
  installPageOrganizationFetch,
  installPageOrganizationLinks,
  setPageOrganization,
} from '@/lib/page-organization/client';

// As soon as this module loads in the browser, before anything is mounted:
// the wrappers add nothing until an organization is set below.
installPageOrganizationFetch();
installPageOrganizationLinks();

/**
 * Mounted once, by the dashboard layout, with the organization the layout was
 * drawn for. From then on this tab's Server Action calls, its calls to the
 * app's own /api, and the links and windows it opens to /api (report files,
 * exports, print pages) name that organization (lib/page-organization/client.ts), so
 * the server can refuse one that arrives after the account switched
 * organization somewhere else (lib/page-organization/header.ts).
 *
 * WHEN IT IS SET. In an insertion effect, which React runs when the layout is
 * committed and before every layout effect and effect of that commit, the
 * pages' below included: a request a page sends as it mounts already carries
 * the organization. Not during render: a layout that is being drawn for a new
 * organization (after a switch) must not speak for the page still on screen.
 *
 * Cleared when the dashboard is left, so no other page names an organization.
 * Draws nothing.
 */
export function PageOrganization({ organizationId }: { organizationId: string }) {
  React.useInsertionEffect(() => {
    installPageOrganizationFetch();
    installPageOrganizationLinks();
    setPageOrganization(organizationId);
    return () => clearPageOrganization(organizationId);
  }, [organizationId]);
  return null;
}
