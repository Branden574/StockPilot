import type { AreaSites, UnconvertedSite } from './sites';

const S = 'components/settings';

/** Why a sign-in or security screen under Settings was left as it is. */
const SECURITY = 'security path: needs the security reviewer';

const security = (file: string, ...actions: string[]): UnconvertedSite[] =>
  actions.map((action) => ({ file: `${S}/${file}`, action, waitsFor: SECURITY }));

/**
 * Settings (components/settings): slice 5 converted the calls its list named
 * that are not on a sign-in or security screen, and slice 8 the calls the
 * scanner did not list (they have no busy state of their own), and slice 9
 * the Roles and permissions matrix. Not yet a
 * whole area: the security screens and the calls that handle a credential
 * are listed under `unconverted`, each with why it waits.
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
  unconverted: [
    // Sign-in and security screens: left exactly as they are.
    ...security('active-sessions.tsx', 'renameSessionAction'),
    ...security('api-keys-panel.tsx', 'createApiKeyAction', 'revokeApiKeyAction'),
    ...security('change-password-form.tsx', 'changePasswordAction'),
    // Deleting the account takes an emailed code or the password.
    ...security(
      'delete-account-button.tsx',
      'requestAccountDeletionCodeAction',
      'deleteOwnAccountAction',
    ),
    // Changing the sign-in email, behind an authenticator step-up. Resend
    // and the request itself (resendEmailChangeAction, requestEmailChangeAction)
    // are sent through the card's withStepUp and wait with this one.
    ...security('email-settings-card.tsx', 'cancelEmailChangeAction'),
    ...security(
      'mfa-enrollment.tsx',
      'enrollFactorAction',
      'verifyEnrollmentAction',
      'unenrollFactorAction',
    ),
    ...security('mfa-policy-editor.tsx', 'setOrgMfaPolicyAction'),
    ...security('mfa-recovery-codes.tsx', 'generateMfaRecoveryCodesAction'),
    // The passkey proof before adding one (proofNext) is among these.
    ...security(
      'passkeys-panel.tsx',
      'finishPasskeySetupAction',
      'startConfirmAddAction',
      'finishAddPasskeyAction',
      'generateMfaRecoveryCodesAction',
    ),
    ...security('sign-in-alert-answers.tsx', 'confirmSignInAlertAction', 'reportSignInAlertAction'),

    // Calls that handle a stored credential: left exactly as they are.
    // QuickBooks: Connect starts the OAuth hand-off (it stores the state the
    // callback checks); Disconnect destroys the stored token. EasyPost:
    // Connect takes the API key and the webhook signing secret; Disconnect
    // destroys the stored key.
    ...security(
      'integrations-panel.tsx',
      'beginConnectAction',
      'disconnectAction',
      'connectEasyPostAction',
      'disconnectEasyPostAction',
    ),
    // Sage Intacct: Connect and Disconnect as above; the import reads with
    // the stored token and, near its expiry, rotates and stores a new pair.
    ...security(
      'sage-intacct-card.tsx',
      'beginConnectAction',
      'disconnectAction',
      'importFromIntacctAction',
    ),
  ],
  ownShape: [
    {
      file: `${S}/email-routing-panel.tsx`,
      action: 'setOrgEmailRoutingAction',
      how: "awaited inside the panel's callAction, which has no catch of its own: both of its callers (Save routing, Confirm clear) await callAction inside the converted try, catch and finally",
    },
  ],
};
