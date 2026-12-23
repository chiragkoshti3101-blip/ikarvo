import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { requireActor } from '@/lib/auth';
import { appUrl } from '@/lib/env';
import { notConfigured } from '@/lib/http';
import { appCred, appCredsMissing } from '@/lib/appcreds';
export const dynamic = 'force-dynamic';
export async function GET(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const keys = ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'SESSION_SECRET'];
  const miss = await appCredsMissing(keys); if (miss.length) return notConfigured('GitHub', miss);
  const id = await appCred('GITHUB_CLIENT_ID');
  const state = randomBytes(16).toString('hex');
  const u = new URL('https://github.com/login/oauth/authorize');
  u.searchParams.set('client_id', id); u.searchParams.set('scope', 'repo'); u.searchParams.set('state', state);
  u.searchParams.set('redirect_uri', `${appUrl(new URL(req.url).origin)}/api/github/callback`);
  const res = NextResponse.redirect(u);
  res.cookies.set('kx_gh_state', state, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 600, secure: process.env.NODE_ENV === 'production' });
  return res;
}
