import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, parseJson } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { fail, readJson, str } from '@/lib/http';
import { NO_HYPE, briefText } from '@/lib/growth';
import { generateValidated, normHeadlines } from '@/lib/marketing-validate';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const base = str(b.headline, 300); if (base.length < 4) return fail(400, 'Enter the headline or offer to test.');
  const limited = await consumeQuota(actor, 30, 'headlines'); if (limited) return limited;

  const system = `You are a conversion copywriter designing A/B tests. ${NO_HYPE} Each variant must test ONE distinct hypothesis (angle) so results are interpretable. Return ONLY strict JSON (no prose outside the JSON): {"variants":[{"headline":string,"subhead":string,"angle":string,"hypothesis":string}] (6 complete variants),"metric":string,"notes":string}`;
  const user = `Placement: ${str(b.placement, 80) || 'landing page hero'}\nCurrent headline: ${base}\nBrief:\n${briefText(b.brief)}`;

  const r = await generateValidated({
    what: 'headline test', system, user, maxTokens: 1800,
    generate: a => chat({ ...a, json: true }), parse: parseJson, norm: normHeadlines,
  });
  if (!r.ok) { await refund(actor, 'headlines'); return fail(r.status, r.message); }
  return NextResponse.json({ result: r.value, model: r.model, ...(r.notes.length ? { notes: r.notes } : {}) });
}
