import 'server-only';
import { adminClient } from '@/lib/supabase/admin';
import { appUrl, envValue } from '@/lib/env';
import { seal, unseal } from '@/lib/seal';
import type { Actor } from '@/lib/auth';

/**
 * Owner-level OAuth *app* credentials (Google / Meta / Vercel / GitHub), editable from the
 * Integrations page without touching Vercel environment variables.
 *
 * Storage: the existing `settings` table (one row per key, owner-scoped), NOT
 * `user_connections` — that table's migration was never applied to the live project
 * (`user_connections` does not exist there), and this task explicitly must not depend
 * on a new migration. Rows: title `app:GOOGLE_CLIENT_ID` …, plus one `app-owner` row
 * holding the owner's uid/email. Values are AES-256-GCM sealed with SESSION_SECRET
 * before they are written; no endpoint ever returns them.
 *
 * Resolution order for connection code: stored app credential → deployment env.
 */

export type AppProvider = 'google' | 'meta' | 'vercel' | 'github';
export const APP_PROVIDERS: AppProvider[] = ['google', 'meta', 'vercel', 'github'];

type AppMeta = { label: string; keys: string[]; redirect: string; console: string; note: string };
export const APP: Record<AppProvider, AppMeta> = {
  google: {
    label: 'Google (Search Console / GA4 / YouTube)',
    keys: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET'],
    redirect: '/api/google/callback',
    console: 'https://console.cloud.google.com/apis/credentials',
    note: 'Create an OAuth client of type “Web application” in Google Cloud and add the redirect URI shown below.',
  },
  meta: {
    label: 'Meta (Facebook Login / Marketing API)',
    keys: ['META_APP_ID', 'META_APP_SECRET', 'SESSION_SECRET'],
    redirect: '/api/meta/callback',
    console: 'https://developers.facebook.com/apps/',
    note: 'Create a Meta app with Facebook Login, then add the redirect URI shown below to Valid OAuth Redirect URIs.',
  },
  github: {
    label: 'GitHub (OAuth App)',
    keys: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'SESSION_SECRET'],
    redirect: '/api/github/callback',
    console: 'https://github.com/settings/developers',
    note: 'Create a GitHub OAuth App (New OAuth App), set its Authorization callback URL to the redirect URI shown below, and paste the Client ID and Client Secret.',
  },
  vercel: {
    label: 'Vercel (OAuth integration)',
    keys: ['VERCEL_CLIENT_ID', 'VERCEL_CLIENT_SECRET', 'VERCEL_INTEGRATION_SLUG', 'SESSION_SECRET'],
    redirect: '/api/vercel/callback',
    console: 'https://vercel.com/dashboard/integrations',
    note: 'Create a Vercel integration, add the redirect URL shown below, and paste the client id, client secret and integration slug.',
  },
};

/** Keys that can come from the database. SESSION_SECRET must stay in the deployment (it is the sealing key). */
const STORABLE = new Set(Object.values(APP).flatMap(p => p.keys).filter(k => k !== 'SESSION_SECRET'));

const CACHE_MS = 30_000;
let storedCache: { at: number; map: Record<string, string> } | null = null;
let ownerCache: { at: number; row: { id: string; email: string | null } | null } | null = null;

export function clearAppCredCache() { storedCache = null; ownerCache = null; }

/** The owner row in `settings` (title `app-owner`). First successful save claims it. */
async function readOwner(): Promise<{ id: string; email: string | null } | null> {
  if (ownerCache && Date.now() - ownerCache.at < CACHE_MS) return ownerCache.row;
  let row: { id: string; email: string | null } | null = null;
  try {
    const db = adminClient();
    if (db) {
      const { data } = await db.from('settings').select('user_id,data').eq('title', 'app-owner').order('created_at', { ascending: true }).limit(1).maybeSingle();
      if (data) {
        const r = data as { user_id: string; data?: { email?: string } };
        row = { id: r.user_id, email: r.data?.email ?? null };
      }
    }
  } catch { row = null; }
  ownerCache = { at: Date.now(), row };
  return row;
}

/** Stored app credentials for the owner, unsealed. Cached ~30s per instance. */
async function storedAppMap(force = false): Promise<Record<string, string>> {
  if (!force && storedCache && Date.now() - storedCache.at < CACHE_MS) return storedCache.map;
  const map: Record<string, string> = {};
  const owner = await readOwner();
  const envEmail = envValue('APP_OWNER_EMAIL')?.trim().toLowerCase();
  // With APP_OWNER_EMAIL set, only the row that matches that address counts; a
  // squatted `app-owner` row cannot redirect credential lookup.
  const owned = owner && (!envEmail || !owner.email || owner.email.toLowerCase() === envEmail) ? owner : null;
  try {
    const db = adminClient();
    if (db && owned) {
      const { data } = await db.from('settings').select('title,data').eq('user_id', owned.id).like('title', 'app:%');
      for (const r of (data ?? []) as { title: string; data?: { sealed?: string } }[]) {
        const key = r.title.slice(4);
        const value = r.data?.sealed ? unseal<{ v: string }>(r.data.sealed)?.v : undefined;
        if (value) map[key] = value;
      }
    }
  } catch { /* fall back to env */ }
  storedCache = { at: Date.now(), map };
  return map;
}

/** Resolved value for an app credential: stored (owner) first, then deployment env. Never surfaces secrets. */
export async function appCred(key: string): Promise<string> {
  if (envValue('APP_CREDS_DISABLED') === '1') return envValue(key);
  if (!STORABLE.has(key)) return envValue(key);
  const stored = await storedAppMap();
  return stored[key] ?? envValue(key);
}

/** Exact app-credential variable names still missing after stored + env resolution. */
export async function appCredsMissing(keys: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const k of keys) if (!(await appCred(k))) out.push(k);
  return out;
}

export function redirectUri(provider: AppProvider, origin?: string) {
  return `${appUrl(origin)}${APP[provider].redirect}`;
}

export type OwnerState = { owner: boolean; claimable: boolean; ownerEmail: string | null };

const maskEmail = (email: string) => { const [user, domain] = email.split('@'); return domain ? `${user.slice(0, 1)}***@${domain}` : 'workspace owner'; };

/** Who may write app credentials: APP_OWNER_EMAIL match, the claimed owner row, or the first account to save. */
export async function ownerState(actor: Actor | null): Promise<OwnerState> {
  const envEmail = envValue('APP_OWNER_EMAIL')?.trim().toLowerCase();
  const row = await readOwner();
  if (envEmail) {
    const mine = actor?.email?.trim().toLowerCase();
    return { owner: !!mine && mine === envEmail, claimable: false, ownerEmail: maskEmail(envEmail) };
  }
  if (row) return { owner: !!actor && actor.id === row.id && !actor.preview, claimable: false, ownerEmail: row.email ? maskEmail(row.email) : null };
  // No owner claimed yet: the first signed-in account to save becomes the owner.
  return { owner: !!actor && !actor.preview, claimable: true, ownerEmail: null };
}

export type SaveResult = { ok: true; redirectUri: string } | { ok: false; status: number; error: string; setup?: string[] };

const bad = (v: string) => /[\r\n]/.test(v) || /bearer /i.test(v);

/** Values accepted from the owner form, keyed by the environment variable they stand in for. */
export function providerValues(provider: AppProvider, body: Record<string, unknown>): { key: string; value: string }[] {
  const raw: Record<string, unknown> = typeof body.values === 'object' && body.values ? body.values as Record<string, unknown> : {};
  // Client id / secret / slug UI names map to the provider's env names.
  const map: Record<string, string> = {
    GOOGLE_CLIENT_ID: 'clientId', GOOGLE_CLIENT_SECRET: 'clientSecret',
    META_APP_ID: 'clientId', META_APP_SECRET: 'clientSecret',
    VERCEL_CLIENT_ID: 'clientId', VERCEL_CLIENT_SECRET: 'clientSecret', VERCEL_INTEGRATION_SLUG: 'slug',
    GITHUB_CLIENT_ID: 'clientId', GITHUB_CLIENT_SECRET: 'clientSecret',
  };
  return APP[provider].keys.filter(k => STORABLE.has(k)).map(k => ({ key: k, value: String((raw[k] ?? body[k] ?? body[map[k]]) ?? '').trim() }));
}

/** Stores the owner's app credentials for one provider. Only the owner (or first claimer) may write. */
export async function saveAppProvider(actor: Actor, provider: AppProvider, body: Record<string, unknown>, origin?: string): Promise<SaveResult> {
  const st = await ownerState(actor);
  if (!st.owner) return { ok: false, status: 403, error: st.claimable ? 'Sign in to save app credentials.' : `Only the workspace owner can change app credentials. Ask ${st.ownerEmail ?? 'the workspace owner'} to do it.` };
  const values = providerValues(provider, body);
  const missing = values.filter(v => !v.value).map(v => v.key);
  if (missing.length) return { ok: false, status: 400, error: `Missing ${missing.join(', ')}.`, setup: missing };
  for (const v of values) {
    if (v.value.length > 500) return { ok: false, status: 400, error: `${v.key} is too long (max 500 characters).` };
    if (bad(v.value)) return { ok: false, status: 400, error: `${v.key} contains a line break or a bearer prefix; paste only the value itself.` };
  }
  const db = adminClient();
  if (!db) return { ok: false, status: 503, error: 'Saving credentials in the app needs SUPABASE_SERVICE_ROLE_KEY on the server. Set it once, or add the keys to the deployment env instead.', setup: ['SUPABASE_SERVICE_ROLE_KEY', 'NEXT_PUBLIC_SUPABASE_URL'] };
  try {
    if (st.claimable) {
      const { error } = await db.from('settings').insert({ user_id: actor.id, title: 'app-owner', data: { email: actor.email ?? null } });
      if (error) throw new Error(error.message);
      clearAppCredCache();
    }
    const owner = await readOwner();
    if (!owner) throw new Error('Could not record the workspace owner.');
    for (const v of values) {
      const sealed = seal({ v: v.value });
      const { data: existing } = await db.from('settings').select('id').eq('user_id', owner.id).eq('title', `app:${v.key}`).limit(1);
      const id = (existing as { id: string }[] | null)?.[0]?.id;
      const { error } = id
        ? await db.from('settings').update({ data: { sealed }, updated_at: new Date().toISOString() }).eq('id', id)
        : await db.from('settings').insert({ user_id: owner.id, title: `app:${v.key}`, data: { sealed } });
      if (error) throw new Error(error.message);
    }
  } catch (e) {
    return { ok: false, status: 503, error: `Could not store the credentials: ${e instanceof Error ? e.message : String(e)}`, setup: ['SUPABASE_SERVICE_ROLE_KEY'] };
  }
  clearAppCredCache();
  return { ok: true, redirectUri: redirectUri(provider, origin) };
}

/** Removes stored app credentials for one provider; env values (if any) take over again. */
export async function clearAppProvider(actor: Actor, provider: AppProvider, origin?: string): Promise<SaveResult> {
  const st = await ownerState(actor);
  if (!st.owner) return { ok: false, status: 403, error: `Only the workspace owner can change app credentials. Ask ${st.ownerEmail ?? 'the workspace owner'} to do it.` };
  const owner = await readOwner();
  const db = adminClient();
  if (!db) return { ok: false, status: 503, error: 'Removing stored credentials needs SUPABASE_SERVICE_ROLE_KEY on the server.', setup: ['SUPABASE_SERVICE_ROLE_KEY'] };
  if (owner) {
    const keys = APP[provider].keys.filter(k => STORABLE.has(k)).map(k => `app:${k}`);
    const { error } = await db.from('settings').delete().eq('user_id', owner.id).in('title', keys);
    if (error) return { ok: false, status: 503, error: `Could not remove the credentials: ${error.message}` };
  }
  clearAppCredCache();
  return { ok: true, redirectUri: redirectUri(provider, origin) };
}

export type AppCredsState = {
  owner: boolean;
  claimable: boolean;
  ownerEmail: string | null;
  /// Service-role storage is available, so the owner form can persist.
  storage: boolean;
  providers: { provider: AppProvider; label: string; redirectUri: string; console: string; note: string; stored: boolean; configured: boolean; missing: string[]; envOnly: boolean }[];
};

/** Everything the Integrations UI may know: flags and public redirect URIs, never a secret value. */
export async function appCredsState(actor: Actor | null, origin?: string): Promise<AppCredsState> {
  const st = await ownerState(actor);
  // Always read through: a save/remove on another lambda instance must be visible immediately.
  const stored = await storedAppMap(true);
  const storage = !!adminClient();
  const providers: AppCredsState['providers'] = [];
  for (const provider of APP_PROVIDERS) {
    const missing = await appCredsMissing(APP[provider].keys);
    providers.push({
      provider, label: APP[provider].label, redirectUri: redirectUri(provider, origin), console: APP[provider].console, note: APP[provider].note,
      stored: APP[provider].keys.some(k => STORABLE.has(k) && !!stored[k]),
      configured: missing.length === 0,
      missing,
      envOnly: missing.length > 0,
    });
  }
  return { owner: st.owner, claimable: st.claimable, ownerEmail: st.ownerEmail, storage, providers };
}
