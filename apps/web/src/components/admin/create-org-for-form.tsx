'use client';

import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { isControlFlow } from '@/lib/control-flow';
import { isActionOutOfDate, requestUnconfirmedMessage } from '@/lib/request-failure';
import { createOrgForCustomerAction } from '@/server/actions/platform-admin';

/**
 * What the form says when its request got no answer (B40; the owner's
 * sentence for this one place, 2026-12-07). The organization may have been
 * created and its invite sent, and a second press may create a second one.
 */
export const ORGANIZATION_UNCONFIRMED_COPY =
  "We couldn't confirm that the organization was created. Check the list of organizations before trying again.";

const TIMEZONES = [
  'America/Los_Angeles',
  'America/Denver',
  'America/Chicago',
  'America/New_York',
  'America/Phoenix',
  'Pacific/Honolulu',
  'America/Anchorage',
  'UTC',
];

export function CreateOrgForForm() {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [form, setForm] = React.useState({
    email: '',
    name: '',
    slug: '',
    timezone: 'America/Los_Angeles',
    industry: '',
    size: '',
  });

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    startTransition(async () => {
      let res: Awaited<ReturnType<typeof createOrgForCustomerAction>>;
      try {
        res = await createOrgForCustomerAction({
          email: form.email,
          name: form.name,
          slug: form.slug || undefined,
          timezone: form.timezone,
          industry: form.industry || null,
          size: form.size || null,
        });
      } catch (e) {
        // The redirect to sign-in is already under way: say nothing.
        if (isControlFlow(e)) return;
        // No answer came back. The form keeps what was typed and stays on
        // this page. A page older than the server sent nothing at all.
        toast.error(
          isActionOutOfDate(e)
            ? requestUnconfirmedMessage(
                e,
                'the organization was created',
                'the list of organizations',
              )
            : ORGANIZATION_UNCONFIRMED_COPY,
        );
        return;
      }
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      toast.success(`Created "${form.name}". Magic-link invite sent to ${form.email}.`);
      router.push('/dashboard/admin');
    });
  };

  return (
    <form className="space-y-4" onSubmit={onSubmit}>
      <div className="space-y-1.5">
        <Label htmlFor="email">Customer email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="off"
          placeholder="founder@acmecharter.org"
          value={form.email}
          onChange={(e) => setForm((s) => ({ ...s, email: e.target.value }))}
        />
        <p className="text-muted-foreground text-[12px]">
          Supabase will send them a magic-link invite to this address.
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="name">Organization name</Label>
        <Input
          id="name"
          name="name"
          required
          minLength={2}
          maxLength={120}
          placeholder="Acme Charter Schools"
          value={form.name}
          onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="slug">URL slug (optional)</Label>
        <Input
          id="slug"
          name="slug"
          pattern="[a-z0-9\-]+"
          minLength={2}
          maxLength={60}
          placeholder="acme-charter (auto from name if blank)"
          value={form.slug}
          onChange={(e) => setForm((s) => ({ ...s, slug: e.target.value }))}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="timezone">Timezone</Label>
          <select
            id="timezone"
            name="timezone"
            className="bg-card text-foreground focus-visible:ring-ring focus-visible:ring-offset-background border-line-strong h-8 w-full rounded-md border px-2.5 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 max-sm:h-11 max-sm:text-base"
            value={form.timezone}
            onChange={(e) => setForm((s) => ({ ...s, timezone: e.target.value }))}
          >
            {TIMEZONES.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="size">Size (optional)</Label>
          <Input
            id="size"
            name="size"
            maxLength={32}
            placeholder="1-10, 11-50, etc."
            value={form.size}
            onChange={(e) => setForm((s) => ({ ...s, size: e.target.value }))}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="industry">Industry (optional)</Label>
        <Input
          id="industry"
          name="industry"
          maxLength={64}
          placeholder="Education"
          value={form.industry}
          onChange={(e) => setForm((s) => ({ ...s, industry: e.target.value }))}
        />
      </div>

      <div className="flex justify-end pt-2">
        {/* Committing the work in front of you: the ink primary. */}
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              Provisioning…
            </>
          ) : (
            'Create org + send invite'
          )}
        </Button>
      </div>
    </form>
  );
}
