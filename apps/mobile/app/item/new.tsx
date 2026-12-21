import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, Barcode, Camera, Check, ImageIcon, X } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
  type TextInputProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  isManagerOrAbove,
  newRackBlockerFor,
  type CharterScopeAssignment,
  SIZE_SYSTEM_LABELS,
  SIZE_SYSTEMS,
  sizePlaceholder,
} from '@stockpilot/core';

import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GLASS_LIST } from '@/components/ui/glass/screens/list';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Button } from '@/components/ui/button';
import { IconChip } from '@/components/ui/row';
import { Body, Display, Em, Eyebrow, FieldLabel, Mono } from '@/components/ui/text';
import { PHOTO_BACKGROUND } from '@/components/ui/tones';
import { useAuth } from '@/lib/auth-context';
import { listWarehouses, type CachedWarehouse } from '@/lib/db-reads';
import { chartersForNewItem } from '@/lib/new-item-charters';
import { readOwnCharterAssignments } from '@/lib/own-charter-assignments';
import {
  apparelFallbackSizeOptions,
  buildCreateItemInput,
  buildSizedVariantsInput,
  buildSportsGroupPayload,
  collectSizedVariants,
  deriveRackFields,
  describeFailure,
  sportsGroupFieldsFor,
  sportsProfileLabelFor,
  sportsShowsHomeAway,
  EMPTY_SPORTS_GROUP_FIELDS,
  type SportsGroupFieldValues,
  sizeOptionsFromScale,
  placementAlertFor,
  photosAfterSavedRefusal,
  saveErrorAlert,
  sportsProfileFor,
  sportsRequiredInputs,
  sportsRequirementAlert,
  submitCreateItem,
  submitSizedVariants,
  type ItemFormState,
} from '@/lib/item-create';
import {
  countPhoto,
  emptyPhotoTally,
  newItemPhotoFailureAlert,
  uploadItemPhoto,
  type PhotoTally,
} from '@/lib/item-photo-upload';
import { checkCreateRack, rackDestinationHint, type CreateRackCheck } from '@/lib/create-rack-check';
import { sectionLabelText } from '@/lib/section-label';
import { footerReservation, shouldStackRow } from '@/lib/dynamic-type-layout';
import { supabase } from '@/lib/supabase';
import { FONT } from '@/lib/theme';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useRole } from '@/lib/use-role';
import { ITEMS_CREATE_NOT_ALLOWED } from '@/lib/screen-access';
import { usePermissionAccess } from '@/lib/use-screen-access';
import { useTheme } from '@/lib/use-theme';
import { useWorkspace } from '@/lib/use-workspace';
import { loadWarehouseRackNames } from '@/lib/warehouse-racks';

/**
 * The home/away choices, matching the web select. `''` is the explicit "no
 * answer" chip: home_away is a GROUP-key slot, so leaving it blank and picking
 * 'home' are two different identities and the user needs a way back to blank.
 */
const HOME_AWAY_OPTIONS: { value: SportsGroupFieldValues['homeAway']; label: string }[] = [
  { value: '', label: 'Unset' },
  { value: 'home', label: 'Home' },
  { value: 'away', label: 'Away' },
  { value: 'alternate', label: 'Alternate' },
];

/** The iOS minimum tap target, in points: every control on this form is a
 *  real frame at least this tall (never hitSlop). Declared before the module's
 *  StyleSheets, which read it when the module loads. */
const MIN_TAP = 44;

/**
 * The New-rack question as an awaitable answer. Near-matches come first as one
 * tap each ("Use 17-B instead", which creates nothing), then Cancel and the
 * deliberate create. Android's native dialog shows at most three buttons, so
 * only one suggestion fits there; iOS shows two. Same shape as the Move stock
 * sheet's confirmation.
 */
function askAboutNewRack(
  check: Extract<CreateRackCheck, { kind: 'new' | 'unchecked' }>,
): Promise<'create' | 'cancel' | { use: string }> {
  return new Promise((resolve) => {
    const suggestions =
      check.kind === 'new' ? check.suggestions.slice(0, Platform.OS === 'android' ? 1 : 2) : [];
    Alert.alert(
      check.title,
      check.message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve('cancel') },
        ...suggestions.map((label) => ({
          text: `Use ${label} instead`,
          onPress: () => resolve({ use: label }),
        })),
        {
          // "Create rack and save" only when the yes creates the rack and
          // moves the stock onto it (checkCreateRack decides, 2026-10-25).
          text: check.kind === 'new' && check.createsRack ? 'Create rack and save' : 'Save anyway',
          onPress: () => resolve('create'),
        },
      ],
      { cancelable: true, onDismiss: () => resolve('cancel') },
    );
  });
}

function PhotosSection({
  photos,
  onAdd,
  onRemove,
}: {
  photos: { uri: string; ext: string }[];
  onAdd: (p: { uri: string; ext: string }) => void;
  onRemove: (idx: number) => void;
}) {
  const { c } = useTheme();

  async function fromCamera() {
    let perm = await ImagePicker.getCameraPermissionsAsync();
    if (!perm.granted) {
      perm = await ImagePicker.requestCameraPermissionsAsync();
    }
    if (!perm.granted) {
      Alert.alert(
        'Camera access needed',
        perm.canAskAgain
          ? 'Allow camera in the prompt to take photos.'
          : 'Camera permission is denied. Enable it in Settings → StockPilot.',
      );
      return;
    }
    try {
      const result = await ImagePicker.launchCameraAsync({
        quality: 0.7,
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        cameraType: ImagePicker.CameraType.back,
      });
      if (result.canceled || !result.assets[0]) return;
      const a = result.assets[0];
      const ext = (a.uri.match(/\.([a-z0-9]+)$/i)?.[1] ?? 'jpg').toLowerCase();
      onAdd({ uri: a.uri, ext });
    } catch (e) {
      // iOS Simulator has no real camera; launchCameraAsync rejects.
      // Surface the error so the user knows to either run on a device
      // or use the library button.
      Alert.alert(
        'Camera unavailable',
        e instanceof Error ? e.message : 'The camera is not available on this device. Use Library instead.',
      );
    }
  }

  async function fromLibrary() {
    let perm = await ImagePicker.getMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    }
    if (!perm.granted) {
      Alert.alert('Photo access needed', 'Allow photo library to attach images.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      quality: 0.7,
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsMultipleSelection: true,
      selectionLimit: 5,
    });
    if (result.canceled) return;
    for (const a of result.assets) {
      const ext = (a.uri.match(/\.([a-z0-9]+)$/i)?.[1] ?? 'jpg').toLowerCase();
      onAdd({ uri: a.uri, ext });
    }
  }

  return (
    <View style={{ marginTop: 10 }}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 10 }}
      >
        {/* Camera and Library: buttons to VoiceOver (they had no role), the
            card fill with the control border. */}
        <Pressable
          onPress={fromCamera}
          accessibilityRole="button"
          style={({ pressed }) => [
            photoStyles.photoBtn,
            { borderColor: c.hair2, backgroundColor: c.card, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Camera size={20} color={c.ink} strokeWidth={1.5} />
          <Mono size={10} tracking={0.06} color={c.ink} style={{ marginTop: 4 }}>
            CAMERA
          </Mono>
        </Pressable>
        <Pressable
          onPress={fromLibrary}
          accessibilityRole="button"
          style={({ pressed }) => [
            photoStyles.photoBtn,
            { borderColor: c.hair2, backgroundColor: c.card, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <ImageIcon size={20} color={c.ink} strokeWidth={1.5} />
          <Mono size={10} tracking={0.06} color={c.ink} style={{ marginTop: 4 }}>
            LIBRARY
          </Mono>
        </Pressable>
        {photos.map((p, idx) => (
          // A staged photo on the photo ground (white in both modes,
          // DESIGN-SPEC 6.14) with the hairline edge.
          <View key={`${p.uri}-${idx}`} style={[photoStyles.photoThumb, { borderColor: c.hair }]}>
            <Image source={{ uri: p.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
            {/* Remove: a named button (VoiceOver found an icon with no words)
                in a 44pt frame in the corner around the same small circle,
                drawn on the card in the device's mode (it was white on a fixed
                dark wash, 20pt with hitSlop). */}
            <Pressable
              onPress={() => onRemove(idx)}
              accessibilityRole="button"
              accessibilityLabel={`Remove photo ${idx + 1}`}
              style={({ pressed }) => [
                photoStyles.photoRemoveFrame,
                { opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <View
                style={[photoStyles.photoRemove, { backgroundColor: c.card, borderColor: c.hair2 }]}
              >
                <X size={12} color={c.ink} strokeWidth={2} />
              </View>
            </Pressable>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const photoStyles = StyleSheet.create({
  photoBtn: {
    width: 80,
    height: 80,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  photoThumb: {
    width: 80,
    height: 80,
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
    backgroundColor: PHOTO_BACKGROUND,
  },
  // The 44pt target in the thumbnail's top-right corner; the visible circle
  // sits in it where the old 20pt one sat (4pt in from each edge).
  photoRemoveFrame: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: MIN_TAP,
    height: MIN_TAP,
    alignItems: 'flex-end',
    paddingTop: 4,
    paddingRight: 4,
  },
  photoRemove: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

/**
 * Manual add-item / add-book screen. Mirrors the web form at
 * /dashboard/inventory/new (and /dashboard/books/new) so anything you
 * can fill in on web is fillable on mobile too. Fields cover:
 *
 *   • Basics:        name, sku, barcode, model number, description
 *   • Classification: category, supplier
 *   • Location:      warehouse, charter, primary location, rack#, rack row
 *   • Pricing:       unit cost, retail price
 *   • Stock:         on hand (initial qty), reorder at, reorder qty,
 *                    unit of measure
 *
 * Type is fixed by the route param (?type=product or ?type=book) — the
 * Items and Books drawer entries push to different URLs so the entry
 * point determines item_type. No in-form type toggle (web has one but
 * mobile splits the flow per drawer entry to keep the form focused).
 *
 * For books, rack number/row write to custom_fields.book_rack_* (the
 * web app keys); for products they write to custom_fields.rack_*.
 *
 * THIS SCREEN HOLDS NO CREATION RULES. It collects strings, hands them to
 * src/lib/item-create.ts (which parses them with the SAME zod the web uses),
 * and POSTs to the Bearer API. It previously built raw PostgREST inserts and
 * ran its own sized fan-out with a hardcoded nine-letter size list, which
 * silently skipped every length cap, numeric bound, permission check, plan
 * limit, custom-field rule, audit event and bin_location stamp the web
 * enforces. See the module doc in src/lib/item-create.ts.
 */
export default function NewItem() {
  const router = useRouter();
  const { user } = useAuth();
  // Create into the ACTIVE workspace org (was useOrg's .limit(1), which
  // created items in the user's first org regardless of the switcher).
  const { activeOrgId: orgId } = useWorkspace();
  // What a yes to "Create new rack?" can do for this member (2026-10-25): a
  // Staff member cannot create racks (no Manage locations), so the question
  // says so, the server's own rule (newRackBlockerFor).
  const { role } = useRole();
  const permissions = useEffectivePermissions();
  // Creating needs items:create, which the server asserts. A member without
  // it (a viewer reaching this form by a link, or from an older screen) is
  // told so beside Create and refused before anything is sent; while it is
  // not known yet, the server decides, as before (screen-access.ts).
  const createAccess = usePermissionAccess('items:create');
  const { c } = useTheme();
  // Liquid Glass (inferred: the DS fields as a native grouped form with the
  // iOS Item board's size chips): the scene behind the form, Back in the glass
  // nav, the cards, fields and chips in their glass looks, and the Create bar
  // on the glass-strong fill; every field, picker, size run and check stays.
  const lg = useGlass();
  const params = useLocalSearchParams<{ barcode?: string; type?: string }>();
  const itemType: 'product' | 'book' = params.type === 'book' ? 'book' : 'product';
  const isBook = itemType === 'book';

  // Basics
  const [name, setName] = React.useState('');
  const [sku, setSku] = React.useState('');
  const [barcode, setBarcode] = React.useState(params.barcode ?? '');
  const [modelNumber, setModelNumber] = React.useState('');
  const [description, setDescription] = React.useState('');

  // Classification + location lookups
  const [categories, setCategories] = React.useState<
    {
      id: string;
      name: string;
      supports_sizes: boolean;
      size_scale_id: string | null;
      parent_id: string | null;
      /** 0294. Non-null is what makes a create SPORTS-shaped; null everywhere else. */
      sports_subcategory_key: string | null;
      default_unit_of_measure: string | null;
      /** 0294. A custom subcategory's own profile; read by the server's rule. */
      tracking_profile: unknown;
    }[]
  >([]);
  const [suppliers, setSuppliers] = React.useState<{ id: string; name: string }[]>([]);
  const [locations, setLocations] = React.useState<{ id: string; name: string }[]>([]);
  const [charters, setCharters] = React.useState<{ id: string; name: string }[]>([]);
  const [warehouses, setWarehouses] = React.useState<CachedWarehouse[]>([]);
  // What the warehouse sentence may say: how many are listed, and whether this member sees every one
  // (an unknown role keeps the cache sentence).
  const whContext = { listed: warehouses.length, seesEvery: role ? isManagerOrAbove(role) : true };

  const [categoryId, setCategoryId] = React.useState<string | null>(null);
  const [supplierId, setSupplierId] = React.useState<string | null>(null);
  const [primaryLocationId, setPrimaryLocationId] = React.useState<string | null>(null);
  const [warehouseId, setWarehouseId] = React.useState<string | null>(null);
  const [pickedCharterId, setCharterId] = React.useState<string | null>(null);
  // The member's own warehouse assignments, for the charters the list offers
  // (null until read, or when the read failed: nothing is narrowed then and the
  // server's check decides).
  const [ownAssignments, setOwnAssignments] = React.useState<CharterScopeAssignment[] | null>(null);
  const userId = user?.id ?? null;
  React.useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void readOwnCharterAssignments(supabase, userId).then((rows) => {
      if (!cancelled) setOwnAssignments(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);
  // The rack boxes are UNCONTROLLED, and Save reads these refs, not state.
  // 2026-09-24: a create typed as 17-B reached the server as "1-B" and minted a
  // new rack. A controlled input on this form re-renders all ~30 fields per
  // keystroke, and a lagging `value` round trip can put stale text back into
  // the native box. The ref takes each onChangeText's full text synchronously,
  // so what Save sends is what the box last reported. The state copies only
  // drive the destination line under the boxes.
  const [rackNumber, setRackNumber] = React.useState('');
  const [rackRow, setRackRow] = React.useState('');
  // The id of an item the server saved with zero on hand: a second tap opens it
  // instead of posting a second item.
  const savedAtZeroRef = React.useRef<string | null>(null);
  const rackNumberRef = React.useRef('');
  const rackRowRef = React.useRef('');

  // Pricing + stock
  const [unitCost, setUnitCost] = React.useState('');
  const [retailPrice, setRetailPrice] = React.useState('');
  const [onHand, setOnHand] = React.useState('0');
  const [reorderPoint, setReorderPoint] = React.useState('');
  const [reorderQuantity, setReorderQuantity] = React.useState('');
  // Left BLANK, not 'unit'. An empty box is the only honest way to say "no
  // preference", and the server then stamps the category's counting unit
  // (PAIR for a shoe category). Sending a literal 'unit' would overrule it.
  const [unitOfMeasure, setUnitOfMeasure] = React.useState('');

  // Size variants — only meaningful when the selected category has
  // supports_sizes = true (e.g. "Swag" / shirts). The size VOCABULARY comes
  // from the category's size scale (migration 0294), never from a list in this
  // file: the nine apparel letters that used to live here could not express a
  // shoe run ('9', '9.5', '10'...) at all, and were one of five copies of the
  // same list that had already drifted apart.
  const [sizeOptions, setSizeOptions] = React.useState<string[]>([]);
  const [sizesLoading, setSizesLoading] = React.useState(false);
  const [sizeQty, setSizeQty] = React.useState<Record<string, string>>({});

  // Group-identity attributes (brand/model/team/season/...). Held as plain
  // state, exactly as the web form holds them outside react-hook-form, and
  // merged into the submit payload by buildSportsGroupPayload. They are NOT
  // cleared when the category changes — neither does web, and a user who typed
  // "Nike" then corrected Shoes -> Running Shoes should not have to retype it.
  const [sportsGroupFields, setSportsGroupFields] = React.useState<SportsGroupFieldValues>(
    EMPTY_SPORTS_GROUP_FIELDS,
  );

  // Variant attributes the category REQUIRES on a single-item create
  // (2026-09-29: a Jersey create was refused "A size is required" with no size
  // box anywhere on the screen). Cleared whenever the category changes, so a
  // size typed for Jerseys never rides along on a plain item.
  const [variantSize, setVariantSize] = React.useState('');
  const [variantSizeSystem, setVariantSizeSystem] = React.useState<string | null>(null);
  const [jerseyNumber, setJerseyNumber] = React.useState('');
  function chooseCategory(id: string | null) {
    setCategoryId(id);
    setVariantSize('');
    setVariantSizeSystem(null);
    setJerseyNumber('');
  }

  // Photos staged in-memory. Each entry holds the local URI + extension;
  // they upload after the inventory_items row is created (the storage
  // path needs the new item id).
  const [photos, setPhotos] = React.useState<{ uri: string; ext: string }[]>([]);

  const [busy, setBusy] = React.useState(false);
  // Measured height of the pinned Save footer. It grows with Dynamic Type
  // because the button label wraps, so the ScrollView's bottom reservation has
  // to follow it rather than sit on a constant. null until the first layout.
  const [footerHeight, setFooterHeight] = React.useState<number | null>(null);

  const selectedCategory = React.useMemo(
    () => categories.find((c) => c.id === categoryId) ?? null,
    [categories, categoryId],
  );
  // ── Sports group identity ────────────────────────────────────────────────
  // Which inputs render is the shared decision (sportsGroupFieldsFor), bound to
  // the subcategory's supportedAttributes exactly as the web form binds them —
  // never a hardcoded per-subcategory branch in this screen.
  const sportsSubcategoryKey = isBook
    ? null
    : (selectedCategory?.sports_subcategory_key ?? null);
  // The category's own profile too (a custom subcategory), read by the server's
  // rule — the same one that decides what a save is refused for.
  const sportsTrackingProfile = isBook ? null : (selectedCategory?.tracking_profile ?? null);
  const sportsProfile = React.useMemo(
    () => sportsProfileFor(sportsSubcategoryKey, sportsTrackingProfile),
    [sportsSubcategoryKey, sportsTrackingProfile],
  );
  const sportsGroupFieldDefs = React.useMemo(
    () => sportsGroupFieldsFor(sportsSubcategoryKey, sportsTrackingProfile),
    [sportsSubcategoryKey, sportsTrackingProfile],
  );
  const sportsHomeAway = React.useMemo(
    () => sportsShowsHomeAway(sportsSubcategoryKey, sportsTrackingProfile),
    [sportsSubcategoryKey, sportsTrackingProfile],
  );
  const sportsProfileLabel = React.useMemo(
    () => sportsProfileLabelFor(sportsSubcategoryKey, sportsTrackingProfile).toUpperCase(),
    [sportsSubcategoryKey, sportsTrackingProfile],
  );

  const sizesEnabled = !isBook && (selectedCategory?.supports_sizes ?? false);
  // The size run needs an actual vocabulary. When a sized category resolves no
  // scale at all, the screen degrades to a normal single-item create (with the
  // ON HAND box back) instead of stranding the user on a Create button that can
  // only ever say "pick a size".
  const variantsEnabled = sizesEnabled && sizeOptions.length > 0;

  // ── What the category requires ───────────────────────────────────────────
  // The scale the SERVER checks against (the category's own, else its
  // parent's) and that scale's size system, which fills an omitted one on save.
  const requirementScaleId =
    selectedCategory?.size_scale_id ??
    categories.find((c) => c.id === selectedCategory?.parent_id)?.size_scale_id ??
    null;
  const [scaleSystemRead, setScaleSystemRead] = React.useState<{
    scaleId: string;
    system: string | null;
    known: boolean;
  } | null>(null);
  React.useEffect(() => {
    if (!requirementScaleId || !sportsProfile) return;
    let cancelled = false;
    void Promise.resolve(
      supabase.from('size_scales').select('size_system').eq('id', requirementScaleId).maybeSingle(),
    )
      .then(({ data, error }) => {
        if (cancelled) return;
        setScaleSystemRead({
          scaleId: requirementScaleId,
          system: (data as { size_system: string | null } | null)?.size_system ?? null,
          // A failed read is UNKNOWN, never "no system": the size-system
          // question is then left to the server, which reads the scale itself.
          known: !error,
        });
      })
      .catch(() => {
        if (!cancelled) setScaleSystemRead({ scaleId: requirementScaleId, system: null, known: false });
      });
    return () => {
      cancelled = true;
    };
  }, [requirementScaleId, sportsProfile]);
  const scaleRead = scaleSystemRead?.scaleId === requirementScaleId ? scaleSystemRead : null;
  const scaleSizeSystem = scaleRead?.system ?? null;
  const scaleSystemKnown = !requirementScaleId || (scaleRead?.known ?? false);
  const scaleSystemState: 'known' | 'pending' | 'unknown' = !requirementScaleId
    ? 'known'
    : scaleRead
      ? scaleRead.known
        ? 'known'
        : 'unknown'
      : 'pending';
  // Which variant inputs this create must show. While the size scale is still
  // loading the path is not decided yet, so nothing extra flashes on screen
  // (and save() waits for it). A size system is asked for only when the scale
  // does not set one.
  const requiredInputs = sportsRequiredInputs(sportsProfile, {
    sizeRun: variantsEnabled || sizesLoading,
    scaleSizeSystem,
    scaleSystem: scaleSystemState,
  });
  const sizeExample = sizePlaceholder({ profile: sportsProfile, sizeSystem: scaleSizeSystem });

  /**
   * The category list, with each category's size scale when the database has
   * one.
   *
   * `categories.size_scale_id` arrives with migration 0294. Asking for it
   * against an environment that has not applied 0294 yet does NOT return the
   * other columns — PostgREST rejects the whole select with "column does not
   * exist", so the category picker would come back EMPTY. A missing size scale
   * must only cost the size chips, never the picker, so the widened read falls
   * back to the narrow one this screen has always used.
   */
  const loadCategories = React.useCallback(async (org: string) => {
    type Row = {
      id: string;
      name: string;
      supports_sizes: boolean | null;
      size_scale_id?: string | null;
      parent_id?: string | null;
      sports_subcategory_key?: string | null;
      default_unit_of_measure?: string | null;
      tracking_profile?: unknown;
    };
    const run = (columns: string) =>
      supabase
        .from('categories')
        .select(columns)
        .eq('organization_id', org)
        .is('deleted_at', null)
        .order('name', { ascending: true });
    // `sports_subcategory_key`, `default_unit_of_measure` and `tracking_profile`
    // arrive with 0294 alongside `size_scale_id`, so they ride the SAME widened
    // select and the SAME fallback — one extra column set, not a second round
    // trip.
    let resp = await run(
      'id, name, supports_sizes, size_scale_id, parent_id, sports_subcategory_key, default_unit_of_measure, tracking_profile',
    );
    if (resp.error) resp = await run('id, name, supports_sizes');
    return ((resp.data ?? []) as unknown as Row[]).map((r) => ({
      id: r.id,
      name: r.name,
      supports_sizes: !!r.supports_sizes,
      size_scale_id: r.size_scale_id ?? null,
      parent_id: r.parent_id ?? null,
      sports_subcategory_key: r.sports_subcategory_key ?? null,
      default_unit_of_measure: r.default_unit_of_measure ?? null,
      tracking_profile: r.tracking_profile ?? null,
    }));
  }, []);

  React.useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    void (async () => {
      const [whs, cats, supsResp, locsResp, chtsResp] = await Promise.all([
        listWarehouses(),
        loadCategories(orgId),
        supabase
          .from('suppliers')
          .select('id, name')
          .eq('organization_id', orgId)
          .is('deleted_at', null)
          .order('name', { ascending: true }),
        supabase
          .from('locations')
          .select('id, name')
          .eq('organization_id', orgId)
          .is('deleted_at', null)
          // Sites only — racks/shelves/crates and the staging/unplaced system
          // slots aren't stocking locations to assign an item's primary location.
          .in('type', ['warehouse', 'room', 'vehicle', 'jobsite'])
          .order('name', { ascending: true }),
        supabase
          .from('charters')
          .select('id, name')
          .eq('organization_id', orgId)
          .order('name', { ascending: true }),
      ]);
      if (cancelled) return;
      setWarehouses(whs);
      if (whs.length > 0) setWarehouseId(whs[0]?.id ?? null);
      setCategories(cats);
      setSuppliers((supsResp.data ?? []) as { id: string; name: string }[]);
      setLocations((locsResp.data ?? []) as { id: string; name: string }[]);
      setCharters((chtsResp.data ?? []) as { id: string; name: string }[]);
    })();
    return () => {
      cancelled = true;
    };
  }, [orgId, loadCategories]);

  // ── Where the stock will go ──────────────────────────────────────────────
  // The warehouse the server will create in: the chip, or the only warehouse
  // this user has (a warehouse-scoped user's is forced server-side anyway).
  const rackWarehouseId =
    warehouseId ?? (warehouses.length === 1 ? (warehouses[0]?.id ?? null) : null);
  // Only the charters this member may save under in that warehouse
  // (chartersForNewItem), so the list does not offer one the save refuses.
  const offeredCharters = React.useMemo(
    () => chartersForNewItem({ charters, role, assignments: ownAssignments, warehouseId: rackWarehouseId }),
    [charters, role, ownAssignments, rackWarehouseId],
  );
  // A warehouse change that leaves the picked charter unoffered drops it to
  // Generic: what the list shows and what Save sends is this one value, never
  // a charter the list does not offer.
  const charterId =
    pickedCharterId && offeredCharters.some((c) => c.id === pickedCharterId) ? pickedCharterId : null;
  const rackWarehouseName = warehouses.find((w) => w.id === rackWarehouseId)?.name ?? null;
  // That warehouse's racks, for the line under the rack boxes. Keyed by the
  // warehouse it was read for, so a chip change never shows the old list.
  // `names` null = the read failed (never treated as "no racks").
  const [rackNames, setRackNames] = React.useState<{
    warehouseId: string;
    names: string[] | null;
  } | null>(null);
  React.useEffect(() => {
    if (!orgId || !rackWarehouseId) return;
    let cancelled = false;
    void loadWarehouseRackNames(orgId, rackWarehouseId).then((names) => {
      if (!cancelled) setRackNames({ warehouseId: rackWarehouseId, names });
    });
    return () => {
      cancelled = true;
    };
  }, [orgId, rackWarehouseId]);
  const rackHint = rackWarehouseId
    ? rackDestinationHint({
        binLocation: deriveRackFields({
          itemType,
          modelNumber: '',
          rackNumber,
          rackRow,
          customFields: {},
        }).binLocation,
        warehouseName: rackWarehouseName,
        existingRacks: rackNames?.warehouseId === rackWarehouseId ? rackNames.names : undefined,
      })
    : null;

  // Load the selected category's size vocabulary. A category that carries its
  // own scale (a shoe category -> US Men's, halves included) uses it VERBATIM;
  // one that only has supports_sizes falls back to the BUILT-IN apparel_alpha
  // system scale seeded by migration 0294 — read from the database, so there is
  // still no size list in this file. Both are ordered by the scale's
  // sort_order: sizes are ordered, never alphabetical.
  //
  // The FALLBACK is narrowed to the canonical letters (see
  // apparelFallbackSizeOptions). The seeded scale is deliberately the union of
  // every spelling in the codebase, aliases included, so offering it whole
  // would put XXL and 2XL on screen as two chips for one shirt — and today
  // EVERY category takes this branch, because no category has a scale yet.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- category-change reset: the sync sets clear the per-category size draft and raise the loading flag before the post-await scale fetch
    setSizeQty({});
    if (!sizesEnabled) {
      setSizeOptions([]);
      // A request for the PREVIOUS category may still be in flight; its
      // cleanup cancels it, and a cancelled request skips its own reset, so
      // the flag would stay on and keep the required Size box hidden.
      setSizesLoading(false);
      return;
    }
    let cancelled = false;
    setSizesLoading(true);
    void (async () => {
      try {
        let scaleId = selectedCategory?.size_scale_id ?? null;
        const isFallback = !scaleId;
        if (!scaleId) {
          const { data: fallback } = await supabase
            .from('size_scales')
            .select('id')
            .is('organization_id', null)
            .eq('key', 'apparel_alpha')
            .maybeSingle();
          scaleId = (fallback as { id: string } | null)?.id ?? null;
        }
        if (!scaleId) {
          if (!cancelled) setSizeOptions([]);
          return;
        }
        const { data } = await supabase
          .from('size_scale_values')
          .select('value, sort_order')
          .eq('size_scale_id', scaleId)
          .order('sort_order', { ascending: true });
        if (cancelled) return;
        const rows = (data ?? []) as { value: string; sort_order: number }[];
        setSizeOptions(
          isFallback ? apparelFallbackSizeOptions(rows) : sizeOptionsFromScale(rows),
        );
      } catch {
        // A missing scale is not an error the user can act on — fall through to
        // the plain single-item create rather than blocking the screen.
        if (!cancelled) setSizeOptions([]);
      } finally {
        if (!cancelled) setSizesLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sizesEnabled, selectedCategory?.size_scale_id]);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  function suggestSku() {
    const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    setSku(`SP-${rand}`);
  }

  async function uploadPhotosFor(itemId: string, tally: PhotoTally) {
    // Sends each staged photo through the server (lib/item-photo-upload.ts:
    // resized on the device, then mint, upload and finalize, where the server
    // checks the photo, makes its thumbnail and writes its row). The first
    // photo SAVED is the main one, so the detail screen and list thumbs pick
    // it up. Every outcome is counted: save() tells the person about any
    // photo that was not saved (stage 6c-1a; it used to be a console line).
    if (photos.length === 0) return;
    let isFirst = true;
    for (const p of photos) {
      const upload = await uploadItemPhoto({
        itemId,
        uri: p.uri,
        placement: { kind: 'add', primary: isFirst },
      });
      countPhoto(tally, upload);
      if (upload.ok) isFirst = false;
      else console.warn('[new-item] photo not saved:', upload.error);
    }
  }

  /**
   * The screen's raw strings, exactly as typed. No rules, no coercion.
   *
   * The one derivation is the SPORTS group, and it is not a rule either: it
   * mirrors what the web item form puts in the same payload
   * (`sportsGroupPayload`), and every key it implies is still computed
   * server-side. Without it a shoe style added from a phone saved three loose
   * variants and no product group at all, so it never rolled up, never showed
   * in the size-count picker, and could never be size-run ordered.
   */
  function currentForm(): ItemFormState {
    const sportsGroup = buildSportsGroupPayload({
      itemName: name,
      categoryId,
      groupFields: sportsGroupFields,
      category: selectedCategory
        ? {
            subcategoryKey: selectedCategory.sports_subcategory_key,
            trackingProfile: selectedCategory.tracking_profile,
            defaultUnitOfMeasure: selectedCategory.default_unit_of_measure,
            parentDefaultUnitOfMeasure:
              categories.find((c) => c.id === selectedCategory.parent_id)
                ?.default_unit_of_measure ?? null,
          }
        : null,
    });
    return {
      ...sportsGroup,
      name,
      sku,
      barcode,
      modelNumber,
      description,
      categoryId,
      supplierId,
      primaryLocationId,
      warehouseId,
      charterId,
      // The refs, not state: see rackNumberRef.
      rackNumber: rackNumberRef.current,
      rackRow: rackRowRef.current,
      unitCost,
      retailPrice,
      onHand,
      reorderPoint,
      reorderQuantity,
      unitOfMeasure,
      itemType,
      customFields: {},
      // Only what the screen is SHOWING. A value typed for the previous
      // category is already cleared (chooseCategory); this also keeps a
      // hidden box from ever reaching the server.
      ...(requiredInputs.size ? { variantSize } : {}),
      ...(requiredInputs.sizeSystem ? { variantSizeSystem } : {}),
      ...(requiredInputs.jerseyNumber ? { jerseyNumber } : {}),
    };
  }

  /**
   * The 2026-07-23 new-rack guard, on the one path that never had it.
   *
   * The server's manual-create auto-place resolves-or-CREATES the typed rack
   * and moves the opening stock onto it, silently. So before sending, a rack
   * that does not exist in the warehouse is confirmed, with near-matches
   * offered first ("1-B does not exist in Warehouse A yet... Did you mean 17-B?").
   * The racks are read FRESH here, not from the hint's copy, because another
   * operator may have added one since the screen opened.
   *
   * Returns the form to save (the typed one, or one pointed at the near-match
   * the operator picked), or null when they cancelled.
   */
  async function confirmRackForCreate(
    form: ItemFormState,
    units: number,
  ): Promise<ItemFormState | null> {
    const label = deriveRackFields(form).binLocation;
    if (!label || !(units > 0) || !orgId) return form;
    const whId =
      form.warehouseId ?? (warehouses.length === 1 ? (warehouses[0]?.id ?? null) : null);
    const existing = whId ? await loadWarehouseRackNames(orgId, whId) : null;
    const check = checkCreateRack({
      binLocation: label,
      units,
      warehouseName: warehouses.find((w) => w.id === whId)?.name ?? null,
      existingRacks: existing,
      // Only once the role and the effective permissions are known. Until
      // then, the words for a yes that creates the rack: saying "no rack" over
      // a yes that creates one is the answer this question exists to stop.
      blockedBy: role && permissions ? newRackBlockerFor({ role, permissions }) : null,
    });
    if (check.kind === 'none' || check.kind === 'existing') return form;
    const choice = await askAboutNewRack(check);
    if (choice === 'cancel') return null;
    if (choice === 'create') return form;
    // The suggestion is an existing rack's own label ("17-B"). The shared
    // decomposer splits a whole label typed into the number box, so this
    // rebuilds exactly the fields that label would have produced.
    return { ...form, rackNumber: choice.use, rackRow: '' };
  }

  async function save() {
    if (busy) return;
    if (createAccess === 'denied') {
      Alert.alert('Not allowed', ITEMS_CREATE_NOT_ALLOWED);
      return;
    }
    if (!user || !orgId) {
      Alert.alert('Not signed in', 'Sign in again to add inventory.');
      return;
    }

    // Which path this save takes (a size run or one item) is decided by the
    // category's size scale. While it loads, the required inputs are hidden and
    // `variantsEnabled` is still false, so a save now would take the one-item
    // path and be refused for a Size box that is not on screen.
    if (sizesLoading) {
      Alert.alert('Sizes are still loading', "Wait for this category's sizes, then save again.");
      return;
    }

    const form = currentForm();
    setBusy(true);
    try {
      // ── Sized run ────────────────────────────────────────────────────────
      // ONE request. The fan-out itself — the per-variant name, the SKU
      // suffix, the size-scale check, the normalized size, variant_key, the
      // tracking-type stamp, the plan limit, the initial stock movements and
      // the audit rows — is InventoryService.bulkCreateSizedVariants'. This
      // screen only says which sizes and how many of each.
      if (variantsEnabled) {
        const variants = collectSizedVariants(sizeOptions, sizeQty);
        if (variants.length === 0) {
          // Guidance, not a rule: the shared schema refuses an empty run too
          // (variants.min(1)), this just says it in words a picker can act on.
          Alert.alert(
            'Pick at least one size',
            'Set a quantity on at least one size, or change the category.',
          );
          return;
        }
        // The category's required attributes, by the server's own rule, asked
        // BEFORE the request so the alert can say which field to fill.
        const runRequirement = sportsRequirementAlert(sportsProfile, form, {
          sizeRun: true,
          scaleSizeSystem,
          scaleSystemKnown,
        });
        if (runRequirement) {
          Alert.alert(runRequirement.title, runRequirement.body);
          return;
        }
        const checked = buildSizedVariantsInput(form, variants);
        if (!checked.ok) {
          Alert.alert('Check the form', describeFailure(checked, whContext));
          return;
        }
        const rackForm = await confirmRackForCreate(
          form,
          variants.reduce((sum, v) => sum + v.quantity, 0),
        );
        if (!rackForm) return;
        const built = rackForm === form ? checked : buildSizedVariantsInput(rackForm, variants);
        if (!built.ok) {
          Alert.alert('Check the form', describeFailure(built, whContext));
          return;
        }
        const { created, ids, placementFailed } = await submitSizedVariants(built.input);
        // Photos apply to every variant the same way (shared design).
        const tally = emptyPhotoTally();
        for (const id of ids) await uploadPhotosFor(id, tally);
        // The phone is the surface where this matters most: the operator is
        // standing in the warehouse and is about to walk away believing the
        // stock is on the rack they just typed.
        const placeAlert = placementAlertFor(
          `${created} size${created === 1 ? '' : 's'} added`,
          placementFailed,
        );
        const photoAlert = newItemPhotoFailureAlert(tally, { sizeRun: true });
        if (photoAlert) {
          // The sizes' own message first, then the photos': navigation waits
          // for the last OK, so neither alert is torn down with the screen.
          const first = placeAlert ?? {
            title: 'Variants created',
            body: `${created} size${created === 1 ? '' : 's'} added.`,
          };
          Alert.alert(first.title, first.body, [
            {
              text: 'OK',
              onPress: () =>
                Alert.alert(photoAlert.title, photoAlert.body, [
                  { text: 'OK', onPress: () => router.replace('/') },
                ]),
            },
          ]);
          return;
        }
        if (placeAlert) {
          Alert.alert(placeAlert.title, placeAlert.body);
        } else {
          Alert.alert(
            'Variants created',
            `${created} size${created === 1 ? '' : 's'} added.`,
          );
        }
        router.replace('/');
        return;
      }

      // ── Single item ──────────────────────────────────────────────────────
      // No adjust_stock call afterwards: the server writes the `initial`
      // stock movement inside create(), so calling the RPC from here would
      // double-count the opening quantity.
      // The server already saved this item with zero on hand: open it, never add a second.
      if (savedAtZeroRef.current) {
        router.replace({ pathname: '/item/[id]', params: { id: savedAtZeroRef.current } });
        return;
      }
      const singleRequirement = sportsRequirementAlert(sportsProfile, form, {
        sizeRun: false,
        scaleSizeSystem,
        scaleSystemKnown,
      });
      if (singleRequirement) {
        Alert.alert(singleRequirement.title, singleRequirement.body);
        return;
      }
      const checked = buildCreateItemInput(form);
      if (!checked.ok) {
        Alert.alert('Check the form', describeFailure(checked, whContext));
        return;
      }
      const rackForm = await confirmRackForCreate(
        form,
        Number(checked.input.quantityOnHand) || 0,
      );
      if (!rackForm) return;
      const built = rackForm === form ? checked : buildCreateItemInput(rackForm);
      if (!built.ok) {
        Alert.alert('Check the form', describeFailure(built, whContext));
        return;
      }
      const { id, placementFailed } = await submitCreateItem(built.input);
      const tally = emptyPhotoTally();
      await uploadPhotosFor(id, tally);
      const singleAlert = placementAlertFor('Item created', placementFailed);
      const photoAlert = newItemPhotoFailureAlert(tally, { sizeRun: false });
      const openItem = () => router.replace({ pathname: '/item/[id]', params: { id } });
      // Photos not saved (stage 6c-1a): the item IS saved; Add photo opens it
      // with its add-photo sheet (the item screen's addPhoto parameter), which
      // adds without replacing a photo that was saved.
      const tellPhotos = photoAlert
        ? () =>
            Alert.alert(photoAlert.title, photoAlert.body, [
              { text: 'Later', style: 'cancel', onPress: openItem },
              {
                text: 'Add photo',
                onPress: () =>
                  router.replace({ pathname: '/item/[id]', params: { id, addPhoto: '1' } }),
              },
            ])
        : null;
      if (singleAlert) {
        // Navigation is deferred into the button handler on purpose. This path
        // otherwise shows NO confirmation at all — it goes straight to the new
        // item — so firing an Alert and replacing the route in the same tick
        // would tear the alert down with the screen and the operator would
        // never see it. The one case where the warning exists is the one case
        // where the screen has to wait.
        Alert.alert(singleAlert.title, singleAlert.body, [
          { text: 'OK', onPress: tellPhotos ?? openItem },
        ]);
        return;
      }
      if (tellPhotos) {
        // Deferred navigation, for the same reason.
        tellPhotos();
        return;
      }
      openItem();
    } catch (e) {
      // A required-attribute refusal names its field in the title.
      const failed = saveErrorAlert(e);
      // The server answered "saved" before any photo picked on the form was
      // sent (N38a): attach them to the one saved item, or say that none of a
      // run's were saved (the existing sizes sentence).
      let photoAlert: { title: string; body: string } | null = null;
      const photoPlan = photosAfterSavedRefusal(failed, photos.length);
      if (photoPlan && 'attachTo' in photoPlan) {
        const tally = emptyPhotoTally();
        await uploadPhotosFor(photoPlan.attachTo, tally);
        photoAlert = newItemPhotoFailureAlert(tally, { sizeRun: false });
      } else if (photoPlan) {
        photoAlert = newItemPhotoFailureAlert(photoPlan.notAttached, { sizeRun: true });
      }
      // OK goes on to the photos' alert when there is one, then leaves the screen.
      // For the one saved item that alert says "Tap Add photo", so it has the
      // normal path's buttons: Later opens the item, Add photo opens it with
      // its add-photo sheet. A run of sizes has no one item: a single OK.
      const leave = (go: () => void, addPhoto?: () => void) => () => {
        if (photoAlert) {
          const tellPhotos = photoAlert;
          Alert.alert(
            tellPhotos.title,
            tellPhotos.body,
            addPhoto
              ? [
                  { text: 'Later', style: 'cancel', onPress: go },
                  { text: 'Add photo', onPress: addPhoto },
                ]
              : [{ text: 'OK', onPress: go }],
          );
        } else {
          go();
        }
      };
      if (failed.openItemId) {
        // The item IS saved: the alert says so, and OK opens it. Navigation
        // waits for the button so the alert is not torn down with the screen.
        const savedId = failed.openItemId;
        savedAtZeroRef.current = savedId;
        Alert.alert(failed.title, failed.body, [
          {
            text: 'OK',
            onPress: leave(
              () => router.replace({ pathname: '/item/[id]', params: { id: savedId } }),
              () =>
                router.replace({
                  pathname: '/item/[id]',
                  params: { id: savedId, addPhoto: '1' },
                }),
            ),
          },
        ]);
      } else if (failed.openList) {
        // Several sizes ARE saved with their quantities not recorded: the
        // alert says so, and OK goes to the list as a finished run does, so
        // nothing is added twice.
        Alert.alert(failed.title, failed.body, [
          { text: 'OK', onPress: leave(() => router.replace('/')) },
        ]);
      } else {
        Alert.alert(failed.title, failed.body);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
          {/* The outline button's recipe (the card with the control border), a
              real 44pt frame rather than a 30pt pill with hitSlop. */}
          <Pressable
            onPress={() => router.push('/scan')}
            accessibilityRole="button"
            accessibilityLabel="Scan instead"
            style={({ pressed }) => [
              styles.scanShortcut,
              { borderColor: c.hair2, backgroundColor: c.card, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Barcode size={14} color={c.ink} strokeWidth={1.6} />
            <Mono size={11} tracking={0.04} color={c.ink} style={{ fontFamily: FONT.display }}>
              Scan instead
            </Mono>
          </Pressable>
        </View>
        <View style={styles.head}>
          <Eyebrow>NEW {isBook ? 'BOOK' : 'ITEM'}</Eyebrow>
          <Display size={32} style={{ marginTop: 10 }}>
            Add <Em>{isBook ? 'a book.' : 'an item.'}</Em>
          </Display>
        </View>
      </SafeAreaView>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView
          // Dynamic Type: the reservation under the pinned footer is MEASURED,
          // not the old hand-tuned 140 (matched to a ~95pt footer). The footer
          // grows with the Create button's label (the shared Button grows to
          // the control ceiling; before it, the label wrapped and the footer
          // reached ~135pt, which buried the last field). 140 stays the floor.
          contentContainerStyle={{
            paddingHorizontal: 20,
            paddingBottom: footerReservation(footerHeight, 140),
          }}
          keyboardShouldPersistTaps="handled"
        >
          <SectionLabel>PHOTOS</SectionLabel>
          <PhotosSection
            photos={photos}
            onAdd={(p) => setPhotos((prev) => [...prev, p])}
            onRemove={(idx) =>
              setPhotos((prev) => prev.filter((_, i) => i !== idx))
            }
          />

          <SectionLabel>BASICS</SectionLabel>

          <Field label={isBook ? 'TITLE' : 'NAME'}>
            <BoxInput
              value={name}
              onChangeText={setName}
              placeholder={isBook ? 'A Brief History of Time' : 'Wireless mouse'}
              accessibilityLabel={isBook ? 'Title' : 'Name'}
            />
          </Field>

          <Row marginTop={SKU_ROW_GAP}>
            <Field
              flex
              label="SKU"
              trailing={
                // Auto fills a suggested SKU: a button to VoiceOver (it had no
                // role), in a 44pt frame that the field head gives back with
                // a negative margin, so the label row keeps its height.
                <Pressable
                  onPress={suggestSku}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.autoSku, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <Mono size={11} tracking={0.06} color={c.ink3}>
                    Auto
                  </Mono>
                </Pressable>
              }
            >
              <BoxInput
                value={sku}
                onChangeText={setSku}
                autoCapitalize="characters"
                placeholder="SP-AB1234"
                accessibilityLabel="SKU"
              />
            </Field>
            <Field flex label={isBook ? 'ISBN' : 'BARCODE'}>
              <BoxInput
                value={barcode}
                onChangeText={setBarcode}
                placeholder={isBook ? '9780553380163' : '012345678905'}
                accessibilityLabel={isBook ? 'ISBN' : 'Barcode'}
                keyboardType="numeric"
              />
            </Field>
          </Row>

          {/*
            Hidden during a size run. `bulkCreateSizedVariantsSchema` carries no
            model number and `InventoryService.bulkCreateSizedVariants` never
            writes `model_number`, so anything typed here on a sized category
            was silently dropped — the worst kind of field, one that looks
            saved. A box the server cannot honour must not be on screen. (Web's
            item form still renders it in its own sized mode and discards it the
            same way; that copy is out of this change's scope.)
          */}
          {variantsEnabled ? null : (
            <Field label={isBook ? 'AUTHOR' : 'MODEL NUMBER'}>
              <BoxInput
                value={modelNumber}
                onChangeText={setModelNumber}
                placeholder={isBook ? 'Stephen Hawking' : 'MX432LL/A'}
                accessibilityLabel={isBook ? 'Author' : 'Model number'}
              />
            </Field>
          )}

          <Field label="DESCRIPTION">
            <BoxInput
              value={description}
              onChangeText={setDescription}
              placeholder="Optional notes"
              accessibilityLabel="Description"
              multiline
              numberOfLines={3}
              style={styles.multiline}
            />
          </Field>

          <SectionLabel>CLASSIFICATION</SectionLabel>

          <ChipPickerField
            label="CATEGORY"
            options={categories}
            valueId={categoryId}
            onChange={chooseCategory}
          />

          <ChipPickerField
            label="SUPPLIER"
            options={suppliers}
            valueId={supplierId}
            onChange={setSupplierId}
            emptyText="No suppliers yet."
          />

          <SectionLabel>LOCATION</SectionLabel>

          {warehouses.length > 0 ? (
            <Field label="WAREHOUSE">
              <View style={styles.chipRow}>
                {warehouses.map((w) => {
                  const selected = warehouseId === w.id;
                  return (
                    <ChoiceChip
                      key={w.id}
                      label={w.name}
                      selected={selected}
                      check
                      onPress={() => setWarehouseId(selected ? null : w.id)}
                    />
                  );
                })}
              </View>
            </Field>
          ) : null}

          <ChipPickerField
            label="CHARTER"
            options={offeredCharters}
            valueId={charterId}
            onChange={setCharterId}
            emptyText={
              charters.length > 0 ? 'No charters you work in here.' : 'No charters configured.'
            }
            clearable
            clearLabel="Generic"
          />

          <ChipPickerField
            label="PRIMARY LOCATION"
            options={locations}
            valueId={primaryLocationId}
            onChange={setPrimaryLocationId}
            emptyText="No locations yet."
          />

          <Row>
            <Field flex label="RACK NUMBER">
              {/* Uncontrolled on purpose (no `value`): see rackNumberRef.
                  BoxInput passes no value of its own, so it stays uncontrolled. */}
              <BoxInput
                onChangeText={(t) => {
                  rackNumberRef.current = t;
                  setRackNumber(t);
                }}
                placeholder="38"
                accessibilityLabel="Rack number"
                autoCorrect={false}
                spellCheck={false}
              />
            </Field>
            <Field flex label="RACK ROW">
              <BoxInput
                onChangeText={(t) => {
                  rackRowRef.current = t;
                  setRackRow(t);
                }}
                placeholder="A"
                accessibilityLabel="Rack row"
                autoCapitalize="characters"
                autoCorrect={false}
                spellCheck={false}
              />
            </Field>
          </Row>
          {rackHint ? (
            // Where the stock will go, in the mode's warning ink for a new or
            // unchecked rack (the single-mode amber was 3.4:1 on light paper),
            // the secondary ink for a known one, and the muted ink while it
            // checks (the faint ink held it under AA).
            <Mono
              size={12}
              tracking={0.02}
              color={
                rackHint.tone === 'warn' ? c.warnText : rackHint.tone === 'ok' ? c.ink2 : c.ink3
              }
              style={{ marginTop: 6 }}
            >
              {rackHint.text}
            </Mono>
          ) : null}

          {/*
            GROUP IDENTITY. These are the slots `buildGroupKey` reads, not
            decoration: without them a phone-created shoe style keys as
            `shoes|name:...` while the same style on web keys as
            `shoes|nike|pegasus 41||`, and exact-key findOrCreate never matches
            the two — one product silently becomes two groups with its stock
            split between them. Which inputs appear is bound to the
            subcategory's supportedAttributes, exactly as web's SportsFields
            binds them.
          */}
          {sportsGroupFieldDefs.length > 0 || sportsHomeAway ? (
            <>
              <SectionLabel>{sportsProfileLabel} DETAILS</SectionLabel>
              {/* Helper lines in this form are information: the muted ink (the
                  faint ink held them under AA). */}
              <Mono size={11} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
                Optional, but they are what group this style with the same style
                added anywhere else.
              </Mono>
              {sportsGroupFieldDefs.map((f) => (
                <Field key={f.key} label={f.label}>
                  <BoxInput
                    value={sportsGroupFields[f.key]}
                    onChangeText={(v) =>
                      setSportsGroupFields((prev) => ({ ...prev, [f.key]: v }))
                    }
                    placeholder={f.placeholder}
                    accessibilityLabel={f.label}
                    autoCapitalize="words"
                  />
                </Field>
              ))}
              {sportsHomeAway ? (
                <Field label="HOME / AWAY">
                  <View style={styles.chipRow}>
                    {HOME_AWAY_OPTIONS.map((opt) => {
                      const selected = sportsGroupFields.homeAway === opt.value;
                      return (
                        <ChoiceChip
                          key={opt.value || 'none'}
                          label={opt.label}
                          selected={selected}
                          onPress={() =>
                            setSportsGroupFields((prev) => ({ ...prev, homeAway: opt.value }))
                          }
                        />
                      );
                    })}
                  </View>
                </Field>
              ) : null}
            </>
          ) : null}

          {sizesEnabled ? (
            <>
              <SectionLabel>SIZES & QUANTITIES</SectionLabel>
              {sizesLoading ? (
                <Mono size={11} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
                  Loading this category&apos;s size scale…
                </Mono>
              ) : sizeOptions.length === 0 ? (
                <Mono size={11} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
                  This category has no size scale yet. Saving creates one item.
                </Mono>
              ) : (
                <>
                  <Mono size={11} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
                    One item per size will be created. Leave a size at 0 to skip it.
                  </Mono>
                  <View style={{ marginTop: 10, gap: 8 }}>
                    {sizeOptions.map((sz) => (
                      <View key={sz} style={styles.sizeRow}>
                        {/* The size names the box beside it: the recessed fill
                            with the control border. */}
                        <View
                          style={[
                            styles.sizeBadge,
                            { borderColor: c.hair2, backgroundColor: c.sunk },
                          ]}
                        >
                          {/* One line, always — see styles.sizeBadge. The badge
                              grows to fit rather than breaking the size. */}
                          <Mono
                            size={12}
                            tracking={0.06}
                            color={c.ink}
                            numberOfLines={1}
                            style={{ fontFamily: FONT.display }}
                          >
                            {sz}
                          </Mono>
                        </View>
                        <BoxInput
                          value={sizeQty[sz] ?? ''}
                          onChangeText={(v) =>
                            setSizeQty((prev) => ({ ...prev, [sz]: v.replace(/[^0-9]/g, '') }))
                          }
                          placeholder="0"
                          // The size is beside the box, not in it: named so
                          // VoiceOver says which size's quantity this is.
                          accessibilityLabel={`${sz} quantity`}
                          keyboardType="numeric"
                          style={{ flex: 1 }}
                        />
                      </View>
                    ))}
                  </View>
                </>
              )}
            </>
          ) : null}

          {/*
            REQUIRED VARIANT ATTRIBUTES. Only what the category's profile
            requires, and only where this path can carry it: a size run answers
            the size itself (one row per size) and takes its size system from
            the category's scale, so on that path only a required jersey number
            appears. The same rule refuses the save if one is left empty.
          */}
          {requiredInputs.size || requiredInputs.sizeSystem || requiredInputs.jerseyNumber ? (
            <>
              <SectionLabel>{sportsProfileLabel} VARIANT</SectionLabel>
              <Mono size={11} tracking={0.04} color={c.ink3} style={{ marginTop: 4 }}>
                Required for {sportsProfile?.label ?? 'this category'}.
              </Mono>
              {requiredInputs.size ? (
                <Field label="SIZE">
                  <BoxInput
                    value={variantSize}
                    onChangeText={setVariantSize}
                    placeholder={`e.g. ${sizeExample}`}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    spellCheck={false}
                    accessibilityLabel="Size, required"
                  />
                </Field>
              ) : null}
              {requiredInputs.sizeSystem ? (
                <Field label="SIZE SYSTEM">
                  <View style={styles.chipRow}>
                    {SIZE_SYSTEMS.map((sys) => {
                      const selected = variantSizeSystem === sys;
                      return (
                        <ChoiceChip
                          key={sys}
                          label={SIZE_SYSTEM_LABELS[sys]}
                          selected={selected}
                          onPress={() => setVariantSizeSystem(selected ? null : sys)}
                          // "US Men's, button" alone did not say what it picks.
                          accessibilityLabel={`Size system: ${SIZE_SYSTEM_LABELS[sys]}`}
                        />
                      );
                    })}
                  </View>
                </Field>
              ) : null}
              {requiredInputs.jerseyNumber ? (
                <Field label="JERSEY NUMBER">
                  <BoxInput
                    value={jerseyNumber}
                    onChangeText={setJerseyNumber}
                    placeholder="e.g. 07"
                    keyboardType="number-pad"
                    maxLength={4}
                    accessibilityLabel="Jersey number, required"
                  />
                </Field>
              ) : null}
            </>
          ) : null}

          <SectionLabel>PRICING & STOCK</SectionLabel>

          <Row>
            <Field flex label="UNIT COST">
              <BoxInput
                value={unitCost}
                onChangeText={setUnitCost}
                placeholder="0.00"
                accessibilityLabel="Unit cost"
                keyboardType="decimal-pad"
              />
            </Field>
            <Field flex label="RETAIL PRICE">
              <BoxInput
                value={retailPrice}
                onChangeText={setRetailPrice}
                placeholder="0.00"
                accessibilityLabel="Retail price"
                keyboardType="decimal-pad"
              />
            </Field>
          </Row>

          <Row>
            {variantsEnabled ? null : (
              <Field flex label="ON HAND">
                <BoxInput
                  value={onHand}
                  onChangeText={setOnHand}
                  placeholder="0"
                  accessibilityLabel="On hand"
                  keyboardType="numeric"
                />
              </Field>
            )}
            <Field flex label="REORDER AT">
              <BoxInput
                value={reorderPoint}
                onChangeText={setReorderPoint}
                placeholder="0"
                accessibilityLabel="Reorder at"
                keyboardType="numeric"
              />
            </Field>
            <Field flex label="REORDER QTY">
              <BoxInput
                value={reorderQuantity}
                onChangeText={setReorderQuantity}
                placeholder="0"
                accessibilityLabel="Reorder quantity"
                keyboardType="numeric"
              />
            </Field>
          </Row>

          <Field label="UNIT OF MEASURE">
            <BoxInput
              value={unitOfMeasure}
              onChangeText={setUnitOfMeasure}
              placeholder="unit"
              accessibilityLabel="Unit of measure"
              autoCapitalize="none"
            />
          </Field>
        </ScrollView>
      </KeyboardAvoidingView>

      <View
        style={[
          styles.footer,
          { backgroundColor: c.paper, borderTopColor: c.hair },
          lg && { backgroundColor: lg.g.glassStrong, borderTopColor: lg.g.paneLine },
        ]}
        onLayout={(e) => setFooterHeight(e.nativeEvent.layout.height)}
      >
        {/* Create is this screen's one ink button: it commits the form (the
            accent fill belongs to New item on the list, which opened it). The
            shared Button is announced as a button (the bare Pressable had no
            role) and keeps its words beside the spinner while it saves. */}
        {createAccess === 'denied' ? (
          <Body size={12.5} muted style={{ marginBottom: 8 }}>
            {ITEMS_CREATE_NOT_ALLOWED}
          </Body>
        ) : null}
        <Button
          block
          onPress={save}
          disabled={busy}
          leading={busy ? <ActivityIndicator color={c.paper} /> : undefined}
        >
          {isBook ? 'Create book' : 'Create item'}
        </Button>
      </View>
    </View>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <View style={{ marginTop: 22, marginBottom: 4 }}>
      <Eyebrow>{sectionLabelText(children)}</Eyebrow>
    </View>
  );
}

/**
 * Whether this screen's multi-column control rows have to stack.
 *
 * Reads the LIVE scale off `useWindowDimensions()` (it re-renders when the
 * user changes Larger Text mid-session, which `PixelRatio.getFontScale()`
 * read once at module scope does not) and defers the actual threshold to the
 * pure, unit-tested helper.
 */
function useStackedRow(): boolean {
  const { fontScale } = useWindowDimensions();
  return shouldStackRow(fontScale);
}

function Field({
  label,
  trailing,
  children,
  flex,
}: {
  label: string;
  trailing?: React.ReactNode;
  children: React.ReactNode;
  flex?: boolean;
}) {
  const stacked = useStackedRow();
  return (
    // `flex` means "share this ROW's width". Once the row stacks it would
    // instead be dividing an auto-height column, so it is dropped; marginTop
    // already supplies the vertical rhythm.
    <View style={{ marginTop: 14, flex: flex && !stacked ? 1 : undefined }}>
      {/* FieldLabel, not Eyebrow: this names the box below it, and the box's
          own text is uncapped by design. Under the section-header ceiling the
          label measured 45% the height of its own input at AX3 and 30% at AX5
          — the smallest thing on the form was the only thing saying what the
          user was typing. See TYPE_CEILING.label. */}
      <View style={styles.fieldHead}>
        <FieldLabel>{label}</FieldLabel>
        {trailing}
      </View>
      <View style={{ marginTop: 6 }}>{children}</View>
    </View>
  );
}

/**
 * Two- and three-up field rows (UNIT COST / RETAIL PRICE, and ON HAND /
 * REORDER AT / REORDER QTY). Three columns on a 353pt screen leave each label
 * ~111pt, which an 11pt uppercase eyebrow outgrows at the first accessibility
 * size — "REORDER QTY" clips to "REORDER…" and the user cannot tell which box
 * they are typing into. Past the threshold the row becomes one column, which
 * reflows instead of clamping.
 */
function Row({ children, marginTop }: { children: React.ReactNode; marginTop?: number }) {
  const stacked = useStackedRow();
  return (
    <View style={{ flexDirection: stacked ? 'column' : 'row', gap: 10, marginTop }}>
      {children}
    </View>
  );
}

/**
 * The SKU / BARCODE row's extra room above: SKU's Auto is a 44pt frame that
 * reaches up from the label row, and with this gap it runs exactly from the
 * NAME box's bottom (14 + 8 above the label row) to the SKU box's top (the
 * 16pt label row and Field's 6pt gap), so it overlaps neither box. A later
 * sibling wins a tap where frames overlap, so an overlap would be lost to it.
 */
const SKU_ROW_GAP = 8;

function ChipPickerField({
  label,
  options,
  valueId,
  onChange,
  emptyText,
  clearable,
  clearLabel,
}: {
  label: string;
  options: { id: string; name: string }[];
  valueId: string | null;
  onChange: (id: string | null) => void;
  emptyText?: string;
  clearable?: boolean;
  clearLabel?: string;
}) {
  const { c } = useTheme();
  return (
    <Field label={label}>
      {options.length === 0 ? (
        <Mono size={11} tracking={0.04} color={c.ink3}>
          {emptyText ?? 'None available.'}
        </Mono>
      ) : (
        <View style={styles.chipRow}>
          {clearable ? (
            <ChoiceChip
              label={clearLabel ?? 'None'}
              selected={valueId === null}
              onPress={() => onChange(null)}
            />
          ) : null}
          {options.map((opt) => {
            const selected = valueId === opt.id;
            return (
              <ChoiceChip
                key={opt.id}
                label={opt.name}
                selected={selected}
                check
                // Tapping a selected chip clears it — there's no "X" UI
                // on a chip, so toggle-to-clear is how the user backs out
                // of a wrong pick.
                onPress={() => onChange(selected ? null : opt.id)}
              />
            );
          })}
        </View>
      )}
    </Field>
  );
}

/**
 * One choice on the form (warehouse, category, supplier, charter, location,
 * home / away, size system): the reference's filter chip on the per-mode
 * palette. Idle is the control border around words in the secondary ink; the
 * chosen one is the ink fill with words in the page colour (and, where the
 * row always had one, a check), so the choice never rests on a colour alone.
 * A button that says whether it is chosen (only the size systems said so
 * before), in a 44pt frame that grows with its words.
 */
function ChoiceChip({
  label,
  selected,
  onPress,
  check = false,
  accessibilityLabel,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  /** Draws a check beside the words of the chosen chip. */
  check?: boolean;
  /** A spoken name when the words alone do not say what the chip picks. */
  accessibilityLabel?: string;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}
      style={({ pressed }) => [
        styles.chip,
        styles.chipTall,
        {
          borderColor: selected ? c.ink : c.hair2,
          backgroundColor: selected ? c.ink : 'transparent',
          opacity: pressed ? 0.8 : 1,
        },
      ]}
    >
      <Body size={13} color={selected ? c.paper : c.ink2} style={{ fontFamily: FONT.display }}>
        {label}
      </Body>
      {check && selected ? (
        <Check size={13} color={c.paper} strokeWidth={2} style={{ marginLeft: 6 }} />
      ) : null}
    </Pressable>
  );
}

/**
 * One of the form's typed boxes, on the shared Field's recipe: the card fill
 * with the control border (a control never rests on a hairline alone), the
 * border deepening to ink while the box is typed in, the placeholder in the
 * muted ink (the faint ink held it at 3.0-3.6:1), and the typed text uncapped
 * (the Dynamic Type policy never caps typed content).
 *
 * It forwards every prop to the TextInput it draws and adds only those
 * colours and the focus handlers: it never passes `value` or `defaultValue`
 * of its own, so a box its caller leaves UNCONTROLLED stays uncontrolled. The
 * rack boxes depend on that (see rackNumberRef, the 2026-09-24 "17-B became
 * 1-B" incident), and item-screens-structure.test.ts pins it.
 */
function BoxInput({ style, onFocus, onBlur, ...props }: TextInputProps) {
  const { c } = useTheme();
  const [focused, setFocused] = React.useState(false);
  return (
    <TextInput
      {...props}
      placeholderTextColor={c.ink3}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        onBlur?.(e);
      }}
      style={[
        styles.input,
        { color: c.ink, backgroundColor: c.card, borderColor: focused ? c.ink : c.hair2 },
        style,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The back chip's 44pt frame (IconChip minTap) is 3pt wider than the 38pt
  // chip on every side, so the bar takes 3pt off its left and top padding
  // (12, 8; the right stays 12 for Scan instead) and the head 3pt off its
  // top: the chip, the pill and the title sit where they did.
  topbar: {
    paddingLeft: 9,
    paddingRight: 12,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  scanShortcut: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: MIN_TAP,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    // The small button's corner (tones.ts BUTTON_RADIUS): the pill shape is
    // kept for status pills only.
    borderRadius: 10,
  },
  head: {
    paddingHorizontal: 20,
    paddingTop: 9,
    paddingBottom: 4,
  },
  // Centred, not baseline: SKU's Auto is a 44pt frame whose negative margins
  // hand the extra height back, and a frame has no baseline to share.
  fieldHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  // Auto (suggest a SKU): a 44pt target around its word, held at the right
  // edge. Its margins give back all but the 16pt label row: 22pt above reach
  // the NAME box's bottom (SKU_ROW_GAP) and 6pt below the SKU box's top, so
  // no later sibling covers any of the frame. The equal padding keeps the
  // word centred in the label row, where it was.
  autoSku: {
    minWidth: MIN_TAP,
    minHeight: MIN_TAP,
    marginTop: -22,
    marginBottom: -6,
    paddingTop: 22,
    paddingBottom: 6,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  // The shared Field's box (radius 8, the tile radius); the colours are
  // BoxInput's, per mode.
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 12,
    fontSize: 15,
    fontFamily: FONT.displayRegular,
  },
  multiline: {
    minHeight: 80,
    textAlignVertical: 'top',
    paddingTop: 12,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  // Dynamic Type: flexWrap on chipRow saves the ROW, but not a single chip
  // whose own label outgrows the screen — that one runs off the right edge and
  // its tap target with it. maxWidth + flexShrink keep it inside the gutter and
  // let the label wrap within the pill.
  // The 44 pt minimum: first the size-system chips (a row of their own), now
  // every chip on this screen (ChoiceChip), each a real 44pt target.
  chipTall: {
    minHeight: 44,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderRadius: 999,
    maxWidth: '100%',
    flexShrink: 1,
  },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 28,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sizeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  // Dynamic Type: minWidth, NOT width. The badge is the only thing telling the
  // user which size's quantity box they are typing into, and a hard 60pt frame
  // fractures 4-character sizes — `10.5` wraps to `10.` / `5`, `XXXL` to
  // `XXX` / `L` — which is a live miscount risk, not a cosmetic one. flexShrink
  // stays 0 so the badge keeps its intrinsic width and the qty input yields.
  sizeBadge: {
    minWidth: 60,
    flexShrink: 0,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 10,
    alignItems: 'center',
  },
});
