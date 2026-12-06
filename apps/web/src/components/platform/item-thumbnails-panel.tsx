'use client';

import { Loader2 } from 'lucide-react';
import * as React from 'react';

import { useStepUp } from '@/components/auth/step-up-modal';
import { DetailSection } from '@/components/patterns/detail-section';
import { PLATFORM_SELECT_CLASS } from '@/components/platform/platform-select';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  makeMissingThumbnailsAction,
  readMissingThumbnailsAction,
  type MissingThumbnailsRun,
} from '@/server/actions/platform/item-thumbnails';

/**
 * "MAKE MISSING THUMBNAILS" on the console's Maintenance page (docket B31).
 * Item photos stored without a thumbnail get one, one batch per press:
 * "Check first" (ticked by default) is a dry run that changes nothing. The
 * organization picker scopes the run (default: all organizations).
 *
 * Each press continues after the last row of the batch before (its lastId), so
 * a dry run, or rows that fail, never hold the next press on the same rows. A
 * batch shorter than a full one was the end: the next press starts from the
 * beginning. Changing the organization or the box starts from the beginning
 * too.
 *
 * The press is makeMissingThumbnailsAction (a fresh code: a stale one asks
 * for it in place with useStepUp and presses once more). A refusal is shown
 * in the action's own words.
 */

const ALL = '';

const COUNT_LABELS: Array<[keyof MissingThumbnailsRun['counts'], string]> = [
  ['created', 'Created'],
  ['linked', 'Linked'],
  ['wouldCreate', 'Would create'],
  ['wouldLink', 'Would link'],
  ['skipped', 'Skipped'],
  ['failed', 'Failed'],
];

function stillMissing(n: number | null): string {
  if (n === null) return 'The number of photos still without a thumbnail could not be read.';
  return n === 1 ? '1 photo still has no thumbnail.' : `${n} photos still have no thumbnail.`;
}

/** The plain line under a run. */
export function thumbnailRunLine(run: MissingThumbnailsRun): string {
  const c = run.counts;
  const parts = run.dryRun
    ? [`${c.wouldCreate} would create`, ...(c.wouldLink ? [`${c.wouldLink} would link`] : [])]
    : [`${c.created} created`, ...(c.linked ? [`${c.linked} linked`] : [])];
  if (c.skipped) parts.push(`${c.skipped} skipped`);
  parts.push(`${c.failed} failed`);
  return run.dryRun
    ? `Checked: ${parts.join(', ')}. Nothing was changed. ${stillMissing(run.remaining)}`
    : `Done: ${parts.join(', ')}. ${stillMissing(run.remaining)}`;
}

export function ItemThumbnailsPanel({
  initialRemaining,
  organizations,
  batchSize,
}: {
  /** Photos without a thumbnail in every organization (null: unreadable). */
  initialRemaining: number | null;
  organizations: Array<{ id: string; name: string }>;
  /** Photos per press (1 to 60). */
  batchSize: number;
}) {
  const stepUp = useStepUp();
  const pickerId = React.useId();
  const [organizationId, setOrganizationId] = React.useState(ALL);
  const [checkFirst, setCheckFirst] = React.useState(true);
  const [remaining, setRemaining] = React.useState<number | null>(initialRemaining);
  const [afterId, setAfterId] = React.useState<string | null>(null);
  const [run, setRun] = React.useState<MissingThumbnailsRun | null>(null);
  const [endReached, setEndReached] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();

  /** Start over: a new scope or a new kind of run reads from the first row again. */
  function restart() {
    setAfterId(null);
    setRun(null);
    setEndReached(false);
    setError(null);
  }

  function onPick(next: string) {
    setOrganizationId(next);
    restart();
    start(async () => {
      const res = await readMissingThumbnailsAction({ organizationId: next || null });
      if (!res.ok) {
        setRemaining(null);
        setError(res.error.message);
        return;
      }
      setRemaining(next ? res.data.organization : res.data.all);
    });
  }

  function onCheckFirst(next: boolean) {
    setCheckFirst(next);
    restart();
  }

  function onPress() {
    setError(null);
    const input = {
      dryRun: checkFirst,
      limit: batchSize,
      ...(organizationId ? { organizationId } : {}),
      ...(afterId ? { afterId } : {}),
    };
    start(async () => {
      let res = await makeMissingThumbnailsAction(input);
      if (!res.ok && res.error.details?.reason === 'aal2_required') {
        if (!(await stepUp.ensure())) return;
        res = await makeMissingThumbnailsAction(input);
      }
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      const ended = res.data.processed < batchSize;
      setRun(res.data);
      setRemaining(res.data.remaining);
      setEndReached(ended);
      setAfterId(ended ? null : res.data.lastId);
    });
  }

  return (
    <DetailSection title="Photo thumbnails" headingLevel={2} data-slot="platform-item-thumbnails">
      <div className="space-y-4 text-[13px]">
        <p data-slot="thumbnails-remaining" className="font-medium">
          {remaining === null
            ? 'Photos without a thumbnail: could not be read'
            : `Photos without a thumbnail: ${remaining}`}
        </p>

        <div className="flex max-w-sm flex-col gap-1.5">
          <Label htmlFor={pickerId}>Organization</Label>
          <select
            id={pickerId}
            value={organizationId}
            disabled={pending}
            onChange={(e) => onPick(e.target.value)}
            className={PLATFORM_SELECT_CLASS}
          >
            <option value={ALL}>All organizations</option>
            {organizations.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </div>

        <Checkbox
          checked={checkFirst}
          onCheckedChange={onCheckFirst}
          disabled={pending}
          className="self-start max-sm:min-h-11"
        >
          Check first
        </Checkbox>

        <div>
          <Button type="button" onClick={onPress} disabled={pending} className="max-sm:h-11">
            {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            Make missing thumbnails
          </Button>
        </div>

        {error ? (
          <p role="alert" className="text-destructive text-[12.5px]">
            {error}
          </p>
        ) : null}

        {run ? (
          <div data-slot="thumbnails-result" className="space-y-2">
            <dl className="grid grid-cols-3 gap-x-6 gap-y-1 sm:grid-cols-6">
              {COUNT_LABELS.map(([key, label]) => (
                <div key={key} className="min-w-0">
                  <dt className="text-muted-foreground text-[12px]">{label}</dt>
                  <dd className="font-mono tabular-nums">{run.counts[key]}</dd>
                </div>
              ))}
            </dl>
            <p role="status">{thumbnailRunLine(run)}</p>
            {endReached ? (
              <p className="text-muted-foreground text-[12.5px]">
                That was the last batch. The next press starts from the beginning.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </DetailSection>
  );
}
