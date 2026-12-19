import { NextResponse } from 'next/server';
import { envValue } from '@/lib/env';
import { fail } from '@/lib/http';
import { scrub } from '@/lib/publishers';
import { adminClient } from '@/lib/supabase/admin';
import { runQueue, type PostData, type QueueRepo, type QueueRow } from '@/lib/queue';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Background publisher (Vercel Cron or any scheduler). Publishes approved, due posts.
 *
 * Single-owner: publishing tokens are server env vars, so only SCHEDULER_OWNER_USER_ID's
 * posts are ever auto-published. Each row is processed and persisted independently: one
 * unconfigured channel, bad post or failed status write can never block the rest. Statuses
 * (queued / sent / failed / needs_keys) and the reason are written into the post document
 * and surfaced by GET /api/publish/status.
 */
async function run(req: Request) {
  const secret = envValue('CRON_SECRET'); if (!secret) return fail(503, 'CRON_SECRET is not set.', ['CRON_SECRET']);
  if (req.headers.get('authorization') !== `Bearer ${secret}`) return fail(401, 'Unauthorized.');
  const owner = envValue('SCHEDULER_OWNER_USER_ID'); if (!owner) return fail(503, 'SCHEDULER_OWNER_USER_ID is not set.', ['SCHEDULER_OWNER_USER_ID']);
  const db = adminClient(); if (!db) return fail(503, 'SUPABASE_SERVICE_ROLE_KEY is required for the scheduler.', ['SUPABASE_SERVICE_ROLE_KEY']);
  const now = new Date();

  const repo: QueueRepo = {
    async due(limit: number): Promise<QueueRow[]> {
      const { data, error } = await db.from('posts').select('id,title,data').eq('user_id', owner).eq('data->>approved', 'true').lte('data->>at', now.toISOString()).order('data->>at', { ascending: true }).limit(Math.min(limit * 4, 200));
      if (error) throw new Error(error.message);
      // Finished rows (sent/failed, incl. legacy rows that kept approved=true)
      // must not fill the batch and starve posts that still need publishing.
      return ((data ?? []) as QueueRow[]).filter(r => !r.data?.done && r.data?.status !== 'sent' && r.data?.status !== 'failed').slice(0, limit);
    },
    async update(id: string, data: PostData): Promise<void> {
      const { error } = await db.from('posts').update({ data }).eq('id', id).eq('user_id', owner);
      if (error) throw new Error(error.message);
    },
  };

  try {
    const result = await runQueue(repo, { limit: 25, now });
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return fail(503, `Scheduled publishing could not read the queue: ${scrub(e instanceof Error ? e.message : String(e))}`);
  }
}
export const GET = run; export const POST = run;
