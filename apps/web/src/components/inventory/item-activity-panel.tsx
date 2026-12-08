'use client';

import { Loader2 } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { ActivityFeed } from '@/components/inventory/activity-feed';
import { Button } from '@/components/ui/button';
import { mergeOlderActivityEvents, nextActivityCursor } from '@/lib/activity-pagination';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { loadOlderItemActivityAction } from '@/server/actions/activity';

import type { ActivityCursor, ActivityEvent } from '@/server/services/activity';

interface ItemActivityPanelProps {
  itemId: string;
  /**
   * The first, server-rendered page — already filtered to this tab's kind
   * by the caller (movement-only for the Movements tab, the full merged
   * feed for the Activity tab).
   */
  initialEvents: ActivityEvent[];
  initialLocationNames: Record<string, string>;
  /**
   * `nextActivityCursor` applied to the FULL first page (both kinds, not
   * the display-filtered `initialEvents`) — item-detail computes this once
   * from the same `activity` array it derives both tabs from. A per-kind
   * composite cursor (see `ActivityCursor`) — `null` means the first page
   * already returned nothing for EITHER kind, so there's nothing to page
   * through.
   */
  initialCursor: ActivityCursor | null;
  /** Whether the first page was already exhausted for THIS panel's view
   * (movements-only for kindFilter='movement', both kinds for the merged
   * feed — mirroring how later pages derive it from the action's
   * movementsExhausted/auditsExhausted) — hides the button from the very
   * first render when there's nothing more to load. */
  initialExhausted: boolean;
  /**
   * When set, only events of this kind are kept after each append — the
   * Movements tab wants movement-only display even though every fetch
   * (first page and "Load older") returns the full merged feed under the
   * hood. The Activity tab omits this and keeps everything.
   */
  kindFilter?: 'movement';
  /**
   * Managers+/granted users get the add/edit-note affordance on movement
   * rows in the feed. Threaded straight through to ActivityFeed; the server
   * action + RPC re-gate on `movements:edit_notes`.
   */
  canEditNotes?: boolean;
  /**
   * The organization's time zone, which every row's date and time prints in
   * (L7, owner decision Q1). Required, so the item page cannot render the feed
   * in some other zone by forgetting to pass it; the page resolves a missing
   * or unusable zone to core's documented default.
   */
  timeZone: string;
}

export function ItemActivityPanel({
  itemId,
  initialEvents,
  initialLocationNames,
  initialCursor,
  initialExhausted,
  kindFilter,
  canEditNotes = false,
  timeZone,
}: ItemActivityPanelProps) {
  const [events, setEvents] = React.useState<ActivityEvent[]>(initialEvents);
  const [locationNames, setLocationNames] = React.useState(initialLocationNames);
  const [cursor, setCursor] = React.useState<ActivityCursor | null>(initialCursor);
  const [exhausted, setExhausted] = React.useState(initialExhausted || initialCursor === null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function loadOlder() {
    if (!cursor) {
      setExhausted(true);
      return;
    }
    setLoading(true);
    setError(null);
    let res: Awaited<ReturnType<typeof loadOlderItemActivityAction>>;
    try {
      res = await loadOlderItemActivityAction({ itemId, before: cursor });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back (offline, a dropped connection).
      const message = requestFailedMessage(e, 'load older activity');
      setError(message);
      toast.error(message);
      return;
    } finally {
      setLoading(false);
    }
    if (!res.ok) {
      setError(res.error.message);
      toast.error(res.error.message);
      return;
    }
    const page = res.data.events;
    const display = kindFilter ? page.filter((e) => e.kind === kindFilter) : page;
    setEvents((prev) => mergeOlderActivityEvents(prev, display));
    setLocationNames((prev) => ({ ...prev, ...res.data.locationNames }));
    // Cursor advances from the FULL fetched page (both kinds), never the
    // display-filtered subset — otherwise a Movements-tab fetch would never
    // advance past whatever audit rows happened to sit between movements.
    // Passing the CURRENT cursor as `previous` lets a kind that returned
    // nothing new this page (already exhausted) carry its boundary forward
    // instead of resetting to "unfiltered" on the next call. `cursor` here
    // is the same value just used for `before` above — this function can't
    // re-render mid-call, so reading it directly (rather than via a
    // setState updater) is safe.
    setCursor(nextActivityCursor(page, cursor));
    // Per-kind exhaustion (final-review residual on the P4 ship): the action
    // reports `movementsExhausted`/`auditsExhausted` separately rather than
    // one combined flag. The Movements tab (`kindFilter='movement'`) must
    // hide its button based on movements ALONE — adopting a combined
    // `movements AND audits` flag here reintroduces the original bug: audits
    // still having more to page through kept the button visible on the
    // Movements tab even after movements themselves were exhausted, and
    // clicking it re-fetched a page whose movement rows were filtered out
    // by `display` above, appending zero visible rows. The merged Activity
    // tab (no `kindFilter`) still needs both kinds exhausted before hiding.
    setExhausted(
      kindFilter === 'movement'
        ? res.data.movementsExhausted
        : res.data.movementsExhausted && res.data.auditsExhausted,
    );
  }

  return (
    <>
      <ActivityFeed
        events={events}
        locationNames={locationNames}
        canEditNotes={canEditNotes}
        timeZone={timeZone}
      />
      {!exhausted && (
        <div className="mt-4 flex justify-center">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadOlder()}
            disabled={loading}
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Load older'}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive mt-2 text-center text-xs">
          {error}
        </p>
      )}
    </>
  );
}
