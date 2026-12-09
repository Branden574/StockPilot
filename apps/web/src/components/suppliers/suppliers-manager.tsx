'use client';

import { Archive, History, Loader2, Plus, RotateCcw, ShieldCheck, Truck } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { plainAddressMailtoUrl, VENDOR_RISK_RISK_WORDS } from '@stockpilot/core';

import { PageHeader } from '@/components/patterns/page-header';
import { ArchiveViewToggle } from '@/components/ui/archive-view-toggle';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { isControlFlow } from '@/lib/control-flow';
import { editedOptionalText } from '@/lib/edited-optional-text';
import { requestFailedMessage, requestUnconfirmedMessage } from '@/lib/request-failure';
import type { SupplierRiskListCell, SuppliersRiskView } from '@/lib/supplier-risk/list-risk';
import { supplierNameAsText } from '@/lib/supplier-risk/reminder-words';
import {
  SUPPLIER_RISK_COULD_NOT_CHECK_CELL,
  SUPPLIER_RISK_NOT_REVIEWED,
  SUPPLIER_RISK_REVIEW_DUE_WORDS,
  supplierRiskDay,
  supplierRiskResultLabel,
  supplierRiskResultTone,
} from '@/lib/supplier-risk/words';
import {
  archiveSupplierAction,
  createSupplierAction,
  restoreSupplierAction,
  updateSupplierAction,
} from '@/server/actions/suppliers';
import { IntentLink } from '@/components/ui/intent-link';

interface SupplierRow {
  id: string;
  name: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  notes: string | null;
}

interface FormValues {
  name: string;
  contactName: string;
  email: string;
  phone: string;
  website: string;
  notes: string;
}

export function SuppliersManager({
  initial,
  view = 'active',
  canManage = true,
  risk = null,
}: {
  initial: SupplierRow[];
  view?: 'active' | 'archived';
  /** Hides New / Edit / Archive / Restore buttons when false. */
  canManage?: boolean;
  /**
   * The vendor reviews, for an owner or admin only (lib/supplier-risk/
   * list-risk.ts); null for everyone else: no Risk column, no Review link.
   */
  risk?: SuppliersRiskView | null;
}) {
  const router = useRouter();
  const isArchivedView = view === 'archived';
  const riskColumn = risk !== null && risk.state !== 'step_up';
  const [editing, setEditing] = React.useState<SupplierRow | null>(null);
  const [open, setOpen] = React.useState(false);
  const [archiveTarget, setArchiveTarget] = React.useState<SupplierRow | null>(null);
  const [archiveBusy, setArchiveBusy] = React.useState(false);
  const [restoreTarget, setRestoreTarget] = React.useState<SupplierRow | null>(null);
  const [restoreBusy, setRestoreBusy] = React.useState(false);

  async function confirmArchive() {
    if (!archiveTarget) return;
    setArchiveBusy(true);
    let res: Awaited<ReturnType<typeof archiveSupplierAction>>;
    try {
      res = await archiveSupplierAction(archiveTarget.id);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Archiving again is safe: the supplier is set to
      // archived, whatever it was. The question stays, as on a refusal.
      toast.error(requestFailedMessage(e, 'archive the supplier'));
      return;
    } finally {
      setArchiveBusy(false);
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success(`"${archiveTarget.name}" archived.`);
    setArchiveTarget(null);
    router.refresh();
  }

  async function confirmRestore() {
    if (!restoreTarget) return;
    setRestoreBusy(true);
    let res: Awaited<ReturnType<typeof restoreSupplierAction>>;
    try {
      res = await restoreSupplierAction(restoreTarget.id);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. Restoring again is safe: the supplier is set to
      // active, whatever it was. The question stays, as on a refusal.
      toast.error(requestFailedMessage(e, 'restore the supplier'));
      return;
    } finally {
      setRestoreBusy(false);
    }
    if (!res.ok) {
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
        title="Suppliers"
        titleId="suppliers-title"
        subline={
          isArchivedView
            ? 'Suppliers you archived. Restore one to bring it back into pick lists.'
            : 'Vendors, contacts, and where to reorder from.'
        }
        actions={
          <>
            {risk !== null ? (
              <Button asChild variant="outline" size="sm">
                <Link href="/dashboard/suppliers/risk">
                  <ShieldCheck className="h-3.5 w-3.5" /> Risk register
                </Link>
              </Button>
            ) : null}
            <ArchiveViewToggle view={view} />
          </>
        }
        primaryAction={
          canManage && !isArchivedView ? (
            <Button
              variant="gradient"
              onClick={() => {
                setEditing(null);
                setOpen(true);
              }}
            >
              <Plus className="h-4 w-4" /> New supplier
            </Button>
          ) : null
        }
      />

      {risk?.state === 'step_up' ? (
        <p role="status" className="text-ink-2 text-[13px]" data-slot="suppliers-risk-note">
          The vendor reviews need your authenticator step before they are shown. Open the risk
          register to continue.
        </p>
      ) : null}
      {risk?.state === 'could_not_check' ? (
        <p role="status" className="text-ink-2 text-[13px]" data-slot="suppliers-risk-note">
          The vendor reviews could not be checked just now. This is not the same as not reviewed:
          reload the page to try again.
        </p>
      ) : null}

      {initial.length === 0 ? (
        isArchivedView ? (
          <EmptyState
            icon={History}
            title="No archived suppliers"
            description="Suppliers you archive show up here so you can restore them later."
          />
        ) : (
          <EmptyState
            icon={Truck}
            title="No suppliers yet"
            description="Track who you buy from so they auto-link onto purchase orders. Use the New supplier button above to add one."
          />
        )
      ) : (
        <div
          data-slot="suppliers-table"
          className="border-border bg-card min-w-0 overflow-hidden rounded-lg border"
        >
          <Table
            scrollLabelledBy="suppliers-title"
            className={riskColumn ? 'min-w-[820px]' : 'min-w-[640px]'}
          >
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Name</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Phone</TableHead>
                {riskColumn ? <TableHead>Risk</TableHead> : null}
                <TableHead className="w-32 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {initial.map((row) => {
                // A link only for one plain address; any other stored text is
                // shown as it is, never as a link (core plainAddressMailtoUrl).
                const mailto = plainAddressMailtoUrl(row.email);
                const riskCell =
                  risk?.state === 'ok' ? (risk.bySupplier[row.id.toLowerCase()] ?? null) : null;
                // The review page opens for a supplier the register lists (every
                // active one, and an archived one with a review); when the
                // register could not be read, for an active one.
                const reviewLink =
                  risk?.state === 'ok'
                    ? riskCell !== null || !isArchivedView
                    : risk?.state === 'could_not_check' && !isArchivedView;
                return (
                  <TableRow key={row.id}>
                    <TableCell className="text-foreground font-medium">{row.name}</TableCell>
                    <TableCell className="text-ink-2">{row.contact_name ?? '—'}</TableCell>
                    <TableCell className="[overflow-wrap:anywhere]">
                      {row.email ? (
                        mailto ? (
                          <a
                            href={mailto}
                            className="text-accent hover:text-foreground underline-offset-4 hover:underline"
                          >
                            {row.email}
                          </a>
                        ) : (
                          <span className="text-ink-2">{row.email}</span>
                        )
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-ink-2 whitespace-nowrap">
                      {row.phone ? (
                        <span className="font-mono text-[12.5px]">{row.phone}</span>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    {riskColumn ? (
                      <TableCell data-slot="supplier-risk-cell">
                        {risk?.state === 'could_not_check' ? (
                          <span className="text-muted-foreground">
                            {SUPPLIER_RISK_COULD_NOT_CHECK_CELL}
                          </span>
                        ) : risk?.state === 'ok' && !risk.complete && riskCell === null ? (
                          // Past the rows the register could read: not known,
                          // never "Not reviewed".
                          <span className="text-muted-foreground">
                            {SUPPLIER_RISK_COULD_NOT_CHECK_CELL}
                          </span>
                        ) : (
                          <SupplierRiskCellView cell={riskCell} />
                        )}
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <div className="flex items-center justify-end gap-2">
                        {reviewLink ? (
                          <Button asChild variant="outline" size="sm">
                            <IntentLink
                              href={`/dashboard/suppliers/${row.id}/risk`}
                              aria-label={`Vendor review of ${supplierNameAsText(row.name) || 'a supplier'}`}
                            >
                              Review
                            </IntentLink>
                          </Button>
                        ) : null}
                        {canManage &&
                          (isArchivedView ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setRestoreTarget(row)}
                            >
                              <RotateCcw className="h-3.5 w-3.5" /> Restore
                            </Button>
                          ) : (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setEditing(row);
                                  setOpen(true);
                                }}
                              >
                                Edit
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setArchiveTarget(row)}
                                aria-label={`Archive ${row.name}`}
                              >
                                <Archive className="text-muted-foreground h-4 w-4" />
                              </Button>
                            </>
                          ))}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <SupplierDialog open={open} onOpenChange={setOpen} editing={editing} />

      <DestructiveConfirm
        open={archiveTarget !== null}
        onOpenChange={(v) => {
          if (!v) setArchiveTarget(null);
        }}
        title={archiveTarget ? `Archive "${archiveTarget.name}"?` : 'Archive supplier?'}
        description={
          <>
            The supplier is hidden from pick lists and new purchase orders. Existing items and POs
            that reference this supplier keep working. You can restore it from the{' '}
            <strong>Archived view</strong>.
          </>
        }
        confirmLabel="Archive"
        pending={archiveBusy}
        onConfirm={confirmArchive}
      />

      <DestructiveConfirm
        open={restoreTarget !== null}
        onOpenChange={(v) => {
          if (!v) setRestoreTarget(null);
        }}
        title={restoreTarget ? `Restore "${restoreTarget.name}"?` : 'Restore supplier?'}
        description="This brings the supplier back into the active list."
        confirmLabel="Restore"
        tone="primary"
        pending={restoreBusy}
        onConfirm={confirmRestore}
      />
    </>
  );
}

const DUE_TONE = {
  overdue: 'destructive',
  due_today: 'warning',
  due_soon: 'warning',
  not_reviewed: 'outline',
  scheduled: 'secondary',
} as const;

/**
 * One supplier's vendor review in the Suppliers list: the result, the risk
 * left and the next review date (with Overdue or Due soon), or "Not
 * reviewed" (and a draft waiting, when there is one).
 */
function SupplierRiskCellView({ cell }: { cell: SupplierRiskListCell | null }) {
  if (!cell || !cell.result) {
    return (
      <span className="text-muted-foreground">
        {SUPPLIER_RISK_NOT_REVIEWED}
        {cell?.draft ? <span className="block text-[12px]">A draft is open.</span> : null}
      </span>
    );
  }
  return (
    <div className="space-y-1">
      <Badge variant={supplierRiskResultTone(cell.result)}>
        {supplierRiskResultLabel(cell.result, cell.overridden)}
      </Badge>
      {cell.residualRisk ? (
        <span className="text-ink-2 block text-[12px]">
          Risk left: {VENDOR_RISK_RISK_WORDS[cell.residualRisk]}
        </span>
      ) : null}
      <span className="text-ink-2 block whitespace-nowrap text-[12px]">
        Next review: {supplierRiskDay(cell.nextReviewOn)}
      </span>
      {cell.reviewDue !== 'scheduled' ? (
        <Badge variant={DUE_TONE[cell.reviewDue]}>
          {SUPPLIER_RISK_REVIEW_DUE_WORDS[cell.reviewDue]}
        </Badge>
      ) : null}
      {cell.draft ? (
        <span className="text-muted-foreground block text-[12px]">A draft is open.</span>
      ) : null}
    </div>
  );
}

function SupplierDialog({
  open,
  onOpenChange,
  editing,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  editing: SupplierRow | null;
}) {
  const router = useRouter();
  const {
    register,
    handleSubmit,
    reset,
    formState: { isSubmitting, errors },
  } = useForm<FormValues>({
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: { name: '', contactName: '', email: '', phone: '', website: '', notes: '' },
  });

  React.useEffect(() => {
    if (open) {
      reset({
        name: editing?.name ?? '',
        contactName: editing?.contact_name ?? '',
        email: editing?.email ?? '',
        phone: editing?.phone ?? '',
        website: editing?.website ?? '',
        notes: editing?.notes ?? '',
      });
    }
  }, [open, editing, reset]);

  const onSubmit = handleSubmit(async (values) => {
    const payload = {
      name: values.name,
      contactName: editedOptionalText(values.contactName, editing?.contact_name),
      email: editedOptionalText(values.email, editing?.email),
      phone: editedOptionalText(values.phone, editing?.phone),
      website: editedOptionalText(values.website, editing?.website),
      notes: editedOptionalText(values.notes, editing?.notes),
    };
    let res: Awaited<ReturnType<typeof createSupplierAction>>;
    try {
      res = editing
        ? await updateSupplierAction(editing.id, payload)
        : await createSupplierAction(payload);
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. A save of an existing supplier is safe to send
      // again: its fields are set to what is on the form. A create may have
      // made the supplier, and a second try would make another, so the person
      // looks first. The form stays open with what was typed.
      toast.error(
        editing
          ? requestFailedMessage(e, 'save the supplier')
          : requestUnconfirmedMessage(e, 'the supplier was created', 'the suppliers list'),
      );
      return;
    }
    if (!res.ok) {
      toast.error(res.error.message);
      return;
    }
    toast.success(editing ? 'Supplier updated.' : 'Supplier created.');
    onOpenChange(false);
    router.refresh();
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? 'Edit supplier' : 'New supplier'}</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="name">Name</Label>
            <Input
              id="name"
              placeholder="Acme Supplies Co"
              {...register('name', { required: true })}
            />
            {errors.name && <p className="text-destructive text-xs">Name is required.</p>}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="contactName">
                Contact name
                <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
              </Label>
              <Input id="contactName" {...register('contactName')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="phone">
                Phone
                <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
              </Label>
              <Input id="phone" {...register('phone')} />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="email">
                Email
                <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
              </Label>
              <Input id="email" type="email" {...register('email')} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="website">
                Website
                <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
              </Label>
              <Input id="website" placeholder="https://" {...register('website')} />
            </div>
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
                'Create supplier'
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
