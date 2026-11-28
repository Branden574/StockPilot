import { NextResponse } from 'next/server';

import { POLICY_PAGE_COPY } from '@stockpilot/core';

import { serviceErrorResponse } from '@/server/lib/service-error-response';
import type { MemberPolicyRow, PolicyTextView } from '@/server/services/policies';

/**
 * The /api/v1/policies routes' shared answers (policy sign-off, part 8; the
 * phone's read and acknowledge). Every answer is private and never stored.
 * The phone decides by status and `details.reason`, never by the message.
 */

export const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

export const POLICY_ID_INVALID = 'That policy id is not valid.';
export const POLICY_RATE_LIMITED = 'Too many requests. Wait a moment and try again.';

/**
 * A read that could not be checked (a function that is not there yet, a read
 * that failed): 503, retryable. Never an empty list.
 */
export function policiesCouldNotCheckResponse(): NextResponse {
  return NextResponse.json(
    {
      error: 'check_failed',
      message: POLICY_PAGE_COPY.couldNotCheck,
      details: { reason: 'could_not_check', retryable: true },
    },
    { status: 503, headers: { ...NO_STORE, 'Retry-After': '5' } },
  );
}

/**
 * The service's refusals and failures (403, 404, 409, 500, 503), in
 * serviceErrorResponse's shape, marked private and never stored like every
 * other answer of these routes (review 8-web S6).
 */
export function policiesErrorResponse(e: unknown, tag: string): NextResponse {
  const res = serviceErrorResponse(e, tag);
  res.headers.set('Cache-Control', NO_STORE['Cache-Control']);
  return res;
}

/** A 429 with Retry-After. */
export function policiesRateLimitedResponse(resetAt: number): NextResponse {
  return NextResponse.json(
    { error: 'rate_limited', message: POLICY_RATE_LIMITED, retryAt: resetAt },
    {
      status: 429,
      headers: { ...NO_STORE, 'Retry-After': String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))) },
    },
  );
}

/**
 * One policy of the member's list, as the phone gets it. No version id and no
 * text hash: an acknowledgement needs the hash that came WITH the words, so
 * the phone reads the policy (GET /api/v1/policies/<id>) before it can send one.
 */
export function listEntryJson(row: MemberPolicyRow) {
  return {
    policyId: row.policyId,
    kind: row.kind,
    status: row.status,
    title: row.title,
    versionNumber: row.versionNumber,
    needsAcknowledgement: row.needsAcknowledgement,
    publishedAt: row.publishedAt,
    owed: row.owed,
    acknowledged: row.acknowledged,
    acknowledgedAt: row.acknowledgedAt,
    acknowledgedVersionNumber: row.acknowledgedVersionNumber,
    acknowledgedMethod: row.acknowledgedMethod,
    correctedSinceAcknowledged: row.correctedSinceAcknowledged,
    lastCorrectedAt: row.lastCorrectedAt,
  };
}

/**
 * One version's words and the member's state. `title` and `body` are exactly
 * as the database served them: the phone renders them through core's
 * parsePolicyText only, and acknowledges with this `textHash` (which is
 * policyTextHash(title, body) of these very strings).
 */
export function textJson(view: PolicyTextView, row: MemberPolicyRow | null) {
  return {
    policyId: view.policyId,
    kind: view.kind,
    status: view.status,
    versionId: view.versionId,
    versionNumber: view.versionNumber,
    currentVersionNumber: view.currentVersionNumber,
    isCurrent: view.isCurrent,
    needsAcknowledgement: view.needsAcknowledgement,
    publishedAt: view.publishedAt,
    title: view.title,
    body: view.body,
    textHash: view.textHash,
    format: 'policy-text-1' as const,
    owed: view.owed,
    canAcknowledge: view.owed && view.isCurrent && view.status === 'published',
    myAcknowledgementOfThisVersion: view.myAcknowledgement,
    acknowledgedInCurrentRound: view.acknowledgedInCurrentRound,
    acknowledgedVersionNumber: view.acknowledgedVersionNumber,
    acknowledgedAt: row?.acknowledgedAt ?? view.myAcknowledgement?.acknowledgedAt ?? null,
    acknowledgedMethod: row?.acknowledgedMethod ?? view.myAcknowledgement?.method ?? null,
    correctedSinceAcknowledged: view.correctedSinceAcknowledged,
    lastCorrectedAt: view.lastCorrectedAt,
  };
}
