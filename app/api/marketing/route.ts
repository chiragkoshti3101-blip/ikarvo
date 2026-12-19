import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, parseJson } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { fail, readJson, str } from '@/lib/http';
import { campaignEmailTarget, generateListingDoc, generateSocialCalendar, generateValidated, normCampaign, socialPostTarget } from '@/lib/marketing-validate';
import type { GenerateValidatedResult } from '@/lib/marketing-validate';
export const runtime = 'nodejs';
export const maxDuration = 90;

const SHAPES: Record<string, string> = {
  campaign: `{"positioning":string,"headline":string,"subhead":string,"angles":[{"name":string,"message":string}] (at least 2),"emails":[{"subject":string,"body":string}] (exactly N emails, see below),"adCopy":[{"platform":string,"primary":string,"headline":string}] (at least 3)}`,
  social: `{"posts":[{"channel":"X"|"LinkedIn"|"Instagram"|"TikTok"|"Threads"|"Bluesky"|"Facebook","dayOffset":number,"time":"HH:MM","text":string,"hashtags":[string]}]} (N posts spread over dayOffset 0..days-1, channel-native length and voice)`,
  listing: `{"name":string,"tagline":string (8-60 chars),"description":string (120-260 chars, a real launch-page paragraph),"firstComment":string (the maker comment, 20+ chars),"topics":[string] (2-5),"features":[string] (at least 3),"faq":[{"q":string,"a":string}] (at least 3)}`,
};
// First-attempt output budget per shape; the repair retry uses 60% of this.
const BUDGET: Record<string, number> = { campaign: 3500, social: 3000, listing: 1800 };
const WHAT: Record<string, string> = { campaign: 'campaign', social: 'social calendar', listing: 'launch listing' };

export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const kind = str(b.kind, 20); if (!SHAPES[kind]) return fail(400, 'kind must be campaign, social or listing.');
  const product = str(b.product, 3000); if (product.length < 8) return fail(400, 'Describe the product first.');
  const days = Math.min(30, Math.max(3, Number(b.days) || 14));
  const limited = await consumeQuota(actor, 30, 'marketing'); if (limited) return limited;

  // The requested window controls the plan: a 3-day sprint gets 2 emails / 8 posts, 30 days gets 5 emails / 12 posts.
  const emailTarget = campaignEmailTarget(days);
  const postTarget = socialPostTarget(days);
  const shape = SHAPES[kind].replace('N emails, see below', `${emailTarget} emails spread across the ${days} days`).replace('N posts', `${postTarget} posts`);
  const system = `You are a senior growth marketer. Write specific, non-generic copy. No invented stats, testimonials or claims beyond the brief. Avoid cliches like "revolutionize", "unlock", "game-changer", "elevate". Return ONLY one strict JSON object, no prose outside it, shaped exactly like: ${shape}`;
  const user = `Strategy brief: ${str(b.brief, 6000) || '(none)'}\nProduct: ${product}\nAudience: ${str(b.audience, 400)}\nGoal: ${str(b.goal, 300)}\nVoice: ${str(b.voice, 200)}\nPlan length: ${days} days${kind === 'social' ? `\nWrite ${postTarget} posts covering dayOffset 0 to ${days - 1}.` : ''}${kind === 'campaign' ? `\nWrite ${emailTarget} campaign emails, sequenced across the ${days} days.` : ''}`;

  // Campaign is one shape. Social and listing get one bounded top-up call when the first answer is short,
  // so a user still receives a usable calendar/listing instead of a 422 (the 422 stays for a real shortfall).
  let r: GenerateValidatedResult<unknown>;
  if (kind === 'social') {
    r = await generateSocialCalendar({ days, system, user, maxTokens: BUDGET[kind], generate: a => chat({ ...a, json: true }), parse: parseJson });
  } else if (kind === 'listing') {
    r = await generateListingDoc({ system, user, maxTokens: BUDGET[kind], generate: a => chat({ ...a, json: true }), parse: parseJson });
  } else {
    r = await generateValidated<unknown>({
      what: WHAT[kind], system, user, maxTokens: BUDGET[kind], attempts: 2,
      generate: a => chat({ ...a, json: true }), parse: parseJson, norm: raw => normCampaign(raw, days),
    });
  }
  if (!r.ok) { await refund(actor, 'marketing'); return fail(r.status, r.message); }
  return NextResponse.json({ result: r.value, model: r.model, kind, days, ...(r.notes.length ? { notes: r.notes } : {}), ...(r.degraded ? { degraded: true } : {}) });
}
