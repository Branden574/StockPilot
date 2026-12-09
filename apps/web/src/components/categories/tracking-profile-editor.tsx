'use client';

import * as React from 'react';

import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';

import {
  COUNTING_UNITS,
  SPORTS_ATTRIBUTE_LABELS,
  SPORTS_ATTRIBUTES,
  TRACKING_MODES,
  TRACKING_MODE_LABELS,
  trackingProfileConsistencyError,
  trackingProfileConsistencyProblems,
  trackingProfileSchema,
  type CountingUnit,
  type SportsAttribute,
  type SubcategoryTrackingProfile,
  type TrackingMode,
  type TrackingProfileProblemField,
} from '@stockpilot/core';

/** Display copy only, shared with the refusals below (core), so a sentence and
 *  the chip it names use the same word. */
const ATTRIBUTE_LABELS = SPORTS_ATTRIBUTE_LABELS;

/** A brand-new, deliberately EMPTY draft. Every field starts unset (or, for a
 *  boolean, `false`) so `isTrackingProfileComplete` starts out false and the
 *  caller's Save button starts disabled — nothing here is a silent default the
 *  admin didn't choose. */
export const EMPTY_TRACKING_PROFILE_DRAFT: SubcategoryTrackingProfile = {
  key: '',
  label: '',
  defaultMode: 'QUANTITY',
  allowedModes: [],
  supportedAttributes: [],
  requiredAttributes: [],
  defaultCountingUnit: 'each',
  supportsNumbers: false,
  supportsSizes: false,
  supportsColors: false,
  individualTrackingAllowed: false,
};

/**
 * True only when the draft is a complete, internally-consistent profile — by
 * EXACTLY the rules the server applies, because both sides read the same two
 * shared definitions: `trackingProfileSchema` (the shape: every field present
 * and in-vocabulary, `allowedModes` non-empty, key/label within their bounds)
 * and `trackingProfileConsistencyError` (every cross-field rule: see core
 * `trackingProfileConsistencyProblems`). The hand-written field list this replaced silently skipped
 * `defaultCountingUnit`, the four booleans and both length caps, so a draft the
 * dialog called complete could still be refused by the server action's zod.
 *
 * The caller (CategoryDialog) keeps Save disabled until this is true; the
 * server re-validates regardless — this is a usability gate, never the
 * enforcement.
 */
export function isTrackingProfileComplete(p: SubcategoryTrackingProfile): boolean {
  // Key and label are trimmed here for the same reason the key input trims on
  // change: whitespace is not a value the admin meant to type.
  const parsed = trackingProfileSchema.safeParse({
    ...p,
    key: p.key.trim(),
    label: p.label.trim(),
  });
  return parsed.success && trackingProfileConsistencyError(parsed.data) === null;
}

/** One choice in a chip list (allowed modes, attributes): the shared Checkbox
 *  with its words inside one bordered control, so the whole chip toggles. */
const CHOICE =
  'border-border hover:bg-muted rounded-md border px-2 py-1 text-[12.5px] leading-5';

export interface TrackingProfileEditorProps {
  value: SubcategoryTrackingProfile;
  onChange: (next: SubcategoryTrackingProfile) => void;
}

/**
 * The full CUSTOM Sports subcategory profile form (Task 12). Every field of
 * `SubcategoryTrackingProfile` is a control here — there is no
 * `if (subcategory === 'shoes')` branch anywhere, and nothing is inferred or
 * defaulted on the admin's behalf. `isTrackingProfileComplete` above is what
 * actually gates the parent's Save button; this component only renders and
 * edits the draft.
 */
export function TrackingProfileEditor({ value, onChange }: TrackingProfileEditorProps) {
  function set<K extends keyof SubcategoryTrackingProfile>(
    key: K,
    v: SubcategoryTrackingProfile[K],
  ) {
    onChange({ ...value, [key]: v });
  }

  function toggleMode(mode: TrackingMode) {
    const next = value.allowedModes.includes(mode)
      ? value.allowedModes.filter((m) => m !== mode)
      : [...value.allowedModes, mode];
    onChange({ ...value, allowedModes: next });
  }

  function toggleAttribute(listKey: 'supportedAttributes' | 'requiredAttributes', attr: SportsAttribute) {
    const list = value[listKey];
    const removing = list.includes(attr);
    const next = removing ? list.filter((a) => a !== attr) : [...list, attr];
    // An attribute that stops being supported stops being required too. Its
    // Required chip is disabled once it is unsupported, so leaving it ticked
    // there left a refusal on screen with no control that could clear it.
    if (listKey === 'supportedAttributes' && removing) {
      onChange({
        ...value,
        supportedAttributes: next,
        requiredAttributes: value.requiredAttributes.filter((a) => a !== attr),
      });
      return;
    }
    onChange({ ...value, [listKey]: next });
  }

  const defaultModeOptions = value.allowedModes.length > 0 ? value.allowedModes : TRACKING_MODES;

  // Every cross-field rule the server refuses a save for (core), each said
  // beside the control it is about. Only the two rules the editor had words for
  // used to show, so a profile requiring a number with Numbers off kept Save
  // disabled (or, before that, saved) with nothing on screen saying why.
  const problems = trackingProfileConsistencyProblems({
    ...value,
    key: value.key.trim(),
    label: value.label.trim(),
  });
  const problemsAt = (field: TrackingProfileProblemField) =>
    problems.filter((p) => p.field === field);

  return (
    <div
      className="border-border bg-sunk space-y-4 rounded-md border p-3"
      data-testid="tracking-profile-editor"
    >
      <p className="text-muted-foreground text-[12px] font-medium">
        Custom tracking profile — every field below is required.
      </p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="profile-key">Key</Label>
          <Input
            id="profile-key"
            placeholder="e.g. warmup_gear"
            value={value.key}
            onChange={(e) => set('key', e.target.value.trim().toLowerCase().replace(/\s+/g, '_'))}
            aria-invalid={problemsAt('key').length > 0 || undefined}
          />
          <ProblemLines problems={problemsAt('key')} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="profile-label">Label</Label>
          <Input
            id="profile-label"
            placeholder="Warm-up gear"
            value={value.label}
            onChange={(e) => set('label', e.target.value)}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Label>Allowed tracking modes</Label>
        <div className="flex flex-wrap gap-2">
          {TRACKING_MODES.map((m) => (
            <Checkbox
              key={m}
              checked={value.allowedModes.includes(m)}
              onCheckedChange={() => toggleMode(m)}
              className={CHOICE}
            >
              {TRACKING_MODE_LABELS[m]}
            </Checkbox>
          ))}
        </div>
        {value.allowedModes.length === 0 && (
          <p className="text-xs text-destructive">Pick at least one allowed mode.</p>
        )}
        <ProblemLines problems={problemsAt('allowedModes')} />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="profile-default-mode">Default tracking mode</Label>
        <Select value={value.defaultMode} onValueChange={(v) => set('defaultMode', v as TrackingMode)}>
          <SelectTrigger id="profile-default-mode">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {defaultModeOptions.map((m) => (
              <SelectItem key={m} value={m}>
                {TRACKING_MODE_LABELS[m]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {/* An empty list is said once, under the modes above. */}
        {value.allowedModes.length > 0 && <ProblemLines problems={problemsAt('defaultMode')} />}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label>Supported attributes</Label>
          <div className="flex flex-wrap gap-2">
            {SPORTS_ATTRIBUTES.map((a) => (
              <Checkbox
                key={a}
                checked={value.supportedAttributes.includes(a)}
                onCheckedChange={() => toggleAttribute('supportedAttributes', a)}
                className={CHOICE}
              >
                {ATTRIBUTE_LABELS[a]}
              </Checkbox>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>Required attributes</Label>
          <div className="flex flex-wrap gap-2">
            {SPORTS_ATTRIBUTES.map((a) => {
              const supported = value.supportedAttributes.includes(a);
              return (
                <Checkbox
                  key={a}
                  disabled={!supported}
                  data-disabled={!supported}
                  checked={value.requiredAttributes.includes(a)}
                  onCheckedChange={() => toggleAttribute('requiredAttributes', a)}
                  className={cn(CHOICE, 'disabled:opacity-40')}
                >
                  {ATTRIBUTE_LABELS[a]}
                </Checkbox>
              );
            })}
          </div>
          <p className="text-muted-foreground text-[11px]">
            Only attributes checked as supported can be required.
          </p>
        </div>
      </div>
      <ProblemLines problems={problemsAt('attributes')} />

      <div className="space-y-1.5">
        <Label htmlFor="profile-counting-unit">Default counting unit</Label>
        <Select
          value={value.defaultCountingUnit}
          onValueChange={(v) => set('defaultCountingUnit', v as CountingUnit)}
        >
          <SelectTrigger id="profile-counting-unit">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {COUNTING_UNITS.map((u) => (
              <SelectItem key={u} value={u}>
                {u}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {(
          [
            ['supportsNumbers', 'Numbers'],
            ['supportsSizes', 'Sizes'],
            ['supportsColors', 'Colors'],
            ['individualTrackingAllowed', 'Can be individually tagged'],
          ] as const
        ).map(([key, label]) => (
          <Checkbox
            key={key}
            checked={value[key]}
            onCheckedChange={(next) => set(key, next)}
            className="border-border hover:bg-muted items-start rounded-md border p-2 text-[12.5px] leading-5"
          >
            {label}
          </Checkbox>
        ))}
      </div>
      <ProblemLines problems={problemsAt('flags')} />
    </div>
  );
}

/** The editor's own refusals, in the destructive text the other inline
 *  messages here use. Nothing at all when there are none, so a consistent
 *  profile's layout is unchanged. */
function ProblemLines({ problems }: { problems: Array<{ message: string }> }) {
  if (problems.length === 0) return null;
  return (
    <>
      {problems.map((p) => (
        <p key={p.message} className="text-destructive text-xs">
          {p.message}
        </p>
      ))}
    </>
  );
}
