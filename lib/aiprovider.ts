// Resolves which OpenAI-compatible chat provider is in use, and in what order to try its models.
// Kept separate from lib/ai.ts and lib/env.ts so both can import it without a cycle.
import { envValue } from '@/lib/envcore';

export const DEFAULT_OPENROUTER = 'https://openrouter.ai/api/v1';
export const DEFAULT_INCEPTION = 'https://api.inceptionlabs.ai/v1';
/** Mercury ships a small, fast chain: strong reasoner first, then cheaper fallbacks. */
export const INCEPTION_CHAIN = ['mercury-3', 'mercury-2', 'mercury-coder-small'];
const GEMINI_CHAIN = ['gemini-3.5-flash', 'gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest'];

export type AiProvider = {
  /** Stable id for copy and tests. */
  id: 'openrouter' | 'inception' | 'gemini' | 'openai-compatible';
  /** Human name shown in Settings and /api/status. */
  name: string;
  /** Base URL, no trailing slash. */
  base: string;
  key: string;
  /** Primary model first, then fallbacks, de-duplicated. */
  chain: string[];
};

const v = (k: string) => (envValue(k) || '').trim();
const csv = (k: string) => v(k).split(',').map(s => s.trim()).filter(Boolean);
const trimBase = (s: string) => s.replace(/\/+$/, '');
const dedupe = (xs: string[]) => xs.filter((x, i, a) => x && a.indexOf(x) === i);

/** Gemini's OpenAI-compatible endpoint only knows bare gemini-* ids: strip "google/" and drop other vendors' ids. */
export function normModel(model: string | undefined, gemini: boolean) {
  const m = (model || '').trim();
  if (!m) return '';
  if (!gemini) return m;
  const id = m.replace(/^(google|models)\//, '');
  return /^gemini-/.test(id) ? id : '';
}

/**
 * Provider-valid model id, or '' when this provider cannot run it. This is the guard that stops
 * OpenRouter ids (anthropic/claude-*) being sent to Mercury/Gemini, where they only fail and fall
 * back silently — the reason Pro/Max used to run on a weaker model than the copy promised.
 */
export function validModel(providerId: AiProvider['id'], model: string | undefined): string {
  const m = (model || '').trim();
  if (!m) return '';
  if (providerId === 'gemini') return normModel(m, true);
  if (providerId === 'inception') return /^mercury[-/]/.test(m) ? m.replace(/^.*\//, '') : '';
  return m; // openrouter / openai-compatible accept vendor/model ids
}

const TIER_DEFAULTS: Record<AiProvider['id'], Record<'fast' | 'pro' | 'max', string>> = {
  openrouter: { fast: 'google/gemini-2.5-flash', pro: 'anthropic/claude-sonnet-4.5', max: 'anthropic/claude-opus-4.1' },
  inception: { fast: 'mercury-2', pro: 'mercury-3', max: 'mercury-3' },
  gemini: { fast: 'gemini-3.5-flash-lite', pro: 'gemini-2.5-flash', max: 'gemini-3.5-flash' },
  'openai-compatible': { fast: '', pro: '', max: '' },
};

/** Model for a power tier on the ACTIVE provider: env override only when valid for that provider. */
export function tierModel(provider: AiProvider, tier: 'fast' | 'pro' | 'max'): string {
  const env = validModel(provider.id, v(`AI_MODEL_${tier.toUpperCase()}`))
    || (tier === 'pro' ? validModel(provider.id, v('AI_MODEL')) : '');
  return env || TIER_DEFAULTS[provider.id][tier] || provider.chain[0];
}

/**
 * Precedence:
 *  1. An explicit `AI_API_KEY` (with optional `AI_BASE_URL`) always wins — this is the documented path.
 *  2. `INCEPTION_API_KEY` (Mercury) — what the hosted app runs on.
 *  3. `GEMINI_API_KEY` — bare Google AI Studio key against the Gemini OpenAI-compatible endpoint.
 * Returns null when nothing is configured, so callers can show a setup message instead of failing cryptically.
 */
export function aiProvider(): AiProvider | null {
  const explicitKey = v('AI_API_KEY');
  const explicitBase = trimBase(v('AI_BASE_URL'));
  const model = v('AI_MODEL');
  const fallbacks = csv('AI_FALLBACK_MODELS');

  if (explicitKey) {
    const gemini = explicitBase.includes('generativelanguage.googleapis.com');
    const chain = [normModel(model, gemini) || (gemini ? 'gemini-2.5-flash' : 'openai/gpt-4o-mini')];
    chain.push(...fallbacks.map(m => normModel(m, gemini)));
    if (gemini) chain.push(...GEMINI_CHAIN);
    return {
      id: gemini ? 'gemini' : explicitBase ? 'openai-compatible' : 'openrouter',
      name: gemini ? 'Google Gemini' : explicitBase ? 'OpenAI-compatible' : 'OpenRouter',
      base: explicitBase || DEFAULT_OPENROUTER,
      key: explicitKey,
      chain: dedupe(chain),
    };
  }

  const inceptionKey = v('INCEPTION_API_KEY');
  if (inceptionKey) {
    return {
      id: 'inception',
      name: v('INCEPTION_DISPLAY_NAME') || 'Inception Mercury',
      base: trimBase(v('INCEPTION_BASE_URL') || DEFAULT_INCEPTION),
      key: inceptionKey,
      chain: dedupe([validModel('inception', model) || INCEPTION_CHAIN[0], ...fallbacks.map(m => validModel('inception', m)), ...INCEPTION_CHAIN]),
    };
  }

  const geminiKey = v('GEMINI_API_KEY');
  if (geminiKey) {
    return {
      id: 'gemini',
      name: 'Google Gemini',
      base: 'https://generativelanguage.googleapis.com/v1beta/openai',
      key: geminiKey,
      chain: dedupe([normModel(model, true) || 'gemini-2.5-flash', ...fallbacks.map(m => normModel(m, true)), ...GEMINI_CHAIN]),
    };
  }

  return null;
}

/** Safe summary for /api/status and Settings: provider name and model order, never the key or base URL. */
export function aiSummary() {
  const p = aiProvider();
  if (!p) return null;
  return { provider: p.name, primary: p.chain[0], fallbacks: p.chain.slice(1), chain: p.chain };
}

export type AiHealth = { answering: string | null; answeringAt: string | null; checkedAt: number };
const HEALTH_TTL_MS = 5 * 60 * 1000;
let cached: { at: number; result: AiHealth } | null = null;

/**
 * Cheap reachability probe so /api/status can say whether the model actually answers, not just that a key exists.
 * Tries each model in the chain with a 1-token prompt and reports the first that responds. Cached for 5 minutes
 * (a cold start pays one fast round-trip) and never throws: a failed probe just reports null.
 */
export async function aiHealth(): Promise<AiHealth> {
  const p = aiProvider();
  if (!p) return { answering: null, answeringAt: null, checkedAt: 0 };
  if (cached && Date.now() - cached.at < HEALTH_TTL_MS) return cached.result;

  let answering: string | null = null;
  for (const model of p.chain) {
    try {
      const res = await fetch(`${p.base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
      });
      // Any non-auth, non-5xx answer means the provider and key are alive; the body does not matter.
      if (res.ok || (res.status !== 401 && res.status !== 403)) { answering = res.ok ? model : null; }
      if (res.ok) break;
    } catch { /* try the next model */ }
  }

  const result: AiHealth = { answering, answeringAt: answering ? new Date().toISOString() : null, checkedAt: Date.now() };
  cached = { at: Date.now(), result };
  return result;
}
