'use client';
import { useCallback, useEffect, useState } from 'react';
import Icon from '../Icon';
import { useWs, Acts, Pill } from '../ws';
import AiErrorNote from './AiErrorNote';
import { routeTask } from './actions';
import { api, download, fmtDate } from '@/lib/client/api';
import type { Doc } from '@/lib/client/store';
import { useBrand, briefFor } from './useBrand';
import type { Report as GReport } from './Analytics';

type Facts = Record<string, Record<string, string | number | null>>;
type Narrative = { headline: string; summary: string; wins: string[]; concerns: string[]; nextActions: { action: string; why: string; channel: string }[] };
type Saved = { facts?: unknown; narrative?: unknown; at: string };
const WEEK = 7 * 864e5;

const asStrings = (x: unknown): string[] => Array.isArray(x) ? x.map(v => typeof v === 'string' ? v : '').filter(Boolean) : [];
/**
 * Never trust a saved or AI-written narrative: older saves and imperfect model output can be
 * partial. Return null when there is nothing usable so the tab shows the numbers instead of crashing.
 */
function normaliseNarrative(raw: unknown): Narrative | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const nextActions = Array.isArray(o.nextActions)
    ? o.nextActions.filter(a => a && typeof a === 'object').map(a => {
        const x = a as Record<string, unknown>;
        return { action: typeof x.action === 'string' ? x.action.trim() : '', why: typeof x.why === 'string' ? x.why.trim() : '', channel: typeof x.channel === 'string' ? x.channel.trim() : '' };
      }).filter(a => a.action)
    : [];
  const headline = typeof o.headline === 'string' ? o.headline.trim() : '';
  const summary = typeof o.summary === 'string' ? o.summary.trim() : '';
  const wins = asStrings(o.wins); const concerns = asStrings(o.concerns);
  if (!headline && !summary && !nextActions.length && !wins.length) return null;
  return { headline: headline || 'Weekly marketing report', summary, wins, concerns, nextActions };
}
/** Facts are rendered generically and come from saved reports too; keep only real sections. */
function normaliseFacts(raw: unknown): Facts | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Facts = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = v as Record<string, string | number | null>;
  }
  return Object.keys(out).length ? out : null;
}

export default function Report() {
  const { store, toast, act } = useWs(); const { brand } = useBrand();
  const [facts, setFacts] = useState<Facts | null>(null); const [nar, setNar] = useState<Narrative | null>(null); const [saved, setSaved] = useState<Doc<Saved>[]>([]);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null);
  const gather = useCallback(async () => {
    const now = Date.now(); const safe = <T,>(p: Promise<Doc<T>[]>) => p.catch(() => [] as Doc<T>[]);
    type P = { channel: string; when: string; at?: string; done?: boolean; approved?: boolean; publishedUrl?: string; lastError?: string };
    const [posts, crawls, vis, arts, comps, inf, bl] = await Promise.all([safe(store.list<P>('posts')), safe(store.list<{ score: number; pages: unknown[]; at: string }>('crawls')), safe(store.list<{ share: number; citedShare?: number | null; checkedAt: string }>('visibility')),
      safe(store.list<{ published?: unknown[] }>('articles')), safe(store.list<{ snapshots: unknown[] }>('competitors')), safe(store.list<{ draft?: unknown }>('influencers')), safe(store.list<{ draft?: unknown }>('backlinks'))]);
    const t = (p: P) => { const d = new Date(p.at ?? p.when).getTime(); return Number.isFinite(d) ? d : 0; };
    const pages = (c: { pages?: unknown[] } | undefined) => Array.isArray(c?.pages) ? c!.pages! : [];
    const f: Facts = {
      social: { publishedLast7d: posts.filter(p => p.data.publishedUrl && now - t(p.data) < WEEK && t(p.data) <= now).length, markedPostedLast7d: posts.filter(p => p.data.done && now - t(p.data) < WEEK).length, scheduledNext7d: posts.filter(p => t(p.data) > now && t(p.data) - now < WEEK).length, approvedWaiting: posts.filter(p => p.data.approved && !p.data.publishedUrl && t(p.data) > now).length, failed: posts.filter(p => p.data.lastError && !p.data.publishedUrl).length },
      seo: { latestCrawlScore: crawls[0]?.data.score ?? null, previousCrawlScore: crawls[1]?.data.score ?? null, pagesCrawled: crawls[0] ? pages(crawls[0].data).length : null, lastCrawl: crawls[0] ? fmtDate(crawls[0].data.at) : null },
      aiVisibility: { latestShare: vis[0] ? Math.round(vis[0].data.share * 100) : null, previousShare: vis[1] ? Math.round(vis[1].data.share * 100) : null, citedShare: vis[0]?.data.citedShare != null ? Math.round(vis[0].data.citedShare * 100) : null },
      content: { articleDrafts: arts.length, articlesPublished: arts.filter(a => Array.isArray(a.data.published) && a.data.published.length).length },
      outreach: { creatorsFound: inf.length, creatorPitchesDrafted: inf.filter(i => i.data.draft).length, backlinkSites: bl.length, backlinkPitchesDrafted: bl.filter(i => i.data.draft).length },
      competitors: { snapshots: comps.length, tracked: comps[0] ? (Array.isArray(comps[0].data.snapshots) ? comps[0].data.snapshots.length : 0) : 0 },
    };
    try { const g = JSON.parse(localStorage.getItem('kx_last_google_report') || 'null') as GReport | null;
      if (g?.search?.totals) f.search = { clicks: g.search.totals.clicks, clicksPrev: g.search.previous?.clicks ?? null, impressions: g.search.totals.impressions, position: Number(g.search.totals.position.toFixed(1)), topQuery: g.search.queries?.[0]?.keys?.[0] ?? null };
      if (g?.analytics?.metrics) f.analytics = Object.fromEntries(g.analytics.metrics.flatMap((m, i) => [[m, g.analytics!.current?.[i] ?? null], [`${m}Prev`, g.analytics!.previous?.[i] ?? null]]));
    } catch { /* no Google data saved yet: facts still work from saved work */ }
    setFacts(f); setSaved(await safe(store.list<Saved>('reports')));
  }, [store]);
  useEffect(() => { gather(); }, [gather]);
  async function write() { if (!facts) return; setBusy(true); setError(null);
    try {
      const r = await api<{ result: unknown }>('/api/growth/report', { data: facts, brief: briefFor(brand) });
      const n = normaliseNarrative(r.result);
      if (!n) throw new Error('The AI reply was missing the summary fields. Try again.');
      setNar(n); toast('Weekly report saved');
      // Keep the UI usable even if the save fails (local/offline storage); the narrative is already shown.
      try { const d = await store.save<Saved>('reports', { title: n.headline, data: { facts, narrative: n, at: new Date().toISOString() } }); setSaved(s => [d, ...s]); } catch { /* saved list unavailable */ }
    }
    catch (e) { setError(e); } finally { setBusy(false); } }
  const sec = (k: string) => facts?.[k] ?? {};
  const md = () => facts ? `# Weekly marketing report · ${new Date().toISOString().slice(0, 10)}\n\n${nar ? `## ${nar.headline}\n\n${nar.summary}\n\n### Wins\n${nar.wins.map(w => `- ${w}`).join('\n')}\n\n### Concerns\n${nar.concerns.map(w => `- ${w}`).join('\n')}\n\n### Next actions\n${nar.nextActions.map(a => `- [ ] **${a.channel}**: ${a.action} (${a.why})`).join('\n')}\n\n` : ''}## Numbers\n${Object.entries(facts).map(([k, v]) => `### ${k}\n${Object.entries(v ?? {}).map(([a, b]) => `- ${a}: ${b ?? 'n/a'}`).join('\n')}`).join('\n\n')}\n` : '';
  const sections = facts ? Object.entries(facts).filter(([, v]) => v && typeof v === 'object') : [];
  return <div className="growth">
    <section className="panel">
      <div className="row between"><h2 className="h2">Weekly report</h2><Pill ok={!!nar}>{nar ? 'Summary written' : 'Numbers only'}</Pill></div>
      <p className="small muted">The numbers come straight from your saved work (posts, crawls, visibility runs, outreach, competitor snapshots) plus the last Search Console / GA4 load. They are counted here, not by AI. AI only writes the summary and next actions, using these numbers.</p>
      <div className="stack"><button className="btn wide" onClick={gather}>Refresh numbers</button><button className="btn primary wide" disabled={busy || !facts} onClick={write}>{busy ? <><span className="spin" />Writing…</> : nar ? 'Rewrite summary + next actions' : 'Write summary + next actions'}</button>
        <button className="btn ghost wide" disabled={!facts} onClick={() => download('weekly-report.md', md(), 'text/markdown')}><Icon name="download" />Download .md</button></div>
      {!nar && <p className="small muted">The numbers below are already available without AI. Writing the summary needs an AI key; if it is unavailable the report still exports.</p>}
      {!!error && <button className="btn ghost sm" disabled={busy || !facts} onClick={write}>Try again</button>}
      <AiErrorNote error={error} onClose={() => setError(null)} />
      {!!saved.length && <><div className="divider" /><span className="label">Past reports</span>{saved.slice(0, 8).map(s => <button key={s.id} className="starter" onClick={() => { setNar(normaliseNarrative(s.data.narrative)); setFacts(normaliseFacts(s.data.facts)); }}><span>{s.title}</span><span className="small muted">{s.data.at ? fmtDate(s.data.at) : ''}</span></button>)}</>}
    </section>
    <section className="docs">
      {nar ? <article className="card"><h3>{nar.headline}</h3>{nar.summary && <p>{nar.summary}</p>}<div className="two"><div><span className="label">Wins</span><ul className="ticks">{nar.wins.map((w, i) => <li key={`w${i}`}>{w}</li>)}{!nar.wins.length && <li className="muted">None recorded.</li>}</ul></div><div><span className="label">Concerns</span><ul className="ticks">{nar.concerns.map((w, i) => <li key={`c${i}`}>{w}</li>)}{!nar.concerns.length && <li className="muted">None recorded.</li>}</ul></div></div>
        <span className="label">Next actions</span>{nar.nextActions.map((a, i) => <div key={i} className="row between"><p><span className="chip">{a.channel || 'general'}</span> <b>{a.action}</b> <span className="small muted">{a.why}</span></p><button className="btn act sm" onClick={() => act(routeTask(a.channel, a.action, 'Weekly report'))}>Do it →</button></div>)}</article>
        : <div className="blank"><h3>Numbers first, story after</h3><p>The stats on the right are computed from your saved work and need no AI. Write the summary when you are ready, or download the numbers as Markdown now.</p></div>}
      {facts && <div className="nextbar"><span>Gaps this week</span><Acts items={[
        !sec('seo').latestCrawlScore && ['Run a site crawl', () => act({ kind: 'tab', tab: 'crawl', from: 'Weekly report' })],
        !sec('social').scheduledNext7d && ['Plan next week\'s posts', () => act({ kind: 'tab', tab: 'calendar', from: 'Weekly report' })],
        !!sec('social').scheduledNext7d && !sec('social').approvedWaiting && ['Approve scheduled posts', () => act({ kind: 'tab', tab: 'calendar', from: 'Weekly report' })],
        sec('aiVisibility').latestShare == null && ['Check AI visibility', () => act({ kind: 'tab', tab: 'visibility', from: 'Weekly report' })],
        !sec('content').articleDrafts && ['Write first article', () => act({ kind: 'tab', tab: 'articles', from: 'Weekly report' })],
        !sec('outreach').creatorPitchesDrafted && !sec('outreach').backlinkPitchesDrafted && ['Start outreach', () => act({ kind: 'tab', tab: 'influencers', from: 'Weekly report' })],
        !sec('competitors').snapshots && ['Snapshot competitors', () => act({ kind: 'tab', tab: 'competitors', from: 'Weekly report' })],
        !sec('search') && ['Connect Search Console + GA4', () => act({ kind: 'tab', tab: 'analytics', from: 'Weekly report' })]]} /></div>}
      {!!sections.length && <div className="stats spaced">{sections.map(([k, v]) => <div key={k} className="stat wide"><span className="label">{k}</span>{Object.entries(v ?? {}).map(([a, b]) => <div key={a} className="row between small"><span className="muted">{a}</span><b>{b ?? '–'}</b></div>)}</div>)}</div>}
    </section>
  </div>;
}
