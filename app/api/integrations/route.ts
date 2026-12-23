import { NextResponse } from 'next/server';
import { featureStatus, envValue } from '@/lib/env';
import { publisherStatus } from '@/lib/publishers';
import { githubToken, vercelSession, verifyIntegration, TESTABLE, withTimeout, type VerifyResult } from '@/lib/integrations';
import { googleAccess, googleScopes, YOUTUBE_SCOPE } from '@/lib/google';
import { NOTIFY, notifyMissing, type NotifyChannel } from '@/lib/notify';
import { VIDEO_TARGETS, videoMissing, type VideoTarget } from '@/lib/videopub';
import { AVATAR, avatarMissing, type AvatarProvider } from '@/lib/avatar';
import { TTS, ttsMissing, type TtsProvider } from '@/lib/tts';
import { CAPTIONS, captionsMissing, type CaptionProvider } from '@/lib/captions';
import { MUSIC, musicMissing, type MusicProvider } from '@/lib/music';
import { xMode } from '@/lib/tokens';
import { searchSource } from '@/lib/search';
import { sanitize } from '@/lib/publicStatus';
import { requireActor, type Actor } from '@/lib/auth';
import { appCredsMissing, appCredsState } from '@/lib/appcreds';
import { byoState, withActorCreds } from '@/lib/byo';
import { CHANNEL_OAUTH, oauthStatus } from '@/lib/oauth';
export const dynamic = 'force-dynamic'; export const runtime = 'nodejs'; export const maxDuration = 30;

/**
 * Single source of truth for the Integrations page.
 *
 * Base `features`/`publishers` status is sanitized (env details stripped). The
 * `setup` block is deliberately NOT sanitized: it carries exact env variable
 * NAMES, provider console links and the result of live health checks, which are
 * setup instructions, never secret values. Rows use it to render one of three
 * honest states: Connected (proven just now), Configured (keys present, press
 * Test) or Needs keys (exact names + console link).
 */
export async function GET(req: Request) {
  const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
  // BYO credentials are loaded once for this request; every publisher/notify/verify helper
  // below resolves through `cred()` so the status matches what a publish would really use.
  return withActorCreds(actor, () => build(actor, new URL(req.url).origin));
}

async function build(actor: Actor, origin: string) {
  const f = featureStatus();
  // App credentials saved in the app (owner form) configure OAuth without env vars: re-derive
  // the env-only verdict so the rows don't say "needs keys" when the owner already pasted them.
  const [gMiss, mMiss, vMiss, ghMiss] = await Promise.all([
    appCredsMissing(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SESSION_SECRET']),
    appCredsMissing(['META_APP_ID', 'META_APP_SECRET', 'SESSION_SECRET']),
    appCredsMissing(['VERCEL_CLIENT_ID', 'VERCEL_CLIENT_SECRET', 'VERCEL_INTEGRATION_SLUG', 'SESSION_SECRET']),
    appCredsMissing(['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'SESSION_SECRET']),
  ]);
  f.github = { ...f.github, ok: ghMiss.length === 0, missing: ghMiss };
  f.google = { ...f.google, ok: gMiss.length === 0, missing: gMiss };
  f.meta = { ...f.meta, ok: mMiss.length === 0, missing: mMiss };
  f.vercel = { ...f.vercel, ok: vMiss.length === 0, missing: vMiss };
  const gh = await githubToken().catch(() => null);
  const vc = await vercelSession().catch(() => null);

  // OAuth connections are verified on load because they can silently expire. Env-token
  // integrations are only proven on an explicit Test so a page visit never spends credits.
  const checks: Record<string, VerifyResult> = {};
  if (gh) checks.github = (await verifyIntegration('github', { actor }))!;
  if (vc) checks.vercel = (await verifyIntegration('vercel', { actor }))!;

  let google: { connected: boolean; youtube: boolean; error?: string } = { connected: false, youtube: false };
  let gToken: string | null = null;
  if (f.google.ok) {
    try { gToken = await withTimeout(googleAccess(), 12_000, 'Google token refresh timed out. Try again.'); }
    catch (e) { google = { connected: false, youtube: false, error: e instanceof Error ? e.message : String(e) }; }
    if (gToken) {
      const scopes = await googleScopes().catch(() => [] as string[]);
      google = { connected: true, youtube: scopes.includes(YOUTUBE_SCOPE) };
      checks.google = (await verifyIntegration('google', { actor, googleToken: gToken }))!;
      if (!checks.google.ok) google.error = checks.google.detail;
    }
  }

  const pub = publisherStatus(); const xm = xMode();
  const oauth = await oauthStatus(actor, origin).catch(() => null);
  const warn: Record<string, string> = {};
  if (xm === 'oauth2' && !oauth?.x.connected) warn.x = 'X_ACCESS_TOKEN looks like an OAuth 2.0 user token, which expires after 2 hours. Add X_API_KEY, X_API_SECRET and X_ACCESS_SECRET to use non-expiring OAuth 1.0a keys.';
  if (envValue('TIKTOK_ACCESS_TOKEN') && !envValue('TIKTOK_REFRESH_TOKEN')) warn.tiktok = 'TikTok access tokens expire after 24 hours. Set TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET and TIKTOK_REFRESH_TOKEN for automatic refresh.';
  if (pub.social.linkedin?.ok && !oauth?.linkedin.connected) warn.linkedin = 'LinkedIn member tokens last 60 days and cannot be refreshed without partner access. Re-issue LINKEDIN_ACCESS_TOKEN before it expires.';
  if (pub.cms.medium?.ok) warn.medium = 'Medium no longer issues new integration tokens; existing tokens still work.';
  if (envValue('LINKEDIN_API_VERSION') && Number(envValue('LINKEDIN_API_VERSION')) < 202511) warn.linkedinVersion = `LINKEDIN_API_VERSION=${envValue('LINKEDIN_API_VERSION')} is sunset. Remove it to use 202610.`;

  /** Exact missing env keys per integration row (row ids match lib/setup.ts). */
  const missing: Record<string, string[]> = {
    github: f.github.missing, vercel: f.vercel.missing,
    ai: f.ai.ok ? [] : ['NVIDIA_API_KEY'],
    stripe: f.stripe.missing,
    google: f.google.missing, youtubeUpload: f.google.missing,
    pagespeed: [], grounded: f.grounded.ok ? [] : ['PERPLEXITY_API_KEY'],
    search: [], youtubeSearch: f.youtube.missing, xsearch: f.xsearch.missing, reddit: [],
    media: f.media.ok ? [] : ['REPLICATE_API_TOKEN', 'FAL_KEY'],
    'video:meta_page': videoMissing('meta_page'), 'video:meta_ads': videoMissing('meta_ads'), 'video:tiktok': videoMissing('tiktok'), 'video:youtube': f.google.missing,
    ...Object.fromEntries(Object.keys(AVATAR).map(k => [`avatar:${k}`, avatarMissing(k as AvatarProvider)])),
    ...Object.fromEntries(Object.keys(TTS).map(k => [`tts:${k}`, ttsMissing(k as TtsProvider)])),
    ...Object.fromEntries(Object.keys(pub.social).map(k => [`social:${k}`, pub.social[k].missing])),
    ...Object.fromEntries(Object.keys(pub.cms).map(k => [`cms:${k}`, pub.cms[k].missing])),
    ...Object.fromEntries(Object.keys(NOTIFY).map(k => [`notify:${k}`, notifyMissing(k as NotifyChannel)])),
    meta: f.meta.missing,
  };

  // One-click OAuth: a connected grant clears the row; a registered app with no grant yet
  // is "Configured" (press Connect); an unregistered app reports the exact app-credential
  // env names instead of the old per-user token names. Env/BYO tokens still count.
  if (oauth) {
    for (const [channel, provider] of Object.entries(CHANNEL_OAUTH)) {
      const st = oauth[provider];
      if (st.connected || pub.social[channel]?.ok) missing[`social:${channel}`] = [];
      else if (st.configured) missing[`social:${channel}`] = [];
      else missing[`social:${channel}`] = st.missing;
    }
    if (oauth.tiktok.connected) missing['video:tiktok'] = [];
  }

  /** Account/engine labels for rows that are configured but have no token to verify. */
  const hints: Record<string, string> = {};
  const src = searchSource();
  hints.search = { serper: 'Serper · Google results', brave: 'Brave Search', 'free-web': 'Keyless public search (low volume)' }[src] ?? src;
  if (f.ai.ok && f.ai.models) hints.ai = `${f.ai.models.provider} · ${f.ai.models.primary}`;
  if (f.media.ok) hints.media = envValue('REPLICATE_API_TOKEN') ? 'Replicate' : envValue('FAL_KEY') ? 'fal' : '';
  if (xm) hints.x = xm === 'oauth1' ? 'OAuth 1.0a user keys' : 'OAuth 2.0 user token (expires in 2h)';
  if (pub.social.linkedin?.ok) hints['social:linkedin'] = 'Member token · no refresh available';
  if (oauth) for (const [channel, provider] of Object.entries(CHANNEL_OAUTH)) {
    const st = oauth[provider];
    if (st.connected && st.account) hints[`social:${channel}`] = `Connected as ${st.account}`;
    else if (st.expired) hints[`social:${channel}`] = 'Connection expired — reconnect';
  }

  const base = sanitize({
    preview: f.preview, features: f, warn,
    connections: { github: { configured: f.github.ok || !!gh, connected: !!gh, login: gh?.login ?? null, avatar: (gh as { avatarUrl?: string | null } | null)?.avatarUrl ?? null }, vercel: { configured: f.vercel.ok || !!vc, connected: !!vc, source: vc?.source ?? null }, google: { configured: f.google.ok, ...google } },
    publishers: pub,
    notify: Object.fromEntries(Object.entries(NOTIFY).map(([k, n]) => [k, { label: n.label, missing: notifyMissing(k as NotifyChannel) }])),
    video: Object.fromEntries(Object.keys(VIDEO_TARGETS).map(k => [k, { label: VIDEO_TARGETS[k as VideoTarget].label, missing: videoMissing(k as VideoTarget) }])),
    avatar: Object.fromEntries(Object.keys(AVATAR).map(k => [k, { label: AVATAR[k as AvatarProvider].label, missing: avatarMissing(k as AvatarProvider) }])),
    tts: Object.fromEntries(Object.keys(TTS).map(k => [k, { label: TTS[k as TtsProvider].label, missing: ttsMissing(k as TtsProvider) }])),
    captions: Object.fromEntries(Object.keys(CAPTIONS).map(k => [k, { label: CAPTIONS[k as CaptionProvider].label, missing: captionsMissing(k as CaptionProvider) }])),
    music: Object.fromEntries(Object.keys(MUSIC).map(k => [k, { label: MUSIC[k as MusicProvider].label, missing: musicMissing(k as MusicProvider) }])),
    pagespeed: { keyed: !!envValue('PAGESPEED_API_KEY') },
  });

  return NextResponse.json({
    ...base,
    setup: {
      missing,
      hints,
      checks,
      testable: TESTABLE,
      /** Where a key is created. Public links only; no secrets. */
      configured: Object.fromEntries(Object.entries(missing).map(([id, m]) => [id, m.length === 0])),
      /** Owner-level OAuth app credentials (Google/Meta/Vercel/GitHub): flags + redirect URIs, never values. */
      app: await appCredsState(actor, origin),
      /** Per-workspace BYO credentials: which providers this actor already saved. */
      byo: await byoState(actor),
      /** One-click social OAuth: configured/connected/account/scopes per provider, never tokens. */
      oauth,
    },
  });
}
