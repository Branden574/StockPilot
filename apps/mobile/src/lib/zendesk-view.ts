/**
 * Which help-desk account the in-app support view may show, and where a load
 * inside it may go.
 *
 * The view shows the workspace's OWN connected account, as the server reports
 * it (GET /api/v1/zendesk/connection, the read the connection screen makes),
 * never a name carried by the link that opened the screen. A top-level load of
 * any other address is opened in the system browser instead, so the signed-in
 * app never starts on another account's page. Once the view is on its own
 * account, a top-level https load of any host stays inside the view (the
 * account's sign-in may go through an identity provider and must finish in
 * the view); plain http and unknown schemes do not load.
 */

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export interface ZendeskConnectionRead {
  connection?: { status?: string | null; subdomain?: string | null } | null;
}

/** The connected account's name, or null when none is connected and active. */
export function connectedSubdomain(res: ZendeskConnectionRead | null | undefined): string | null {
  const connection = res?.connection;
  if (!connection || connection.status !== 'active') return null;
  const sub = connection.subdomain?.trim() ?? '';
  return LABEL.test(sub) ? sub : null;
}

export function zendeskAgentUri(subdomain: string | null): string | null {
  return subdomain && LABEL.test(subdomain) ? `https://${subdomain}.zendesk.com/agent` : null;
}

export type ZendeskLoadDecision = 'allow' | 'block';

/**
 * allow: load it in the view (any https address, a blank page, a mail or phone
 * link, which the view was handed before this rule existed, or a frame inside
 * a page already shown). block: plain http, and any other scheme.
 */
export function zendeskLoadDecision(req: { url: string; isTopFrame?: boolean }): ZendeskLoadDecision {
  if (req.url === 'about:blank') return 'allow';
  let parsed: URL;
  try {
    parsed = new URL(req.url);
  } catch {
    return 'block';
  }
  if (parsed.protocol === 'https:' || parsed.protocol === 'mailto:' || parsed.protocol === 'tel:') {
    return 'allow';
  }
  return 'block';
}
