import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { appUrl } from '@/lib/env';
import { fail, notConfigured } from '@/lib/http';
import { OAUTH, authorizeUrl, isOAuthProvider, oauthConnectUrl, oauthMissing, stateCookie } from '@/lib/oauth';
export const runtime = 'nodejs'; export const dynamic = 'force-dynamic';

/** GET /api/oauth/:provider/connect — one-click OAuth start (state + PKCE for X). */
export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (!isOAuthProvider(provider)) return fail(404, `Unknown OAuth provider "${provider}".`);
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  if (provider === 'youtube') return NextResponse.redirect(`${appUrl(new URL(req.url).origin)}${oauthConnectUrl('youtube')}`);
  const missing = await oauthMissing(provider);
  if (missing.length) return notConfigured(`${OAUTH[provider].label} OAuth`, missing);
  const { url, pending } = await authorizeUrl(provider, actor, new URL(req.url).origin);
  const res = NextResponse.redirect(url);
  res.cookies.set(stateCookie(provider), pending, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 600, secure: process.env.NODE_ENV === 'production' });
  return res;
}
