import { NextResponse } from 'next/server';
import { featureStatus } from '@/lib/env';
import { appCredsMissing } from '@/lib/appcreds';
import { sanitize } from '@/lib/publicStatus';
import { aiHealth } from '@/lib/aiprovider';
export const dynamic = 'force-dynamic';
// Reports which features are available. Only booleans are meaningful; configuration details are stripped.
// When AI is configured we also report (cached, 5 min) which model actually answered, so "configured" can be
// distinguished from "reachable" without the caller spending credits.
export async function GET() {
  const status = featureStatus();
  // Owner-managed OAuth apps (saved in-app, not env) must read as configured everywhere
  // the client asks, not just on the Integrations API. Booleans only; never the values.
  const [gMiss, mMiss, vMiss] = await Promise.all([
    appCredsMissing(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET']),
    appCredsMissing(['META_APP_ID', 'META_APP_SECRET', 'SESSION_SECRET']),
    appCredsMissing(['VERCEL_CLIENT_ID', 'VERCEL_CLIENT_SECRET', 'VERCEL_INTEGRATION_SLUG', 'SESSION_SECRET']),
  ]);
  status.google = { ...status.google, ok: gMiss.length === 0, missing: gMiss };
  status.meta = { ...status.meta, ok: mMiss.length === 0, missing: mMiss };
  status.vercel = { ...status.vercel, ok: vMiss.length === 0 || status.vercel.ok, missing: vMiss };
  if (status.ai.ok) {
    const health = await aiHealth();
    status.ai.answering = health.answering;
    status.ai.answeringAt = health.answeringAt;
  }
  return NextResponse.json(sanitize(status));
}
