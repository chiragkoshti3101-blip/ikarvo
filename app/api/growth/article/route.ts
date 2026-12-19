import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, parseJson } from '@/lib/ai';
import { refund } from '@/lib/credits';
import { fail, readJson, str } from '@/lib/http';
import { NO_HYPE, briefText } from '@/lib/growth';
import { webSearch } from '@/lib/search';
import { generateValidated, normArticle } from '@/lib/marketing-validate';
export const runtime = 'nodejs';
export const maxDuration = 150;

export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
  const topic = str(b.topic, 300); if (topic.length < 4) return fail(400, 'Give the article a topic or target keyword.');
  const words = Math.min(2500, Math.max(600, Number(b.words) || 1200));
  const limited = await consumeQuota(actor, 30, 'article'); if (limited) return limited;

  // Grounding: live results are passed to the model instead of letting it write from memory.
  const hits = await webSearch(topic, 8).catch(() => []);
  const live = hits.length
    ? `\n\nLIVE WEB RESULTS (today; prefer these over memory and never invent facts beyond them and the brief):\n${hits.map((h, i) => `[${i + 1}] ${h.title} — ${h.url}\n${h.snippet}`).join('\n')}`
    : '';

  const system = `You are a senior content strategist and writer producing search- and AI-answer-friendly articles. ${NO_HYPE}
Structure: a direct answer in the first 2 sentences, scannable H2/H3 sections, a comparison table or checklist where useful, an FAQ section (3-5 Qs), and a soft, honest CTA for the product only where relevant. Use the brand voice from the brief. Do not fabricate data or quotes; where a number would help, write [add data].
Facts, tools and figures must come from the brief or the LIVE WEB RESULTS; if unsure, leave them out.
Return ONLY strict JSON (no markdown fences, no prose): {"title":string,"slug":string,"metaDescription":string (<=155 chars),"keyword":string,"outline":[string] (at least 4 sections),"markdown":string (the complete article in Markdown, at least ${Math.max(600, Math.min(900, Math.round(words * 0.6)))} words),"faqSchema":[{"q":string,"a":string}] (at least 3)}`;

  const user = `Topic / keyword: ${topic}\nAngle: ${str(b.angle, 300)}\nLength: about ${words} words\n\nBRIEF:\n${briefText(b.brief)}${live}`;

  const r = await generateValidated({
    what: 'article', system, user, maxTokens: 7000, attempts: 2,
    generate: a => chat({ ...a, json: true }), parse: parseJson,
    norm: raw => normArticle(raw, words),
  });
  if (!r.ok) { await refund(actor, 'article'); return fail(r.status, r.message); }
  return NextResponse.json({ result: r.value, model: r.model, ...(hits.length ? { sources: hits.map(h => ({ title: h.title, url: h.url })) } : {}), ...(r.notes.length ? { notes: r.notes } : {}) });
}
