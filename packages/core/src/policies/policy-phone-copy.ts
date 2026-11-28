/**
 * Policy sign-off: the words the PHONE's screens add around core's words
 * (policy-copy.ts and policy-page-copy.ts), for the states only a phone has:
 * no connection, an answer that never arrived on a mobile network, a session
 * that ended, and the authenticator the organization asks for first.
 *
 * Added beside the other two files so nothing there changes. The same rules
 * (policy-phone-copy.test.ts): plain words, no emojis, no exclamation marks,
 * never "book"; no claim the app cannot back (an acknowledgement records that
 * a signed-in person pressed the button, not that they read it); a state that
 * may have saved never says "nothing was saved".
 *
 * PURE: strings only, no platform imports.
 */

export const POLICY_PHONE_COPY = {
  /** The list could not be read for want of a connection. */
  offlineList: 'You are offline. Policies need a connection to load. Reconnect and try again.',
  /** One policy could not be read for want of a connection. */
  offlinePolicy: 'You are offline. This policy needs a connection to load. Reconnect and try again.',
  /** "I have read and agree" pressed with no connection: nothing was sent. */
  offlineAgree:
    'You are offline, so nothing was sent. Reconnect, then press “I have read and agree” again.',
  /**
   * The acknowledgement was sent and no answer came back (the connection
   * dropped, the request timed out): it may have been saved, so this never
   * says "nothing was saved". Check again reads the policy, which says.
   */
  answerLost:
    'The answer did not arrive, so the app cannot tell whether your acknowledgement was saved. Check again to see.',
  checkAgain: 'Check again',
  /** A 401: the session ended, or it still owes its second sign-in step. */
  sessionEnded: 'Your session has ended or needs your second sign-in step. Sign in again, then open this policy.',
  /** A 403 mfa_required on a read: the organization asks this member for an authenticator first. */
  authenticatorNeeded:
    'Your organization asks you to set up an authenticator app first. Set one up, then open this policy again.',
  /** A 429: thirty acknowledgements a minute per account. Nothing was saved by the refused one. */
  rateLimited: 'Too many tries in a short time. Nothing was saved. Wait a minute, then try again.',
  /** The server refused the request as malformed (a 400): the app sent something it should not have. */
  badRequest: 'This request could not be read by the server. Nothing was saved. Update the app, then try again.',
  /**
   * A 409 policy_retired on "I have read and agree": the policy was retired
   * while the member read it (core's refusal words for it are the admin's).
   */
  retiredWhileReading: 'This policy was retired while you were reading it, so it no longer asks for an acknowledgement.',
  /** The account signed in on the phone changed while the policy was open: nothing was sent. */
  otherAccount: 'Another account is signed in now, so nothing was sent. Open the policy again.',
  /** The list screen's link to one policy, for VoiceOver ("Opens the policy"). */
  opensPolicy: 'Opens the policy',
} as const;
