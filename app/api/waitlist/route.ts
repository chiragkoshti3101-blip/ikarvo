import { NextResponse } from 'next/server';
import { fail, readJson, str } from '@/lib/http';
import { rateLimit, clientIp } from '@/lib/ratelimit';
import { adminClient } from '@/lib/supabase/admin';
import { isPreviewMode } from '@/lib/env';
export const runtime = 'nodejs';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
/** Founding/paid-plan waitlist. Stored only via service role; preview validates but does not persist. */
export async function POST(req: Request) {
  const rl = rateLimit(`waitlist:${clientIp(req)}`, 5, 60_000);
  if (!rl.ok) return NextResponse.json({ error: 'Too many attempts. Wait a minute and try again.' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) } });
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  if (str(b.company, 100)) return NextResponse.json({ ok: true }); // honeypot: silently drop bots
  const email = str(b.email, 254).toLowerCase();
  if (!EMAIL.test(email)) return fail(400, 'Enter a valid email address.');
  const source = (str(b.source, 64) || 'landing').replace(/[^a-z0-9_-]/gi, '');
  const plan = ['free','starter','pro','agency'].includes(str(b.plan, 20)) ? str(b.plan, 20) : null;
  if (isPreviewMode()) return NextResponse.json({ ok: true, preview: true, message: 'Preview mode: email validated, not stored. Add Supabase to collect waitlist signups.' });
  const db = adminClient();
  if (!db) return fail(503, 'Waitlist storage is not configured yet.', ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  const { error } = await db.from('waitlist').upsert({ email, source, plan_interest: plan }, { onConflict: 'email', ignoreDuplicates: true });
  if (error) return fail(503, `Could not save your email: ${error.message}. Did you run the waitlist migration?`);
  return NextResponse.json({ ok: true, message: 'You are on the list. We will email you when your plan opens.' });
}
