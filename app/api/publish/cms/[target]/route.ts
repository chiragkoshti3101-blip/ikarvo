import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { readJson, str } from '@/lib/http';
import { attemptCms } from '@/lib/publishers';
import { guard } from '@/lib/ratelimit';
import { withActorCreds } from '@/lib/byo';
export const runtime = 'nodejs';

/**
 * POST /api/publish/cms/:target — every target creates a DRAFT for human review.
 * Missing credentials return 200 `needs_keys` with the article as copyable Markdown
 * (`copy.text` / `copy.markdown`, `export:'markdown'`); a configured CMS only succeeds
 * with an upstream id.
 */
export async function POST(req: Request, { params }: { params: Promise<{ target: string }> }) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const limited = guard(req, 30, 60_000);
  if (limited) return NextResponse.json({ ok: false, code: 'rate_limited', error: 'Too many publishing attempts. Try again in a moment.' }, { status: limited.status, headers: limited.headers });
  const b = await readJson(req);
  const target = (await params).target;
  const out = await withActorCreds(actor, () => attemptCms(target, {
    title: str(b?.title, 300),
    markdown: str(b?.markdown, 200000),
    slug: str(b?.slug, 120) || undefined,
    excerpt: str(b?.excerpt, 300) || undefined,
  }));
  return NextResponse.json(out.body, { status: out.status });
}
