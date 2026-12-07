import { MAINTENANCE_MAX_PHOTOS } from '@stockpilot/core';

import { isValidStoragePath, maintenanceAttachmentPathShape } from './storage-path';

/**
 * Photo paths are checked against the request's own folder before a stored
 * path is handed to storage (signed, served or deleted).
 *
 * An upload records exactly two names for a photo, both built on the server:
 *   the photo      {org}/{request}/{uuid}.{jpg|jpeg|png|webp}
 *   its thumbnail  {org}/{request}/{uuid}-thumb.webp
 * Every reader of a maintenance photo row goes through maintenancePhotoFolder
 * so they agree on which rows are photos of a request
 * (maintenance-photo-paths.guard.test.ts).
 */

/**
 * The most photo rows one read of a request takes. A request holds at most
 * MAINTENANCE_MAX_PHOTOS of each of its two kinds; four times that leaves
 * room, and keeps one signing call far below its limit of paths.
 */
export const MAINTENANCE_PHOTO_ROWS_MAX = MAINTENANCE_MAX_PHOTOS * 2 * 4;

/** The thumbnail's name beside its photo. Only for a path that is a photo's. */
export function maintenanceThumbPath(photoPath: string): string {
  return photoPath.replace(/\.(jpg|jpeg|png|webp)$/, '-thumb.webp');
}

export interface MaintenancePhotoFolder {
  /** The stored path when it is a photo in this request's folder, else null. */
  photo(storedPath: unknown): string | null;
  /** The stored thumbnail path when it is that photo's own, else null. */
  thumb(storedThumbPath: unknown, photoPath: string): string | null;
}

/**
 * The folder of one request. Both ids are lowercased first: the database
 * stores and prints ids in lowercase, and an id typed in uppercase names the
 * same request.
 */
export function maintenancePhotoFolder(
  organizationId: string,
  requestId: string,
): MaintenancePhotoFolder {
  const shape = maintenanceAttachmentPathShape(organizationId.toLowerCase(), requestId.toLowerCase());
  return {
    photo: (storedPath) =>
      typeof storedPath === 'string' && isValidStoragePath(storedPath, shape) ? storedPath : null,
    thumb: (storedThumbPath, photoPath) =>
      typeof storedThumbPath === 'string' && storedThumbPath === maintenanceThumbPath(photoPath)
        ? storedThumbPath
        : null,
  };
}
