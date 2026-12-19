// Central, server-only view of configuration. Never return secret values from here.
import { envValue } from '@/lib/envcore';
import { aiSummary, aiProvider } from '@/lib/aiprovider';
export { envValue };

const v = envValue;

export function isPreviewMode() {
  // Preview mode skips sign-in and keeps data in the browser. Dev-only unless explicitly allowed.
  if (v('PREVIEW_MODE') !== '1') return false;
  return process.env.NODE_ENV !== 'production' || v('ALLOW_PREVIEW_IN_PRODUCTION') === '1';
}

export function appUrl(fallbackOrigin?: string) {
  return (v('APP_URL') || fallbackOrigin || 'http://localhost:3000').replace(/\/+$/, '');
}

export type FeatureKey = 'supabase' | 'ai' | 'github' | 'vercel' | 'stripe' | 'media' | 'sessions' | 'x' | 'linkedin' | 'wordpress' | 'reddit' | 'google' | 'search' | 'youtube' | 'xsearch' | 'grounded' | 'scheduler' | 'meta';
export type Feature = { ok: boolean; label: string; missing: string[]; note?: string; models?: ReturnType<typeof aiSummary>; answering?: string | null; answeringAt?: string | null };

function need(keys: string[]) { return keys.filter(k => !v(k)); }

export function featureStatus(): Record<FeatureKey, Feature> & { preview: boolean } {
  const supa = need(['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY']);
  const provider = aiProvider();
  const ai = provider ? [] : ['AI_API_KEY or NVIDIA_API_KEY or INCEPTION_API_KEY or GEMINI_API_KEY'];
  const sessions = need(['SESSION_SECRET']);
  const gh = need(['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'SESSION_SECRET']);
  const vercelOAuth = need(['VERCEL_CLIENT_ID', 'VERCEL_CLIENT_SECRET', 'VERCEL_INTEGRATION_SLUG', 'SESSION_SECRET']);
  const vercelToken = !!v('VERCEL_TOKEN');
  const stripe = need(['STRIPE_SECRET_KEY', 'STRIPE_PRICE_ID']);
  const replicate = !!v('REPLICATE_API_TOKEN'); const fal = !!v('FAL_KEY');
  return {
    preview: isPreviewMode(),
    supabase: { ok: !supa.length, label: 'Accounts & sync', missing: supa },
    ai: { ok: !ai.length, label: provider ? `AI generation (${provider.name})` : 'AI generation', missing: ai, models: aiSummary() ?? undefined, note: provider ? `${provider.chain[0]} via ${provider.base}` : undefined },
    sessions: { ok: !sessions.length, label: 'Secure connections', missing: sessions },
    github: { ok: !gh.length, label: 'GitHub push', missing: gh },
    vercel: { ok: !vercelOAuth.length || vercelToken, label: 'Vercel deploy', missing: vercelToken ? [] : vercelOAuth, note: vercelToken && vercelOAuth.length ? 'Using server VERCEL_TOKEN (single-owner mode).' : undefined },
    stripe: { ok: !stripe.length, label: 'Paid plans', missing: stripe, note: v('STRIPE_WEBHOOK_SECRET') && v('SUPABASE_SERVICE_ROLE_KEY') ? undefined : 'Set STRIPE_WEBHOOK_SECRET and SUPABASE_SERVICE_ROLE_KEY so paid plans sync to profiles.' },
    x: { ok: !!v('X_ACCESS_TOKEN'), label: 'Publish to X', missing: need(['X_ACCESS_TOKEN']) },
    linkedin: { ok: !need(['LINKEDIN_ACCESS_TOKEN', 'LINKEDIN_AUTHOR_URN']).length, label: 'Publish to LinkedIn', missing: need(['LINKEDIN_ACCESS_TOKEN', 'LINKEDIN_AUTHOR_URN']) },
    wordpress: { ok: !need(['WORDPRESS_URL', 'WORDPRESS_USER', 'WORDPRESS_APP_PASSWORD']).length, label: 'Publish articles to WordPress', missing: need(['WORDPRESS_URL', 'WORDPRESS_USER', 'WORDPRESS_APP_PASSWORD']) },
    reddit: { ok: true, label: 'Reddit search', missing: [], note: 'Hacker News search needs no key; Reddit falls back to anonymous search, which Reddit often blocks.' },
    google: { ok: !need(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET']).length, label: 'Google Search Console & Analytics', missing: need(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET']) },
    search: { ok: true, label: 'Web search (backlink finder)', missing: [], note: v('BRAVE_SEARCH_API_KEY') || v('SERPER_API_KEY') ? 'Paid search API' : 'Free public web search (add BRAVE_SEARCH_API_KEY for higher volume)' },
    youtube: { ok: !!v('YOUTUBE_API_KEY'), label: 'YouTube creator search', missing: need(['YOUTUBE_API_KEY']) },
    xsearch: { ok: !!v('X_BEARER_TOKEN'), label: 'X creator search', missing: need(['X_BEARER_TOKEN']) },
    // Grounded visibility works on any configured provider: Perplexity Sonar, OpenRouter :online,
    // or live web results fed to the model (NVIDIA NIM / Mercury / Gemini). See visibility route.
    grounded: { ok: !!v('PERPLEXITY_API_KEY') || !!provider, label: 'Search-grounded AI visibility', missing: v('PERPLEXITY_API_KEY') || provider ? [] : ['PERPLEXITY_API_KEY or an AI provider key'], note: v('PERPLEXITY_API_KEY') ? 'Perplexity Sonar' : provider?.id === 'openrouter' ? 'OpenRouter :online' : provider ? `${provider.name} + live web search` : undefined },
    scheduler: { ok: !need(['CRON_SECRET', 'SCHEDULER_OWNER_USER_ID', 'SUPABASE_SERVICE_ROLE_KEY']).length, label: 'Scheduled publishing', missing: need(['CRON_SECRET', 'SCHEDULER_OWNER_USER_ID', 'SUPABASE_SERVICE_ROLE_KEY']), note: 'Runs /api/cron/publish daily on Vercel Cron (vercel.json).' },
    meta: { ok: !need(['META_APP_ID', 'META_APP_SECRET', 'SESSION_SECRET']).length, label: 'Meta Ads', missing: need(['META_APP_ID', 'META_APP_SECRET', 'SESSION_SECRET']) },
    media: { ok: replicate || fal, label: 'AI image & video', missing: replicate || fal ? [] : ['REPLICATE_API_TOKEN or FAL_KEY'], note: replicate ? 'Provider: Replicate' : fal ? 'Provider: fal' : undefined },
  };
}
