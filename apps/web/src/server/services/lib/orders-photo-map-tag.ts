/**
 * The cache tag of one organization's Place an Order photo maps (the web's
 * Orders > New map and the phone's map, whole entries and pieces). Both maps
 * carry it next to their old global tag, so a photo write can expire ONE
 * organization's maps (orders-photo-map-expiry.ts) without marking another
 * organization's as stale.
 */
export function ordersPhotoMapTag(organizationId: string): string {
  return `orders-photo-map:${organizationId}`;
}
