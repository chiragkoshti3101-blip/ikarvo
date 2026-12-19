import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { readJson, str } from '@/lib/http';
import { attemptSocial } from '@/lib/publishers';
import { guard } from '@/lib/ratelimit';
import { withActorCreds } from '@/lib/byo';
export const runtime = 'nodejs';

/**
 * POST /api/publish/social/:channel
 *
 * Always answers with the honest outcome. Missing credentials are a 200 `needs_keys`
 * response that carries the finished copy (`copy.text`, `copy.markdown`, `export:'markdown'`)
 * so the user can post it elsewhere instead of hitting a dead end. Bad input stays 400,
 * rate limits stay 429, and a configured provider only counts as success with an upstream id.
 */
export async function POST(req: Request, { params }: { params: Promise<{ channel: string }> }) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const limited = guard(req, 30, 60_000);
  if (limited) return NextResponse.json({ ok: false, code: 'rate_limited', error: 'Too many publishing attempts. Try again in a moment.' }, { status: limited.status, headers: limited.headers });
  const channel = (await params).channel;
  const b = await readJson(req);
  const out = await withActorCreds(actor, () => attemptSocial(channel, { text: str(b?.text, 5000), mediaUrl: str(b?.mediaUrl, 1000) || undefined, title: str(b?.title, 300) || undefined }, actor));
  return NextResponse.json(out.body, { status: out.status });
}
