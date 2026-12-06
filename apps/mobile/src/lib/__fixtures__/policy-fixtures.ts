/**
 * Made-up policy answers for the phone's policy tests (the repository is
 * public: no real names or texts). Shaped as the web's /api/v1/policies
 * routes answer (apps/web/src/app/api/v1/policies/http.ts).
 */

export const ORG = '11111111-1111-4111-8111-111111111111';
export const POL = '22222222-2222-4222-8222-222222222222';
export const VER = '33333333-3333-4333-8333-333333333333';
export const ACK = '44444444-4444-4444-8444-444444444444';
export const USER = '55555555-5555-4555-8555-555555555555';
export const POL2 = '66666666-6666-4666-8666-666666666666';
export const HASH = 'a'.repeat(64);

export function listEntry(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    policyId: POL,
    kind: 'acceptable_use',
    status: 'published',
    title: 'Use of shared tablets',
    versionNumber: 2,
    needsAcknowledgement: true,
    publishedAt: '2026-11-20T15:00:00.000Z',
    owed: true,
    acknowledged: false,
    acknowledgedAt: null,
    acknowledgedVersionNumber: null,
    acknowledgedMethod: null,
    correctedSinceAcknowledged: false,
    lastCorrectedAt: null,
    ...over,
  };
}

export function policyAnswer(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    organizationId: ORG,
    policy: {
      policyId: POL,
      kind: 'data_handling',
      status: 'published',
      versionId: VER,
      versionNumber: 3,
      currentVersionNumber: 3,
      isCurrent: true,
      needsAcknowledgement: true,
      publishedAt: '2026-11-21T09:30:00.000Z',
      title: 'Handling order records',
      body: '# Scope\nThis applies to every member.\n\n- Lock the tablet\n- Report a lost badge',
      textHash: HASH,
      format: 'policy-text-1',
      owed: true,
      canAcknowledge: true,
      myAcknowledgementOfThisVersion: null,
      acknowledgedInCurrentRound: false,
      acknowledgedVersionNumber: null,
      acknowledgedAt: null,
      acknowledgedMethod: null,
      correctedSinceAcknowledged: false,
      lastCorrectedAt: null,
      ...over,
    },
  };
}
