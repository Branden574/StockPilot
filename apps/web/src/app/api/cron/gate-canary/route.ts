import { NextResponse } from 'next/server';

import { env } from '@/lib/env';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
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

/** How long to wait after asking for a reload before looking again. */
const HEAL_WAIT_MS = 3_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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
 * Asks the database for one configuration reload, through the service client.
 * Never throws; answers the SQLSTATE or 'ok'.
 */
async function requestReload(): Promise<string> {
  try {
    const { error } = await createAdminClient().rpc('request_api_config_reload');
    return error ? String(error.code ?? 'error') : 'ok';
  } catch {
    return 'error';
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
 * - A 2xx answer with no header: the job asks for
 *   ONE configuration reload (public.request_api_config_reload(), service role
 *   only), waits three seconds and looks again, then reports "healed" (the
 *   header is back, a warning) or "still off" (an error). There is no
 *   scheduled reload: a reload runs only here, and only when the gate is off.
 * - Any other answer below 500 with no header (the probe itself was not
 *   answered, for example 401, 403, 404 or 406): reported as a warning that
 *   names the status, no reload; the route answers 503 with state `refused`.
 * - A stage below the expected one, `off`, a flag (catalog, blind, error) or
 *   a value not known: reported as an error.
 * - No answer or a 5xx: reported as a warning, no reload (nothing is known).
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
  let state = classifyGateHeader(first.header, first.status);
  let outcome: 'ok' | 'alarm' | 'unreachable' | 'refused' | 'healed' | 'still_off' = 'ok';
  let reload: string | null = null;
  let last = first;

  if (state.kind === 'absent') {
    reload = await requestReload();
    await pause(HEAL_WAIT_MS);
    last = await probeGate();
    const second = classifyGateHeader(last.header, last.status);
    if (second.kind === 'ok') {
      outcome = 'healed';
      void reportError(new Error('Security gate canary: healed'), {
        tag: TAG,
        level: 'warning',
        extra: { reload, header: last.header, min: MIN_GATE_STAGE },
      });
    } else {
      outcome = 'still_off';
      void reportError(new Error('Security gate canary: still off'), {
        tag: TAG,
        level: 'error',
        extra: { reload, first: describe(state), second: describe(second), min: MIN_GATE_STAGE },
      });
    }
    state = second;
  } else if (state.kind === 'refused') {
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
    { status: outcome, state: state.kind, header: last.header, min: MIN_GATE_STAGE, reload },
    { status: outcome === 'ok' || outcome === 'healed' ? 200 : 503 },
  );
}
