'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';

const JSON_HEADERS = { 'content-type': 'application/json' } as const;

type State = 'idle' | 'sending' | 'sent' | 'busy' | 'failed';

/**
 * "Email me a new link" (docket S24), on the page that says a return link is
 * not active. The page's own link code goes in the BODY of one POST; the
 * answer is the same for every code, so the words after it say only that a
 * new link was sent if the link belongs to a return request.
 */
export function NewLinkForm({ token }: { token: string }) {
  const [state, setState] = React.useState<State>('idle');

  const ask = React.useCallback(async () => {
    setState('sending');
    try {
      const res = await fetch('/api/v1/public/returns/new-link', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ token }),
        cache: 'no-store',
      });
      setState(res.ok ? 'sent' : res.status === 429 ? 'busy' : 'failed');
    } catch {
      setState('failed');
    }
  }, [token]);

  if (state === 'sent') {
    return (
      <p role="status" className="text-muted-foreground text-[13.5px] leading-[20.25px]">
        If this link belongs to a return request, we sent a new link to the email address on the order.
        It can take a few minutes to arrive.
      </p>
    );
  }
  return (
    <div className="flex flex-col items-center gap-2">
      <Button type="button" onClick={ask} disabled={state === 'sending'}>
        {state === 'sending' ? 'Sending...' : 'Email me a new link'}
      </Button>
      {state === 'busy' ? (
        <p role="alert" className="text-muted-foreground text-[13px]">
          Too many requests. Wait a while and try again.
        </p>
      ) : null}
      {state === 'failed' ? (
        <p role="alert" className="text-muted-foreground text-[13px]">
          That did not go through. Try again.
        </p>
      ) : null}
    </div>
  );
}
