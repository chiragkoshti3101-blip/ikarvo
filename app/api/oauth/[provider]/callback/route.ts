import { NextResponse, type NextRequest } from 'next/server';
import { requireActor } from '@/lib/auth';
import { appUrl } from '@/lib/env';
import { OAUTH, exchangeCode, isOAuthProvider, saveOAuthConn, stateCookie, verifyPending } from '@/lib/oauth';
export const runtime = 'nodejs'; export const dynamic = 'force-dynamic';

/** GET /api/oauth/:provider/callback — verify state+actor, exchange code, seal + store the grant. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const base = appUrl(req.nextUrl.origin);
  const back = (q: string) => {
    const r = NextResponse.redirect(`${base}/app?view=integrations&${q}`);
    if (isOAuthProvider(provider)) r.cookies.delete(stateCookie(provider));
    return r;
  };
  if (!isOAuthProvider(provider) || provider === 'youtube') return back('error=oauth_unknown_provider');
  const actor = await requireActor(); if (actor instanceof NextResponse) return back(`error=${provider}_signin`);
  const err = req.nextUrl.searchParams.get('error');
  if (err) return back(`error=${provider}_${encodeURIComponent(req.nextUrl.searchParams.get('error_description')?.slice(0, 60) || err)}`);
  const code = req.nextUrl.searchParams.get('code');
  const pending = verifyPending(provider, req.cookies.get(stateCookie(provider))?.value, req.nextUrl.searchParams.get('state'), actor);
  if (!code || !pending) return back(`error=${provider}_state`);
  try {
    const conn = await exchangeCode(provider, code, pending, req.nextUrl.origin);
    const res = back(`connected=${encodeURIComponent(OAUTH[provider].label)}`);
    await saveOAuthConn(provider, actor, conn, res);
    return res;
  } catch (e) {
    return back(`error=${provider}_${encodeURIComponent((e instanceof Error ? e.message : 'token exchange failed').slice(0, 120))}`);
  }
}
