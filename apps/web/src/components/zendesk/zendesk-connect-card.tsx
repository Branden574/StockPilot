'use client';

import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { DestructiveConfirm } from '@/components/ui/destructive-confirm';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { connectZendeskAction, disconnectZendeskAction } from '@/server/actions/zendesk';

interface Props {
  status: string | null;
  subdomain: string | null;
}

/**
 * Zendesk connect card: paste a subdomain + agent email + API token to connect.
 * The token buys read/write access to the helpdesk, so it goes straight to the
 * server action → Vault and is NEVER rendered back; the card only shows the
 * connected subdomain once active. Disconnect destroys the Vault secret.
 */
export function ZendeskConnectCard({ status, subdomain }: Props) {
  const connected = status === 'active';

  const [connecting, startConnect] = React.useTransition();
  const [disconnecting, startDisconnect] = React.useTransition();
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [disconnectError, setDisconnectError] = React.useState<string | null>(null);
  const [subdomainInput, setSubdomainInput] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [apiToken, setApiToken] = React.useState('');

  function handleConnect(e: React.FormEvent) {
    e.preventDefault();
    startConnect(async () => {
      const res = await connectZendeskAction({
        subdomain: subdomainInput,
        email,
        apiToken,
      });
      if (res.ok) {
        toast.success('Zendesk connected.');
        // Never keep the pasted token in client state past a successful save.
        setSubdomainInput('');
        setEmail('');
        setApiToken('');
      } else {
        toast.error(res.error.message);
      }
    });
  }

  function handleDisconnect() {
    setDisconnectError(null);
    startDisconnect(async () => {
      const res = await disconnectZendeskAction();
      if (res.ok) {
        setConfirmOpen(false);
        toast.success('Zendesk disconnected.');
      } else {
        // Shown inside the open dialog: a toast would sit behind it.
        setDisconnectError(res.error.message);
      }
    });
  }

  function askDisconnect() {
    setDisconnectError(null);
    setConfirmOpen(true);
  }

  if (connected) {
    return (
      <div className="border-border bg-sunk rounded-lg border p-4">
        <p className="text-foreground text-[13.5px] font-medium">
          Connected{subdomain ? ` to ${subdomain}.zendesk.com` : ''}
        </p>
        <Button
          type="button"
          variant="outline"
          className="mt-3"
          disabled={disconnecting}
          onClick={askDisconnect}
        >
          {disconnecting ? 'Disconnecting…' : 'Disconnect'}
        </Button>
        <DestructiveConfirm
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Disconnect Zendesk?"
          description="Zendesk stays disconnected until you connect it again."
          confirmLabel="Disconnect"
          cancelLabel="Keep connected"
          pending={disconnecting}
          error={disconnectError}
          onConfirm={handleDisconnect}
        />
      </div>
    );
  }

  return (
    <form
      onSubmit={handleConnect}
      className="border-border bg-sunk grid gap-3 rounded-lg border p-4 sm:grid-cols-2"
    >
      <div className="space-y-1.5">
        <Label htmlFor="zd-subdomain">Zendesk subdomain</Label>
        <Input
          id="zd-subdomain"
          name="subdomain"
          value={subdomainInput}
          onChange={(e) => setSubdomainInput(e.target.value)}
          placeholder="acme (from acme.zendesk.com)"
          autoComplete="off"
          required
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="zd-email">Agent email</Label>
        <Input
          id="zd-email"
          name="email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@company.com"
          autoComplete="off"
          required
        />
      </div>
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor="zd-token">API token</Label>
        <Input
          id="zd-token"
          name="apiToken"
          type="password"
          value={apiToken}
          onChange={(e) => setApiToken(e.target.value)}
          placeholder="Zendesk API token"
          autoComplete="off"
          required
        />
      </div>
      <Button
        type="submit"
        variant="gradient"
        className="justify-self-start sm:col-span-2"
        disabled={connecting || subdomainInput.trim().length === 0 || apiToken.trim().length === 0}
      >
        {connecting ? 'Connecting…' : 'Connect Zendesk'}
      </Button>
    </form>
  );
}
