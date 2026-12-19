import 'server-only';
import { attemptSocial, scrub } from '@/lib/publishers';

/**
 * Scheduled publishing queue.
 *
 * The queue is deliberately small: the posts table already stores one JSON document per
 * planned post, so a row's `data.status` is the source of truth. This module keeps the
 * decision logic pure and injectable so the cron route can run it against Supabase while
 * tests run it against an in-memory repo.
 *
 * Invariants:
 * - one post can never block another (every row is processed and persisted independently);
 * - a channel with missing keys is marked `needs_keys` with the exact env names, and is
 *   re-checked on the next run (no network call, no wasted retry);
 * - real publish attempts are capped at RETRY_CAP, after which the post is `failed`;
 * - nothing is `sent` without an upstream id.
 */
export const RETRY_CAP = 3;
export const QUEUE_STATUSES = ['queued', 'sent', 'failed', 'needs_keys'] as const;
export type QueueStatus = (typeof QUEUE_STATUSES)[number];

export type PostData = {
  channel?: string;
  at?: string;
  text?: string;
  hashtags?: string[];
  mediaUrl?: string;
  approved?: boolean;
  done?: boolean;
  status?: QueueStatus;
  attempts?: number;
  lastError?: string;
  missing?: string[];
  publishedId?: string;
  publishedUrl?: string;
  publishedAt?: string;
};

export type QueueRow = { id: string; title?: string; data: PostData };
export type QueueRepo = { due(limit: number): Promise<QueueRow[]>; update(id: string, data: PostData): Promise<void> };
export type QueueResult = { id: string; channel: string; status: QueueStatus; ok: boolean; attempts: number; error?: string; missing?: string[]; saved: boolean };
export type QueueRun = { checked: number; results: QueueResult[]; at: string };
export type QueueSummary = { id: string; title: string; channel: string; at: string | null; status: QueueStatus; attempts: number; lastError: string | null; missing: string[]; publishedId: string | null; publishedUrl: string | null };

const CHANNEL: Record<string, string> = { X: 'x', Twitter: 'x', LinkedIn: 'linkedin', Threads: 'threads', Bluesky: 'bluesky', Facebook: 'facebook', Instagram: 'instagram', TikTok: 'tiktok' };

export function channelSlug(channel?: string): string {
  const c = (channel ?? '').trim();
  return CHANNEL[c] ?? CHANNEL[c.toLowerCase()] ?? '';
}

/** Compose the channel-ready text once, so the queue and the composer agree. */
export function composeText(p: PostData): string {
  const tags = p.hashtags?.length ? `\n\n${p.hashtags.map(h => `#${h.replace(/^#+/, '')}`).join(' ')}` : '';
  return `${p.text ?? ''}${tags}`;
}

export function postStatus(d: PostData): QueueStatus {
  if (d.status === 'sent' || d.done) return 'sent';
  if (d.status === 'failed') return 'failed';
  if (d.status === 'needs_keys') return 'needs_keys';
  if ((d.attempts ?? 0) >= RETRY_CAP) return 'failed';
  return 'queued';
}

const msg = (e: unknown) => scrub(e instanceof Error ? e.message : String(e));

/**
 * Process every due post once. Never throws for a single post: a failed publish, a missing
 * key, or even a failed status write is recorded and the loop continues with the next row.
 * A queue read failure is thrown so the scheduler can report that it did not run at all.
 */
export async function runQueue(repo: QueueRepo, opts: { limit?: number; now?: Date } = {}): Promise<QueueRun> {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 25), 1), 100);
  const at = (opts.now ?? new Date()).toISOString();
  const rows = await repo.due(limit);
  const results: QueueResult[] = [];

  for (const row of rows) {
    const current: PostData = row.data ?? {};
    const channel = current.channel ?? '';
    let next: PostData = current;

    try {
      const state = postStatus(current);
      if (state === 'sent' || state === 'failed') {
        results.push({ id: row.id, channel, status: state, ok: state === 'sent', attempts: current.attempts ?? 0, saved: true });
        continue;
      }
      if ((current.attempts ?? 0) >= RETRY_CAP) {
        next = { ...current, status: 'failed', done: false, approved: false, lastError: current.lastError ?? `Retry limit reached (${RETRY_CAP}).` };
      } else {
        const slug = channelSlug(current.channel);
        if (!slug) {
          next = { ...current, status: 'failed', done: false, approved: false, attempts: RETRY_CAP, lastError: `${current.channel ?? 'This channel'} has no publishing API. Copy the post and publish it manually.` };
        } else {
          const out = await attemptSocial(slug, { text: composeText(current), mediaUrl: current.mediaUrl });
          const b = out.body as { ok?: boolean; code?: string; id?: string; url?: string | null; detail?: string; error?: string; missing?: string[] };
          if (b.ok && b.id) {
            next = { ...current, status: 'sent', done: true, approved: false, publishedId: b.id, publishedUrl: b.url ?? b.id, publishedAt: at, lastError: undefined, missing: [] };
          } else if (b.code === 'needs_keys') {
            const missing = Array.isArray(b.missing) ? b.missing : [];
            next = { ...current, status: 'needs_keys', done: false, missing, lastError: b.detail ?? `Missing keys: ${missing.join(', ')}.` };
          } else {
            // 400-class validation failures are permanent; upstream failures use one retry each.
            const permanent = b.code === 'invalid';
            const attempts = permanent ? RETRY_CAP : (current.attempts ?? 0) + 1;
            next = { ...current, status: attempts >= RETRY_CAP ? 'failed' : 'queued', attempts, done: false, approved: attempts < RETRY_CAP, missing: [], lastError: b.detail ?? b.error ?? 'Publishing failed.' };
          }
        }
      }
    } catch (e) {
      const attempts = (current.attempts ?? 0) + 1;
      next = { ...current, status: attempts >= RETRY_CAP ? 'failed' : 'queued', attempts, done: false, lastError: `Unexpected error: ${msg(e)}` };
    }

    let saved = true;
    try { await repo.update(row.id, next); }
    catch { saved = false; }

    const status = postStatus(next);
    results.push({
      id: row.id, channel, status, ok: status === 'sent', attempts: next.attempts ?? 0, saved,
      ...(next.lastError ? { error: next.lastError } : {}),
      ...(next.missing?.length ? { missing: next.missing } : {}),
    });
  }

  return { checked: rows.length, results, at };
}

/** Read shape for /api/publish/status — one row per scheduled post. */
export function summarize(rows: QueueRow[]): QueueSummary[] {
  return rows.map(r => {
    const d = r.data ?? {};
    return {
      id: r.id, title: r.title ?? '', channel: d.channel ?? '', at: d.at ?? null, status: postStatus(d),
      attempts: d.attempts ?? 0, lastError: d.lastError ?? null, missing: d.missing ?? [],
      publishedId: d.publishedId ?? null, publishedUrl: d.publishedUrl ?? null,
    };
  });
}
