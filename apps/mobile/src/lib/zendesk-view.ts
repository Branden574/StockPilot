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
 * allow: load it in the view (any https address, or a blank page; a frame
 * inside a page already shown is https too). block: plain http, and anything
 * else that reaches this rule. react-native-webview's default originWhitelist
 * (http and https only, plus about:blank) hands every other scheme (mail and
 * phone links included) to the system itself and never asks this rule.
 */
// Where other hosts may load is decided in a later change.
export function zendeskLoadDecision(req: { url: string; isTopFrame?: boolean }): ZendeskLoadDecision {
  if (req.url === 'about:blank') return 'allow';
  let parsed: URL;
  try {
    parsed = new URL(req.url);
  } catch {
    return 'block';
  }
  return parsed.protocol === 'https:' ? 'allow' : 'block';
}
