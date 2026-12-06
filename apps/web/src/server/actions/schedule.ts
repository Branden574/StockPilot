'use server';

import { revalidatePath } from 'next/cache';

import { rethrowControlFlow } from '@/lib/control-flow';
import { ScheduleService } from '@/server/services/schedule';
import { actionErrorResult } from '@/server/lib/action-error-result';

import {
  createScheduleEventSchema,
  updateScheduleEventSchema,
  err,
  ok,
  type ActionResult,
  type CreateScheduleEventInput,
  type UpdateScheduleEventInput,
} from '@stockpilot/core';

function toResult<T>(error: unknown): ActionResult<T> {
  rethrowControlFlow(error);
  return actionErrorResult(error, 'actions.schedule');
}

export async function createScheduleEventAction(
  input: CreateScheduleEventInput,
): Promise<ActionResult<{ id: string }>> {
  const parsed = createScheduleEventSchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  }
  try {
    const svc = await ScheduleService.forCurrentUser();
    const ev = await svc.create(parsed.data);
    revalidatePath('/dashboard/schedule');
    return ok({ id: ev.id });
  } catch (e) {
    return toResult(e);
  }
}

/**
 * `notice` is one sentence to show beside the success message when the save
 * went through but did not do everything the person may expect (a completion
 * whose kit was not handed out because Bundles is turned off), else null.
 */
export async function updateScheduleEventAction(
  id: string,
  input: UpdateScheduleEventInput,
): Promise<ActionResult<{ id: string; notice: string | null }>> {
  const parsed = updateScheduleEventSchema.safeParse(input);
  if (!parsed.success) {
    return err('validation_error', parsed.error.issues[0]?.message ?? 'Invalid input');
  }
  try {
    const svc = await ScheduleService.forCurrentUser();
    const saved = await svc.update(id, parsed.data);
    revalidatePath('/dashboard/schedule');
    revalidatePath(`/dashboard/schedule/${id}`);
    return ok({ id, notice: saved.notice });
  } catch (e) {
    return toResult(e);
  }
}

export async function deleteScheduleEventAction(
  id: string,
): Promise<ActionResult<void>> {
  try {
    const svc = await ScheduleService.forCurrentUser();
    await svc.delete(id);
    revalidatePath('/dashboard/schedule');
    return ok(undefined);
  } catch (e) {
    return toResult(e);
  }
}
