import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { fail, readJson } from '@/lib/http';
import { TESTABLE, verifyIntegration } from '@/lib/integrations';
import { withActorCreds } from '@/lib/byo';
export const runtime = 'nodejs';
export const maxDuration = 30;

/**
 * POST /api/integrations/test { provider }
 *
 * Performs one real provider call and reports what actually happened:
 *   { ok, provider, account, detail, ms, missing?, notConnected?, upstreamStatus? }
 *
 * A rejected credential is a test outcome, not a server error: the body says
 * exactly what to fix (and `missing` lists env names when keys are absent),
 * so the Integrations row can render the fix instead of a generic failure.
 */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); const provider = typeof b?.provider === 'string' ? b.provider.trim() : '';
  if (!TESTABLE.includes(provider)) return fail(400, 'Unknown integration. Pass one of the providers listed on the Integrations page.');
  const r = await withActorCreds(actor, () => verifyIntegration(provider, { actor }));
  if (!r) return fail(400, 'That provider has no live health check yet.');
  return NextResponse.json(r);
}
