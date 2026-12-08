'use client';

import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { isControlFlow } from '@/lib/control-flow';
import { requestUnconfirmedReloadMessage } from '@/lib/request-failure';
import { setOrgMfaPolicyAction } from '@/server/actions/mfa';

type Policy = 'optional' | 'admins_required' | 'all_required';

const OPTIONS: Array<{
  value: Policy;
  label: string;
  description: string;
}> = [
  {
    value: 'optional',
    label: 'Optional',
    description: 'Members may enroll an authenticator if they want.',
  },
  {
    value: 'admins_required',
    label: 'Required for admins',
    description: 'Owners and Super Admins must have MFA enrolled.',
  },
  {
    value: 'all_required',
    label: 'Required for everyone',
    description: 'Every member is forced to enroll on next sign-in.',
  },
];

export function MfaPolicyEditor({ current }: { current: Policy }) {
  const router = useRouter();
  const [policy, setPolicy] = React.useState<Policy>(current);
  const [pending, setPending] = React.useState(false);
  // A Save that got no answer (B40): the policy may have been saved. The
  // sentence stays in the editor, not in a toast that times out, until the
  // server answers a later save or the page is read again, so that Discard
  // never leaves the earlier policy on screen with nothing beside it.
  const [unconfirmed, setUnconfirmed] = React.useState<string | null>(null);
  const dirty = policy !== current;

  async function save() {
    setPending(true);
    let res: Awaited<ReturnType<typeof setOrgMfaPolicyAction>>;
    try {
      res = await setOrgMfaPolicyAction({ policy });
    } catch (e) {
      // The redirect to sign-in is already under way: say nothing.
      if (isControlFlow(e)) return;
      // No answer came back, so the policy may have been saved. The choice
      // stays as chosen and unsaved (Save and Discard stay): it is neither
      // called saved nor put back as if the old policy were known to hold.
      setUnconfirmed(requestUnconfirmedReloadMessage(e, 'the MFA policy was saved', 'the policy'));
      return;
    } finally {
      setPending(false);
    }
    if (!res.ok) {
      // A refusal of this try says nothing about an earlier try that got no
      // answer, so the sentence stays.
      toast.error(res.error.message);
      return;
    }
    // The save was answered and the page is read again below.
    setUnconfirmed(null);
    toast.success('MFA policy updated.');
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <RadioGroup
        variant="card"
        aria-label="Organization MFA policy"
        value={policy}
        onValueChange={(v) => setPolicy(v as Policy)}
      >
        {OPTIONS.map((o) => (
          <RadioGroupItem
            key={o.value}
            value={o.value}
            label={o.label}
            description={o.description}
          />
        ))}
      </RadioGroup>
      <div role="alert">
        {unconfirmed ? <p className="text-destructive text-[13px]">{unconfirmed}</p> : null}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {dirty && (
          <Button
            type="button"
            variant="outline"
            onClick={() => setPolicy(current)}
            disabled={pending}
          >
            Discard
          </Button>
        )}
        <Button type="button" variant="gradient" onClick={save} disabled={!dirty || pending}>
          {pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
          Save policy
        </Button>
      </div>
    </div>
  );
}
