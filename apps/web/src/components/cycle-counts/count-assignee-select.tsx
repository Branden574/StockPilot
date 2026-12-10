'use client';

import * as React from 'react';

import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

/** The Select's value for "nobody". */
export const COUNT_UNASSIGNED = '__unassigned';

export interface CountMember {
  id: string;
  name: string;
  email: string;
}

/**
 * "Assign to (optional)" for a count being started: the members who may be
 * given a count, or Unassigned. Shared by the Selected items and Filter
 * inventory scopes (F14-5 extracted it from selection-confirm.tsx unchanged).
 */
export function CountAssigneeField({
  value,
  onValueChange,
  members,
  showHelp = true,
}: {
  value: string;
  onValueChange: (value: string) => void;
  members: CountMember[];
  showHelp?: boolean;
}) {
  const id = React.useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>
        Assign to
        <span className="text-muted-foreground ml-1 font-normal">(optional)</span>
      </Label>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger id={id} className="sm:max-w-[320px]">
          <SelectValue placeholder="Unassigned" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={COUNT_UNASSIGNED}>Unassigned</SelectItem>
          {members.map((m) => (
            <SelectItem key={m.id} value={m.id}>
              {m.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {showHelp && (
        <p className="text-muted-foreground text-[12px]">
          The assignee is notified to start the count, unless they turned off cycle count notifications.
        </p>
      )}
    </div>
  );
}
