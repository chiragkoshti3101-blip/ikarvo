import 'server-only';
import { createHmac } from 'node:crypto';
import { unseal } from '@/lib/seal';
import { cred as envValue } from '@/lib/byo';
import { connValue } from '@/lib/conn';
import { googleAccess, googleScopes, YOUTUBE_SCOPE } from '@/lib/google';
import { graph, loadConn } from '@/lib/meta';
import { tiktokToken, tiktokKeys, xAuthHeader, xMode } from '@/lib/tokens';
import { aiHealth } from '@/lib/aiprovider';
import { searchSource, webSearch } from '@/lib/search';
import { type Actor } from '@/lib/auth';

export type GithubSession = { token: string; login: string };
export type VercelSession = { token: string; teamId?: string | null; source: 'oauth' | 'env' };

export async function githubSession() { return unseal<GithubSession>(await connValue('kx_gh')); }

/** OAuth session first, then a pasted personal access token from the workspace credential store. */
export async function githubToken(): Promise<(GithubSession & { source: 'oauth' | 'token' }) | null> {
  const s = await githubSession();
  if (s?.token) return { ...s, source: 'oauth' };
  const t = envValue('GITHUB_TOKEN');
  if (!t) return null;
  const cached = envValue('GITHUB_LOGIN');
  if (cached) return { token: t, login: cached, source: 'token' };
  const r = await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${t}`, Accept: 'application/vnd.github+json', 'User-Agent': 'ikarvo-health' }, cache: 'no-store', signal: AbortSignal.timeout(10000) });
  const d = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (!r.ok) throw new Upstream(providerMessage('GitHub', r.status, d), r.status);
  return { token: t, login: String(d.login ?? ''), source: 'token' };
}
export async function vercelSession(): Promise<VercelSession | null> {
  let s: VercelSession | null = null;
  try { s = unseal<VercelSession>(await connValue('kx_vc')); } catch { s = null; }
  if (s) return s;
  const t = envValue('VERCEL_TOKEN');
  return t ? { token: t, teamId: envValue('VERCEL_TEAM_ID') || null, source: 'env' } : null;
}
export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90) || 'ikarvo-app';

/* ------------------------------------------------------------------------ *
 * Live health checks
 *
 * POST /api/integrations/test exercises the provider itself, never a cached
 * "configured" boolean. Every check is a cheap GET (GitHub /user, Vercel
 * /v2/user, Search Console sites + GA4 accountSummaries, Graph me/accounts,
 * X users/me, LinkedIn userinfo, …). Nothing here writes, posts or spends
 * credits except the search checks, which issue one tiny query.
 * ------------------------------------------------------------------------ */

export type VerifyResult = {
  provider: string;
  ok: boolean;
  /** Human label for the verified account, e.g. "@chirag" or "3 Search Console sites · 1 GA4 property". */
  account: string | null;
  detail: string;
  ms: number;
  /** Exact env keys blocking the check, when the provider is not configured. */
  missing?: string[];
  /** No stored/env credential yet. Not an error: the row should keep its Connect button. */
  notConnected?: boolean;
  /** Upstream HTTP status when the provider rejected the credential. */
  upstreamStatus?: number;
};

type Ctx = { actor: Actor; googleToken?: string | null };
type Check = { account: string | null; detail?: string };

/** Missing configuration, reported to the browser as exact env names (never values). */
class KeysMissing extends Error { constructor(public keys: string[]) { super(`Missing ${keys.join(', ')}.`); } }
class NotConnected extends Error {}
class Upstream extends Error { constructor(message: string, public status: number) { super(message); } }

const need = (...keys: string[]) => { const m = keys.filter(k => !envValue(k)); if (m.length) throw new KeysMissing(m); };

/** Hard deadline so a hung provider can never pin the integrations page. */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => { t = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t)) as Promise<T>;
}

const DEFAULT_MS = 12_000;
async function call(label: string, url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  let r: Response;
  try { r = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(DEFAULT_MS) }); }
  catch (e) { throw new Upstream(`${label} could not be reached${e instanceof Error && /timed out|timeout|abort/i.test(e.message) ? ' before the 12s deadline' : ''}. Check the network and try again.`, 0); }
  const d = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (!r.ok) throw new Upstream(providerMessage(label, r.status, d), r.status);
  return d;
}
function providerMessage(label: string, status: number, d: Record<string, unknown>) {
  const err = d?.error as Record<string, unknown> | string | undefined;
  const msg = typeof err === 'string' ? err
    : (err?.message as string) ?? (d?.error_description as string) ?? (d?.message as string) ?? (d?.description as string) ?? (d?.detail as string);
  const base = msg ? `${label}: ${msg}` : `${label} returned HTTP ${status}.`;
  if (status === 401 || status === 403) return `${base} The credential was rejected (${status}); reconnect or re-issue the key.`;
  if (status === 429) return `${base} Rate limited (429); try again shortly.`;
  return base;
}
const ghostJwt = () => { const [id, secret] = envValue('GHOST_ADMIN_API_KEY').split(':'); const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url'); const now = Math.floor(Date.now() / 1000); const head = b({ alg: 'HS256', typ: 'JWT', kid: id }); const body = b({ iat: now, exp: now + 300, aud: '/admin/' }); return `${head}.${body}.${createHmac('sha256', Buffer.from(secret, 'hex')).update(`${head}.${body}`).digest('base64url')}`; };
const SECRET_KEYS = ['X_ACCESS_TOKEN', 'X_API_SECRET', 'FACEBOOK_PAGE_TOKEN', 'META_ADS_TOKEN', 'THREADS_ACCESS_TOKEN', 'WHATSAPP_TOKEN', 'TIKTOK_ACCESS_TOKEN', 'TIKTOK_REFRESH_TOKEN', 'GHOST_ADMIN_API_KEY', 'REPLICATE_API_TOKEN', 'OPENAI_API_KEY', 'ELEVENLABS_API_KEY', 'SYNTHESIA_API_KEY', 'HEYGEN_API_KEY', 'MEDIUM_TOKEN', 'HUBSPOT_TOKEN', 'WEBFLOW_TOKEN', 'SANITY_TOKEN', 'WIX_API_KEY', 'PERPLEXITY_API_KEY', 'SERPER_API_KEY', 'BRAVE_SEARCH_API_KEY', 'X_BEARER_TOKEN'];
function scrub(s: string) { for (const k of SECRET_KEYS) { const v = envValue(k); if (v && v.length > 5) s = s.split(v).join('[redacted]'); } return s.slice(0, 500); }

const VERIFIERS: Record<string, (c: Ctx) => Promise<Check>> = {
  async github() {
    const s = await githubToken();
    if (!s?.token) throw new NotConnected('GitHub is configured but no account is connected yet. Press Connect, or save a personal access token under "Use your own connection".');
    const r = await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${s.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'ikarvo-health' }, cache: 'no-store', signal: AbortSignal.timeout(DEFAULT_MS) });
    const d = await r.json().catch(() => ({})) as Record<string, unknown>;
    if (!r.ok) throw new Upstream(providerMessage('GitHub', r.status, d), r.status);
    const scopes = r.headers.get('x-oauth-scopes');
    return { account: `@${String(d.login ?? s.login)}`, detail: `${s.source === 'token' ? 'Personal access token' : 'OAuth connection'}; token scopes: ${scopes || 'fine-grained tokens report none'}.` };
  },
  async vercel() {
    const s = await vercelSession();
    if (!s?.token) throw new NotConnected('Vercel is configured but no account is connected yet. Press Connect.');
    const d = await call('Vercel', 'https://api.vercel.com/v2/user', { headers: { Authorization: `Bearer ${s.token}` } });
    const u = (d.user ?? {}) as Record<string, unknown>;
    return { account: String(u.username ?? u.email ?? 'Vercel account'), detail: s.source === 'env' ? 'Using the server VERCEL_TOKEN (single-owner mode).' : 'OAuth connection stored for this user.' };
  },
  async google(c) {
    const token = c.googleToken ?? await withTimeout(googleAccess(), 12_000, 'Google token refresh timed out.');
    if (!token) throw new NotConnected('Google is not connected yet. Press Connect and approve read-only access.');
    const [sites, props] = await Promise.allSettled([
      call('Search Console', 'https://www.googleapis.com/webmasters/v3/sites', { headers: { Authorization: `Bearer ${token}` } }),
      call('GA4 Admin', 'https://analyticsadmin.googleapis.com/v1beta/accountSummaries', { headers: { Authorization: `Bearer ${token}` } }),
    ]);
    const siteList = sites.status === 'fulfilled' ? ((sites.value.siteEntry as unknown[]) ?? []) : [];
    const propList = props.status === 'fulfilled' ? ((props.value.accountSummaries as { propertySummaries?: unknown[] }[]) ?? []).reduce((n, a) => n + (a.propertySummaries?.length ?? 0), 0) : 0;
    const errors = [sites.status === 'rejected' ? scrub((sites.reason as Error).message) : '', props.status === 'rejected' ? scrub((props.reason as Error).message) : ''].filter(Boolean);
    if (sites.status === 'rejected' && props.status === 'rejected') throw new Upstream(`The token refreshed but both read APIs failed. ${errors.join(' ')}`, 0);
    return { account: `${siteList.length} Search Console ${siteList.length === 1 ? 'site' : 'sites'} · ${propList} GA4 ${propList === 1 ? 'property' : 'properties'}`, detail: errors.length ? `Partly working: ${errors.join(' ')}` : 'Read-only access verified against both APIs.' };
  },
  async youtubeUpload(c) {
    const scopes = await googleScopes();
    const token = c.googleToken ?? await withTimeout(googleAccess(), 12_000, 'Google token refresh timed out.');
    if (!token) throw new NotConnected('Connect Google first, then add the YouTube upload scope.');
    if (!scopes.includes(YOUTUBE_SCOPE)) throw new Upstream('Google is connected without the YouTube upload scope. Press Add YouTube to extend the grant.', 0);
    return { account: 'YouTube upload scope', detail: 'Unaudited apps upload as private until Google verifies the app.' };
  },
  async youtubeSearch() {
    need('YOUTUBE_API_KEY');
    const d = await call('YouTube Data API', `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=1&q=ikarvo&key=${encodeURIComponent(envValue('YOUTUBE_API_KEY'))}`);
    return { account: 'YouTube Data API key', detail: `${((d.items as unknown[]) ?? []).length} result(s) returned.` };
  },
  async meta(c) {
    const conn = await loadConn(c.actor);
    if (!conn) throw new NotConnected('Meta Ads is not connected yet. Connect with Facebook in the Paid ads section.');
    const d = await graph<{ name?: string }>(conn.token, 'me', { params: { fields: 'id,name' } });
    const bits = [conn.adAccountName ? `Ad account: ${conn.adAccountName}` : 'No ad account picked', conn.pageName ? `Page: ${conn.pageName}` : 'No Page picked'];
    return { account: conn.userName || d.name || 'Meta account', detail: bits.join(' · ') + '. Access revoked on disconnect.' };
  },
  async x() {
    if (!xMode()) throw new KeysMissing(['X_ACCESS_TOKEN']);
    const url = 'https://api.x.com/2/users/me';
    const d = await call('X API', url, { headers: { Authorization: xAuthHeader('GET', url) } });
    const data = (d.data ?? {}) as Record<string, unknown>;
    return { account: `@${String(data.username ?? 'x-user')}`, detail: xMode() === 'oauth1' ? 'OAuth 1.0a user keys never expire.' : 'OAuth 2.0 user token: expires after 2 hours. Set X_API_KEY, X_API_SECRET, X_ACCESS_SECRET and X_ACCESS_TOKEN for a server publisher.' };
  },
  async linkedin() {
    need('LINKEDIN_ACCESS_TOKEN');
    const d = await call('LinkedIn', 'https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${envValue('LINKEDIN_ACCESS_TOKEN')}` } });
    return { account: String(d.name ?? d.email ?? 'LinkedIn member'), detail: envValue('LINKEDIN_AUTHOR_URN') ? 'Author URN is set; member tokens last 60 days.' : 'LINKEDIN_AUTHOR_URN is not set, so publishing will fail until it is.' };
  },
  async threads() {
    need('THREADS_ACCESS_TOKEN', 'THREADS_USER_ID');
    const url = `https://graph.threads.net/v1.0/me?fields=id,username&access_token=${encodeURIComponent(envValue('THREADS_ACCESS_TOKEN'))}`;
    const d = await call('Threads', url);
    return { account: `@${String(d.username ?? d.id)}`, detail: 'Long-lived Threads token accepted.' };
  },
  async bluesky() {
    need('BLUESKY_HANDLE', 'BLUESKY_APP_PASSWORD');
    const pds = envValue('BLUESKY_PDS') || 'https://bsky.social';
    const d = await call('Bluesky', `${pds}/xrpc/com.atproto.server.createSession`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: envValue('BLUESKY_HANDLE'), password: envValue('BLUESKY_APP_PASSWORD') }) });
    return { account: `@${String(d.handle ?? envValue('BLUESKY_HANDLE'))}`, detail: 'App password accepted (no post was created).' };
  },
  async facebook() {
    need('FACEBOOK_PAGE_ID', 'FACEBOOK_PAGE_TOKEN');
    const d = await graph<{ name?: string; fan_count?: number }>(envValue('FACEBOOK_PAGE_TOKEN'), envValue('FACEBOOK_PAGE_ID'), { params: { fields: 'name,fan_count' } });
    return { account: String(d.name ?? envValue('FACEBOOK_PAGE_ID')), detail: `Page token accepted${typeof d.fan_count === 'number' ? `; ${d.fan_count.toLocaleString()} followers` : ''}.` };
  },
  async instagram() {
    need('INSTAGRAM_USER_ID', 'FACEBOOK_PAGE_TOKEN');
    const d = await graph<{ username?: string; followers_count?: number }>(envValue('FACEBOOK_PAGE_TOKEN'), envValue('INSTAGRAM_USER_ID'), { params: { fields: 'username,followers_count' } });
    return { account: `@${String(d.username ?? envValue('INSTAGRAM_USER_ID'))}`, detail: `Business account reachable${typeof d.followers_count === 'number' ? `; ${d.followers_count.toLocaleString()} followers` : ''}.` };
  },
  async tiktok() {
    const keys = tiktokKeys();
    const haveRefresh = !!envValue('TIKTOK_REFRESH_TOKEN') && !!envValue('TIKTOK_CLIENT_KEY') && !!envValue('TIKTOK_CLIENT_SECRET');
    if (!haveRefresh && !envValue('TIKTOK_ACCESS_TOKEN')) throw new KeysMissing(keys);
    const token = await tiktokToken();
    const d = await call('TikTok', 'https://open.tiktokapis.com/v2/user/info/?fields=display_name,username', { headers: { Authorization: `Bearer ${token}` } });
    const user = ((d.data as Record<string, unknown>)?.user ?? {}) as Record<string, unknown>;
    return { account: `@${String(user.display_name ?? user.username ?? 'tiktok')}`, detail: haveRefresh ? 'Refresh-token mode: the access token is minted on demand.' : 'Raw 24h access token; set the refresh-token trio for automatic renewal.' };
  },
  async telegram() {
    need('TELEGRAM_BOT_TOKEN');
    const d = await call('Telegram', `https://api.telegram.org/bot${envValue('TELEGRAM_BOT_TOKEN')}/getMe`);
    const r = (d.result ?? {}) as Record<string, unknown>;
    return { account: `@${String(r.username ?? 'bot')}`, detail: envValue('TELEGRAM_CHAT_ID') ? 'Bot token and chat id are present. Use Send test to deliver a message.' : 'TELEGRAM_CHAT_ID is missing, so digests cannot be delivered.' };
  },
  async whatsapp() {
    need('WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID');
    const d = await graph<{ verified_name?: string; display_phone_number?: string }>(envValue('WHATSAPP_TOKEN'), envValue('WHATSAPP_PHONE_NUMBER_ID'), { params: { fields: 'verified_name,display_phone_number' } });
    return { account: String(d.verified_name ?? d.display_phone_number ?? 'WhatsApp number'), detail: envValue('WHATSAPP_TO') ? 'Phone number is reachable; test messages can be sent.' : 'WHATSAPP_TO is missing, so test messages have no recipient.' };
  },
  async medium() {
    need('MEDIUM_TOKEN');
    const d = await call('Medium', 'https://api.medium.com/v1/me', { headers: { Authorization: `Bearer ${envValue('MEDIUM_TOKEN')}`, Accept: 'application/json' } });
    const data = (d.data ?? {}) as Record<string, unknown>;
    return { account: `@${String(data.username ?? 'medium')}`, detail: 'Existing integration token accepted. Medium no longer issues new tokens.' };
  },
  async wordpress() {
    need('WORDPRESS_URL', 'WORDPRESS_USER', 'WORDPRESS_APP_PASSWORD');
    const d = await call('WordPress', `${envValue('WORDPRESS_URL').replace(/\/+$/, '')}/wp-json/wp/v2/users/me`, { headers: { Authorization: `Basic ${Buffer.from(`${envValue('WORDPRESS_USER')}:${envValue('WORDPRESS_APP_PASSWORD')}`).toString('base64')}` } });
    return { account: `@${String((d.slug ?? d.name) ?? envValue('WORDPRESS_USER'))}`, detail: 'Application password accepted; posts are created as drafts.' };
  },
  async ghost() {
    need('GHOST_URL', 'GHOST_ADMIN_API_KEY');
    if (!envValue('GHOST_ADMIN_API_KEY').includes(':')) throw new Upstream('GHOST_ADMIN_API_KEY must be the Admin API key in id:secret form.', 0);
    const d = await call('Ghost', `${envValue('GHOST_URL').replace(/\/+$/, '')}/ghost/api/admin/site/`, { headers: { Authorization: `Ghost ${ghostJwt()}`, 'Accept-Version': 'v5.0' } });
    const site = (d.site ?? {}) as Record<string, unknown>;
    return { account: String(site.title ?? new URL(envValue('GHOST_URL')).host), detail: 'Admin API key accepted; posts are created as drafts.' };
  },
  async webflow() {
    need('WEBFLOW_TOKEN');
    const d = await call('Webflow', 'https://api.webflow.com/v2/sites', { headers: { Authorization: `Bearer ${envValue('WEBFLOW_TOKEN')}`, Accept: 'application/json' } });
    const sites = (d.sites as { displayName?: string; shortName?: string }[]) ?? [];
    return { account: sites[0]?.displayName ?? sites[0]?.shortName ?? 'Webflow workspace', detail: envValue('WEBFLOW_COLLECTION_ID') ? `${sites.length} site(s) visible; collection id is set.` : 'WEBFLOW_COLLECTION_ID is missing, so drafts have no destination.' };
  },
  async hubspot() {
    need('HUBSPOT_TOKEN');
    const d = await call('HubSpot', 'https://api.hubapi.com/account-info/v3/details', { headers: { Authorization: `Bearer ${envValue('HUBSPOT_TOKEN')}` } });
    return { account: String(d.companyName ?? d.portalId ?? 'HubSpot portal'), detail: envValue('HUBSPOT_BLOG_ID') ? 'Private app token accepted; blog id is set.' : 'HUBSPOT_BLOG_ID is missing, so drafts have no blog.' };
  },
  async sanity() {
    need('SANITY_PROJECT_ID', 'SANITY_DATASET', 'SANITY_TOKEN');
    const url = `https://${envValue('SANITY_PROJECT_ID')}.api.sanity.io/v2023-08-01/data/query/${envValue('SANITY_DATASET')}?query=${encodeURIComponent('count(*)')}`;
    const d = await call('Sanity', url, { headers: { Authorization: `Bearer ${envValue('SANITY_TOKEN')}` } });
    return { account: `${envValue('SANITY_PROJECT_ID')}/${envValue('SANITY_DATASET')}`, detail: `Token accepted; ${String(d.result ?? 0)} documents visible.` };
  },
  async wix() {
    need('WIX_API_KEY', 'WIX_SITE_ID');
    await call('Wix', 'https://www.wixapis.com/blog/v3/draft-posts?paging.limit=1', { headers: { Authorization: envValue('WIX_API_KEY'), 'wix-site-id': envValue('WIX_SITE_ID') } });
    return { account: envValue('WIX_SITE_ID'), detail: envValue('WIX_MEMBER_ID') ? 'API key accepted; author id is set.' : 'WIX_MEMBER_ID is missing, so drafts have no author.' };
  },
  async elevenlabs() {
    need('ELEVENLABS_API_KEY');
    const d = await call('ElevenLabs', 'https://api.elevenlabs.io/v1/user', { headers: { 'xi-api-key': envValue('ELEVENLABS_API_KEY') } });
    const sub = (d.subscription ?? {}) as Record<string, unknown>;
    return { account: String(d.first_name ?? 'ElevenLabs voice'), detail: `Tier: ${String(sub.tier ?? 'unknown')}${typeof sub.character_limit === 'number' ? `; ${Number(sub.character_count ?? 0).toLocaleString()}/${Number(sub.character_limit).toLocaleString()} characters used.` : '.'}` };
  },
  async openai() {
    need('OPENAI_API_KEY');
    const base = (envValue('OPENAI_BASE_URL') || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const d = await call('OpenAI', `${base}/models`, { headers: { Authorization: `Bearer ${envValue('OPENAI_API_KEY')}` } });
    const models = (d.data as unknown[]) ?? [];
    return { account: 'OpenAI key', detail: `Key accepted; ${models.length} model(s) visible.` };
  },
  async replicate() {
    need('REPLICATE_API_TOKEN');
    const d = await call('Replicate', 'https://api.replicate.com/v1/account', { headers: { Authorization: `Bearer ${envValue('REPLICATE_API_TOKEN')}` } });
    return { account: String(d.username ?? d.name ?? 'Replicate account'), detail: 'Token accepted. Generation costs are billed per call.' };
  },
  async media() {
    if (envValue('REPLICATE_API_TOKEN')) return VERIFIERS.replicate({} as Ctx);
    if (!envValue('FAL_KEY')) throw new KeysMissing(['REPLICATE_API_TOKEN']);
    return { account: 'fal', detail: 'FAL_KEY is present. fal has no account endpoint, so this proves the key is loaded but not that it is valid; the first generation is the real test.' };
  },
  async search() {
    const hits = await webSearch('ikarvo', 3);
    const src = searchSource();
    return { account: { serper: 'Serper (Google results)', brave: 'Brave Search', 'free-web': 'Keyless public search' }[src] ?? src, detail: `${hits.length} result(s) returned.` };
  },
  async serper() {
    need('SERPER_API_KEY');
    const d = await call('Serper', 'https://google.serper.dev/search', { method: 'POST', headers: { 'X-API-KEY': envValue('SERPER_API_KEY'), 'Content-Type': 'application/json' }, body: JSON.stringify({ q: 'ikarvo', num: 1 }) });
    return { account: 'Serper (Google results)', detail: `${((d.organic as unknown[]) ?? []).length} result(s) returned.` };
  },
  async brave() {
    need('BRAVE_SEARCH_API_KEY');
    await call('Brave Search', 'https://api.search.brave.com/res/v1/web/search?q=ikarvo&count=1', { headers: { 'X-Subscription-Token': envValue('BRAVE_SEARCH_API_KEY'), Accept: 'application/json' } });
    return { account: 'Brave Search', detail: 'Key accepted.' };
  },
  async xsearch() {
    need('X_BEARER_TOKEN');
    const d = await call('X API', 'https://api.x.com/2/tweets/search/recent?query=ikarvo&max_results=10', { headers: { Authorization: `Bearer ${envValue('X_BEARER_TOKEN')}` } });
    return { account: 'X API app-only bearer', detail: `${((d.data as unknown[]) ?? []).length} recent post(s) readable.` };
  },
  async reddit() {
    if (envValue('REDDIT_CLIENT_ID') && envValue('REDDIT_CLIENT_SECRET')) {
      await call('Reddit', 'https://www.reddit.com/api/v1/access_token', { method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${envValue('REDDIT_CLIENT_ID')}:${envValue('REDDIT_CLIENT_SECRET')}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'web:ikarvo:1.0 (health check)' }, body: 'grant_type=client_credentials' });
      return { account: 'Reddit app-only OAuth', detail: 'Client credentials accepted.' };
    }
    await call('Reddit', 'https://www.reddit.com/search.json?q=ikarvo&limit=1', { headers: { 'User-Agent': 'web:ikarvo:1.0 (health check)' } });
    return { account: 'Reddit anonymous search', detail: 'Public search allowed right now; Reddit often blocks this. Add REDDIT_CLIENT_ID/SECRET for reliability.' };
  },
  async ai() {
    const h = await aiHealth();
    if (!h.answering) throw new Upstream('No AI provider is reachable. Check INCEPTION_API_KEY / AI_MODEL and provider status.', 0);
    return { account: h.answering, detail: h.answeringAt ? 'Answering the 1-token health probe (cached 5 minutes).' : 'Reachable.' };
  },
};

export const TESTABLE = Object.keys(VERIFIERS);

/** Runs one real provider call. Returns null for an unknown provider. */
export async function verifyIntegration(provider: string, ctx: Ctx): Promise<VerifyResult | null> {
  const fn = VERIFIERS[provider];
  if (!fn) return null;
  const started = Date.now();
  const result = (r: Partial<VerifyResult>): VerifyResult => ({ provider, ok: false, account: null, detail: '', ms: Date.now() - started, ...r });
  try {
    const r = await fn(ctx);
    return result({ ok: true, account: r.account, detail: r.detail ?? '' });
  } catch (e) {
    const err = e as { keys?: string[]; message?: string; status?: number };
    if (Array.isArray(err.keys)) return result({ detail: scrub(err.message ?? ''), missing: err.keys });
    if (e instanceof NotConnected) return result({ detail: e.message, notConnected: true });
    return result({ detail: scrub(err.message ?? 'Health check failed.'), upstreamStatus: typeof err.status === 'number' ? err.status : undefined });
  }
}
