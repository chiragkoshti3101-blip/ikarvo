'use client';
import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';
import { useWs, FromNote, Acts } from './ws';
import AiErrorNote from './growth/AiErrorNote';
import { api, download } from '@/lib/client/api';
import { campaignRenderable, listingRenderable, newestByUpdatedAt, schedulePlannedPosts } from '@/lib/marketing-calendar';
import type { Doc } from '@/lib/client/store';
import Strategy from './growth/Strategy';
import Community from './growth/Community';
import Visibility from './growth/Visibility';
import Articles from './growth/Articles';
import { useBrand, briefFor } from './growth/useBrand';
import SiteCrawl from './growth/SiteCrawl';
import Outreach from './growth/Outreach';
import Analytics from './growth/Analytics';
import Competitors from './growth/Competitors';
import VoiceLab from './growth/VoiceLab';
import Report from './growth/Report';
import Ugc from './growth/Ugc';
import HackerNews from './growth/HackerNews';
import Tools from './growth/Tools';
import Lifecycle from './growth/Lifecycle';
import LaunchPlan from './growth/LaunchPlan';
import AdPlanner from './growth/AdPlanner';
import MetaAds from './growth/MetaAds';

type Post = { channel: string; when: string; at?: string; text: string; hashtags: string[]; mediaUrl?: string; approved?: boolean; done?: boolean; publishedUrl?: string; lastError?: string; attempts?: number };
const GROUPS = [
  ['Research', [['strategy', 'Strategy & audit'], ['crawl', 'Site crawl & SEO PR'], ['visibility', 'AI visibility'], ['competitors', 'Competitors'], ['community', 'Reddit & HN radar']]],
  ['Create', [['articles', 'Articles'], ['ugc', 'UGC videos'], ['campaign', 'Campaign copy'], ['listing', 'Launch listing'], ['voice', 'Voice & A/B'], ['email', 'Lifecycle emails']]],
  ['Distribute', [['calendar', 'Social calendar'], ['influencers', 'Creators'], ['backlinks', 'Backlinks'], ['hn', 'Show HN'], ['launch', 'Launch plan'], ['meta', 'Meta Ads']]],
  ['Measure', [['analytics', 'Search & analytics'], ['report', 'Weekly report'], ['budget', 'Ad budget planner'], ['tools', 'Free tools']]],
] as const;
type Tab = (typeof GROUPS)[number][1][number][0];
const ALL_TABS = GROUPS.flatMap(g => g[1].map(t => t[0])) as Tab[];
type Campaign = { positioning: string; headline: string; subhead: string; angles: { name: string; message: string }[]; emails: { subject: string; body: string }[]; adCopy: { platform: string; primary: string; headline: string }[] };
type Listing = { name: string; tagline: string; description: string; firstComment: string; topics: string[]; features: string[]; faq: { q: string; a: string }[] };
const CHANNELS = ['X', 'LinkedIn', 'Threads', 'Bluesky', 'Facebook', 'Instagram', 'TikTok'];
const SLUG: Record<string, string> = { X: 'x', LinkedIn: 'linkedin', Threads: 'threads', Bluesky: 'bluesky', Facebook: 'facebook', Instagram: 'instagram', TikTok: 'tiktok' };
const LIMITS: Record<string, number> = { X: 280, Threads: 500, Bluesky: 300, LinkedIn: 3000, Facebook: 5000, Instagram: 2200, TikTok: 2200 };
const MEDIA: Record<string, string> = { Instagram: 'image URL (required)', TikTok: 'public video URL (required)', Facebook: 'image URL (optional)', Threads: 'image URL (optional)' };
type PubStatus = { social: Record<string, { label: string; ok: boolean; missing: string[] }> };

function ics(posts: Doc<Post>[]) {
  const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const esc = (s: string) => s.replace(/[\\,;]/g, m => `\\${m}`).replace(/\n/g, '\\n');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Ikarvo//Content Calendar//EN', ...posts.flatMap(p => { const d = new Date(p.data.at ?? p.data.when); if (Number.isNaN(d.getTime())) return []; return ['BEGIN:VEVENT', `UID:${p.id}@ikarvo`, `DTSTAMP:${stamp(new Date())}`, `DTSTART:${stamp(d)}`, `DTEND:${stamp(new Date(d.getTime() + 15 * 60000))}`, `SUMMARY:${esc(`Post to ${p.data.channel}`)}`, `DESCRIPTION:${esc(`${p.data.text}\n\n${p.data.hashtags.map(h => `#${h.replace(/^#/, '')}`).join(' ')}`)}`, 'END:VEVENT']; }), 'END:VCALENDAR'].join('\r\n');
}
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export default function Marketing() {
  const { store, toast, status, email, handoff, take, act, go } = useWs(); const [from, setFrom] = useState(''); const { brand: brandDoc } = useBrand();
  const [tab, setTabState] = useState<Tab>('strategy');
  const setTab = (t: Tab) => { setTabState(t); const u = new URL(window.location.href); u.searchParams.set('tab', t); window.history.replaceState(null, '', u); };
  useEffect(() => { const t = new URLSearchParams(window.location.search).get('tab') as Tab | null; if (t && ALL_TABS.includes(t)) setTabState(t); }, []);
  useEffect(() => { if (!handoff) return; const t = ({ post: 'calendar', campaign: 'campaign', article: 'articles' } as Record<string, Tab>)[handoff.kind] ?? (handoff.kind === 'tab' ? handoff.tab as Tab : null); if (t && ALL_TABS.includes(t)) setTabState(t);
    if (handoff.kind === 'tab') take('tab');
    if (handoff.kind === 'post') { const h = take('post'); if (h) { setFrom(h.from); setDraft(d => ({ ...d, text: h.text, channel: h.channel && CHANNELS.includes(h.channel) ? h.channel : d.channel })); } }
    if (handoff.kind === 'campaign') { const h = take('campaign'); if (h) { setFrom(h.from); setBrief(b => ({ ...b, goal: h.goal.slice(0, 300), product: h.product?.slice(0, 600) ?? b.product, audience: h.audience ?? b.audience })); if (h.autorun && status.ai.ok) autoCampaign.current = true; } }
  }, [handoff, take, status.ai.ok]);
  const autoCampaign = useRef(false);
  useEffect(() => { if (autoCampaign.current && !busy) { autoCampaign.current = false; gen('campaign'); } });
  const [pub, setPub] = useState<PubStatus | null>(null);
  useEffect(() => { fetch('/api/publish/status').then(r => r.json()).then(setPub).catch(() => {}); }, []);
  const [brief, setBrief] = useState({ product: 'Ikarvo, a workspace that turns a prompt into a working web app, then helps you deploy and market it.', audience: 'Solo founders and indie hackers', goal: 'Get 500 sign-ups in launch week', voice: 'Plain-spoken, specific, no hype', days: 14 });
  const [busy, setBusy] = useState(''); const [error, setError] = useState<unknown>(null);
  const [notes, setNotes] = useState<string[]>([]); const [lastKind, setLastKind] = useState<'social' | 'campaign' | 'listing' | null>(null);
  const [posts, setPosts] = useState<Doc<Post>[]>([]); const [campaign, setCampaign] = useState<Campaign | null>(null); const [listing, setListing] = useState<Listing | null>(null);
  const [keptPrev, setKeptPrev] = useState(false);
  const [draft, setDraft] = useState<Post>({ channel: 'X', when: localInput(new Date(Date.now() + 86400000)), text: '', hashtags: [] });

  useEffect(() => { store.list<Post>('posts').then(list => setPosts(list.map(p => ({ ...p, data: { ...p.data, hashtags: Array.isArray(p.data.hashtags) ? p.data.hashtags : [], text: p.data.text ?? '', channel: p.data.channel ?? 'X', when: p.data.when ?? (p.data.at ? localInput(new Date(p.data.at)) : localInput(new Date())) } })))).catch(setError); }, [store]);
  // Posts rehydrate above; campaigns/listings were saved but never read back, so a reload showed the
  // empty state even though the generated copy existed. Load the newest saved doc once on mount.
  useEffect(() => {
    let alive = true;
    store.list<{ brief: typeof brief; campaign: Campaign }>('campaigns').then(list => {
      const c = newestByUpdatedAt(list)?.data?.campaign;
      if (alive && campaignRenderable(c)) setCampaign(prev => prev ?? c!);
    }).catch(() => {});
    store.list<Listing>('listings').then(list => {
      const l = newestByUpdatedAt(list)?.data;
      if (alive && listingRenderable(l)) setListing(prev => prev ?? l!);
    }).catch(() => {});
    return () => { alive = false; };
  }, [store]);
  useEffect(() => { const d = brandDoc?.docs; if (d) setBrief(b => ({ ...b, product: `${d.product.name}: ${d.product.oneLiner} ${d.product.whatItDoes}`.slice(0, 600), audience: d.positioning.icp.map(i => i.segment).join('; ').slice(0, 300), voice: d.voice.traits.join(', ') })); }, [brandDoc]);
  async function publish(p: Doc<Post>) {
    const ch = SLUG[p.data.channel]; if (!ch) { setError(new Error(`${p.data.channel} has no publishing API here. Copy the post and publish it manually.`)); return; }
    const problem = postProblem(p.data.channel, p.data.text, p.data.hashtags, p.data.mediaUrl);
    if (problem) { setError(new Error(problem)); return; }
    setBusy(p.id); setError(null);
    let url = '';
    try { const text = `${p.data.text}${p.data.hashtags.length ? `\n\n${p.data.hashtags.map(h => `#${h.replace(/^#/, '')}`).join(' ')}` : ''}`; const r = await api<{ url: string }>(`/api/publish/social/${ch}`, { text, mediaUrl: p.data.mediaUrl }); url = r.url; }
    catch (e) { setError(e); setBusy(''); return; }
    try { const d = await store.save<Post>('posts', { id: p.id, title: p.title, data: { ...p.data, done: true, approved: false, publishedUrl: url, lastError: undefined } }); setPosts(x => x.map(y => y.id === p.id ? d : y)); toast(`Published to ${p.data.channel}`); }
    catch { setPosts(x => x.map(y => y.id === p.id ? { ...y, data: { ...y.data, done: true, approved: false, publishedUrl: url } } : y));
      setError(new Error(`Published to ${p.data.channel} (${url}), but saving that fact failed. Do not publish it again; mark it posted once storage is back.`)); }
    finally { setBusy(''); }
  }
  const sorted = [...posts].sort((a, b) => a.data.when.localeCompare(b.data.when));

  async function gen(kind: 'social' | 'campaign' | 'listing') {
    setBusy(kind); setError(null); setNotes([]); setKeptPrev(false); setLastKind(kind);
    const days = Math.min(30, Math.max(3, Number(brief.days) || 14));
    try {
      if (brief.product.trim().length < 8) throw new Error('Write the strategy brief first: the product field needs at least 8 characters before a generator can run. Open Strategy, write the brief, then try again.');
      const r = await api<{ result: { posts?: { channel: string; dayOffset: number; time: string; text: string; hashtags: string[] }[] } & Campaign & Listing; notes?: string[] }>('/api/marketing', { kind, ...brief, days, brief: briefFor(brandDoc) });
      setNotes(r.notes ?? []);
      if (kind === 'social') {
        const planned = r.result.posts ?? [];
        if (!planned.length) throw new Error('The AI returned no posts, so nothing was added to your calendar. Nothing was charged: try again, or shorten the brief.');
        const scheduled = schedulePlannedPosts(planned);
        const saved: Doc<Post>[] = [];
        for (const p of scheduled) {
          saved.push(await store.save<Post>('posts', { title: `${p.channel} post`, data: { channel: p.channel, when: p.when, at: p.at, text: p.text, hashtags: p.hashtags, approved: false } }));
        }
        setPosts(x => [...saved, ...x]); toast(`${saved.length} posts added to your calendar across ${days} days`);
      } else if (kind === 'campaign') {
        const c = r.result;
        if (!c.headline || !c.angles?.length || !c.emails?.length || !c.adCopy?.length) throw new Error('The campaign came back incomplete, so it was not saved. Nothing was charged: try again, or shorten the brief.');
        setCampaign(c); // render the copy immediately from the response, before the save round-trip
        await store.save('campaigns', { title: c.headline, data: { brief, campaign: c } });
      } else {
        const l = r.result;
        if (!l.name || !l.tagline || !l.features?.length || !l.faq?.length) throw new Error('The listing came back incomplete, so it was not saved. Nothing was charged: try again, or shorten the brief.');
        setListing(l); // render immediately, then persist
        await store.save('listings', { title: l.name, data: l });
      }
    } catch (e) {
      setError(e);
      // A 429/error must never wipe a result the user already has: keep it on screen and say so.
      const hasResult = (kind === 'campaign' && !!campaign) || (kind === 'listing' && !!listing) || (kind === 'social' && posts.length > 0);
      if (hasResult) setKeptPrev(true);
    } finally { setBusy(''); }
  }
  function postProblem(channel: string, text: string, hashtags: string[], mediaUrl?: string): string | null {
    const full = text.length + (hashtags.length ? hashtags.join(' ').length + hashtags.length + 2 : 0);
    if (LIMITS[channel] && full > LIMITS[channel]) return `${channel} posts are limited to ${LIMITS[channel]} characters; this one is ${full} including hashtags.`;
    if ((channel === 'Instagram' || channel === 'TikTok') && !/^https:\/\//.test(mediaUrl ?? '')) return `${channel} needs a public https ${channel === 'TikTok' ? 'video' : 'image'} URL before it can publish. Add one in the composer (media field) — a file in Ad Studio Deliver is not a public URL.`;
    return null;
  }
  async function addPost() { if (!draft.text.trim()) return; setError(null);
    const at = new Date(draft.when);
    if (Number.isNaN(at.getTime())) { setError(new Error('Pick a date and time for the post.')); return; }
    if (at.getTime() <= Date.now()) { setError(new Error('That time is in the past. Pick a future time, or use Publish now after scheduling.')); return; }
    const problem = postProblem(draft.channel, draft.text, draft.hashtags, draft.mediaUrl);
    if (problem) { setError(new Error(problem)); return; }
    try { const d = await store.save<Post>('posts', { title: `${draft.channel} post`, data: { ...draft, mediaUrl: draft.mediaUrl?.trim() || undefined, at: at.toISOString(), approved: false } }); setPosts(x => [d, ...x]); setDraft({ ...draft, text: '', mediaUrl: undefined }); toast('Post scheduled in your calendar (not approved yet)'); } catch (e) { setError(e); } }
  async function toggle(p: Doc<Post>) { const d = await store.save<Post>('posts', { id: p.id, title: p.title, data: { ...p.data, done: !p.data.done, approved: p.data.done ? p.data.approved : false } }); setPosts(x => x.map(y => y.id === p.id ? d : y)); }
  async function approve(p: Doc<Post>) { setError(null);
    if (!p.data.approved) {
      const at = new Date(p.data.at ?? p.data.when);
      if (Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) { setError(new Error('This post is due in the past, so approving it would publish immediately on the next scheduler run. Reschedule it first, or use Publish now.')); return; }
      const problem = postProblem(p.data.channel, p.data.text, p.data.hashtags, p.data.mediaUrl);
      if (problem) { setError(new Error(problem)); return; }
      const ch = SLUG[p.data.channel];
      if (pub && ch && pub.social[ch] && !pub.social[ch].ok) { setError(new Error(`${p.data.channel} is not set up (${pub.social[ch].missing.join(', ')}), so the scheduler cannot publish this. Add the keys in Integrations, then approve.`)); return; }
    }
    const d = await store.save<Post>('posts', { id: p.id, title: p.title, data: { ...p.data, at: p.data.at ?? new Date(p.data.when).toISOString(), approved: !p.data.approved, attempts: 0, lastError: undefined } }); setPosts(x => x.map(y => y.id === p.id ? d : y)); toast(!d.data.approved ? 'Approval removed' : status.scheduler.ok && email !== 'preview@local' ? 'Approved: the scheduler will publish it at its time' : 'Approved. The scheduler is not running here (needs its keys and a signed-in account), so use Publish now'); }
  async function remove(id: string) { await store.remove('posts', id); setPosts(x => x.filter(y => y.id !== id)); }
  const csv = () => download('content-calendar.csv', ['channel,when,text,hashtags,media,approved,posted,url', ...sorted.map(p => [p.data.channel, p.data.when, p.data.text, p.data.hashtags.join(' '), p.data.mediaUrl ?? '', p.data.approved ? 'yes' : 'no', p.data.done ? 'yes' : 'no', p.data.publishedUrl ?? ''].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))].join('\n'), 'text/csv');
  const set = (k: keyof typeof brief) => (e: { target: { value: string } }) => setBrief({ ...brief, [k]: k === 'days' ? Math.min(30, Math.max(3, Number(e.target.value) || 14)) : e.target.value });
  const listingMd = listing ? `# ${listing.name}\n\n**${listing.tagline}**\n\n${listing.description}\n\n## Topics\n${(listing.topics ?? []).map(t => `- ${t}`).join('\n')}\n\n## Features\n${listing.features.map(f => `- ${f}`).join('\n')}\n\n## Maker's comment\n${listing.firstComment}\n\n## FAQ\n${listing.faq.map(f => `**${f.q}**\n${f.a}`).join('\n\n')}\n` : '';

  const campaignMd = campaign ? `# ${campaign.headline}\n\n${campaign.subhead}\n\n## Positioning\n${campaign.positioning}\n\n## Angles\n${(campaign.angles ?? []).map(a => `### ${a.name}\n${a.message}`).join('\n\n')}\n\n## Ad copy\n${(campaign.adCopy ?? []).map(a => `**${a.platform}** — ${a.headline}\n${a.primary}`).join('\n\n')}\n\n## Emails\n${(campaign.emails ?? []).map((m, i) => `### Email ${i + 1}: ${m.subject}\n\n${m.body}`).join('\n\n')}\n` : '';

  return <div className="page">
    <header className="page-head"><div><span className="kicker">Growth</span><h1>Marketing</h1><p>Start from your website. Audit it, write a strategy brief, and every channel works from it: community replies, AI-answer tracking, articles, social posts and launch copy.</p></div>
      <button className="btn primary" onClick={() => go('home')}><Icon name="home" />Open AI CMO</button></header>
    <button className="cmo-entry" onClick={() => go('home')}><span className="cmo-entry-ic"><Icon name="chat" /></span><span><b>AI CMO</b><span className="small muted">Your agents, context documents, daily brief and CMO chat in one room. Everything here feeds it.</span></span><span className="cmo-entry-go">Open →</span></button>
    <div className="tabgroups" role="tablist">{GROUPS.map(([g, tabs]) => <div key={g} className="tabgroup"><span>{g}</span><div className="tabs">{tabs.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>)}</div></div>)}</div>
    {tab === 'strategy' && <Strategy />}{tab === 'community' && <Community />}{tab === 'visibility' && <Visibility />}{tab === 'articles' && <Articles />}
    {tab === 'crawl' && <SiteCrawl />}{tab === 'competitors' && <Competitors />}{tab === 'voice' && <VoiceLab />}{tab === 'influencers' && <Outreach key="i" mode="influencers" />}{tab === 'backlinks' && <Outreach key="b" mode="backlinks" />}{tab === 'analytics' && <Analytics />}{tab === 'report' && <Report />}{tab === 'ugc' && <Ugc />}{tab === 'hn' && <HackerNews />}{tab === 'tools' && <Tools />}{tab === 'email' && <Lifecycle />}{tab === 'launch' && <LaunchPlan />}{tab === 'budget' && <AdPlanner />}{tab === 'meta' && <MetaAds />}
    {['calendar', 'campaign', 'listing'].includes(tab) && <div className="split">
      <section className="panel">
        {from && <FromNote from={from} onClose={() => setFrom('')}>{tab === 'calendar' ? 'Post text prefilled in the composer. Pick a time and schedule it.' : 'Goal and product prefilled from there.'}</FromNote>}
        <h2 className="h2">Brief</h2>
        <label className="label">Product<textarea rows={3} value={brief.product} onChange={set('product')} /></label>
        <label className="label">Audience<input className="input" value={brief.audience} onChange={set('audience')} /></label>
        <label className="label">Goal<input className="input" value={brief.goal} onChange={set('goal')} /></label>
        <div className="two"><label className="label">Voice<input className="input" value={brief.voice} onChange={set('voice')} /></label><label className="label">Days<input className="input" type="number" min={3} max={30} value={brief.days} onChange={set('days')} /></label></div>
        <div className="stack">
          <button className="btn primary wide" disabled={!!busy} onClick={() => gen('social')}>{busy === 'social' ? <><span className="spin" />Planning posts…</> : 'Plan social posts'}</button>
          <div className="two"><button className="btn wide" disabled={!!busy} onClick={() => { setTab('campaign'); gen('campaign'); }}>{busy === 'campaign' ? 'Writing…' : 'Write campaign'}</button><button className="btn wide" disabled={!!busy} onClick={() => { setTab('listing'); gen('listing'); }}>{busy === 'listing' ? 'Writing…' : 'Write listing'}</button></div>
        </div>
        <AiErrorNote error={error} onClose={() => setError(null)} onRetry={lastKind ? () => gen(lastKind) : undefined} busy={!!busy} retryLabel="Try again" />
        {keptPrev && <p className="small muted">Your previous {lastKind === 'social' ? 'calendar' : lastKind === 'campaign' ? 'campaign' : 'listing'} is still shown below — nothing was lost.</p>}
        {brief.product.trim().length < 8 && <div className="note err" role="alert"><div><strong>Write the strategy brief first</strong><p>The product brief is empty, so a generator cannot run yet. Open Strategy, write the brief, then come back.</p><button className="btn sm" onClick={() => setTab('strategy')}>Open strategy</button></div></div>}
        {!!notes.length && <p className="small muted">What changed in this answer: {notes.join(' · ')}</p>}
        {brandDoc?.docs ? <p className="small ok-text">Using your strategy brief for {brandDoc.docs.product.name}.</p> : <p className="small muted">Tip: write a strategy brief first; generators will use its positioning and voice. <button className="btn ghost sm" onClick={() => setTab('strategy')}>Open strategy</button></p>}
        <p className="small muted">Nothing posts on its own unless you <b>approve</b> it. Approved posts are published at their time by the background scheduler ({status.scheduler.ok ? <span className="ok-text">configured</span> : <>needs {status.scheduler.missing.map(k => <code key={k}>{k} </code>)}</>}), or click Publish now.</p>
        {pub && <div className="chips">{CHANNELS.map(c => <span key={c} className={`chip ${pub.social[SLUG[c]]?.ok ? 'good' : ''}`} title={pub.social[SLUG[c]]?.missing.join(', ')}>{c} {pub.social[SLUG[c]]?.ok ? '✓' : '· not set up'}</span>)}</div>}
      </section>

      <section className="panel">
        {tab === 'calendar' && <>
          <div className="row between"><h2 className="h2">Content calendar <span className="muted">· {posts.length}</span></h2>
            <div className="row"><button className="btn ghost sm" disabled={!posts.length} onClick={() => download('content-calendar.ics', ics(sorted), 'text/calendar')}><Icon name="calendar" />.ics</button><button className="btn ghost sm" disabled={!posts.length} onClick={csv}><Icon name="download" />.csv</button></div></div>
          <div className="composer">
            <div className="row"><select className="input" aria-label="Channel" value={draft.channel} onChange={e => setDraft({ ...draft, channel: e.target.value })}>{CHANNELS.map(c => <option key={c}>{c}</option>)}</select><input className="input" type="datetime-local" aria-label="Publish time" value={draft.when} onChange={e => setDraft({ ...draft, when: e.target.value })} /></div>
            <textarea rows={3} value={draft.text} placeholder="Write a post…" onChange={e => setDraft({ ...draft, text: e.target.value })} />
            {MEDIA[draft.channel] && <input className="input" value={draft.mediaUrl ?? ''} placeholder={`Media: ${MEDIA[draft.channel]}`} onChange={e => setDraft({ ...draft, mediaUrl: e.target.value })} />}
            <div className="row between"><span className={`small ${draft.text.length > LIMITS[draft.channel] ? 'err-text' : 'muted'}`}>{draft.text.length}/{LIMITS[draft.channel]}</span><button className="btn sm" onClick={addPost} disabled={!draft.text.trim()}><Icon name="plus" />Schedule</button></div>
          </div>
          {!posts.length && <div className="blank"><h3>No posts scheduled</h3><p>Write one above, or plan a run of posts from the brief.</p></div>}
          <ol className="timeline">{sorted.map(p => <li key={p.id} className={p.data.done ? 'done' : ''}>
            <div className="when"><b>{new Date(p.data.when).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}</b><span>{new Date(p.data.when).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></div>
            <div className="what"><span className="chip">{p.data.channel}</span><p>{p.data.text}</p><Acts items={[['Make an ad for this', () => act({ kind: 'ad', angle: p.data.text.slice(0, 300), from: `${p.data.channel} post` })]]} />{p.data.mediaUrl && <p className="small muted trunc">media: {p.data.mediaUrl}</p>}{p.data.lastError && <p className="small err-text">Scheduler: {p.data.lastError} (attempt {p.data.attempts ?? 1}/3)</p>}{!!p.data.hashtags.length && <p className="small muted">{p.data.hashtags.map(h => `#${h.replace(/^#/, '')}`).join(' ')}</p>}</div>
            <div className="row"><button className="btn ghost sm icon" title="Copy" aria-label="Copy" onClick={() => { navigator.clipboard.writeText(`${p.data.text}\n\n${p.data.hashtags.map(h => `#${h.replace(/^#/, '')}`).join(' ')}`); toast('Copied'); }}><Icon name="copy" /></button>
              {SLUG[p.data.channel] && !p.data.publishedUrl && <button className={`btn sm ${p.data.approved ? 'primary' : 'ghost'}`} title="The scheduler only publishes approved posts" onClick={() => approve(p)}>{p.data.approved ? 'Approved' : 'Approve'}</button>}
              {SLUG[p.data.channel] && !p.data.publishedUrl && <button className="btn sm" disabled={!!busy} onClick={() => publish(p)}>{busy === p.id ? 'Publishing…' : 'Publish now'}</button>}
              {p.data.publishedUrl && <a className="btn ghost sm" href={p.data.publishedUrl} target="_blank" rel="noreferrer">View</a>}
              <button className="btn ghost sm icon" title="Mark posted" aria-label="Mark posted" onClick={() => toggle(p)}><Icon name="check" /></button><button className="btn ghost sm icon" title="Delete" aria-label="Delete" onClick={() => remove(p.id)}><Icon name="trash" /></button></div></li>)}</ol>
        </>}
        {tab === 'campaign' && (campaign ? <div className="doc">
          <span className="label">Positioning</span><p>{campaign.positioning}</p><h2 className="display">{campaign.headline}</h2><p className="muted">{campaign.subhead}</p>
          <div className="row"><button className="btn ghost sm" onClick={() => { navigator.clipboard.writeText(campaignMd); toast('Campaign copied as Markdown'); }}><Icon name="copy" />Copy Markdown</button><button className="btn ghost sm" onClick={() => download('campaign.md', campaignMd, 'text/markdown')}><Icon name="download" />Download</button></div>
          <div className="nextbar"><span>Act on it</span><Acts items={[
            ['Build this landing page', () => act({ kind: 'build', title: campaign.headline.slice(0, 60), prompt: `A conversion landing page.\nHeadline: ${campaign.headline}\nSubhead: ${campaign.subhead}\nPositioning: ${campaign.positioning}\nSections, one per angle: ${campaign.angles?.map(a => `${a.name}: ${a.message}`).join(' | ')}\nProduct: ${brief.product}\nInclude a clear primary CTA, FAQ and sign-up form.`, from: 'Campaign copy' })],
            ['Make an ad from this', () => act({ kind: 'ad', product: brief.product, audience: brief.audience, angle: `${campaign.headline}: ${campaign.angles?.[0]?.message ?? ''}`, from: 'Campaign copy' })],
            ['Turn angles into posts', async () => { const base = Date.now(); for (const [i, a] of (campaign.angles ?? []).entries()) { const d = new Date(base + (i + 1) * 864e5); d.setHours(10, 0, 0, 0); const s = await store.save<Post>('posts', { title: 'X post', data: { channel: 'X', when: localInput(d), at: d.toISOString(), text: `${a.message}`.slice(0, 280), hashtags: [], approved: false } }); setPosts(x => [s, ...x]); } setTab('calendar'); toast(`${campaign.angles?.length ?? 0} draft posts added (not approved yet)`); }]]} /></div>
          <span className="label">Angles · {campaign.angles?.length ?? 0}</span>{campaign.angles?.length ? campaign.angles.map(a => <p key={a.name}><b>{a.name}.</b> {a.message}</p>) : <p className="small muted">No angles were returned.</p>}
          <span className="label">Ad copy · {campaign.adCopy?.length ?? 0}</span>{campaign.adCopy?.length ? campaign.adCopy.map((a, i) => <div key={i} className="quote"><span className="chip">{a.platform}</span><b>{a.headline}</b><p>{a.primary}</p></div>) : <p className="small muted">No ad copy was returned.</p>}
          <span className="label">Emails · {campaign.emails?.length ?? 0}</span>{campaign.emails?.length ? campaign.emails.map((m, i) => <div key={i} className="quote"><b>{m.subject}</b><p className="pre">{m.body}</p></div>) : <p className="small muted">No emails were returned.</p>}
        </div> : <div className="blank"><h3>No campaign yet</h3><p>Write one from the brief: positioning, headline, angles, ad copy and a launch email sequence.</p></div>)}
        {tab === 'listing' && (listing ? <div className="doc">
          <div className="listing"><div className="mark">{listing.name.slice(0, 1)}</div><div><h2>{listing.name}</h2><p>{listing.tagline} <span className={`small ${listing.tagline.length > 60 ? 'err-text' : 'muted'}`}>{listing.tagline.length}/60</span></p><div className="chips">{listing.topics?.map(t => <span key={t} className="chip">{t}</span>)}</div></div></div>
          <p>{listing.description} <span className={`small ${listing.description.length > 260 ? 'err-text' : 'muted'}`}>{listing.description.length}/260</span></p><span className="label">Features · {listing.features?.length ?? 0}</span>{listing.features?.length ? <ul className="ticks">{listing.features.map(f => <li key={f}>{f}</li>)}</ul> : <p className="small muted">No features were returned.</p>}
          <Acts items={[['Build the launch page', () => act({ kind: 'build', title: listing.name, prompt: `A launch page for ${listing.name}: ${listing.tagline}\n${listing.description}\nFeatures: ${listing.features?.join('; ')}\nFAQ: ${listing.faq?.map(f => f.q).join('; ')}\nInclude a sign-up form and a "Featured on" strip placeholder.`, from: 'Launch listing' })], ['Announce it', () => act({ kind: 'post', text: `${listing.name}: ${listing.tagline}`, from: 'Launch listing' })]]} />
          <span className="label">Maker&apos;s first comment</span><p className="pre">{listing.firstComment}</p>
          <span className="label">FAQ · {listing.faq?.length ?? 0}</span>{listing.faq?.length ? listing.faq.map(f => <div key={f.q} className="quote"><b>{f.q}</b><p>{f.a}</p></div>) : <p className="small muted">No FAQ was returned.</p>}
          <div className="row"><button className="btn sm" onClick={() => { navigator.clipboard.writeText(listingMd); toast('Listing copied as Markdown'); }}><Icon name="copy" />Copy Markdown</button><button className="btn ghost sm" onClick={() => download('launch-listing.md', listingMd, 'text/markdown')}><Icon name="download" />Download</button></div>
        </div> : <div className="blank"><h3>No listing yet</h3><p>Generates name, tagline (≤60 chars), description, features, topics, FAQ and a maker comment for Product Hunt-style directories.</p></div>)}
      </section>
    </div>}
  </div>;
}
