import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, parseJson } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { fail, readJson, str } from '@/lib/http';
import { NO_HYPE, briefText } from '@/lib/growth';
import { generateValidated, normReply } from '@/lib/marketing-validate';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const title = str(b.title, 400); if (!title) return fail(400, 'Pick a thread first.');
  const limited = await consumeQuota(actor, 30, 'reply'); if (limited) return limited;

  const system = `You draft replies to community threads (Reddit, Hacker News) on behalf of a founder. ${NO_HYPE}
The reply must genuinely help the original poster first. Mention the product at most once, only if relevant, and always disclose affiliation ("I work on X" / "I built X"). Match the community's tone: plain text, no marketing language, no emojis, no links unless asked. If the product is not a fit, say so and give neutral advice instead.
Return ONLY strict JSON (no prose): {"fit":"strong"|"weak"|"none","why":string,"reply":string}`;
  const user = `Community: ${str(b.source, 40)} ${str(b.community, 80)}\nThread title: ${title}\nThread text: ${str(b.text, 3000)}\n\nOUR BRIEF:\n${briefText(b.brief)}`;

  const r = await generateValidated({
    what: 'reply', system, user, maxTokens: 1200,
    generate: a => chat({ ...a, json: true }), parse: parseJson, norm: normReply,
  });
  if (!r.ok) { await refund(actor, 'reply'); return fail(r.status, r.message); }
  return NextResponse.json({ result: r.value, model: r.model, ...(r.notes.length ? { notes: r.notes } : {}) });
}
