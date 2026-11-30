'use client';

import { Check, Copy, Link2, Loader2, RefreshCw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { DetailSection } from '@/components/patterns/detail-section';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { useHydrated } from '@/lib/use-hydrated';
import {
  issueMaintenanceShareLinkAction,
  revokeMaintenanceShareLinkAction,
} from '@/server/actions/maintenance-requests';

import { useMaintenanceShareLink } from './share-link-context';

export interface MaintenanceShareLinkStatus {
  expiresAt: string;
  /** Whether the live link's address can be shown (false for a link made
   *  before rebuildable links). The status never carries the address. */
  canShow: boolean;
}

interface Props {
  requestId: string;
  /** The live link (when it ends, whether its address can be shown), from
   *  MaintenanceShareLinksService.getLinkState — never the address. Null
   *  covers every reason there isn't one (never made, revoked, expired, org
   *  disabled). */
  status: MaintenanceShareLinkStatus | null;
  /** A manager revoked the request's link: drafts carry none until a
   *  manager makes a new one. */
  revoked?: boolean;
  /** The organization switched photo share links off in maintenance
   *  settings: no link can be made, so no button offers one. */
  switchedOff?: boolean;
  /**
   * Fix wave Important 2: `issueLink` (maintenance-share-links.ts)
   * deliberately admits the OWNING REQUESTER (submit + owns the request),
   * not just a manage-holder — so the page mounts this panel for both
   * personas. But `revoke()` on that same service stays genuinely
   * manage-only. Passing `canRevoke={false}` hides the Revoke button AND
   * never mounts its confirm dialog at all, rather than showing a control
   * that would only ever come back 403 for a non-manager owner.
   */
  canRevoke: boolean;
}

/**
 * Mounted for a manage-holder (Copy, Create/Replace, Revoke) OR the
 * request's owning requester (no Revoke, `canRevoke=false`) — never for
 * anyone else. The caller (`[id]/page.tsx`) decides who ever reaches this
 * component at all.
 *
 * The live link is the one every email draft carries (the draft asks for
 * it when it is opened), and asking for it again hands back the same URL:
 * nothing here ends a link someone sent, except Revoke. The address reaches
 * this panel ONLY in the answer to its own button (never in server-rendered
 * page data); Copy writes it from state straight into the clipboard via JS,
 * and it is never placed into a text node, title, tooltip, or data
 * attribute anywhere in this component.
 */
export function ShareLinkPanel({ requestId, status, revoked = false, switchedOff = false, canRevoke }: Props) {
  const router = useRouter();
  // Local state holds a URL this panel just asked for (the panel must work
  // even without a provider); the context set below lets
  // MaintenanceEmailAction fold the same URL into drafts before the refresh
  // brings it back from the server.
  const { setGeneratedUrl: publishGeneratedUrl } = useMaintenanceShareLink();
  const [generatedUrl, setGeneratedUrlState] = React.useState<string | null>(null);
  const setGeneratedUrl = React.useCallback(
    (url: string | null) => {
      setGeneratedUrlState(url);
      publishGeneratedUrl(url);
    },
    [publishGeneratedUrl],
  );
  const [generatedExpiresAt, setGeneratedExpiresAt] = React.useState<string | null>(null);
  const [generating, setGenerating] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [revoking, setRevoking] = React.useState(false);

  // The URL to copy: only one this panel's button just asked for.
  const linkUrl = generatedUrl;
  const hasActiveLink = linkUrl !== null || status !== null;
  // A live link whose address cannot be made again: only replacing it gives one.
  const unreadableLink = linkUrl === null && status !== null && !status.canShow;
  // Revoked by a manager, and nothing made since.
  const stopped = revoked && !hasActiveLink;
  const expiresAt = generatedExpiresAt ?? status?.expiresAt ?? null;
  // The expiry day is the viewer's; the server's zone (UTC) would print
  // another day near midnight (React error #418). Printed once hydrated.
  const hydrated = useHydrated();

  async function generate() {
    setGenerating(true);
    const res = await issueMaintenanceShareLinkAction(requestId);
    setGenerating(false);
    if ('error' in res) {
      toast.error(res.error.message);
      return;
    }
    setGeneratedUrl(res.url);
    setGeneratedExpiresAt(res.expiresAt);
    setCopied(false);
    router.refresh();
  }

  async function copyUrl() {
    if (!linkUrl) return;
    try {
      await navigator.clipboard.writeText(linkUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Could not copy the link automatically. Try again.');
    }
  }

  async function revoke() {
    setRevoking(true);
    const res = await revokeMaintenanceShareLinkAction(requestId);
    setRevoking(false);
    setConfirmOpen(false);
    if ('error' in res) {
      toast.error(res.error.message);
      return;
    }
    // The revoked URL is dead now: stop offering to copy it (and stop
    // folding it into drafts).
    setGeneratedUrl(null);
    setGeneratedExpiresAt(null);
    toast.success('Share link revoked.');
    router.refresh();
  }

  return (
    // The aside card look (DESIGN-SPEC 6.7): a titled card, the copy in
    // 12.5 px quiet ink, the buttons as 28 px secondary buttons.
    <DetailSection
      title="Photo share link"
      aria-label="Photo share link"
      bodyClassName="space-y-2.5"
    >
      <p className="text-muted-foreground text-[12.5px] leading-[18.75px]">
        Opens this request&apos;s photos without a StockPilot account, including photos added later. Email
        drafts include it automatically. A link stops working 180 days after it was made; opening an email
        draft does not extend it. A maintenance manager can revoke it at any time.
      </p>

      {switchedOff ? (
        <p className="text-muted-foreground text-[12.5px] leading-[18.75px]">
          Photo share links are switched off in maintenance settings, so email drafts carry no photos link. Links
          already made keep working until their end date.
        </p>
      ) : stopped ? (
        <p className="text-muted-foreground text-[12.5px] leading-[18.75px]">
          {canRevoke
            ? 'The share link was revoked, so email drafts carry no photos link. Create new link turns photo links back on for this request.'
            : 'A manager revoked the share link, so email drafts carry no photos link until a manager makes a new one.'}
        </p>
      ) : unreadableLink ? (
        <p className="text-muted-foreground text-[12.5px] leading-[18.75px]">
          An earlier share link is active, but its address cannot be shown, so email drafts do not include
          it. Replace it to get a link drafts can include; the earlier link then stops working.
        </p>
      ) : !hasActiveLink ? (
        <p className="text-muted-foreground text-[12.5px] leading-[18.75px]">
          No active share link.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {linkUrl ? (
          <Button type="button" variant="outline" size="sm" onClick={() => void copyUrl()}>
            {copied ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {copied ? 'Copied' : 'Copy link'}
          </Button>
        ) : switchedOff || (stopped && !canRevoke) ? null : (
          <Button type="button" variant="outline" size="sm" disabled={generating} onClick={() => void generate()}>
            {generating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : unreadableLink ? (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {unreadableLink ? 'Replace link' : status ? 'Get link' : stopped ? 'Create new link' : 'Create link'}
          </Button>
        )}
        {canRevoke && hasActiveLink ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={() => setConfirmOpen(true)}
          >
            Revoke
          </Button>
        ) : null}
      </div>
      {expiresAt ? (
        <p className="text-muted-foreground text-[12px] leading-[18px]">
          {/* A non-breaking space holds the line until then. */}
          {hydrated
            ? `Stops working on ${new Date(expiresAt).toLocaleDateString()}, 180 days after it was made.`
            : '\u00a0'}
        </p>
      ) : null}

      {canRevoke ? (
        <DestructiveConfirm
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Revoke this share link?"
          description="The link stops opening the photos right away, including in emails already sent. Email drafts carry no photos link until a manager creates a new one."
          confirmLabel="Revoke link"
          pending={revoking}
          onConfirm={() => void revoke()}
        />
      ) : null}
    </DetailSection>
  );
}
