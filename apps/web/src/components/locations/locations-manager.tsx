'use client';

import { Building2, History, Loader2, Plus, RotateCcw, Trash2 } from 'lucide-react';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { isControlFlow } from '@/lib/control-flow';
import { editedOptionalText } from '@/lib/edited-optional-text';
import { isSystemLocation, locationGroup, type LocationGroup } from '@/lib/locations/groups';
import { PageHeader } from '@/components/patterns/page-header';
import { SegmentedTabs } from '@/components/patterns/segmented-tabs';
import { ArchiveViewToggle } from '@/components/ui/archive-view-toggle';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { requestFailedMessage, requestUnconfirmedMessage } from '@/lib/request-failure';
import {
  archiveLocationAction,
  createLocationAction,
  restoreLocationAction,
  updateLocationAction,
} from '@/server/actions/locations';
import { useRouter } from 'next/navigation';
import { IntentLink } from '@/components/ui/intent-link';

interface LocationRow {
  id: string;
  name: string;
  type: string | null;
  kind: string | null;
  notes: string | null;
  /** Owning warehouse's display name (null for unlinked/legacy rows). */
  warehouseName: string | null;
}

const TAB_ORDER: LocationGroup[] = ['site', 'rack-shelf', 'system'];

const TAB_META: Record<
  LocationGroup,
  { label: string; emptyTitle: string; emptyDescription: string }
> = {
  site: {
    label: 'Sites',
    emptyTitle: 'No sites yet',
    emptyDescription:
      'Warehouses, rooms, vehicles, and job sites — the places stock lives. Use New location above to add one.',
  },
  'rack-shelf': {
    label: 'Racks & shelves',
    emptyTitle: 'No racks or shelves yet',
    emptyDescription:
      'Racks, shelves, and crates are the spots inside a site. They appear here as you place stock or add shelf locations.',
  },
  system: {
    label: 'System',
    emptyTitle: 'No system locations',
    emptyDescription:
      'Staging and Unplaced are created automatically for each warehouse to hold stock that has not been put away yet.',
  },
};

interface FormValues {
  name: string;
  type: string;
  notes: string;
}

const TYPES = [
  { value: 'warehouse', label: 'Warehouse' },
  { value: 'room', label: 'Room' },
  { value: 'shelf', label: 'Shelf' },
  { value: 'bin', label: 'Bin' },
  { value: 'vehicle', label: 'Vehicle' },
  { value: 'jobsite', label: 'Job site' },
  { value: 'other', label: 'Other' },
];

export function LocationsManager({
  initial,
  view = 'active',
  title = 'Locations',
  canManage = true,
}: {
  initial: LocationRow[];
  view?: 'active' | 'archived';
  /** The page's h1: "Locations", or the org's Settings > Navigation rename of
   *  the sidebar entry, resolved by the page (PLAN rule 10). */
  title?: string;
  /** Hides New / Edit / Archive / Restore buttons when false. */
  canManage?: boolean;
}) {
  const router = useRouter();
  const isArchivedView = view === 'archived';
  const [editing, setEditing] = React.useState<LocationRow | null>(null);
  const [open, setOpen] = React.useState(false);
  const [archiveTarget, setArchiveTarget] = React.useState<LocationRow | null>(null);
  const [archiveBusy, setArchiveBusy] = React.useState(false);
  // Why the last archive try was refused, shown inside the confirm as its
  // role="alert" line: a dialog's description is not read again when it
  // changes, and a toast sits behind an open dialog (L112). `holdsStock` marks
  // the stock guard's refusal, held so the operator can READ what is on the
  // rack before deciding: the confirm becomes Archive anyway and the next press
  // acknowledges the stock. Cleared on open, on close and on each try, so the
  // acknowledgement is only sent while the guard's words for THIS location are
  // on screen — a stale message next to a different location's name is worse
  // than none, because the whole point is that they act on the specific number.
  const [archiveRefusal, setArchiveRefusal] = React.useState<{
    message: string;
    holdsStock: boolean;
  } | null>(null);
  const [restoreTarget, setRestoreTarget] = React.useState<LocationRow | null>(null);
  const [restoreBusy, setRestoreBusy] = React.useState(false);
  // Why the last restore try was refused, inside its confirm for the same
  // reason. Cleared on open, on close and on each try.
  const [restoreError, setRestoreError] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<LocationGroup>('site');

  // Partition the loaded rows into Sites / Racks & shelves / System once, so
  // switching tabs is instant (no refetch). The predicate is the same one the
  // location pickers use, so "Sites" here exactly matches what a picker offers.
  const grouped = React.useMemo(() => {
    const g: Record<LocationGroup, LocationRow[]> = { site: [], 'rack-shelf': [], system: [] };
    for (const row of initial) g[locationGroup(row)].push(row);
    return g;
  }, [initial]);
  const rows = grouped[tab];
  const activeTab = TAB_META[tab];

  function openNew() {
    setEditing(null);
    setOpen(true);
  }
  function openEdit(row: LocationRow) {
    setEditing(row);
    setOpen(true);
  }

  /**
   * `acknowledgeStock` is only ever true on a press made while the guard's
   * refusal is on screen. Never sent optimistically: the override's entire
   * justification is that a human read the units first.
   */
  async function confirmArchive() {
    if (!archiveTarget) return;
    const acknowledgeStock = archiveRefusal?.holdsStock === true;
    setArchiveRefusal(null);
    setArchiveBusy(true);
    let res: Awaited<ReturnType<typeof archiveLocationAction>>;
    try {
      res = await archiveLocationAction(archiveTarget.id, { acknowledgeStock });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Archiving again changes nothing more, so the
      // press is safe to repeat. The stock is not acknowledged for the next
      // press: the guard's words are no longer on screen.
      const message = requestFailedMessage(e, `archive "${archiveTarget.name}"`);
      setArchiveRefusal({ message, holdsStock: false });
      toast.error(message);
      return;
    } finally {
      setArchiveBusy(false);
    }
    if (!res.ok) {
      // The guard's own words, verbatim: they name the units and the items,
      // which is precisely what the decision turns on. Not a toast as well,
      // because it is a question, not a failure.
      if (res.error.details?.locationHoldsStock === true) {
        setArchiveRefusal({ message: res.error.message, holdsStock: true });
        return;
      }
      setArchiveRefusal({ message: res.error.message, holdsStock: false });
      toast.error(res.error.message);
      return;
    }
    toast.success(`"${archiveTarget.name}" archived.`);
    setArchiveTarget(null);
    setArchiveRefusal(null);
    router.refresh();
  }

  async function confirmRestore() {
    if (!restoreTarget) return;
    setRestoreError(null);
    setRestoreBusy(true);
    let res: Awaited<ReturnType<typeof restoreLocationAction>>;
    try {
      res = await restoreLocationAction(restoreTarget.id);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Restoring again changes nothing more, so the
      // press is safe to repeat.
      const message = requestFailedMessage(e, `restore "${restoreTarget.name}"`);
      setRestoreError(message);
      toast.error(message);
      return;
    } finally {
      setRestoreBusy(false);
    }
    if (!res.ok) {
      setRestoreError(res.error.message);
      toast.error(res.error.message);
      return;
    }
    toast.success(`"${restoreTarget.name}" restored.`);
    setRestoreTarget(null);
    router.refresh();
  }

  return (
    <>
      <PageHeader
        title={title}
        titleId="locations-title"
        subline={
          isArchivedView
            ? 'Locations you archived. Restore one to bring it back into pick lists.'
            : 'Warehouses, rooms, shelves, vehicles, job sites — wherever stock lives.'
        }
        actions={<ArchiveViewToggle view={view} />}
        primaryAction={
          canManage && !isArchivedView ? (
            <Button variant="gradient" onClick={openNew}>
              <Plus className="h-4 w-4" /> New location
            </Button>
          ) : null
        }
      />

      {initial.length === 0 ? (
        isArchivedView ? (
          <EmptyState
            icon={History}
            title="No archived locations"
            description="Locations you archive show up here so you can restore them later."
          />
        ) : (
          <EmptyState
            icon={Building2}
            title="No locations yet"
            description="Add warehouses, rooms, shelves, vehicles, or job sites to track where stock lives. Use the New location button above to add one."
          />
        )
      ) : (
        <>
          {/* Sites vs Racks & shelves vs System are three different kinds of
              place — keep them on separate tabs instead of one flat list. */}
          {/* The three groups as the shared segmented control (DESIGN-SPEC
              6.5), each with its count. Client state, as before (not in the
              URL); toggle buttons with aria-pressed. */}
          <SegmentedTabs
            semantics="nav"
            aria-label="Location groups"
            activeId={tab}
            onSelect={(id) => setTab(id as LocationGroup)}
            items={TAB_ORDER.map((key) => ({
              id: key,
              label: TAB_META[key].label,
              count: grouped[key].length,
            }))}
          />

          {rows.length === 0 ? (
            <EmptyState
              icon={Building2}
              title={activeTab.emptyTitle}
              description={activeTab.emptyDescription}
            />
          ) : (
            <div className="border-border bg-card min-w-0 overflow-hidden rounded-lg border">
              <Table scrollLabelledBy="locations-title" className="min-w-[640px]">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Name</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Warehouse</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead className="w-32 text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="text-foreground font-medium">
                        {/* The location's own page (F1-3): what is held here
                            and when each item was last counted. */}
                        <IntentLink
                          href={`/dashboard/locations/${row.id}`}
                          className="underline-offset-4 [overflow-wrap:anywhere] hover:underline"
                        >
                          {row.name}
                        </IntentLink>
                      </TableCell>
                      <TableCell className="text-muted-foreground whitespace-nowrap text-[11px] uppercase tracking-[0.06em]">
                        {row.type ?? '—'}
                      </TableCell>
                      <TableCell className="text-ink-2 whitespace-nowrap">
                        {row.warehouseName ?? '—'}
                      </TableCell>
                      <TableCell className="text-muted-foreground max-w-xs truncate">
                        {row.notes ?? '—'}
                      </TableCell>
                      <TableCell className="text-right">
                        {/* The buttons sit in their own flex row: a flex <td>
                            leaves the table's cell layout. 8 px apart, the
                            gap their 44 px touch areas need. */}
                        <div className="flex items-center justify-end gap-2">
                          {canManage &&
                            (isArchivedView ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setRestoreError(null);
                                  setRestoreTarget(row);
                                }}
                              >
                                <RotateCcw className="h-3.5 w-3.5" /> Restore
                              </Button>
                            ) : isSystemLocation(row) ? (
                              // Staging/Unplaced are created + owned by the
                              // receiving flow; editing or archiving one breaks
                              // put-away. The service refuses too — this just
                              // keeps the footgun out of the UI.
                              <span className="text-muted-foreground whitespace-nowrap text-[11px] uppercase tracking-[0.06em]">
                                Auto-managed
                              </span>
                            ) : (
                              <>
                                <Button variant="outline" size="sm" onClick={() => openEdit(row)}>
                                  Edit
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => {
                                    setArchiveRefusal(null);
                                    setArchiveTarget(row);
                                  }}
                                  aria-label={`Archive ${row.name}`}
                                >
                                  <Trash2 className="text-muted-foreground h-4 w-4" />
                                </Button>
                              </>
                            ))}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </>
      )}

      <LocationDialog open={open} onOpenChange={setOpen} editing={editing} />

      <DestructiveConfirm
        open={archiveTarget !== null}
        onOpenChange={(v) => {
          if (!v) {
            setArchiveTarget(null);
            setArchiveRefusal(null);
          }
        }}
        title={archiveTarget ? `Archive "${archiveTarget.name}"?` : 'Archive location?'}
        description={
          <>
            The location is hidden from pick lists and item forms. Items currently assigned to it
            keep their assignment until you move them. You can restore it from the{' '}
            <strong>Archived view</strong>.
          </>
        }
        confirmLabel={archiveRefusal?.holdsStock ? 'Archive anyway' : 'Archive'}
        pending={archiveBusy}
        error={archiveRefusal?.message ?? null}
        onConfirm={confirmArchive}
      />

      <DestructiveConfirm
        open={restoreTarget !== null}
        onOpenChange={(v) => {
          if (!v) {
            setRestoreTarget(null);
            setRestoreError(null);
          }
        }}
        title={restoreTarget ? `Restore "${restoreTarget.name}"?` : 'Restore location?'}
        description="This brings the location back into the active list."
        confirmLabel="Restore"
        tone="primary"
        pending={restoreBusy}
        error={restoreError}
        onConfirm={confirmRestore}
      />
    </>
  );
}

function LocationDialog({
  open,
  onOpenChange,
  editing,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  editing: LocationRow | null;
}) {
  const router = useRouter();
  const {
    register,
    handleSubmit,
    setValue,
    watch,
    reset,
    formState: { isSubmitting, errors },
  } = useForm<FormValues>({
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: { name: '', type: '', notes: '' },
  });

  React.useEffect(() => {
    if (open) {
      reset({
        name: editing?.name ?? '',
        type: editing?.type ?? '',
        notes: editing?.notes ?? '',
      });
    }
  }, [open, editing, reset]);

  const onSubmit = handleSubmit(async (values) => {
    const payload = {
      name: values.name,
      type: (values.type || undefined) as
        'warehouse' | 'room' | 'shelf' | 'bin' | 'vehicle' | 'jobsite' | 'other' | undefined,
      notes: editedOptionalText(values.notes, editing?.notes),
    };
    let res: Awaited<ReturnType<typeof updateLocationAction | typeof createLocationAction>>;
    try {
      res = editing
        ? await updateLocationAction(editing.id, payload)
        : await createLocationAction(payload);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. An edit saved again writes the same values; a
      // create may have gone through, so the person is told to look first.
      toast.error(
        editing
          ? requestFailedMessage(e, 'save the location')
          : requestUnconfirmedMessage(e, 'the location was created', 'the list of locations'),
      );
      return;
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success(editing ? 'Location updated.' : 'Location created.');
    onOpenChange(false);
    router.refresh();
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? 'Edit location' : 'New location'}</DialogTitle>
          <DialogDescription>
            Track where stock lives — warehouses, rooms, shelves, vehicles, job sites.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="name">Name</Label>
            <Input
              id="name"
              placeholder="Main warehouse"
              {...register('name', { required: true })}
            />
            {errors.name && <p className="text-destructive text-xs">Name is required.</p>}
          </div>
          <div className="space-y-1.5">
            <Label>
              Type
              <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
            </Label>
            <Select value={watch('type')} onValueChange={(v: string) => setValue('type', v)}>
              <SelectTrigger>
                <SelectValue placeholder="Choose a type" />
              </SelectTrigger>
              <SelectContent>
                {TYPES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="notes">
              Notes
              <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
            </Label>
            <Textarea id="notes" rows={3} {...register('notes')} />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" variant="gradient" disabled={isSubmitting}>
              {isSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : editing ? (
                'Save changes'
              ) : (
                'Create location'
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

LocationDialog.displayName = 'LocationDialog';
