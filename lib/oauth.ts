import 'server-only';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import type { NextResponse } from 'next/server';
import { appUrl, envValue } from '@/lib/env';
import { appCred } from '@/lib/appcreds';
import { seal, unseal, cookieOpts } from '@/lib/seal';
import { adminClient } from '@/lib/supabase/admin';
import type { Actor } from '@/lib/auth';

/**
 * One-click OAuth for the social publishers (X, LinkedIn, Threads, Meta Page/Instagram,
 * TikTok; YouTube rides the existing Google grant). This mirrors the GitHub/Vercel/Google
 * pattern already in the repo:
 *   connect  → state (+ PKCE for X) in a short-lived httpOnly cookie, redirect to provider
 *   callback → verify state + signed-in actor, exchange code server-side, fetch the account
 *   storage  → AES-256-GCM sealed record in the user's own `settings` row
 *              (title `conn:oauth:<provider>`, RLS owner-only) + httpOnly cookie cache.
 *              `lib/conn.ts` only knows github/vercel/google, so the store lives here.
 *   publish  → `oauthConn()` returns a fresh access token (refreshing X/TikTok/Threads),
 *              falling back to the existing env/BYO tokens in lib/publishers.ts.
 *
 * App credentials are deployment env (X_CLIENT_ID, LINKEDIN_CLIENT_ID, THREADS_APP_ID,
 * TIKTOK_CLIENT_KEY, …). Meta social reuses META_APP_ID/SECRET and YouTube reuses the
 * Google client, both resolvable from the owner's in-app app-credentials form
 * (lib/appcreds.ts). Nothing here invents a connection: a provider with no app
 * credentials reports the exact missing variable names, and scopes that still need
 * provider app review are called out in `review`.
 */

export type OAuthProvider = 'x' | 'linkedin' | 'threads' | 'meta-social' | 'tiktok' | 'youtube';
export const OAUTH_PROVIDERS: OAuthProvider[] = ['x', 'linkedin', 'threads', 'meta-social', 'tiktok', 'youtube'];
export const isOAuthProvider = (p: string): p is OAuthProvider => (OAUTH_PROVIDERS as string[]).includes(p);

/** Publisher channel → OAuth provider that can supply its token. */
export const CHANNEL_OAUTH: Record<string, OAuthProvider> = {
  x: 'x', linkedin: 'linkedin', threads: 'threads', facebook: 'meta-social', instagram: 'meta-social', tiktok: 'tiktok',
};

export type MetaPage = { id: string; name: string; token: string; igId?: string; igUsername?: string };
export type OAuthConn = {
  /** Ikarvo user id that owns this grant (cookie cache must never cross accounts) */
  ownerId?: string;
  accessToken: string;
  refreshToken?: string;
  /** epoch ms when accessToken stops working (undefined = provider did not say / long-lived) */
  expiresAt?: number;
  /** epoch ms the current access token was issued (Threads refresh needs >24h age) */
  issuedAt: number;
  scopes: string[];
  accountId?: string;
  accountLabel?: string;
  /** LinkedIn author URN / Threads user id / TikTok open_id, ready for the publisher */
  authorId?: string;
  /** meta-social only: Pages the user granted, with their Page tokens (sealed at rest) */
  pages?: MetaPage[];
  pageId?: string;
};

type ProviderDef = {
  label: string;
  /** env/app-credential names that must exist before Connect can start */
  appKeys: string[];
  scopes: () => string[];
  console: string;
  /** Honest app-review / audit reality for this provider. */
  review: string;
};

const tiktokScopes = () => (envValue('TIKTOK_SCOPES') || 'user.info.basic,video.upload').split(',').map(s => s.trim()).filter(Boolean);

export const OAUTH: Record<OAuthProvider, ProviderDef> = {
  x: {
    label: 'X',
    // X_CLIENT_SECRET is optional: a public client works with PKCE alone. A confidential
    // client must also send it (Basic auth) at the token endpoint, which we do when set.
    appKeys: ['X_CLIENT_ID', 'SESSION_SECRET'],
    scopes: () => ['tweet.read', 'tweet.write', 'users.read', 'offline.access'],
    console: 'https://developer.x.com/en/portal/dashboard',
    review: 'Posting needs an X developer app with write access on a paid API tier; free-tier apps are read/limited-write only.',
  },
  linkedin: {
    label: 'LinkedIn',
    appKeys: ['LINKEDIN_CLIENT_ID', 'LINKEDIN_CLIENT_SECRET', 'SESSION_SECRET'],
    scopes: () => ['openid', 'profile', 'w_member_social'],
    console: 'https://www.linkedin.com/developers/apps',
    review: 'w_member_social comes with the "Share on LinkedIn" product; member tokens last ~60 days and LinkedIn only issues refresh tokens to approved partners, so reconnect when it expires.',
  },
  threads: {
    label: 'Threads',
    appKeys: ['THREADS_APP_ID', 'THREADS_APP_SECRET', 'SESSION_SECRET'],
    scopes: () => ['threads_basic', 'threads_content_publish'],
    console: 'https://developers.facebook.com/apps/',
    review: 'Uses the Threads App ID/Secret from the Meta app\'s Threads use case (not the Facebook app id). Until Meta app review approves threads_content_publish, only accounts with a role/tester invite on the app can connect.',
  },
  'meta-social': {
    label: 'Facebook Page + Instagram',
    appKeys: ['META_APP_ID', 'META_APP_SECRET', 'SESSION_SECRET'],
    scopes: () => ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish'],
    console: 'https://developers.facebook.com/apps/',
    review: 'Separate from the Meta Ads connection (different scopes). pages_manage_posts and instagram_content_publish need Meta App Review before people without a role on the app can connect; Instagram must be a professional account linked to the Page.',
  },
  tiktok: {
    label: 'TikTok',
    appKeys: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'SESSION_SECRET'],
    scopes: tiktokScopes,
    console: 'https://developers.tiktok.com/apps/',
    review: 'Login Kit + Content Posting API must be added to the TikTok app with the scopes approved. Default scopes are user.info.basic,video.upload (draft/inbox upload); direct posting needs the video.publish scope added to TIKTOK_SCOPES after TikTok approves it, and unaudited apps can only post SELF_ONLY.',
  },
  youtube: {
    label: 'YouTube',
    appKeys: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET'],
    scopes: () => ['https://www.googleapis.com/auth/youtube.upload'],
    console: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com',
    review: 'Rides the Google connection (incremental consent adds youtube.upload). Apps that have not passed the YouTube API audit can only upload private videos.',
  },
};

/** App credential value: owner-stored app credentials first (Meta/Google), then env. */
async function cred(key: string): Promise<string> {
  return (await appCred(key).catch(() => '')) || envValue(key);
}
export async function oauthMissing(p: OAuthProvider): Promise<string[]> {
  const out: string[] = [];
  for (const k of OAUTH[p].appKeys) if (!(await cred(k))) out.push(k);
  return out;
}
export const oauthRedirectUri = (p: OAuthProvider, origin?: string) =>
  p === 'youtube' ? `${appUrl(origin)}/api/google/callback` : `${appUrl(origin)}/api/oauth/${p}/callback`;
export const oauthConnectUrl = (p: OAuthProvider) =>
  p === 'youtube' ? '/api/google/connect?youtube=1&back=integrations' : `/api/oauth/${p}/connect`;

// --------------------------------------------------------------------------- store
const cookieName = (p: OAuthProvider) => `kx_oauth_${p.replace('-', '_')}`;
const rowTitle = (p: OAuthProvider) => `conn:oauth:${p}`;
type Loaded = { conn: OAuthConn; ownerId: string | null; from: 'cookie' | 'db' | 'scheduler' };

async function readRow(sb: NonNullable<Actor['supabase']>, p: OAuthProvider): Promise<OAuthConn | null> {
  const { data } = await sb.from('settings').select('data').eq('title', rowTitle(p)).maybeSingle();
  const sealed = (data as { data?: { sealed?: string } } | null)?.data?.sealed;
  return sealed ? unseal<OAuthConn>(sealed) : null;
}

/**
 * Load the sealed connection. With an actor: their cookie cache, then their own row.
 * Without an actor (the cron scheduler, which cannot carry cookies): the scheduler
 * owner's row via the service role — the same single-owner rule /api/cron/publish uses.
 * An actor never receives another user's token.
 */
async function load(p: OAuthProvider, actor?: Actor | null): Promise<Loaded | null> {
  if (p === 'youtube') return null; // Google grant lives in lib/google.ts
  if (actor) {
    try {
      const c = unseal<OAuthConn>((await cookies()).get(cookieName(p))?.value);
      if (c?.accessToken && (!c.ownerId || c.ownerId === actor.id)) return { conn: c, ownerId: actor.preview ? null : actor.id, from: 'cookie' };
    } catch { /* no request cookie jar (cron) */ }
    if (actor.supabase) {
      const conn = await readRow(actor.supabase, p).catch(() => null);
      if (conn?.accessToken) return { conn, ownerId: actor.id, from: 'db' };
    }
    return null;
  }
  const owner = envValue('SCHEDULER_OWNER_USER_ID'); const db = adminClient();
  if (!owner || !db) return null;
  const { data } = await db.from('settings').select('data').eq('user_id', owner).eq('title', rowTitle(p)).maybeSingle();
  const sealed = (data as { data?: { sealed?: string } } | null)?.data?.sealed;
  const conn = sealed ? unseal<OAuthConn>(sealed) : null;
  return conn?.accessToken ? { conn, ownerId: owner, from: 'scheduler' } : null;
}

async function persist(p: OAuthProvider, conn: OAuthConn, actor: Actor | null, ownerId: string | null, res?: NextResponse) {
  const sealed = seal(conn);
  if (res) res.cookies.set(cookieName(p), sealed, cookieOpts);
  else { try { (await cookies()).set(cookieName(p), sealed, cookieOpts); } catch { /* read-only context; DB row still updated */ } }
  const sb = actor?.supabase ?? (ownerId ? adminClient() : null);
  const uid = actor && !actor.preview ? actor.id : ownerId;
  if (!sb || !uid) return; // preview mode: cookie only
  try {
    const { data: existing } = await sb.from('settings').select('id').eq('user_id', uid).eq('title', rowTitle(p)).limit(1);
    const id = (existing as { id: string }[] | null)?.[0]?.id;
    if (id) await sb.from('settings').update({ data: { sealed, label: conn.accountLabel ?? null }, updated_at: new Date().toISOString() }).eq('id', id);
    else await sb.from('settings').insert({ user_id: uid, title: rowTitle(p), data: { sealed, label: conn.accountLabel ?? null } });
  } catch { /* cookie still carries the connection for this browser */ }
}

async function drop(p: OAuthProvider, actor: Actor, res?: NextResponse) {
  if (res) res.cookies.delete(cookieName(p));
  else { try { (await cookies()).delete(cookieName(p)); } catch { /* ignore */ } }
  if (actor.supabase) { try { await actor.supabase.from('settings').delete().eq('title', rowTitle(p)); } catch { /* ignore */ } }
}

// --------------------------------------------------------------------------- http helpers
async function form(url: string, body: Record<string, string>, headers: Record<string, string> = {}) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body), cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  const d = await r.json().catch(() => ({})) as Record<string, unknown>;
  return { ok: r.ok, status: r.status, d };
}
async function getJson(url: string, headers: Record<string, string> = {}) {
  const r = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  const d = await r.json().catch(() => ({})) as Record<string, unknown>;
  return { ok: r.ok, status: r.status, d };
}
const errOf = (d: Record<string, unknown>, status: number) =>
  String((d.error_description as string) || (typeof d.error === 'string' ? d.error : (d.error as { message?: string })?.message) || `HTTP ${status}`);
const basic = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;
const GRAPH = () => envValue('META_GRAPH_VERSION') || 'v26.0';

// --------------------------------------------------------------------------- connect
export type Pending = { state: string; verifier?: string; actorId: string; exp: number };
export const stateCookie = (p: OAuthProvider) => `kx_oauth_state_${p.replace('-', '_')}`;

/** Build the provider authorize URL + the sealed pending-state cookie value. */
export async function authorizeUrl(p: OAuthProvider, actor: Actor, origin?: string): Promise<{ url: string; pending: string }> {
  const state = randomBytes(24).toString('base64url');
  const redirect = oauthRedirectUri(p, origin);
  const scopes = OAUTH[p].scopes();
  let verifier: string | undefined;
  let url: string;
  if (p === 'x') {
    verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const u = new URL('https://x.com/i/oauth2/authorize');
    Object.entries({ response_type: 'code', client_id: await cred('X_CLIENT_ID'), redirect_uri: redirect, scope: scopes.join(' '), state, code_challenge: challenge, code_challenge_method: 'S256' })
      .forEach(([k, v]) => u.searchParams.set(k, v));
    url = u.toString();
  } else if (p === 'linkedin') {
    const u = new URL('https://www.linkedin.com/oauth/v2/authorization');
    Object.entries({ response_type: 'code', client_id: await cred('LINKEDIN_CLIENT_ID'), redirect_uri: redirect, scope: scopes.join(' '), state })
      .forEach(([k, v]) => u.searchParams.set(k, v));
    url = u.toString();
  } else if (p === 'threads') {
    const u = new URL('https://threads.net/oauth/authorize');
    Object.entries({ client_id: await cred('THREADS_APP_ID'), redirect_uri: redirect, scope: scopes.join(','), response_type: 'code', state })
      .forEach(([k, v]) => u.searchParams.set(k, v));
    url = u.toString();
  } else if (p === 'tiktok') {
    const u = new URL('https://www.tiktok.com/v2/auth/authorize/');
    Object.entries({ client_key: await cred('TIKTOK_CLIENT_KEY'), scope: scopes.join(','), response_type: 'code', redirect_uri: redirect, state })
      .forEach(([k, v]) => u.searchParams.set(k, v));
    url = u.toString();
  } else if (p === 'meta-social') {
    const u = new URL(`https://www.facebook.com/${GRAPH()}/dialog/oauth`);
    Object.entries({ client_id: await cred('META_APP_ID'), redirect_uri: redirect, state, response_type: 'code', scope: scopes.join(',') })
      .forEach(([k, v]) => u.searchParams.set(k, v));
    url = u.toString();
  } else {
    url = oauthConnectUrl(p);
  }
  const pending = seal({ state, verifier, actorId: actor.id, exp: Date.now() + 10 * 60_000 } satisfies Pending);
  return { url, pending };
}

export function verifyPending(p: OAuthProvider, cookieValue: string | undefined, state: string | null, actor: Actor): Pending | null {
  const pending = unseal<Pending>(cookieValue);
  if (!pending || !state || pending.exp < Date.now() || pending.actorId !== actor.id) return null;
  const a = Buffer.from(pending.state); const b = Buffer.from(state);
  return a.length === b.length && timingSafeEqual(a, b) ? pending : null;
}

// --------------------------------------------------------------------------- callback exchange
export async function exchangeCode(p: OAuthProvider, code: string, pending: Pending, origin?: string): Promise<OAuthConn> {
  const redirect = oauthRedirectUri(p, origin);
  const now = Date.now();
  if (p === 'x') {
    const id = await cred('X_CLIENT_ID'); const secret = await cred('X_CLIENT_SECRET');
    const { ok, status, d } = await form('https://api.x.com/2/oauth2/token',
      { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: pending.verifier ?? '', client_id: id },
      secret ? { Authorization: basic(id, secret) } : {});
    if (!ok || !d.access_token) throw new Error(`X token exchange failed: ${errOf(d, status)}`);
    const me = await getJson('https://api.x.com/2/users/me', { Authorization: `Bearer ${d.access_token}` });
    const u = (me.d.data ?? {}) as { id?: string; username?: string; name?: string };
    return { accessToken: String(d.access_token), refreshToken: d.refresh_token ? String(d.refresh_token) : undefined,
      expiresAt: now + (Number(d.expires_in) || 7200) * 1000, issuedAt: now,
      scopes: String(d.scope ?? OAUTH.x.scopes().join(' ')).split(' ').filter(Boolean),
      accountId: u.id, accountLabel: u.username ? `@${u.username}` : u.name, authorId: u.id };
  }
  if (p === 'linkedin') {
    const { ok, status, d } = await form('https://www.linkedin.com/oauth/v2/accessToken',
      { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: await cred('LINKEDIN_CLIENT_ID'), client_secret: await cred('LINKEDIN_CLIENT_SECRET') });
    if (!ok || !d.access_token) throw new Error(`LinkedIn token exchange failed: ${errOf(d, status)}`);
    const me = await getJson('https://api.linkedin.com/v2/userinfo', { Authorization: `Bearer ${d.access_token}` });
    const sub = typeof me.d.sub === 'string' ? me.d.sub : undefined;
    if (!sub) throw new Error('LinkedIn connected but /v2/userinfo returned no member id (openid/profile scope missing?).');
    return { accessToken: String(d.access_token), refreshToken: d.refresh_token ? String(d.refresh_token) : undefined,
      expiresAt: now + (Number(d.expires_in) || 5184000) * 1000, issuedAt: now,
      scopes: String(d.scope ?? OAUTH.linkedin.scopes().join(' ')).split(/[ ,]+/).filter(Boolean),
      accountId: sub, accountLabel: typeof me.d.name === 'string' ? me.d.name : undefined, authorId: `urn:li:person:${sub}` };
  }
  if (p === 'threads') {
    const id = await cred('THREADS_APP_ID'); const secret = await cred('THREADS_APP_SECRET');
    const short = await form('https://graph.threads.net/oauth/access_token',
      { client_id: id, client_secret: secret, grant_type: 'authorization_code', redirect_uri: redirect, code });
    if (!short.ok || !short.d.access_token) throw new Error(`Threads token exchange failed: ${errOf(short.d, short.status)}`);
    const userId = short.d.user_id ? String(short.d.user_id) : undefined;
    // Short-lived (1h) → long-lived (60d). If the exchange fails we still store the
    // short token with its real expiry rather than pretending it lasts.
    const long = await getJson(`https://graph.threads.net/access_token?${new URLSearchParams({ grant_type: 'th_exchange_token', client_secret: secret, access_token: String(short.d.access_token) })}`);
    const token = long.ok && long.d.access_token ? String(long.d.access_token) : String(short.d.access_token);
    const expiresIn = Number((long.ok ? long.d.expires_in : short.d.expires_in) ?? 3600);
    const me = await getJson(`https://graph.threads.net/v1.0/me?${new URLSearchParams({ fields: 'id,username', access_token: token })}`);
    const uid = typeof me.d.id === 'string' ? me.d.id : userId;
    return { accessToken: token, expiresAt: now + expiresIn * 1000, issuedAt: now, scopes: OAUTH.threads.scopes(),
      accountId: uid, accountLabel: typeof me.d.username === 'string' ? `@${me.d.username}` : undefined, authorId: uid };
  }
  if (p === 'tiktok') {
    const { ok, status, d } = await form('https://open.tiktokapis.com/v2/oauth/token/',
      { client_key: await cred('TIKTOK_CLIENT_KEY'), client_secret: await cred('TIKTOK_CLIENT_SECRET'), code, grant_type: 'authorization_code', redirect_uri: redirect });
    if (!ok || !d.access_token) throw new Error(`TikTok token exchange failed: ${errOf(d, status)}`);
    const me = await getJson('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username', { Authorization: `Bearer ${d.access_token}` });
    const user = ((me.d.data as { user?: Record<string, unknown> })?.user ?? {}) as Record<string, unknown>;
    const name = typeof user.username === 'string' && user.username ? `@${user.username}` : typeof user.display_name === 'string' ? user.display_name : undefined;
    return { accessToken: String(d.access_token), refreshToken: d.refresh_token ? String(d.refresh_token) : undefined,
      expiresAt: now + (Number(d.expires_in) || 86400) * 1000, issuedAt: now,
      scopes: String(d.scope ?? OAUTH.tiktok.scopes().join(',')).split(',').filter(Boolean),
      accountId: d.open_id ? String(d.open_id) : undefined, accountLabel: name, authorId: d.open_id ? String(d.open_id) : undefined };
  }
  if (p === 'meta-social') {
    const id = await cred('META_APP_ID'); const secret = await cred('META_APP_SECRET');
    const short = await getJson(`https://graph.facebook.com/${GRAPH()}/oauth/access_token?${new URLSearchParams({ client_id: id, client_secret: secret, redirect_uri: redirect, code })}`);
    if (!short.ok || !short.d.access_token) throw new Error(`Meta token exchange failed: ${errOf(short.d, short.status)}`);
    const long = await getJson(`https://graph.facebook.com/${GRAPH()}/oauth/access_token?${new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: id, client_secret: secret, fb_exchange_token: String(short.d.access_token) })}`);
    const token = long.ok && long.d.access_token ? String(long.d.access_token) : String(short.d.access_token);
    const expiresIn = Number((long.ok ? long.d.expires_in : short.d.expires_in) ?? 0);
    const me = await getJson(`https://graph.facebook.com/${GRAPH()}/me?${new URLSearchParams({ fields: 'id,name', access_token: token })}`);
    const perms = await getJson(`https://graph.facebook.com/${GRAPH()}/me/permissions?${new URLSearchParams({ access_token: token })}`);
    const granted = ((perms.d.data as { permission: string; status: string }[] | undefined) ?? []).filter(x => x.status === 'granted').map(x => x.permission);
    const accounts = await getJson(`https://graph.facebook.com/${GRAPH()}/me/accounts?${new URLSearchParams({ fields: 'id,name,access_token,instagram_business_account{id,username}', limit: '50', access_token: token })}`);
    const pages: MetaPage[] = (((accounts.d.data as Record<string, unknown>[] | undefined) ?? []))
      .filter(a => a.id && a.access_token)
      .map(a => { const ig = a.instagram_business_account as { id?: string; username?: string } | undefined;
        return { id: String(a.id), name: String(a.name ?? a.id), token: String(a.access_token), igId: ig?.id, igUsername: ig?.username }; });
    if (!pages.length) throw new Error('Meta connected but no Facebook Page was granted. Create/choose a Page during Facebook Login and grant pages_manage_posts (App Review may be required).');
    return { accessToken: token, expiresAt: expiresIn ? now + expiresIn * 1000 : undefined, issuedAt: now,
      scopes: granted.length ? granted : OAUTH['meta-social'].scopes(),
      accountId: typeof me.d.id === 'string' ? me.d.id : undefined,
      accountLabel: typeof me.d.name === 'string' ? me.d.name : pages[0].name, pages, pageId: pages[0].id };
  }
  throw new Error('YouTube connects through Google.');
}

export async function saveOAuthConn(p: OAuthProvider, actor: Actor, conn: OAuthConn, res?: NextResponse) {
  await persist(p, { ...conn, ownerId: actor.id }, actor, actor.preview ? null : actor.id, res);
}

// --------------------------------------------------------------------------- token use / refresh
async function refresh(p: OAuthProvider, loaded: Loaded, actor?: Actor | null): Promise<OAuthConn | null> {
  const c = loaded.conn; const now = Date.now();
  try {
    if (p === 'x' && c.refreshToken) {
      const id = await cred('X_CLIENT_ID'); const secret = await cred('X_CLIENT_SECRET');
      const { ok, d } = await form('https://api.x.com/2/oauth2/token',
        { grant_type: 'refresh_token', refresh_token: c.refreshToken, client_id: id }, secret ? { Authorization: basic(id, secret) } : {});
      if (!ok || !d.access_token) return null;
      const next = { ...c, accessToken: String(d.access_token), refreshToken: d.refresh_token ? String(d.refresh_token) : c.refreshToken,
        expiresAt: now + (Number(d.expires_in) || 7200) * 1000, issuedAt: now };
      await persist(p, next, actor ?? null, loaded.ownerId); return next;
    }
    if (p === 'tiktok' && c.refreshToken) {
      const { ok, d } = await form('https://open.tiktokapis.com/v2/oauth/token/',
        { client_key: await cred('TIKTOK_CLIENT_KEY'), client_secret: await cred('TIKTOK_CLIENT_SECRET'), grant_type: 'refresh_token', refresh_token: c.refreshToken });
      if (!ok || !d.access_token) return null;
      const next = { ...c, accessToken: String(d.access_token), refreshToken: d.refresh_token ? String(d.refresh_token) : c.refreshToken,
        expiresAt: now + (Number(d.expires_in) || 86400) * 1000, issuedAt: now,
        scopes: d.scope ? String(d.scope).split(',').filter(Boolean) : c.scopes };
      await persist(p, next, actor ?? null, loaded.ownerId); return next;
    }
    if (p === 'threads' && now - c.issuedAt > 24 * 3600_000) {
      const { ok, d } = await getJson(`https://graph.threads.net/refresh_access_token?${new URLSearchParams({ grant_type: 'th_refresh_token', access_token: c.accessToken })}`);
      if (!ok || !d.access_token) return null;
      const next = { ...c, accessToken: String(d.access_token), expiresAt: now + (Number(d.expires_in) || 5184000) * 1000, issuedAt: now };
      await persist(p, next, actor ?? null, loaded.ownerId); return next;
    }
    if (p === 'linkedin' && c.refreshToken) {
      const { ok, d } = await form('https://www.linkedin.com/oauth/v2/accessToken',
        { grant_type: 'refresh_token', refresh_token: c.refreshToken, client_id: await cred('LINKEDIN_CLIENT_ID'), client_secret: await cred('LINKEDIN_CLIENT_SECRET') });
      if (!ok || !d.access_token) return null;
      const next = { ...c, accessToken: String(d.access_token), refreshToken: d.refresh_token ? String(d.refresh_token) : c.refreshToken,
        expiresAt: now + (Number(d.expires_in) || 5184000) * 1000, issuedAt: now };
      await persist(p, next, actor ?? null, loaded.ownerId); return next;
    }
  } catch { return null; }
  return null;
}

/**
 * A usable connection for publishing, refreshing first when the token is expired or
 * about to be (Threads: opportunistically once >24h old and <14d of life left).
 * Returns null when not connected or the grant is dead — callers then fall back to
 * env/BYO tokens or report needs_keys/not_connected honestly.
 */
export async function oauthConn(p: OAuthProvider, actor?: Actor | null): Promise<OAuthConn | null> {
  const loaded = await load(p, actor).catch(() => null);
  if (!loaded) return null;
  const c = loaded.conn; const now = Date.now();
  const expiring = c.expiresAt !== undefined && c.expiresAt < now + 5 * 60_000;
  const threadsDue = p === 'threads' && c.expiresAt !== undefined && c.expiresAt < now + 14 * 86400_000 && now - c.issuedAt > 24 * 3600_000;
  if (expiring || threadsDue) {
    const next = await refresh(p, loaded, actor);
    if (next) return next;
    if (expiring) return null; // dead grant; status reports expired/reconnect
  }
  return c;
}

/** Selected Meta Page (default: first granted) for facebook/instagram publishing. */
export const metaPageOf = (c: OAuthConn | null): MetaPage | null =>
  c?.pages?.find(pg => pg.id === c.pageId) ?? c?.pages?.[0] ?? null;

export async function selectMetaPage(actor: Actor, pageId: string): Promise<boolean> {
  const loaded = await load('meta-social', actor);
  if (!loaded?.conn.pages?.some(pg => pg.id === pageId)) return false;
  await persist('meta-social', { ...loaded.conn, pageId }, actor, loaded.ownerId);
  return true;
}

// --------------------------------------------------------------------------- disconnect
/** Best-effort provider revocation, then delete the sealed record + cookie. */
export async function disconnectOAuth(p: OAuthProvider, actor: Actor): Promise<{ revoked: boolean }> {
  const loaded = await load(p, actor).catch(() => null);
  let revoked = false;
  const c = loaded?.conn;
  if (c) {
    try {
      if (p === 'x') {
        const id = await cred('X_CLIENT_ID'); const secret = await cred('X_CLIENT_SECRET');
        const r = await form('https://api.x.com/2/oauth2/revoke',
          { token: c.refreshToken ?? c.accessToken, token_type_hint: c.refreshToken ? 'refresh_token' : 'access_token', client_id: id },
          secret ? { Authorization: basic(id, secret) } : {});
        revoked = r.ok;
      } else if (p === 'linkedin') {
        const r = await form('https://www.linkedin.com/oauth/v2/revoke',
          { token: c.accessToken, client_id: await cred('LINKEDIN_CLIENT_ID'), client_secret: await cred('LINKEDIN_CLIENT_SECRET') });
        revoked = r.ok;
      } else if (p === 'tiktok') {
        const r = await form('https://open.tiktokapis.com/v2/oauth/revoke/',
          { client_key: await cred('TIKTOK_CLIENT_KEY'), client_secret: await cred('TIKTOK_CLIENT_SECRET'), access_token: c.accessToken });
        revoked = r.ok;
      } else if (p === 'meta-social') {
        const r = await fetch(`https://graph.facebook.com/${GRAPH()}/me/permissions?${new URLSearchParams({ access_token: c.accessToken })}`,
          { method: 'DELETE', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
        revoked = r.ok;
      }
      // Threads has no token-revocation endpoint; deleting our copy is all we can do.
    } catch { revoked = false; }
  }
  await drop(p, actor);
  return { revoked };
}

// --------------------------------------------------------------------------- status
export type OAuthStatus = {
  provider: OAuthProvider; label: string;
  /** app credentials present, so Connect can start */
  configured: boolean; missing: string[];
  connected: boolean; expired: boolean;
  account: string | null; scopes: string[]; expiresAt: string | null;
  connectUrl: string; redirectUri: string; console: string; review: string;
  /** meta-social: granted Pages (ids/names only, never tokens) + current selection */
  pages?: { id: string; name: string; igUsername?: string }[]; pageId?: string | null;
};

export async function oauthStatus(actor: Actor, origin?: string): Promise<Record<OAuthProvider, OAuthStatus>> {
  const out = {} as Record<OAuthProvider, OAuthStatus>;
  for (const p of OAUTH_PROVIDERS) {
    const missing = await oauthMissing(p);
    let conn: OAuthConn | null = null;
    if (p === 'youtube') {
      const { googleScopes, YOUTUBE_SCOPE } = await import('@/lib/google');
      const scopes = await googleScopes().catch(() => [] as string[]);
      const has = scopes.includes(YOUTUBE_SCOPE);
      out[p] = { provider: p, label: OAUTH[p].label, configured: !missing.length, missing, connected: has, expired: false,
        account: has ? 'Google account (youtube.upload)' : null, scopes: has ? [YOUTUBE_SCOPE] : [], expiresAt: null,
        connectUrl: oauthConnectUrl(p), redirectUri: oauthRedirectUri(p, origin), console: OAUTH[p].console, review: OAUTH[p].review };
      continue;
    }
    conn = (await load(p, actor).catch(() => null))?.conn ?? null;
    const expired = !!conn?.expiresAt && conn.expiresAt < Date.now() && !(p === 'x' || p === 'tiktok' || (p === 'linkedin' && conn.refreshToken));
    out[p] = {
      provider: p, label: OAUTH[p].label, configured: !missing.length, missing,
      connected: !!conn && !expired, expired,
      account: conn?.accountLabel ?? null, scopes: conn?.scopes ?? [],
      expiresAt: conn?.expiresAt ? new Date(conn.expiresAt).toISOString() : null,
      connectUrl: oauthConnectUrl(p), redirectUri: oauthRedirectUri(p, origin), console: OAUTH[p].console, review: OAUTH[p].review,
      ...(p === 'meta-social' && conn?.pages ? { pages: conn.pages.map(pg => ({ id: pg.id, name: pg.name, igUsername: pg.igUsername })), pageId: metaPageOf(conn)?.id ?? null } : {}),
    };
  }
  return out;
}

