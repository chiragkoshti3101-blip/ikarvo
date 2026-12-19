import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { oauthStatus } from '@/lib/oauth';
export const runtime = 'nodejs'; export const dynamic = 'force-dynamic';

/** GET /api/oauth/status — per-provider configured/connected/account/scopes. Never returns a token. */
export async function GET(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  return NextResponse.json({ providers: await oauthStatus(actor, new URL(req.url).origin) });
}
