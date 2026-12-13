/**
 * What the Integrations page says when an accounting sign-in sends the person
 * back to it (QuickBooks and Sage Intacct callbacks:
 * /dashboard/settings/integrations?error=<code>&provider=<provider>, or
 * ?connected=<provider>).
 *
 * Every outcome is decided here, in one table per provider: a notice, or
 * `null` for nothing on purpose. A value that is not in a table shows nothing,
 * and the page never prints a URL value: the words are fixed, so a crafted
 * link cannot put its own sentence on the page. The sentences never tell the
 * reader to ask whoever sent them a link.
 * connect-notices.guard.test.ts reads the two callbacks for every code they
 * send and fails until each is decided here (and on an entry nothing sends).
 *
 * Plain and dependency-free (no 'use client', no server-only): a server page
 * and its tests import it.
 */

export type ConnectProvider = 'quickbooks' | 'sage_intacct';

/** Every error code the accounting callbacks put on the redirect. */
export type ConnectErrorCode =
  | 'access_denied'
  | 'invalid_request'
  | 'invalid_state'
  | 'expired_state'
  | 'module_disabled'
  | 'forbidden'
  | 'internal_error'
  | 'connect_failed';

export type ConnectNoticeTone = 'success' | 'danger';

export interface ConnectNotice {
  readonly tone: ConnectNoticeTone;
  readonly text: string;
  /** The access-could-not-be-confirmed line also points to Settings > Security. */
  readonly pointsToSecurity?: true;
}

export const CONNECT_PROVIDER_NAMES: Readonly<Record<ConnectProvider, string>> = {
  quickbooks: 'QuickBooks',
  sage_intacct: 'Sage Intacct',
};

const CARD_NAMES: Readonly<Record<ConnectProvider, string>> = {
  quickbooks: 'the QuickBooks card',
  sage_intacct: 'the Sage Intacct card',
};

function errorNotices(provider: ConnectProvider): Readonly<Record<ConnectErrorCode, ConnectNotice>> {
  const name = CONNECT_PROVIDER_NAMES[provider];
  const card = CARD_NAMES[provider];
  const danger = (text: string, extra?: { pointsToSecurity: true }): ConnectNotice => ({
    tone: 'danger',
    text,
    ...extra,
  });
  return {
    access_denied: danger(
      `${name} was not connected: the ${name} sign-in was cancelled or did not allow access. You can start again from ${card}.`,
    ),
    invalid_request: danger(
      `${name} was not connected: the ${name} sign-in came back incomplete. Start again from ${card}.`,
    ),
    invalid_state: danger(
      `${name} was not connected: this sign-in does not match a connection you started in this browser, or it was already used. Start again from ${card}.`,
    ),
    expired_state: danger(
      `${name} was not connected: more than 30 minutes passed after the connection was started. Start again from ${card}.`,
    ),
    module_disabled: danger(
      `${name} was not connected because Integrations is switched off for your organization.`,
    ),
    // The line the page has always shown for this code, kept word for word.
    forbidden: danger(
      'The connection was not finished because your access could not be confirmed.',
      { pointsToSecurity: true },
    ),
    internal_error: danger(
      `${name} was not connected because something went wrong on our side. Try again in a moment.`,
    ),
    connect_failed: danger(
      `${name} did not finish connecting. Start again from ${card}.`,
    ),
  };
}

const ERROR_NOTICES: Readonly<Record<ConnectProvider, Readonly<Record<ConnectErrorCode, ConnectNotice>>>> = {
  quickbooks: errorNotices('quickbooks'),
  sage_intacct: errorNotices('sage_intacct'),
};

const CONNECTED_NOTICES: Readonly<Record<ConnectProvider, ConnectNotice>> = {
  quickbooks: { tone: 'success', text: 'QuickBooks is connected.' },
  sage_intacct: { tone: 'success', text: 'Sage Intacct is connected.' },
};

/** Every error code decided here, for the guard. */
export const CONNECT_ERROR_CODES = Object.keys(ERROR_NOTICES.quickbooks) as ConnectErrorCode[];
export const CONNECT_PROVIDERS = Object.keys(CONNECT_PROVIDER_NAMES) as ConnectProvider[];

function isProvider(value: unknown): value is ConnectProvider {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CONNECT_PROVIDER_NAMES, value);
}

function isErrorCode(value: unknown): value is ConnectErrorCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ERROR_NOTICES.quickbooks, value);
}

/**
 * The notice for the page's query, or null. A parameter given twice shows
 * nothing. An error with no provider is read as QuickBooks, the provider that
 * has always sent `?error=` alone; an unknown provider shows nothing.
 */
export function connectNotice(query: {
  error?: string | string[];
  provider?: string | string[];
  connected?: string | string[];
}): ConnectNotice | null {
  const { error, provider, connected } = query;
  if (connected !== undefined) {
    return isProvider(connected) ? CONNECTED_NOTICES[connected] : null;
  }
  if (!isErrorCode(error)) return null;
  if (provider === undefined) return ERROR_NOTICES.quickbooks[error];
  return isProvider(provider) ? ERROR_NOTICES[provider][error] : null;
}
