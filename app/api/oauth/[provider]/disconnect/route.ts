import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { fail } from '@/lib/http';
import { disconnectOAuth, isOAuthProvider } from '@/lib/oauth';
export const runtime = 'nodejs'; export const dynamic = 'force-dynamic';

/** POST /api/oauth/:provider/disconnect — revoke at the provider where supported, delete the sealed grant. */
export async function POST(_req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (!isOAuthProvider(provider)) return fail(404, `Unknown OAuth provider "${provider}".`);
  if (provider === 'youtube') return fail(400, 'YouTube shares the Google grant. Disconnect Google to revoke youtube.upload (that also removes Search Console/GA4 access).');
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const { revoked } = await disconnectOAuth(provider, actor);
  return NextResponse.json({ ok: true, revoked });
}
