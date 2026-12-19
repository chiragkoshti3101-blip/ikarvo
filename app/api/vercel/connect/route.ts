import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { notConfigured } from '@/lib/http';
import { requireActor } from '@/lib/auth';
import { appCred, appCredsMissing } from '@/lib/appcreds';
// Vercel OAuth runs through an Integration: https://vercel.com/docs/integrations
export const dynamic = 'force-dynamic';
export async function GET() {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const keys = ['VERCEL_CLIENT_ID', 'VERCEL_CLIENT_SECRET', 'VERCEL_INTEGRATION_SLUG', 'SESSION_SECRET'];
  const miss = await appCredsMissing(keys); if (miss.length) return notConfigured('Vercel OAuth', miss);
  const state = randomBytes(16).toString('hex');
  const res = NextResponse.redirect(`https://vercel.com/integrations/${await appCred('VERCEL_INTEGRATION_SLUG')}/new?state=${state}`);
  res.cookies.set('kx_vc_state', state, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 600, secure: process.env.NODE_ENV === 'production' });
  return res;
}
