import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, parseJson } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { fail, readJson, str } from '@/lib/http';
import { NO_HYPE, briefText } from '@/lib/growth';
import { generateValidated, normUgc, num } from '@/lib/marketing-validate';
export const runtime = 'nodejs';

/** UGC agent: a batch of short-form, creator-style video drafts. Rendering uses /api/media (Replicate/fal). */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const count = num(b.count, 1, 6, 3);
  // Without a brief or instructions the model invents a fictional product; refuse the empty run instead.
  if (briefText(b.brief).trim().length < 60 && str(b.instructions, 2000).trim().length < 20) return fail(400, 'Write the strategy brief first (or add instructions), so the drafts describe your product instead of a generic template.');
  const limited = await consumeQuota(actor, 30, 'ugc'); if (limited) return limited;

  const system = `You write UGC-style short-form video drafts (TikTok/Reels/Shorts) that feel filmed by a real customer on a phone. ${NO_HYPE} No fake reviews: the persona is a described archetype, and anything claimed must be in the brief. Return ONLY strict JSON (no prose): {"drafts":[{"title":string,"persona":string,"setting":string,"hook":string,"script":[{"t":string,"line":string,"shot":string}] (at least 3 timed lines),"caption":string,"hashtags":[string],"videoPrompt":string}], with exactly ${count} complete drafts, each 15-30 seconds.`;
  const user = `Brief:\n${briefText(b.brief)}\nPlatform: ${str(b.platform, 40) || 'TikTok'}\nInstructions: ${str(b.instructions, 2000)}\nLanguage: ${str(b.language, 40) || 'English'}`;

  const r = await generateValidated({
    what: 'UGC batch', system, user, maxTokens: 4000,
    generate: a => chat({ ...a, json: true }), parse: parseJson, norm: raw => normUgc(raw, count),
  });
  if (!r.ok) { await refund(actor, 'ugc'); return fail(r.status, r.message); }
  return NextResponse.json({ result: r.value, model: r.model, ...(r.notes.length ? { notes: r.notes } : {}) });
}
