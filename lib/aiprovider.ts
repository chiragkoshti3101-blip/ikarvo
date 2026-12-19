// Resolves which OpenAI-compatible chat provider is in use, and in what order to try its models.
// Kept separate from lib/ai.ts and lib/env.ts so both can import it without a cycle.
import { envValue } from '@/lib/envcore';

export const DEFAULT_OPENROUTER = 'https://openrouter.ai/api/v1';
export const DEFAULT_INCEPTION = 'https://api.inceptionlabs.ai/v1';
export const DEFAULT_NVIDIA = 'https://integrate.api.nvidia.com/v1';
/**
 * NVIDIA NIM hosted catalog (build.nvidia.com), OpenAI-compatible. Strong general model first,
 * then a second vendor's model (so one retired id does not take the chain down), then the fast
 * small model. NVIDIA retires catalog ids over time: override with NVIDIA_MODEL /
 * NVIDIA_FALLBACK_MODELS (or AI_MODEL / AI_FALLBACK_MODELS) when the catalog moves.
 */
export const NVIDIA_CHAIN = ['nvidia/nemotron-3-super-120b-a12b', 'openai/gpt-oss-120b', 'nvidia/nemotron-3-nano-30b-a3b'];
/** Mercury ships a small, fast chain: strong reasoner first, then cheaper fallbacks. */
export const INCEPTION_CHAIN = ['mercury-3', 'mercury-2', 'mercury-coder-small'];
const GEMINI_CHAIN = ['gemini-3.5-flash', 'gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest'];

export type AiProvider = {
  /** Stable id for copy and tests. */
  id: 'openrouter' | 'nvidia' | 'inception' | 'gemini' | 'openai-compatible';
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
 * NIM ids are publisher/model, but only for publishers NVIDIA actually hosts. An allowlist (not
 * "any slash") is what stops OpenRouter ids such as anthropic/claude-* or google/gemini-* being
 * sent to NIM to 404. An operator who needs a catalog id outside this list can still force it via
 * NVIDIA_MODEL / NVIDIA_FALLBACK_MODELS, which are trusted as explicit configuration.
 */
const NVIDIA_PUBLISHERS = /^(nvidia|meta|mistralai|deepseek-ai|qwen|microsoft|moonshotai|ibm|upstage|snowflake|databricks|writer|aisingapore|minimaxai|z-ai|stepfun-ai|bytedance)\/[\w.+-]+$/i;
export function nvidiaModel(model: string | undefined): string {
  const m = (model || '').trim().replace(/:online$/, '');
  if (NVIDIA_PUBLISHERS.test(m)) return m;
  if (/^openai\/gpt-oss[\w.+-]*$/i.test(m)) return m; // NIM hosts gpt-oss, not gpt-4o etc.
  if (/^google\/gemma[\w.+-]*$/i.test(m)) return m; // NIM hosts Gemma, not Gemini
  return '';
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
  if (providerId === 'nvidia') return nvidiaModel(m);
  return m; // openrouter / openai-compatible accept vendor/model ids
}

const TIER_DEFAULTS: Record<AiProvider['id'], Record<'fast' | 'pro' | 'max', string>> = {
  openrouter: { fast: 'google/gemini-2.5-flash', pro: 'anthropic/claude-sonnet-4.5', max: 'anthropic/claude-opus-4.1' },
  inception: { fast: 'mercury-2', pro: 'mercury-3', max: 'mercury-3' },
  // Max is the largest Nemotron; chat() falls back to the chain if it is slow/retired.
  nvidia: { fast: 'nvidia/nemotron-3-nano-30b-a3b', pro: 'nvidia/nemotron-3-super-120b-a12b', max: 'nvidia/nemotron-3-ultra-550b-a55b' },
  gemini: { fast: 'gemini-3.5-flash-lite', pro: 'gemini-2.5-flash', max: 'gemini-3.5-flash' },
  'openai-compatible': { fast: '', pro: '', max: '' },
};

/** Model for a power tier on the ACTIVE provider: env override only when valid for that provider. */
export function tierModel(provider: AiProvider, tier: 'fast' | 'pro' | 'max'): string {
  const env = validModel(provider.id, v(`AI_MODEL_${tier.toUpperCase()}`))
    || (tier === 'pro' ? validModel(provider.id, v('AI_MODEL')) : '');
  // An explicitly configured NVIDIA_MODEL is the operator's primary: Pro/Max run it, Fast stays fast.
  const own = provider.id === 'nvidia' && tier !== 'fast' ? v('NVIDIA_MODEL') : '';
  return env || own || TIER_DEFAULTS[provider.id][tier] || provider.chain[0];
}

function nvidiaProvider(key: string, base: string, model: string, fallbacks: string[]): AiProvider {
  // NVIDIA_MODEL / NVIDIA_FALLBACK_MODELS are explicit operator config for this provider, so they
  // are trusted verbatim (self-hosted NIM serves arbitrary ids). Generic AI_MODEL /
  // AI_FALLBACK_MODELS may still hold OpenRouter ids from a previous setup, so those must pass
  // validModel() before they can enter the chain.
  const own = [v('NVIDIA_MODEL'), ...csv('NVIDIA_FALLBACK_MODELS')].filter(Boolean);
  const chain = dedupe([...own, validModel('nvidia', model), ...fallbacks.map(m => validModel('nvidia', m)), ...NVIDIA_CHAIN]);
  return { id: 'nvidia', name: v('NVIDIA_DISPLAY_NAME') || 'NVIDIA NIM', base, key, chain };
}

/**
 * Precedence:
 *  1. An explicit `AI_API_KEY` (with optional `AI_BASE_URL`) always wins — this is the documented path.
 *     An `AI_BASE_URL` on integrate.api.nvidia.com is recognised as NVIDIA NIM, not generic.
 *  2. `NVIDIA_API_KEY` (NVIDIA NIM) — adding it switches the app to NIM; remove it to fall back.
 *  3. `INCEPTION_API_KEY` (Mercury) — what the hosted app runs on today.
 *  4. `GEMINI_API_KEY` — bare Google AI Studio key against the Gemini OpenAI-compatible endpoint.
 * Returns null when nothing is configured, so callers can show a setup message instead of failing cryptically.
 */
export function aiProvider(): AiProvider | null {
  const explicitKey = v('AI_API_KEY');
  const explicitBase = trimBase(v('AI_BASE_URL'));
  const model = v('AI_MODEL');
  const fallbacks = csv('AI_FALLBACK_MODELS');

  if (explicitKey) {
    const gemini = explicitBase.includes('generativelanguage.googleapis.com');
    const nvidia = explicitBase.includes('integrate.api.nvidia.com');
    if (nvidia) return nvidiaProvider(explicitKey, explicitBase, model, fallbacks);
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

  const nvidiaKey = v('NVIDIA_API_KEY');
  if (nvidiaKey) return nvidiaProvider(nvidiaKey, trimBase(v('NVIDIA_BASE_URL')) || DEFAULT_NVIDIA, model, fallbacks);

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
