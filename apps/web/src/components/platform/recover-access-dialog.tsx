'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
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

/**
 * Confirm for "Recover account access": when a person can no longer pass the
 * code step, a platform administrator clears the account's authenticators so
 * the person can sign in with their password and set up again.
 *
 * It says exactly what the press does, in the order it does it, and that it
 * reaches every organization the account belongs to. The typed string is the
 * target's EMAIL, so the administrator has to look at whose account it is.
 * `email` must be non-empty for the gate to arm (the caller hides the item
 * for an account with no address), as in DisableAccountDialog.
 */
export function RecoverAccessDialog({
  open,
  onOpenChange,
  email,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  email: string;
  pending: boolean;
  onConfirm: (typedEmail: string) => void | Promise<void>;
}) {
  const [typed, setTyped] = React.useState('');
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!open) {
      // Reset on CLOSE so a cancelled press can't leak a half-typed
      // confirmation into the next account's dialog.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on close
      setTyped('');
    }
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  const canConfirm = email.length > 0 && typed === email && !pending;

  function handleOpenChange(next: boolean) {
    // While pending, swallow programmatic close attempts so an in-flight
    // recovery can't be orphaned by a half-closed dialog.
    if (pending && !next) return;
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent data-glass-role="recover-access">
        <DialogHeader data-glass="dialog-header">
          <DialogTitle>Recover account access?</DialogTitle>
          <DialogDescription>
            Use this when the person can no longer pass the code step. For {email}, across every
            organization, this will:
          </DialogDescription>
        </DialogHeader>

        <div data-glass="dialog-body" className="space-y-4">
          <ol className="text-muted-foreground list-decimal space-y-1 pl-5 text-[13px]">
            <li>Remove every authenticator app and passkey from the account.</li>
            <li>Delete the account&apos;s recovery codes.</li>
            <li>Sign the account out of every device.</li>
            <li>
              Email the person that an administrator cleared their authenticators, and that they
              sign in with their password and set up their authenticator again.
            </li>
            <li>Record it in the platform audit trail and in the account&apos;s audit log.</li>
          </ol>
          <p className="text-muted-foreground text-xs">
            The password is not changed and no data is deleted. This cannot be undone: the person
            must set up their authenticator again.
          </p>

          <p className="text-muted-foreground text-xs">
            The email goes to this address, so check with the person that it is theirs before
            pressing.
          </p>

          <div className="space-y-2">
            <Label htmlFor="recover-access-confirm">
              Type <span className="font-mono">{email}</span> to confirm
            </Label>
            <Input
              id="recover-access-confirm"
              ref={inputRef}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
            />
          </div>
        </div>

        <DialogFooter data-glass="dialog-footer">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={!canConfirm}
            onClick={() => {
              if (!canConfirm) return;
              void onConfirm(typed);
            }}
          >
            {pending ? 'Recovering...' : 'Recover access'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
