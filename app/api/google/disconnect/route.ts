import { connValue, dropConn } from '@/lib/conn';
import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { unseal } from '@/lib/seal';
export const dynamic = 'force-dynamic';
/** Revokes the refresh token at Google (so the grant disappears from the user's Google account), then clears the cookie. */
export async function POST() {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  let s: { refresh?: string } | null = null;
  try { s = unseal<{ refresh?: string }>(await connValue('kx_gg')); } catch { s = null; }
  let revoked = false;
  if (s?.refresh) {
    try { revoked = (await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: s.refresh }), cache: 'no-store', signal: AbortSignal.timeout(10_000) })).ok; } catch { revoked = false; }
  }
  const r = NextResponse.json({ ok: true, revoked }); r.cookies.delete('kx_gg'); await dropConn('kx_gg'); return r;
}
