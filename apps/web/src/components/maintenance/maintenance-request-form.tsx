'use client';

import { useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';

import {
  buildMaintenanceRequestWebFormSchema,
  maintenanceRequestFormSchema,
  MAINTENANCE_MAX_PHOTOS,
  MAINTENANCE_PRIORITIES,
  type MaintenanceRequestFormValues,
  MaintenanceRequestFormInput,
} from '@stockpilot/core';
import { createMaintenanceRequestAction } from '@/server/actions/maintenance-requests';
import { isControlFlow } from '@/lib/control-flow';
import {
  MAINTENANCE_PHOTO_ACCEPT,
  maintenancePhotoEndpoints,
  uploadMaintenancePhoto,
} from '@/components/maintenance/maintenance-photos-panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

/**
 * What a `submit` answered: the saved request's id (the form then calls
 * `onSaved`), a message to show in the form, or `handled` when the submit
 * already moved the person on (for example to a request that already
 * existed). After an id or `handled` the form stays busy, so a second click
 * during the navigation saves nothing twice.
 */
export type MaintenanceFormSubmitResult =
  { id: string } | { error: { message: string } } | { handled: true };

interface Props {
  /** Launch-point prefill (site, related record, subject) — never contact
   *  identity. The service ignores any client-supplied requester name/email
   *  regardless of what this object carries (brief section 7 / Task 8). */
  defaults: Partial<MaintenanceRequestFormValues>;
  /** Charters — the house sites-only picker (brief section 28). */
  sites: { id: string; name: string }[];
  /** Org-configured categories, or the default twelve — NEVER hand-typed
   *  here; this component only ever maps the prop it is given. */
  categories: string[];
  onSaved: (id: string) => void;
  /**
   * How the validated values are saved. Omitted: createMaintenanceRequestAction
   * (a plain request). Escalating an exception (F1-5) passes its own, which
   * saves through escalateExceptionAction so the request is linked to the
   * exception. Either way the values are this form's, parsed by the shared
   * schema first.
   */
  submit?: (values: MaintenanceRequestFormValues) => Promise<MaintenanceFormSubmitResult>;
  /**
   * Show only subject, description, category and priority: the fields an
   * escalation saves (F1-5; the item and location come from the exception on
   * the server). Every other field is left out rather than shown and then
   * silently dropped.
   */
  coreFieldsOnly?: boolean;
}

/** A submit that threw (the network, not a refusal): the request may or may
 *  not have been saved, so the person is told to look before trying again. */
const SUBMIT_UNCONFIRMED_MESSAGE =
  'StockPilot did not answer, so the request may or may not have been saved. Check your maintenance requests before trying again.';

async function createPlainRequest(
  values: MaintenanceRequestFormValues,
): Promise<MaintenanceFormSubmitResult> {
  const res = await createMaintenanceRequestAction(values);
  // Task 8 ledger: the action's ActionResult drops the ServiceError CODE and
  // returns only a message string — surface it faithfully rather than
  // inventing code-based branching that cannot work here.
  if ('error' in res) return { error: { message: res.error.message } };
  return { id: res.id };
}

/** The red star after a required field's label, drawn by CSS so the label's
 *  own text stays exactly its words (screen readers get aria-required). */
const REQUIRED_LABEL = "after:text-destructive after:ml-0.5 after:content-['*']";

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={id} className="text-destructive text-[12.5px]">
      {message}
    </p>
  ) : null;
}

const PRIORITY_LABELS: Record<(typeof MAINTENANCE_PRIORITIES)[number], string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
  urgent: 'Urgent',
};

export function MaintenanceRequestForm({
  defaults,
  sites,
  categories,
  onSaved,
  submit,
  coreFieldsOnly = false,
}: Props) {
  const [busy, setBusy] = useState(false);
  // The state above disables the button on the next render; this ref closes
  // the gap before it (two clicks in one frame), so one save is ever in
  // flight.
  const inFlight = useRef(false);
  // A refusal is shown IN the form as well as in a toast: a toast alone
  // disappears (recurring pattern #20).
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Photos chosen on this screen, held here until the request is saved (a
  // photo needs the request's id), then uploaded one by one.
  const photoInputRef = useRef<HTMLInputElement>(null);
  const [photoFiles, setPhotoFiles] = useState<File[]>([]);
  const [photoProgress, setPhotoProgress] = useState<{ done: number; total: number } | null>(null);
  // The full web rule, except: an organization with no sites has nothing to
  // choose in the Site list, so Site is not required there. The escalation
  // (coreFieldsOnly) shows only four fields and keeps the base rule.
  const resolverSchema = useMemo(
    () =>
      coreFieldsOnly
        ? maintenanceRequestFormSchema
        : buildMaintenanceRequestWebFormSchema({ requireSite: sites.length > 0 }),
    [coreFieldsOnly, sites.length],
  );
  const siteRequired = !coreFieldsOnly && sites.length > 0;
  const form = useForm<MaintenanceRequestFormInput, unknown, MaintenanceRequestFormValues>({
    resolver: zodResolver(resolverSchema) as never,
    defaultValues: { priority: 'normal', ...defaults },
  });
  const priority = form.watch('priority');
  // C8 (plan): related-record prefill is launch-point only in phase 1 — no
  // in-form picker. The banner just discloses that a link is carried along;
  // it never claims to auto-send anything (brief section 20).
  const hasLinkedRecord = Boolean(
    defaults.relatedItemId ||
    defaults.relatedOrderRequestId ||
    defaults.relatedRentalId ||
    defaults.relatedLocationId,
  );

  /** Uploads the chosen photos with the panel's own upload code; returns the
   *  names of any that did not go up. */
  async function uploadChosenPhotos(requestId: string): Promise<string[]> {
    if (photoFiles.length === 0) return [];
    const endpoints = maintenancePhotoEndpoints(requestId, 'requester');
    const failed: string[] = [];
    for (let i = 0; i < photoFiles.length; i++) {
      setPhotoProgress({ done: i, total: photoFiles.length });
      const file = photoFiles[i]!;
      try {
        await uploadMaintenancePhoto(endpoints, file);
      } catch (e) {
        // The session ended: the router is already on its way to sign-in.
        if (isControlFlow(e)) return [];
        failed.push(file.name);
      }
    }
    setPhotoProgress(null);
    return failed;
  }

  function addPhotos(list: FileList | null) {
    if (!list?.length) return;
    if (photoFiles.length + list.length > MAINTENANCE_MAX_PHOTOS) {
      toast.error(`A request can carry at most ${MAINTENANCE_MAX_PHOTOS} photos.`);
    } else {
      setPhotoFiles((prev) => [...prev, ...Array.from(list)]);
    }
    if (photoInputRef.current) photoInputRef.current.value = '';
  }

  async function onSubmit(values: MaintenanceRequestFormValues) {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setSubmitError(null);
    // Stays true once the person is being moved on (saved, or handled), so
    // the button cannot fire a second save while the next page loads.
    let movingOn = false;
    try {
      let res: MaintenanceFormSubmitResult;
      try {
        res = await (submit ?? createPlainRequest)(values);
      } catch {
        toast.error(SUBMIT_UNCONFIRMED_MESSAGE);
        setSubmitError(SUBMIT_UNCONFIRMED_MESSAGE);
        return;
      }
      if ('handled' in res) {
        movingOn = true;
        return;
      }
      if ('error' in res) {
        toast.error(res.error.message);
        setSubmitError(res.error.message);
        return;
      }
      movingOn = true;
      // The photos go up now, before the next screen, so the request page
      // and its email see them. A photo that fails never undoes the save.
      const notUploaded = await uploadChosenPhotos(res.id);
      if (notUploaded.length > 0) {
        toast.error(
          `Your request was saved, but ${
            notUploaded.length === 1 ? 'this photo' : 'these photos'
          } did not upload: ${notUploaded.join(', ')}. Add ${
            notUploaded.length === 1 ? 'it' : 'them'
          } again from the request page.`,
          { duration: 15000 },
        );
      }
      onSaved(res.id);
    } finally {
      if (!movingOn) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5" noValidate>
      <div className="space-y-2">
        <Label htmlFor="mr-subject" className={REQUIRED_LABEL}>
          What is the issue?
        </Label>
        <Input
          id="mr-subject"
          placeholder="Example: Air conditioner is not working in Room 204"
          aria-required="true"
          aria-invalid={form.formState.errors.subject ? true : undefined}
          aria-describedby={form.formState.errors.subject ? 'mr-subject-error' : undefined}
          {...form.register('subject')}
        />
        {form.formState.errors.subject ? (
          <p id="mr-subject-error" className="text-destructive text-[12.5px]">
            {form.formState.errors.subject.message}
          </p>
        ) : null}
      </div>

      <div className="space-y-2">
        <Label htmlFor="mr-description" className={REQUIRED_LABEL}>
          Describe the maintenance issue
        </Label>
        <p
          id="mr-description-help"
          className="text-muted-foreground text-[12.5px] leading-[18.75px]"
        >
          Explain what is happening, when it started, and anything the maintenance team should know
          before arriving.
        </p>
        <Textarea
          id="mr-description"
          rows={6}
          aria-required="true"
          aria-invalid={form.formState.errors.description ? true : undefined}
          aria-describedby={
            form.formState.errors.description
              ? 'mr-description-help mr-description-error'
              : 'mr-description-help'
          }
          {...form.register('description')}
        />
        {form.formState.errors.description ? (
          <p id="mr-description-error" className="text-destructive text-[12.5px]">
            {form.formState.errors.description.message}
          </p>
        ) : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {coreFieldsOnly ? null : (
          <div className="space-y-2">
            <Label htmlFor="mr-site" className={siteRequired ? REQUIRED_LABEL : undefined}>
              Site
            </Label>
            {/*
             * A plain native <select>, not the Radix-based Select used below
             * for Category/Priority. Radix's Select always mounts a second,
             * screen-reader-only <select><option> "bubble" for native form
             * association whenever its trigger sits inside a real <form>
             * element (@radix-ui/react-select 2.2.6, select.tsx:75 —
             * `isFormControl = trigger ? form || !!trigger.closest('form') :
             * true`), and that bubble's option text duplicates the visible
             * trigger's text exactly. `getByRole` queries (used by the
             * Category/Priority tests below) correctly ignore that
             * aria-hidden duplicate, but this field is asserted with a plain
             * `getByText`, which does not — a Radix Select here would make
             * "site defaults from the provided default charter" match twice
             * and fail with "multiple elements found". A native select has
             * no such shadow node, keeps identical value/onChange semantics,
             * and needs no dropdown-interaction affordance this field never
             * exercises in the first place.
             */}
            <select
              id="mr-site"
              aria-required={siteRequired ? 'true' : undefined}
              aria-invalid={form.formState.errors.charterId ? true : undefined}
              aria-describedby={form.formState.errors.charterId ? 'mr-site-error' : undefined}
              value={form.watch('charterId') ?? ''}
              onChange={(e) => form.setValue('charterId', e.target.value || null)}
              className="border-line-strong bg-card focus-visible:ring-ring focus-visible:ring-offset-background flex h-8 w-full rounded-md border px-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 max-sm:h-11 max-sm:text-base"
            >
              <option value="">Select a site</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <FieldError id="mr-site-error" message={form.formState.errors.charterId?.message} />
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor="mr-category" className={coreFieldsOnly ? undefined : REQUIRED_LABEL}>
            Category
          </Label>
          <Select
            value={form.watch('category') ?? ''}
            onValueChange={(v) => form.setValue('category', v || null)}
          >
            <SelectTrigger
              id="mr-category"
              aria-required={coreFieldsOnly ? undefined : 'true'}
              aria-invalid={form.formState.errors.category ? true : undefined}
              aria-describedby={form.formState.errors.category ? 'mr-category-error' : undefined}
            >
              <SelectValue placeholder="Select a category" />
            </SelectTrigger>
            <SelectContent>
              {categories.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id="mr-category-error" message={form.formState.errors.category?.message} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="mr-priority">Priority</Label>
          <Select
            value={priority}
            onValueChange={(v) =>
              form.setValue('priority', v as MaintenanceRequestFormValues['priority'])
            }
          >
            <SelectTrigger id="mr-priority" aria-label="Priority">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MAINTENANCE_PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {priority === 'urgent' ? (
            <p className="border-warning/30 bg-warning-wash text-foreground rounded-md border px-3 py-2 text-[12.5px] leading-[18.75px]">
              For emergencies that put people in danger, follow your site emergency procedures
              first. StockPilot does not replace them.
            </p>
          ) : null}
        </div>
        {coreFieldsOnly ? null : (
          <div className="space-y-2">
            <Label htmlFor="mr-phone" className={REQUIRED_LABEL}>
              Contact phone
            </Label>
            <Input
              id="mr-phone"
              type="tel"
              autoComplete="tel"
              aria-required="true"
              aria-invalid={form.formState.errors.requesterPhone ? true : undefined}
              aria-describedby={form.formState.errors.requesterPhone ? 'mr-phone-error' : undefined}
              {...form.register('requesterPhone')}
            />
            <FieldError
              id="mr-phone-error"
              message={form.formState.errors.requesterPhone?.message}
            />
          </div>
        )}
      </div>

      {coreFieldsOnly ? null : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="mr-building" className={REQUIRED_LABEL}>
                Building
              </Label>
              <Input
                id="mr-building"
                placeholder="Main building"
                aria-required="true"
                aria-invalid={form.formState.errors.building ? true : undefined}
                aria-describedby={form.formState.errors.building ? 'mr-building-error' : undefined}
                {...form.register('building')}
              />
              <FieldError
                id="mr-building-error"
                message={form.formState.errors.building?.message}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mr-room" className={REQUIRED_LABEL}>
                Room or area
              </Label>
              <Input
                id="mr-room"
                placeholder="Room 204"
                aria-required="true"
                aria-invalid={form.formState.errors.roomOrArea ? true : undefined}
                aria-describedby={form.formState.errors.roomOrArea ? 'mr-room-error' : undefined}
                {...form.register('roomOrArea')}
              />
              <FieldError id="mr-room-error" message={form.formState.errors.roomOrArea?.message} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mr-department" className={REQUIRED_LABEL}>
                Department
              </Label>
              <Input
                id="mr-department"
                aria-required="true"
                aria-invalid={form.formState.errors.department ? true : undefined}
                aria-describedby={
                  form.formState.errors.department ? 'mr-department-error' : undefined
                }
                {...form.register('department')}
              />
              <FieldError
                id="mr-department-error"
                message={form.formState.errors.department?.message}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="mr-access">Additional access instructions</Label>
            <Textarea id="mr-access" rows={2} {...form.register('accessInstructions')} />
          </div>
        </>
      )}

      {coreFieldsOnly ? null : (
        <div className="space-y-2" data-testid="maintenance-form-photos">
          <div className="flex items-center justify-between gap-2">
            <p className="text-foreground text-[13px] font-medium">
              Photos (optional) ({photoFiles.length}/{MAINTENANCE_MAX_PHOTOS})
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => photoInputRef.current?.click()}
            >
              Add photos
            </Button>
          </div>
          <p className="text-muted-foreground text-[12.5px] leading-[18.75px]">
            Photos are added when you save the request. HEIC photos are converted automatically.
          </p>
          <input
            ref={photoInputRef}
            type="file"
            data-testid="maintenance-form-photo-input"
            aria-label="Choose photos"
            accept={MAINTENANCE_PHOTO_ACCEPT}
            capture="environment"
            multiple
            hidden
            onChange={(e) => addPhotos(e.target.files)}
          />
          {photoFiles.length > 0 ? (
            <ul className="space-y-1">
              {photoFiles.map((f, i) => (
                <li
                  key={`${f.name}-${f.size}-${i}`}
                  className="border-border bg-sunk flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-[13px]"
                >
                  <span className="min-w-0 truncate">{f.name}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    aria-label={`Remove ${f.name}`}
                    onClick={() => setPhotoFiles((prev) => prev.filter((_, j) => j !== i))}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      {hasLinkedRecord ? (
        <p className="border-border bg-sunk text-muted-foreground rounded-md border px-3 py-2 text-[13px] leading-[19.5px]">
          {/* M3: this banner only reflects what was LAUNCHED WITH, never
              what the server actually kept — create() re-derives the id
              against this org (resolveRelatedId) and silently drops it to
              null on a mismatch, so an unconditional "will be included"
              promise here can be wrong. "If it matches" makes that
              possibility explicit instead of guaranteeing an attach the
              server may not perform. */}
          A related StockPilot record was pre-filled. If it matches a record in your organization,
          it will be included in the email automatically.
        </p>
      ) : null}

      {submitError ? (
        <p
          role="alert"
          className="border-destructive/30 bg-destructive-wash text-destructive rounded-md border px-3 py-2 text-[13px]"
          data-testid="maintenance-form-error"
        >
          {submitError}
        </p>
      ) : null}

      <Button type="submit" disabled={busy}>
        {photoProgress
          ? `Uploading photo ${Math.min(photoProgress.done + 1, photoProgress.total)} of ${photoProgress.total}...`
          : busy
            ? 'Saving...'
            : 'Save request'}
      </Button>
    </form>
  );
}
