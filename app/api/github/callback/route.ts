import { saveConn } from '@/lib/conn';
import { NextResponse, type NextRequest } from 'next/server';
import { requireActor } from '@/lib/auth';
import { appUrl, envValue } from '@/lib/env';
import { appCred } from '@/lib/appcreds';
import { seal, cookieOpts } from '@/lib/seal';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/github/callback — verify state, exchange the code server-side, fetch the
 * GitHub profile (login, id, avatar), then seal and store the token for the signed-in
 * app user. The token never reaches client code: it lives in an httpOnly cookie and in
 * the RLS-protected `user_connections` table.
 */
export async function GET(req: NextRequest) {
  const base = appUrl(req.nextUrl.origin);
  const back = (q: string) => NextResponse.redirect(`${base}/app?view=integrations&${q}`);
  const withCleanState = (q: string) => { const r = back(q); r.cookies.delete('kx_gh_state'); return r; };
  const err = req.nextUrl.searchParams.get('error');
  if (err) return withCleanState(`error=github_${encodeURIComponent(err)}`); // access_denied, redirect_uri_mismatch
  const code = req.nextUrl.searchParams.get('code'); const state = req.nextUrl.searchParams.get('state');
  if (!code || !state || state !== req.cookies.get('kx_gh_state')?.value) return withCleanState('error=github_state');
  const actor = await requireActor(); if (actor instanceof NextResponse) return withCleanState('error=github_signin');
  const [client_id, client_secret] = await Promise.all([appCred('GITHUB_CLIENT_ID'), appCred('GITHUB_CLIENT_SECRET')]);
  if (!client_id || !client_secret) return withCleanState('error=github_not_configured');
  const redirect = envValue('GITHUB_CALLBACK_URL') || `${base}/api/github/callback`;
  const tok = await fetch('https://github.com/login/oauth/access_token', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ client_id, client_secret, code, redirect_uri: redirect }) }).then(r => r.json()).catch(() => null);
  if (!tok?.access_token) return withCleanState(`error=github_token${tok?.error ? `_${encodeURIComponent(tok.error)}` : ''}`);
  const meRes = await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'ikarvo' }, cache: 'no-store' }).catch(() => null);
  const me = await meRes?.json().catch(() => null) as { login?: string; id?: number; avatar_url?: string } | null;
  if (!meRes?.ok || !me?.login) return withCleanState('error=github_user');
  const sealed = seal({ token: tok.access_token, login: me.login, id: me.id, avatarUrl: me.avatar_url ?? null });
  const res = withCleanState('connected=github');
  res.cookies.set('kx_gh', sealed, cookieOpts);
  await saveConn('kx_gh', sealed, me.login);
  return res;
}
