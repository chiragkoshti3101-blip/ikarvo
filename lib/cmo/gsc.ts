import 'server-only';
import { envValue } from '@/lib/env';
import { googleAccess, googleKeys } from '@/lib/google';
import { analyzeSearchConsole, type Findings } from './seo';

/** Where the UI that fixes a missing Google connection lives. */
export const GOOGLE_CONNECT_URL = '/app?view=integrations';
export const SEARCH_CONSOLE_URL = 'https://search.google.com/search-console';

export type GscState = {
  configured: boolean;
  connected: boolean;
  missing: string[];
  domain: string;
  sites: string[];
  site: string | null;
  googleError: string | null;
  fix: string | null;
};

const day = (d: number) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
const hostOf = (u: string) => u.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/.*$/, '').replace(/^sc-domain:/i, '').toLowerCase();
const siteHost = (site: string) => { if (/^sc-domain:/i.test(site)) return site.slice(10).toLowerCase(); return hostOf(site); };

/** Pick the Search Console property that matches the brand domain (a GSC property can be domain- or URL-prefix-based). */
export function pickSite(sites: string[], domain: string): string | null {
  const d = hostOf(domain); if (!d) return sites[0] ?? null;
  const exact = sites.find(s => siteHost(s) === d);
  if (exact) return exact;
  const suffix = sites.find(s => { const h = siteHost(s); return h && (h.endsWith('.' + d) || d.endsWith('.' + h)); });
  return suffix ?? sites[0] ?? null;
}

export function connectFix(state: Pick<GscState, 'configured' | 'missing' | 'connected' | 'googleError' | 'site'>, domain: string): string {
  if (!state.configured) {
    return `Google Search Console is not configured on this deployment yet. Add ${state.missing.join(', ')} (Google Cloud OAuth client with the Search Console API enabled) in Integrations, then connect Google. Until then this agent cannot read real search data.`;
  }
  if (state.googleError) return `Google is configured but the connection could not be read: ${state.googleError}. Reconnect Google in Integrations.`;
  if (!state.connected) return 'Connect Google Search Console so this agent can read your real queries, pages and impressions instead of guessing. Read-only access; nothing is written to your Google account.';
  if (!state.site) return `Google is connected, but there is no Search Console property matching ${domain || 'your site'}. Add and verify that property in Search Console, then reconnect Google.`;
  return 'Connect Google in Integrations to let the SEO agent read Search Console.';
}

/**
 * Honest connection state for the SEO agent and the chat tool. Never throws: a missing key, a revoked
 * token or a Google API hiccup all come back as `connected:false` with a fix path.
 */
export async function gscState(domain = ''): Promise<GscState> {
  const missing = googleKeys.filter(k => !envValue(k));
  const base: GscState = { configured: missing.length === 0, connected: false, missing, domain, sites: [], site: null, googleError: null, fix: null };
  if (!base.configured) { base.fix = connectFix(base, domain); return base; }
  let token: string | null = null;
  try { token = await googleAccess(); } catch (e) { base.googleError = e instanceof Error ? e.message : String(e); base.fix = connectFix(base, domain); return base; }
  if (!token) { base.fix = connectFix(base, domain); return base; }
  base.connected = true;
  try {
    const r = await fetch('https://www.googleapis.com/webmasters/v3/sites', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    const d = await r.json().catch(() => ({}));
    if (r.ok) base.sites = (Array.isArray(d?.siteEntry) ? d.siteEntry : []).map((s: { siteUrl?: unknown }) => (typeof s?.siteUrl === 'string' ? s.siteUrl : '')).filter(Boolean);
  } catch { /* sites list is optional; the report call reports the real error */ }
  base.site = pickSite(base.sites, domain);
  base.fix = connectFix(base, domain);
  return base;
}

async function g(token: string, url: string, body?: unknown) {
  const r = await fetch(url, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${new URL(url).hostname} ${r.status}: ${d?.error?.message ?? d?.error?.status ?? 'request failed'}`);
  return d;
}

export type GscReport = { site: string; range: { start: string; end: string; previousStart: string; previousEnd: string }; findings: Findings };

/** Read 28 days vs the previous 28 days and turn it into findings. Throws only for real API failures. */
export async function readSearchConsole(token: string, site: string): Promise<GscReport> {
  const q = (body: Record<string, unknown>) => g(token, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, body);
  const [cur, prev, queries, pages, previousQueries, previousPages] = await Promise.all([
    q({ startDate: day(28), endDate: day(1) }),
    q({ startDate: day(56), endDate: day(29) }),
    q({ startDate: day(28), endDate: day(1), dimensions: ['query'], rowLimit: 100 }),
    q({ startDate: day(28), endDate: day(1), dimensions: ['page'], rowLimit: 100 }),
    q({ startDate: day(56), endDate: day(29), dimensions: ['query'], rowLimit: 100 }),
    q({ startDate: day(56), endDate: day(29), dimensions: ['page'], rowLimit: 100 }),
  ]);
  const findings = analyzeSearchConsole({ totals: cur.rows?.[0] ?? null, previousTotals: prev.rows?.[0] ?? null, queries: queries.rows ?? [], pages: pages.rows ?? [], previousQueries: previousQueries.rows ?? [], previousPages: previousPages.rows ?? [] });
  return { site, range: { start: day(28), end: day(1), previousStart: day(56), previousEnd: day(29) }, findings };
}

/** Performance report URL for the property (used as a citable source in chat). */
export function performanceUrl(site: string): string {
  return `${SEARCH_CONSOLE_URL}/performance/search-analytics?resource_id=${encodeURIComponent(site)}`;
}
