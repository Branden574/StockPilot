import type { AreaSites, UnconvertedSite } from './sites';

const S = 'components/settings';

/** Why a sign-in or security screen under Settings was left as it is. */
const SECURITY = 'security path: needs the security reviewer';

/** Why a call the slice's list did not name was left as it is. */
const NOT_IN_SLICE_5 =
  'not in slice 5 (the scanner did not list it: it has no busy state of its own); a later slice';

const security = (file: string, ...actions: string[]): UnconvertedSite[] =>
  actions.map((action) => ({ file: `${S}/${file}`, action, waitsFor: SECURITY }));

const later = (file: string, ...actions: string[]): UnconvertedSite[] =>
  actions.map((action) => ({ file: `${S}/${file}`, action, waitsFor: NOT_IN_SLICE_5 }));

/**
 * Settings (components/settings): slice 5 converted the calls its list named
 * that are not on a sign-in or security screen. Not yet a whole area: the
 * security screens and the calls with no busy state of their own are listed
 * under `unconverted`, each with why it waits.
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
    // Roles and permissions: a save that got no answer may still have been
    // saved, so what the box then shows needs its own wording decision.
    ...security(
      'role-permission-matrix.tsx',
      'setRolePermissionOverrideAction',
      'setUserPermissionOverrideAction',
      'applyAuditorPresetAction',
    ),
    ...security(
      'sign-in-alert-answers.tsx',
      'confirmSignInAlertAction',
      'reportSignInAlertAction',
    ),

    // Not in the slice's list.
    ...later('dashboard-customizer.tsx', 'setDashboardLayoutAction'),
    ...later('industry-packs.tsx', 'applyIndustryPackAction'),
    ...later(
      'integrations-panel.tsx',
      'beginConnectAction',
      'disconnectAction',
      'saveAccountMappingAction',
      'replaySyncAction',
      'connectEasyPostAction',
      'disconnectEasyPostAction',
    ),
    ...later('nav-customizer.tsx', 'setNavOverridesAction'),
    ...later(
      'sage-intacct-card.tsx',
      'beginConnectAction',
      'disconnectAction',
      'saveIntacctSettingsAction',
      'importFromIntacctAction',
    ),
    ...later('terminology-editor.tsx', 'updateTerminologyAction'),
    ...later(
      'webhooks-panel.tsx',
      'testIntegrationEndpointAction',
      'setIntegrationEndpointEnabledAction',
      'deleteIntegrationEndpointAction',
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
