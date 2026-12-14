import { NextResponse } from 'next/server';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import {
  MIN_GATE_STAGE,
  classifyGateHeader,
  probeGate,
  type GateState,
} from '@/server/security/gate-canary';
import { secretsEqual } from '@/server/services/lib/system-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const TAG = 'cron.gate-canary';

/** The words of a state, for the report and the answer. */
function describe(state: GateState): string {
  switch (state.kind) {
    case 'ok':
      return 'ok';
    case 'absent':
      return 'header absent';
    case 'below':
      return `stage below the expected ${MIN_GATE_STAGE} (${state.stage})`;
    case 'flagged':
      return `${state.stage};${state.flag}`;
    case 'refused':
      return `probe answered ${state.status} with no header`;
    case 'unknown':
      return 'header value not recognised';
    case 'unreachable':
      return `data API did not answer (${state.detail})`;
  }
}

/**
 * THE SECURITY GATE CANARY, every five minutes (vercel.json). Sends the
 * signed-out request /api/health sends and reads the X-SP-Gate response
 * header of the Data API's pre-request function (server/security/gate-canary.ts
 * says what the header can say and holds MIN_GATE_STAGE, the stage this code
 * expects the database to be at or later).
 *
 * - The expected word or a later one: nothing is reported.
 * - A 2xx answer with no header: reported as an error.
 * - Any other answer below 500 with no header (the probe itself was not
 *   answered, for example 401, 403, 404 or 406): reported as a warning that
 *   names the status; the route answers 503 with state `refused`.
 * - A stage below the expected one, `off`, a flag (catalog, blind, error) or
 *   a value not known: reported as an error.
 * - No answer or a 5xx: reported as a warning (nothing is known).
 *
 * Reports go through reportError (the console line always, ERROR_WEBHOOK_URL
 * when set). The answer holds no key and no secret.
 *
 * Schedule: every 5 minutes (vercel.json).
 * Auth: Bearer ${CRON_SECRET}, fail-closed.
 */
export async function GET(req: Request) {
  // Fail-closed when CRON_SECRET is unset/empty.
  if (!env.CRON_SECRET) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const auth = req.headers.get('authorization') ?? '';
  if (!secretsEqual(auth, `Bearer ${env.CRON_SECRET}`)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const first = await probeGate();
  const state = classifyGateHeader(first.header, first.status);
  let outcome: 'ok' | 'alarm' | 'unreachable' | 'refused' = 'ok';

  if (state.kind === 'refused') {
    outcome = 'refused';
    void reportError(new Error(`Security gate canary: ${describe(state)}`), {
      tag: TAG,
      level: 'warning',
      extra: { status: state.status, min: MIN_GATE_STAGE },
    });
  } else if (state.kind === 'unreachable') {
    outcome = 'unreachable';
    void reportError(new Error(`Security gate canary: ${describe(state)}`), {
      tag: TAG,
      level: 'warning',
      extra: { min: MIN_GATE_STAGE },
    });
  } else if (state.kind !== 'ok') {
    outcome = 'alarm';
    void reportError(new Error(`Security gate canary: ${describe(state)}`), {
      tag: TAG,
      level: 'error',
      extra: { header: first.header, min: MIN_GATE_STAGE },
    });
  }

  return NextResponse.json(
    { status: outcome, state: state.kind, header: first.header, min: MIN_GATE_STAGE },
    { status: outcome === 'ok' ? 200 : 503 },
  );
}
