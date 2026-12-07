'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { err, ok, POLICY_CHANGES, type ActionResult, type PolicyChange } from '@stockpilot/core';

import { POLICY_ADMIN_PATH, POLICY_MEMBER_PATH, policyAdminPath, policyMemberPath } from '@/lib/policies/policy-links';
import { policyRecordCsv, policyRecordFilename } from '@/lib/policies/policy-record-csv';
import { actionErrorResult } from '@/server/lib/action-error-result';
import { withContext } from '@/server/services/context';
import {
  PolicyAdminService,
  PolicyMemberService,
  type PolicyAcknowledgeResult,
  type PolicyPublishResult,
  type PolicyRemindResult,
  type PolicySaveResult,
} from '@/server/services/policies';

/**
 * Policy sign-off (part 8 of the security tools): the member's "I have read
 * and agree" on /dashboard/policies/<id>, and the owner's and admin's writes on
 * /dashboard/settings/policies. Every rule is the service's
 * (server/services/policies.ts): the authenticator step, the role, the support
 * seat, the policy read in the active organization, then the database's own
 * function, whose refusals come back with core's words and a reason the page
 * acts on (aal2_required opens the step-up prompt).
 *
 * POSTED TEXT is only checked to be a string here: the service hands it to
 * core's prepare functions before anything else touches it (raw size and runs
 * of marks first, without normalising). The request's own body limit applies
 * before that.
 */

const uuid = z.string().uuid();
const hash = z.string().regex(/^[0-9a-f]{64}$/);

const acknowledgeSchema = z.object({ policyId: uuid, versionId: uuid, textHash: hash }).strict();
const saveSchema = z
  .object({ policyId: uuid.nullable(), kind: z.string(), title: z.string(), body: z.string() })
  .strict();
const policySchema = z.object({ policyId: uuid }).strict();
const publishSchema = z
  .object({ policyId: uuid, change: z.enum(POLICY_CHANGES), textHash: hash })
  .strict();

const INVALID = 'This could not be read. Reload the page and try again.';

function refreshMember(policyId: string): void {
  revalidatePath(POLICY_MEMBER_PATH);
  revalidatePath(policyMemberPath(policyId));
}

function refreshAdmin(policyId: string | null): void {
  revalidatePath(POLICY_ADMIN_PATH);
  if (policyId) revalidatePath(policyAdminPath(policyId));
  revalidatePath(POLICY_MEMBER_PATH);
}

/** "I have read and agree", on the website. A repeat answers the first acknowledgement. */
export async function acknowledgePolicyAction(input: {
  policyId: string;
  versionId: string;
  textHash: string;
}): Promise<ActionResult<PolicyAcknowledgeResult>> {
  const parsed = acknowledgeSchema.safeParse(input);
  if (!parsed.success) return err('validation_error', INVALID);
  try {
    const ctx = await withContext();
    const answer = await new PolicyMemberService(ctx).acknowledge({ ...parsed.data, method: 'web' });
    refreshMember(parsed.data.policyId);
    return ok(answer);
  } catch (e) {
    return actionErrorResult(e, 'actions.policies.acknowledge');
  }
}

/** Saves a draft (a new policy when policyId is null). */
export async function savePolicyDraftAction(input: {
  policyId: string | null;
  kind: string;
  title: string;
  body: string;
}): Promise<ActionResult<PolicySaveResult>> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return err('validation_error', INVALID);
  try {
    const ctx = await withContext();
    const answer = await new PolicyAdminService(ctx).saveDraft(parsed.data);
    refreshAdmin(answer.policyId);
    return ok(answer);
  } catch (e) {
    return actionErrorResult(e, 'actions.policies.save_draft');
  }
}

/** Discards the draft; a policy never published goes with it. */
export async function discardPolicyDraftAction(input: {
  policyId: string;
}): Promise<ActionResult<{ discarded: 'policy' | 'draft' | 'nothing' }>> {
  const parsed = policySchema.safeParse(input);
  if (!parsed.success) return err('validation_error', INVALID);
  try {
    const ctx = await withContext();
    const discarded = await new PolicyAdminService(ctx).discardDraft(parsed.data.policyId);
    refreshAdmin(parsed.data.policyId);
    return ok({ discarded });
  } catch (e) {
    return actionErrorResult(e, 'actions.policies.discard_draft');
  }
}

/** Publishes the reviewed draft as a new version (asks everyone) or a correction (asks nobody). */
export async function publishPolicyAction(input: {
  policyId: string;
  change: PolicyChange;
  textHash: string;
}): Promise<ActionResult<PolicyPublishResult>> {
  const parsed = publishSchema.safeParse(input);
  if (!parsed.success) return err('validation_error', INVALID);
  try {
    const ctx = await withContext();
    const answer = await new PolicyAdminService(ctx).publish(parsed.data);
    refreshAdmin(parsed.data.policyId);
    return ok(answer);
  } catch (e) {
    return actionErrorResult(e, 'actions.policies.publish');
  }
}

/** Retires a published policy for good. */
export async function retirePolicyAction(input: {
  policyId: string;
}): Promise<ActionResult<{ retiredAt: string | null; already: boolean }>> {
  const parsed = policySchema.safeParse(input);
  if (!parsed.success) return err('validation_error', INVALID);
  try {
    const ctx = await withContext();
    const answer = await new PolicyAdminService(ctx).retire(parsed.data.policyId);
    refreshAdmin(parsed.data.policyId);
    return ok(answer);
  } catch (e) {
    return actionErrorResult(e, 'actions.policies.retire');
  }
}

/** Remind now: once a day per policy. */
export async function remindPolicyNowAction(input: {
  policyId: string;
}): Promise<ActionResult<PolicyRemindResult>> {
  const parsed = policySchema.safeParse(input);
  if (!parsed.success) return err('validation_error', INVALID);
  try {
    const ctx = await withContext();
    const answer = await new PolicyAdminService(ctx).remindNow(parsed.data.policyId);
    refreshAdmin(parsed.data.policyId);
    return ok(answer);
  } catch (e) {
    return actionErrorResult(e, 'actions.policies.remind_now');
  }
}

/** The record of every acknowledgement as a CSV file (formula-guarded cells). */
export async function policyRecordCsvAction(input: {
  policyId: string;
}): Promise<ActionResult<{ filename: string; csv: string }>> {
  const parsed = policySchema.safeParse(input);
  if (!parsed.success) return err('validation_error', INVALID);
  try {
    const ctx = await withContext();
    const { draft, rows } = await new PolicyAdminService(ctx).record(parsed.data.policyId);
    return ok({ filename: policyRecordFilename(draft.title), csv: policyRecordCsv(draft.title, rows) });
  } catch (e) {
    return actionErrorResult(e, 'actions.policies.record_csv');
  }
}
