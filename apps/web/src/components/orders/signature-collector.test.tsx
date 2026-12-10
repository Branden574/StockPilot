import { act, fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OrderSignSummary } from '@/app/orders/sign/[token]/page';

/**
 * B98: the public sign page promised things that did not happen for a
 * requester who had left the organization. "Someone else is receiving" said
 * the requester would be notified, and after a completed hand-over the page
 * said "A digital receipt is on its way to <address>" whatever the route did.
 * Each now appears only when it is true: the page says whether the requester
 * is notified, and the route says whether the signer's address got the
 * receipt.
 */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/ui/signature-pad', async () => {
  const React = await import('react');
  return {
    SignaturePad: React.forwardRef(function Pad(
      { onChange }: { onChange?: (empty: boolean) => void },
      ref: React.Ref<unknown>,
    ) {
      React.useImperativeHandle(ref, () => ({
        isEmpty: () => false,
        toDataURL: () => 'data:image/png;base64,AAAA',
        clear: () => {},
      }));
      React.useEffect(() => onChange?.(false), [onChange]);
      return <div data-testid="pad" />;
    }),
  };
});

import { SignatureCollector } from './signature-collector';

const SUMMARY: OrderSignSummary = {
  id: 'ord-1',
  status: 'staged_for_pickup',
  requesterName: 'Sample Requester',
  requesterEmail: 'requester@example.com',
  requesterNotified: true,
  fulfillmentType: 'pickup',
  warehouseName: 'Warehouse A',
  charterName: null,
  lines: [{ itemName: 'Sample item', quantityPicked: 1, quantityRequested: 1 }],
};

function answer(data: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ json: async () => ({ ok: true, data: { id: 'ord-1', ...data } }) })),
  );
}

async function sign() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & complete' }));
  });
}

beforeEach(() => {
  vi.useRealTimers();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SignatureCollector: someone else is receiving', () => {
  it('says the requester will be notified when they will be', () => {
    render(<SignatureCollector token="t" summary={SUMMARY} />);
    expect(screen.getByText(/they.ll be notified/)).toBeInTheDocument();
  });

  it('says nothing about a notice when the requester is sent none', () => {
    render(<SignatureCollector token="t" summary={{ ...SUMMARY, requesterNotified: false }} />);
    expect(screen.getByText(/What you take is recorded on their order/)).toBeInTheDocument();
    expect(screen.queryByText(/notified/)).toBeNull();
  });
});

describe('SignatureCollector: the thank-you panel', () => {
  it('promises the receipt when the route sent one to the signer', async () => {
    answer({ status: 'completed', signerReceipt: true });
    render(<SignatureCollector token="t" summary={SUMMARY} />);
    await sign();
    expect(screen.getByText('Thank you')).toBeInTheDocument();
    expect(screen.getByText(/A digital receipt is on its way to/)).toBeInTheDocument();
  });

  it('promises no receipt when the route sent none', async () => {
    answer({ status: 'completed', signerReceipt: false });
    render(<SignatureCollector token="t" summary={SUMMARY} />);
    await sign();
    expect(screen.getByText('Thank you')).toBeInTheDocument();
    expect(screen.getByText(/The order is marked completed\./)).toBeInTheDocument();
    expect(screen.queryByText(/receipt/)).toBeNull();
  });
});
