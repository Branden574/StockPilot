'use client';

import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { isControlFlow } from '@/lib/control-flow';
import { requestFailedMessage } from '@/lib/request-failure';
import { Label } from '@/components/ui/label';
import { updateProfileNameAction } from '@/server/actions/profile';

export function ProfileNameEditor({ current }: { current: string }) {
  const router = useRouter();
  const [name, setName] = React.useState(current);
  const [busy, setBusy] = React.useState(false);

  // Server-driven prop sync: after router.refresh() the parent server
  // component re-renders with the new `current` value (e.g. trimmed
  // version of what we sent). Without this, a whitespace-only edit
  // landed local state out of sync with `current` and disabled Save
  // incorrectly on subsequent edits. Skip the resync while a save is
  // in flight so the user's typed value isn't clobbered mid-keystroke.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on open/close
    if (!busy) setName(current);
  }, [current, busy]);

  const dirty = name.trim() !== current.trim();

  async function save() {
    if (!dirty) return;
    setBusy(true);
    const trimmed = name.trim();
    let r: Awaited<ReturnType<typeof updateProfileNameAction>>;
    try {
      r = await updateProfileNameAction({
        fullName: trimmed.length === 0 ? null : trimmed,
      });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back. The name is set to what was typed, so saving it
      // again changes nothing more.
      toast.error(requestFailedMessage(e, 'save the name'));
      return;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      toast.error(r.error.message);
      return;
    }
    toast.success('Profile name updated.');
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="profile-name">Full name</Label>
        <Input
          id="profile-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          placeholder="Your name"
        />
      </div>
      <div className="flex justify-end">
        <Button onClick={save} disabled={!dirty || busy} variant="gradient">
          {busy ? <Loader2 aria-hidden className="animate-spin" /> : null}
          Save name
        </Button>
      </div>
    </div>
  );
}
