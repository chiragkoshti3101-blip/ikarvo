import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { envValue } from '@/lib/env';
import { publisherStatus } from '@/lib/publishers';
import { QUEUE_STATUSES, summarize, type QueueRow } from '@/lib/queue';
import { adminClient } from '@/lib/supabase/admin';
import { withActorCreds } from '@/lib/byo';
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
