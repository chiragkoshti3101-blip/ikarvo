import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, parseJson } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { fail, readJson, str } from '@/lib/http';
import { NO_HYPE, briefText } from '@/lib/growth';
import { generateValidated, normOutreach } from '@/lib/marketing-validate';
export const runtime = 'nodejs';

// Drafts only. Ikarvo never sends outreach.
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const target = str(b.target, 2000); if (!target) return fail(400, 'Pick a creator or site first.');
  const kind = str(b.kind, 20) === 'backlink' ? 'backlink' : 'influencer';
  const limited = await consumeQuota(actor, 30, 'outreach'); if (limited) return limited;

  const system = `You write short, personal cold outreach for a founder. ${NO_HYPE}
${kind === 'influencer' ? 'Goal: propose a paid or product-for-review collaboration. Reference something specific from their content. Be clear it is sponsored if paid; mention disclosure (#ad) expectations.' : 'Goal: earn a link (guest post pitch, resource inclusion, listicle addition, or correction). Offer something useful to their readers. Never offer payment for a followed link (search-engine link schemes).'}
Under 130 words for the message. No flattery clichés. One clear ask. Include a one-paragraph followUp to send 4 days later. Return ONLY strict JSON (no prose): {"subject":string,"message":string,"followUp":string}`;
  const user = `Target:\n${target}\n\nOur brief:\n${briefText(b.brief)}\nSender name: ${str(b.sender, 80) || 'the founder'}`;

  const r = await generateValidated({
    what: 'outreach draft', system, user, maxTokens: 1200,
    generate: a => chat({ ...a, json: true }), parse: parseJson, norm: normOutreach,
  });
  if (!r.ok) { await refund(actor, 'outreach'); return fail(r.status, r.message); }
  return NextResponse.json({ result: r.value, model: r.model, ...(r.notes.length ? { notes: r.notes } : {}) });
}
