'use client';
import { useEffect, useState, type ReactNode } from 'react';
import Icon from './Icon';
import { useWs, ErrorNote } from './ws';
import { api } from '@/lib/client/api';
import MetaConnect from './meta/MetaConnect';
import { DEFAULT_ASK, SETUP_PRIORITY, setupOf, type Setup } from '@/lib/setup';

type F = { ok: boolean; label: string; missing: string[]; note?: string };
type M = { label: string; missing: string[] };
type Check = { provider: string; ok: boolean; account: string | null; detail: string; ms: number; missing?: string[]; notConnected?: boolean; upstreamStatus?: number };
type AppProv = { provider: 'google' | 'meta' | 'vercel'; label: string; redirectUri: string; console: string; note: string; stored: boolean; configured: boolean; missing: string[] };
type AppState = { owner: boolean; claimable: boolean; ownerEmail: string | null; storage: boolean; providers: AppProv[] };
type ByoFieldMeta = { name: string; label: string; secret: boolean; url: boolean; optional: boolean; hint?: string };
type ByoSchema = { id: string; label: string; note: string; atLeastOne: boolean; fields: ByoFieldMeta[] };
type OAuthSt = { provider: string; label: string; configured: boolean; missing: string[]; connected: boolean; expired: boolean; account: string | null; scopes: string[]; expiresAt: string | null; connectUrl: string; redirectUri: string; console: string; review: string; pages?: { id: string; name: string; igUsername?: string }[]; pageId?: string | null };
const CHANNEL_OAUTH: Record<string, string> = { x: 'x', linkedin: 'linkedin', threads: 'threads', facebook: 'meta-social', instagram: 'meta-social', tiktok: 'tiktok' };
type S = {
  preview: boolean; features: Record<string, F>; warn: Record<string, string>;
  connections: { github: { configured: boolean; connected: boolean; login: string | null; avatar?: string | null }; vercel: { configured: boolean; connected: boolean; source: string | null }; google: { configured: boolean; connected: boolean; youtube: boolean; error?: string } };
  publishers: { social: Record<string, M & { ok: boolean }>; cms: Record<string, M & { ok: boolean }> };
  notify: Record<string, M>; video: Record<string, M>; avatar: Record<string, M>; tts: Record<string, M>; pagespeed: { keyed: boolean };
  setup: { missing: Record<string, string[]>; hints: Record<string, string>; checks: Record<string, Check>; testable: string[]; configured: Record<string, boolean>;
    app: AppState; byo: { saved: string[]; supported: string[]; schema: Record<string, ByoSchema> }; oauth?: Record<string, OAuthSt> | null };
};
type PillState = 'connected' | 'configured' | 'needs_keys';
type Row = {
  id: string; name: string; what: string; missing?: string[];
  /** true = credential stored, false = provider configured but nothing connected yet, null/undefined = not applicable. */
  connected?: boolean | null;
  /** Account or engine label for a configured row (e.g. "Serper · Google results"). */
  hint?: string; warn?: string;
  configure?: ReactNode; connectUrl?: string; extra?: ReactNode; oauth?: OAuthSt;
};
type Verified = { account: string | null; at: number };

const LS_KEY = 'kx_verified_v1';
const CONNECT_QUEUE_KEY = 'kx_connect_all_queue_v1';
const ago = (ts: number) => {
  const s = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (s < 90) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
};

function pillOf(r: Row, check?: Check, owner = false): { state: PillState; label: string; cls: string } {
  if (check?.ok) return { state: 'connected', label: 'Connected', cls: 'on' };
  if (r.connected === true && !check) return { state: 'connected', label: 'Connected', cls: 'on' };
  if ((r.missing ?? []).length) return { state: 'needs_keys', label: owner ? 'Needs setup' : 'Not enabled', cls: 'off' };
  // A configured provider whose credential exists is not green until a call proves it.
  return { state: 'configured', label: r.connected === false ? 'Configured' : 'Configured', cls: 'warn' };
}

const origin = () => (typeof window !== 'undefined' ? window.location.origin : 'https://ikarvo-one.vercel.app');
const exact = (t: string) => t.split('APP_URL').join(origin());
const checklistText = (st: Setup) => [
  `# ${st.consoleLabel}`,
  st.console, '',
  'Environment variables to add in Vercel → Settings → Environment Variables, then redeploy:',
  ...st.env.map(k => `${k}=`), '',
  'Steps:',
  ...st.steps.map((s, i) => `${i + 1}. ${exact(s)}`), '',
  `Cost: ${st.tier}`, '',
  `Who can add them: ${st.ask ?? DEFAULT_ASK}`,
].join('\n');

/**
 * Owner-level OAuth app credentials (Google / Meta / Vercel). Saving them here configures the
 * Connect button immediately — no environment change and no redeploy. Non-owners are told who
 * can change them instead of being shown a dead form.
 */
function AppCredForm({ p, state, onDone }: { p: AppProv; state: AppState; onDone: () => void }) {
  const { toast } = useWs();
  const [v, setV] = useState<Record<string, string>>({ clientId: '', clientSecret: '', slug: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  if (!state.owner) return <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
    <b className="small">App credentials</b>
    <p className="small muted"><Icon name="lock" size={12} /> {state.claimable ? 'Sign in to be the workspace owner and add these credentials.' : `App credentials for this workspace are managed by ${state.ownerEmail ?? 'the workspace owner'}. Ask them to add them from Integrations — no environment change is needed.`}</p>
  </div>;
  const save = async () => {
    setBusy(true); setErr('');
    try {
      await api('/api/integrations/app-credentials', { provider: p.provider, clientId: v.clientId, clientSecret: v.clientSecret, slug: v.slug });
      toast(`${p.label.split(' (')[0]} app credentials saved`); setV({ clientId: '', clientSecret: '', slug: '' }); onDone();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setErr('');
    try {
      const r = await fetch(`/api/integrations/app-credentials?provider=${encodeURIComponent(p.provider)}`, { method: 'DELETE' });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d?.error || `Request failed (${r.status}).`);
      toast('Stored app credentials removed'); onDone();
    }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const copyUri = async () => {
    try { await navigator.clipboard.writeText(p.redirectUri); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { setErr('Copy failed — select the redirect URI manually.'); }
  };
  return <div style={{ display: 'grid', gap: 8, minWidth: 0 }}>
    <b className="small">App credentials (no redeploy)</b>
    <p className="small muted">{p.note}</p>
    <p className="small muted" style={{ overflowWrap: 'anywhere' }}>Redirect URI to paste into the provider console: <code>{p.redirectUri}</code>{' '}
      <button type="button" className="btn ghost sm" onClick={copyUri}>{copied ? 'Copied' : 'Copy'}</button></p>
    {p.configured
      ? <p className="small muted"><Icon name="check" size={11} /> Configured{p.stored ? ' · saved in this workspace' : ' · from deployment env'}{p.missing.length ? ` · still missing ${p.missing.join(', ')}` : ''}</p>
      : <p className="small warn-text">⚠ Missing {p.missing.join(', ') || 'credentials'}.</p>}
    <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', minWidth: 0 }}>
      <label className="label">Client ID<input className="input" autoComplete="off" value={v.clientId} onChange={e => setV({ ...v, clientId: e.target.value })} /></label>
      <label className="label">Client secret<input className="input" type="password" autoComplete="off" value={v.clientSecret} onChange={e => setV({ ...v, clientSecret: e.target.value })} /></label>
      {p.provider === 'vercel' && <label className="label">Integration slug<input className="input" autoComplete="off" placeholder="my-ikarvo-integration" value={v.slug} onChange={e => setV({ ...v, slug: e.target.value })} /></label>}
    </div>
    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      <button type="button" className="btn sm" disabled={busy || !v.clientId.trim() || !v.clientSecret.trim() || (p.provider === 'vercel' && !v.slug.trim())} onClick={save}>{busy ? 'Saving…' : 'Save app credentials'}</button>
      {p.stored && <button type="button" className="btn ghost sm" disabled={busy} onClick={remove}>Remove stored credentials</button>}
      <a className="btn ghost sm" href={p.console} target="_blank" rel="noreferrer">Open console</a>
    </div>
    {err && <p className="small warn-text">⚠ {err}</p>}
  </div>;
}

/** One-click OAuth start link with a clear loading state while the browser leaves for the provider. */
function ConnectLink({ href, label }: { href: string; label: string }) {
  const [going, setGoing] = useState(false);
  useEffect(() => {
    const reset = () => setGoing(false);
    window.addEventListener('pageshow', reset);
    return () => window.removeEventListener('pageshow', reset);
  }, []);
  return <a className="btn sm" href={href} aria-busy={going} aria-disabled={going} onClick={e => { if (going) { e.preventDefault(); return; } setGoing(true); }}>
    {going ? <><span className="spin" /> Connecting…</> : label}
  </a>;
}

/** GitHub avatar from GitHub's CDN, with a readable fallback when it is missing or blocked. */
function GhAvatar({ src, login }: { src?: string | null; login: string }) {
  const [failed, setFailed] = useState(false);
  const safe = !!src && src.startsWith('https://avatars.githubusercontent.com/');
  if (!safe || failed) return <span className="avatar" title={`@${login}`} aria-hidden="true">{login.slice(0, 2).toUpperCase()}</span>;
  // eslint-disable-next-line @next/next/no-img-element -- GitHub avatar served from avatars.githubusercontent.com
  return <img src={src} alt={`@${login} avatar`} width={28} height={28} referrerPolicy="no-referrer" onError={() => setFailed(true)} style={{ width: 28, height: 28, borderRadius: '50%', objectFit: 'cover', border: '1px solid var(--line)', flex: 'none' }} />;
}

/** Per-workspace "bring your own" credentials for token-based providers. Saved values are sealed and never echoed. */
function ByoForm({ id, schema, saved, onDone }: { id: string; schema: ByoSchema; saved: boolean; onDone: () => void }) {
  const { toast } = useWs();
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      await api('/api/integrations/credentials', { provider: id, fields: v });
      const chk = await api<Check>('/api/integrations/test', { provider: id });
      if (chk.ok) { setMsg({ ok: true, text: `Connected: ${chk.account ?? 'verified'}` }); toast(`${schema.label}: ${chk.account ?? 'verified'}`); }
      else setMsg({ ok: false, text: chk.detail || 'Credentials saved, but the connection test failed.' });
      setV({}); onDone();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/integrations/credentials?provider=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d?.error || `Request failed (${r.status}).`);
      toast('Your own connection removed'); onDone();
    }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); }
  };
  return <div style={{ display: 'grid', gap: 8, borderTop: '1px dashed var(--line)', paddingTop: 10, minWidth: 0 }}>
    <b className="small">Use your own connection</b>
    <p className="small muted">{schema.note} Stored sealed for this workspace; deployment keys still work as a fallback.</p>
    <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', minWidth: 0 }}>
      {schema.fields.map(f => <label key={f.name} className="label">{f.label}{f.optional ? ' (optional)' : ''}
        <input className="input" type={f.secret ? 'password' : 'text'} autoComplete="off" placeholder={f.hint ?? ''} value={v[f.name] ?? ''} onChange={e => setV({ ...v, [f.name]: e.target.value })} />
      </label>)}
    </div>
    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      <button type="button" className="btn sm" disabled={busy} onClick={save}>{busy ? 'Saving & testing…' : 'Save & test'}</button>
      {saved && <button type="button" className="btn ghost sm" disabled={busy} onClick={remove}>Remove</button>}
      {saved && <span className="small muted"><Icon name="check" size={11} /> Your own credentials are saved</span>}
    </div>
    {msg && <p className={`small ${msg.ok ? '' : 'warn-text'}`}>{msg.ok ? '✓ ' : '⚠ '}{msg.text}</p>}
  </div>;
}

export default function Integrations() {
  const { toast } = useWs();
  const [s, setS] = useState<S | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState('');
  const [tests, setTests] = useState<Record<string, Check>>({});
  const [verified, setVerified] = useState<Record<string, Verified>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState('');
  const [connectAllMessage, setConnectAllMessage] = useState('');

  const load = () => fetch('/api/integrations', { cache: 'no-store' }).then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j?.error || 'Could not load integrations.'); setS(j); }).catch(setError);
  useEffect(() => {
    load();
    try { setVerified(JSON.parse(localStorage.getItem(LS_KEY) || '{}') as Record<string, Verified>); } catch { /* no cache */ }
    const q = new URLSearchParams(location.search);
    const connected = q.get('connected');
    if (connected) {
      toast(`${connected} connected`);
      try {
        const queued = JSON.parse(sessionStorage.getItem(CONNECT_QUEUE_KEY) || '[]') as { name: string; url: string }[];
        if (queued.length) {
          queued.shift();
          if (queued.length) {
            sessionStorage.setItem(CONNECT_QUEUE_KEY, JSON.stringify(queued));
            setConnectAllMessage(`${connected} connected. Next: ${queued[0].name}.`);
            window.setTimeout(() => window.location.assign(queued[0].url), 900);
          } else {
            sessionStorage.removeItem(CONNECT_QUEUE_KEY);
            setConnectAllMessage('All queued OAuth connections are complete.');
          }
        }
      } catch { sessionStorage.removeItem(CONNECT_QUEUE_KEY); }
    }
    const errCode = q.get('error');
    if (errCode) {
      sessionStorage.removeItem(CONNECT_QUEUE_KEY);
      setConnectAllMessage('Connect-all stopped because a provider did not complete. Review the message below, then restart when ready.');
      const msg = /state/.test(errCode) ? 'Connection link expired or started on another domain/browser. Press Connect again.'
        : /access_denied|declined/.test(errCode) ? 'Access was declined — no connection was saved. Press Connect to try again.'
        : /signin/.test(errCode) ? 'Sign in to Ikarvo first, then reconnect.'
        : /redirect/.test(errCode) ? 'Redirect URI mismatch — copy the exact URI from the row setup into the provider console.'
        : `Connection failed (${errCode.slice(0, 80)}). Open the row setup and press Connect again.`;
      setError(new Error(msg));
    }
    if (q.get('connected') || errCode) { q.delete('connected'); q.delete('error'); history.replaceState(null, '', `${location.pathname}${q.toString() ? `?${q}` : ''}`); }
  }, [toast]);

  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(''), 1600); return () => clearTimeout(t); }, [copied]);

  const copy = async (label: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(label); toast('Copied'); }
    catch { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); setCopied(label); } finally { ta.remove(); } }
  };
  const saveVerified = (provider: string, v: Verified) => {
    setVerified(prev => { const next = { ...prev, [provider]: v }; try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch { /* quota */ } return next; });
  };
  const forgetVerified = (provider: string) => {
    setVerified(prev => { const next = { ...prev }; delete next[provider]; try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch { /* quota */ } return next; });
  };

  const disconnect = async (p: string) => { setBusy(p); try { const r = await api<{ revoked?: boolean }>(`/api/${p}/disconnect`, {}); toast(`${p} disconnected${r.revoked ? ' and access revoked' : ''}`); load(); } catch (e) { setError(e); } finally { setBusy(''); } };
  const selectPage = async (pageId: string) => { setBusy('meta-social'); try { await api('/api/oauth/meta-social/select', { pageId }); toast('Publishing Page updated'); load(); } catch (e) { setError(e); } finally { setBusy(''); } };
  const sendTest = async (c: string) => { setBusy(c); try { await api('/api/notify/test', { channel: c }); toast(`Test message sent to ${c}`); } catch (e) { setError(e); } finally { setBusy(''); } };

  if (!s) return <div className="page"><header className="page-head"><div><span className="kicker">Connections</span><h1>Integrations</h1></div></header>{error ? <div><ErrorNote error={error} /><button className="btn sm" onClick={() => { setError(null); setS(null); load(); }}>Retry</button></div> : <div className="int-skel" aria-busy="true" aria-label="Checking every integration">{[0, 1, 2, 3, 4].map(i => <span key={i} className="sk" style={{ height: 64, borderRadius: 12 }} />)}<p className="small muted"><span className="spin" /> Checking every integration…</p></div>}</div>;

  const f = s.features; const c = s.connections;
  const miss = (id: string) => s.setup.missing[id] ?? [];
  const provOf = (id: string) => setupOf(id)?.provider ?? id;
  const checkFor = (id: string): Check | undefined => tests[provOf(id)] ?? s.setup.checks[provOf(id)];
  const btn = (href: string, label: string) => <ConnectLink href={href} label={label} />;
  const ghost = (p: string, label: string, onClick: () => void) => <button className="btn ghost sm" disabled={busy === p} onClick={onClick}>{busy === p ? 'Working…' : label}</button>;
  const off = (p: string) => ghost(p, 'Disconnect', () => disconnect(p));

  const runTest = async (r: Row) => {
    const provider = provOf(r.id); setBusy(provider);
    try {
      const res = await api<Check>('/api/integrations/test', { provider });
      setTests(t => ({ ...t, [provider]: res }));
      if (res.ok) { saveVerified(provider, { account: res.account, at: Date.now() }); toast(`${r.name}: ${res.account ?? 'verified'}`); }
      else { forgetVerified(provider); if (res.notConnected) toast(`${r.name} is configured but not connected yet.`, 'err'); else toast(`${r.name}: ${res.detail || 'health check failed'}`, 'err'); }
    } catch (e) { setError(e); } finally { setBusy(''); }
  };

  const rows: Record<string, Row> = {};
  const add = (r: Row) => { rows[r.id] = r; return r; };

  add({ id: 'github', name: 'GitHub', what: 'Push apps to repos you own, commit articles and open SEO fix pull requests.', missing: miss('github'), connected: f.github.ok ? c.github.connected : null,
    hint: c.github.connected && c.github.login ? `Connected as @${c.github.login}` : undefined,
    connectUrl: f.github.ok && !c.github.connected ? '/api/github/connect' : undefined,
    configure: f.github.ok && !c.github.connected ? btn('/api/github/connect', 'Connect') : null,
    extra: c.github.connected ? <>{c.github.login && <GhAvatar src={c.github.avatar} login={c.github.login} />}{off('github')}</> : null });
  add({ id: 'vercel', name: 'Vercel', what: 'Deploy your apps to your own Vercel account and get a live URL.', missing: miss('vercel'), connected: f.vercel.ok ? c.vercel.connected : null,
    hint: c.vercel.source === 'env' ? 'Server token (single-owner mode)' : undefined,
    connectUrl: f.vercel.ok && !c.vercel.connected ? '/api/vercel/connect' : undefined,
    configure: f.vercel.ok && !c.vercel.connected ? btn('/api/vercel/connect', 'Connect') : null, extra: c.vercel.connected && c.vercel.source === 'oauth' ? off('vercel') : null });
  add({ id: 'ai', name: 'AI generation', what: 'Writes apps, ads, strategy, posts and articles. Availability comes from aiProvider(); no fixed key name is required.', missing: miss('ai'), hint: s.setup.hints.ai });
  add({ id: 'stripe', name: 'Stripe', what: 'Secure checkout and self-serve billing for paid plans.', missing: miss('stripe'), hint: f.stripe.ok ? 'Live keys present' : undefined, extra: <a className="btn ghost sm" href="/app?view=billing">Billing</a> });
  add({ id: 'google', name: 'Google Search Console + GA4', what: 'Read-only OAuth (webmasters.readonly, analytics.readonly). The refresh token is sealed and refreshed per request; revoked on disconnect.', missing: miss('google'),
    connected: f.google.ok ? c.google.connected : null, warn: c.google.error,
    connectUrl: f.google.ok && !c.google.connected ? '/api/google/connect?back=integrations' : undefined,
    configure: f.google.ok && !c.google.connected ? btn('/api/google/connect?back=integrations', 'Connect') : null,
    extra: c.google.connected ? <>{off('google')}<a className="btn ghost sm" href="/app?view=marketing&tab=analytics">Open</a></> : null });
  add({ id: 'youtubeUpload', name: 'YouTube upload', what: 'Adds youtube.upload to the same Google grant (incremental consent). Unaudited apps upload as private.', missing: miss('youtubeUpload'),
    connected: f.google.ok ? c.google.youtube : null, hint: c.google.youtube ? 'youtube.upload scope granted' : undefined,
    connectUrl: f.google.ok && !c.google.youtube ? '/api/google/connect?youtube=1&back=integrations' : undefined,
    configure: f.google.ok && !c.google.youtube ? btn('/api/google/connect?youtube=1&back=integrations', c.google.connected ? 'Add YouTube' : 'Connect') : null });
  add({ id: 'pagespeed', name: 'PageSpeed Insights', what: 'Lighthouse scores. Works without a key at low volume; a key avoids shared-quota 429s.', missing: [], hint: s.pagespeed.keyed ? 'Own API key' : 'Shared quota (no key)' });
  add({ id: 'grounded', name: 'Search-grounded answers', what: 'Perplexity Sonar or OpenRouter :online for AI-visibility checks.', missing: miss('grounded'), hint: f.grounded.note });
  add({ id: 'search', name: 'Web search', what: 'Brave or Serper, for competitors and backlinks.', missing: miss('search'), hint: s.setup.hints.search });
  add({ id: 'youtubeSearch', name: 'YouTube Data API', what: 'Creator search with subscriber counts.', missing: miss('youtubeSearch'), hint: 'API key (no OAuth needed)' });
  add({ id: 'xsearch', name: 'X recent search', what: 'Creator search on X (app bearer token).', missing: miss('xsearch'), hint: 'App-only bearer token' });
  add({ id: 'reddit', name: 'Reddit', what: 'OAuth app-only search; optional because anonymous search is often blocked.', missing: miss('reddit'), hint: 'Anonymous search (optional OAuth client)' });
  add({ id: 'media', name: 'Replicate / fal footage', what: 'AI b-roll images and clips (no lip-sync).', missing: miss('media'), hint: s.setup.hints.media });

  Object.entries(s.avatar).forEach(([k, a]) => add({ id: `avatar:${k}`, name: a.label, what: k === 'heygen' ? 'Lip-synced avatar video, API v3 (/v3/videos).' : k === 'synthesia' ? 'Lip-synced presenter video.' : 'Lip-synced creator video (/api/lipsyncs/).', missing: miss(`avatar:${k}`) }));
  Object.entries(s.tts).forEach(([k, a]) => add({ id: `tts:${k}`, name: a.label, what: k === 'elevenlabs' ? 'Voiceover with word timings → exact captions.' : k === 'gemini' ? 'Free voice option; captions are estimated from the script.' : 'Voiceover (gpt-4o-mini-tts). Captions are estimated from the script.', missing: miss(`tts:${k}`) }));

  Object.entries(s.video).forEach(([k, a]) => add({ id: `video:${k}`, name: a.label, missing: miss(`video:${k}`),
    what: k === 'meta_page' ? 'Graph API /{page}/videos, unpublished by default.' : k === 'meta_ads' ? 'Graph API /act_{id}/advideos → use in Ads Manager.' : k === 'tiktok' ? 'Content Posting API inbox upload (video.upload scope). Tokens auto-refresh with a refresh token.' : 'Resumable upload (videos.insert).',
    connected: k === 'youtube' && !miss(`video:youtube`).length ? c.google.youtube : null, warn: k === 'tiktok' ? s.warn.tiktok : undefined }));
  Object.entries(s.publishers.social).forEach(([k, p]) => {
    const oa = CHANNEL_OAUTH[k] ? s.setup.oauth?.[CHANNEL_OAUTH[k]] : undefined;
    const pagePick = k === 'facebook' && oa?.connected && (oa.pages?.length ?? 0) > 1
      ? <select className="input" style={{ width: 'auto' }} aria-label="Publishing Page" value={oa.pageId ?? ''} disabled={busy === 'meta-social'} onChange={e => selectPage(e.target.value)}>
          {oa.pages!.map(pg => <option key={pg.id} value={pg.id}>{pg.name}{pg.igUsername ? ` · @${pg.igUsername}` : ''}</option>)}
        </select> : null;
    add({ id: `social:${k}`, name: p.label, missing: miss(`social:${k}`), oauth: oa,
      what: k === 'x' ? 'One-click OAuth 2.0 (PKCE, offline.access refresh) → POST /2/tweets.' : k === 'linkedin' ? 'One-click OAuth (openid, profile, w_member_social) → Posts API.' : k === 'tiktok' ? 'One-click Login Kit OAuth; video.upload sends drafts to your inbox, direct post needs video.publish approval.' : k === 'instagram' ? 'Same Facebook grant as the Page row; content publishing (image container → publish).' : k === 'threads' ? 'One-click Threads OAuth (threads_basic, threads_content_publish), 60-day token auto-refreshed.' : k === 'bluesky' ? 'AT Protocol app password.' : 'One-click Facebook Login grant for the Page you pick (separate from Meta Ads).',
      connected: oa ? oa.connected : null,
      hint: s.setup.hints[`social:${k}`] ?? s.setup.hints[k] ?? (oa?.connected && oa.account ? `Connected as ${oa.account}` : undefined),
      warn: s.warn[k] ?? (k === 'linkedin' ? s.warn.linkedinVersion : undefined) ?? (oa?.expired ? 'Connection expired — press Reconnect.' : undefined),
      connectUrl: oa && oa.configured && !oa.connected ? oa.connectUrl : undefined,
      configure: oa && oa.configured && !oa.connected ? btn(oa.connectUrl, oa.expired ? 'Reconnect' : 'Connect') : null,
      extra: oa?.connected ? <>{pagePick}{k !== 'instagram' ? ghost(`oauth/${oa.provider}`, 'Disconnect', () => disconnect(`oauth/${oa.provider}`)) : null}</> : null });
  });
  Object.entries(s.publishers.cms).forEach(([k, p]) => add({ id: `cms:${k}`, name: p.label, what: 'Draft created through the official API.', missing: miss(`cms:${k}`), warn: s.warn[k] }));
  Object.entries(s.notify).forEach(([k, n]) => add({ id: `notify:${k}`, name: n.label, missing: miss(`notify:${k}`),
    what: k === 'telegram' ? 'Bot API sendMessage to your chat: daily digest + test.' : 'Cloud API text message (24h customer-service window applies; use a template outside it).',
    extra: !miss(`notify:${k}`).length ? ghost(k, 'Send test', () => sendTest(k)) : null }));

  for (const id of s.setup.byo.saved) {
    const r = Object.values(rows).find(x => provOf(x.id) === id && !x.hint);
    if (r) r.hint = 'Using your own saved connection';
  }
  const allRows = Object.values(rows);
  const pillFor = (r: Row) => pillOf(r, checkFor(r.id), s.setup.app.owner);
  const owner = s.setup.app.owner;
  const connectedRows = allRows.filter(r => pillFor(r).state === 'connected');
  const needKeys = allRows.filter(r => pillFor(r).state === 'needs_keys');
  // Reuse each provider's existing OAuth URL as a centralized one-click entry point.
  const quickConnectRows = allRows.filter(r => !!r.connectUrl && pillFor(r).state !== 'connected');
  const connectAllItems: { name: string; url: string }[] = [];
  const queuedProviders = new Set<string>();
  const googleNeedsBase = quickConnectRows.some(r => r.id === 'google');
  for (const r of quickConnectRows) {
    if (r.id === 'google' && quickConnectRows.some(x => x.id === 'youtubeUpload')) {
      connectAllItems.push({ name: 'Google + YouTube', url: '/api/google/connect?youtube=1&back=integrations' });
      queuedProviders.add('google'); queuedProviders.add('youtubeUpload');
      continue;
    }
    if (r.id === 'youtubeUpload' && googleNeedsBase) continue;
    if (queuedProviders.has(r.oauth?.provider ?? r.id)) continue;
    queuedProviders.add(r.oauth?.provider ?? r.id);
    if (r.connectUrl) connectAllItems.push({ name: r.name, url: r.connectUrl });
  }

  const connectAll = () => {
    if (!connectAllItems.length) return;
    sessionStorage.setItem(CONNECT_QUEUE_KEY, JSON.stringify(connectAllItems));
    setConnectAllMessage(`Starting ${connectAllItems.length} provider authorizations. Approve each provider to continue.`);
    window.location.assign(connectAllItems[0].url);
  };
  const next = SETUP_PRIORITY.map(id => rows[id]).find(r => r && pillFor(r).state !== 'connected') ?? allRows.find(r => pillFor(r).state !== 'connected');

  const focus = (id: string) => { setOpen(o => ({ ...o, [id]: true })); document.getElementById(`int-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); };

  const rowView = (r: Row) => {
    const st = setupOf(r.id);
    const provider = provOf(r.id);
    const appP = s.setup.app.providers.find(x => x.provider === provider);
    const byo = s.setup.byo.schema[provider];
    const byoSaved = s.setup.byo.saved.includes(provider);
    const check = checkFor(r.id);
    const pill = pillFor(r);
    const isOpen = !!open[r.id];
    const canTest = !!st && s.setup.testable.includes(provider) && (r.missing ?? []).length === 0 && r.connected !== false;
    const failure = check && !check.ok && !check.notConnected ? check.detail : '';
    const live = check?.ok ? { account: check.account, at: null as number | null, detail: check.detail } : (verified[provider] ? { ...verified[provider], detail: '' } : null);
    return <div key={r.id} id={`int-${r.id}`} className="int-row" style={{ alignItems: 'start' }}>
      <div style={{ minWidth: 0 }}>
        <b>{r.name}</b>
        <p className="small muted">{r.what}</p>
        {r.hint && <p className="small muted">{r.hint}</p>}
        {!owner && !(r.missing ?? []).length && !r.connected && <p className="small muted"><Icon name="lock" size={11} /> Not enabled in this workspace yet. Press Connect to authorize it.</p>}
        {!owner && !!(r.missing ?? []).length && <p className="small muted"><Icon name="lock" size={11} /> Not enabled in this workspace yet. Ask the workspace owner to switch it on — you will not have to paste any keys.</p>}
        {!!failure && <p className="small warn-text">⚠ {failure}</p>}
        {!!r.warn && <p className="small warn-text">⚠ {r.warn}</p>}
        {live && <p className="small muted"><Icon name="check" size={11} /> Verified {live.at ? ago(live.at) : 'just now'} · {live.account ?? 'connected'}{live.detail ? ` · ${live.detail}` : ''}</p>}
        {st && owner && <button type="button" className="btn ghost sm" style={{ marginTop: 8 }} aria-expanded={isOpen} onClick={() => setOpen(o => ({ ...o, [r.id]: !o[r.id] }))}>
          <Icon name="settings" size={12} /> {isOpen ? 'Hide setup' : (r.missing ?? []).length ? 'How to enable' : 'Setup & test history'}
        </button>}
      </div>
      <div><span className={`pill ${pill.cls}`}><i />{pill.label}</span></div>
      <div className="int-act">
        {r.configure}
        {byo && !isOpen && pill.state !== 'connected' && <button type="button" className="btn ghost sm" onClick={() => setOpen(o => ({ ...o, [r.id]: true }))}><Icon name="lock" size={12} /> Use your own</button>}
        {canTest && <button type="button" className="btn ghost sm" disabled={busy === provider} onClick={() => runTest(r)}><Icon name="bolt" size={12} /> {busy === provider ? 'Testing…' : 'Test'}</button>}
        {r.extra}
      </div>
      {isOpen && st && <div style={{ gridColumn: '1 / -1', borderTop: '1px dashed var(--line)', paddingTop: 12, display: 'grid', gap: 8, minWidth: 0 }}>
        {owner && <p className="small muted">{st.consoleLabel} · {st.tier}</p>}
        {owner && <ol className="small" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>{st.steps.map((x, i) => <li key={i}>{exact(x)}</li>)}</ol>}
        {owner && <div className="envs">{st.env.map(k => <code key={k}>{k}</code>)}</div>}
        {owner && <p className="small muted"><Icon name="users" size={11} /> {st.ask ?? DEFAULT_ASK}</p>}
        {owner && <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn ghost sm" onClick={() => copy(`checklist:${r.id}`, checklistText(st))}><Icon name={copied === `checklist:${r.id}` ? 'check' : 'copy'} size={12} /> {copied === `checklist:${r.id}` ? 'Copied' : 'Copy checklist'}</button>
          {canTest && <button type="button" className="btn ghost sm" disabled={busy === provider} onClick={() => runTest(r)}><Icon name="bolt" size={12} /> Test connection</button>}
          <a className="btn ghost sm" href={st.console} target="_blank" rel="noreferrer"><Icon name="arrow" size={12} /> Open console</a>
        </div>}
        {owner && !!(r.missing ?? []).length && !appP && !byo && <p className="small muted">Add the variables above in Vercel → Settings → Environment Variables, then redeploy. This page re-checks on load.</p>}
        {r.oauth && owner && <p className="small muted" style={{ overflowWrap: 'anywhere' }}>OAuth redirect URI (exact, copy-paste): <code>{r.oauth.redirectUri}</code>{' '}
          <button type="button" className="btn ghost sm" onClick={() => copy(`uri:${r.id}`, r.oauth!.redirectUri)}>{copied === `uri:${r.id}` ? 'Copied' : 'Copy URI'}</button><br />{r.oauth.review}{r.oauth.connected && r.oauth.scopes.length ? <><br />Granted scopes: {r.oauth.scopes.join(', ')}</> : null}</p>}
        {appP && <AppCredForm p={appP} state={s.setup.app} onDone={load} />}
        {byo && <ByoForm id={provider} schema={byo} saved={byoSaved} onDone={load} />}
        {owner && !!(r.missing ?? []).length && (appP || byo) && <p className="small muted">You can add the variables above in the deployment env (Vercel → Settings → Environment Variables, then redeploy) or save them here for this workspace without a redeploy.</p>}
      </div>}
    </div>;

  };

  const section = (title: string, ids: string[], sub?: string) => {
    const list = ids.map(id => rows[id]).filter(Boolean) as Row[];
    if (!list.length) return null;
    return <section className="int-sec"><div className="int-head"><h2 className="h2">{title}</h2>{sub && <p className="small muted">{sub}</p>}
      <span className="small muted">{list.filter(r => (r.missing ?? []).length === 0).length}/{list.length} configured</span></div>
      <div className="int-rows">{list.map(rowView)}</div></section>;
  };

  return <div className="page integ-page">
    <header className="page-head"><div><span className="kicker">Connections</span><h1>Integrations</h1>
      <p>{owner ? 'One-time setup, then everyone just presses Connect: this page shows Connected (a live call proved it), Needs setup (owner action), and Configured. Users never paste keys — open a row to register the app for the whole workspace.' : 'Connect the accounts you already use. Every row shows Connected once a live call proves it; rows marked Not enabled are switched on by your workspace owner, and you will never have to paste keys for those.'}</p></div>
      <div className="row"><span className="chip">{connectedRows.length}/{allRows.length} connected</span><button className="btn sm" onClick={() => { setS(null); load(); }}><Icon name="refresh" />Re-check</button></div></header>
    <ErrorNote error={error} onClose={() => setError(null)} />

    {quickConnectRows.length > 0 && <section className="int-sec" aria-labelledby="quick-connect-title">
      <div className="int-head"><h2 className="h2" id="quick-connect-title">Quick connect</h2>
        <p className="small muted">Start all ready OAuth connections together. Each provider still requires your approval; key-based integrations keep their own setup.</p>
        <span className="small muted">{quickConnectRows.length} ready</span></div>
      <div className="row" style={{ padding: '12px 18px 0', flexWrap: 'wrap', gap: 8 }}>
        <button type="button" className="btn" onClick={connectAll}>Connect all ready ({connectAllItems.length})</button>
        {connectAllMessage && <span className="small muted" role="status" aria-live="polite">{connectAllMessage}</span>}
      </div>
      <div className="int-rows">{quickConnectRows.map(r => <div className="int-row" key={`quick-${r.id}`}>
        <div style={{ minWidth: 0 }}><b>{r.name}</b><p className="small muted">{r.what}</p></div>
        <span className="pill warn"><i />Ready to connect</span>
        <div className="int-act">{r.configure}</div>
      </div>)}</div>
    </section>}

    <section className="int-sec">
      <div className="int-head"><h2 className="h2">Setup checklist</h2><p className="small muted">{connectedRows.length} of {allRows.length} connected{needKeys.length ? ` · ${needKeys.length} need keys` : ''}</p></div>
      <div className="int-rows" style={{ padding: '14px 18px', display: 'grid', gap: 12 }}>
        <div className="row between" style={{ alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ minWidth: 0 }}>
            <b>{next ? `${next.name} is the next best step` : 'All integrations are connected and verified'}</b>
            <p className="small muted">{next ? (pillFor(next).state === 'needs_keys' ? `Add ${(next.missing ?? []).join(', ')} from the provider console, then press Connect.` : 'Keys are present. Press Test to prove the credential works.') : 'Nothing left to configure; press Re-check any time.'}</p>
          </div>
          {next && <button className="btn sm" onClick={() => focus(next.id)}>How to enable</button>}
        </div>
        <div className="chips">{SETUP_PRIORITY.map(id => {
          const r = rows[id]; if (!r) return null; const p = pillFor(r); const cls = p.state === 'connected' ? 'good' : p.state === 'needs_keys' ? 'bad' : '';
          return <button key={id} type="button" className={`chip ${cls}`} style={{ cursor: 'pointer' }} title={p.label} onClick={() => focus(id)}>{r.name}</button>;
        })}</div>
      </div>
    </section>

    {section('Build & deploy', ['github', 'vercel'])}
    {section('AI & billing', ['ai', 'stripe'])}
    {section('Analytics & research', ['google', 'youtubeUpload', 'pagespeed', 'grounded', 'search', 'youtubeSearch', 'xsearch', 'reddit'])}
    {(() => {
      const mp = s.setup.app.providers.find(x => x.provider === 'meta'); if (!mp) return null;
      return <section className="int-sec"><div className="int-head"><h2 className="h2">Meta app credentials</h2><p className="small muted">Facebook Login needs an app id and secret before “Connect Meta Ads” can start.</p></div>
        <div className="int-rows" style={{ padding: '14px 18px' }}><AppCredForm p={mp} state={s.setup.app} onDone={load} /></div></section>;
    })()}
    <MetaConnect />
    {section('Ad production', ['media', 'avatar:heygen', 'avatar:synthesia', 'avatar:creatify', 'avatar:did', 'avatar:omnihuman', 'avatar:latentsync', 'avatar:sadtalker', 'tts:gemini', 'tts:elevenlabs', 'tts:openai'], 'Used by Ad Studio → UGC ads')}
    {section('Ad delivery', ['video:meta_page', 'video:meta_ads', 'video:tiktok', 'video:youtube'], 'Uploads the exported file itself; no public URL needed')}
    {section('Social publishing', ['social:x', 'social:linkedin', 'social:threads', 'social:bluesky', 'social:facebook', 'social:instagram', 'social:tiktok'], 'Posts go out only when you publish or approve them for the scheduler')}
    {section('Article publishing (CMS)', ['cms:wordpress', 'cms:ghost', 'cms:webflow', 'cms:sanity', 'cms:hubspot', 'cms:wix', 'cms:medium'], 'Always created as drafts')}
    {section('Notifications', ['notify:telegram', 'notify:whatsapp'])}

    <p className="small muted"><Icon name="lock" size={12} /> Connection tokens are encrypted (AES-256-GCM) and never shown in the browser. Disconnecting revokes access where the provider supports it. Health checks only read: they never post, publish or spend generation credits.</p>
  </div>;
}
