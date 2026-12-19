import { NextResponse } from 'next/server';
import { readJson, str } from '@/lib/http';
import { rateLimit, clientIp } from '@/lib/ratelimit';
import { adminClient } from '@/lib/supabase/admin';
export const runtime = 'nodejs';
const EVENTS = new Set(['pageview','cta_click','waitlist_join','pricing_view','onboarding_start','onboarding_done']);
/** First-party aggregate analytics: event + path only. No cookies, no IP, no user id stored. */
export async function POST(req: Request) {
  if (req.headers.get('dnt') === '1') return NextResponse.json({ ok: true, skipped: 'dnt' });
  const rl = rateLimit(`analytics:${clientIp(req)}`, 60, 60_000);
  if (!rl.ok) return NextResponse.json({ ok: false }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) } });
  const b = await readJson(req); const event = str(b?.event, 40);
  if (!EVENTS.has(event)) return NextResponse.json({ error: 'Unknown event.' }, { status: 400 });
  const path = (str(b?.path, 200) || '/').split('?')[0];
  const db = adminClient();
  if (db) await db.from('analytics_events').insert({ event, path }).then(() => {}, () => {});
  return NextResponse.json({ ok: true, stored: !!db });
}
