import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth';
import { readJson } from '@/lib/http';
import { BYO, BYO_IDS, BYO_SCHEMA, byoState, deleteByo, saveByo } from '@/lib/byo';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Per-workspace BYO credentials for token-based integrations.
 *
 * GET    → client-safe schema (labels, which inputs are secrets) + which providers this
 *          actor has already saved. Never returns a stored value.
 * POST   → { provider, fields:{...} } validates, seals (AES-256-GCM) and stores in the
 *          actor's own `settings` row (`byo:<provider>`).
 * DELETE → { provider } (or ?provider=) forgets the actor's stored values.
 */

export async function GET() {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const st = await byoState(actor);
  return NextResponse.json({ ...st, schema: BYO_SCHEMA, preview: actor.preview });
}

export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req) as Record<string, unknown>;
  const provider = typeof b?.provider === 'string' ? b.provider.trim() : '';
  if (!BYO[provider]) return NextResponse.json({ ok: false, error: `Unknown provider. Pass one of ${BYO_IDS.join(', ')}.` }, { status: 400 });
  const fields = b?.fields && typeof b.fields === 'object' ? b.fields as Record<string, unknown> : {};
  const r = await saveByo(actor, provider, fields);
  if (!r.ok) return NextResponse.json({ ok: false, error: r.error, fields: r.fields }, { status: r.status });
  return NextResponse.json({ ok: true, provider, saved: (await byoState(actor)).saved });
}

export async function DELETE(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req) as Record<string, unknown> | null;
  const provider = (new URL(req.url).searchParams.get('provider') ?? (typeof b?.provider === 'string' ? b.provider : '')).trim();
  if (!BYO[provider]) return NextResponse.json({ ok: false, error: `Unknown provider. Pass one of ${BYO_IDS.join(', ')}.` }, { status: 400 });
  const r = await deleteByo(actor, provider);
  if (!r.ok) return NextResponse.json({ ok: false, error: r.error }, { status: r.status });
  return NextResponse.json({ ok: true, provider, saved: (await byoState(actor)).saved });
}
