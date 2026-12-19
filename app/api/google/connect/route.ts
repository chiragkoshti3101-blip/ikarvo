import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { requireActor } from '@/lib/auth';
import { appUrl } from '@/lib/env';
import { notConfigured } from '@/lib/http';
import { appCred, appCredsMissing } from '@/lib/appcreds';
import { GOOGLE_SCOPES, YOUTUBE_SCOPE, googleKeys } from '@/lib/google';
export const dynamic = 'force-dynamic';
export async function GET(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const miss = await appCredsMissing(googleKeys);
  if (miss.length) return notConfigured('Google Search Console / GA4', miss);
  const clientId = await appCred('GOOGLE_CLIENT_ID');
  const state = randomBytes(16).toString('hex'); const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  Object.entries({ client_id: clientId ?? '', redirect_uri: `${appUrl(new URL(req.url).origin)}/api/google/callback`, response_type: 'code', scope: [...GOOGLE_SCOPES, ...(new URL(req.url).searchParams.get('youtube') === '1' ? [YOUTUBE_SCOPE] : [])].join(' '), access_type: 'offline', include_granted_scopes: 'true', prompt: 'consent', state }).forEach(([k, val]) => u.searchParams.set(k, val));
  const secure = process.env.NODE_ENV === 'production';
  const res = NextResponse.redirect(u, 302); res.cookies.set('kx_gg_back', new URL(req.url).searchParams.get('back') === 'integrations' ? 'integrations' : 'analytics', { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 600, secure }); res.cookies.set('kx_gg_state', state, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 600, secure }); return res;
}
