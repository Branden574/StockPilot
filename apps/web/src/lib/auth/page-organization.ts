import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external';

import { PAGE_ORGANIZATION_HEADER, pageOrganizationDiffers } from '@/lib/page-organization/header';
import { pageOrganizationChangedError } from '@/server/services/context';

/**
 * The server's half of the page organization check for pages and the Server
 * Actions made from them (lib/page-organization/header.ts has why; the API's
 * half is in lib/auth/api-context.ts).
 *
 * Called from the one place a page's or an action's organization is resolved
 * (lib/auth/session.ts resolveOrgContext), with the request's headers and the
 * organization it resolved from the caller's own membership:
 *
 *   - no header: nothing happens. The request is answered exactly as before;
 *   - the header names the resolved organization: nothing happens;
 *   - the header names anything else: the one refusal
 *     (pageOrganizationChangedError, server/services/context.ts), before the
 *     context is handed to anyone.
 *
 * The header is only ever compared. Nothing here, and nothing that calls
 * this, picks an organization from it.
 *
 * NOT WHILE A PAGE IS BEING DRAWN. Switching organization is itself a Server
 * Action: it is sent from a page drawn for the old organization, changes the
 * account's organization, and Next then draws the page again for the new one
 * inside the same request (revalidatePath), still under the old page's
 * header. A redirect from an action is drawn the same way, by a request that
 * is forwarded the action's headers
 * (next/dist/server/app-render/action-handler.js). Drawing a page writes
 * nothing, and the page that comes back says which organization it is for,
 * so a render is never refused. Everything else is: the action itself, a
 * Route Handler, and work that runs after the answer.
 *
 * HOW THE PHASE IS READ. Next keeps it on the request's own store, and reads
 * it there itself to decide whether cookies may be set: `phase` is 'action'
 * while a Server Action or a Route Handler runs, 'render' while a page is
 * drawn (action-handler.js sets it between the two), 'after' for after().
 * There is no public reading of it, so this imports the store. It is refused
 * unless the phase is positively 'render': if a later Next moves or renames
 * any of this, the check does not go quiet. It starts refusing the switcher's
 * own re-draw, which the switcher's lab walk and
 * page-organization.test.ts (which runs under the real store) both show.
 */
function drawingAPage(): boolean {
  const unit = workUnitAsyncStorage.getStore();
  return unit?.type === 'request' && unit.phase === 'render';
}

export function assertPageOrganization(
  requestHeaders: Pick<Headers, 'get'>,
  resolvedOrganizationId: string,
): void {
  if (
    !pageOrganizationDiffers(requestHeaders.get(PAGE_ORGANIZATION_HEADER), resolvedOrganizationId)
  ) {
    return;
  }
  if (drawingAPage()) return;
  // One fixed info line, so the refusal shows in the runtime logs beside the
  // request's own path. Nothing of the request is in it.
  console.info('[page-organization] refused a request from a page drawn for another organization');
  throw pageOrganizationChangedError();
}
