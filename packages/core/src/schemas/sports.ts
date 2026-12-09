import { z } from 'zod';

import { normalizeTrainingSizeLabel } from '../sports/size-count-labels';
import {
  COUNTING_UNITS,
  SPORTS_ATTRIBUTE_LABELS,
  SPORTS_ATTRIBUTES,
  SPORTS_SUBCATEGORIES,
  TRACKING_MODES,
  type SportsAttribute,
} from '../sports/tracking-modes';
import { emptyToUndefined, uuidSchema } from './common';
import { maxChoices } from './request-limits';

/**
 * The ground-truth label on one Instant Size Count training photo: an apparel
 * letter, a US shoe size (halves included), or NONE for a hard negative.
 *
 * Canonicalises FIRST and validates the canonical form, so a sloppy wire value
 * ('9.0', ' xl ') is stored in the one shape the counts map buckets by instead
 * of splitting one physical size across two training classes. The accepted set
 * is the JS twin of migration 0305's CHECK — see `../sports/size-count-labels`
 * for why this is a format rule and not a lookup against `size_scale_values`.
 */
export const trainingSizeLabelSchema = z
  .string({ message: 'A training sample needs a size label.' })
  .transform((v) => normalizeTrainingSizeLabel(v))
  .refine((v): v is string => v !== null, {
    message: 'Not a size label. Use an apparel letter, a US shoe size, or NONE.',
  });

/** 1-4 digits, digits only, leading zeroes preserved. Never an integer. */
export const jerseyNumberSchema = z.preprocess(
  (v) => {
    if (typeof v !== 'string') return v;
    const t = v.trim().replace(/^#+/, '').trim();
    return t.length === 0 ? undefined : t;
  },
  z
    .string()
    .regex(/^[0-9]{1,4}$/, 'A jersey number is 1 to 4 digits, and leading zeroes are kept.')
    .nullable()
    .optional(),
);

/**
 * The size-system vocabulary. ONE list: the zod enum below and every picker
 * that offers these values derive from it (`sizeSystemEnum.options`), so a new
 * system can never be accepted by the schema while staying invisible in the UI
 * — or, worse, offered in a form and rejected on save.
 */
export const SIZE_SYSTEMS = [
  'US_MENS',
  'US_WOMENS',
  'US_YOUTH',
  'UK',
  'EU',
  'CM',
  'ALPHA',
  'CUSTOM',
] as const;
export type SizeSystem = (typeof SIZE_SYSTEMS)[number];

export const sizeSystemEnum = z.enum(SIZE_SYSTEMS);

/**
 * Display names for the size systems. Display copy only, and exhaustive by
 * type: a system added to SIZE_SYSTEMS fails typecheck here until it has a
 * name, instead of shipping a picker missing a value the schema accepts.
 * Shared by the web item form and the phone's New Item screen.
 */
export const SIZE_SYSTEM_LABELS: Record<SizeSystem, string> = {
  US_MENS: "US Men's",
  US_WOMENS: "US Women's",
  US_YOUTH: 'US Youth',
  UK: 'UK',
  EU: 'EU',
  CM: 'CM',
  ALPHA: 'Alpha (S/M/L)',
  CUSTOM: 'Custom',
};

/**
 * Narrow a free-text size system to the shared vocabulary, or to NULL.
 *
 * `po_import_lines.variant_size_system` and `inventory_items
 * .variant_size_system` are plain TEXT, and the scan extractor writes whatever
 * the document said — deliberately, because the requirements demand the source
 * value be preserved. Normalizing on READ rather than on write is what lets
 * both be true at once: the row keeps "us mens", and an unrecognized system
 * reads as MISSING, so the size-system gate fires instead of a junk value
 * riding into a permanent identity key.
 *
 * Shared (it lived in the server's po-imports-variants.ts) so the PO-import
 * review can judge "does this line have a size system" exactly as the server
 * resolver will.
 */
export function asSizeSystem(v: string | null | undefined): SizeSystem | null {
  if (v == null) return null;
  const up = v.trim().toUpperCase().replace(/[\s-]+/g, '_');
  return (SIZE_SYSTEMS as readonly string[]).includes(up) ? (up as SizeSystem) : null;
}
export const sizeSystemSchema = z.preprocess(
  emptyToUndefined,
  sizeSystemEnum.nullable().optional(),
);

export const countingUnitSchema = z.enum(COUNTING_UNITS);
export const trackingModeSchema = z.enum(TRACKING_MODES);

/**
 * Full profile for a CUSTOM Sports subcategory (Task 12). Mirrors
 * `SubcategoryTrackingProfile` in ../sports/tracking-modes.ts field-for-field —
 * every field is REQUIRED here (no `.optional()` anywhere), because a partial
 * profile would leave items under it with no rules at all (requirements: "custom
 * subcategory MUST carry a full tracking profile").
 *
 * SHARED, not server-only, on purpose: the web dialog gates its Save button on
 * `isTrackingProfileComplete()` and the server gates the write on this schema.
 * Two hand-written field lists drifted (the UI's ignored `defaultCountingUnit`
 * and the four booleans), so the UI now derives its predicate from this object
 * and the drift cannot come back.
 */
export const trackingProfileSchema = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  defaultMode: trackingModeSchema,
  allowedModes: z
    .array(trackingModeSchema)
    .min(1)
    .max(maxChoices(TRACKING_MODES), 'Too many tracking modes.'),
  supportedAttributes: z
    .array(z.enum(SPORTS_ATTRIBUTES))
    .max(maxChoices(SPORTS_ATTRIBUTES), 'Too many attributes.'),
  requiredAttributes: z
    .array(z.enum(SPORTS_ATTRIBUTES))
    .max(maxChoices(SPORTS_ATTRIBUTES), 'Too many attributes.'),
  defaultCountingUnit: countingUnitSchema,
  supportsNumbers: z.boolean(),
  supportsSizes: z.boolean(),
  supportsColors: z.boolean(),
  individualTrackingAllowed: z.boolean(),
});
export type TrackingProfileInput = z.infer<typeof trackingProfileSchema>;

/** Where on the custom-profile editor a consistency problem is shown. */
export type TrackingProfileProblemField =
  'key' | 'attributes' | 'defaultMode' | 'allowedModes' | 'flags';

export interface TrackingProfileProblem {
  field: TrackingProfileProblemField;
  /** A whole sentence in the editor's own words. The server refuses with it too. */
  message: string;
}

const SIZE_ATTRIBUTES: readonly SportsAttribute[] = ['size', 'size_system', 'width', 'fit'];
const COLOR_ATTRIBUTES: readonly SportsAttribute[] = ['color', 'colorway'];

function attributeList(attrs: readonly SportsAttribute[]): string {
  const words = attrs.map((a) => SPORTS_ATTRIBUTE_LABELS[a]);
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * Every CROSS-FIELD rule a custom profile breaks, on top of the shape above, in
 * the editor's order. Shared for the same reason the schema is:
 * `CategoriesService` refuses a write that breaks any of them, and the dialog
 * keeps Save disabled and shows each sentence beside the control it is about.
 *
 * It held two rules until B27 (required within supported; the default mode
 * allowed), so a profile could require a jersey number with Numbers off: the
 * item form showed the box and the server refused every number typed into it
 * ("This product type does not use numbers."). Each rule below is a pair of
 * settings that cannot both hold for any item:
 *
 *   - a built-in key: the built-in profile always wins for its key (core
 *     resolveSubcategoryProfile), so the custom profile would be ignored;
 *   - a required attribute that is not supported;
 *   - a required size system without a required size (a system with no size
 *     is not an answer, and the scale only fills one once a size is given);
 *   - a default mode outside the allowed modes;
 *   - Individually tagged allowed while individual tagging is off (the server
 *     refuses that override, resolveModeOverride);
 *   - Number supported while Numbers is off (the server refuses every number);
 *   - size attributes supported while Sizes is off, and colour attributes
 *     while Colors is off.
 *
 * Every built-in profile passes (core test), so the rules describe the product
 * as it ships.
 */
export function trackingProfileConsistencyProblems(
  p: TrackingProfileInput,
): TrackingProfileProblem[] {
  const problems: TrackingProfileProblem[] = [];
  const key = p.key.trim().toLowerCase();
  if ((SPORTS_SUBCATEGORIES as readonly string[]).includes(key)) {
    problems.push({
      field: 'key',
      message: `"${key}" is the key of a built-in subcategory, and its own rules always apply. Use a different key for a custom subcategory.`,
    });
  }
  const unsupported = p.requiredAttributes.filter((a) => !p.supportedAttributes.includes(a));
  if (unsupported.length > 0) {
    problems.push({
      field: 'attributes',
      message: `${attributeList(unsupported)} ${unsupported.length === 1 ? 'is' : 'are'} required but not supported. Tick ${unsupported.length === 1 ? 'it' : 'them'} under Supported attributes too, or stop requiring ${unsupported.length === 1 ? 'it' : 'them'}.`,
    });
  }
  if (p.requiredAttributes.includes('size_system') && !p.requiredAttributes.includes('size')) {
    problems.push({
      field: 'attributes',
      message:
        'Size system is required, so Size must be required too: a size system means nothing without a size.',
    });
  }
  if (!p.allowedModes.includes(p.defaultMode)) {
    problems.push({
      field: 'defaultMode',
      message: 'The default tracking mode must be one of the allowed modes.',
    });
  }
  if (p.allowedModes.includes('INDIVIDUALLY_TAGGED') && !p.individualTrackingAllowed) {
    problems.push({
      field: 'allowedModes',
      message:
        'Individually tagged is an allowed mode, but "Can be individually tagged" is off. Turn it on, or remove the mode.',
    });
  }
  if (p.supportedAttributes.includes('jersey_number') && !p.supportsNumbers) {
    problems.push({
      field: 'flags',
      message:
        'Number is a supported attribute, but Numbers is off, so every number typed would be refused. Turn Numbers on, or stop supporting Number.',
    });
  }
  const sizeAttrs = SIZE_ATTRIBUTES.filter((a) => p.supportedAttributes.includes(a));
  if (sizeAttrs.length > 0 && !p.supportsSizes) {
    problems.push({
      field: 'flags',
      message: `${attributeList(sizeAttrs)} ${sizeAttrs.length === 1 ? 'is' : 'are'} supported, but Sizes is off. Turn Sizes on, or stop supporting ${sizeAttrs.length === 1 ? 'it' : 'them'}.`,
    });
  }
  const colorAttrs = COLOR_ATTRIBUTES.filter((a) => p.supportedAttributes.includes(a));
  if (colorAttrs.length > 0 && !p.supportsColors) {
    problems.push({
      field: 'flags',
      message: `${attributeList(colorAttrs)} ${colorAttrs.length === 1 ? 'is' : 'are'} supported, but Colors is off. Turn Colors on, or stop supporting ${colorAttrs.length === 1 ? 'it' : 'them'}.`,
    });
  }
  return problems;
}

/**
 * The first consistency problem's sentence, or null when the profile is
 * consistent. Kept for the callers that refuse with one sentence (the server).
 */
export function trackingProfileConsistencyError(p: TrackingProfileInput): string | null {
  return trackingProfileConsistencyProblems(p)[0]?.message ?? null;
}

/**
 * The variant attributes an item may carry. Every one is optional.
 *
 * This is the CLIENT-ACCEPTED contract (web forms, Expo, /api/v1 bodies).
 * `variantKey` is deliberately ABSENT: it is derived, not supplied. zod strips
 * unknown keys, so a client that posts one has it dropped here rather than
 * rejected — old builds keep working and the value simply never reaches a
 * service. Use `serverVariantAttributesSchema` below on the write path.
 */
export const variantAttributesSchema = z.object({
  groupId: uuidSchema.nullable().optional(),
  variantSize: z.preprocess(emptyToUndefined, z.string().max(24).nullable().optional()),
  variantSizeOriginal: z.preprocess(emptyToUndefined, z.string().max(64).nullable().optional()),
  variantSizeSystem: sizeSystemSchema,
  variantWidth: z.preprocess(emptyToUndefined, z.string().max(16).nullable().optional()),
  variantFit: z.preprocess(emptyToUndefined, z.string().max(32).nullable().optional()),
  variantColor: z.preprocess(emptyToUndefined, z.string().max(64).nullable().optional()),
  jerseyNumber: jerseyNumberSchema,
  playerName: z.preprocess(emptyToUndefined, z.string().max(120).nullable().optional()),
});
export type VariantAttributes = z.infer<typeof variantAttributesSchema>;

/**
 * SERVER-SIDE ONLY. The same attributes PLUS the computed `variantKey`.
 *
 * `variant_key` is the identity a variant is matched and de-duplicated on, so
 * a caller that chooses its own value chooses which physical stock its item
 * merges with. It must therefore always be DERIVED, never accepted:
 *
 *   Task 8+ (ProductGroupsService, PO-import matching, mobile parity) MUST
 *   recompute it with buildVariantKey(...) from the parsed attributes
 *   immediately before persisting, and MUST NEVER trust a client-supplied
 *   value. Parse the request with `variantAttributesSchema` (which strips the
 *   field), compute the key, then validate the row with this schema.
 *
 * The 240-char bound is a sanity cap on the derived string, not a contract
 * with any client — the DB column is plain `text` (migration 0298).
 */
export const serverVariantAttributesSchema = variantAttributesSchema.extend({
  variantKey: z.preprocess(emptyToUndefined, z.string().max(240).nullable().optional()),
});
export type ServerVariantAttributes = z.infer<typeof serverVariantAttributesSchema>;

export const createProductGroupSchema = z.object({
  name: z.string().min(1).max(200).trim(),
  categoryId: uuidSchema.nullable().optional(),
  subcategoryKey: z.preprocess(emptyToUndefined, z.string().max(64).nullable().optional()),
  brand: z.preprocess(emptyToUndefined, z.string().max(120).nullable().optional()),
  manufacturer: z.preprocess(emptyToUndefined, z.string().max(120).nullable().optional()),
  model: z.preprocess(emptyToUndefined, z.string().max(120).nullable().optional()),
  styleNumber: z.preprocess(emptyToUndefined, z.string().max(64).nullable().optional()),
  colorway: z.preprocess(emptyToUndefined, z.string().max(64).nullable().optional()),
  team: z.preprocess(emptyToUndefined, z.string().max(120).nullable().optional()),
  league: z.preprocess(emptyToUndefined, z.string().max(120).nullable().optional()),
  season: z.preprocess(emptyToUndefined, z.string().max(32).nullable().optional()),
  homeAway: z.enum(['home', 'away', 'alternate']).nullable().optional(),
  color: z.preprocess(emptyToUndefined, z.string().max(64).nullable().optional()),
  sizeScaleId: uuidSchema.nullable().optional(),
  defaultCountingUnit: countingUnitSchema.default('each'),
  trackingMode: trackingModeSchema.nullable().optional(),
});
export type CreateProductGroupInput = z.infer<typeof createProductGroupSchema>;

export const updateProductGroupSchema = createProductGroupSchema.partial();
export type UpdateProductGroupInput = z.infer<typeof updateProductGroupSchema>;

/* ---- the opt-in group-linking review tool (Task 18) -------------------- */

/**
 * ONE member of an explicit link — an item id a human confirmed, plus the
 * variant attributes they confirmed for it.
 *
 * There is deliberately no "style key", "name pattern" or "match everything
 * like this" field anywhere in this schema. The write path can only ever be
 * handed item ids, so no client — web, phone or API — can ask the server to
 * apply a heuristic (owner decision 2026-07-27: NO name-heuristic backfill).
 */
export const linkFamilyMemberSchema = z.object({
  itemId: uuidSchema,
  // 24, matching inventory_items_variant_size_check (0298) and
  // variantAttributesSchema above. At 32 a 25-32 character size passed here,
  // reached the service, and tripped the DB CHECK MID-BATCH — linkFamily writes
  // row by row, so earlier members of the same link were already committed and
  // the reviewer got a 500 over a half-linked family instead of a 400 they
  // could act on.
  variantSize: z.preprocess(emptyToUndefined, z.string().max(24).nullable().optional()),
  variantSizeOriginal: z.preprocess(emptyToUndefined, z.string().max(64).nullable().optional()),
  variantSizeSystem: sizeSystemSchema,
  jerseyNumber: jerseyNumberSchema,
});
export type LinkFamilyMemberInput = z.infer<typeof linkFamilyMemberSchema>;

/** Cap on one link/unlink call — mirrors the service's own ceiling. */
export const MAX_LINK_FAMILY_MEMBERS = 200;

export const linkFamilySchema = z
  .object({
    groupId: uuidSchema.optional(),
    group: createProductGroupSchema.extend({ subcategoryKey: z.string().min(1).max(64) }).optional(),
    members: z.array(linkFamilyMemberSchema).min(1).max(MAX_LINK_FAMILY_MEMBERS),
    // REQUIRED, and it lands on every per-item audit event. A link is a
    // human's assertion about identity; an unattributed one is not reviewable.
    reason: z.string().trim().min(1, 'Say why these items are one product.').max(500),
    force: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.groupId) !== Boolean(v.group), {
    message: 'Pick an existing product group, or supply exactly one to create.',
    path: ['groupId'],
  });
export type LinkFamilyRequest = z.infer<typeof linkFamilySchema>;

export const unlinkItemsSchema = z.object({
  itemIds: z.array(uuidSchema).min(1).max(MAX_LINK_FAMILY_MEMBERS),
  reason: z.string().trim().min(1, 'Say why this grouping was wrong.').max(500),
});
export type UnlinkItemsRequest = z.infer<typeof unlinkItemsSchema>;
