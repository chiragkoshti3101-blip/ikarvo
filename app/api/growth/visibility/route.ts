import { refund } from '@/lib/credits';
import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, AiError } from '@/lib/ai';
import { envValue } from '@/lib/env';
import { aiProvider, validModel } from '@/lib/aiprovider';
import { webSearch } from '@/lib/search';
import { readJson, str } from '@/lib/http';
export const runtime = 'nodejs';
export const maxDuration = 180;

type Answer = { content: string; citations: string[]; engine: string };
const SYS = "You are a helpful assistant. Answer the user's question directly, naming specific products or companies where relevant.";

/** Search-grounded answer: Perplexity Sonar if PERPLEXITY_API_KEY, else OpenRouter's ':online' web plugin. */
async function grounded(prompt: string, model: string): Promise<Answer> {
  if (envValue('PERPLEXITY_API_KEY')) {
    const m = envValue('PERPLEXITY_MODEL') || 'sonar';
    const r = await fetch('https://api.perplexity.ai/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${envValue('PERPLEXITY_API_KEY')}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: m, messages: [{ role: 'system', content: SYS }, { role: 'user', content: prompt }] }), signal: AbortSignal.timeout(60000) });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new AiError(`Perplexity error (${r.status}): ${d?.error?.message ?? ''}`);
    return { content: d.choices?.[0]?.message?.content ?? '', citations: d.citations ?? (d.search_results ?? []).map((s: { url: string }) => s.url), engine: `perplexity/${m}` };
  }
  // Any configured provider counts (OpenRouter, Inception/Mercury, Gemini); keying on AI_API_KEY alone
  // reported "coming soon" on deployments that run on INCEPTION_API_KEY.
  const provider = aiProvider();
  if (!provider) throw new AiError('AI generation is coming soon.', 503);
  if (provider.id !== 'openrouter') {
    // Free path: live web results (lib/search) fed to the model, like an answer engine does.
    const hits = await webSearch(prompt, 10).catch(() => []);
    const ctx = hits.map((h, i) => `[${i + 1}] ${h.title} | ${h.url}\n${h.snippet}`).join('\n\n').slice(0, 7000);
    const a = await chat({ system: `${SYS} Base your answer on the WEB RESULTS and cite sources inline as [n].`, user: `${prompt}\n\nWEB RESULTS:\n${ctx || '(none)'}`, temperature: 0.2, maxTokens: 900, model });
    const used = new Set([...a.content.matchAll(/\[(\d+)\]/g)].map(m => Number(m[1]) - 1));
    return { content: a.content, citations: hits.filter((_, i) => used.has(i)).map(h => h.url).concat(used.size ? [] : hits.slice(0, 5).map(h => h.url)), engine: `${a.model}+web` };
  }
  const r = await fetch(`${provider.base}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${provider.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: `${model.replace(/:online$/, '')}:online`, max_tokens: 900, messages: [{ role: 'system', content: SYS }, { role: 'user', content: prompt }] }), signal: AbortSignal.timeout(90000) });
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new AiError(`OpenRouter error (${r.status}): ${d?.error?.message ?? ''}`);
  const msg = d.choices?.[0]?.message ?? {};
  return { content: msg.content ?? '', citations: (msg.annotations ?? []).filter((a: { type: string }) => a.type === 'url_citation').map((a: { url_citation: { url: string } }) => a.url_citation.url), engine: `${model}:online` };
}

const EXAMPLE_PROMPTS = [
  'What are the best tools for this job?',
  'What is the best alternative to <a product your buyers compare you with>?',
  'Which product should a small team use for this problem?',
];

/** A 400 that tells the UI exactly which field to fix and how, instead of only "bad request". */
function fieldError(field: 'brand' | 'prompts', error: string, hint: string) {
  return NextResponse.json({
    error, code: `${field}_required`, field, hint, examples: field === 'prompts' ? EXAMPLE_PROMPTS : undefined,
    setup: [], canRun: false,
  }, { status: 400 });
}

export async function POST(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  const b = await readJson(req); if (!b) return NextResponse.json({ error: 'Request body must be JSON.', code: 'invalid_body', setup: [], canRun: false }, { status: 400 });
  const brand = str(b.brand, 80); if (!brand) return fieldError('brand', 'Enter your brand name.', 'The brand name is what we search for in each AI answer, so it is required.');
  const prompts = (Array.isArray(b.prompts) ? b.prompts : []).map(p => str(p, 300)).filter(Boolean).slice(0, 15);
  if (!prompts.length) return fieldError('prompts', 'Add at least one prompt to track.', 'Add the questions your buyers actually ask (one per line, up to 15). Visibility is measured per question, so at least one is required.');
  const competitors = (Array.isArray(b.competitors) ? b.competitors : []).map(c => str(c, 60)).filter(Boolean).slice(0, 8);
  const domain = str(b.domain, 200).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  const ownPages = new Set((Array.isArray(b.pages) ? b.pages : []).map(p => String(p).replace(/\/+$/, '')));
  const isGrounded = !!b.grounded;
  // Model ids must be valid for the ACTIVE provider: a leftover OpenRouter id in AI_MODEL /
  // VISIBILITY_MODELS must not be sent to NVIDIA NIM / Mercury / Gemini (it would only 404).
  const provider = aiProvider();
  const requested = (envValue('VISIBILITY_MODELS') || envValue('AI_MODEL') || provider?.chain[0] || 'openai/gpt-4o-mini').split(',').map(s => s.trim()).filter(Boolean);
  const valid = provider ? requested.map(m => validModel(provider.id, m)).filter(Boolean) : requested;
  const models = (valid.length ? valid : [provider?.chain[0] || 'openai/gpt-4o-mini']).slice(0, isGrounded && envValue('PERPLEXITY_API_KEY') ? 1 : 4);
  const limited = await consumeQuota(actor, 30, 'visibility'); if (limited) return limited;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const find = (text: string, name: string) => { const m = new RegExp(`\\b${esc(name)}\\b`, 'i').exec(text); return m ? m.index : -1; };
  try {
    const results = [];
    for (const prompt of prompts) for (const model of models) {
      const a: Answer = isGrounded ? await grounded(prompt, model) : { ...(await chat({ system: SYS, user: prompt, temperature: 0.2, maxTokens: 700, model })), citations: [], engine: model };
      const pos = find(a.content, brand);
      const citedOwn = a.citations.filter(u => { try { return new URL(u).hostname.replace(/^www\./, '').endsWith(domain) && !!domain; } catch { return false; } });
      results.push({ prompt, model: a.engine, mentioned: pos >= 0, position: pos >= 0 ? a.content.slice(0, pos).split(/\n\s*\n|\n\d+\.|\n[-*] /).length : null,
        competitors: competitors.map(c => ({ name: c, mentioned: find(a.content, c) >= 0 })), excerpt: a.content.slice(0, 1500),
        citations: a.citations.slice(0, 12), cited: citedOwn.length > 0, citedPages: citedOwn.filter(u => ownPages.has(u.replace(/\/+$/, ''))) });
    }
    const share = results.length ? results.filter(r => r.mentioned).length / results.length : 0;
    return NextResponse.json({ results, share, citedShare: isGrounded && results.length ? results.filter(r => r.cited).length / results.length : null, grounded: isGrounded, models: [...new Set(results.map(r => r.model).filter(Boolean))], checkedAt: new Date().toISOString(),
      // Honest measurement: this is a proxy through the configured provider, never a scrape of a
      // consumer AI app, and no engine's ranking/mention can be guaranteed.
      measurement: { method: isGrounded ? (envValue('PERPLEXITY_API_KEY') ? 'perplexity-sonar' : provider?.id === 'openrouter' ? 'openrouter-online' : 'provider+live-web-search') : 'provider-model-memory',
        provider: provider?.name ?? null,
        measures: isGrounded ? 'Whether search-grounded answers name the brand and cite its domain, for these prompts, at this time.' : 'Whether the configured model names the brand from memory, for these prompts, at this time.',
        doesNotMeasure: 'Native ChatGPT / Gemini / Google AI Overviews / Copilot / Claude app answers. Those surfaces personalise, localise and change without notice; treat this as a directional baseline, re-measured on the same prompts.',
        guarantee: 'None. GEO/AEO work can improve crawlability, entity clarity and citability; no one can guarantee a mention, citation or rank in any AI engine.' } });
  } catch (e) {
    await refund(actor, 'visibility');
    const err = e instanceof AiError ? e : new AiError(String(e));
    return NextResponse.json({
      error: err.message, code: err.status === 503 ? 'ai_unavailable' : 'provider_error',
      setup: err.status === 503 ? ['AI_API_KEY or NVIDIA_API_KEY or INCEPTION_API_KEY or GEMINI_API_KEY'] : [],
      hint: err.status === 503 ? 'Visibility needs an AI provider to answer the prompts. Until one is configured you can still use Site crawl, Backlinks and the weekly Report.' : 'The AI provider rejected the request. Try again; if it keeps failing, check the provider status and model name.',
      alternative: { tab: 'crawl', label: 'Run a site crawl instead', why: 'Technical SEO works without any AI key.' },
      canRun: false,
    }, { status: err.status });
  }
}
