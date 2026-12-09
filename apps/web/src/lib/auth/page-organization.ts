// ═══ WHEN NEXT IS UPGRADED: CHECK THIS IMPORT AND THE CLIENT'S HALF ═══
//
// The repository keeps no upgrade checklist, so the line lives here, at the
// one import of a Next internal outside the tests. After any Next upgrade,
// on a PRODUCTION build (`next build` and `next start`, not `next dev`):
//
//   1. Re-read `executeActionAndPrepareForRender` in
//      next/dist/server/app-render/action-handler.js: the request store's
//      `phase` must still be 'action' while a Server Action runs and 'render'
//      while its page is drawn again (drawingAPage below reads it).
//   2. Re-read `fetchServerAction` in next/dist/client/components/
//      router-reducer/reducers/server-action-reducer.js: an action must still
//      leave through the global `fetch` with the `next-action` header
//      (lib/page-organization/client.ts keys on both; client.test.ts holds
//      the header's name to Next's own constant).
//   3. In the built app, as an owner of two organizations A and B, on a tab
//      drawn for A: switch to B, copy that request from the browser's Network
//      panel as a fetch call, switch back to A, and run the copied call in
//      the console (it then leaves WITH the page's header for A). It must
//      answer with page data and the server log must show NO
//      "[page-organization] refused" line (PAGE_ORGANIZATION_REFUSED_LOG:
//      the one line every refusal writes, an action's here and an /api
//      call's or a download's in lib/auth/api-context.ts with its method and
//      path). A refusal there means the built app no longer shares Next's
//      request store with this module.
//   4. With a platform admin: act as an organization, then leave from the
//      banner. It must return to the console with no error page.
//
// A test that runs a real action and its re-draw through Next would replace
// steps 3 and 4.
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external';

import {
  PAGE_ORGANIZATION_HEADER,
  PAGE_ORGANIZATION_REFUSED_LOG,
  pageOrganizationDiffers,
} from '@/lib/page-organization/header';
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
  console.info(PAGE_ORGANIZATION_REFUSED_LOG);
  throw pageOrganizationChangedError();
}
