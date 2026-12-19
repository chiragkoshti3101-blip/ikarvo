import { saveConn } from '@/lib/conn';
import { NextResponse, type NextRequest } from 'next/server';
import { requireActor } from '@/lib/auth';
import { appUrl } from '@/lib/env';
import { appCred } from '@/lib/appcreds';
import { seal, cookieOpts } from '@/lib/seal';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  const base = appUrl(req.nextUrl.origin); const toInteg = req.cookies.get('kx_gg_back')?.value === 'integrations';
  const back = (q: string) => { const r = NextResponse.redirect(`${base}/app?${toInteg ? 'view=integrations' : 'view=marketing&tab=analytics'}&${q}`); r.cookies.delete('kx_gg_state'); r.cookies.delete('kx_gg_back'); return r; };
  const actor = await requireActor(); if (actor instanceof NextResponse) return back('error=google_signin');
  const err = req.nextUrl.searchParams.get('error'); if (err) return back(`error=google_${encodeURIComponent(err)}`); // e.g. access_denied
  const code = req.nextUrl.searchParams.get('code'); if (!code || req.nextUrl.searchParams.get('state') !== req.cookies.get('kx_gg_state')?.value) return back('error=google_state');
  const [client_id, client_secret] = await Promise.all([appCred('GOOGLE_CLIENT_ID'), appCred('GOOGLE_CLIENT_SECRET')]);
  const t = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ code, client_id: client_id ?? '', client_secret: client_secret ?? '', redirect_uri: `${base}/api/google/callback`, grant_type: 'authorization_code' }), cache: 'no-store', signal: AbortSignal.timeout(12_000) }).then(r => r.json()).catch(() => null);
  if (!t?.refresh_token) return back(`error=google_token${t?.error ? `_${encodeURIComponent(t.error)}` : ''}`);
  const res = back('connected=google'); const sealed = seal({ refresh: t.refresh_token, scope: t.scope ?? '' }); res.cookies.set('kx_gg', sealed, cookieOpts); await saveConn('kx_gg', sealed); return res;
}
