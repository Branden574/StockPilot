import type { AreaSites } from './sites';

const S = 'components/settings';

/**
 * Settings (components/settings): slice 5 converted the calls its list named
 * that are not on a sign-in or security screen, and slice 8 the calls the
 * scanner did not list (they have no busy state of their own), and slice 9
 * the Roles and permissions matrix, and slice 10 the sign-in and security
 * screens and the calls that handle a credential. Nothing is listed as
 * waiting. Not yet marked a whole area: the calls already in the shape before
 * these slices (their own items) are not all listed here.
 */
export const settings: AreaSites = {
  area: 'Settings',
  folders: [S],
  whole: false,
  converted: [
    // Slice 5: Settings.
    { file: `${S}/archive-cleanup-panel.tsx`, action: 'setAutoDeleteArchivedSettingsAction' },
    { file: `${S}/auto-archive-panel.tsx`, action: 'setAutoArchiveSettingsAction' },
    { file: `${S}/auto-reorder-panel.tsx`, action: 'setAutoReorderSettingsAction' },
    { file: `${S}/avatar-uploader.tsx`, action: 'setAvatarUrlAction' },
    { file: `${S}/create-restore-point-button.tsx`, action: 'createRestorePointAction' },
    { file: `${S}/custom-fields-editor.tsx`, action: 'updateCustomFieldAction' },
    { file: `${S}/custom-fields-editor.tsx`, action: 'createCustomFieldAction' },
    { file: `${S}/custom-fields-editor.tsx`, action: 'archiveCustomFieldAction' },
    { file: `${S}/digest-controls.tsx`, action: 'setDigestPrefsAction' },
    { file: `${S}/digest-controls.tsx`, action: 'sendDigestPreviewAction' },
    // Save routing and Confirm clear both await the panel's own callAction
    // (the action, and once more after an authenticator step-up).
    { file: `${S}/email-routing-panel.tsx`, action: 'callAction' },
    { file: `${S}/embeddings-backfill-panel.tsx`, action: 'backfillItemEmbeddingsAction' },
    { file: `${S}/module-toggles.tsx`, action: 'setModuleEnabledAction' },
    {
      file: `${S}/notification-preferences-form.tsx`,
      action: 'updateNotificationPreferencesAction',
    },
    { file: `${S}/order-statuses-editor.tsx`, action: 'setOrderStatusConfigAction' },
    { file: `${S}/org-logo-uploader.tsx`, action: 'setOrgLogoUrlAction' },
    { file: `${S}/org-name-editor.tsx`, action: 'renameOrganizationAction' },
    { file: `${S}/org-timezone-editor.tsx`, action: 'updateOrgTimezoneAction' },
    { file: `${S}/planning-params-panel.tsx`, action: 'setPlanningParamsAction' },
    { file: `${S}/po-approval-panel.tsx`, action: 'setPoApprovalSettingsAction' },
    { file: `${S}/po-terms-editor.tsx`, action: 'updateOrgPoTermsAction' },
    { file: `${S}/profile-name-editor.tsx`, action: 'updateProfileNameAction' },
    { file: `${S}/public-link-editor.tsx`, action: 'rotatePublicLinkTokenAction' },
    { file: `${S}/public-link-editor.tsx`, action: 'deletePublicLinkAction' },
    { file: `${S}/public-link-editor.tsx`, action: 'updatePublicLinkAction' },
    { file: `${S}/public-link-editor.tsx`, action: 'getPublicLinkEffectiveCountAction' },
    { file: `${S}/public-link-editor.tsx`, action: 'searchPublicLinkCandidatesAction' },
    { file: `${S}/public-link-editor.tsx`, action: 'addPublicLinkEntriesAction' },
    { file: `${S}/public-link-editor.tsx`, action: 'removePublicLinkEntriesAction' },
    { file: `${S}/public-link-editor.tsx`, action: 'setPublicLinkEntryMaxQtyAction' },
    { file: `${S}/public-links-manager.tsx`, action: 'setPublicLinkActiveAction' },
    { file: `${S}/public-links-manager.tsx`, action: 'duplicatePublicLinkAction' },
    { file: `${S}/public-links-manager.tsx`, action: 'createPublicLinkAction' },
    { file: `${S}/public-requests-global-settings.tsx`, action: 'setPublicRequestBlurbAction' },
    {
      file: `${S}/public-requests-global-settings.tsx`,
      action: 'setWarehousePublicOrderableAction',
    },
    { file: `${S}/restore-snapshot-button.tsx`, action: 'restoreFromPointAction' },
    { file: `${S}/webhooks-panel.tsx`, action: 'createIntegrationEndpointAction' },
    // The webhook row buttons (Send test, Enable or Disable, Delete) hold the
    // row's busy state until the call ends, cleared in a finally.
    { file: `${S}/webhooks-panel.tsx`, action: 'testIntegrationEndpointAction' },
    { file: `${S}/webhooks-panel.tsx`, action: 'setIntegrationEndpointEnabledAction' },
    { file: `${S}/webhooks-panel.tsx`, action: 'deleteIntegrationEndpointAction' },

    // Slice 8: the calls the scanner did not list. None has a busy state of
    // its own to clear: a React transition (or the form library) ends its own
    // pending flag.
    // Save changes; Reset to default was already in this shape (B54).
    { file: `${S}/dashboard-customizer.tsx`, action: 'setDashboardLayoutAction', busy: 'none' },
    { file: `${S}/industry-packs.tsx`, action: 'applyIndustryPackAction', busy: 'none' },
    { file: `${S}/integrations-panel.tsx`, action: 'saveAccountMappingAction', busy: 'none' },
    { file: `${S}/integrations-panel.tsx`, action: 'replaySyncAction', busy: 'none' },
    // Save changes; Reset to default was already in this shape (B54).
    { file: `${S}/nav-customizer.tsx`, action: 'setNavOverridesAction', busy: 'none' },
    { file: `${S}/sage-intacct-card.tsx`, action: 'saveIntacctSettingsAction', busy: 'none' },
    { file: `${S}/terminology-editor.tsx`, action: 'updateTerminologyAction', busy: 'none' },

    // Slice 9: Roles and permissions. A save that got no answer may still
    // have been saved, so the box is shown ticked when either its old value
    // or the chosen one was ticked, with the owner's sentence (2026-12-07).
    // After no answer the Auditor preset shows the boxes it grants ticked.
    // Each finally ends the box's (or the preset button's) busy state and
    // takes the "Saving…" toast down when no answer replaced it; the
    // sentence has a toast of its own.
    { file: `${S}/role-permission-matrix.tsx`, action: 'setRolePermissionOverrideAction' },
    { file: `${S}/role-permission-matrix.tsx`, action: 'setUserPermissionOverrideAction' },
    { file: `${S}/role-permission-matrix.tsx`, action: 'applyAuditorPresetAction' },

    // Slice 10: the sign-in and security screens, and the calls that handle
    // a stored credential. After no answer the page does not know what the
    // server holds, so every one of these that grants, creates, revokes,
    // removes, turns on or turns off says "We couldn't confirm that ..." and
    // where to look, and leaves on screen what the server last confirmed.
    // A device's name: the member's own label, safe to save again.
    { file: `${S}/active-sessions.tsx`, action: 'renameSessionAction' },
    // The new key's value was in the answer: the sentence stays on the panel.
    { file: `${S}/api-keys-panel.tsx`, action: 'createApiKeyAction' },
    // The Revoke button has no busy state.
    { file: `${S}/api-keys-panel.tsx`, action: 'revokeApiKeyAction', busy: 'none' },
    // The form library ends its own submitting state.
    { file: `${S}/change-password-form.tsx`, action: 'changePasswordAction', busy: 'none' },
    // Deleting the account takes an emailed code or the password. Both say
    // their sentence inside the dialog, which stays open.
    { file: `${S}/delete-account-button.tsx`, action: 'requestAccountDeletionCodeAction' },
    { file: `${S}/delete-account-button.tsx`, action: 'deleteOwnAccountAction' },
    { file: `${S}/email-settings-card.tsx`, action: 'cancelEmailChangeAction' },
    // Resend and the request itself (resendEmailChangeAction,
    // requestEmailChangeAction) are sent through the card's withStepUp, which
    // has no catch of its own: both callers await it inside the try and
    // catch. Resend clears its busy state in a finally; the request is a
    // form, and the form library ends its own submitting state.
    { file: `${S}/email-settings-card.tsx`, action: 'withStepUp', busy: 'none' },
    { file: `${S}/mfa-enrollment.tsx`, action: 'enrollFactorAction' },
    { file: `${S}/mfa-enrollment.tsx`, action: 'verifyEnrollmentAction' },
    // The sentence shows inside the question, then stays on the card.
    { file: `${S}/mfa-enrollment.tsx`, action: 'unenrollFactorAction' },
    { file: `${S}/mfa-policy-editor.tsx`, action: 'setOrgMfaPolicyAction' },
    // The new codes were in the answer: the sentence stays on the card.
    { file: `${S}/mfa-recovery-codes.tsx`, action: 'generateMfaRecoveryCodesAction' },
    { file: `${S}/passkeys-panel.tsx`, action: 'finishPasskeySetupAction' },
    // Remove says its sentence inside the open question and on the panel.
    { file: `${S}/passkeys-panel.tsx`, action: 'removePasskeyAction' },
    // A recovery code from the Security page: it may be spent already.
    { file: `${S}/passkeys-panel.tsx`, action: 'consumeMfaRecoveryCodeAction' },
    // The passkey proof before adding one: it only asks for the question the
    // device answers, so it says to try again. proofNext's finally ends the
    // busy state.
    { file: `${S}/passkeys-panel.tsx`, action: 'startConfirmAddAction', busy: 'none' },
    { file: `${S}/passkeys-panel.tsx`, action: 'finishAddPasskeyAction' },
    // The first passkey's recovery codes, in a try of their own inside the
    // Add's try, whose finally ends the busy state.
    { file: `${S}/passkeys-panel.tsx`, action: 'generateMfaRecoveryCodesAction', busy: 'none' },
    { file: `${S}/sign-in-alert-answers.tsx`, action: 'confirmSignInAlertAction' },
    // The finally ends the busy state unless the browser is already leaving
    // for the password reset after an answered report.
    { file: `${S}/sign-in-alert-answers.tsx`, action: 'reportSignInAlertAction' },
    // QuickBooks, EasyPost and Sage Intacct: Connect, Disconnect and the
    // Sage Intacct import each run in a React transition, which ends its own
    // pending flag.
    { file: `${S}/integrations-panel.tsx`, action: 'beginConnectAction', busy: 'none' },
    { file: `${S}/integrations-panel.tsx`, action: 'disconnectAction', busy: 'none' },
    { file: `${S}/integrations-panel.tsx`, action: 'connectEasyPostAction', busy: 'none' },
    { file: `${S}/integrations-panel.tsx`, action: 'disconnectEasyPostAction', busy: 'none' },
    { file: `${S}/sage-intacct-card.tsx`, action: 'beginConnectAction', busy: 'none' },
    { file: `${S}/sage-intacct-card.tsx`, action: 'disconnectAction', busy: 'none' },
    { file: `${S}/sage-intacct-card.tsx`, action: 'importFromIntacctAction', busy: 'none' },

    // In the shape before this slice (their own PRs), listed so it stays.
    { file: `${S}/restore-button.tsx`, action: 'restoreDeletedAction' },
    // The check that runs when a restore row opens: its state is a value
    // ('checking', then 'done' or 'failed'), set in the try and in the catch.
    {
      file: `${S}/restore-snapshot-button.tsx`,
      action: 'restorePointSkuChangesAction',
      busy: 'none',
    },
    // Each chunk of the import; the wizard's step is set after the loop.
    { file: `${S}/sage50-import-wizard.tsx`, action: 'importSage50Action', busy: 'none' },
  ],
  unconverted: [],
  ownShape: [
    {
      file: `${S}/email-routing-panel.tsx`,
      action: 'setOrgEmailRoutingAction',
      how: "awaited inside the panel's callAction, which has no catch of its own: both of its callers (Save routing, Confirm clear) await callAction inside the converted try, catch and finally",
    },
  ],
};
