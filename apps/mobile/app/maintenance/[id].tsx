import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import * as Linking from 'expo-linking';
import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import {
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  ImageIcon,
  Images,
  Mail,
  MailOpen,
  Trash2,
  Users,
  Wrench,
} from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  MAINTENANCE_MAX_PHOTOS,
  MAINTENANCE_RESOLUTION_NOTE_MAX,
  MAINTENANCE_STATUS_LABELS,
  can,
  formatMaintenanceRequestNumber,
  maintenanceCcNotice,
  type MaintenanceEmailContent,
  type OrgEmailRoutingReadState,
  type Role,
} from '@stockpilot/core';

import { Button } from '@/components/ui/button';
import { Card, Hair } from '@/components/ui/card';
import { IconChip } from '@/components/ui/row';
import { Pill } from '@/components/ui/pill';
import { Body, Display, Eyebrow, Mono } from '@/components/ui/text';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GLASS_ITEM } from '@/components/ui/glass/screens/item';
import { GLASS_LIST } from '@/components/ui/glass/screens/list';
import {
  GLASS_OPS,
  GLASS_RECORD_BODY,
  GLASS_RECORD_META,
  glassCopyBox,
  glassGrayCapsule,
  glassTextArea,
} from '@/components/ui/glass/screens/ops';
import { useGlass } from '@/components/ui/glass/use-glass';
import { PHOTO_BACKGROUND } from '@/components/ui/tones';
import { useAuth } from '@/lib/auth-context';
import { shouldStackRow } from '@/lib/dynamic-type-layout';
import { useEnabledModules } from '@/lib/enabled-modules';
import { formatRelativeTime } from '@/lib/item-activity';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useWorkspace } from '@/lib/use-workspace';
import {
  ARCHIVE_BUTTON_LABEL,
  ARCHIVE_CANCEL_LABEL,
  ARCHIVE_CONFIRM_MESSAGE,
  ARCHIVE_CONFIRM_TITLE,
  ARCHIVE_GENERIC_ERROR,
  ASSIGN_OWNER_GENERIC_ERROR,
  ASSIGN_OWNER_HELPER,
  ASSIGN_OWNER_SECTION_LABEL,
  ASSIGN_OWNER_TOGGLE_LABEL,
  ASSIGN_OWNER_UNASSIGNED_LABEL,
  MEMBERS_LOAD_ERROR,
  MOBILE_RESOLVE_DISCLOSURE,
  NOTES_ADD_GENERIC_ERROR,
  NOTES_ADD_LABEL,
  NOTES_ADD_PENDING_LABEL,
  NOTES_EMPTY,
  NOTES_HELPER,
  NOTES_LOAD_ERROR,
  NOTES_PLACEHOLDER,
  NOTES_SECTION_LABEL,
  NOTES_TOGGLE_LABEL,
  NOTES_TRUNCATED,
  RESOLVE_ADD_PHOTO_LABEL,
  RESOLVE_CONFIRM_LABEL,
  RESOLVE_GENERIC_ERROR,
  RESOLVE_NOTE_PLACEHOLDER,
  RESOLVE_PENDING_LABEL,
  RESOLVE_TOGGLE_LABEL,
  availableCloseoutActions,
  canConfirmResolve,
  mapActionError,
  resolveNoteAuthorName,
  resolveNoteHelperText,
} from '@/lib/maintenance-actions';
import {
  addMaintenanceNote,
  archiveMaintenanceRequest,
  assignMaintenanceOwner,
  getMaintenanceRequest,
  issueMaintenanceShareLink,
  requestMaintenanceDraftLink,
  revokeMaintenanceShareLink,
  listMaintenanceMembers,
  listMaintenanceNotes,
  recordDraftOpened,
  resolveMaintenanceRequest,
  type MobileMaintenanceMember,
  type MobileMaintenanceNote,
  type MobileMaintenancePhoto,
  type MobileMaintenanceRequestDetail,
} from '@/lib/maintenance-api';
import { API_BASE } from '@/lib/api';
import {
  BLOCKED_RETRY_MESSAGE,
  CONDENSED_NOTICE,
  COPY_HELPER_TEXT,
  DUPLICATE_WARNING,
  OVERSIZED_MESSAGE,
  SHARE_LINK_EXISTS_NOTICE,
  SHARE_LINK_NOTICE,
  SHARE_LINK_REVOKED_NOTICE,
  SHARE_LINKS_OFF_NOTICE,
  SHARE_LINK_REVOKE_CONFIRM,
  showRevokeShareLink,
  acceptedPhotosLink,
  blockedHeadlineFor,
  maintenanceEmailInputForRouting,
  maintenanceRoutingFromResponse,
  openMaintenanceDraft,
  prepareMobileMaintenanceEmail,
  draftWithPhotosLink,
  routingAdminNotice,
  shouldConfirmBeforeOpening,
  shouldShowCondensedNotice,
  shouldShowRoutingAdminNotice,
  successMessageFor,
  type EmailTransport,
  type MaintenanceOpenResult,
  type OutlookPlatform,
} from '@/lib/maintenance-email-actions';
import { nativeOutlookAvailable } from '@/lib/outlook-transport';
import {
  maintenanceRelatedRows,
  resolutionProofCaption,
  shouldShowResolutionCard,
  splitPhotosByKind,
  statusPillTone,
  type MaintenanceRelatedRow,
} from '@/lib/maintenance-filters';
import {
  PHOTO_UPLOAD_GENERIC_ERROR,
  REQUEST_PHOTOS_ADD_LABEL,
  REQUEST_PHOTOS_REFRESH_ERROR,
  photoPermissionDenial,
  photoUploadErrorMessage,
  reconcileRequestPhotoQueue,
  requestPhotoCapCheck,
  requestPhotoUploadOptions,
  requestPhotosEditability,
  requestPhotosEmptyCopy,
  requestPhotosHeading,
  resolutionPhotoUploadOptions,
  type MaintenancePhotoQueueEntry,
} from '@/lib/maintenance-request-photos';
import {
  checkPhotoCap,
  createPhotoAttemptGuard,
  uploadMaintenancePhoto,
} from '@/lib/maintenance-upload';
import { FONT } from '@/lib/theme';
import { useHoldUpdatePrompt, whileUpdatePromptHeld } from '@/lib/update-prompt-holds';
import { useTheme } from '@/lib/use-theme';

/**
 * Maintenance request detail — mobile twin of the web
 * `/dashboard/maintenance/[id]` page: status, subject/description, photos,
 * To/CC + `maintenanceCcNotice(...)` (per-org email routing — the compose
 * block renders only for orgs whose routing resolved to a routable pair,
 * via `maintenanceEmailInputForRouting`), the email-action block (Task 20),
 * and
 * (Task 10) the CLOSE-OUT card — Resolve with note + proof photos, Archive,
 * Assign owner, Internal notes, manage-gated via `availableCloseoutActions`.
 * The full StockPilot-activity TIMELINE (the chronological event list web's
 * page.tsx renders in its own aside) stays web-only for now — out of Task
 * 10's file list, not silently dropped.
 *
 * Every DECISION this screen makes — which transport opens, whether the
 * duplicate-draft confirm fires, whether the condensed notice shows,
 * whether a failed open gets recorded, which CLOSE-OUT actions are visible,
 * whether the resolve confirm button is enabled — is delegated to
 * `@/lib/maintenance-email-actions` / `@/lib/maintenance-actions`, tested
 * there behaviorally. This file is orchestration + rendering only, same
 * "source-pin honesty" posture Task 9/18/19 established (this repo's
 * vitest cannot render `app/`).
 *
 * RELATED RECORDS (F1-5): the item and the StockPilot location the request is
 * about (an escalated exception's rack, Staging or Unplaced), named as the
 * email's RELATED STOCKPILOT RECORD section names them ("Staging (DC4)"), each
 * opening its native screen (lib/maintenance-filters.ts maintenanceRelatedRows).
 * An escalated request lands here from the exception's form: the email card
 * below opens a draft only when the person taps it.
 */
/** Detail-page analog of the list screen's brief-section-22 note (web's own
 *  detail page shows this exact sentence under "StockPilot activity" —
 *  page.tsx). Never implies a fake ticket-conversation timeline (brief
 *  section 23). */
const SECTION_23_NOTE =
  'Local StockPilot actions only. Ticket replies happen in the Outlook/Zendesk email conversation and are not shown here.';

function localPhotoKey(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * One row of a photo-upload queue. Shared verbatim by BOTH queues on this
 * screen — the request-photo card (`kind: 'requester'`) and the close-out
 * card's proof picker (`kind: 'resolution'`) — so honest progress and honest
 * failure cannot drift apart between them. The queue entry shape it renders
 * is `MaintenancePhotoQueueEntry` (maintenance-request-photos.ts), for the
 * same reason.
 */
function PhotoQueueRow({
  entry,
  onRetry,
}: {
  entry: MaintenancePhotoQueueEntry;
  onRetry: () => void;
}) {
  const { c } = useTheme();
  const label = entry.fileName ?? 'photo';
  return (
    <Card padding={10} style={{ marginTop: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Image
          source={{ uri: entry.uri }}
          style={[styles.resolvePhotoThumb, { borderColor: c.hair }]}
          contentFit="cover"
        />
        <View style={{ flex: 1, minWidth: 0 }}>
          {entry.status === 'uploading' ? (
            <>
              <Body size={12.5} color={c.ink}>
                Uploading…
              </Body>
              <View style={[styles.progressTrack, { backgroundColor: c.hair }]}>
                <View
                  style={[
                    styles.progressFill,
                    { backgroundColor: c.ink, width: `${Math.max(4, Math.round(entry.progress * 100))}%` },
                  ]}
                />
              </View>
            </>
          ) : entry.status === 'done' ? (
            <Body size={12.5} color={c.ink}>
              Uploaded
            </Body>
          ) : (
            <>
              {/* The failure reason is rendered IN PLACE, next to the photo it
                  belongs to — never only as a transient toast, which would
                  leave a failed photo on screen with nothing saying why. */}
              <Body size={12.5} color={c.critText}>
                {entry.message ?? PHOTO_UPLOAD_GENERIC_ERROR}
              </Body>
              {/* A 44pt frame around the same word (it took hitSlop); the
                  negative margin gives the extra height back. */}
              <Pressable
                onPress={onRetry}
                accessibilityRole="button"
                accessibilityLabel={`Retry ${label}`}
                style={styles.retryFrame}
              >
                <Mono size={10.5} tracking={0.04} upper color={c.ink}>
                  RETRY
                </Mono>
              </Pressable>
            </>
          )}
        </View>
      </View>
    </Card>
  );
}

/** Camera/Library pair, shared by the request-photo card and the close-out
 *  proof picker so the two never drift in shape or reach. Each caller's
 *  accessibilityLabel starts with the word the button shows ("Camera, …",
 *  "Library, …"), so Voice Control's "Tap Camera" still finds it (WCAG
 *  2.5.3, label in name). */
function PhotoSourceButton({
  icon: Icon,
  label,
  accessibilityLabel,
  onPress,
}: {
  icon: typeof Camera;
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const { c } = useTheme();
  // Liquid Glass: the iOS gray capsule.
  const lg = useGlass();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        styles.addPhotoBtn,
        // A control: the stronger border and the card fill (the outline button's recipe).
        { borderColor: c.hair2, backgroundColor: c.card, opacity: pressed ? 0.7 : 1 },
        lg && glassGrayCapsule(lg),
      ]}
    >
      <Icon size={16} color={c.ink} strokeWidth={1.5} />
      <Mono size={10} tracking={0.06} color={c.ink} style={{ marginLeft: 6 }}>
        {label}
      </Mono>
    </Pressable>
  );
}

/**
 * A related StockPilot record (F1-5: the item and the location a request is
 * about, such as an escalated exception's). Opens the record's screen when
 * the request carries its id; plain text otherwise. Nothing when absent.
 */
function RelatedRow({
  label,
  row,
  onOpen,
}: {
  label: string;
  row: MaintenanceRelatedRow | null;
  onOpen: (href: string) => void;
}) {
  const { c } = useTheme();
  const stacked = shouldStackRow(useWindowDimensions().fontScale);
  if (!row) return null;
  if (!row.href) return <DetailRow label={label} value={row.value} />;
  const href = row.href;
  return (
    <Pressable
      onPress={() => onOpen(href)}
      accessibilityRole="link"
      accessibilityLabel={`${label.toLowerCase()}: ${row.value}`}
      accessibilityHint="Opens it in StockPilot"
      style={({ pressed }) => [
        styles.detailRow,
        stacked && styles.detailRowStacked,
        { minHeight: 44, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      <Mono size={11} tracking={0.04} upper color={c.ink3}>
        {label}
      </Mono>
      <Body
        size={13}
        color={c.ink}
        style={[
          { flexShrink: 1, textAlign: 'right', textDecorationLine: 'underline' },
          stacked && styles.detailValueStacked,
        ]}
      >
        {row.value}
      </Body>
    </Pressable>
  );
}

/**
 * A fact and its label. Past the stacking scale the label sits over the
 * value (the item screen's MetaRow reflow, not a cap), so a long value such
 * as the access instructions is never squeezed beside its label.
 */
function DetailRow({ label, value }: { label: string; value: string | null | undefined }) {
  const { c } = useTheme();
  const stacked = shouldStackRow(useWindowDimensions().fontScale);
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return null;
  return (
    <View style={[styles.detailRow, stacked && styles.detailRowStacked]}>
      <Mono size={11} tracking={0.04} upper color={c.ink3}>
        {label}
      </Mono>
      <Body
        size={13}
        color={c.ink}
        style={[{ flexShrink: 1, textAlign: 'right' }, stacked && styles.detailValueStacked]}
      >
        {v}
      </Body>
    </View>
  );
}

export default function MaintenanceRequestDetailScreen() {
  const { c } = useTheme();
  // Liquid Glass (an inferred extension of iOS-Item.dc.html's cards with
  // Order-Detail.dc.html's timeline): the scene, Back in the glass nav, the
  // subject under it, the cards on the grouped glass surface, the text boxes
  // as glass fields. The Outlook draft stays "prepared, not sent"; every
  // action, gate and word stays.
  const lg = useGlass();
  const router = useRouter();
  const { user } = useAuth();
  const { id } = useLocalSearchParams<{ id: string }>();
  const enabledModules = useEnabledModules();
  const enabled = enabledModules.has('maintenance_requests');
  // Whether THIS viewer could fix a missing/invalid email routing —
  // `organization:update`, the exact permission the web settings page gates
  // on. Cosmetic only (decides whether the hidden email action explains
  // itself); there is no mobile write path for routing, by design.
  const { activeRole: role } = useWorkspace();
  const permissions = useEffectivePermissions();
  const canConfigureOrg =
    role !== null && can({ role: role as Role, permissions }, 'organization:update');

  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<MobileMaintenanceRequestDetail | null>(null);
  const [photos, setPhotos] = React.useState<MobileMaintenancePhoto[]>([]);
  // Request-photo queue (kind: 'requester') — the card that closes the gap
  // this screen shipped with: a phone could attach photos only during
  // app/maintenance/new.tsx's post-create step, and nothing routed back to
  // it. Kept separate from `resolvePhotos` below (different kind, different
  // per-kind cap budget, different card) but rendered by the same
  // `PhotoQueueRow` and settled by the same guard mechanism.
  const [requestPhotoQueue, setRequestPhotoQueue] = React.useState<MaintenancePhotoQueueEntry[]>([]);
  // Lazy useState, not a ref: .current during render is a compiler violation.
  const [requestPhotoGuard] = React.useState(() => createPhotoAttemptGuard());
  const [photosRefreshError, setPhotosRefreshError] = React.useState<string | null>(null);
  // The email CONTENT (no recipients) and the org's resolved ROUTING, held
  // separately exactly as the REST response carries them (per-org email
  // routing, migration 0337). They meet in `maintenanceEmailInputForRouting`
  // below — the tested lib decision that hides the compose actions for an
  // unconfigured or invalid org instead of composing against a constant.
  const [emailContent, setEmailContent] = React.useState<MaintenanceEmailContent | null>(null);
  const [emailRouting, setEmailRouting] = React.useState<OrgEmailRoutingReadState>({
    state: 'unset',
  });
  const [canManage, setCanManage] = React.useState(false);
  // The live link's STATUS from the GET (when it ends, whether its address
  // can be shown; never the address) and whether a manager revoked it.
  // Addresses reach this screen only from explicit actions: the Photo share
  // link button (`generatedShareUrl`) and opening or copying the draft
  // (`draftLinkUrl`, asked for by draftWithPhotosLink).
  const [shareLink, setShareLink] = React.useState<{ expiresAt: string; canShow?: boolean } | null>(null);
  const [shareLinkRevoked, setShareLinkRevoked] = React.useState(false);
  const [generatedShareUrl, setGeneratedShareUrl] = React.useState<string | null>(null);
  // The server's answer to the last draft-link call. Once it answered, the
  // draft carries ONLY that answer (null = no link), never a link the card
  // made earlier.
  const [draftLink, setDraftLink] = React.useState<{ url: string | null } | null>(null);
  const draftLinkUrl = draftLink?.url ?? null;
  const [shareLinksEnabled, setShareLinksEnabled] = React.useState(true);
  const [sharePending, setSharePending] = React.useState(false);
  const [openCount, setOpenCount] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  // The lib's own result type, not an inline restatement of it — the union
  // grew an `in_flight` outcome (double-tap swallow) and a retyped shape here
  // is exactly how the two would drift (pattern #26). `in_flight` renders
  // nothing below: both cards key on 'opened' / 'blocked'.
  const [lastResult, setLastResult] = React.useState<MaintenanceOpenResult | null>(null);
  const [copyOpen, setCopyOpen] = React.useState(false);

  // Task 10 — CLOSE-OUT card state. Bumping `refreshKey` re-fires the load
  // effect below (its own dependency array), which is how a successful
  // Resolve/Archive/Assign-owner call refreshes `detail` — never a local
  // hand-patched echo of what the server did.
  const [refreshKey, setRefreshKey] = React.useState(0);
  function refreshDetail() {
    setRefreshKey((k) => k + 1);
  }

  const [resolveOpen, setResolveOpen] = React.useState(false);
  const [resolveNote, setResolveNote] = React.useState('');
  const [resolvePending, setResolvePending] = React.useState(false);
  const [resolveError, setResolveError] = React.useState<string | null>(null);
  const [resolvePhotos, setResolvePhotos] = React.useState<MaintenancePhotoQueueEntry[]>([]);
  // Lazy useState, not a ref: .current during render is a compiler violation.
  const [resolveGuard] = React.useState(() => createPhotoAttemptGuard());

  const [archivePending, setArchivePending] = React.useState(false);

  const [assignOpen, setAssignOpen] = React.useState(false);
  const [members, setMembers] = React.useState<MobileMaintenanceMember[] | null>(null);
  const [membersLoading, setMembersLoading] = React.useState(false);
  const [membersError, setMembersError] = React.useState<string | null>(null);
  const [assignPending, setAssignPending] = React.useState(false);

  const [notesOpen, setNotesOpen] = React.useState(false);
  const [notes, setNotes] = React.useState<MobileMaintenanceNote[] | null>(null);
  const [notesLoading, setNotesLoading] = React.useState(false);
  const [notesError, setNotesError] = React.useState<string | null>(null);
  const [noteBody, setNoteBody] = React.useState('');
  const [notePending, setNotePending] = React.useState(false);

  // A typed note or a close-out not yet sent: the phone update pop-up waits
  // (B44), so Restart now is never one tap away from losing it.
  useHoldUpdatePrompt(
    noteBody.trim() !== '' || resolveNote.trim() !== '' || resolvePhotos.length > 0,
    'maintenance-draft',
  );

  React.useEffect(() => {
    if (!enabled || !id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- keyed refetch (refreshKey): the sync sets are the guard/loading/error flags for a server fetch this effect re-runs after mutations; every data set is post-await
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void (async () => {
      try {
        const res = await getMaintenanceRequest(id);
        if (cancelled) return;
        setDetail(res.request);
        setPhotos(res.photos);
        setEmailContent(res.emailInput);
        // The ONE parser for the routing payload — an ABSENT field (a
        // pre-feature server) fails OPEN to the compiled constants; anything
        // else re-validates through the branded factory and fails CLOSED.
        setEmailRouting(maintenanceRoutingFromResponse(res.emailRouting));
        setShareLink(res.shareLink);
        setShareLinkRevoked(res.shareLinkRevoked === true);
        setShareLinksEnabled(res.shareLinksEnabled !== false);
        setOpenCount(res.request.outlookDraftOpenCount);
        setCanManage(res.canManage);
      } catch (e) {
        if (cancelled) return;
        setLoadError(e instanceof Error ? e.message : "Couldn't load this request. Try again.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, id, refreshKey]);

  /**
   * Is the native Outlook app installed? Probed ONCE, held here, and fed to
   * `prepareMobileMaintenanceEmail` — the ONLY consumer. The opener never
   * sees this value: it reads `transport` off the prepared draft, the field
   * core stamped when it measured the body, so measure and open cannot
   * disagree. Same shape (and same reasoning) as the order screen's probe.
   *
   * This is plumbing, not a decision: every rule about what `null` means and
   * which transport follows from it lives in `composeTransportForProbe` in
   * lib/outlook-transport, where vitest can reach it. `null` until the probe
   * resolves, which is the WORST-CASE budget (the long https url) and also
   * the url that would open during that window — so a tap before it settles
   * is consistent, merely carrying a shorter body.
   */
  const [nativeOutlook, setNativeOutlook] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    let alive = true;
    void nativeOutlookAvailable().then((available) => {
      if (alive) setNativeOutlook(available);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Pure, deterministic (no clock, no DOM) — recomputed only when the
  // server payload, a freshly-generated share URL or the settled probe
  // answer changes, matching web's identical useMemo (there the merge
  // happens via the share-link context, and there is no probe: web always
  // opens the worst-case url the default transport measures).
  //
  // `maintenanceEmailInputForRouting` is the per-org routing gate (migration
  // 0337): it returns null for an unconfigured or invalid org, so `prepared`
  // is null and the EMAIL card's compose actions do not render — the same
  // hide web's maintenance detail page performs. The compiled constants are
  // reachable ONLY through the 'fallback' state (a pre-feature server).
  const prepared = React.useMemo(() => {
    if (!emailContent) return null;
    const emailInput = maintenanceEmailInputForRouting(emailContent, emailRouting);
    if (!emailInput) return null;
    return prepareMobileMaintenanceEmail(
      { ...emailInput, shareUrl: draftLink ? draftLink.url : generatedShareUrl },
      nativeOutlook,
    );
  }, [emailContent, emailRouting, draftLink, generatedShareUrl, nativeOutlook]);

  // The photo link the card shows and opens: the card's own link (its Get
  // link press), else one a draft-link answer handed out. Kept apart from
  // the draft: a failed or empty draft answer never hides the card's link
  // (the draft itself carries only the answer, see `prepared`).
  const shareUrl = generatedShareUrl ?? draftLinkUrl;

  /** The draft as it will open: the photos link asked for now (when the
   *  request has photos), folded into a freshly prepared draft. Null when
   *  there is no draft (routing). */
  async function prepareWithPhotosLink() {
    if (!emailContent || !id) return null;
    const emailInput = maintenanceEmailInputForRouting(emailContent, emailRouting);
    if (!emailInput) return null;
    const { input, url, answered } = await draftWithPhotosLink(
      emailInput,
      () => requestMaintenanceDraftLink(id),
      API_BASE,
    );
    // The server's answer (or, on failure, no link) is the only link the
    // draft carries: a manager may have revoked the card's earlier link.
    setDraftLink({ url: answered ? url : null });
    return prepareMobileMaintenanceEmail(input, nativeOutlook);
  }

  async function openCopyBox() {
    if (copyOpen) {
      setCopyOpen(false);
      return;
    }
    // The copied text carries the photos link too: ask for it first.
    await prepareWithPhotosLink();
    setCopyOpen(true);
  }

  // Explicit Get/Create/Replace: the live link's address (made when there
  // is none), or a replacement for one whose address cannot be shown. Never
  // ends a link a draft carries (the server reuses a live link it can show).
  // After a manager's revoke only a manager's press makes a new one.
  async function generateShareLink() {
    if (!id) return;
    setSharePending(true);
    try {
      const res = await issueMaintenanceShareLink(id);
      // Only an address on this app's own host with the expected shape.
      const url = acceptedPhotosLink(res.url, API_BASE);
      if (!url) throw new Error('Try again in a moment.');
      setGeneratedShareUrl(url);
      setDraftLink(null);
      setShareLink({ expiresAt: res.expiresAt, canShow: true });
      setShareLinkRevoked(false);
    } catch (e) {
      Alert.alert(
        'Could not get the link',
        e instanceof Error ? e.message : 'Try again in a moment.',
      );
    } finally {
      setSharePending(false);
    }
  }

  // Revoke (manager): ends the live link, also while links are switched off.
  function confirmRevokeShareLink() {
    Alert.alert('Revoke this share link?', SHARE_LINK_REVOKE_CONFIRM, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Revoke link', style: 'destructive', onPress: () => void revokeShareLink() },
    ]);
  }

  async function revokeShareLink() {
    if (!id) return;
    setSharePending(true);
    try {
      await revokeMaintenanceShareLink(id);
      // The revoked address is dead: stop showing it and stop drafting it.
      setGeneratedShareUrl(null);
      setDraftLink(null);
      setShareLink(null);
      setShareLinkRevoked(true);
    } catch (e) {
      Alert.alert('Could not revoke the link', e instanceof Error ? e.message : 'Try again in a moment.');
    } finally {
      setSharePending(false);
    }
  }

  async function runOpen(transport: EmailTransport) {
    if (!prepared || !id) return;
    setBusy(true);
    const ready = await prepareWithPhotosLink();
    // With the link the draft may no longer fit a compose link: nothing
    // opens, and the screen (re-prepared with the same link) shows the
    // oversized notice and the copy path, which carries the link.
    if (!ready || !ready.linkFits) {
      setBusy(false);
      return;
    }
    // Platform.OS is read HERE and nowhere in src/lib — the transport
    // decision stays a pure, node-testable function that takes the platform
    // as data (react-native cannot be imported under this repo's vitest).
    const platform: OutlookPlatform = Platform.OS === 'android' ? 'android' : 'ios';
    const result = await openMaintenanceDraft(transport, ready, platform, () => {
      // Optimistic local bump so a rapid second tap is gated even before the
      // network round trip below settles; recordDraftOpened's own count
      // (server truth) then reconciles it. Best-effort only — mirrors web's
      // identical `.catch()` precedent (maintenance-email-action.tsx): a
      // lost bookkeeping call means the SERVER's count can undercount, never
      // that the employee's own draft silently vanished.
      setOpenCount((n) => n + 1);
      void recordDraftOpened(id)
        .then((r) => setOpenCount(r.openCount))
        .catch(() => {});
    });
    setBusy(false);
    // `result.used` is the transport that ACTUALLY carried the draft (native
    // Outlook, Outlook Web, or the default mail app), which is what the
    // success copy below is chosen from — never the button that was pressed.
    setLastResult(result);
  }

  function handleOpenPress(transport: EmailTransport) {
    if (shouldConfirmBeforeOpening(openCount)) {
      Alert.alert('Open another draft?', DUPLICATE_WARNING, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Open Another Draft', onPress: () => void runOpen(transport) },
      ]);
      return;
    }
    void runOpen(transport);
  }

  function openPhotosPage() {
    const url = shareUrl;
    if (!url) return;
    Linking.openURL(url).catch(() => {
      // Nothing further to do — this opens a plain public page, not an
      // email compose; no recovery panel is owed for it (unlike the two
      // email transports above).
    });
  }

  // ── Photo sources (shared by BOTH queues) ─────────────────────────────
  // One camera path and one library path for the whole screen. Permission
  // denial copy comes from `photoPermissionDenial`, which keys on
  // `canAskAgain` for BOTH sources — the OS will not re-prompt once someone
  // has hard-denied, so "allow it in the prompt" would point at a prompt that
  // never appears again; only the Settings app can undo it. Returns [] for
  // cancel AND for denial: both mean "no assets", and the denial already
  // said its piece in the alert.
  async function pickFromCamera(): Promise<{ uri: string; fileName?: string }[]> {
    let perm = await ImagePicker.getCameraPermissionsAsync();
    if (!perm.granted) perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      const denial = photoPermissionDenial('camera', perm.canAskAgain);
      Alert.alert(denial.title, denial.message);
      return [];
    }
    try {
      const result = await ImagePicker.launchCameraAsync({
        quality: 0.7,
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        cameraType: ImagePicker.CameraType.back,
      });
      if (result.canceled || !result.assets[0]) return [];
      const a = result.assets[0];
      return [{ uri: a.uri, fileName: a.fileName ?? undefined }];
    } catch (e) {
      // iOS Simulator has no real camera; launchCameraAsync rejects.
      Alert.alert(
        'Camera unavailable',
        e instanceof Error
          ? e.message
          : 'The camera is not available on this device. Use Library instead.',
      );
      return [];
    }
  }

  async function pickFromLibrary(): Promise<{ uri: string; fileName?: string }[]> {
    let perm = await ImagePicker.getMediaLibraryPermissionsAsync();
    if (!perm.granted) perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      const denial = photoPermissionDenial('library', perm.canAskAgain);
      Alert.alert(denial.title, denial.message);
      return [];
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      quality: 0.7,
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsMultipleSelection: true,
      selectionLimit: MAINTENANCE_MAX_PHOTOS,
    });
    if (result.canceled) return [];
    return result.assets.map((a) => ({ uri: a.uri, fileName: a.fileName ?? undefined }));
  }

  // ── Request photos (kind: 'requester') ────────────────────────────────
  function patchRequestPhoto(key: string, patch: Partial<MaintenancePhotoQueueEntry>) {
    setRequestPhotoQueue((prev) => prev.map((e) => (e.key === key ? { ...e, ...patch } : e)));
  }

  /**
   * Re-reads the request so a just-uploaded photo appears in the grid without
   * anyone pulling to refresh or leaving the screen. Deliberately NOT
   * `refreshDetail()`: that bumps `refreshKey`, which flips the whole screen
   * to a full-page spinner — acceptable after a Resolve, absurd after each
   * photo. Only `photos` is adopted here, so the share-link/open-count state
   * this screen holds is never reset behind the user's back.
   *
   * A failed refresh is NOT reported as a failed upload. The bytes are on the
   * server; only this list is stale, and the finished queue row stays visible
   * (reconcile keeps any row the server list cannot yet show) so the photo is
   * never silently unaccounted for.
   */
  async function refreshRequestPhotos() {
    if (!id) return;
    try {
      const res = await getMaintenanceRequest(id);
      setPhotos(res.photos);
      setPhotosRefreshError(null);
      setRequestPhotoQueue((prev) =>
        reconcileRequestPhotoQueue(
          prev,
          res.photos.map((p) => p.id),
        ),
      );
    } catch {
      setPhotosRefreshError(REQUEST_PHOTOS_REFRESH_ERROR);
    }
  }

  async function runRequestPhotoUpload(entry: MaintenancePhotoQueueEntry) {
    if (!id) return;
    const guard = requestPhotoGuard;
    const token = guard.start(entry.key);
    try {
      // kind: 'requester' — REQUEST photos, the same kind web's
      // MaintenancePhotosPanel uploads, NOT the 'resolution' close-out proof
      // the Resolve card below sends. Everything else (resize/HEIC
      // transcode, mint, native createUploadTask PUT, finalize) is the same
      // tested orchestration from maintenance-upload.ts.
      const { id: attachmentId } = await uploadMaintenancePhoto(
        id,
        { uri: entry.uri, fileName: entry.fileName },
        (fraction) => {
          // Stale-attempt guard: a Retry starts a NEWER attempt for this same
          // key, and this one's late progress/result must never overwrite it
          // — neither by claiming success for bytes that failed nor by
          // re-failing a row a retry already saved.
          if (guard.isCurrent(entry.key, token)) patchRequestPhoto(entry.key, { progress: fraction });
        },
        requestPhotoUploadOptions(),
      );
      if (!guard.isCurrent(entry.key, token)) return;
      // attachmentId comes from finalize's own return value — it is what
      // reconcile matches against the server list, so this row retires
      // exactly when the grid can show it.
      patchRequestPhoto(entry.key, {
        status: 'done',
        progress: 1,
        message: undefined,
        attachmentId,
      });
    } catch (e) {
      if (!guard.isCurrent(entry.key, token)) return;
      patchRequestPhoto(entry.key, { status: 'error', progress: 0, message: photoUploadErrorMessage(e) });
      return;
    }
    // OUTSIDE the try on purpose. The upload is already settled 'done' above;
    // if the follow-up read were inside it, a refresh failure would fall into
    // that catch and re-mark a photo the server ACCEPTED as failed — telling
    // someone to retry bytes that are already stored, and inviting a
    // duplicate. refreshRequestPhotos owns its own failure (a notice that
    // says the list is stale, not that the upload failed).
    await refreshRequestPhotos();
  }

  async function addRequestPhotos(assets: { uri: string; fileName?: string }[]) {
    if (assets.length === 0) return;
    // Counts against the REQUESTER photos only: the server budgets
    // MAINTENANCE_MAX_PHOTOS per kind (maintenance-attachments.ts —
    // "applies PER KIND"), so proof photos must not eat this card's slots.
    const cap = requestPhotoCapCheck({
      serverPhotoCount: splitPhotosByKind(photos).requester.length,
      entries: requestPhotoQueue,
      incoming: assets.length,
    });
    if (!cap.ok) {
      Alert.alert('Too many photos', cap.message);
      return;
    }
    const entries: MaintenancePhotoQueueEntry[] = assets.map((a) => ({
      key: localPhotoKey(),
      uri: a.uri,
      fileName: a.fileName,
      status: 'uploading',
      progress: 0,
    }));
    setRequestPhotoQueue((prev) => [...prev, ...entries]);
    for (const entry of entries) {
      await runRequestPhotoUpload(entry);
    }
  }

  function retryRequestPhoto(key: string) {
    const entry = requestPhotoQueue.find((e) => e.key === key);
    if (!entry) return;
    const next: MaintenancePhotoQueueEntry = {
      ...entry,
      status: 'uploading',
      progress: 0,
      message: undefined,
    };
    patchRequestPhoto(key, { status: 'uploading', progress: 0, message: undefined });
    void runRequestPhotoUpload(next);
  }

  // ── CLOSE-OUT: Resolve (Task 10) ──────────────────────────────────────
  function patchResolvePhoto(key: string, patch: Partial<MaintenancePhotoQueueEntry>) {
    setResolvePhotos((prev) => prev.map((e) => (e.key === key ? { ...e, ...patch } : e)));
  }

  async function runResolvePhotoUpload(entry: MaintenancePhotoQueueEntry) {
    if (!id) return;
    const guard = resolveGuard;
    const token = guard.start(entry.key);
    try {
      // kind: 'resolution' — the ONE thing that distinguishes this call
      // from app/maintenance/new.tsx's requester-photo upload. Everything
      // else (resize, mint, PUT, finalize, progress/retry) is the SAME
      // tested orchestration from maintenance-upload.ts.
      await uploadMaintenancePhoto(
        id,
        { uri: entry.uri, fileName: entry.fileName },
        (fraction) => {
          if (guard.isCurrent(entry.key, token)) patchResolvePhoto(entry.key, { progress: fraction });
        },
        resolutionPhotoUploadOptions(),
      );
      if (guard.isCurrent(entry.key, token)) {
        patchResolvePhoto(entry.key, { status: 'done', progress: 1, message: undefined });
      }
    } catch (e) {
      if (!guard.isCurrent(entry.key, token)) return;
      patchResolvePhoto(entry.key, { status: 'error', progress: 0, message: photoUploadErrorMessage(e) });
    }
  }

  async function addResolvePhotos(assets: { uri: string; fileName?: string }[]) {
    if (assets.length === 0) return;
    // Cap counts against BOTH the already-attached resolution photos
    // (server truth — `photos` state, split by kind) and this in-progress
    // queue, matching new.tsx's identical existing+pending+incoming
    // arithmetic.
    const existing =
      splitPhotosByKind(photos).resolution.length +
      resolvePhotos.filter((e) => e.status === 'done').length;
    const pending = resolvePhotos.filter((e) => e.status === 'uploading').length;
    const cap = checkPhotoCap({ existing, pending, incoming: assets.length });
    if (!cap.ok) {
      Alert.alert('Too many photos', cap.message);
      return;
    }
    const entries: MaintenancePhotoQueueEntry[] = assets.map((a) => ({
      key: localPhotoKey(),
      uri: a.uri,
      fileName: a.fileName,
      status: 'uploading',
      progress: 0,
    }));
    setResolvePhotos((prev) => [...prev, ...entries]);
    for (const entry of entries) {
      await runResolvePhotoUpload(entry);
    }
  }

  function retryResolvePhoto(key: string) {
    const entry = resolvePhotos.find((e) => e.key === key);
    if (!entry) return;
    const next: MaintenancePhotoQueueEntry = {
      ...entry,
      status: 'uploading',
      progress: 0,
      message: undefined,
    };
    patchResolvePhoto(key, { status: 'uploading', progress: 0, message: undefined });
    void runResolvePhotoUpload(next);
  }

  async function doResolve() {
    if (!id || !canConfirmResolve(resolveNote) || resolvePending) return;
    setResolvePending(true);
    setResolveError(null);
    try {
      await resolveMaintenanceRequest(id, resolveNote.trim());
      // Success: collapse the section, clear input, and reload the detail
      // — the RESOLUTION card + pill status this feeds are computed from
      // `detail`, never patched locally.
      setResolveOpen(false);
      setResolveNote('');
      setResolvePhotos([]);
      refreshDetail();
    } catch (e) {
      // Stays open on error, input AND staged photos preserved — mirrors
      // web's ResolveRequestDialog (never lose a typed note or uploaded
      // proof photos to a transient failure).
      setResolveError(mapActionError(e, RESOLVE_GENERIC_ERROR));
    } finally {
      setResolvePending(false);
    }
  }

  // ── CLOSE-OUT: Archive ────────────────────────────────────────────────
  async function doArchive() {
    if (!id || archivePending) return;
    setArchivePending(true);
    try {
      await archiveMaintenanceRequest(id);
      refreshDetail();
    } catch (e) {
      Alert.alert(ARCHIVE_BUTTON_LABEL, mapActionError(e, ARCHIVE_GENERIC_ERROR));
    } finally {
      setArchivePending(false);
    }
  }

  function confirmArchive() {
    Alert.alert(ARCHIVE_CONFIRM_TITLE, ARCHIVE_CONFIRM_MESSAGE, [
      { text: ARCHIVE_CANCEL_LABEL, style: 'cancel' },
      { text: ARCHIVE_BUTTON_LABEL, style: 'destructive', onPress: () => void doArchive() },
    ]);
  }

  // ── CLOSE-OUT: Assign owner + Internal notes share ONE member roster ──
  async function ensureMembersLoaded() {
    if (members !== null || membersLoading) return;
    setMembersLoading(true);
    setMembersError(null);
    try {
      const rows = await listMaintenanceMembers();
      setMembers(rows);
    } catch (e) {
      setMembersError(mapActionError(e, MEMBERS_LOAD_ERROR));
    } finally {
      setMembersLoading(false);
    }
  }

  function toggleAssignOpen() {
    const next = !assignOpen;
    setAssignOpen(next);
    if (next) void ensureMembersLoaded();
  }

  async function doAssign(userId: string | null) {
    if (!id || assignPending) return;
    setAssignPending(true);
    setMembersError(null);
    try {
      await assignMaintenanceOwner(id, userId);
      refreshDetail();
    } catch (e) {
      setMembersError(mapActionError(e, ASSIGN_OWNER_GENERIC_ERROR));
    } finally {
      setAssignPending(false);
    }
  }

  // ── CLOSE-OUT: Internal notes ──────────────────────────────────────────
  async function loadNotes() {
    if (!id) return;
    setNotesLoading(true);
    setNotesError(null);
    try {
      const rows = await listMaintenanceNotes(id);
      setNotes(rows);
    } catch (e) {
      setNotesError(mapActionError(e, NOTES_LOAD_ERROR));
    } finally {
      setNotesLoading(false);
    }
  }

  function toggleNotesOpen() {
    const next = !notesOpen;
    setNotesOpen(next);
    if (next) {
      void ensureMembersLoaded(); // author-name resolution, same roster
      void loadNotes();
    }
  }

  async function doAddNote() {
    const text = noteBody.trim();
    if (!id || !text || notePending) return;
    setNotePending(true);
    setNotesError(null);
    try {
      await addMaintenanceNote(id, text);
      setNoteBody('');
      // Refetch rather than optimistically fabricate a row — the server
      // owns createdAt/authorUserId and this is the one path guaranteed to
      // match what listNotes() will show on the NEXT load anyway.
      await loadNotes();
    } catch (e) {
      setNotesError(mapActionError(e, NOTES_ADD_GENERIC_ERROR));
    } finally {
      setNotePending(false);
    }
  }

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/maintenance' as Href);
  };

  if (!enabled) {
    return (
      <GateScreen c={c} onBack={goBack}>
        Maintenance requests aren’t enabled for this workspace. Ask an admin to enable it in
        Settings → Modules.
      </GateScreen>
    );
  }

  if (loading) {
    return (
      <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
        {lg ? <SceneBackground /> : null}
        <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
          <View style={lg ? GLASS_LIST.nav : styles.topbar}>
            <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
          </View>
        </SafeAreaView>
        <ActivityIndicator color={c.ink} style={{ marginTop: 37 }} />
      </View>
    );
  }

  // `prepared` is deliberately NOT part of this gate any more (per-org email
  // routing): a null `prepared` now also means "this org has no routable
  // email recipients", and the request detail — description, photos,
  // close-out — must still render; only the EMAIL card changes shape.
  if (loadError || !detail) {
    return (
      <GateScreen c={c} onBack={goBack}>
        {loadError ?? "Couldn't load this request."}
      </GateScreen>
    );
  }

  const handle = formatMaintenanceRequestNumber(detail.requestNumber, detail.createdAt) ?? `#${detail.requestNumber}`;
  const pillStatus = statusPillTone(detail.status);
  const showCondensedNotice = prepared ? shouldShowCondensedNotice(prepared) : false;
  const routingNotice = shouldShowRoutingAdminNotice(emailRouting, canConfigureOrg)
    ? routingAdminNotice(emailRouting)
    : null;
  const showResolutionCard = shouldShowResolutionCard(detail);
  // The item and location the request is about (F1-5), named as the email's
  // RELATED STOCKPILOT RECORD section names them.
  const related = maintenanceRelatedRows({
    relatedItemId: detail.relatedItemId,
    relatedLocationId: detail.relatedLocationId,
    relatedItem: emailContent?.relatedItem,
    relatedLocation: emailContent?.relatedLocation,
  });
  const { requester: requesterPhotos, resolution: resolutionPhotos } = splitPhotosByKind(photos);

  // Request-photo card. The add affordance follows web's gate and ONLY web's
  // gate — closed (archived/cancelled/resolved) hides it, nothing else. No
  // client-side role check is invented here: the real boundary is the
  // server's (submit + requester-owned-or-manage, re-enforced at mint AND
  // finalize), and a refusal surfaces as the server's own message on the
  // failed row rather than as a button that was never shown.
  const photosEditability = requestPhotosEditability({
    archivedAt: detail.archivedAt,
    cancelledAt: detail.cancelledAt,
    resolvedAt: detail.resolvedAt,
  });
  const photosEmptyCopy = requestPhotosEmptyCopy({
    photoCount: requesterPhotos.length,
    queued: requestPhotoQueue.length,
    canAdd: photosEditability.canAdd,
  });

  // Task 10 — CLOSE-OUT action visibility. `isOwnRequest` mirrors web
  // page.tsx's `isOwningRequester = detail.requesterUserId === ctx.userId`;
  // `actions.cancelNote` is computed but unused (see availableCloseoutActions'
  // own doc comment — no mobile Cancel UI exists yet).
  const isOwnRequest = Boolean(user?.id && detail.requesterUserId === user.id);
  const actions = availableCloseoutActions({
    canManage,
    isOwnRequest,
    archivedAt: detail.archivedAt,
    cancelledAt: detail.cancelledAt,
    resolvedAt: detail.resolvedAt,
  });
  const showCloseout = actions.resolve || actions.archive || actions.assignOwner || actions.notes;
  // One ink button on the screen (DESIGN-SPEC 6.2). Open in Outlook is the
  // ink while no form is open; the Resolve form's commit and the Internal
  // notes form's commit take it while their form shows (Open in Outlook
  // turns outline), and with both open the Resolve commit keeps it.
  const resolveFormShowing = actions.resolve && resolveOpen;
  const notesFormShowing = actions.notes && notesOpen;
  const formCommitShowing = resolveFormShowing || notesFormShowing;

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <IconChip icon={ArrowLeft} onPress={goBack} accessibilityLabel="Back" minTap />
        </View>
        <View style={lg ? [styles.head, GLASS_OPS.recordHead] : styles.head}>
          {/* Liquid Glass: the record head (iOS-Item): the subject at 26/31,
              the request's handle on the mono line under it. */}
          {lg ? null : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Wrench size={16} color={c.ink3} strokeWidth={1.5} />
              <Eyebrow>{handle}</Eyebrow>
            </View>
          )}
          <Display
            size={26}
            style={lg ? GLASS_ITEM.name : { marginTop: 8 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            {detail.subject}
          </Display>
          {lg ? (
            <Mono size={12.5} tracking={0.04} color={c.ink3} style={GLASS_RECORD_META}>
              {handle}
            </Mono>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            <Pill status={pillStatus} dot={false}>
              {MAINTENANCE_STATUS_LABELS[detail.status]}
            </Pill>
            <Pill status="default" dot={false}>
              {detail.priority}
            </Pill>
          </View>
        </View>
      </SafeAreaView>

      <ScrollView
        contentContainerStyle={lg ? [styles.body, GLASS_RECORD_BODY] : styles.body}
        keyboardShouldPersistTaps="handled"
      >
        <Card padding={16}>
          <Eyebrow>DESCRIPTION</Eyebrow>
          <Body size={14} color={c.ink} style={{ marginTop: 8 }}>
            {detail.description}
          </Body>
        </Card>

        {showResolutionCard ? (
          <Card padding={16} style={{ marginTop: 14 }}>
            <Eyebrow>RESOLUTION</Eyebrow>
            <Body size={14} color={c.ink} style={{ marginTop: 8 }}>
              {detail.resolutionNote}
            </Body>
            <Body size={12.5} muted style={{ marginTop: 8 }}>
              {`Marked resolved by ${detail.resolvedByName} · ${
                detail.resolvedAt ? formatRelativeTime(detail.resolvedAt) : ''
              }`}
            </Body>
          </Card>
        ) : null}

        <Card padding={0} style={{ marginTop: 14 }}>
          <DetailRow label="REQUESTER" value={detail.requesterName} />
          <Hair inset={16} />
          <DetailRow label="SITE" value={detail.siteName} />
          <Hair inset={16} />
          <DetailRow label="BUILDING" value={detail.building} />
          <Hair inset={16} />
          <DetailRow label="ROOM OR AREA" value={detail.roomOrArea} />
          <Hair inset={16} />
          <DetailRow label="DEPARTMENT" value={detail.department} />
          <Hair inset={16} />
          <DetailRow label="CATEGORY" value={detail.category} />
          <Hair inset={16} />
          <DetailRow label="ACCESS INSTRUCTIONS" value={detail.accessInstructions} />
          {related.item ? <Hair inset={16} /> : null}
          <RelatedRow label="RELATED ITEM" row={related.item} onOpen={(href) => router.push(href as Href)} />
          {related.location ? <Hair inset={16} /> : null}
          <RelatedRow label="RELATED LOCATION" row={related.location} onOpen={(href) => router.push(href as Href)} />
        </Card>

        {/* Request photos. Renders ALWAYS — web's own section does (page.tsx),
            and an add affordance that appears only once a photo exists could
            never be used to add the first one. This card IS the fix: before
            it, a phone could attach photos only inside new.tsx's post-create
            step, which nothing routed back to. */}
        <Card padding={16} style={{ marginTop: 14 }}>
          <Eyebrow>{requestPhotosHeading(requesterPhotos.length)}</Eyebrow>

          {requesterPhotos.length > 0 ? (
            <View style={styles.photoGrid}>
              {requesterPhotos.map((p) => (
                // Plain expo-image, no cacheKey/signing helper: these URLs
                // arrive already-signed from the server every load (Task 8's
                // MaintenanceAttachmentsService.signedViewUrls), and
                // image-cache.ts's signItemImage/CachedImage are hardcoded to
                // the UNRELATED item-images bucket — routing through them
                // would sign against the wrong bucket entirely.
                <Image
                  key={p.id}
                  source={{ uri: p.thumbUrl ?? p.url }}
                  style={[styles.photoThumb, { borderColor: c.hair }]}
                  contentFit="cover"
                />
              ))}
            </View>
          ) : null}

          {photosEmptyCopy ? (
            <Body size={12.5} muted style={{ marginTop: 10 }}>
              {photosEmptyCopy}
            </Body>
          ) : null}

          {photosEditability.canAdd ? (
            <>
              <Mono size={11} tracking={0.04} upper color={c.ink3} style={{ marginTop: 14 }}>
                {REQUEST_PHOTOS_ADD_LABEL}
              </Mono>
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
                <PhotoSourceButton
                  icon={Camera}
                  label="CAMERA"
                  accessibilityLabel="Camera, take a photo for this request"
                  onPress={() =>
                    void whileUpdatePromptHeld(() => pickFromCamera().then(addRequestPhotos))
                  }
                />
                <PhotoSourceButton
                  icon={ImageIcon}
                  label="LIBRARY"
                  accessibilityLabel="Library, choose a photo from your library for this request"
                  onPress={() =>
                    void whileUpdatePromptHeld(() => pickFromLibrary().then(addRequestPhotos))
                  }
                />
              </View>
            </>
          ) : null}

          {requestPhotoQueue.map((entry) => (
            <PhotoQueueRow
              key={entry.key}
              entry={entry}
              onRetry={() => retryRequestPhoto(entry.key)}
            />
          ))}

          {/* Upload succeeded, list did not refresh. Says exactly that — the
              finished row above stays put, so the photo is accounted for. */}
          {photosRefreshError ? (
            <Body size={12.5} color={c.critText} style={{ marginTop: 10 }}>
              {photosRefreshError}
            </Body>
          ) : null}

          {photosEditability.closedNotice ? (
            <Body size={11.5} muted style={{ marginTop: 10 }}>
              {photosEditability.closedNotice}
            </Body>
          ) : null}
        </Card>

        {resolutionPhotos.length > 0 ? (
          <Card padding={16} style={{ marginTop: 14 }}>
            {/* Labeled distinctly from the requester PHOTOS card above
                (Task 9's split — mirrors web's page.tsx "Resolution proof"
                section). Visibility is gated on resolutionPhotos.length
                alone, NOT on showResolutionCard/detail.resolvedAt — a
                manager can stage proof photos before ever confirming the
                Resolve dialog (Task 10), and hiding those rows here would
                be worse than showing them; the claim of resolution itself
                stays confined to the RESOLUTION card above, which IS gated
                on resolvedAt. */}
            <Eyebrow>{`RESOLUTION PROOF · ${resolutionPhotos.length}`}</Eyebrow>
            <View style={styles.photoGrid}>
              {resolutionPhotos.map((p) => (
                <Image
                  key={p.id}
                  source={{ uri: p.thumbUrl ?? p.url }}
                  style={[styles.photoThumb, { borderColor: c.hair }]}
                  contentFit="cover"
                />
              ))}
            </View>
            <Body size={12.5} muted style={{ marginTop: 8 }}>
              {resolutionProofCaption(detail.resolvedAt)}
            </Body>
          </Card>
        ) : null}

        {/* Per-org email routing (migration 0337): a null `prepared` here
            means the org has no routable recipients — 'unset' or 'invalid'
            — and the compose affordances are HIDDEN, exactly as web hides
            MaintenanceEmailAction. Members see nothing about why; holders
            of organization:update see the tested lib's explanation. The
            photo share-link affordances stay: the maintenance RECORD flow
            is untouched by routing, only the email action changes. When
            NONE of that applies (member, unrouted org, no photos) the card
            itself disappears rather than rendering an empty EMAIL heading. */}
        {prepared || routingNotice || photos.length > 0 || shareUrl || shareLink ? (
        <Card padding={16} style={{ marginTop: 14 }}>
          <Eyebrow>EMAIL</Eyebrow>
          {prepared ? (
            <>
              <View style={{ marginTop: 10, gap: 4 }}>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Mono size={11} tracking={0.04} upper color={c.ink3}>
                    To
                  </Mono>
                  <Body size={13} color={c.ink}>
                    {prepared.draft.to}
                  </Body>
                </View>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Mono size={11} tracking={0.04} upper color={c.ink3}>
                    CC
                  </Mono>
                  <Body size={13} color={c.ink}>
                    {prepared.draft.cc}
                  </Body>
                </View>
              </View>
              <Body size={12.5} muted style={{ marginTop: 8 }}>
                {maintenanceCcNotice(prepared.draft)}
              </Body>

              {showCondensedNotice ? (
                <Card padding={10} style={{ marginTop: 12 }}>
                  <Body size={12.5} muted>
                    {CONDENSED_NOTICE}
                  </Body>
                </Card>
              ) : null}

              {!prepared.linkFits ? (
                <Card padding={10} style={{ marginTop: 12 }}>
                  <Body size={12.5} muted>
                    {OVERSIZED_MESSAGE}
                  </Body>
                </Card>
              ) : null}
            </>
          ) : routingNotice ? (
            <Body size={12.5} muted style={{ marginTop: 10 }}>
              {routingNotice}
            </Body>
          ) : null}

          <View style={{ marginTop: 14, gap: 10 }}>
            {prepared && prepared.linkFits ? (
              <Button
                block
                variant={formCommitShowing ? 'outline' : 'primary'}
                onPress={() => handleOpenPress('outlook')}
                disabled={busy}
                leading={
                  <Mail size={16} color={formCommitShowing ? c.ink : c.paper} strokeWidth={1.5} />
                }
              >
                Open in Outlook
              </Button>
            ) : null}
            {prepared && prepared.linkFits ? (
              <Button
                block
                variant="outline"
                onPress={() => handleOpenPress('mailto')}
                disabled={busy}
                leading={<MailOpen size={16} color={c.ink} strokeWidth={1.5} />}
              >
                Open in Default Email App
              </Button>
            ) : null}
            {prepared ? (
              <Button
                block
                variant="outline"
                disabled={busy}
                onPress={() => void openCopyBox()}
                leading={<Copy size={16} color={c.ink} strokeWidth={1.5} />}
              >
                Copy Email Details
              </Button>
            ) : null}
            {photos.length > 0 && shareLinksEnabled && !shareUrl && !(shareLinkRevoked && !shareLink && !canManage) ? (
              <Button
                block
                variant="outline"
                disabled={sharePending}
                onPress={() => void generateShareLink()}
                leading={<Images size={16} color={c.ink} strokeWidth={1.5} />}
              >
                {shareLink
                  ? shareLink.canShow === false
                    ? 'Replace photo share link'
                    : 'Get photo share link'
                  : shareLinkRevoked
                    ? 'Create new photo share link'
                    : 'Create photo share link'}
              </Button>
            ) : null}
            {showRevokeShareLink({
              canManage,
              hasPhotos: photos.length > 0,
              liveLink: shareLink !== null || shareUrl !== null,
            }) ? (
              <Button
                block
                variant="outline"
                disabled={sharePending}
                onPress={confirmRevokeShareLink}
                leading={<Trash2 size={16} color={c.ink} strokeWidth={1.5} />}
              >
                Revoke photo share link
              </Button>
            ) : null}
            {shareUrl ? (
              <Button
                block
                variant="outline"
                onPress={openPhotosPage}
                leading={<Images size={16} color={c.ink} strokeWidth={1.5} />}
              >
                View photos page
              </Button>
            ) : null}
          </View>

          {shareUrl ? (
            <View style={{ marginTop: 12 }}>
              <Body size={12.5} color={c.ink}>
                {SHARE_LINK_NOTICE}
              </Body>
              {/* Same no-clipboard-module posture as the copy box above
                  (audit Q9): the selectable, read-only input IS the copy
                  affordance. The same link is already in the email drafts
                  (emailInput.shareUrl, set in `prepared` above). */}
              <TextInput
                editable={false}
                selectTextOnFocus
                value={shareUrl}
                style={[
                  styles.copyBox,
                  { color: c.ink, borderColor: c.hair2, minHeight: 44, marginTop: 6 },
                  lg && glassCopyBox(lg),
                ]}
                accessibilityLabel="Photo share link to copy manually"
              />
              <Body size={11.5} muted style={{ marginTop: 6 }}>
                {COPY_HELPER_TEXT}
              </Body>
            </View>
          ) : photos.length > 0 && !shareLinksEnabled ? (
            <Body size={11.5} muted style={{ marginTop: 10 }}>
              {SHARE_LINKS_OFF_NOTICE}
            </Body>
          ) : shareLink && shareLink.canShow === false ? (
            <Body size={11.5} muted style={{ marginTop: 10 }}>
              {SHARE_LINK_EXISTS_NOTICE}
            </Body>
          ) : shareLinkRevoked && !shareLink ? (
            <Body size={11.5} muted style={{ marginTop: 10 }}>
              {SHARE_LINK_REVOKED_NOTICE}
            </Body>
          ) : null}

          {lastResult?.outcome === 'opened' ? (
            <Card padding={10} style={{ marginTop: 12 }}>
              <Body size={12.5} color={c.ink}>
                {successMessageFor(lastResult.used)}
              </Body>
            </Card>
          ) : null}
          {lastResult?.outcome === 'blocked' ? (
            <Card padding={10} style={{ marginTop: 12 }}>
              {/* Names the app the opener asked for (`attempted`), never the
                  button: a refused "Open in Default Email App" must not say
                  Outlook could not be opened. */}
              <Body size={12.5} color={c.ink}>
                {blockedHeadlineFor(lastResult.attempted)}
              </Body>
              <Body size={12.5} muted style={{ marginTop: 4 }}>
                {BLOCKED_RETRY_MESSAGE}
              </Body>
            </Card>
          ) : null}

          {copyOpen && prepared ? (
            <View style={{ marginTop: 12 }}>
              {/* No clipboard module exists in the 1.1.0 binary (audit Q9) —
                  this selectable, read-only textarea IS the copy affordance,
                  not a fallback for a failed programmatic copy attempt. */}
              <TextInput
                multiline
                editable={false}
                selectTextOnFocus
                value={prepared.clipboardText}
                style={[styles.copyBox, { color: c.ink, borderColor: c.hair2 }, lg && glassCopyBox(lg)]}
                accessibilityLabel="Maintenance request text to copy manually"
              />
              <Body size={11.5} muted style={{ marginTop: 6 }}>
                {COPY_HELPER_TEXT}
              </Body>
            </View>
          ) : null}
        </Card>
        ) : null}

        {showCloseout ? (
          <Card padding={16} style={{ marginTop: 14 }}>
            <Eyebrow>CLOSE-OUT</Eyebrow>

            {actions.resolve ? (
              <View style={{ marginTop: 12 }}>
                <Button
                  block
                  variant="outline"
                  onPress={() => setResolveOpen((v) => !v)}
                  leading={<CheckCircle2 size={16} color={c.ink} strokeWidth={1.5} />}
                >
                  {RESOLVE_TOGGLE_LABEL}
                </Button>
                {resolveOpen ? (
                  <View style={{ marginTop: 12, gap: 10 }}>
                    <Body size={12.5} muted>
                      {MOBILE_RESOLVE_DISCLOSURE}
                    </Body>
                    <TextInput
                      multiline
                      numberOfLines={4}
                      value={resolveNote}
                      onChangeText={setResolveNote}
                      maxLength={MAINTENANCE_RESOLUTION_NOTE_MAX}
                      placeholder={RESOLVE_NOTE_PLACEHOLDER}
                      placeholderTextColor={c.ink3}
                      editable={!resolvePending}
                      style={[
                        styles.textarea,
                        { color: c.ink, borderColor: c.hair2 },
                        lg && glassTextArea(lg),
                      ]}
                    />
                    <Body size={11} muted>
                      {resolveNoteHelperText()}
                    </Body>

                    <Mono size={11} tracking={0.04} upper color={c.ink3}>
                      {RESOLVE_ADD_PHOTO_LABEL}
                    </Mono>
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <PhotoSourceButton
                        icon={Camera}
                        label="CAMERA"
                        accessibilityLabel="Camera, take a proof photo"
                        onPress={() =>
                          void whileUpdatePromptHeld(() => pickFromCamera().then(addResolvePhotos))
                        }
                      />
                      <PhotoSourceButton
                        icon={ImageIcon}
                        label="LIBRARY"
                        accessibilityLabel="Library, choose a proof photo from your library"
                        onPress={() =>
                          void whileUpdatePromptHeld(() => pickFromLibrary().then(addResolvePhotos))
                        }
                      />
                    </View>

                    {resolvePhotos.map((entry) => (
                      <PhotoQueueRow
                        key={entry.key}
                        entry={entry}
                        onRetry={() => retryResolvePhoto(entry.key)}
                      />
                    ))}

                    {resolveError ? (
                      <Body size={13} color={c.critText} accessibilityRole="alert">
                        {resolveError}
                      </Body>
                    ) : null}

                    <Button
                      block
                      disabled={!canConfirmResolve(resolveNote) || resolvePending}
                      onPress={() => void doResolve()}
                    >
                      {resolvePending ? RESOLVE_PENDING_LABEL : RESOLVE_CONFIRM_LABEL}
                    </Button>
                  </View>
                ) : null}
              </View>
            ) : null}

            {actions.archive ? (
              <Button
                block
                variant="outline"
                style={{ marginTop: 12 }}
                disabled={archivePending}
                onPress={confirmArchive}
                leading={<Trash2 size={16} color={c.critText} strokeWidth={1.5} />}
              >
                {ARCHIVE_BUTTON_LABEL}
              </Button>
            ) : null}

            {actions.assignOwner ? (
              <View style={{ marginTop: 12 }}>
                <Button
                  block
                  variant="outline"
                  onPress={toggleAssignOpen}
                  leading={<Users size={16} color={c.ink} strokeWidth={1.5} />}
                >
                  {ASSIGN_OWNER_TOGGLE_LABEL}
                </Button>
                {assignOpen ? (
                  <View style={{ marginTop: 12, gap: 8 }}>
                    <Mono size={11} tracking={0.04} upper color={c.ink3}>
                      {ASSIGN_OWNER_SECTION_LABEL}
                    </Mono>
                    <Body size={11.5} muted>
                      {ASSIGN_OWNER_HELPER}
                    </Body>
                    {membersLoading ? <ActivityIndicator color={c.ink} /> : null}
                    {membersError ? (
                      <Body size={13} color={c.critText} accessibilityRole="alert">
                        {membersError}
                      </Body>
                    ) : null}
                    {/* Each owner is a button that says whether it is the
                        current one (the check mark shows it), 44pt tall. */}
                    <Pressable
                      onPress={() => void doAssign(null)}
                      disabled={assignPending}
                      accessibilityRole="button"
                      accessibilityState={{ selected: !detail.localOwnerUserId, disabled: assignPending }}
                      style={styles.pickerRow}
                    >
                      <Body size={14} color={c.ink}>
                        {ASSIGN_OWNER_UNASSIGNED_LABEL}
                      </Body>
                      {!detail.localOwnerUserId ? (
                        <Check size={16} color={c.ink} strokeWidth={2} />
                      ) : null}
                    </Pressable>
                    {(members ?? []).map((member) => (
                      <Pressable
                        key={member.userId}
                        onPress={() => void doAssign(member.userId)}
                        disabled={assignPending}
                        accessibilityRole="button"
                        accessibilityState={{
                          selected: detail.localOwnerUserId === member.userId,
                          disabled: assignPending,
                        }}
                        style={styles.pickerRow}
                      >
                        <Body size={14} color={c.ink}>
                          {member.name}
                        </Body>
                        {detail.localOwnerUserId === member.userId ? (
                          <Check size={16} color={c.ink} strokeWidth={2} />
                        ) : null}
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}

            {actions.notes ? (
              <View style={{ marginTop: 12 }}>
                <Button
                  block
                  variant="outline"
                  onPress={toggleNotesOpen}
                  leading={<ClipboardList size={16} color={c.ink} strokeWidth={1.5} />}
                >
                  {NOTES_TOGGLE_LABEL}
                </Button>
                {notesOpen ? (
                  <View style={{ marginTop: 12, gap: 8 }}>
                    <Mono size={11} tracking={0.04} upper color={c.ink3}>
                      {NOTES_SECTION_LABEL}
                    </Mono>
                    <Body size={11.5} muted>
                      {NOTES_HELPER}
                    </Body>
                    {notesLoading ? <ActivityIndicator color={c.ink} /> : null}
                    {notesError ? (
                      <Body size={13} color={c.critText} accessibilityRole="alert">
                        {notesError}
                      </Body>
                    ) : null}
                    {notes && notes.length === 0 ? (
                      <Body size={13} muted>
                        {NOTES_EMPTY}
                      </Body>
                    ) : null}
                    {(notes ?? []).map((n) => (
                      <Card key={n.id} padding={10}>
                        <Body size={13} color={c.ink}>
                          {n.body}
                        </Body>
                        <Body size={11} muted style={{ marginTop: 4 }}>
                          {`${resolveNoteAuthorName(n.authorUserId, members ?? [])} · ${formatRelativeTime(n.createdAt)}`}
                        </Body>
                      </Card>
                    ))}
                    {notes && notes.length >= 500 ? (
                      <Body size={11} muted>
                        {NOTES_TRUNCATED}
                      </Body>
                    ) : null}
                    <TextInput
                      multiline
                      numberOfLines={3}
                      value={noteBody}
                      onChangeText={setNoteBody}
                      maxLength={4000}
                      placeholder={NOTES_PLACEHOLDER}
                      placeholderTextColor={c.ink3}
                      editable={!notePending}
                      style={[
                        styles.textarea,
                        { color: c.ink, borderColor: c.hair2 },
                        lg && glassTextArea(lg),
                      ]}
                    />
                    <Button
                      block
                      variant={resolveFormShowing ? 'outline' : 'primary'}
                      disabled={!noteBody.trim() || notePending}
                      onPress={() => void doAddNote()}
                    >
                      {notePending ? NOTES_ADD_PENDING_LABEL : NOTES_ADD_LABEL}
                    </Button>
                  </View>
                ) : null}
              </View>
            ) : null}
          </Card>
        ) : null}

        <Body muted size={11.5} style={{ marginTop: 16, textAlign: 'center' }}>
          {SECTION_23_NOTE}
        </Body>
      </ScrollView>
    </View>
  );
}

function GateScreen({
  c,
  onBack,
  children,
}: {
  c: ReturnType<typeof useTheme>['c'];
  onBack: () => void;
  children: React.ReactNode;
}) {
  const lg = useGlass();
  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <IconChip icon={ArrowLeft} onPress={onBack} accessibilityLabel="Back" minTap />
        </View>
      </SafeAreaView>
      <View style={{ paddingHorizontal: lg ? 16 : 20, marginTop: 21 }}>
        <Card padding={16}>
          <Body size={14.5}>{children}</Body>
        </Card>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The back chip's 44pt frame (IconChip minTap) is 3pt wider than the 38pt
  // chip on every side, so the bar takes 3pt off its padding (12, 8) and what
  // sits under it 3pt off its top (the head 12 -> 9, the loading spinner
  // 40 -> 37, the gate card 24 -> 21), as app/maintenance/new.tsx does.
  topbar: {
    paddingHorizontal: 9,
    paddingTop: 5,
    flexDirection: 'row',
    alignItems: 'center',
  },
  head: {
    paddingHorizontal: 20,
    paddingTop: 9,
    paddingBottom: 4,
  },
  body: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  detailRowStacked: { flexDirection: 'column', alignItems: 'flex-start', gap: 4 },
  detailValueStacked: { textAlign: 'left' },
  photoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  // The photo ground (tones.ts PHOTO_BACKGROUND): white with a hairline in
  // both modes, so a photo shot on white reads the same in light and dark.
  photoThumb: {
    width: 72,
    height: 72,
    borderRadius: 10,
    borderWidth: 1,
    backgroundColor: PHOTO_BACKGROUND,
  },
  copyBox: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 12,
    fontSize: 12.5,
    fontFamily: FONT.mono,
    minHeight: 140,
    textAlignVertical: 'top',
  },
  textarea: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: FONT.displayRegular,
    fontSize: 13.5,
    minHeight: 90,
    textAlignVertical: 'top',
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    paddingVertical: 10,
  },
  addPhotoBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  // A 44pt frame around the word where it was (6pt under the message): 15pt
  // of padding above and below the word's ~14pt line, so the frame grows with
  // the word at large text sizes instead of centring a taller word in a fixed
  // box (which raised it into the message and sank it past the card's
  // padding), and the margins take the padding back: the word sits 6pt under
  // the message and the row keeps its height at every size. 13.9 + 30 =
  // 43.9pt at the default size, so minHeight keeps the 44.
  retryFrame: {
    alignSelf: 'flex-start',
    minHeight: 44,
    minWidth: 44,
    paddingVertical: 15,
    justifyContent: 'center',
    marginTop: -9,
    marginBottom: -15,
  },
  resolvePhotoThumb: {
    width: 48,
    height: 48,
    borderRadius: 8,
    borderWidth: 1,
    backgroundColor: PHOTO_BACKGROUND,
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    marginTop: 6,
    overflow: 'hidden',
  },
  progressFill: {
    height: 4,
    borderRadius: 2,
  },
});
