import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { envValue } from '@/lib/env';
import { publisherStatus } from '@/lib/publishers';
import { QUEUE_STATUSES, summarize, type QueueRow } from '@/lib/queue';
import { adminClient } from '@/lib/supabase/admin';
import { withActorCreds } from '@/lib/byo';
import { CHANNEL_OAUTH, oauthStatus } from '@/lib/oauth';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/publish/status — per-channel configuration + capabilities for the composer,
 * and the scheduled queue's user-visible states (queued / sent / failed / needs_keys).
 * Channel capabilities are public; the queue is scoped to the scheduler owner (or the
 * local preview actor) so one user never sees another's scheduled posts.
 */
export async function GET() {
  const actor = await requireActor();
  // Resolve this actor's BYO credentials first so the composer's "configured" flags match a real publish.
  const base = await withActorCreds(actor instanceof NextResponse ? null : actor, async () => publisherStatus());
  // One-click OAuth grants count as configured for the composer, with the connected account named.
  if (!(actor instanceof NextResponse)) {
    const oauth = await oauthStatus(actor).catch(() => null);
    if (oauth) for (const [channel, provider] of Object.entries(CHANNEL_OAUTH)) {
      const st = oauth[provider]; const row = (base.social as Record<string, Record<string, unknown>>)[channel];
      if (row && st.connected) Object.assign(row, { ok: true, missing: [], oauth: { provider, account: st.account, expiresAt: st.expiresAt } });
      else if (row) row.oauth = { provider, configured: st.configured, missing: st.missing, expired: st.expired };
    }
  }
  if (actor instanceof NextResponse) return NextResponse.json({ ...base, queue: { configured: false, missing: ['SCHEDULER_OWNER_USER_ID', 'SUPABASE_SERVICE_ROLE_KEY'], posts: [], statuses: QUEUE_STATUSES } });

  const owner = envValue('SCHEDULER_OWNER_USER_ID');
  const db = adminClient();
  const missing = [...(owner ? [] : ['SCHEDULER_OWNER_USER_ID']), ...(db ? [] : ['SUPABASE_SERVICE_ROLE_KEY'])];
  if (!owner || !db) return NextResponse.json({ ...base, queue: { configured: false, missing, posts: [], statuses: QUEUE_STATUSES } });
  if (!actor.preview && actor.id !== owner) return NextResponse.json({ ...base, queue: { configured: true, scoped: true, posts: [], statuses: QUEUE_STATUSES } });

  const { data, error } = await db.from('posts').select('id,title,data').eq('user_id', owner).order('updated_at', { ascending: false }).limit(100);
  if (error) return NextResponse.json({ ...base, queue: { configured: true, error: 'The scheduled queue could not be read right now.', posts: [], statuses: QUEUE_STATUSES } });
  return NextResponse.json({ ...base, queue: { configured: true, posts: summarize((data ?? []) as QueueRow[]), statuses: QUEUE_STATUSES } });
}
