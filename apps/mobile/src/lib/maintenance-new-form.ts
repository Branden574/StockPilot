import {
  buildMaintenanceRequestWebFormSchema,
  MAINTENANCE_MAX_PHOTOS,
  type MaintenanceRequestFormValues,
} from '@stockpilot/core';

import { checkPhotoCap } from './photo-cap';

/**
 * The New maintenance request screen's rule and photo queue, kept out of the
 * screen so they can be tested without the native modules.
 *
 * FORM_VERSION: the marker the create sends once the screen asks for the
 * site, category, building, room, department and contact phone. The server
 * applies the same required-fields rule to a request that carries it, and
 * keeps the old rule for a build that does not (api/v1/maintenance-requests).
 */
export const MAINTENANCE_FORM_VERSION = 2;

export type NewRequestCheck =
  | { ok: true; data: MaintenanceRequestFormValues }
  | { ok: false; message: string };

/**
 * The web form's rule (core), not a copy of it. Site is required only when
 * the organization has a site to choose.
 */
export function checkNewMaintenanceRequest(values: unknown, hasSites: boolean): NewRequestCheck {
  const parsed = buildMaintenanceRequestWebFormSchema({ requireSite: hasSites }).safeParse(values);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form and try again.' };
  }
  return { ok: true, data: parsed.data };
}

/** A field's label with the required mark; the words stay as they were. */
export function requiredLabel(label: string, required: boolean): string {
  return required ? `${label} *` : label;
}

export interface QueuedPhoto {
  key: string;
  uri: string;
  fileName?: string;
}

/** Photos chosen before the request is saved (uploaded once it is). */
export function addQueuedPhotos(
  queue: QueuedPhoto[],
  incoming: { uri: string; fileName?: string }[],
  makeKey: () => string,
): { ok: true; queue: QueuedPhoto[] } | { ok: false; message: string } {
  if (incoming.length === 0) return { ok: true, queue };
  const cap = checkPhotoCap({ existing: queue.length, pending: 0, incoming: incoming.length, max: MAINTENANCE_MAX_PHOTOS });
  if (!cap.ok) return cap;
  return {
    ok: true,
    queue: [...queue, ...incoming.map((a) => ({ key: makeKey(), uri: a.uri, fileName: a.fileName }))],
  };
}

export function removeQueuedPhoto(queue: QueuedPhoto[], key: string): QueuedPhoto[] {
  return queue.filter((p) => p.key !== key);
}

/** A failed photo is named; the request itself is already saved. */
export function photoFailureMessage(fileName: string | undefined, reason: string): string {
  const name = fileName?.trim() || 'A photo';
  return `${name} did not upload (the request is saved): ${reason}`;
}
