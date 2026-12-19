import 'server-only';
import { createHmac } from 'node:crypto';
import { cred as v } from '@/lib/byo';
import { mdToHtml } from '@/lib/markdown';
import { tiktokToken, tiktokKeys, xAuthHeader, xMode } from '@/lib/tokens';
import { CHANNEL_OAUTH, metaPageOf, oauthConn, type OAuthConn } from '@/lib/oauth';
import type { Actor } from '@/lib/auth';
import { RETRY_CAP, QUEUE_STATUSES } from '@/lib/queue';
export const GRAPH = () => v('META_GRAPH_VERSION') || 'v26.0';

/** Every publisher declares its env keys; a missing key is reported to the browser as `needs_keys` with the exact names (never a value) so the user can copy the finished asset instead of hitting a dead end. */
export class NotConfigured extends Error { constructor(public keys: string[], label: string) { super(`${label} is not configured. Add ${keys.join(', ')} to .env.local and restart.`); } }
export class PublishError extends Error {}

/** Machine-readable outcome codes returned by every publish path. */
export type PublishFailureCode = 'needs_keys' | 'not_connected' | 'upstream_error' | 'invalid' | 'rate_limited';
export type PublishOutcome = { status: number; body: Record<string, unknown> };

/** Per-channel rules the calendar UI renders next to the composer. */
export type SocialCapabilities = {
  limit: number;
  media: 'none' | 'optional' | 'image_required' | 'video_required';
  hashtags: { allowed: boolean; recommended: number; countTowardLimit: boolean; note: string };
  links: { allowed: boolean; clickable: boolean; note: string };
  note?: string;
};
export type CmsCapabilities = { draftsOnly: boolean; format: 'html' | 'markdown' | 'rich_text'; excerpt: boolean; slug: boolean; note: string };
export type CopyAsset = { text: string; markdown?: string; html?: string; title?: string; channel?: string; target?: string; limit?: number; characters?: number; mediaUrl?: string; hashtags?: string[]; note?: string };

type Res = { id?: string; url?: string | null; status?: string };
const need = (label: string, keys: string[]) => { const m = keys.filter(k => !v(k)); if (m.length) throw new NotConfigured(m, label); };
async function j(r: Response, label: string) { const d = await r.json().catch(() => ({})); if (!r.ok) throw new PublishError(`${label} rejected the request (${r.status}): ${d?.error?.message ?? d?.message ?? d?.detail ?? d?.title ?? JSON.stringify(d).slice(0, 200)}`); return d; }
/** Remove any configured secret value that an upstream error message might echo back. */
export function scrub(message: string): string {
  let out = message;
  for (const entry of [...Object.values(SOCIAL), ...Object.values(CMS)]) for (const k of entry.keys) { const val = v(k); if (val && val.length >= 6) out = out.split(val).join('[redacted]'); }
  for (const k of ['X_API_KEY', 'X_API_SECRET', 'X_ACCESS_SECRET', 'META_APP_SECRET', 'SESSION_SECRET', 'SUPABASE_SERVICE_ROLE_KEY']) { const val = v(k); if (val && val.length >= 6) out = out.split(val).join('[redacted]'); }
  return out;
}
export function socialCopy(channel: string, input: { text: string; mediaUrl?: string }): CopyAsset {
  const p = SOCIAL[channel];
  const hashtags = [...input.text.matchAll(/(^|\s)(#[\p{L}\p{N}_]+)/gu)].map(m => m[2]);
  const markdown = `${input.text}${input.mediaUrl ? `\n\n![media](${input.mediaUrl})` : ''}`;
  return { text: input.text, markdown, html: mdToHtml(input.text), channel, limit: p?.limit, characters: input.text.length, ...(input.mediaUrl ? { mediaUrl: input.mediaUrl } : {}), ...(hashtags.length ? { hashtags } : {}), note: 'Publishable copy, already inside the channel limit.' };
}
export function articleCopy(target: string, a: Article): CopyAsset {
  const frontmatter = `---\ntitle: ${JSON.stringify(a.title)}\n${a.slug ? `slug: ${a.slug}\n` : ''}${a.excerpt ? `description: ${JSON.stringify(a.excerpt)}\n` : ''}---\n\n${a.markdown}`;
  return { text: a.markdown, markdown: frontmatter, html: mdToHtml(a.markdown), title: a.title, target, note: a.excerpt ?? 'Draft article; paste into your CMS editor.' };
}
function needsKeysBody(kind: 'channel' | 'target', id: string, label: string, missing: string[], copy: CopyAsset, detail?: string): PublishOutcome {
  return { status: 200, body: { ok: false, code: 'needs_keys', [kind]: id, missing, detail: detail ?? `${label} is not configured. Add ${missing.join(', ')} to publish directly — the finished copy is included so you can post it now.`, copy, export: 'markdown' } };
}
function notConnectedBody(channel: string, label: string, detail: string, copy: CopyAsset): PublishOutcome {
  return { status: 200, body: { ok: false, code: 'not_connected', channel, detail, copy, export: 'markdown' } };
}
function invalid(message: string, extra?: Record<string, unknown>): PublishOutcome {
  return { status: 400, body: { ok: false, code: 'invalid', error: message, ...extra } };
}
function upstream(label: string, e: unknown): PublishOutcome {
  const detail = scrub(e instanceof Error ? e.message : String(e));
  return { status: 502, body: { ok: false, code: 'upstream_error', detail: `${label} did not accept the request: ${detail}` } };
}

export type SocialPost = { text: string; mediaUrl?: string; title?: string };
export const SOCIAL: Record<string, { label: string; keys: string[]; needsMedia?: 'image' | 'video'; limit: number; capabilities: SocialCapabilities; publish: (p: SocialPost, actor?: Actor | null, conn?: OAuthConn | null) => Promise<Res> }> = {
  x: { label: 'X', keys: ['X_ACCESS_TOKEN'], limit: 280, capabilities: {
    limit: 280, media: 'optional',
    hashtags: { allowed: true, recommended: 2, countTowardLimit: true, note: 'Hashtags count toward the 280-character limit; one or two is enough.' },
    links: { allowed: true, clickable: true, note: 'Links are shortened by t.co and count as 23 characters.' } }, async publish({ text }, actor, conn) {
    const oauth = conn ?? await oauthConn('x', actor).catch(() => null);
    if (!oauth) need('X', this.keys);
    const auth = oauth ? `Bearer ${oauth.accessToken}` : xAuthHeader('POST', 'https://api.x.com/2/tweets');
    const r = await fetch('https://api.x.com/2/tweets', { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    if (r.status === 401 && oauth) throw new PublishError('X rejected the connected account (401). Reconnect X in Integrations.');
    if (r.status === 401 && xMode() === 'oauth2') throw new PublishError('X rejected the token (401). OAuth 2.0 user tokens expire after 2 hours; set X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN and X_ACCESS_SECRET (OAuth 1.0a) for a non-expiring server publisher.');
    const d = await j(r, 'X');
    return { id: d.data?.id, url: `https://x.com/i/web/status/${d.data?.id}` }; } },
  linkedin: { label: 'LinkedIn', keys: ['LINKEDIN_ACCESS_TOKEN', 'LINKEDIN_AUTHOR_URN'], limit: 3000, capabilities: {
    limit: 3000, media: 'optional',
    hashtags: { allowed: true, recommended: 3, countTowardLimit: true, note: 'Hashtags count toward the limit; three focused tags work best.' },
    links: { allowed: true, clickable: true, note: 'Links are clickable; the first 200 characters show before “see more”.' } }, async publish({ text }, actor, conn) {
    const oauth = conn ?? await oauthConn('linkedin', actor).catch(() => null);
    if (!oauth) need('LinkedIn', this.keys);
    const r = await fetch('https://api.linkedin.com/rest/posts', { method: 'POST', headers: { Authorization: `Bearer ${oauth?.accessToken ?? v('LINKEDIN_ACCESS_TOKEN')}`, 'Content-Type': 'application/json', 'LinkedIn-Version': v('LINKEDIN_API_VERSION') || '202610', 'X-Restli-Protocol-Version': '2.0.0' },
      body: JSON.stringify({ author: oauth?.authorId ?? v('LINKEDIN_AUTHOR_URN'), commentary: text.replace(/([\\(){}[\]<>@|~_*#])/g, '\\$1'), visibility: 'PUBLIC', distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] }, lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false }) });
    if (!r.ok) await j(r, 'LinkedIn'); const id = r.headers.get('x-restli-id') ?? ''; return { id, url: id ? `https://www.linkedin.com/feed/update/${id}` : null }; } },
  threads: { label: 'Threads', keys: ['THREADS_ACCESS_TOKEN', 'THREADS_USER_ID'], limit: 500, capabilities: {
    limit: 500, media: 'optional',
    hashtags: { allowed: true, recommended: 1, countTowardLimit: true, note: 'One topic tag only; extra hashtags count toward the 500 characters.' },
    links: { allowed: true, clickable: true, note: 'One link per post; it is clickable in the thread.' } }, async publish({ text, mediaUrl }, actor, conn) {
    const oauth = conn ?? await oauthConn('threads', actor).catch(() => null);
    if (!oauth) need('Threads', this.keys);
    const base = `https://graph.threads.net/v1.0/${oauth?.authorId ?? v('THREADS_USER_ID')}`; const tok = oauth?.accessToken ?? v('THREADS_ACCESS_TOKEN');
    const q = new URLSearchParams({ media_type: mediaUrl ? 'IMAGE' : 'TEXT', text, access_token: tok, ...(mediaUrl ? { image_url: mediaUrl } : {}) });
    const c = await j(await fetch(`${base}/threads?${q}`, { method: 'POST' }), 'Threads');
    const p = await j(await fetch(`${base}/threads_publish?${new URLSearchParams({ creation_id: c.id, access_token: tok })}`, { method: 'POST' }), 'Threads');
    return { id: p.id, url: null }; } },
  bluesky: { label: 'Bluesky', keys: ['BLUESKY_HANDLE', 'BLUESKY_APP_PASSWORD'], limit: 300, capabilities: {
    limit: 300, media: 'optional',
    hashtags: { allowed: true, recommended: 2, countTowardLimit: true, note: 'Hashtags count toward the 300-character limit.' },
    links: { allowed: true, clickable: true, note: 'Links are auto-detected and rendered as rich-text facets.' } }, async publish({ text }) {
    need('Bluesky', this.keys); const pds = v('BLUESKY_PDS') || 'https://bsky.social';
    const s = await j(await fetch(`${pds}/xrpc/com.atproto.server.createSession`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: v('BLUESKY_HANDLE'), password: v('BLUESKY_APP_PASSWORD') }) }), 'Bluesky');
    const facets = [...text.matchAll(/https?:\/\/[^\s]+/g)].map(m => { const start = Buffer.byteLength(text.slice(0, m.index)); return { index: { byteStart: start, byteEnd: start + Buffer.byteLength(m[0]) }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: m[0] }] }; });
    const d = await j(await fetch(`${pds}/xrpc/com.atproto.repo.createRecord`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.accessJwt}` }, body: JSON.stringify({ repo: s.did, collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', text, createdAt: new Date().toISOString(), ...(facets.length ? { facets } : {}) } }) }), 'Bluesky');
    return { id: d.uri, url: `https://bsky.app/profile/${s.handle}/post/${String(d.uri).split('/').pop()}` }; } },
  facebook: { label: 'Facebook Page', keys: ['FACEBOOK_PAGE_ID', 'FACEBOOK_PAGE_TOKEN'], limit: 5000, capabilities: {
    limit: 5000, media: 'optional',
    hashtags: { allowed: true, recommended: 2, countTowardLimit: true, note: 'Hashtags count toward the limit; one or two are enough.' },
    links: { allowed: true, clickable: true, note: 'Links get a preview card; the first image URL wins.' } }, async publish({ text, mediaUrl }, actor, conn) {
    const page = metaPageOf(conn ?? await oauthConn('meta-social', actor).catch(() => null));
    if (!page) need('Facebook', this.keys); const g = GRAPH();
    const pageId = page?.id ?? v('FACEBOOK_PAGE_ID'); const pageToken = page?.token ?? v('FACEBOOK_PAGE_TOKEN');
    const d = await j(await fetch(`https://graph.facebook.com/${g}/${pageId}/${mediaUrl ? 'photos' : 'feed'}`, { method: 'POST', body: new URLSearchParams({ ...(mediaUrl ? { url: mediaUrl, caption: text } : { message: text }), access_token: pageToken }) }), 'Facebook');
    return { id: d.post_id ?? d.id, url: `https://www.facebook.com/${d.post_id ?? d.id}` }; } },
  instagram: { label: 'Instagram', keys: ['INSTAGRAM_USER_ID', 'FACEBOOK_PAGE_TOKEN'], needsMedia: 'image', limit: 2200, capabilities: {
    limit: 2200, media: 'image_required',
    hashtags: { allowed: true, recommended: 8, countTowardLimit: true, note: 'Up to 30 hashtags; 3–8 is the useful range.' },
    links: { allowed: true, clickable: false, note: 'Caption links are not clickable; put the URL in the bio or first comment.' },
    note: 'Requires a public JPEG image URL.' }, async publish({ text, mediaUrl }, actor, conn) {
    const page = metaPageOf(conn ?? await oauthConn('meta-social', actor).catch(() => null));
    if (!page?.igId) need('Instagram', this.keys); if (!mediaUrl) throw new PublishError('Instagram requires an image URL (public JPEG). Add one to the post.');
    const g = GRAPH(); const base = `https://graph.facebook.com/${g}/${page?.igId ?? v('INSTAGRAM_USER_ID')}`; const tok = page?.igId ? page.token : v('FACEBOOK_PAGE_TOKEN');
    const c = await j(await fetch(`${base}/media`, { method: 'POST', body: new URLSearchParams({ image_url: mediaUrl, caption: text, access_token: tok }) }), 'Instagram');
    const p = await j(await fetch(`${base}/media_publish`, { method: 'POST', body: new URLSearchParams({ creation_id: c.id, access_token: tok }) }), 'Instagram');
    return { id: p.id, url: null }; } },
  tiktok: { label: 'TikTok', get keys() { return tiktokKeys(); }, needsMedia: 'video', limit: 2200, capabilities: {
    limit: 2200, media: 'video_required',
    hashtags: { allowed: true, recommended: 4, countTowardLimit: true, note: 'Hashtags count toward the title limit; 3–5 is typical.' },
    links: { allowed: false, clickable: false, note: 'Caption links are not clickable on TikTok.' },
    note: 'Requires a video URL on a domain verified in your TikTok developer app.' }, async publish({ text, mediaUrl }, actor, conn) {
    const oauth = conn ?? await oauthConn('tiktok', actor).catch(() => null);
    if (!oauth) need('TikTok', tiktokKeys()); if (!mediaUrl) throw new PublishError('TikTok needs a video URL on a domain verified in your TikTok developer app.');
    const d = await j(await fetch('https://open.tiktokapis.com/v2/post/publish/video/init/', { method: 'POST', headers: { Authorization: `Bearer ${oauth?.accessToken ?? await tiktokToken(actor)}`, 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ post_info: { title: text.slice(0, 2200), privacy_level: v('TIKTOK_PRIVACY_LEVEL') || 'SELF_ONLY' }, source_info: { source: 'PULL_FROM_URL', video_url: mediaUrl } }) }), 'TikTok');
    if (d.error?.code && d.error.code !== 'ok') throw new PublishError(`TikTok: ${d.error.message}`);
    return { id: d.data?.publish_id, url: null, status: 'processing' }; } },
};

export type Article = { title: string; markdown: string; slug?: string; excerpt?: string };
const ricos = (md: string) => ({ nodes: md.split(/\n{2,}/).filter(Boolean).map((p, i) => ({ type: 'PARAGRAPH', id: `p${i}`, nodes: [{ type: 'TEXT', id: `t${i}`, textData: { text: p.replace(/[#*_`>]/g, '').trim(), decorations: [] } }] })) });
function ghostJwt() { const [id, secret] = v('GHOST_ADMIN_API_KEY').split(':'); if (!id || !secret) throw new NotConfigured(['GHOST_ADMIN_API_KEY'], 'Ghost (key must be id:secret)');
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url'); const now = Math.floor(Date.now() / 1000);
  const head = b({ alg: 'HS256', typ: 'JWT', kid: id }), body = b({ iat: now, exp: now + 300, aud: '/admin/' });
  return `${head}.${body}.${createHmac('sha256', Buffer.from(secret, 'hex')).update(`${head}.${body}`).digest('base64url')}`; }

export const CMS: Record<string, { label: string; keys: string[]; capabilities: CmsCapabilities; publish: (a: Article) => Promise<Res> }> = {
  wordpress: { label: 'WordPress', keys: ['WORDPRESS_URL', 'WORDPRESS_USER', 'WORDPRESS_APP_PASSWORD'], capabilities: { draftsOnly: true, format: 'html', excerpt: true, slug: true, note: 'Creates a post with status=draft; nothing is public until you publish it.' }, async publish(a) {
    need('WordPress', this.keys); const d = await j(await fetch(`${v('WORDPRESS_URL').replace(/\/+$/, '')}/wp-json/wp/v2/posts`, { method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${v('WORDPRESS_USER')}:${v('WORDPRESS_APP_PASSWORD')}`).toString('base64')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: a.title, content: mdToHtml(a.markdown), excerpt: a.excerpt, slug: a.slug, status: 'draft' }) }), 'WordPress'); return { id: String(d.id), url: d.link, status: d.status }; } },
  ghost: { label: 'Ghost', keys: ['GHOST_URL', 'GHOST_ADMIN_API_KEY'], capabilities: { draftsOnly: true, format: 'html', excerpt: true, slug: true, note: 'Creates a Ghost draft (Admin API JWT, id:secret key).' }, async publish(a) {
    need('Ghost', this.keys); const d = await j(await fetch(`${v('GHOST_URL').replace(/\/+$/, '')}/ghost/api/admin/posts/?source=html`, { method: 'POST', headers: { Authorization: `Ghost ${ghostJwt()}`, 'Content-Type': 'application/json', 'Accept-Version': 'v5.0' },
      body: JSON.stringify({ posts: [{ title: a.title, html: mdToHtml(a.markdown), slug: a.slug, custom_excerpt: a.excerpt?.slice(0, 300), status: 'draft' }] }) }), 'Ghost'); return { id: d.posts?.[0]?.id, url: d.posts?.[0]?.url, status: 'draft' }; } },
  webflow: { label: 'Webflow', keys: ['WEBFLOW_TOKEN', 'WEBFLOW_COLLECTION_ID'], capabilities: { draftsOnly: true, format: 'html', excerpt: true, slug: true, note: 'Creates a draft CMS item; the body field name is configurable.' }, async publish(a) {
    need('Webflow', this.keys); const d = await j(await fetch(`https://api.webflow.com/v2/collections/${v('WEBFLOW_COLLECTION_ID')}/items`, { method: 'POST', headers: { Authorization: `Bearer ${v('WEBFLOW_TOKEN')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ isDraft: true, isArchived: false, fieldData: { name: a.title, slug: a.slug, [v('WEBFLOW_BODY_FIELD') || 'post-body']: mdToHtml(a.markdown), ...(v('WEBFLOW_SUMMARY_FIELD') ? { [v('WEBFLOW_SUMMARY_FIELD')]: a.excerpt } : {}) } }) }), 'Webflow');
    return { id: d.id, url: null, status: 'draft' }; } },
  sanity: { label: 'Sanity', keys: ['SANITY_PROJECT_ID', 'SANITY_DATASET', 'SANITY_TOKEN'], capabilities: { draftsOnly: true, format: 'markdown', excerpt: true, slug: true, note: 'Writes a drafts.* document so editors can review before publishing.' }, async publish(a) {
    need('Sanity', this.keys); const id = `drafts.ikarvo-${a.slug ?? Date.now()}`;
    await j(await fetch(`https://${v('SANITY_PROJECT_ID')}.api.sanity.io/v2023-08-01/data/mutate/${v('SANITY_DATASET')}`, { method: 'POST', headers: { Authorization: `Bearer ${v('SANITY_TOKEN')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mutations: [{ createOrReplace: { _id: id, _type: v('SANITY_DOC_TYPE') || 'post', title: a.title, slug: { _type: 'slug', current: a.slug }, excerpt: a.excerpt, [v('SANITY_BODY_FIELD') || 'markdown']: a.markdown } }] }) }), 'Sanity');
    return { id, url: null, status: 'draft' }; } },
  hubspot: { label: 'HubSpot', keys: ['HUBSPOT_TOKEN', 'HUBSPOT_BLOG_ID'], capabilities: { draftsOnly: true, format: 'html', excerpt: true, slug: true, note: 'Creates a DRAFT blog post in the chosen blog.' }, async publish(a) {
    need('HubSpot', this.keys); const d = await j(await fetch('https://api.hubapi.com/cms/v3/blogs/posts', { method: 'POST', headers: { Authorization: `Bearer ${v('HUBSPOT_TOKEN')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: a.title, htmlTitle: a.title, slug: a.slug, metaDescription: a.excerpt, contentGroupId: v('HUBSPOT_BLOG_ID'), postBody: mdToHtml(a.markdown), state: 'DRAFT', ...(v('HUBSPOT_AUTHOR_ID') ? { blogAuthorId: v('HUBSPOT_AUTHOR_ID') } : {}) }) }), 'HubSpot');
    return { id: d.id, url: d.url ?? null, status: 'draft' }; } },
  wix: { label: 'Wix Blog', keys: ['WIX_API_KEY', 'WIX_SITE_ID', 'WIX_MEMBER_ID'], capabilities: { draftsOnly: true, format: 'rich_text', excerpt: true, slug: false, note: 'Creates a Wix blog draft post.' }, async publish(a) {
    need('Wix', this.keys); const d = await j(await fetch('https://www.wixapis.com/blog/v3/draft-posts', { method: 'POST', headers: { Authorization: v('WIX_API_KEY'), 'wix-site-id': v('WIX_SITE_ID'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ draftPost: { title: a.title, memberId: v('WIX_MEMBER_ID'), excerpt: a.excerpt, richContent: ricos(a.markdown) } }) }), 'Wix');
    return { id: d.draftPost?.id, url: null, status: 'draft' }; } },
  medium: { label: 'Medium', keys: ['MEDIUM_TOKEN'], capabilities: { draftsOnly: true, format: 'markdown', excerpt: false, slug: false, note: 'Creates a draft; Medium no longer issues new integration tokens.' }, async publish(a) {
    need('Medium', this.keys); const h = { Authorization: `Bearer ${v('MEDIUM_TOKEN')}`, 'Content-Type': 'application/json', Accept: 'application/json' };
    const me = await j(await fetch('https://api.medium.com/v1/me', { headers: h }), 'Medium');
    const d = await j(await fetch(`https://api.medium.com/v1/users/${me.data.id}/posts`, { method: 'POST', headers: h, body: JSON.stringify({ title: a.title, contentFormat: 'markdown', content: `# ${a.title}\n\n${a.markdown}`, publishStatus: 'draft' }) }), 'Medium');
    return { id: d.data?.id, url: d.data?.url, status: 'draft' }; } },
};

export function publisherStatus() {
  const s = (keys: string[]) => ({ ok: keys.every(k => v(k)), missing: keys.filter(k => !v(k)) });
  return {
    social: Object.fromEntries(Object.entries(SOCIAL).map(([k, p]) => [k, { label: p.label, limit: p.limit, needsMedia: p.needsMedia ?? null, capabilities: p.capabilities, ...s(p.keys) }])),
    cms: Object.fromEntries(Object.entries(CMS).map(([k, p]) => [k, { label: p.label, capabilities: p.capabilities, ...s(p.keys) }])),
    queue: { maxAttempts: RETRY_CAP, statuses: QUEUE_STATUSES },
  };
}

/**
 * One honest result for every social path. Validation errors are 400, a missing
 * connection is a 200 needs_keys fallback carrying the copyable asset, and a real
 * upstream rejection is 502 upstream_error. Success requires an upstream id.
 */
export async function attemptSocial(channel: string, input: { text: string; mediaUrl?: string; title?: string }, actor?: Actor | null): Promise<PublishOutcome> {
  const p = SOCIAL[channel];
  if (!p) return { status: 404, body: { ok: false, code: 'invalid', error: `Unknown channel "${channel}". Supported: ${Object.keys(SOCIAL).join(', ')}.` } };
  const text = typeof input.text === 'string' ? input.text : '';
  const mediaUrl = typeof input.mediaUrl === 'string' && input.mediaUrl.trim() ? input.mediaUrl.trim() : undefined;
  if (!text.trim()) return invalid('Nothing to post. Write or generate the copy first.');
  if (text.length > p.limit) return invalid(`${p.label} allows ${p.limit} characters; this post has ${text.length}.`, { limit: p.limit, characters: text.length });
  // One-click OAuth grant first (per-user, or the scheduler owner's in cron); env/BYO tokens remain the fallback.
  const oauthProvider = CHANNEL_OAUTH[channel];
  const conn = oauthProvider ? await oauthConn(oauthProvider, actor).catch(() => null) : null;
  const copy = () => socialCopy(channel, { text, mediaUrl });
  if (conn && channel === 'tiktok' && !conn.scopes.includes('video.publish') && p.keys.some(k => !v(k)))
    return notConnectedBody(channel, p.label, 'TikTok is connected with video.upload only, so Ikarvo can send drafts to your TikTok inbox (Ad Studio → Deliver) but cannot direct-post. Add video.publish to TIKTOK_SCOPES once TikTok approves that scope, then reconnect TikTok in Integrations.', copy());
  if (conn && channel === 'instagram' && !metaPageOf(conn)?.igId && p.keys.some(k => !v(k)))
    return notConnectedBody(channel, p.label, 'Facebook is connected but the selected Page has no linked Instagram professional account. Link one in Meta Business settings, pick that Page in Integrations, or set INSTAGRAM_USER_ID + FACEBOOK_PAGE_TOKEN.', copy());
  const missing = p.keys.filter(k => !v(k));
  if (!conn && missing.length) return needsKeysBody('channel', channel, p.label, missing, copy(),
    oauthProvider ? `${p.label} is not connected. Press Connect for ${p.label} in Integrations (one-click OAuth once the workspace owner registers the app), or add ${missing.join(', ')} — the finished copy is included so you can post it now.` : undefined);
  if (p.needsMedia === 'image' && !mediaUrl) return invalid(`${p.label} needs a public image URL. Add an image to the post, or copy the caption below.`, { needsMedia: 'image' });
  if (p.needsMedia === 'video' && !mediaUrl) return invalid(`${p.label} needs a public video URL. Add a video to the post, or copy the caption below.`, { needsMedia: 'video' });
  try {
    const r = await p.publish({ text, mediaUrl, title: input.title }, actor, conn);
    if (!r.id) return { status: 502, body: { ok: false, code: 'upstream_error', detail: `${p.label} accepted the request but returned no post id. Check the account before retrying.` } };
    return { status: 200, body: { ok: true, channel, id: r.id, url: r.url ?? null, status: r.status ?? 'posted', posted: r.status !== 'processing' } };
  } catch (e) {
    if (e instanceof NotConfigured) return needsKeysBody('channel', channel, p.label, e.keys, socialCopy(channel, { text, mediaUrl }));
    return upstream(p.label, e);
  }
}

/** Same contract for CMS targets. Every target creates a draft, and success requires an id. */
export async function attemptCms(target: string, article: Article): Promise<PublishOutcome> {
  const p = CMS[target];
  if (!p) return { status: 404, body: { ok: false, code: 'invalid', error: `Unknown publishing target "${target}". Supported: ${Object.keys(CMS).join(', ')}.` } };
  const title = typeof article.title === 'string' ? article.title.trim() : '';
  const markdown = typeof article.markdown === 'string' ? article.markdown : '';
  if (!title || !markdown.trim()) return invalid('Article needs a title and body.');
  const missing = p.keys.filter(k => !v(k));
  if (missing.length) return needsKeysBody('target', target, p.label, missing, articleCopy(target, { ...article, title, markdown }));
  try {
    const r = await p.publish({ ...article, title, markdown });
    if (!r.id) return { status: 502, body: { ok: false, code: 'upstream_error', detail: `${p.label} accepted the draft but returned no id. Check the CMS before retrying.` } };
    return { status: 200, body: { ok: true, target, id: r.id, url: r.url ?? null, status: r.status ?? 'draft', draft: true } };
  } catch (e) {
    if (e instanceof NotConfigured) return needsKeysBody('target', target, p.label, e.keys, articleCopy(target, { ...article, title, markdown }));
    return upstream(p.label, e);
  }
}

