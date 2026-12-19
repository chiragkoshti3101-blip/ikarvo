import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, parseJson } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { fail, readJson, str } from '@/lib/http';
import { NO_HYPE, briefText } from '@/lib/growth';
import { generateValidated, normSequence, num } from '@/lib/marketing-validate';
export const runtime = 'nodejs';

const KINDS: Record<string, string> = { onboarding: 'new sign-up onboarding (activation)', trial: 'trial-to-paid conversion', nurture: 'lead nurture for people who downloaded something but have not signed up', winback: 'win-back for churned or inactive users', launch: 'launch announcement to an existing list' };

/** Lifecycle email sequence with send timing, trigger, subject/preview A/B and plain-text bodies. */
export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const kind = str(b.kind, 20); if (!KINDS[kind]) return fail(400, `kind must be one of ${Object.keys(KINDS).join(', ')}.`);
  const count = num(b.count, 5, 7, 5);
  const limited = await consumeQuota(actor, 30, 'sequence'); if (limited) return limited;

  const system = `You are a lifecycle marketer writing a ${KINDS[kind]} email sequence. ${NO_HYPE} Each email has one job and one link. Plain text, short paragraphs, sign off as the founder. Use {{first_name}} and {{cta_url}} placeholders only. Return ONLY strict JSON (no prose): {"goal":string,"audience":string,"emails":[{"day":number,"trigger":string,"subjectA":string,"subjectB":string,"preview":string,"body":string,"cta":string,"job":string}] (exactly ${count} complete emails, ordered by day),"metrics":[string] (at least 2),"exitRule":string}`;
  const user = `Brief:\n${briefText(b.brief)}\nActivation event / key action: ${str(b.activation, 300) || 'unknown, infer it'}\nNotes: ${str(b.notes, 1500)}`;

  const r = await generateValidated({
    what: `${count}-email sequence`, system, user, maxTokens: 6000,
    generate: a => chat({ ...a, json: true }), parse: parseJson, norm: raw => normSequence(raw, count),
  });
  if (!r.ok) { await refund(actor, 'sequence'); return fail(r.status, r.message); }
  return NextResponse.json({ result: r.value, model: r.model, ...(r.notes.length ? { notes: r.notes } : {}) });
}
