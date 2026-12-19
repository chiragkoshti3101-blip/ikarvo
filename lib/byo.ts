import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { envValue } from '@/lib/env';
import { seal, unseal } from '@/lib/seal';
import type { Actor } from '@/lib/auth';

/**
 * Per-workspace "bring your own" credentials for providers that issue simple API
 * tokens (WordPress, Ghost, Webflow, Bluesky, Telegram, …. OAuth providers keep their
 * existing OAuth flow; this file only covers token/URL based integrations).
 *
 * Storage: the actor's own rows in the existing `settings` table (title `byo:<provider>`),
 * sealed with SESSION_SECRET. The table already exists in the live Supabase project, so
 * no schema migration is needed. Rows are RLS-scoped to their owner.
 *
 * Resolution order at call time: the actor's stored BYO values → deployment env. The
 * active values are loaded once per request into an AsyncLocalStorage context, so the
 * existing synchronous `envValue(key)` call sites in the publishers, notifier and
 * health-check helpers only need to call `cred(key)` instead.
 */

export type ByoField = {
  /** Field name shown in the form and accepted by the API. */
  name: string;
  /** Environment variable this field stands in for (also the key used for resolution). */
  env: string;
  label: string;
  secret?: boolean;
  url?: boolean;
  optional?: boolean;
  hint?: string;
};
export type ByoProvider = { id: string; label: string; note: string; atLeastOne?: boolean; fields: ByoField[] };

const f = (name: string, label: string, extra: Partial<ByoField> = {}): ByoField => ({ name, env: name, label, ...extra });

export const BYO: Record<string, ByoProvider> = {
  wordpress: { id: 'wordpress', label: 'WordPress (self-hosted or WordPress.com)', note: 'Use an Application Password, not your login password.', fields: [
    f('WORDPRESS_URL', 'Site URL', { url: true, hint: 'https://yourblog.com' }),
    f('WORDPRESS_USER', 'Username'),
    f('WORDPRESS_APP_PASSWORD', 'Application password', { secret: true }),
  ] },
  ghost: { id: 'ghost', label: 'Ghost', note: 'Admin API key looks like id:secret — paste the whole value.', fields: [
    f('GHOST_URL', 'Site URL', { url: true, hint: 'https://yourblog.com' }),
    f('GHOST_ADMIN_KEY', 'Admin API key (id:secret)', { secret: true, env: 'GHOST_ADMIN_API_KEY' }),
  ] },
  webflow: { id: 'webflow', label: 'Webflow', note: 'Create a site API token with CMS write scope.', fields: [
    f('WEBFLOW_TOKEN', 'API token', { secret: true }),
    f('WEBFLOW_COLLECTION_ID', 'CMS collection id'),
  ] },
  sanity: { id: 'sanity', label: 'Sanity', note: 'Use a token with Editor (or higher) access.', fields: [
    f('SANITY_PROJECT_ID', 'Project id'),
    f('SANITY_DATASET', 'Dataset', { hint: 'production' }),
    f('SANITY_TOKEN', 'API token', { secret: true }),
  ] },
  hubspot: { id: 'hubspot', label: 'HubSpot', note: 'Private-app token with blog write scope.', fields: [
    f('HUBSPOT_TOKEN', 'Private app token', { secret: true }),
    f('HUBSPOT_BLOG_ID', 'Blog id'),
  ] },
  wix: { id: 'wix', label: 'Wix Blog', note: 'Wix API key plus the site and member ids from the Wix dashboard.', fields: [
    f('WIX_API_KEY', 'API key', { secret: true }),
    f('WIX_SITE_ID', 'Site id'),
    f('WIX_MEMBER_ID', 'Member id'),
  ] },
  medium: { id: 'medium', label: 'Medium', note: 'Medium stopped issuing new integration tokens; an existing token still works.', fields: [
    f('MEDIUM_TOKEN', 'Integration token', { secret: true }),
  ] },
  bluesky: { id: 'bluesky', label: 'Bluesky', note: 'Create an App Password in Bluesky settings (not your account password).', fields: [
    f('BLUESKY_HANDLE', 'Handle', { hint: 'name.bsky.social' }),
    f('BLUESKY_APP_PASSWORD', 'App password', { secret: true }),
  ] },
  telegram: { id: 'telegram', label: 'Telegram', note: 'Message @BotFather to create a bot, then start a chat with it to get your chat id.', fields: [
    f('TELEGRAM_BOT_TOKEN', 'Bot token', { secret: true }),
    f('TELEGRAM_CHAT_ID', 'Chat id', { hint: 'e.g. 123456789' }),
  ] },
  whatsapp: { id: 'whatsapp', label: 'WhatsApp (Cloud API)', note: 'The recipient number (WHATSAPP_TO) is a deployment setting; the token and phone id can live here.', fields: [
    f('WHATSAPP_TOKEN', 'Access token', { secret: true }),
    f('WHATSAPP_PHONE_ID', 'Phone number id', { env: 'WHATSAPP_PHONE_NUMBER_ID' }),
  ] },
  x: { id: 'x', label: 'X (Twitter)', note: 'OAuth 1.0a user keys never expire. The client id/secret are optional but make the signature more reliable.', fields: [
    f('X_ACCESS_TOKEN', 'Access token', { secret: true }),
    f('X_ACCESS_SECRET', 'Access token secret', { secret: true }),
    f('X_CLIENT_ID', 'API key / client id', { secret: true, env: 'X_API_KEY', optional: true }),
    f('X_CLIENT_SECRET', 'API secret / client secret', { secret: true, env: 'X_API_SECRET', optional: true }),
  ] },
  vercel: { id: 'vercel', label: 'Vercel', note: 'A personal access token can deploy without the OAuth integration.', fields: [
    f('VERCEL_TOKEN', 'Personal access token', { secret: true }),
  ] },
  elevenlabs: { id: 'elevenlabs', label: 'ElevenLabs', note: 'Used for voiceover generation.', fields: [
    f('ELEVENLABS_API_KEY', 'API key', { secret: true }),
  ] },
  openai: { id: 'openai', label: 'OpenAI', note: 'Used for image and text generation fallbacks.', fields: [
    f('OPENAI_API_KEY', 'API key', { secret: true }),
  ] },
  replicate: { id: 'replicate', label: 'Replicate', note: 'Used for image and video generation.', fields: [
    f('REPLICATE_API_TOKEN', 'API token', { secret: true }),
  ] },
  media: { id: 'media', label: 'AI image & video', note: 'Save either a Replicate token or a fal key; one provider is enough.', atLeastOne: true, fields: [
    f('REPLICATE_API_TOKEN', 'Replicate token', { secret: true, optional: true }),
    f('FAL_KEY', 'fal key', { secret: true, optional: true }),
  ] },
  github: { id: 'github', label: 'GitHub', note: 'A personal access token (repo / contents and pull-requests write) works without the OAuth app. Fine-grained tokens need the repo selected.', fields: [
    f('GITHUB_TOKEN', 'Personal access token', { secret: true }),
    f('GITHUB_LOGIN', 'GitHub username', { optional: true, hint: 'Zeus-Chirag' }),
  ] },
  linkedin: { id: 'linkedin', label: 'LinkedIn', note: 'Paste a member access token (w_member_social) and your author URN.', fields: [
    f('LINKEDIN_ACCESS_TOKEN', 'Access token', { secret: true }),
    f('LINKEDIN_AUTHOR_URN', 'Author URN', { hint: 'urn:li:person:abc123' }),
  ] },
  facebook: { id: 'facebook', label: 'Facebook Page', note: 'A long-lived Page access token posts to the page directly.', fields: [
    f('FACEBOOK_PAGE_ID', 'Page id'),
    f('FACEBOOK_PAGE_TOKEN', 'Page access token', { secret: true }),
  ] },
  instagram: { id: 'instagram', label: 'Instagram', note: 'Instagram publishes through the linked Facebook Page token.', fields: [
    f('INSTAGRAM_USER_ID', 'Instagram user id'),
    f('FACEBOOK_PAGE_TOKEN', 'Page access token', { secret: true }),
  ] },
  tiktok: { id: 'tiktok', label: 'TikTok', note: 'A raw access token works for about 24h; add the refresh trio to auto-renew (client key, secret, refresh token).', fields: [
    f('TIKTOK_ACCESS_TOKEN', 'Access token', { secret: true }),
    f('TIKTOK_CLIENT_KEY', 'Client key', { optional: true }),
    f('TIKTOK_CLIENT_SECRET', 'Client secret', { secret: true, optional: true }),
    f('TIKTOK_REFRESH_TOKEN', 'Refresh token', { secret: true, optional: true }),
  ] },
  search: { id: 'search', label: 'Web search (backlink finder)', note: 'Either search API raises the quota above the keyless public fallback.', atLeastOne: true, fields: [
    f('SERPER_API_KEY', 'Serper API key', { secret: true, optional: true }),
    f('BRAVE_SEARCH_API_KEY', 'Brave Search API key', { secret: true, optional: true }),
  ] },
};
export const BYO_IDS = Object.keys(BYO);

/** Client-safe metadata (labels only — never values). */
export const BYO_SCHEMA = Object.fromEntries(BYO_IDS.map(id => [id, {
  id, label: BYO[id].label, note: BYO[id].note, atLeastOne: !!BYO[id].atLeastOne,
  fields: BYO[id].fields.map(({ name, label, secret, url, optional, hint }) => ({ name, label, secret: !!secret, url: !!url, optional: !!optional, hint })),
}]));

type Ctx = { values: Record<string, string>; providers: string[]; envFallback?: boolean };
const EMPTY: Ctx = { values: {}, providers: [] };
const als = new AsyncLocalStorage<Ctx>();

/** Resolved value: the actor's stored BYO credential for this key, else the deployment env ('' when unset). */
export function cred(key: string): string {
  const ctx = als.getStore(); const v = ctx?.values[key];
  if (v !== undefined && v !== '') return v;
  // Deployment-env credentials belong to the owner: never lend them to other signed-in users.
  return !ctx || ctx.envFallback ? envValue(key) : '';
}

/** Provider ids the current actor has saved BYO credentials for (inside a withActorCreds context). */
export function byoSaved(): string[] { return [...(als.getStore()?.providers ?? [])]; }

/** True when a BYO value (not the deployment env) is answering for this key. */
export function byoActive(key: string): boolean {
  const v = als.getStore()?.values[key];
  return v !== undefined && v !== '';
}

async function loadByo(actor: Actor | null): Promise<Ctx> {
  if (!actor?.supabase) return EMPTY;
  const { data } = await actor.supabase.from('settings').select('title,data').like('title', 'byo:%');
  const values: Record<string, string> = {};
  const providers: string[] = [];
  for (const row of (data ?? []) as { title: string; data?: { sealed?: string } }[]) {
    const id = row.title.slice(4); const p = BYO[id]; if (!p) continue;
    const parsed = row.data?.sealed ? unseal<{ fields?: Record<string, string> }>(row.data.sealed) : null;
    if (!parsed?.fields) continue;
    providers.push(id);
    for (const field of p.fields) { const v = parsed.fields[field.name]; if (v) values[field.env] = v; }
  }
  return { values, providers };
}

/** Runs `fn` with the actor's stored BYO credentials visible to `cred()`/`envValue` call sites. */
export async function withActorCreds<T>(actor: Actor | null, fn: () => Promise<T>): Promise<T> {
  const ctx = await loadByo(actor).catch(() => EMPTY);
  const ownerEmail = envValue('APP_OWNER_EMAIL').toLowerCase();
  ctx.envFallback = !actor || actor.preview || (!!ownerEmail && actor.email?.toLowerCase() === ownerEmail);
  return als.run(ctx, fn);
}

/** Reads the actor's saved providers without entering a resolution context. */
export async function byoState(actor: Actor | null): Promise<{ saved: string[]; supported: string[]; schema: typeof BYO_SCHEMA }> {
  const ctx = await loadByo(actor).catch(() => EMPTY);
  return { saved: ctx.providers, supported: BYO_IDS, schema: BYO_SCHEMA };
}

export type SaveByoResult = { ok: true } | { ok: false; status: number; error: string; fields?: string[] };

/** Validates + seals one provider credential set for this actor. Stored values are never returned. */
export async function saveByo(actor: Actor, provider: string, fields: Record<string, unknown>): Promise<SaveByoResult> {
  const p = BYO[provider];
  if (!p) return { ok: false, status: 400, error: `Unknown provider "${provider}". Supported: ${BYO_IDS.join(', ')}.` };
  if (!actor.supabase) return { ok: false, status: 400, error: 'Preview mode has no database. Sign in on the deployed app to save a personal connection.' };
  const clean: Record<string, string> = {};
  const problems: string[] = [];
  for (const field of p.fields) {
    const raw = fields?.[field.name] ?? fields?.[field.env];
    if (raw === undefined || raw === null || String(raw).trim() === '') { if (!field.optional) problems.push(field.name); continue; }
    const val = String(raw).trim();
    if (val.length > 2000 || /[\r\n]/.test(val) || /bearer /i.test(val)) { problems.push(field.name); continue; }
    if (field.url) { try { const u = new URL(val); const host = u.hostname.toLowerCase();
      if (u.protocol !== 'https:' || u.username || u.password || host === 'localhost' || /\.(local|internal)$/.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) { problems.push(field.name); continue; } } catch { problems.push(field.name); continue; } }
    if (/_ID$|_DATASET$/.test(field.name) && !/^[A-Za-z0-9_-]+$/.test(val)) { problems.push(field.name); continue; }
    clean[field.name] = val;
  }
  if (problems.length) return { ok: false, status: 400, error: `Check ${[...new Set(problems)].join(', ')}: required fields cannot be empty, URLs must start with http(s)://, and values cannot contain line breaks.`, fields: [...new Set(problems)] };
  if (p.atLeastOne && !p.fields.some(field => clean[field.name])) return { ok: false, status: 400, error: `Enter at least one of ${p.fields.map(field => field.label).join(' or ')}.` };
  const sealed = seal({ fields: clean });
  const title = `byo:${provider}`;
  try {
    const { data: existing, error: readErr } = await actor.supabase.from('settings').select('id').eq('title', title).limit(1);
    if (readErr) return { ok: false, status: 503, error: `Could not read stored credentials: ${readErr.message}` };
    const id = (existing as { id: string }[] | null)?.[0]?.id;
    const { error } = id
      ? await actor.supabase.from('settings').update({ data: { sealed }, updated_at: new Date().toISOString() }).eq('id', id)
      : await actor.supabase.from('settings').insert({ user_id: actor.id, title, data: { sealed } });
    if (error) return { ok: false, status: 503, error: `Could not store the credentials: ${error.message}` };
  } catch (e) {
    return { ok: false, status: 503, error: `Could not store the credentials: ${e instanceof Error ? e.message : String(e)}` };
  }
  return { ok: true };
}

/** Removes the actor's BYO credentials for one provider; deployment env takes over again. */
export async function deleteByo(actor: Actor, provider: string): Promise<SaveByoResult> {
  const p = BYO[provider];
  if (!p) return { ok: false, status: 400, error: `Unknown provider "${provider}". Supported: ${BYO_IDS.join(', ')}.` };
  if (!actor.supabase) return { ok: false, status: 400, error: 'Preview mode has no database.' };
  const { error } = await actor.supabase.from('settings').delete().eq('title', `byo:${provider}`);
  if (error) return { ok: false, status: 503, error: `Could not remove the credentials: ${error.message}` };
  return { ok: true };
}
