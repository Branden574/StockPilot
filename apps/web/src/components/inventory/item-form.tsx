'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ImagePlus, Loader2, ScanLine, Upload, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { Controller, useForm, type FieldErrors, type Resolver } from 'react-hook-form';
import { toast } from 'sonner';

import { AddSizedVariantsButton } from '@/components/inventory/add-sized-variants-button';
import { CustomFieldsInputs } from '@/components/inventory/custom-fields-inputs';
import { GroupingPreview } from '@/components/inventory/grouping-preview';
import type { ItemFormCategory } from '@/components/inventory/item-form-category';
import {
  isOpeningStockSaved,
  openingStockSavedHref,
  openingStockSavedId,
  openingStockSavedIds,
} from '@/components/inventory/opening-stock-saved';
import { touchTargetClass } from '@/components/patterns/touch-target';
import { BatchProgress, uploadWithProgress } from '@/lib/upload-with-progress';
import {
  EMPTY_SPORTS_GROUP_FIELDS,
  GROUP_LEVEL_COLOR_SUBCATEGORIES,
  SportsFields,
  sportsFieldShown,
  type SportsGroupFieldValues,
} from '@/components/inventory/sports-fields';
// Dynamic import + conditional render: IsbnScanner pulls in the
// Dialog tree and BarcodeDetector usage; only ships in the bundle
// when the user actually opens the scanner. ssr:false because the
// scanner relies on browser APIs.
const IsbnScanner = dynamic(
  () =>
    import('@/components/inventory/isbn-scanner').then((m) => ({
      default: m.IsbnScanner,
    })),
  { ssr: false },
);
import { GroupSelectedDialog } from '@/components/inventory/display-group-dialogs';
import {
  newRackConfirmContent,
  newRackQuestion,
  rackFieldsFromLabel,
} from '@/components/inventory/new-rack-question';
import {
  handPhotoResultsTo,
  photoResultsToast,
  type PhotoResult,
} from '@/components/inventory/photo-results';
import { PlacementConfirmDialog } from '@/components/inventory/placement-confirm-dialog';
import { StockAdjustDialog } from '@/components/inventory/stock-adjust-dialog';
import { composeBookCustomFields } from '@/components/inventory/book-custom-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { BlankZeroNumberInput } from '@/components/ui/blank-zero-number-input';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { tagColor } from '@/components/tags/tag-color';
import { capture } from '@/lib/analytics';
import { CRATE_COLORS, GRADES } from '@/lib/book-storage';
import { compressImageVariants } from '@/lib/image-variants';
import { VARIANT_MIME } from '@/lib/image-variants.config';
import { isControlFlow } from '@/lib/control-flow';
import { requestUnconfirmedMessage } from '@/lib/request-failure';
import { isNoAnswer, SERVER_UNREACHABLE_COPY } from '@/lib/request-failure-copy';
import { resolveListReturnHref } from '@/lib/last-list-url';
import { useUnsavedWork } from '@/lib/unsaved-work';
import { generateSku, cn } from '@/lib/utils';
import {
  bulkCreateSizedVariantsAction,
  createItemAction,
  findGroupCandidatesAction,
  updateItemAction,
} from '@/server/actions/inventory';
import { createImageUploadAction, recordImageAction } from '@/server/actions/item-images';
import {
  setItemPublicDisplayAction,
  setItemPublicVisibilityAction,
  type ItemPublicVisibility,
} from '@/server/actions/item-visibility';
import { setItemTagsAction } from '@/server/actions/tags';

import {
  APPAREL_ALPHA_SIZES,
  SIZE_SYSTEM_LABELS,
  SPORTS_ERROR_META,
  TRACKING_MODE_LABELS,
  attributeInputRequired,
  buildVariantKey,
  compareSizeValues,
  createItemSchema,
  formatRackLabel,
  introducedRequiredAttributeProblems,
  isAttributeRequired,
  normalizeJerseyNumber,
  isRequiredAttributeField,
  normalizeRackFields,
  requiredAttributeProblems,
  resolveSubcategoryProfile,
  sharedSkuBannerCopy,
  sizePlaceholder,
  sizeSystemEnum,
  type ActionError,
  type ApparelAlphaSize,
  type CountingUnit,
  type CreateItemInput,
  placementWarningMessage,
  type CustomFieldDefinition,
  type NewRackConfirmationDetail,
  type RequiredAttributeField,
  type RequiredAttributeProblem,
  type SharedSkuKeeps,
  type SizeSystem,
  type SportsAttribute,
  type TrackingMode,
  type UpdateItemInput,
} from '@stockpilot/core';

// The nine canonical apparel letters now live in @stockpilot/core
// (`inventory/apparel-sizes`) so this form, the "add sizes" dialog and the
// native fallback all offer the SAME list. There used to be three private
// copies; the native one had already drifted to the 14-row union of the
// apparel_alpha scale, which offers XXL and 2XL as two chips for one shirt.
//
// This is now the FALLBACK vocabulary only (Sports Task 11): a category that
// carries its own `size_scale_id` renders that scale's own ordered values
// (`sizeScales` prop, from `size_scale_values`) instead — a shoe run is
// '7'..'15' with halves and could never be expressed by this letter list.
type SizeCode = ApparelAlphaSize;
const ALL_SIZES: ReadonlyArray<SizeCode> = APPAREL_ALPHA_SIZES;

/**
 * Sentinel for the tracking-mode override select's "no override" row. Radix
 * Select cannot carry an empty-string value, and the field's real absent state
 * is `undefined` — the same '__none' pattern the other optional selects in this
 * tree use.
 */
const MODE_OVERRIDE_NONE = '__category_default';

/**
 * A step after the save (tags, public visibility, public details) that got no
 * answer (B40). The item itself is saved, so the sentence says so, what did
 * not happen, and where to try again. Approved by the owner 2026-12-07
 * (WORDING-APPROVALS-2026-12-07.md, item 3): "its tags", "its public
 * visibility", "its public details".
 */
function itemSavedButCopy(
  what: 'its tags' | 'its public visibility' | 'its public details',
): string {
  return `Item saved, but we couldn't update ${what}. Check your connection and try again from the item's page.`;
}

/**
 * The person's answer to the server's "Create new rack 1-B?" for ONE save
 * (2026-10-24): yes, create it; or a near-match to save onto instead, as the
 * two rack boxes or as a book's Bin / shelf. An ordinary save answers nothing,
 * so a rack that does not exist is asked about first. See new-rack-question.ts.
 */
interface NewRackAnswer {
  confirmNewRack?: true;
  rack?: { number: string; row: string };
  bin?: string;
}

/** Display label for each slot buildVariantKey may emit (variant-keys.ts). */
const VARIANT_KEY_SLOT_LABELS: Record<string, string> = {
  number: '#',
  player: 'Player',
  size: 'Size',
  system: 'System',
  width: 'Width',
  fit: 'Fit',
  color: 'Color',
};

/**
 * Inverse of `esc()` in variant-keys.ts — undoes the '\\' / '\|' / '\=' escape
 * so a value that happened to contain a delimiter reads back correctly in the
 * preview. DISPLAY ONLY: this never feeds back into anything persisted, so an
 * exotic value (a size containing a literal '|') can at worst mis-render this
 * one label for a moment — the server's own recomputed key is authoritative.
 */
function unescapeVariantKeySlot(v: string): string {
  return v.replace(/\\=/g, '=').replace(/\\\|/g, '|').replace(/\\\\/g, '\\');
}

/**
 * Turn a `buildVariantKey(...)` result into a human label for the grouping
 * preview ("#07 · Size M"), so the preview is genuinely DERIVED from the core
 * builder rather than a hand-rolled re-implementation that could drift from
 * it. Returns null for the 'default' sentinel (no variant attributes at all).
 */
function humanizeVariantKey(key: string): string | null {
  if (key === 'default') return null;
  return key
    .split('|')
    .map((pair) => {
      const eq = pair.indexOf('=');
      if (eq < 0) return pair;
      const slotKey = pair.slice(0, eq);
      const value = unescapeVariantKeySlot(pair.slice(eq + 1));
      const label = VARIANT_KEY_SLOT_LABELS[slotKey];
      return label === '#' ? `#${value}` : label ? `${label} ${value}` : value;
    })
    .join(' · ');
}

const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
// HEIC + HEIF added so iPhone Safari (which ships HEIC by default
// unless the user has flipped Camera > Format to "Most Compatible")
// can upload directly. compressImageVariants transcodes via
// heic2any before the normal canvas pipeline.
const IMAGE_ACCEPT = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/avif',
  'image/heic',
  'image/heif',
];

interface StagedImage {
  file: File;
  previewUrl: string;
}

export interface ItemFormDefaults extends Partial<CreateItemInput> {
  id?: string;
  shelfLifeDays?: number | null;
  expiryPolicy?: 'none' | 'warn' | 'block';
}

interface ItemFormProps {
  defaults?: ItemFormDefaults;
  /** With their sports columns (server/loaders/item-form-sports toItemFormCategory). */
  categories: ItemFormCategory[];
  /** Ordered size values per scale id, from size_scale_values. */
  sizeScales?: Record<string, Array<{ value: string; isHalf: boolean }>>;
  /**
   * `size_scales.size_system` per scale id. The server fills an omitted size
   * system from the category's scale (and a size run takes it from nowhere
   * else), so the form needs it to know whether "Size system" still has to be
   * picked. A scale missing from the map is UNKNOWN: the form then leaves the
   * size-system question to the server rather than asking more than it would.
   */
  sizeScaleSystems?: Record<string, string | null>;
  /** True when the org has the sports module on. */
  sportsEnabled?: boolean;
  /**
   * True when the viewer holds `sports:manage` (page passes
   * `can(ctx, 'sports:manage')`, the same shape `canManagePublicVisibility`
   * uses). Gates the tracking-mode override control ONLY — the server re-checks
   * the permission and the subcategory's allowedModes on every save
   * (`resolveModeOverride`), so the form is never the authority.
   */
  canManageSports?: boolean;
  locations: Array<{ id: string; name: string }>;
  suppliers: Array<{ id: string; name: string }>;
  /** Every tag in the org. Empty array hides the Tags pill row entirely. */
  tags?: Array<{ id: string; name: string; color: string | null }>;
  /** Tag ids currently applied to the item being edited. Ignored on create. */
  initialTagIds?: string[];
  /** All warehouses the current user can write to. */
  warehouses: Array<{ id: string; name: string }>;
  /** Every (warehouse_id, charter_id) pair in the org. Used to filter charter options. */
  warehouseCharters: Array<{ warehouse_id: string; charter_id: string }>;
  /**
   * True when `warehouseCharters` stopped at the lookup ceiling (B47:
   * WarehouseChartersService.listPairs reads at most LOOKUP_ROW_CEILING
   * links), so a pair missing from it may still exist. The form then never
   * clears a charter because the list lacks its pair: the server checks the
   * pair on save and refuses one the warehouse does not service, in plain
   * words. Default false.
   */
  warehouseChartersCapped?: boolean;
  /** Active charters (offered for a new pick, and their names). */
  charters: Array<{ id: string; name: string }>;
  /**
   * The record's own charter when `charters` lacks it (an archived or inactive
   * charter keeps its warehouse links and the records that carry it), read by
   * id on the edit pages for its name and status (S44). null when the list has
   * it, on create, or when the read failed (the form then says "This record's
   * charter"). A label only: the form keeps the record's charter either way.
   */
  recordCharter?: { id: string; name: string; status: 'active' | 'inactive' | 'archived' } | null;
  /** Forced warehouse (for warehouse-scoped users) — picker is hidden when set. */
  forcedWarehouseId?: string | null;
  warehouseLabel: string;
  charterLabel: string;
  /**
   * Item type — drives small form variations:
   *   'product'  (default) → "Barcode"
   *   'book'              → "ISBN" + Author field that writes custom_fields.author
   */
  itemType?: 'product' | 'book' | 'asset' | 'consumable';
  /**
   * Optional same-origin path the form returns to after a successful
   * save (or when the user clicks Cancel). Used by the edit-page flow
   * to honor the `?return=` round-trip back to the list URL.
   * When omitted, the form keeps its current behavior:
   *   - on create: router.push to the new item's detail page
   *   - on edit:   router.refresh in place
   *   - on cancel: onDone() callback (no route change)
   */
  returnHref?: string;
  onDone?: () => void;
  /**
   * When true, the form includes `is_rental: true` in the submit payload
   * so the created item is classified as a rental asset. The rental
   * toggle (if any) is hidden from the UI. Used by
   * /dashboard/rentals/items/new to ensure items created there always
   * belong to the rental catalog. Default: undefined (behaves as false).
   */
  isRentalFixed?: boolean;
  /**
   * The org's ACTIVE item custom field definitions. Rendered by
   * <CustomFieldsInputs> alongside the hardcoded rack/author inputs. Empty
   * array (or omitted) → no generic custom fields shown.
   */
  customFieldDefs?: CustomFieldDefinition[];
  /** Phase 5: when true, show the Lot & expiry section (lot_serial module on). */
  lotSerialEnabled?: boolean;
  /**
   * Public-catalog visibility (P3). The select renders only in EDIT mode and
   * only when the viewer holds public_links:manage (page passes
   * can(ctx, 'public_links:manage')). Saved after the item save via its own
   * server action — the field is not part of the item schema, mirroring how
   * tags persist.
   */
  canManagePublicVisibility?: boolean;
  /** The item's stored public_visibility (edit mode). Default internal_only. */
  initialPublicVisibility?: ItemPublicVisibility;
  /** The item's stored public_display_name (edit mode). NULL → falls back to name publicly. */
  initialPublicDisplayName?: string | null;
  /** The item's stored public_description (edit mode). */
  initialPublicDescription?: string | null;
  /**
   * Edit mode (Ungroup, 0399): how many OTHER live records the editor can see
   * carry this record's SKU. When one or more do, the form says plainly that
   * saving a shared field (the SKU among them) changes all of them, and points
   * to Make this its own item on the item page. Records the editor cannot see
   * are never counted. Default 0: the generic notes, as before.
   */
  sharedSkuOthers?: number;
  /** Why this record keeps its SKU on an Ungroup (a kit or a product-family
   *  member): the banner then says so instead of pointing to Make this its
   *  own item, which would refuse it (fix round 1, P4). */
  sharedSkuKeeps?: SharedSkuKeeps;
  /** The item page (where Make this its own item is), for the banner's link. */
  itemPageHref?: string;
}

export function ItemForm({
  defaults,
  categories,
  sizeScales = {},
  sizeScaleSystems = {},
  sportsEnabled = false,
  canManageSports = false,
  locations,
  suppliers,
  tags = [],
  initialTagIds = [],
  warehouses,
  warehouseCharters,
  warehouseChartersCapped = false,
  charters,
  recordCharter = null,
  forcedWarehouseId,
  warehouseLabel,
  charterLabel,
  itemType = 'product',
  returnHref,
  onDone,
  isRentalFixed = false,
  customFieldDefs = [],
  lotSerialEnabled = false,
  canManagePublicVisibility = false,
  initialPublicVisibility = 'internal_only',
  initialPublicDisplayName = null,
  initialPublicDescription = null,
  sharedSkuOthers = 0,
  sharedSkuKeeps = null,
  itemPageHref,
}: ItemFormProps) {
  const router = useRouter();
  // Group selected (0400): the two records a refused SKU copy may group
  // instead (see reportSaveError), while their review is open.
  const [groupIds, setGroupIds] = React.useState<string[] | null>(null);
  // "Create new rack 1-B?", asked by the SERVER when a create's opening stock
  // would land on a rack that does not exist (2026-10-24). `target` is the box
  // that rack came from: the rack number and row, or a book's Bin / shelf
  // (the label the server places a book's stock by).
  const [rackQuestion, setRackQuestion] = React.useState<{
    detail: NewRackConfirmationDetail;
    target: 'rack' | 'bin';
  } | null>(null);
  const isEdit = Boolean(defaults?.id);
  const [staged, setStaged] = React.useState<StagedImage[]>([]);
  const [uploadingImages, setUploadingImages] = React.useState(false);

  // UNSAVED WORK. This form persists nothing until it is submitted, and "Refresh
  // to update" (components/updates) reloads the page, so it must be able to ask
  // first. "Dirty" here means: the person has edited something since the form
  // mounted, or has photos staged or uploading, and has not saved yet. It is
  // deliberately coarse. Most of this form's state lives in plain useState
  // outside react-hook-form (rack, crate, sizes, custom fields), and the form
  // calls setValue programmatically, so RHF's isDirty is both incomplete and
  // noisy here. A false positive costs one "Refresh anyway" click; a false
  // negative costs someone their item.
  const touchedRef = React.useRef(false);
  const savedRef = React.useRef(false);
  useUnsavedWork(
    'item-form',
    isEdit ? 'Edit item' : 'New item',
    () => !savedRef.current && (touchedRef.current || staged.length > 0 || uploadingImages),
  );
  /** Transported percentage for the staged-photo batch, null when idle. */
  const [uploadPercent, setUploadPercent] = React.useState<number | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = React.useState(false);

  // Revoke blob URLs on unmount.
  React.useEffect(() => {
    return () => {
      staged.forEach((s) => URL.revokeObjectURL(s.previewUrl));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function addFiles(files: FileList | File[]) {
    const list = Array.from(files);
    const accepted: StagedImage[] = [];
    for (const file of list) {
      if (!IMAGE_ACCEPT.includes(file.type)) {
        toast.error(`"${file.name}" isn't a supported image type. Use PNG, JPG, WEBP, or AVIF.`);
        continue;
      }
      if (file.size > IMAGE_MAX_BYTES) {
        toast.error(`"${file.name}" is over 10 MB. Pick a smaller image.`);
        continue;
      }
      accepted.push({ file, previewUrl: URL.createObjectURL(file) });
    }
    if (accepted.length > 0) setStaged((s) => [...s, ...accepted]);
  }

  function removeStaged(idx: number) {
    setStaged((s) => {
      const target = s[idx];
      if (target) URL.revokeObjectURL(target.previewUrl);
      return s.filter((_, i) => i !== idx);
    });
  }

  // ── Required sports attributes (2026-09-29) ───────────────────────────────
  // The subcategory's `requiredAttributes` are checked IN the resolver, next to
  // the schema, so a missing Jersey size shows under the Size field in the same
  // pass as a missing name — never first as a toast after Save. The check needs
  // the resolved profile and the picked size chips, which are computed further
  // down from watched values, so it is read through a ref the effect below
  // keeps current. The server runs the SAME core rule and stays the authority.
  const requiredCheckRef = React.useRef<(values: CreateItemInput) => RequiredAttributeProblem[]>(
    () => [],
  );
  const resolver = React.useMemo<Resolver<CreateItemInput>>(() => {
    // @hookform/resolvers v5 infers the resolver's INPUT type from the schema,
    // and createItemSchema's z.preprocess fields make that input `unknown`,
    // which would untype every watch()/register() in this form and every child
    // that takes UseFormRegister<CreateItemInput>. The runtime resolver is
    // unchanged; only the inference is, so pin the type the form always had.
    const schemaResolver = zodResolver(createItemSchema) as Resolver<CreateItemInput>;
    return async (values, context, options) => {
      const result = await schemaResolver(values, context, options);
      const problems = requiredCheckRef.current(values);
      if (problems.length === 0) return result;
      const errors: FieldErrors<CreateItemInput> = { ...result.errors };
      for (const p of problems) {
        // A schema error on the same field (e.g. a malformed jersey number)
        // says more than "required" does.
        if (!errors[p.field]) errors[p.field] = { type: 'required', message: p.hint };
      }
      return { values: {}, errors };
    };
  }, []);

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    clearErrors,
    getValues,
    watch,
    control,
    formState: { errors, isSubmitting },
  } = useForm<CreateItemInput>({
    resolver,
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: {
      name: defaults?.name ?? '',
      sku: defaults?.sku ?? '',
      barcode: defaults?.barcode ?? '',
      modelNumber: defaults?.modelNumber ?? '',
      description: defaults?.description ?? '',
      categoryId: defaults?.categoryId ?? null,
      supplierId: defaults?.supplierId ?? null,
      primaryLocationId: defaults?.primaryLocationId ?? null,
      warehouseId: defaults?.warehouseId ?? forcedWarehouseId ?? null,
      charterId: defaults?.charterId ?? null,
      unitCost: defaults?.unitCost ?? 0,
      retailPrice: defaults?.retailPrice ?? 0,
      quantityOnHand: defaults?.quantityOnHand ?? 0,
      reorderPoint: defaults?.reorderPoint ?? 0,
      reorderQuantity: defaults?.reorderQuantity ?? 0,
      // 'unit' — the value every org saw before the sports branch. Task 8
      // dropped `.default('unit')` from the SCHEMA so the server could apply a
      // category's counting unit (PAIR for shoes), and this form followed by
      // seeding '' — which left the field visibly BLANK for every org, sports
      // or not. It is seeded here and then TRACKS the resolved counting unit
      // until the user types in it (see the effect below), so the box always
      // shows what will actually be stored and never sends an explicit 'unit'
      // that beats a shoes category's 'pair'.
      unitOfMeasure: defaults?.unitOfMeasure ?? 'unit',
      binLocation: defaults?.binLocation ?? '',
      trackingType: defaults?.trackingType ?? 'none',
      shelfLifeDays: defaults?.shelfLifeDays ?? null,
      expiryPolicy: defaults?.expiryPolicy ?? 'warn',
      itemType: defaults?.itemType ?? itemType,
      status: defaults?.status ?? 'active',
      customFields: defaults?.customFields ?? {},
      // Sports Task 11 variant attributes. All optional in the schema, so an
      // omitted value here changes nothing for a non-sports item — these
      // just seed an EDIT form's existing variant with its stored values.
      groupId: defaults?.groupId ?? null,
      variantSize: defaults?.variantSize ?? '',
      variantSizeOriginal: defaults?.variantSizeOriginal ?? '',
      variantSizeSystem: defaults?.variantSizeSystem ?? null,
      variantWidth: defaults?.variantWidth ?? '',
      variantFit: defaults?.variantFit ?? '',
      variantColor: defaults?.variantColor ?? '',
      jerseyNumber: defaults?.jerseyNumber ?? '',
      playerName: defaults?.playerName ?? '',
    },
  });

  // Keep the read-only On-hand input in sync with server data after a
  // stock adjustment. RHF only honors defaultValues at mount, so without
  // this the displayed quantity stays stale until the user clicks Save
  // and refreshes — even though router.refresh() re-fetched the server
  // tree and `defaults.quantityOnHand` is already up to date.
  // We only sync in edit mode (input is disabled there); in create mode
  // the field is user-editable and we must not stomp on their typing.
  React.useEffect(() => {
    if (!isEdit) return;
    const next = defaults?.quantityOnHand;
    if (typeof next === 'number') {
      setValue('quantityOnHand', next, { shouldDirty: false, shouldTouch: false });
    }
  }, [isEdit, defaults?.quantityOnHand, setValue]);

  const isBook = itemType === 'book' || (defaults?.itemType ?? itemType) === 'book';
  const sharedSkuBanner = isEdit ? sharedSkuBannerCopy(sharedSkuOthers, sharedSkuKeeps) : null;
  const cfDefault = (defaults?.customFields as Record<string, unknown> | undefined) ?? {};
  const [author, setAuthor] = React.useState<string>(isBook ? String(cfDefault.author ?? '') : '');
  // Rack number / row inputs. Books write to custom_fields.book_rack_*
  // (kept that way so historical data keeps matching); everything else
  // writes to neutral custom_fields.rack_* keys.
  const [rackNumber, setRackNumber] = React.useState<string>(
    isBook ? String(cfDefault.book_rack_number ?? '') : String(cfDefault.rack_number ?? ''),
  );
  const [rackRow, setRackRow] = React.useState<string>(
    isBook ? String(cfDefault.book_rack_row ?? '') : String(cfDefault.rack_row ?? ''),
  );
  // Snapshot of the rack-number input's value at mount (this session's
  // starting point). Rack number/row are plain useState, not registered
  // react-hook-form fields, so RHF's dirtyFields can't tell us whether they
  // were touched — we track it ourselves. Needed at submit time to
  // distinguish "rack was cleared this session" (must still clear the
  // derived bin_location) from "rack was never set" (must NOT touch
  // bin_location — see the non-book merge below). React.useRef only honors
  // its constructor argument on the very first render, so this stays
  // pinned to the original value even as rackNumber changes while typing.
  const initialRackNumberRef = React.useRef(rackNumber);
  const [crateColor, setCrateColor] = React.useState<string>(
    isBook ? String(cfDefault.book_crate_color ?? '') : '',
  );
  const [crateNumber, setCrateNumber] = React.useState<string>(
    isBook ? String(cfDefault.book_crate_number ?? '') : '',
  );
  const [grade, setGrade] = React.useState<string>(
    isBook ? String(cfDefault.book_grade ?? '') : '',
  );
  // Generic per-org custom field values. Seeded from the item's stored
  // custom_fields, scoped to the keys this org has defined (reserved/hardcoded
  // keys like rack_*/author are handled by their own inputs above and are
  // never definable, so there's no overlap). The component edits a copy and
  // emits the full next object; we merge it into customFields at submit.
  const [customFieldValues, setCustomFieldValues] = React.useState<Record<string, unknown>>(() => {
    const seed: Record<string, unknown> = {};
    for (const def of customFieldDefs) {
      if (def.archived) continue;
      if (cfDefault[def.fieldKey] !== undefined) seed[def.fieldKey] = cfDefault[def.fieldKey];
    }
    return seed;
  });
  const [scannerOpen, setScannerOpen] = React.useState(false);
  /**
   * Size-variant selection. Only meaningful when the chosen category has
   * supports_sizes = true AND this is a create form (variants don't
   * apply when editing one existing row). Each entry holds the size
   * (free text — a shoe run needs '7'..'15' with halves, not just the nine
   * apparel letters) + on-hand qty for that variant.
   */
  const [selectedSizes, setSelectedSizes] = React.useState<
    Array<{ size: string; quantity: number }>
  >([]);
  // Drop sized selections whenever the category changes. Avoids stale
  // picks sticking when the user toggles between a size-flagged
  // category and a non-flagged one.
  const watchedCategoryId = watch('categoryId');
  React.useEffect(() => {
    setSelectedSizes([]);
  }, [watchedCategoryId]);

  // ── Sports tracking-profile resolution (Task 11) ──────────────────────────
  // Client-side ONLY for rendering which fields to show and for the display
  // preview below — the server independently re-resolves this from the
  // category (resolveTrackingProfile, Task 8) and never trusts anything
  // computed here (requirement 11).
  const selectedCategory = React.useMemo(
    () => categories.find((c) => c.id === watchedCategoryId) ?? null,
    [categories, watchedCategoryId],
  );
  const parentCategory = React.useMemo(
    () => categories.find((c) => c.id === selectedCategory?.parent_id) ?? null,
    [categories, selectedCategory],
  );
  const subcategoryKey = selectedCategory?.sports_subcategory_key ?? null;
  // The server's own rule (core resolveSubcategoryProfile): the built-in
  // profile for the key, else the category's own tracking_profile. This used to
  // read the built-in table alone, so a custom subcategory showed no sports
  // fields while the server enforced its required attributes.
  const selectedTrackingProfile = selectedCategory?.tracking_profile ?? null;
  const profile = React.useMemo(
    () => resolveSubcategoryProfile(subcategoryKey, selectedTrackingProfile),
    [subcategoryKey, selectedTrackingProfile],
  );
  // The mode the CATEGORY resolves to on its own, before any override. Split
  // out of `effectiveMode` so the override control can label its "no override"
  // option with the value it would fall back to.
  const categoryDefaultMode: TrackingMode =
    selectedCategory?.tracking_mode ??
    parentCategory?.tracking_mode ??
    profile?.defaultMode ??
    'QUANTITY';
  const trackingModeOverride = watch('trackingModeOverride');
  const effectiveMode: TrackingMode = trackingModeOverride ?? categoryDefaultMode;
  const countingUnit = (selectedCategory?.default_unit_of_measure ??
    parentCategory?.default_unit_of_measure ??
    profile?.defaultCountingUnit ??
    'unit') as CountingUnit;

  // The Unit of measure box FOLLOWS the resolved counting unit until the user
  // types in it. Two things have to be true at once: the field must never be
  // blank (a visible regression for every org when the schema default was
  // dropped), and a NEW item must not send an explicit 'unit' that beats the
  // category's own unit on the server. Showing what the server would store
  // satisfies both — a shoes category reads 'pair' before submit rather than
  // silently becoming one afterwards. Every non-sports org resolves 'unit' from
  // all three fallbacks, so nothing there changes.
  //
  // A ref, not `dirtyFields`: `setValue` here must not mark the form dirty (that
  // drives the unsaved-changes guard), and the question is only ever "has the
  // user touched this box".
  const uomTouchedRef = React.useRef(Boolean(defaults?.unitOfMeasure));
  React.useEffect(() => {
    // EDIT never re-derives: the stored value is the item's own answer.
    if (isEdit || uomTouchedRef.current) return;
    setValue('unitOfMeasure', countingUnit);
  }, [countingUnit, isEdit, setValue]);

  // SPORTS_SUBCATEGORY_REQUIRED (fast, kind failure — the server enforces
  // this too). True only when the SELECTED category is itself a Sports root:
  // it carries no subcategory key of its own, but at least one of its
  // children does.
  //
  // Module-gated like every other sports branch in this file: with `sports`
  // off, the subcategory rows are inert data and blocking submit on them would
  // be an unexplainable dead end in an org that has no sports UI at all.
  const isSportsRootMissingSubcategory = React.useMemo(() => {
    if (!sportsEnabled) return false;
    if (!selectedCategory || selectedCategory.sports_subcategory_key) return false;
    return categories.some(
      (c) => c.parent_id === selectedCategory.id && Boolean(c.sports_subcategory_key),
    );
  }, [categories, selectedCategory, sportsEnabled]);

  // Group-identity attributes (brand/model/team/season/...). Kept OUTSIDE
  // react-hook-form — see sports-fields.tsx's header for why registering a
  // `productGroup.*` path would make the resolver demand a `name` the user
  // never had a field for. Merged into the submit payload manually below,
  // the same pattern already used here for rack number/row and crate color.
  const [sportsGroupFields, setSportsGroupFields] =
    React.useState<SportsGroupFieldValues>(EMPTY_SPORTS_GROUP_FIELDS);
  function updateSportsGroupField<K extends keyof SportsGroupFieldValues>(
    key: K,
    value: SportsGroupFieldValues[K],
  ) {
    setSportsGroupFields((prev) => ({ ...prev, [key]: value }));
  }
  // An existing group the user explicitly picked from the preview's
  // candidate list (never automatic — requirement 6/13).
  const [linkedGroup, setLinkedGroup] = React.useState<{ id: string; name: string } | null>(null);
  const [groupCandidates, setGroupCandidates] = React.useState<Array<{ id: string; name: string }>>(
    [],
  );
  React.useEffect(() => {
    setSportsGroupFields(EMPTY_SPORTS_GROUP_FIELDS);
    setLinkedGroup(null);
    setGroupCandidates([]);
    // Also drop the RHF-held group link and the mode override. `linkedGroup`
    // alone was not enough: `groupId` lives on the form values, so switching
    // from Shoes to Jerseys after clicking "Use this group" left the shoe
    // group's id in the payload — and the server prefers `groupId` over the
    // freshly-computed `productGroup`, so the jersey would have landed in the
    // shoe group. Create-only: on edit these are the item's own stored values
    // and must never be blanked by a render.
    if (!isEdit) {
      setValue('groupId', null);
      setValue('trackingModeOverride', undefined);
    }
    // A "Size is required" from the previous category no longer applies, on an
    // edit as much as on a create (an edit now asks for them too, B27).
    clearErrors(['variantSize', 'variantSizeSystem', 'jerseyNumber']);
  }, [watchedCategoryId, isEdit, setValue, clearErrors]);

  // Debounced advisory near-miss lookup. Deliberately quiet (no request) once
  // enough of a signal exists: mirrors ProductGroupsService.candidates()'s own
  // early-exit so we don't fire a request the server would just return [] for.
  React.useEffect(() => {
    // Never on the rentals page, which sends no product group (see
    // `sportsGrouping` below).
    if (!sportsEnabled || !profile || isEdit || linkedGroup || isRentalFixed) {
      setGroupCandidates([]);
      return;
    }
    const { brand, model, styleNumber, team } = sportsGroupFields;
    const hasSignal =
      styleNumber.trim().length > 0 ||
      (brand.trim().length > 0 && model.trim().length > 0) ||
      team.trim().length > 0;
    if (!hasSignal) {
      setGroupCandidates([]);
      return;
    }
    const timer = setTimeout(() => {
      // Promise.resolve(...) rather than calling .then() directly: this is
      // advisory UI sugar, never load-bearing, so a rejected/failed lookup
      // should quietly leave the candidate list empty rather than surface an
      // unhandled rejection.
      void Promise.resolve(
        findGroupCandidatesAction({
          subcategoryKey: profile.key,
          brand: sportsGroupFields.brand.trim() || undefined,
          model: sportsGroupFields.model.trim() || undefined,
          styleNumber: sportsGroupFields.styleNumber.trim() || undefined,
          colorway: sportsGroupFields.colorway.trim() || undefined,
          team: sportsGroupFields.team.trim() || undefined,
          league: sportsGroupFields.league.trim() || undefined,
          season: sportsGroupFields.season.trim() || undefined,
          homeAway: sportsGroupFields.homeAway || undefined,
          color: sportsGroupFields.color.trim() || undefined,
        }),
      )
        .then((res) => {
          if (res?.ok) setGroupCandidates(res.data);
        })
        .catch((e: unknown) => {
          // A redirect (the session ended): the router is already navigating.
          if (isControlFlow(e)) return;
          setGroupCandidates([]);
        });
    }, 400);
    return () => clearTimeout(timer);
  }, [sportsEnabled, profile, isEdit, linkedGroup, sportsGroupFields, isRentalFixed]);

  function handleUseGroupCandidate(id: string) {
    touchedRef.current = true;
    const candidate = groupCandidates.find((c) => c.id === id);
    setValue('groupId', id, { shouldDirty: true });
    setLinkedGroup({ id, name: candidate?.name ?? 'Selected group' });
    setGroupCandidates([]);
  }

  // ── What the category requires, and how to ask for it ─────────────────────
  // The scale the SERVER validates against: the category's own, else its
  // parent's (resolveTrackingProfile's inheritance), and that scale's system,
  // which fills an omitted size system on save.
  const effectiveScaleId = selectedCategory?.size_scale_id ?? parentCategory?.size_scale_id ?? null;
  const scaleSizeSystem = effectiveScaleId ? (sizeScaleSystems[effectiveScaleId] ?? null) : null;
  // A page that did not load the scale's system (it is not in the map) must
  // not make the form STRICTER than the server: the size-system check is then
  // left to the server alone, which reads the scale itself.
  const scaleSystemKnown =
    !effectiveScaleId || Object.prototype.hasOwnProperty.call(sizeScaleSystems, effectiveScaleId);
  const effectiveScaleValues = effectiveScaleId ? sizeScales[effectiveScaleId] : undefined;

  // Size chips (existing supports_sizes bulk flow): the sizes of the scale the
  // server checks the run against, falling back to the nine apparel letters
  // when there is none. The INHERITED scale too (B27): a subcategory with no
  // scale of its own under a Shoes parent offered the apparel letters, and the
  // server refused every one of them as not a size in the category's scale.
  const sizeChipOptions: string[] = React.useMemo(
    () =>
      effectiveScaleValues && effectiveScaleValues.length > 0
        ? effectiveScaleValues.map((v) => v.value)
        : [...ALL_SIZES],
    [effectiveScaleValues],
  );
  // Exactly when <SportsFields> renders (below): the inputs a requirement can be
  // satisfied in exist only then. With the module off the server refuses the
  // category outright, so there is nothing to ask for.
  const sportsFieldsShown = !isEdit && sportsEnabled && profile != null;
  // ── Rentals (review 2026-09-29) ───────────────────────────────────────────
  // The rentals page shows the sports panel so a Jersey's size can be given,
  // but a rental create takes ONE path: the single create that carries
  // `isRental`. So on that page there is
  //   - no product group, no candidate "Use this group", no preview and no mode
  //     override. A rental item in a retail group would be matched by the PO
  //     importer (variantsByKey does not filter is_rental) and received into;
  //     whether rentals may ever join a group is the owner's decision;
  //   - no size chips. The sized path (bulkCreateSizedVariants) carries no
  //     rental flag, so its rows were ORDINARY inventory and the form then
  //     went to /dashboard/inventory. That predates the sports panel.
  // The Books pages, which now pass the sports columns too (B27), follow the
  // same two rules for the same reasons: the sized path makes products, never
  // books, and whether a book may join a product group is the owner's call.
  const sportsGrouping = sportsFieldsShown && !isRentalFixed && !isBook;
  const sizeRunAvailable =
    !isEdit && !isRentalFixed && !isBook && Boolean(selectedCategory?.supports_sizes);
  const sizeRunPicked = sizeRunAvailable && selectedSizes.length > 0;
  const sizeRequired = sportsFieldsShown && isAttributeRequired(profile, 'size');
  // "10.5" was the example for EVERY subcategory; on the Jerseys letter scale
  // it is not even a size the server accepts.
  const sizeExample = React.useMemo(
    () =>
      sizePlaceholder({
        profile,
        sizeSystem: scaleSizeSystem,
        scaleValues: effectiveScaleValues?.map((v) => v.value) ?? null,
      }),
    [profile, scaleSizeSystem, effectiveScaleValues],
  );
  // ── Edit: the variant boxes a Sports category asks for (B27) ──────────────
  // An edit has no Sports panel (an item's group is the linking tool's job),
  // but the server now refuses an edit that leaves a required size, size
  // system or number missing (InventoryService.update), so the boxes that
  // answer it are on screen: each whenever the row already carries a value,
  // and whenever the selected category's profile asks for the attribute while
  // Sports is on (the server applies the rule only then).
  const editSportsProfile = isEdit && sportsEnabled ? profile : null;
  const storedVariant = React.useMemo(
    () => ({
      variantSize: defaults?.variantSize ?? null,
      variantSizeSystem: defaults?.variantSizeSystem ?? null,
      jerseyNumber: defaults?.jerseyNumber ?? null,
    }),
    [defaults?.variantSize, defaults?.variantSizeSystem, defaults?.jerseyNumber],
  );
  function editFieldShown(field: RequiredAttributeField): boolean {
    if (!isEdit) return false;
    if ((storedVariant[field] ?? '').trim().length > 0) return true;
    // A value typed in this edit stays on screen after a category change, so
    // it can still be corrected or cleared (a number in a category without
    // numbers is refused until it is).
    const current = watch(field);
    if (typeof current === 'string' && current.trim().length > 0) return true;
    return editSportsProfile != null && sportsFieldShown(editSportsProfile, field);
  }
  const editRequired = (attribute: SportsAttribute) =>
    editSportsProfile != null &&
    attributeInputRequired(editSportsProfile, attribute, { scaleSizeSystem, scaleSystemKnown });

  // Which required boxes the panel renders. A problem whose box is NOT on screen
  // (a hand-made custom profile) is said in a toast on submit instead of
  // leaving Create silently doing nothing.
  function onInvalidSubmit() {
    const hidden = requiredCheckRef
      .current(getValues())
      .find((p) =>
        isEdit ? !editFieldShown(p.field) : !profile || !sportsFieldShown(profile, p.field),
      );
    if (hidden) toast.error(hidden.message);
  }

  React.useEffect(() => {
    requiredCheckRef.current = (values) => {
      if (isEdit) {
        if (!editSportsProfile) return [];
        // The server's rule (InventoryService.update): each value is checked
        // when it CHANGED or the row MOVES to another category. What the save
        // leaves on the row: an emptied Size box sends nothing (the stored
        // size stays), an emptied number box clears the number, and a size
        // system is never cleared. (N42: an emptied Size box that held a size
        // CLEARS it, as the number box does; a category that requires a size
        // then asks for one.)
        const typed = (v: string | null | undefined) =>
          typeof v === 'string' && v.trim().replace(/^#+/, '').trim().length > 0 ? v : null;
        const jerseyAfter = clearsStoredJerseyNumber(
          storedVariant.jerseyNumber,
          values.jerseyNumber,
        )
          ? null
          : (typed(values.jerseyNumber) ?? storedVariant.jerseyNumber);
        const moved = (values.categoryId ?? null) !== (defaults?.categoryId ?? null);
        const opts = { scaleSizeSystem, sizeRunAvailable: false } as const;
        const problems = introducedRequiredAttributeProblems(
          // A row that stays keeps what predates a rule; a move is judged as a
          // new item in the landing category.
          moved ? [] : requiredAttributeProblems(editSportsProfile, storedVariant, opts),
          requiredAttributeProblems(
            editSportsProfile,
            {
              variantSize: clearsStoredSize(storedVariant.variantSize, values.variantSize)
                ? null
                : (typed(values.variantSize) ?? storedVariant.variantSize),
              variantSizeSystem: values.variantSizeSystem ?? storedVariant.variantSizeSystem,
              jerseyNumber: jerseyAfter,
            },
            opts,
          ),
        ).filter((p) => scaleSystemKnown || p.attribute !== 'size_system');
        // A number on a product type without numbers, when the number changed
        // or the row moves (the server refuses it the same way).
        const sameNumber =
          normalizeJerseyNumber(jerseyAfter) === normalizeJerseyNumber(storedVariant.jerseyNumber);
        if (
          jerseyAfter &&
          !editSportsProfile.supportsNumbers &&
          (moved || !sameNumber) &&
          !problems.some((p) => p.field === 'jerseyNumber')
        ) {
          problems.push({
            attribute: 'jersey_number',
            field: 'jerseyNumber',
            code: 'JERSEY_NUMBER_INVALID',
            message: 'This product type does not use numbers.',
            hint: 'This product type does not use numbers. Clear the number to save the item here.',
          });
        }
        return problems;
      }
      return sportsFieldsShown && !isSportsRootMissingSubcategory
        ? requiredAttributeProblems(profile, values, {
            scaleSizeSystem,
            // A picked run sends variants[], so every row has its size and the
            // size system can only come from the scale (the server's rule).
            sizeRun: sizeRunPicked,
            sizeRunAvailable,
          }).filter((p) => scaleSystemKnown || p.attribute !== 'size_system')
        : [];
    };
  }, [
    isEdit,
    editSportsProfile,
    defaults?.categoryId,
    storedVariant,
    sportsFieldsShown,
    isSportsRootMissingSubcategory,
    profile,
    scaleSizeSystem,
    scaleSystemKnown,
    sizeRunPicked,
    sizeRunAvailable,
  ]);

  /**
   * A refused save. When the server names a sports field (details.field, set
   * by assertVariantAttributesValid), the sentence goes under that field as
   * well as in the toast, so the person is pointed at the box to fix.
   */
  function reportSaveError(error: ActionError) {
    // Saved, but its opening quantity was not recorded: the record exists, so
    // the form must not stay open for a second press (a second item). Show the
    // sentence (it says where to set the quantity) and go to the record.
    const savedHref = openingStockSavedHref(error, isBook);
    if (savedHref) {
      toast.error(error.message, { duration: 15000 });
      router.push(savedHref);
      return;
    }
    const field = error.details?.field;
    if (isRequiredAttributeField(field) && (sportsFieldsShown || editFieldShown(field))) {
      setError(field, { type: 'server', message: error.message }, { shouldFocus: true });
    }
    // A SKU already used in the same charter and rack: the server names the
    // record holding it when the editor can read it; offer to open it. When
    // an EXISTING record was being given that SKU (to show the two together),
    // also offer the honest way (Group selected, 0400): group the two records
    // as they are, each keeping its own SKU, charter and rack.
    const openHref = skuTakenOpenHref(error, isBook);
    const groupWith = skuTakenGroupIds(error, defaults?.id ?? null);
    if (openHref && groupWith) {
      toast.error(`${error.message} ${SKU_TAKEN_GROUP_HINT}`, {
        action: { label: 'Group them', onClick: () => setGroupIds(groupWith) },
        cancel: { label: 'Open it', onClick: () => router.push(openHref) },
      });
      return;
    }
    if (openHref) {
      toast.error(error.message, {
        action: { label: 'Open it', onClick: () => router.push(openHref) },
      });
      return;
    }
    toast.error(error.message);
  }

  // Display-only variant-identity preview (requirement: computed via the core
  // key builder, never re-implemented). The server independently recomputes
  // this on save (buildVariantKey in InventoryService.create) — a stale or
  // wrong preview here can never corrupt data.
  const colorIsGroupLevel = profile ? GROUP_LEVEL_COLOR_SUBCATEGORIES.has(profile.key) : false;
  const variantKeyPreview = profile
    ? buildVariantKey({
        size: watch('variantSize'),
        sizeSystem: watch('variantSizeSystem'),
        width: watch('variantWidth'),
        fit: watch('variantFit'),
        // Mirrors SportsFields' own mapping: for jerseys/uniforms the visible
        // "Color" input writes to sportsGroupFields.color (a GROUP slot,
        // per buildGroupKey), so variantColor never gets a value there and
        // must not appear in the variant-key preview either.
        color: colorIsGroupLevel ? null : watch('variantColor'),
        jerseyNumber: watch('jerseyNumber'),
        // playerName is deliberately ABSENT, mirroring the server: both
        // InventoryService.create() and bulkCreateSizedVariants() build
        // variant_key without it (buildVariantKey accepts the slot, but no
        // write path fills it — grouping jerseys by player is an unresolved
        // open question). The server is authoritative, so a preview that
        // promised "Player Vega" as part of the identity was promising a
        // variant split that never happens.
      })
    : 'default';
  // A sized RUN is not a single variant. `selectedSizes` is component state
  // rather than an RHF field, and the bulk-create branch in onSubmit
  // deliberately sends `variants[]` and NOT `variantSize` (the size is
  // per-row and the system is derived server-side). So `variantKeyPreview`,
  // which reads `watch('variantSize')`, is 'default' for the whole sized-run
  // flow — and the panel promised "Single variant" while the save was about to
  // create one item per selected size.
  //
  // Describe the run from the SAME state the save sends, so the card cannot
  // disagree with what happens. Falls through to the single-variant key
  // whenever no sizes are picked, which is every other flow, unchanged.
  const variantLabel = React.useMemo(() => {
    if (selectedSizes.length > 0) {
      // Scale order, not click order. `selectedSizes` is append-ordered, so
      // picking 9 then 8 then 10 listed "9, 8, 10" — which reads as a bug next
      // to the chips, and a plain string sort would be worse ("10" before "8").
      // compareSizeValues is the same comparator the list uses to order a run.
      const ordered = [...selectedSizes].sort((a, b) => compareSizeValues(a.size, b.size));
      const shown = ordered.slice(0, 5).map((v) => v.size);
      const extra = ordered.length - shown.length;
      return `${selectedSizes.length} variant${selectedSizes.length === 1 ? '' : 's'}: ${shown.join(
        ', ',
      )}${extra > 0 ? ` +${extra}` : ''}`;
    }
    return variantKeyPreview === 'default' ? null : humanizeVariantKey(variantKeyPreview);
  }, [selectedSizes, variantKeyPreview]);
  const watchedItemName = watch('name');
  const groupNamePreview =
    linkedGroup?.name ?? (watchedItemName?.trim() ? watchedItemName.trim() : null);

  const [lookingUp, setLookingUp] = React.useState(false);

  // Public-catalog visibility — independent of RHF (not part of the item
  // schema); persisted via setItemPublicVisibilityAction after the item save
  // resolves, same pattern as tags below. Edit mode + permission only.
  const showPublicVisibility = isEdit && canManagePublicVisibility;
  const [publicVisibility, setPublicVisibility] =
    React.useState<ItemPublicVisibility>(initialPublicVisibility);
  // Public-facing display name/description (0261 columns). Kept as plain
  // strings for the inputs; normalized to trimmed-or-null at submit so the
  // stored value matches what the public loader expects (NULL = fall back
  // to the internal name / no description).
  const [publicDisplayName, setPublicDisplayName] = React.useState<string>(
    initialPublicDisplayName ?? '',
  );
  const [publicDescription, setPublicDescription] = React.useState<string>(
    initialPublicDescription ?? '',
  );

  // Tag selection — independent of RHF because tags don't live on the
  // inventory_items row; they're persisted to item_tags via a separate
  // server action after the item save resolves.
  const [selectedTagIds, setSelectedTagIds] = React.useState<Set<string>>(
    () => new Set(initialTagIds),
  );
  const initialTagIdsKey = React.useMemo(
    () => [...initialTagIds].sort().join(','),
    [initialTagIds],
  );
  // Re-seed when the parent edit page revalidates and ships a new
  // initialTagIds prop (e.g. the user edits tags elsewhere and comes
  // back). Stable initialTagIds reference on the same value won't
  // re-trigger thanks to the join-string memo.
  React.useEffect(() => {
    setSelectedTagIds(new Set(initialTagIds));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTagIdsKey]);
  function toggleTag(id: string) {
    touchedRef.current = true;
    setSelectedTagIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleIsbnDetected(isbn: string) {
    touchedRef.current = true;
    // The scan succeeded — surface the value immediately and keep it
    // populated whether or not the metadata lookup finds anything.
    // Educational/textbook publishers (HMH, Pearson, McGraw-Hill, etc.)
    // often aren't in Google Books or Open Library, so a miss is common.
    setValue('barcode', isbn, { shouldDirty: true });
    // Non-book items just want the barcode populated. Skip the books
    // lookup so we don't toast "ISBN not found" for a regular UPC.
    if (!isBook) {
      toast.success(`Barcode ${isbn} captured.`);
      return;
    }
    setLookingUp(true);
    try {
      const res = await fetch(`/api/books/lookup?isbn=${encodeURIComponent(isbn)}`);
      if (!res.ok) {
        toast.message(`ISBN ${isbn} saved`, {
          description:
            "We couldn't find this ISBN in any of our catalog sources — type the title and author below.",
        });
        return;
      }
      const data = (await res.json()) as {
        title: string | null;
        authors: string[];
        description: string | null;
        grade: string | null;
      };
      if (data.title) setValue('name', data.title, { shouldDirty: true });
      if (data.description)
        setValue('description', data.description.slice(0, 5000), { shouldDirty: true });
      if (data.authors.length > 0) setAuthor(data.authors.join(', '));
      // Only prefill grade when the user hasn't already set one — avoid
      // clobbering a manual choice if they re-scan an ISBN.
      if (data.grade && !grade) setGrade(data.grade);
      toast.success('Book details filled in from ISBN lookup.');
    } catch (e) {
      // Never the browser's own words ("Failed to fetch", "Load failed"): a
      // request that got no answer says the server could not be reached (B107,
      // C21); any other failure keeps this sentence.
      toast.error(
        isNoAnswer(e)
          ? SERVER_UNREACHABLE_COPY
          : "Couldn't look up this ISBN. Check your network and try again.",
      );
    } finally {
      setLookingUp(false);
    }
  }

  // Non-book UPC enrichment — fills name/description/modelNumber from
  // the upc-lookup chain (UPCitemdb + Gemini description-only). Books
  // already have their own ISBN flow via handleIsbnDetected above; this
  // is purely for the "regular product" path.
  async function handleUpcLookup() {
    touchedRef.current = true;
    const code = (watch('barcode') ?? '').trim();
    if (!code) {
      toast.error('Type or scan a barcode first, then click Lookup.');
      return;
    }
    setLookingUp(true);
    try {
      const res = await fetch(`/api/v1/items/upc-lookup?upc=${encodeURIComponent(code)}`);
      if (res.status === 404) {
        toast.message(`UPC ${code} not found`, {
          description:
            "We couldn't find this product in our external sources. Fill the rest in by hand.",
        });
        return;
      }
      if (!res.ok) {
        toast.error('Lookup failed. Check your network and try again.');
        return;
      }
      const data = (await res.json()) as {
        source: string;
        existsInInventory: boolean;
        itemId?: string;
        enrichment: {
          name: string;
          description: string | null;
          brand: string | null;
          modelNumber: string | null;
          imageUrl: string | null;
        };
      };
      if (data.existsInInventory) {
        toast.message('Already in inventory', {
          description: `This barcode is already on "${data.enrichment.name}". Open that item to edit it.`,
        });
        return;
      }
      if (data.enrichment.name) setValue('name', data.enrichment.name, { shouldDirty: true });
      if (data.enrichment.description)
        setValue('description', data.enrichment.description.slice(0, 5000), {
          shouldDirty: true,
        });
      if (data.enrichment.modelNumber)
        setValue('modelNumber', data.enrichment.modelNumber, { shouldDirty: true });
      toast.success(
        data.source === 'ai-fallback'
          ? 'Found it. Description was AI-generated — review before saving.'
          : 'Product details filled in.',
      );
    } catch (e) {
      // Same rule as the ISBN lookup: never the browser's own words.
      toast.error(isNoAnswer(e) ? SERVER_UNREACHABLE_COPY : "Couldn't look up that UPC.");
    } finally {
      setLookingUp(false);
    }
  }

  const watchedWarehouseId = watch('warehouseId') ?? forcedWarehouseId ?? null;
  const watchedCharterId = watch('charterId') ?? null;
  const charterById = React.useMemo(() => new Map(charters.map((c) => [c.id, c.name])), [charters]);
  // Every charter the chosen warehouse links, at any status.
  const linkedCharterIds = React.useMemo(
    () =>
      new Set(
        watchedWarehouseId
          ? warehouseCharters
              .filter((wc) => wc.warehouse_id === watchedWarehouseId)
              .map((wc) => wc.charter_id)
          : [],
      ),
    [warehouseCharters, watchedWarehouseId],
  );
  // The ones offered for a new pick: linked AND active (in `charters`). An
  // archived or inactive charter keeps its links, but new stock is not tagged
  // to it (S44), as the database refuses a non-active charter for a new
  // order; it used to be offered here under its id.
  const offeredCharters = React.useMemo(
    () =>
      [...linkedCharterIds]
        .flatMap((id) => {
          const name = charterById.get(id);
          return name === undefined ? [] : [{ id, name }];
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    [linkedCharterIds, charterById],
  );
  const offeredCharterIds = React.useMemo(
    () => new Set(offeredCharters.map((c) => c.id)),
    [offeredCharters],
  );

  // If the warehouse changes and the current charter no longer fits, clear it.
  //
  // Except a record's OWN charter when editing, on its own warehouse (B26) or
  // on any warehouse that links it, whatever its status (S44). This used to
  // run on load too, so a record whose charter its warehouse no longer lists
  // (an admin unlinked it after the record got it) opened showing Generic,
  // and saving any other field sent Generic and took the record's charter
  // away. That charter now shows as the record's own (`keptCharters`) and is
  // sent back unchanged; the server checks the pair only when the charter or
  // the warehouse changes. A record whose charter has been archived keeps it
  // the same way, also on a move to another warehouse that links it.
  const loadedPlacementRef = React.useRef({
    warehouseId: watchedWarehouseId,
    charterId: watchedCharterId,
  });
  const ownCharterId = isEdit ? loadedPlacementRef.current.charterId : null;
  const onOwnWarehouse = isEdit && watchedWarehouseId === loadedPlacementRef.current.warehouseId;
  const ownCharterKeptHere =
    ownCharterId !== null && (linkedCharterIds.has(ownCharterId) || onOwnWarehouse);
  // Nor when the page's pair list stopped at the lookup ceiling (B47): a pair
  // missing from a cut list may exist, so clearing would change the record's
  // charter from part of the list. The charter stays, and the server checks
  // the pair on save (it refuses one the warehouse does not service).
  React.useEffect(() => {
    if (!watchedCharterId || offeredCharterIds.has(watchedCharterId)) return;
    if (watchedCharterId === ownCharterId && ownCharterKeptHere) return;
    if (warehouseChartersCapped) return;
    setValue('charterId', null);
  }, [
    watchedCharterId,
    offeredCharterIds,
    ownCharterId,
    ownCharterKeptHere,
    warehouseChartersCapped,
    setValue,
  ]);

  // What the list shows besides Generic and the offered charters: the
  // record's own charter where it is kept and not offered, so it shows by
  // name and can be picked back after another pick; and, with a cut pair
  // list (B47), whatever charter is kept and not offered. Never an id: a
  // name from the active list or `recordCharter`, else "This record's
  // charter".
  const recordCharterWords = `This record's ${charterLabel.toLowerCase()}`;
  const keptCharters: Array<{ id: string; name: string }> = [];
  if (
    ownCharterId &&
    !offeredCharterIds.has(ownCharterId) &&
    (ownCharterKeptHere || (warehouseChartersCapped && watchedCharterId === ownCharterId))
  ) {
    const read =
      recordCharter && recordCharter.id.toLowerCase() === ownCharterId.toLowerCase()
        ? recordCharter
        : null;
    const listedName = charterById.get(ownCharterId);
    const name = listedName ?? (read?.name.trim() || null);
    const status = listedName !== undefined ? 'active' : (read?.status ?? null);
    keptCharters.push({
      id: ownCharterId,
      name:
        // Its own warehouse no longer links it (B26); a cut pair list cannot
        // tell (B47), and the save checks.
        !linkedCharterIds.has(ownCharterId) && !warehouseChartersCapped
          ? `${name ?? recordCharterWords} (not linked to this ${warehouseLabel.toLowerCase()})`
          : name === null
            ? recordCharterWords
            : status === 'archived' || status === 'inactive'
              ? `${name} (${status})`
              : name,
    });
  }
  if (
    warehouseChartersCapped &&
    watchedCharterId &&
    !offeredCharterIds.has(watchedCharterId) &&
    watchedCharterId !== keptCharters[0]?.id
  ) {
    keptCharters.push({
      id: watchedCharterId,
      name: charterById.get(watchedCharterId) ?? recordCharterWords,
    });
  }

  /**
   * Uploads the staged photos to one item. What became of each photo is
   * returned, each one not added with its own sentence, for the item's page
   * to show under its uploader (lab walk 6, W6-F2): never a toast of its own,
   * which the summary toast was drawn over.
   */
  async function uploadStagedImages(itemId: string) {
    const results: PhotoResult[] = [];
    if (staged.length === 0) return { uploaded: 0, failed: 0, results };
    setUploadingImages(true);
    // Byte-weighted progress over the staged originals. The denominator is
    // fixed up front so the percentage cannot travel backwards as each file
    // finishes compressing - see lib/upload-with-progress.ts.
    const batch = new BatchProgress(
      staged
        .map((item, i) => (item ? { key: `${i}`, weight: item.file.size } : null))
        .filter((e): e is { key: string; weight: number } => e !== null),
    );
    setUploadPercent(0);
    const publishProgress = () => setUploadPercent(batch.percent);
    let uploaded = 0;
    let failed = 0;
    try {
      for (let i = 0; i < staged.length; i++) {
        const item = staged[i];
        if (!item) continue;
        const progressKey = `${i}`;
        try {
          // Generate master + thumb + LQIP from a single decode. Same
          // helper the item-detail uploader uses so create-flow uploads
          // populate the same thumb_path + lqip columns and get the
          // same instant-thumb / blur-placeholder treatment in lists.
          const { master, thumbBlob, lqip } = await compressImageVariants(item.file);
          const ext = (master.name.split('.').pop() ?? 'jpg').toLowerCase();
          const presign = await createImageUploadAction({ itemId, fileExt: ext });
          if (!presign.ok) {
            failed++;
            results.push({
              name: item.file.name,
              outcome: 'refused',
              sentence: presign.error.message,
            });
            continue;
          }
          // XHR, not fetch(): fetch() reports no upload progress whatsoever, so
          // any percentage over it would be fabricated. Progress comes from the
          // master only - the thumb is a rounding error beside it.
          const [masterRes, thumbRes] = await Promise.all([
            uploadWithProgress({
              url: presign.data.signedUrl,
              body: master,
              contentType: master.type,
              headers: { 'x-upsert': 'true' },
              onProgress: ({ loaded, total }) => {
                batch.set(progressKey, total > 0 ? loaded / total : 0);
                publishProgress();
              },
            }),
            thumbBlob
              ? uploadWithProgress({
                  url: presign.data.thumbSignedUrl,
                  body: thumbBlob,
                  // The blob's OWN type: the canvas decides what these bytes are
                  // (WebP; JPEG or PNG on Safari). Labelling them by hand is how
                  // PNG thumbnails were stored as image/webp.
                  contentType: thumbBlob.type || VARIANT_MIME,
                  headers: { 'x-upsert': 'true' },
                })
              : Promise.resolve(null),
          ]);
          if (!masterRes.ok) {
            // Settled as failed, so this file keeps the fraction it reached and
            // the batch can never read 100% with a failure in it.
            batch.settle(progressKey, false);
            publishProgress();
            failed++;
            results.push({
              name: item.file.name,
              outcome: 'unsent',
              sentence: `Couldn't upload "${item.file.name}". Check your network and try again.`,
            });
            continue;
          }
          batch.settle(progressKey, true);
          publishProgress();
          const thumbOk = thumbRes ? thumbRes.ok : false;
          const record = await recordImageAction({
            itemId,
            storagePath: presign.data.path,
            thumbPath: thumbOk ? presign.data.thumbPath : null,
            lqip,
            isFirst: i === 0,
          });
          if (record.ok) {
            uploaded++;
            results.push({ name: item.file.name, outcome: 'added' });
          } else {
            // The server's own sentence for this photo (a refusal, a limit), so
            // the person is told why it was not added, not only that it failed.
            failed++;
            results.push({
              name: item.file.name,
              outcome: 'refused',
              sentence: record.error.message,
            });
          }
        } catch (e) {
          // The redirect to sign-in is already under way: stop and say nothing.
          if (isControlFlow(e)) throw e;
          // No answer came back for this photo (B40). The item is saved, so the
          // form goes on to its page, which shows this sentence under its uploader.
          batch.settle(progressKey, false);
          publishProgress();
          failed++;
          results.push({
            name: item.file.name,
            outcome: 'unsent',
            sentence: `Couldn't upload "${item.file.name}". Check your network and try again.`,
          });
        }
      }
    } finally {
      setUploadingImages(false);
      setUploadPercent(null);
    }
    return { uploaded, failed, results };
  }

  /**
   * A refused create or edit that is the server's new-rack question opens the
   * question (true). Any other refusal closes it (false), and the caller says
   * the refusal as it always has.
   */
  function askNewRack(error: ActionError, target: 'rack' | 'bin'): boolean {
    const detail = newRackQuestion(error);
    setRackQuestion(detail ? { detail, target } : null);
    return detail !== null;
  }

  async function submitItem(values: CreateItemInput, answer: NewRackAnswer = {}) {
    // SPORTS_SUBCATEGORY_REQUIRED — fast, kind failure. The server enforces
    // this too (resolveTrackingProfile throws on an unresolved subcategory
    // key, and CategoriesService never assigns items to a bare Sports root),
    // but catching it here avoids a round trip for the common mis-click.
    if (!isEdit && isSportsRootMissingSubcategory) {
      toast.error(SPORTS_ERROR_META.SPORTS_SUBCATEGORY_REQUIRED.title, {
        description: SPORTS_ERROR_META.SPORTS_SUBCATEGORY_REQUIRED.explanation,
      });
      return;
    }

    // ── The sports payload, shared by BOTH create paths ──────────────────────
    // Computed HERE, above the sized-variant branch, because that branch
    // returns early: a sized sports category (shoes — the canonical case) used
    // to leave through it before any of this ran, so the grouping preview
    // promised a product group and nothing was ever saved.
    //
    // Create-only. Task 18's linking tool is where an EXISTING item's group
    // changes. `productGroup.name` defaults to the item's own name: there is no
    // separate "product group name" input in Add Item, so the first variant
    // created names its group after itself; renaming/merging groups is the
    // product-groups admin surface.
    const sportsActive = !isEdit && sportsEnabled && profile != null;
    // No group at all on the rentals page (see `sportsGrouping`).
    const sportsGroupPayload = sportsGrouping
      ? linkedGroup
        ? // The user explicitly clicked "Use this group".
          { groupId: linkedGroup.id }
        : {
            productGroup: {
              name: values.name,
              categoryId: values.categoryId ?? null,
              brand: sportsGroupFields.brand.trim() || undefined,
              model: sportsGroupFields.model.trim() || undefined,
              styleNumber: sportsGroupFields.styleNumber.trim() || undefined,
              colorway: sportsGroupFields.colorway.trim() || undefined,
              team: sportsGroupFields.team.trim() || undefined,
              league: sportsGroupFields.league.trim() || undefined,
              season: sportsGroupFields.season.trim() || undefined,
              homeAway: sportsGroupFields.homeAway || undefined,
              color: sportsGroupFields.color.trim() || undefined,
              defaultCountingUnit: countingUnit,
            },
          }
      : {};
    // The override is a plain form value on the single-item path (it is a
    // `createItemSchema` field), so it only has to be forwarded explicitly on
    // the sized path. Gated on `sportsActive` for the same reason the control
    // is: the server refuses it anyway, this just never sends it.
    const sportsModeOverridePayload =
      sportsGrouping && values.trackingModeOverride
        ? { trackingModeOverride: values.trackingModeOverride }
        : {};

    // Sized-variant create path. Triggered only when the chosen
    // category has supports_sizes = true AND the user picked at least
    // one size on a new item. Bulk inserts one row per size, then
    // routes back to the Inventory list (each variant gets its own
    // detail page so a single-item redirect would be wrong).
    const selectedCategoryAtSubmit = categories.find((c) => c.id === values.categoryId);
    if (
      !isEdit &&
      !isRentalFixed &&
      selectedCategoryAtSubmit?.supports_sizes &&
      selectedSizes.length > 0
    ) {
      if (!values.categoryId || !values.warehouseId) {
        toast.error('Pick a category and warehouse before saving variants.');
        return;
      }
      // DECOMPOSE before sending — see the edit branch below for why. A
      // near-match picked in the new-rack question stands in for the typed rack.
      const sizedRack = normalizeRackFields(answer.rack ?? { number: rackNumber, row: rackRow });
      const num = sizedRack.number;
      const row = num ? (sizedRack.row ?? '').toUpperCase() : '';
      const composedBin = formatRackLabel({ number: num, row }) || null;
      const sizedRun = bulkCreateSizedVariantsAction({
        baseName: values.name,
        baseSku: values.sku?.trim() || null,
        baseBarcode: values.barcode?.trim() || null,
        description: values.description?.trim() || null,
        categoryId: values.categoryId,
        supplierId: values.supplierId ?? null,
        warehouseId: values.warehouseId,
        charterId: values.charterId ?? null,
        primaryLocationId: values.primaryLocationId ?? null,
        binLocation: composedBin,
        rackNumber: num || null,
        rackRow: row || null,
        retailPrice: values.retailPrice,
        unitCost: values.unitCost,
        reorderPoint: values.reorderPoint,
        reorderQuantity: values.reorderQuantity,
        unitOfMeasure: values.unitOfMeasure?.trim() || undefined,
        // Per-org custom fields entered in the "Additional fields" section apply
        // to every variant. The service strips reserved keys + runs the
        // authoritative required-field gate, so this path no longer silently
        // drops them. Pass undefined when empty to keep the payload lean.
        customFields: Object.keys(customFieldValues).length > 0 ? customFieldValues : undefined,
        variants: selectedSizes,
        // Sports: the group the preview promised, plus the attributes that are
        // shared by the whole run. `variantSize` / `variantSizeSystem` are NOT
        // sent — the size is per-row (`variants[].size`) and the system is
        // derived server-side from the category's size scale, so a client
        // cannot choose which physical stock these rows merge with.
        ...sportsGroupPayload,
        ...sportsModeOverridePayload,
        ...(sportsActive
          ? {
              // One jersey number across M and XL is the point (regression R3).
              jerseyNumber: values.jerseyNumber || undefined,
              playerName: values.playerName || undefined,
              variantWidth: values.variantWidth || undefined,
              variantFit: values.variantFit || undefined,
              variantColor: values.variantColor || undefined,
            }
          : {}),
        // Only after the person said yes to creating the run's new rack.
        ...(answer.confirmNewRack ? { confirmNewRack: true } : {}),
      });
      let res: Awaited<typeof sizedRun>;
      try {
        res = await sizedRun;
      } catch (e) {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return;
        // No answer came back, and the sizes may have been created (B40).
        toast.error(
          requestUnconfirmedMessage(
            e,
            'the sizes were created',
            isBook ? 'the Books list' : 'the Items list',
          ),
        );
        return;
      }
      if (!res.ok) {
        if (askNewRack(res.error, 'rack')) return;
        if (isOpeningStockSaved(res.error)) {
          // The sizes WERE saved, with zero on hand: each still gets its copy
          // of the staged photos (as a saved run does, below), then the
          // server's sentence and the list.
          setRackQuestion(null);
          if (staged.length > 0) {
            for (const variantId of openingStockSavedIds(res.error)) {
              const r = await uploadStagedImages(variantId);
              handPhotoResultsTo(variantId, r.results);
            }
          }
          savedRef.current = true;
          toast.error(res.error.message, { duration: 15000 });
          onDone?.();
          router.push(
            resolveListReturnHref(isBook ? '/dashboard/books' : '/dashboard/inventory', returnHref),
          );
          return;
        }
        reportSaveError(res.error);
        return;
      }
      setRackQuestion(null);

      // Photo upload for the sized-bulk flow. The single-item path
      // below at line ~512 only handles `res.data.id`; this branch
      // returned early before the fix and silently dropped any
      // staged photos. Storage paths are item-scoped (per
      // ItemImagesService.createUploadUrl), so each variant needs
      // its own copy — there's no shared-storage shortcut without a
      // schema change. We loop variants and upload N×M times.
      const createdIds = res.data.ids ?? [];
      let totalUploaded = 0;
      let totalFailed = 0;
      if (staged.length > 0 && createdIds.length > 0) {
        for (const variantId of createdIds) {
          const r = await uploadStagedImages(variantId);
          totalUploaded += r.uploaded;
          totalFailed += r.failed;
          // Each variant's page shows its own photos' results under its uploader.
          handPhotoResultsTo(variantId, r.results);
        }
      }

      const expected = staged.length * createdIds.length;
      if (expected === 0) {
        toast.success(`Created ${res.data.created} variant${res.data.created === 1 ? '' : 's'}.`);
      } else if (totalFailed === 0) {
        toast.success(
          `Created ${res.data.created} variants with ${staged.length} photo${staged.length === 1 ? '' : 's'} each.`,
        );
      } else {
        toast.warning(
          `Created ${res.data.created} variants. ${totalUploaded} of ${expected} photo uploads succeeded — ${totalFailed} failed. Open a variant to see why, under Images.`,
        );
      }
      // A SEPARATE toast rather than another branch of the tree above: photos
      // and put-away are independent failures that can happen together, and
      // folding them into one sentence would make the four-way combination
      // unreadable. This one also outlives the others deliberately — it is the
      // only one that sends someone to a physical shelf.
      if (res.data.placementFailed) {
        toast.warning(
          placementWarningMessage(
            `Created ${res.data.created} variant${res.data.created === 1 ? '' : 's'}`,
            res.data.placementFailed,
          ),
          { duration: 10000 },
        );
      }
      onDone?.();
      // Honor the live list URL the user came from (page, search,
      // filters, sort) so they don't get bounced to page 1.
      // resolveListReturnHref reads sessionStorage written by the
      // list table on every render.
      router.push(
        resolveListReturnHref(isBook ? '/dashboard/books' : '/dashboard/inventory', returnHref),
      );
      return;
    }

    // Merge custom fields before submit. Books get the book_* prefix
    // for rack/crate; everything else uses the neutral rack_* keys.
    // Empty fields are omitted so we don't overwrite an existing value
    // with an empty string on edit.
    const mergedValues = isBook
      ? {
          ...values,
          // A book's stock is placed by its Bin / shelf label, so that is the
          // box a near-match picked in the new-rack question replaces.
          ...(answer.bin !== undefined ? { binLocation: answer.bin } : {}),
          itemType: 'book' as const,
          // composeBookCustomFields strips every form-owned key (rack/crate/
          // grade/author) up front, then re-adds only the ones still set — so
          // clearing a field (e.g. switching the crate color to "No crate")
          // actually removes it instead of the old value sticking via the
          // spread merge. Generic per-org custom fields can never collide with
          // a reserved key (the action + service reject that at definition
          // time), so the dedicated inputs never fight a generic input.
          customFields: composeBookCustomFields({
            existing: values.customFields as Record<string, unknown> | null | undefined,
            customFieldDefKeys: customFieldDefs.map((d) => d.fieldKey),
            customFieldValues,
            author,
            rackNumber,
            rackRow,
            crateColor,
            crateNumber,
            grade,
          }),
        }
      : (() => {
          // DECOMPOSE: the rack-number input is free text and a warehouse user
          // types the label they read off the shelf ("22-B"). Storing that
          // whole label in rack_number with a NULL rack_row is what made items
          // invisible to their own rack filter on 2026-07-23 — the parser
          // splits it into ("22","B") instead of rejecting the input.
          // A near-match picked in the new-rack question stands in for the
          // typed rack.
          const itemRack = normalizeRackFields(answer.rack ?? { number: rackNumber, row: rackRow });
          const num = itemRack.number;
          const row = num ? (itemRack.row ?? '').toUpperCase() : '';
          // Explicitly delete rack keys before re-adding so emptying
          // the inputs on edit actually clears the stored value
          // instead of being preserved by the spread merge.
          const baseCf = { ...(values.customFields ?? {}) } as Record<string, unknown>;
          delete baseCf.rack_number;
          delete baseCf.rack_row;
          // Drop every defined custom-field key first so clearing an input on
          // edit actually removes the stored value.
          for (const def of customFieldDefs) delete baseCf[def.fieldKey];
          // Auto-derive bin_location from rack so order pick + cycle-
          // count flows that read bin_location keep working. Format
          // matches the human label users would type: '38-A' or '38'.
          // When the user clears the rack inputs we explicitly null
          // out binLocation so the change can propagate — previously
          // the `?? values.binLocation` fallback prevented clearing.
          const composedBin = num ? (row ? `${num}-${row}` : num) : null;
          // Only touch bin_location when the rack subsystem is actually in
          // play this session: rack number is set now, OR it started set
          // and the user just cleared it. If rack was never set (the
          // common case for items whose bin_location was set manually, by
          // CSV import, or by put-away stamping — there's no visible bin
          // input for non-book items, only rack number/row), leave
          // binLocation OUT of the patch entirely so an unrelated edit
          // (e.g. reorder point) can't silently wipe an existing label.
          // Data-loss bug fixed in Movement/Activity P3 task 3.
          const rackEngaged = num !== '' || initialRackNumberRef.current.trim() !== '';
          const { binLocation: _droppedBinLocation, ...valuesSansBin } = values;
          return {
            ...valuesSansBin,
            ...(rackEngaged ? { binLocation: composedBin } : {}),
            customFields: {
              ...baseCf,
              ...customFieldValues,
              ...(num ? { rack_number: num } : {}),
              ...(row ? { rack_row: row } : {}),
            },
          };
        })();
    // When isRentalFixed is true, inject is_rental=true into the payload
    // so the item is classified as a rental asset regardless of form state.
    // A rental create also never carries a group id (see `sportsGrouping`).
    const rentalValues = isRentalFixed
      ? { ...mergedValues, isRental: true, ...(isEdit ? {} : { groupId: null }) }
      : mergedValues;
    // `trackingModeOverride` already rides `values` here (it is a
    // createItemSchema field); only the group needs merging in.
    const finalValues = { ...rentalValues, ...sportsGroupPayload };
    // An edit sends the SKU only when the editor changed it (Ungroup test
    // stage, walk W8, D4). The server treats any SKU in the patch that differs
    // from the record's as a SKU edit (and re-keys every record that shares
    // it), so a form opened before an Ungroup in another tab, saved without
    // touching the SKU, used to move the split record back to its old SKU.
    // The same rule as the rack label above: an untouched field stays out.
    const loadedSku = (defaults?.sku ?? '').trim();
    const { sku: formSku, ...valuesSansSku } = finalValues as typeof finalValues & { sku?: string };
    const editFields = isEdit && (formSku ?? '').trim() === loadedSku ? valuesSansSku : finalValues;
    // An emptied number box that held the row's number clears it (the schema
    // reads an empty box as "no change"; clearsStoredJerseyNumber).
    // The same for an emptied Size box that held a size (N42).
    const editValues = isEdit
      ? {
          ...editFields,
          ...(clearsStoredJerseyNumber(defaults?.jerseyNumber, getValues('jerseyNumber'))
            ? { jerseyNumber: null }
            : {}),
          ...(clearsStoredSize(defaults?.variantSize, getValues('variantSize'))
            ? { variantSize: null }
            : {}),
        }
      : editFields;
    const action =
      isEdit && defaults?.id
        ? // The third argument only after the person said yes to creating the
          // edit's new rack; an ordinary save calls the action exactly as before.
          answer.confirmNewRack
          ? updateItemAction(defaults.id, editValues as UpdateItemInput, { confirmNewRack: true })
          : updateItemAction(defaults.id, editValues as UpdateItemInput)
        : createItemAction({
            ...(finalValues as CreateItemInput),
            // Only after the person said yes to creating the item's new rack.
            ...(answer.confirmNewRack ? { confirmNewRack: true } : {}),
          });
    let res: Awaited<typeof action>;
    try {
      res = await action;
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back (B40). The save may have landed before the answer
      // was lost, so the person looks first, on an edit as on a create.
      toast.error(
        isEdit
          ? requestUnconfirmedMessage(
              e,
              isBook ? 'this book was saved' : 'the item was saved',
              isBook ? 'this book' : 'the item',
            )
          : requestUnconfirmedMessage(
              e,
              isBook ? 'this book was created' : 'the item was created',
              isBook ? 'the Books list' : 'the Items list',
            ),
      );
      return;
    }
    // A create that SAVED the item but did not record its opening quantity
    // (the server's 'opening_stock_not_recorded' conflict names the one id).
    // The item exists, so every step after a save below runs for it; what
    // differs is the end: the server's sentence, and the saved record.
    let savedAtZero: ActionError | null = null;
    let itemId: string;
    if (!res.ok) {
      if (askNewRack(res.error, isBook ? 'bin' : 'rack')) return;
      const zeroId = isEdit ? null : openingStockSavedId(res.error);
      if (!zeroId) {
        reportSaveError(res.error);
        return;
      }
      savedAtZero = res.error;
      itemId = zeroId;
    } else {
      itemId = res.data.id;
    }
    setRackQuestion(null);

    // Persist the tag selection to item_tags. Done after the item
    // save resolves so we have a guaranteed item id (creates only get
    // one back from the action). A failure here is non-fatal — the
    // item itself was already saved, so we surface a toast and let
    // the user retry from the tags row instead of rolling back the
    // whole submit.

    // Product analytics (no-op until PostHog is configured).
    if (!isEdit) {
      capture('item_created', { is_book: isBook, is_rental: isRentalFixed });
    }

    const initialKey = [...initialTagIds].sort().join(',');
    const selectedKey = [...selectedTagIds].sort().join(',');
    if (tags.length > 0 && (!isEdit || initialKey !== selectedKey)) {
      try {
        const tagRes = await setItemTagsAction(itemId, [...selectedTagIds]);
        if (!tagRes.ok) {
          toast.warning(`Item saved, but tags couldn't be updated: ${tagRes.error.message}`);
        }
      } catch (e) {
        if (isControlFlow(e)) return;
        toast.warning(itemSavedButCopy('its tags'));
      }
    }

    // Public-catalog visibility rides the same post-save pattern as tags:
    // the item row is already saved, so a failure here surfaces as a
    // warning + retry instead of rolling the whole submit back.
    if (showPublicVisibility && publicVisibility !== initialPublicVisibility) {
      try {
        const visRes = await setItemPublicVisibilityAction({
          itemId,
          visibility: publicVisibility,
        });
        if (!visRes.ok) {
          toast.warning(
            `Item saved, but public visibility couldn't be updated: ${visRes.error.message}`,
          );
        }
      } catch (e) {
        if (isControlFlow(e)) return;
        toast.warning(itemSavedButCopy('its public visibility'));
      }
    }

    // Public display name/description ride the same post-save pattern.
    // Normalize both sides to trimmed-or-null before comparing so retyping
    // the same value (or adding trailing whitespace) doesn't fire a write.
    if (showPublicVisibility) {
      const nextDisplayName = publicDisplayName.trim() || null;
      const nextDescription = publicDescription.trim() || null;
      const prevDisplayName = (initialPublicDisplayName ?? '').trim() || null;
      const prevDescription = (initialPublicDescription ?? '').trim() || null;
      if (nextDisplayName !== prevDisplayName || nextDescription !== prevDescription) {
        try {
          const displayRes = await setItemPublicDisplayAction({
            itemId,
            publicDisplayName: nextDisplayName,
            publicDescription: nextDescription,
          });
          if (!displayRes.ok) {
            toast.warning(
              `Item saved, but the public display fields couldn't be updated: ${displayRes.error.message}`,
            );
          }
        } catch (e) {
          if (isControlFlow(e)) return;
          toast.warning(itemSavedButCopy('its public details'));
        }
      }
    }

    // Photo uploads are only staged in the create flow; edit flow uses the
    // ImageUploader on the item detail page directly against an existing id.
    if (!isEdit && staged.length > 0) {
      const { uploaded, failed, results } = await uploadStagedImages(itemId);
      if (failed > 0) {
        // The page this form goes to next shows each photo not added, with its
        // sentence, under its uploader; the toast only counts and points there.
        handPhotoResultsTo(itemId, results);
        toast.warning(`Item created. ${photoResultsToast(results, 'Images below').text}`);
      } else {
        savedRef.current = true;
        // Saved with zero on hand: the server's sentence below is the word on
        // this save, never a plain "created".
        if (!savedAtZero) {
          toast.success(`Item created with ${uploaded} photo${uploaded === 1 ? '' : 's'}.`);
        }
      }
    } else {
      savedRef.current = true;
      if (!savedAtZero) toast.success(isEdit ? 'Item updated.' : 'Item created.');
    }
    if (savedAtZero) {
      // The sentence says where to set the quantity, so the person is taken
      // to the saved record itself (a rental item: its rental catalog page),
      // never back to a list.
      toast.error(savedAtZero.message, { duration: 15000 });
      onDone?.();
      const zeroBase = isRentalFixed
        ? '/dashboard/rentals/items'
        : isBook
          ? '/dashboard/books'
          : '/dashboard/inventory';
      router.push(`${zeroBase}/${itemId}`);
      return;
    }
    if (!res.ok) return;
    // Independent of the photo outcome, and now set on BOTH paths. The edit
    // path used to be unable to produce this — setting a rack here relabelled
    // the item and left its stock where it was — which is precisely the bug
    // fixed on 2026-08-20. Reading it on create only would re-hide the failure
    // the fix exists to surface.
    //
    // `count: 1` because a single-item save places exactly one item; the shared
    // message builder uses it to choose between "its stock" and "the stock for
    // N of them", and the size-run twin above is the caller that passes more.
    const placementFailed = (res.data as { placementFailed?: { rackName: string; count?: number } })
      .placementFailed;
    // See the size-run twin above for why this is its own toast rather than
    // another branch of the photo tree.
    if (placementFailed) {
      toast.warning(
        placementWarningMessage(isEdit ? 'Item saved' : 'Item created', {
          rackName: placementFailed.rackName,
          count: placementFailed.count ?? 1,
        }),
        { duration: 10000 },
      );
    }

    onDone?.();
    if (returnHref) {
      // Edit page passes a `returnHref` so saving bounces the user
      // back to the list URL they came from — preserves the search /
      // filter / sort / page they had typed. Both create + edit
      // honor the param when it's present. resolveListReturnHref
      // upgrades a bare list URL or detail-page returnHref to the
      // sessionStorage-cached list URL when one is available — fixes
      // the case where the user enters the edit page without a full
      // `?return=` chain (direct URL, autocomplete, cmd-click, etc).
      router.push(
        resolveListReturnHref(isBook ? '/dashboard/books' : '/dashboard/inventory', returnHref),
      );
    } else if (!isEdit) {
      // Rental items redirect to the rental-catalog item detail; regular
      // items redirect to the inventory item detail.
      const detailBase = isRentalFixed ? '/dashboard/rentals/items' : '/dashboard/inventory';
      router.push(`${detailBase}/${itemId}`);
    } else {
      router.refresh();
    }
  }

  const onSubmit = handleSubmit((values) => submitItem(values), onInvalidSubmit);

  /**
   * Save again with the person's answer to the server's new-rack question.
   * The answer belongs to this one save: an ordinary submit after it answers
   * nothing, so a rack typed later is asked about again.
   */
  function answerRackQuestion(answer: NewRackAnswer) {
    void handleSubmit(
      (values) => submitItem(values, answer),
      () => {
        setRackQuestion(null);
        onInvalidSubmit();
      },
    )();
  }

  /** "Use 17-B instead": save onto the existing rack, and show it in its box. */
  function saveOntoSuggestion(label: string) {
    if (rackQuestion?.target === 'bin') {
      setValue('binLocation', label);
      answerRackQuestion({ bin: label });
      return;
    }
    const rack = rackFieldsFromLabel(label);
    setRackNumber(rack.number);
    setRackRow(rack.row);
    answerRackQuestion({ rack });
  }

  // The form, and beside it (outside the form, so the review's inputs never
  // count as unsaved work here) the Group them review and the new-rack
  // question.
  const formElement = (
    <form
      onSubmit={onSubmit}
      // Any edit in any control (native inputs bubble change; Radix selects
      // dispatch one through their hidden native control) marks the form as
      // holding unsaved work. See useUnsavedWork below.
      onChangeCapture={() => {
        touchedRef.current = true;
      }}
      // ...and a change event is NOT the only way this form changes. Tags and
      // size chips are buttons; Generate SKU, the barcode scanner and the two
      // lookups write through setValue(). None of those fire `change`, so a
      // form filled entirely by scanning and tapping read as untouched and
      // "Refresh to update" reloaded over it without asking. Any control the
      // person operates counts, except the submit button itself. React events
      // bubble through portals, so popover and dialog content is covered.
      onClickCapture={(e) => {
        const control = (e.target as HTMLElement).closest<HTMLElement>(
          'button, [role="option"], [role="checkbox"], [role="switch"], [role="radio"], [role="menuitemcheckbox"]',
        );
        if (control && (control as HTMLButtonElement).type !== 'submit') touchedRef.current = true;
      }}
      // The form's own width decides its layout (DESIGN-SPEC 8: "base layout
      // on the space after navigation, not on the viewport"): beside the
      // sidebar on a tablet the card is far narrower than the window.
      className="@container/item-form space-y-6"
      noValidate
    >
      {isEdit && sharedSkuBanner ? (
        <div
          role="note"
          data-slot="item-form-shared-sku-banner"
          // The caution wash and ink text in both themes (the old hard-coded
          // amber did not follow the dark palette's tokens).
          className="border-warning/40 bg-warning-wash text-foreground rounded-md border px-3 py-2.5 text-[12.5px] leading-[18px]"
        >
          <p>{sharedSkuBanner}</p>
          {itemPageHref && !sharedSkuKeeps ? (
            <Link
              href={itemPageHref}
              className="hover:text-accent mt-1 inline-block font-medium underline underline-offset-2"
            >
              Open the item page
            </Link>
          ) : null}
        </div>
      ) : null}

      {!isEdit && (
        <Section title="Photos">
          <p className="text-muted-foreground text-[12.5px]">
            Drop photos here. They'll upload after the item is created. PNG, JPG, WebP, AVIF — up to
            10 MB each.
          </p>

          {staged.length > 0 && (
            <div className="@min-[480px]/fields:grid-cols-5 grid grid-cols-3 gap-2">
              {staged.map((s, idx) => (
                <div
                  key={s.previewUrl}
                  // White photo tiles, as the item page's uploader draws them.
                  className="border-border relative aspect-square overflow-hidden rounded-lg border bg-white"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={s.previewUrl} alt="" className="h-full w-full object-cover" />
                  <button
                    type="button"
                    onClick={() => removeStaged(idx)}
                    // Always shown: it used to stay invisible until the pointer
                    // hovered the tile, so on a phone, a tablet or the keyboard
                    // a staged photo could not be seen to be removable.
                    data-slot="staged-photo-remove"
                    className={cn(
                      // The shared 44 px touch area on a phone or a touch screen;
                      // first, so its `relative` loses to the `absolute` that
                      // seats the button on the tile.
                      touchTargetClass,
                      'hover:bg-destructive hover:text-destructive-foreground absolute right-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-md bg-black/65 text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black',
                    )}
                    aria-label="Remove photo"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                  {idx === 0 && (
                    <Badge
                      variant="default"
                      className="pointer-events-none absolute left-1.5 top-1.5"
                    >
                      Primary
                    </Badge>
                  )}
                </div>
              ))}
            </div>
          )}

          <label
            htmlFor="item-form-photos"
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files) addFiles(e.dataTransfer.files);
            }}
            className={cn(
              // The item page uploader's drop zone: a quiet dashed box on the
              // stronger hairline, the neutral hover fill, and the accent edge on
              // the accent wash while a file is dragged over it.
              'bg-card hover:bg-muted border-line-strong relative flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-6 py-6 text-center transition-colors',
              dragOver && 'border-accent bg-success-wash hover:bg-success-wash',
            )}
          >
            <ImagePlus aria-hidden className="text-muted-foreground h-5 w-5" />
            <p className="text-[13.5px] font-medium">Drop photos, or click to browse</p>
            <input
              id="item-form-photos"
              ref={fileInputRef}
              type="file"
              accept={IMAGE_ACCEPT.join(',')}
              multiple
              tabIndex={-1}
              className="sr-only"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="h-3.5 w-3.5" /> Choose files
            </Button>
          </label>
        </Section>
      )}

      <Section title="Basics">
        <SharedFieldsNote others={isEdit ? sharedSkuOthers : 0} />
        <Field label="Name" error={errors.name?.message} htmlFor="item-form-name">
          <Input id="item-form-name" placeholder="Wireless mouse" autoFocus {...register('name')} />
        </Field>
        <div className={FIELD_GRID}>
          <Field label="SKU" error={errors.sku?.message} optional htmlFor="item-form-sku">
            <div className="flex gap-2">
              <Input
                id="item-form-sku"
                placeholder="Auto-generated if blank"
                {...register('sku')}
              />
              <Button
                type="button"
                variant="outline"
                className="shrink-0 max-sm:h-11"
                onClick={() => setValue('sku', generateSku())}
              >
                Auto
              </Button>
            </div>
          </Field>
          <Field
            label={isBook ? 'ISBN' : 'Barcode'}
            error={errors.barcode?.message}
            optional
            htmlFor="item-form-barcode"
          >
            <div className="flex gap-2">
              <Input
                id="item-form-barcode"
                placeholder={isBook ? '978-…' : 'Scan or type'}
                {...register('barcode')}
              />
              <Button
                type="button"
                variant="outline"
                className="shrink-0 max-sm:h-11"
                onClick={() => setScannerOpen(true)}
                disabled={lookingUp}
              >
                {lookingUp ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ScanLine className="h-3.5 w-3.5" />
                )}
                Scan
              </Button>
              {!isBook && (
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0 max-sm:h-11"
                  onClick={handleUpcLookup}
                  disabled={lookingUp}
                  title="Fetch product info from UPC"
                >
                  {lookingUp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Lookup'}
                </Button>
              )}
            </div>
          </Field>
        </div>
        {!isBook && (
          <Field
            label="Model number"
            error={errors.modelNumber?.message}
            optional
            htmlFor="item-form-model-number"
          >
            <Input
              id="item-form-model-number"
              placeholder="e.g. MX432LL/A (manufacturer's per-SKU code)"
              {...register('modelNumber')}
            />
          </Field>
        )}
        {isBook && (
          <div className={FIELD_GRID}>
            <Field label="Author" optional htmlFor="item-form-author">
              <Input
                id="item-form-author"
                placeholder="e.g. Toni Morrison"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
              />
            </Field>
            <div className={FIELD}>
              <Label htmlFor="item-form-grade">
                Grade level
                <OptionalMark />
              </Label>
              <Select
                value={grade || '__none'}
                onValueChange={(v) => setGrade(v === '__none' ? '' : v)}
              >
                <SelectTrigger id="item-form-grade">
                  <SelectValue placeholder="—" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">—</SelectItem>
                  {GRADES.map((g) => (
                    <SelectItem key={g} value={g}>
                      {g === 'K' ? 'Kindergarten' : /^\d{1,2}$/.test(g) ? `Grade ${g}` : g}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        )}
        <Field
          label="Description"
          error={errors.description?.message}
          optional
          htmlFor="item-form-description"
        >
          <Textarea id="item-form-description" rows={3} {...register('description')} />
        </Field>
      </Section>

      <Section title="Classification">
        <SharedFieldsNote others={isEdit ? sharedSkuOthers : 0} />
        <div className={FIELD_GRID}>
          <div className={FIELD}>
            <Label htmlFor="item-form-item-type">Item type</Label>
            <Select
              value={watch('itemType') ?? 'product'}
              onValueChange={(v) =>
                setValue('itemType', v as 'product' | 'book' | 'asset' | 'consumable', {
                  shouldDirty: true,
                })
              }
            >
              <SelectTrigger id="item-form-item-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="product">Product</SelectItem>
                <SelectItem value="book">Book</SelectItem>
                <SelectItem value="asset">Asset</SelectItem>
                <SelectItem value="consumable">Consumable</SelectItem>
              </SelectContent>
            </Select>
            <p className={HINT}>Books appear under the Books tab; products under Items.</p>
          </div>
          <SelectField
            id="item-form-category"
            label="Category"
            value={watch('categoryId') ?? ''}
            onChange={(v) => setValue('categoryId', v || null)}
            options={categories}
            placeholder="Uncategorized"
            optional
          />
        </div>
        <div className={FIELD_GRID}>
          <SelectField
            id="item-form-supplier"
            label="Supplier"
            value={watch('supplierId') ?? ''}
            onChange={(v) => setValue('supplierId', v || null)}
            options={suppliers}
            placeholder="None"
            optional
          />
          {(() => {
            const categorySupportsSizes = Boolean(selectedCategory?.supports_sizes);
            // Editing ONE existing row. The size CHIPS below are a create-only
            // bulk flow (each variant edits as a normal single row), but that
            // row's own size still has to be visible and editable: migration
            // 0303 backfilled variant_size onto every historical sized item and
            // InventoryService.update() dual-writes it with custom_fields.size,
            // and until this input existed there was no web surface that could
            // reach either. Shown for a row that ALREADY carries a size, and
            // (B27) for one whose Sports category asks for a size, so no plain
            // widget's or book's edit form gains a field, and the create form
            // is byte-unchanged. Emptying it clears the size (N42): the form
            // sends null, as for the number box, because the schema reads an
            // empty box as "no change" and "Item updated." would be untrue.
            if (isEdit) {
              if (!editFieldShown('variantSize')) return <div />;
              return (
                <Field
                  label="Size"
                  optional={!editRequired('size')}
                  error={errors.variantSize?.message}
                  htmlFor="item-form-variant-size"
                >
                  <Input
                    id="item-form-variant-size"
                    placeholder={`e.g. ${sizeExample}`}
                    aria-invalid={errors.variantSize ? true : undefined}
                    {...register('variantSize')}
                  />
                </Field>
              );
            }
            // Create-only, and never on the rentals page (sizeRunAvailable).
            if (!categorySupportsSizes || !sizeRunAvailable) return <div />;
            return (
              // Not "(optional)" when the category needs a size: this row and
              // the Size box in the details panel are the two ways to give one.
              <Field label="Sizes" optional={!sizeRequired}>
                {sizeRequired && !sizeRunPicked && profile && (
                  <p className={HINT}>
                    {`Pick sizes to add one item per size, or enter one size in ${profile.label} details below.`}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {sizeChipOptions.map((s) => {
                    const picked = selectedSizes.some((x) => x.size === s);
                    return (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={picked}
                        onClick={() => {
                          setSelectedSizes((prev) =>
                            picked
                              ? prev.filter((x) => x.size !== s)
                              : [...prev, { size: s, quantity: 0 }],
                          );
                          // Picking sizes answers "Size is required"; the
                          // next save re-checks either way.
                          clearErrors(['variantSize', 'variantSizeSystem']);
                        }}
                        className={sizeChipClass(picked)}
                      >
                        {s}
                      </button>
                    );
                  })}
                </div>
                {selectedSizes.length > 0 && (
                  <div className="mt-3 space-y-1.5">
                    {selectedSizes.map((entry, i) => (
                      <div key={entry.size} className="flex items-center gap-2">
                        <span className="w-10 font-mono text-[12.5px] font-medium">
                          {entry.size}
                        </span>
                        <Input
                          aria-label={`On hand for size ${entry.size}`}
                          type="number"
                          min={0}
                          value={entry.quantity}
                          onChange={(e) =>
                            setSelectedSizes((prev) => {
                              const next = [...prev];
                              next[i] = {
                                ...entry,
                                quantity: Number(e.target.value) || 0,
                              };
                              return next;
                            })
                          }
                          className="h-8 w-24"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </Field>
            );
          })()}
        </div>
        {/*
          EDIT: the size system and the jersey number, beside the Size above
          (B27). update() saves both now, and refuses an edit that leaves one
          the category requires missing, so each is on screen when the row
          carries one or the category asks for it. Like the Size box, an
          emptied number box keeps the stored number, and the size system has
          no "—" once the row has one: the server never clears it.
        */}
        {isEdit && (editFieldShown('variantSizeSystem') || editFieldShown('jerseyNumber')) && (
          <div className={FIELD_GRID}>
            {editFieldShown('variantSizeSystem') ? (
              <div className={FIELD}>
                <Label htmlFor="item-form-variant-size-system">
                  Size system
                  {!editRequired('size_system') && <OptionalMark />}
                </Label>
                <Select
                  value={watch('variantSizeSystem') ?? '__none'}
                  onValueChange={(v) =>
                    setValue('variantSizeSystem', v === '__none' ? null : (v as SizeSystem), {
                      shouldDirty: true,
                      // A "pick a size system" error clears the moment one is
                      // picked, like a typed field's does.
                      shouldValidate: true,
                    })
                  }
                >
                  <SelectTrigger
                    id="item-form-variant-size-system"
                    aria-invalid={errors.variantSizeSystem ? true : undefined}
                  >
                    <SelectValue placeholder="—" />
                  </SelectTrigger>
                  <SelectContent>
                    {!storedVariant.variantSizeSystem && <SelectItem value="__none">—</SelectItem>}
                    {sizeSystemEnum.options.map((s) => (
                      <SelectItem key={s} value={s}>
                        {SIZE_SYSTEM_LABELS[s]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.variantSizeSystem?.message && (
                  <p className="text-destructive text-[12px] leading-[17px]">
                    {errors.variantSizeSystem.message}
                  </p>
                )}
              </div>
            ) : (
              <div />
            )}
            {editFieldShown('jerseyNumber') ? (
              <Field
                label="Jersey number"
                optional={!editRequired('jersey_number')}
                error={errors.jerseyNumber?.message}
                htmlFor="item-form-jersey-number"
              >
                <Input
                  id="item-form-jersey-number"
                  placeholder="e.g. 07"
                  inputMode="numeric"
                  aria-invalid={errors.jerseyNumber ? true : undefined}
                  {...register('jerseyNumber')}
                />
              </Field>
            ) : (
              <div />
            )}
          </div>
        )}
        {/*
          CREATE-ONLY. These inputs write `productGroup` / variant fields that
          only the create path merges into its payload, so rendering them on
          edit silently discarded everything typed into them — and the preview
          below showed the item's own name as its "product group". Changing an
          existing item's group/variant identity is Task 18's linking tool.
        */}
        {!isEdit && sportsEnabled && profile && (
          <>
            <SportsFields
              profile={profile}
              register={register}
              watch={watch}
              setValue={setValue}
              errors={errors}
              groupFields={sportsGroupFields}
              onGroupFieldChange={updateSportsGroupField}
              sizeExample={sizeExample}
              sizeRunAvailable={sizeRunAvailable}
              sizeRunPicked={sizeRunPicked}
              scaleSizeSystem={scaleSizeSystem}
              scaleSystemKnown={scaleSystemKnown}
              groupFieldsShown={sportsGrouping}
            />
            {/*
              The authorized mode override. Rendered only for a viewer holding
              `sports:manage` (same prop-gating pattern as the public-visibility
              select), and offering ONLY the modes this subcategory allows. The
              server re-checks both on save via resolveModeOverride — this
              control is convenience, never authority.
            */}
            {canManageSports && sportsGrouping && (
              <div className={FIELD}>
                <Label htmlFor="tracking-mode-override">Tracking mode</Label>
                <Select
                  value={trackingModeOverride ?? MODE_OVERRIDE_NONE}
                  onValueChange={(v) =>
                    setValue(
                      'trackingModeOverride',
                      v === MODE_OVERRIDE_NONE ? undefined : (v as TrackingMode),
                      { shouldDirty: true },
                    )
                  }
                >
                  <SelectTrigger id="tracking-mode-override" className="sm:max-w-[280px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={MODE_OVERRIDE_NONE}>
                      {`Category default (${TRACKING_MODE_LABELS[categoryDefaultMode]})`}
                    </SelectItem>
                    {profile.allowedModes.map((m) => (
                      <SelectItem key={m} value={m}>
                        {TRACKING_MODE_LABELS[m]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className={HINT}>
                  Only the modes this subcategory allows. The mode decides whether a unit needs a
                  serial, so the server re-checks it on save.
                </p>
              </div>
            )}
          </>
        )}
        {showPublicVisibility && (
          <>
            <div className={FIELD}>
              <Label htmlFor="item-form-public-visibility">Public visibility</Label>
              <Select
                value={publicVisibility}
                onValueChange={(v) => setPublicVisibility(v as ItemPublicVisibility)}
              >
                <SelectTrigger id="item-form-public-visibility" className="sm:max-w-[280px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="internal_only">Internal only</SelectItem>
                  <SelectItem value="public">Public</SelectItem>
                  <SelectItem value="hidden">Hidden</SelectItem>
                </SelectContent>
              </Select>
              <p className={HINT}>
                &lsquo;Hidden&rsquo; beats everything — the item never appears publicly, even when
                hand-picked on a link. &lsquo;Public&rsquo; still requires the item&apos;s category
                to be public and a link that includes the public pool. Per-link curation lives in
                Settings → Public request links.
              </p>
            </div>
            <div className={FIELD}>
              <Label htmlFor="item-form-public-display-name">Public display name</Label>
              <Input
                id="item-form-public-display-name"
                maxLength={300}
                placeholder={watch('name') || 'Item name'}
                value={publicDisplayName}
                onChange={(e) => setPublicDisplayName(e.target.value)}
              />
              <p className={HINT}>
                Shown on public request links instead of the internal name. Leave blank to use the
                item name.
              </p>
            </div>
            <div className={FIELD}>
              <Label htmlFor="item-form-public-description">Public description</Label>
              <Textarea
                id="item-form-public-description"
                rows={3}
                maxLength={2000}
                value={publicDescription}
                onChange={(e) => setPublicDescription(e.target.value)}
              />
              <p className={HINT}>
                Shown under the item on public request links. Internal notes and description are
                never shown publicly.
              </p>
            </div>
          </>
        )}
        <PlacementOnlyNote>
          primary location, bin/shelf, and rack apply just to this placement of the SKU.
        </PlacementOnlyNote>
        <div className={FIELD_GRID}>
          <SelectField
            id="item-form-primary-location"
            label="Primary location"
            value={watch('primaryLocationId') ?? ''}
            onChange={(v) => setValue('primaryLocationId', v || null)}
            options={locations}
            placeholder="None"
            optional
          />
          {isBook ? (
            <Field label="Bin / shelf" optional htmlFor="item-form-bin-location">
              <Input
                id="item-form-bin-location"
                placeholder="A-12, Shelf 3…"
                {...register('binLocation')}
              />
            </Field>
          ) : (
            <div />
          )}
        </div>
        <div className={FIELD_GRID}>
          <Field label="Rack number" optional htmlFor="item-form-rack-number">
            <Input
              id="item-form-rack-number"
              placeholder="38"
              inputMode="numeric"
              value={rackNumber}
              onChange={(e) => setRackNumber(e.target.value.replace(/[^0-9]/g, ''))}
            />
          </Field>
          <Field label="Rack row" optional htmlFor="item-form-rack-row">
            <Input
              id="item-form-rack-row"
              placeholder="A"
              maxLength={4}
              value={rackRow}
              onChange={(e) => setRackRow(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
            />
          </Field>
        </div>
        {isBook && (
          <>
            <div className={FIELD_GRID}>
              <div className={FIELD}>
                <Label htmlFor="item-form-crate-color">
                  Crate color
                  <OptionalMark />
                </Label>
                <Select
                  value={crateColor || '__none'}
                  onValueChange={(v) => setCrateColor(v === '__none' ? '' : v)}
                >
                  <SelectTrigger id="item-form-crate-color">
                    <SelectValue placeholder="No crate" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">No crate</SelectItem>
                    {CRATE_COLORS.map((c) => (
                      <SelectItem key={c.slug} value={c.slug}>
                        <span className="flex items-center gap-2">
                          <span
                            aria-hidden
                            className="border-border inline-block h-3 w-3 rounded-full border"
                            style={{ backgroundColor: c.hex }}
                          />
                          {c.label}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className={FIELD}>
                <Label htmlFor="item-form-crate-number">
                  Crate number
                  <OptionalMark />
                </Label>
                <Input
                  id="item-form-crate-number"
                  placeholder="e.g. 12"
                  inputMode="numeric"
                  value={crateNumber}
                  onChange={(e) => setCrateNumber(e.target.value)}
                />
              </div>
            </div>
            <p className={HINT}>
              A crate number is enough — the color is an optional label you can add later.
            </p>
          </>
        )}
      </Section>

      {customFieldDefs.some((d) => !d.archived) && (
        <Section title="Additional fields">
          <CustomFieldsInputs
            definitions={customFieldDefs}
            values={customFieldValues}
            onChange={setCustomFieldValues}
            disabled={isSubmitting}
          />
        </Section>
      )}

      <Section title={`${warehouseLabel} & ${charterLabel.toLowerCase()}`}>
        <PlacementOnlyNote>
          {warehouseLabel.toLowerCase()} and {charterLabel.toLowerCase()} apply just to this
          placement, not other racks or charters carrying this SKU.
        </PlacementOnlyNote>
        <div className={FIELD_GRID}>
          <div className={FIELD}>
            <Label htmlFor={forcedWarehouseId ? undefined : 'item-form-warehouse'}>
              {warehouseLabel}
            </Label>
            {forcedWarehouseId ? (
              // Read-only for a warehouse-scoped member: the recessed well, not
              // a control.
              <div className="border-border bg-sunk rounded-md border px-3 py-2 text-[13px]">
                {warehouses.find((w) => w.id === forcedWarehouseId)?.name ??
                  'Your assigned warehouse'}
                <p className="text-muted-foreground mt-0.5 text-[12px]">
                  You can only create items at your assigned {warehouseLabel.toLowerCase()}.
                </p>
              </div>
            ) : (
              <Select
                value={watchedWarehouseId ?? ''}
                onValueChange={(v: string) => setValue('warehouseId', v || null)}
              >
                <SelectTrigger id="item-form-warehouse">
                  <SelectValue placeholder={`Pick a ${warehouseLabel.toLowerCase()}`} />
                </SelectTrigger>
                <SelectContent>
                  {warehouses.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className={FIELD}>
            <Label htmlFor="item-form-charter">
              {charterLabel}
              <OptionalMark />
            </Label>
            <Select
              value={watchedCharterId ?? '__generic'}
              onValueChange={(v: string) => setValue('charterId', v === '__generic' ? null : v)}
              disabled={!watchedWarehouseId}
            >
              <SelectTrigger id="item-form-charter">
                <SelectValue
                  placeholder={
                    watchedWarehouseId
                      ? `Generic (any ${charterLabel.toLowerCase()})`
                      : `Pick a ${warehouseLabel.toLowerCase()} first`
                  }
                />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__generic">
                  Generic — any {charterLabel.toLowerCase()}
                </SelectItem>
                {keptCharters.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
                {offeredCharters.length === 0 && watchedWarehouseId ? (
                  <div className="text-muted-foreground px-3 py-2 text-[12px]">
                    {linkedCharterIds.size === 0 ? (
                      <>
                        No {charterLabel.toLowerCase()}s linked to this{' '}
                        {warehouseLabel.toLowerCase()} yet — admins can configure them in Admin →{' '}
                        {warehouseLabel}s.
                      </>
                    ) : (
                      // It links only archived or inactive charters.
                      <>
                        No active {charterLabel.toLowerCase()}s linked to this{' '}
                        {warehouseLabel.toLowerCase()} — admins can restore one in Admin →{' '}
                        {charterLabel}s or link one in Admin → {warehouseLabel}s.
                      </>
                    )}
                  </div>
                ) : (
                  offeredCharters.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
            <p className={HINT}>
              Generic stock is shared across every {charterLabel.toLowerCase()} the{' '}
              {warehouseLabel.toLowerCase()} services.
            </p>
          </div>
        </div>
      </Section>

      <Section title="Pricing & stock">
        <SharedFieldsNote others={isEdit ? sharedSkuOthers : 0} />
        <div className={FIELD_GRID}>
          <Field label="Unit cost" error={errors.unitCost?.message} htmlFor="item-form-unit-cost">
            <Controller
              control={control}
              name="unitCost"
              render={({ field }) => (
                <BlankZeroNumberInput
                  id="item-form-unit-cost"
                  name={field.name}
                  step={0.01}
                  min={0}
                  value={field.value}
                  onValueChange={field.onChange}
                  placeholder="0.00"
                />
              )}
            />
          </Field>
          <Field
            label="Retail price"
            error={errors.retailPrice?.message}
            htmlFor="item-form-retail-price"
          >
            <Controller
              control={control}
              name="retailPrice"
              render={({ field }) => (
                <BlankZeroNumberInput
                  id="item-form-retail-price"
                  name={field.name}
                  step={0.01}
                  min={0}
                  value={field.value}
                  onValueChange={field.onChange}
                  placeholder="0.00"
                />
              )}
            />
          </Field>
        </div>
        <div className={FIELD_GRID_3}>
          {(() => {
            const sizedFlowActive =
              !isEdit && Boolean(selectedCategory?.supports_sizes) && selectedSizes.length > 0;
            if (sizedFlowActive) {
              return (
                <Field label="On hand">
                  <p className={cn(NOTE, 'px-2.5')}>Per-size qty is set above (Sizes).</p>
                </Field>
              );
            }
            return (
              <Field
                label="On hand"
                error={errors.quantityOnHand?.message}
                htmlFor="item-form-quantity-on-hand"
              >
                {isEdit ? (
                  <>
                    <div className="flex items-center gap-2">
                      <Input
                        id="item-form-quantity-on-hand"
                        type="number"
                        step="1"
                        {...register('quantityOnHand', { valueAsNumber: true })}
                        disabled
                        // Locked: the recessed well, so it reads as a figure
                        // and not as a box to type in.
                        className="bg-sunk cursor-not-allowed tabular-nums disabled:opacity-100"
                        aria-readonly
                      />
                      {defaults?.id && (
                        <StockAdjustDialog
                          itemId={defaults.id}
                          itemName={defaults?.name ?? 'this item'}
                          currentQuantity={defaults?.quantityOnHand ?? 0}
                          trigger={
                            <Button
                              type="button"
                              variant="outline"
                              className="shrink-0 max-sm:h-11"
                            >
                              Adjust
                            </Button>
                          }
                        />
                      )}
                    </div>
                    <p className={cn(HINT, 'mt-1.5')}>
                      <span className="text-foreground font-medium">This placement only</span>
                      {
                        ' — quantity lives at this specific rack/charter, not other placements of this SKU.'
                      }
                    </p>
                  </>
                ) : (
                  <Controller
                    control={control}
                    name="quantityOnHand"
                    render={({ field }) => (
                      <BlankZeroNumberInput
                        id="item-form-quantity-on-hand"
                        // The name is the New item tour's target ("Quantity on
                        // hand"): without it the step had nothing to point at
                        // and was skipped.
                        name={field.name}
                        step={1}
                        value={field.value}
                        onValueChange={field.onChange}
                        placeholder="0"
                      />
                    )}
                  />
                )}
              </Field>
            );
          })()}
          <Field
            label="Reorder at"
            error={errors.reorderPoint?.message}
            htmlFor="item-form-reorder-point"
          >
            <Controller
              control={control}
              name="reorderPoint"
              render={({ field }) => (
                <BlankZeroNumberInput
                  id="item-form-reorder-point"
                  // The New item tour's "Reorder point" target.
                  name={field.name}
                  step={1}
                  min={0}
                  value={field.value}
                  onValueChange={field.onChange}
                  placeholder="0"
                />
              )}
            />
          </Field>
          <Field
            label="Reorder qty"
            error={errors.reorderQuantity?.message}
            htmlFor="item-form-reorder-quantity"
          >
            <Controller
              control={control}
              name="reorderQuantity"
              render={({ field }) => (
                <BlankZeroNumberInput
                  id="item-form-reorder-quantity"
                  name={field.name}
                  step={1}
                  min={0}
                  value={field.value}
                  onValueChange={field.onChange}
                  placeholder="0"
                />
              )}
            />
          </Field>
        </div>
        <Field label="Unit of measure" htmlFor="item-form-unit-of-measure">
          <Input
            id="item-form-unit-of-measure"
            placeholder="unit, kg, lb, hr…"
            {...register('unitOfMeasure', {
              // Once typed in, the box is the user's — the category effect above
              // stops writing to it.
              onChange: () => {
                uomTouchedRef.current = true;
              },
            })}
          />
        </Field>
        {/*
          Tracking radio (None / Lot / Serial) removed per user request.
          trackingType still defaults to 'none' in the schema; advanced
          users can flip it via DB or a future admin form. The receive
          dialog's lot/serial capture only fires when an item has
          tracking_type set, so removing the field is safe.
        */}
        {lotSerialEnabled && (
          <div
            data-slot="item-form-lot-serial"
            className="border-border bg-sunk space-y-3 rounded-md border p-3"
          >
            <div className={FIELD}>
              <Label htmlFor="item-form-tracking-type">Lot / serial tracking</Label>
              <Select
                value={watch('trackingType') ?? 'none'}
                onValueChange={(v) =>
                  setValue('trackingType', v as 'none' | 'lot' | 'serial' | 'serial_optional', {
                    shouldDirty: true,
                  })
                }
              >
                <SelectTrigger id="item-form-tracking-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  <SelectItem value="lot">Lot (expiry / FEFO)</SelectItem>
                  <SelectItem value="serial">Serial (one per unit, required)</SelectItem>
                  {/* serial_optional is DELIBERATELY not offered here, and that is now
                      permanent rather than pending. The value exists end-to-end (schema,
                      RPC, enumerators) as of mig 0295/0296, but it is reached ONLY by
                      category-driven stamping: InventoryService.create() resolves the
                      category's tracking mode server-side and stamps the tracking_type
                      itself, gating a sports subcategory's serial modes on the `sports`
                      module rather than lot_serial. Adding it back to this free-pick
                      would let a lot_serial org mint one with no category behind it,
                      which is exactly what the server-side authority rule forbids. */}
                </SelectContent>
              </Select>
              <p className={HINT}>
                Lot-tracked items capture lot numbers + expiry at receiving and appear in aging /
                recall reports.
              </p>
            </div>
            {watch('trackingType') === 'lot' && (
              <div className={FIELD_GRID}>
                <div className={FIELD}>
                  <Label htmlFor="item-form-shelf-life">Shelf life (days)</Label>
                  <Input
                    id="item-form-shelf-life"
                    type="number"
                    min={1}
                    step={1}
                    value={watch('shelfLifeDays') ?? ''}
                    onChange={(e) =>
                      setValue(
                        'shelfLifeDays',
                        e.target.value === '' ? null : Number(e.target.value),
                        {
                          shouldDirty: true,
                        },
                      )
                    }
                    placeholder="e.g. 30"
                  />
                  <p className={HINT}>Used to estimate expiry when a lot has no explicit date.</p>
                </div>
                <div className={FIELD}>
                  <Label htmlFor="item-form-expiry-policy">Expiry policy</Label>
                  <Select
                    value={watch('expiryPolicy') ?? 'warn'}
                    onValueChange={(v) =>
                      setValue('expiryPolicy', v as 'none' | 'warn' | 'block', {
                        shouldDirty: true,
                      })
                    }
                  >
                    <SelectTrigger id="item-form-expiry-policy">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Track only</SelectItem>
                      <SelectItem value="warn">Warn (default)</SelectItem>
                      <SelectItem value="block">Block expired picks</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
          </div>
        )}
        {isEdit && (
          <p className={HINT}>
            On hand is locked here so every change goes through a stock movement (audit trail +
            dashboard math depends on it). Click
            <span className="font-medium"> Adjust</span> next to the field to add or remove stock
            without leaving this page.
          </p>
        )}
      </Section>

      {tags.length > 0 && (
        <Section title="Tags">
          <p className={HINT}>
            Click any tag to apply or remove it. Tags stack on top of category and show up in
            inventory filters and the bulk actions toolbar.
          </p>
          <div className="flex flex-wrap gap-2">
            {tags.map((t) => {
              const on = selectedTagIds.has(t.id);
              // The stored colour only in the #rrggbb form the app writes (docket T14).
              const swatch = tagColor(t.color);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => toggleTag(t.id)}
                  aria-pressed={on}
                  className={cn(
                    // 44 px on a phone; the shared chip's touch area on a
                    // coarse pointer (the row's gap-2 keeps the areas apart).
                    touchTargetClass,
                    'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] transition-colors max-sm:h-11 max-sm:px-3.5',
                    on
                      ? 'border-transparent text-white'
                      : 'border-line-strong bg-card text-ink-2 hover:bg-muted hover:text-foreground',
                  )}
                  style={on ? { backgroundColor: swatch } : undefined}
                >
                  <span
                    aria-hidden
                    className={cn('h-2 w-2 rounded-full', on ? 'bg-white/80' : '')}
                    style={!on ? { backgroundColor: swatch } : undefined}
                  />
                  {t.name}
                </button>
              );
            })}
          </div>
        </Section>
      )}

      {(() => {
        if (!isEdit) return null;
        if (!selectedCategory?.supports_sizes) return null;
        if (!defaults?.categoryId || !defaults?.warehouseId) return null;
        // The sized path makes products, never books (see sizeRunAvailable).
        if (isBook) return null;
        return (
          <div
            data-slot="item-form-add-sizes"
            className={cn(
              'border-border bg-sunk flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2.5 text-[13px]',
              UNDER_FIELDS,
            )}
          >
            <div className="min-w-0">
              <p className="font-medium">Add sibling sizes from this item</p>
              <p className="text-muted-foreground text-[12px]">
                Copies supplier, category, warehouse, prices, and rack — you pick the sizes +
                per-size qty.
              </p>
            </div>
            <AddSizedVariantsButton
              source={{
                name: watch('name') ?? '',
                sku: (watch('sku') ?? null) || null,
                barcode: (watch('barcode') ?? null) || null,
                description: (watch('description') ?? null) || null,
                categoryId: watch('categoryId') as string,
                supplierId: watch('supplierId') ?? null,
                warehouseId: watch('warehouseId') as string,
                charterId: watch('charterId') ?? null,
                primaryLocationId: watch('primaryLocationId') ?? null,
                binLocation: watch('binLocation') ?? null,
                retailPrice: Number(watch('retailPrice') ?? 0),
                unitCost: Number(watch('unitCost') ?? 0),
                reorderPoint: Number(watch('reorderPoint') ?? 0),
                reorderQuantity: Number(watch('reorderQuantity') ?? 0),
                unitOfMeasure: watch('unitOfMeasure')?.trim() || undefined,
                itemType: (watch('itemType') ?? itemType) as
                  'product' | 'book' | 'asset' | 'consumable',
                // The same product in other sizes joins its group (B27),
                // while the Sports module that groups belong to is on.
                groupId: sportsEnabled ? (defaults?.groupId ?? null) : null,
              }}
              // The sizes of the scale the server checks the run against, as
              // this form's own chips offer them (the inherited scale too).
              sizes={sizeChipOptions}
            />
          </div>
        );
      })()}

      {/* Create-only, for the same reason the fields above are; never on rentals. */}
      {sportsGrouping && (
        <div className={UNDER_FIELDS}>
          <GroupingPreview
            groupName={groupNamePreview}
            variantLabel={variantLabel}
            mode={effectiveMode}
            countingUnit={countingUnit}
            candidates={linkedGroup ? [] : groupCandidates}
            onUseCandidate={handleUseGroupCandidate}
          />
        </div>
      )}

      {/* The card's footer bar (the shared form pattern): it spans the card
          that holds the form, under a hairline, with the actions on the right. */}
      <div
        data-slot="item-form-footer"
        className="border-border -mx-[18px] -mb-[18px] flex flex-wrap items-center justify-end gap-2 rounded-b-lg border-t px-[18px] py-3"
      >
        {(onDone || returnHref) && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (returnHref) {
                router.push(
                  resolveListReturnHref(
                    isBook ? '/dashboard/books' : '/dashboard/inventory',
                    returnHref,
                  ),
                );
              }
              onDone?.();
            }}
            disabled={isSubmitting || uploadingImages}
          >
            Cancel
          </Button>
        )}
        {/* Creating a record is the page's create action (accent); saving an
            edit commits the work in front of you (ink). */}
        <Button
          type="submit"
          variant={isEdit ? 'default' : 'gradient'}
          disabled={isSubmitting || uploadingImages}
        >
          {isSubmitting || uploadingImages ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {uploadingImages
                ? uploadPercent === null
                  ? 'Uploading photos…'
                  : `Uploading photos… ${uploadPercent}%`
                : 'Saving…'}
            </>
          ) : isEdit ? (
            'Save changes'
          ) : staged.length > 0 ? (
            `Create item & upload ${staged.length} photo${staged.length === 1 ? '' : 's'}`
          ) : (
            'Create item'
          )}
        </Button>
      </div>
      {scannerOpen && (
        <IsbnScanner
          open={scannerOpen}
          onOpenChange={setScannerOpen}
          onDetected={handleIsbnDetected}
          mode={isBook ? 'isbn' : 'barcode'}
        />
      )}
    </form>
  );
  return (
    <>
      {formElement}
      {groupIds ? (
        <GroupSelectedDialog
          open
          itemIds={groupIds}
          view={isBook ? 'books' : 'items'}
          onDone={(o) => (o.outcome === 'applied' ? router.refresh() : undefined)}
          onOpenChange={(v) => (v ? null : setGroupIds(null))}
        />
      ) : null}
      <PlacementConfirmDialog
        open={rackQuestion !== null}
        content={rackQuestion ? newRackConfirmContent(rackQuestion.detail) : null}
        submitting={isSubmitting}
        onCancel={() => setRackQuestion(null)}
        onConfirm={() => answerRackQuestion({ confirmNewRack: true })}
        onUseSuggestion={saveOntoSuggestion}
      />
    </>
  );
}

/** One field: label above its control, the hint or error under it. */
const FIELD = 'space-y-1.5';
/**
 * Two fields side by side once the section's field column (the `fields`
 * container, see Section) is 480 px wide, stacked below that. The column's own
 * width decides, not the window's: a tablet that shows the sidebar beside the
 * form has a 768 px window but only about 440 px of field column, where two
 * columns left the barcode box no room beside Scan and Lookup.
 */
const FIELD_GRID = 'grid grid-cols-1 gap-x-4 gap-y-3 @min-[480px]/fields:grid-cols-2';
/** The same for the three stock figures (On hand, Reorder at, Reorder qty). */
const FIELD_GRID_3 = 'grid grid-cols-1 gap-x-4 gap-y-3 @min-[480px]/fields:grid-cols-3';
/**
 * A panel that belongs to the whole form (Add sibling sizes, the grouping
 * preview) lines up with the fields column once the sections split: the title
 * column (176) plus the gap (32).
 */
const UNDER_FIELDS = '@min-[880px]/item-form:ml-[208px]';
/** The quiet line under a field. */
const HINT = 'text-muted-foreground text-[12px] leading-[17px]';
/** A recessed note (which fields are shared, which belong to this placement). */
const NOTE =
  'border-border bg-sunk text-muted-foreground rounded-md border px-3 py-2 text-[12px] leading-[17px]';

/**
 * A size chip: the filter-chip recipe at 28 px (44 below sm), ink when picked,
 * with the shared chip's 44 px touch area on a coarse pointer (its row's gap-2
 * keeps neighbouring areas apart).
 */
function sizeChipClass(picked: boolean): string {
  return cn(
    touchTargetClass,
    'inline-flex h-7 min-w-9 items-center justify-center rounded-full border px-3 font-mono text-[12.5px] transition-colors max-sm:h-11 max-sm:min-w-11',
    picked
      ? 'border-foreground bg-foreground text-background'
      : 'border-line-strong text-ink-2 hover:bg-muted hover:text-foreground',
  );
}

/** "(optional)" after a label, in the label's muted tone. */
function OptionalMark() {
  return <span className="text-muted-foreground ml-1 font-normal">(optional)</span>;
}

/**
 * A section of the form (the shared form pattern): its title in a column of
 * its own once the form is 880 px wide and above its fields when it is
 * narrower, the sections divided by hairlines. The width is the form's own
 * (the `item-form` container), so a form beside the sidebar on a tablet stacks
 * instead of squeezing its fields into what is left of a 768 px window. The
 * heading stays the section's first child, inside the one element that also
 * holds the section's notes and fields; the fields column is the `fields`
 * container the field grids measure.
 */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div
      data-slot="item-form-section"
      className="border-border @min-[880px]/item-form:grid @min-[880px]/item-form:grid-cols-[176px_minmax(0,1fr)] @min-[880px]/item-form:gap-x-8 @min-[880px]/item-form:space-y-0 space-y-3 border-t pt-6 first:border-t-0 first:pt-0"
    >
      <h3 className="text-foreground @min-[880px]/item-form:pt-1.5 text-[13.5px] font-medium leading-5">
        {title}
      </h3>
      <div className="@container/fields min-w-0 space-y-4">{children}</div>
    </div>
  );
}

/**
 * Task 4 (Model B / SKU grouping clarity — pure copy/UX, no logic change):
 * a SKU's "product" fields (name, SKU, barcode, description, category,
 * item type, unit cost, retail price, reorder point/quantity) are SHARED
 * across every placement of that SKU — editing one here propagates
 * server-side to every other rack/warehouse/charter row sharing the SKU
 * (see InventoryService.update, Task 3). "Placement" fields (warehouse,
 * charter, location/rack, quantity, status) only ever apply to THIS row.
 * These two notes just label which group a field belongs to; they don't
 * change any submit/propagation behavior.
 */
function SharedFieldsNote({ others = 0 }: { others?: number }) {
  // With other records sharing the SKU (the editor can see them), say how
  // many and that saving changes all of them (Ungroup's wording item).
  if (others > 0) {
    return (
      <p className={NOTE}>
        <span className="text-foreground font-medium">
          {`Shared with ${others} other record${others === 1 ? ' that uses' : 's that use'} this SKU`}
        </span>
        {' — saving these fields changes all of them.'}
      </p>
    );
  }
  return (
    <p className={NOTE}>
      <span className="text-foreground font-medium">Shared across all placements of this SKU</span>
      {' — editing here updates every rack/charter this item lives in.'}
    </p>
  );
}

/**
 * Group selected (0400): when an EXISTING record could not take a SKU another
 * record holds in the same charter and rack, the two records to group instead
 * (this record, then the one holding the SKU, which the editor can read). Null
 * when creating a record, or when the holder is hidden from the editor.
 */
export function skuTakenGroupIds(error: ActionError, editingId: string | null): string[] | null {
  const other = error.details?.conflictItemId;
  if (!editingId || error.details?.reason !== 'sku_taken' || typeof other !== 'string' || !other) {
    return null;
  }
  return other === editingId ? null : [editingId, other];
}

/** The sentence a refused SKU copy gets when grouping is on offer. */
export const SKU_TAKEN_GROUP_HINT =
  'To show both records together without changing either SKU, charter or rack, use Group them.';

/**
 * Where "Open it" goes after a refused save: the record that already holds
 * the SKU in the same charter and rack (InventoryService's sku_taken refusal
 * carries its id only when the editor can read it). Null otherwise.
 */
export function skuTakenOpenHref(error: ActionError, isBook: boolean): string | null {
  const id = error.details?.conflictItemId;
  if (error.details?.reason !== 'sku_taken' || typeof id !== 'string' || !id) return null;
  return `${isBook ? '/dashboard/books' : '/dashboard/inventory'}/${id}`;
}

function PlacementOnlyNote({ children }: { children?: React.ReactNode }) {
  return (
    <p className={NOTE}>
      <span className="text-foreground font-medium">This placement only</span>
      {' — '}
      {children ??
        'changes here apply just to this rack/charter, not other placements of this SKU.'}
    </p>
  );
}

function Field({
  label,
  error,
  optional,
  htmlFor,
  children,
}: {
  label: string;
  error?: string;
  optional?: boolean;
  /** The id of the control the label names (its accessible name). */
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={FIELD}>
      <Label htmlFor={htmlFor}>
        {label}
        {optional && <OptionalMark />}
      </Label>
      {children}
      {error && <p className="text-destructive text-[12px] leading-[17px]">{error}</p>}
    </div>
  );
}

/**
 * Whether an edit's Size box, holding `raw`, CLEARS the row's stored size
 * (N42). The schema reads an empty box as "no change", so an emptied box that
 * held a size sends null; the server refuses it where the category requires a
 * size ("Size is required for ...: enter a size."), and the form says so first.
 */
function clearsStoredSize(
  stored: string | null | undefined,
  raw: string | null | undefined,
): boolean {
  return (stored ?? '').trim().length > 0 && (raw ?? '').trim().length === 0;
}

/**
 * Whether an edit's Jersey number box, holding `raw`, CLEARS the row's stored
 * number (B27). Moving a numbered item into a category without numbers is
 * refused unless the same edit clears the number, so an emptied box that held
 * one sends null. An empty Size box still sends nothing (the stored size
 * stays), and an empty number box on a row without a number sends nothing.
 */
function clearsStoredJerseyNumber(
  stored: string | null | undefined,
  raw: string | null | undefined,
): boolean {
  return (
    (stored ?? '').trim().length > 0 && (raw ?? '').trim().replace(/^#+/, '').trim().length === 0
  );
}

function SelectField({
  id,
  label,
  value,
  onChange,
  options,
  placeholder,
  optional,
}: {
  /** The trigger's id, which the label names. */
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ id: string; name: string }>;
  placeholder: string;
  optional?: boolean;
}) {
  return (
    <div className={FIELD}>
      <Label htmlFor={id}>
        {label}
        {optional && <OptionalMark />}
      </Label>
      <Select
        value={value || '__none'}
        onValueChange={(v: string) => onChange(v === '__none' ? '' : v)}
      >
        <SelectTrigger id={id}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none">{placeholder}</SelectItem>
          {options.map((o) => (
            <SelectItem key={o.id} value={o.id}>
              {o.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
