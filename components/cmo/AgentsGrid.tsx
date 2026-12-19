'use client';
import { useEffect, useState } from 'react';
import { useWs } from '../ws';
import { api, ApiError, fmtDate } from '@/lib/client/api';
import { briefFor, type Brand } from '../growth/useBrand';
import { cachedSettings, type AgentKey } from '@/lib/client/settings';
import { schedulePlannedPosts, type PlannedPost } from '@/lib/marketing-calendar';

/**
 * The ten Okara-class agents, runnable from the AI CMO home. Every Run reuses an existing route
 * (app/api/growth/*, app/api/marketing, app/api/meta/*, app/api/cmo/competitors or /api/cmo/seo)
 * and ends in a saved workspace document, never advice text. Run state is persisted in the existing
 * `logs` table so the grid rehydrates on reload; the generated artifact is saved to the same table
 * its marketing tab already reads.
 */
type AgentId = 'competitors' | 'seo' | 'geo' | 'community' | 'backlinks' | 'articles' | 'social' | 'ugc' | 'meta' | 'influencers';
type Spec = { id: AgentId; name: string; what: string; tab: string; briefKey: AgentKey };
const SPECS: Spec[] = [
  { id: 'competitors', name: 'Competitors', what: 'Finds real competitors, verifies their domains and names the positioning gap.', tab: 'competitors', briefKey: 'competitors' },
  { id: 'seo', name: 'SEO', what: 'Reads Search Console, finds striking-distance queries and pages losing impressions, drafts the next article.', tab: 'analytics', briefKey: 'seo' },
  { id: 'geo', name: 'GEO / AEO + AI visibility', what: 'Audits your live site for AI crawlability, schema, llms.txt and citability, writes the fix plan, then measures whether assistants name and cite you. No ranking guarantees.', tab: 'visibility', briefKey: 'geo' },
  { id: 'community', name: 'Reddit / HN', what: 'Finds threads with buying intent and drafts one disclosed reply you can post.', tab: 'community', briefKey: 'reddit' },
  { id: 'backlinks', name: 'Backlinks', what: 'Searches for guest-post and resource-page opportunities that accept tools like yours.', tab: 'backlinks', briefKey: 'backlinks' },
  { id: 'articles', name: 'Writer', what: 'Writes an answer-first article from your strategy and keyword evidence, saved as a draft.', tab: 'articles', briefKey: 'articles' },
  { id: 'social', name: 'Social', what: 'Plans a week of channel-native posts and schedules them to your calendar for approval.', tab: 'calendar', briefKey: 'x' },
  { id: 'ugc', name: 'UGC video', what: 'Writes short-form video scripts with hook, shot list and on-screen text.', tab: 'ugc', briefKey: 'ugc' },
  { id: 'meta', name: 'Meta ads', what: 'Turns your ICP into a real Meta audience (interests, locations, demographics) for a paused campaign.', tab: 'meta', briefKey: 'x' },
  { id: 'influencers', name: 'Influencer outreach', what: 'Finds creators in your niche and saves the shortlist for outreach drafts.', tab: 'influencers', briefKey: 'influencer' },
];

type Run = { agent: AgentId; status: 'saved' | 'gate' | 'error'; at: string; tab: string; summary: string; fix?: string; fixUrl?: string; artifact?: unknown };
type Outcome = Omit<Run, 'agent' | 'at' | 'tab'>;
type Store = ReturnType<typeof useWs>['store'];

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const item = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const bare = (u: string) => u.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/.*$/, '');
const errOf = (e: unknown): Outcome => {
  const ae = e instanceof ApiError ? e : null;
  const keys = ae?.setup ?? [];
  return { status: ae ? 'gate' : 'error', summary: e instanceof Error ? e.message : String(e),
    fix: keys.length ? `Missing ${keys.join(', ')}. Add ${keys.length > 1 ? 'them' : 'it'} in Integrations, then run the agent again.` : undefined,
    fixUrl: keys.length ? '/app?view=integrations' : undefined };
};

/** Run one agent. Returns what to show on the card; throws only for unexpected bugs. */
async function execute(spec: Spec, brand: Brand, store: Store, saveBrand: (b: Brand) => Promise<unknown>): Promise<Outcome> {
  const product = brand.docs?.product;
  const productName = product?.name || brand.audit?.page.title || bare(brand.url) || 'your product';
  const category = product?.category || '';
  const domain = bare(brand.url || '');
  const comps = (brand.docs?.competitors ?? []).map(c => c.name).filter(Boolean).slice(0, 3);
  const brief = (key: AgentKey) => briefFor(brand, key).slice(0, 4000);
  const icp = (brand.docs?.positioning.icp ?? []).map(i => `${i.segment}: ${i.pain}`).join('; ').slice(0, 400);
  const own = (brand.docs?.voice.traits ?? []).join(', ');

  if (spec.id === 'competitors') {
    const r = await api<{ competitors?: unknown[]; verified?: boolean; source?: string; note?: string; candidates?: number }>('/api/cmo/competitors', { name: productName, category, domain, brief: brief('competitors') });
    const rows = arr<Record<string, unknown>>(r.competitors).map(c => ({ name: str(c.name) || str(c.domain), domain: str(c.domain), why: str(c.why), source: r.source, verified: c.verified === true }));
    if (rows.length) { await saveBrand({ ...brand, competitorsFound: rows }); window.dispatchEvent(new Event('ikarvo:brand')); }
    return { status: 'saved', summary: rows.length ? `${rows.length} ${r.verified ? 'verified ' : ''}competitors saved` : 'No competitor domains could be confirmed yet', fix: str(r.note) || undefined, artifact: r };
  }

  if (spec.id === 'seo') {
    const r = await api<{ connected?: boolean; fix?: string; connectUrl?: string; site?: string; findings?: { striking?: unknown[]; quickWins?: unknown[]; losingPages?: unknown[]; totals?: { clicks?: number; impressions?: number } | null }; article?: { title?: string; targetQuery?: string } | null; notes?: string[] }>('/api/cmo/seo', { domain, product: productName, category, brief: brief('seo') });
    if (!r.connected) return { status: 'gate', summary: r.fix || 'Google Search Console is not connected.', fix: r.fix, fixUrl: r.connectUrl || '/app?view=integrations', artifact: r };
    const f = r.findings ?? {};
    const summary = `${arr(f.striking).length} striking-distance queries · ${arr(f.quickWins).length} quick wins${r.article?.targetQuery ? ` · brief: ${r.article.targetQuery}` : ''}${f.totals ? ` · ${Math.round(Number(f.totals.clicks) || 0)} clicks` : ''}`;
    return { status: 'saved', summary, fix: arr<string>(r.notes).join(' ') || undefined, artifact: r };
  }

  if (spec.id === 'geo') {
    const prompts = (brand.docs?.keywords ?? []).slice(0, 3).map(k => `What are the best ${k.keyword} tools?`).filter(Boolean);
    if (!prompts.length) prompts.push(`What are the best ${category || productName} tools for ${icp || 'founders'}?`);
    // 1) GEO/AEO audit + plan from the live site (works with no AI key; AI prioritises if configured).
    const geo = await api<{ score?: number; actions?: unknown[]; categories?: { label: string; score: number }[]; honesty?: string; checkedAt?: string }>('/api/cmo/geo', {
      url: brand.url, brand: productName, category, competitors: comps,
      keywords: (brand.docs?.keywords ?? []).map(k => k.keyword), prompts, brief: brief('geo') });
    const geoDoc = await store.save('reports', { title: `${productName} · GEO/AEO audit`, data: { ...geo, kind: 'geo' } });
    // 2) Visibility measurement on the same prompts (proxy via the configured provider, not a scrape).
    const r = await api<{ results?: unknown[]; share?: number; citedShare?: number | null; grounded?: boolean; models?: string[]; checkedAt?: string }>('/api/growth/visibility', { brand: productName, competitors: comps, prompts, grounded: false, domain, pages: [] });
    const data = { ...r, brand: productName, competitors: comps, checkedAt: r.checkedAt || new Date().toISOString() };
    const d = await store.save('visibility', { title: `${productName} · AI visibility`, data });
    return { status: 'saved', summary: `GEO readiness ${Number(geo.score) || 0}/100 · ${arr(geo.actions).length} fixes planned · ${Math.round((Number(r.share) || 0) * 100)}% answer share across ${arr(r.results).length} answers`,
      fix: geo.honesty, artifact: { geo: { ...geo, docId: geoDoc.id }, visibility: { ...r, checkedAt: data.checkedAt, docId: d.id } } };
  }

  if (spec.id === 'community') {
    const st = cachedSettings();
    const q = category || brand.docs?.keywords?.[0]?.keyword || productName;
    const r = await api<{ threads?: Record<string, unknown>[]; sources?: Record<string, string> }>('/api/growth/community', { query: q, days: 30, subreddits: st.agents.reddit?.subreddits ?? [] });
    const threads = arr<Record<string, unknown>>(r.threads).map(t => ({ ...t, id: str(t.id) || str(t.url), title: str(t.title), text: str(t.text), url: str(t.url), source: t.source === 'hackernews' ? 'hackernews' : 'reddit', community: str(t.community), score: Number(t.score) || 0, comments: Number(t.comments) || 0, createdAt: str(t.createdAt), intent: !!t.intent }));
    const top = threads.find(t => t.intent) ?? threads[0];
    let draft: unknown = null;
    if (top) {
      try {
        const d = await api<{ result?: unknown }>('/api/growth/reply', { ...top, brief: briefFor(brand, 'reddit') });
        draft = d.result ?? null;
      } catch { /* the reply draft is best-effort; the thread scan still saves */ }
    }
    let docId: string | null = null;
    if (top) { const doc = await store.save('threads', { title: str(top.title) || 'Thread', data: { thread: top, draft } }); docId = doc.id; }
    return { status: 'saved', summary: `${threads.length} threads found · ${draft ? '1 reply drafted' : 'no reply drafted'}`, fix: threads.length ? undefined : 'No matching threads this month. Try a broader category in the tab.', artifact: { threads: threads.slice(0, 12), sources: r.sources, docId } };
  }

  if (spec.id === 'backlinks') {
    const r = await api<{ opportunities?: Record<string, unknown>[]; source?: string; verified?: boolean; reason?: string }>('/api/growth/backlinks', { topic: category || productName, domain, competitors: comps });
    const ops = arr<Record<string, unknown>>(r.opportunities);
    const ids: string[] = [];
    for (const o of ops.slice(0, 12)) { const d = await store.save('backlinks', { title: str(o.domain) || str(o.title) || 'Link opportunity', data: o }); ids.push(d.id); }
    return { status: 'saved', summary: `${ops.length} ${r.verified ? 'live-search' : 'planned'} opportunities saved`, fix: str(r.reason) || undefined, artifact: { ...r, docIds: ids } };
  }

  if (spec.id === 'articles') {
    const seed = (runsCache.seo?.artifact as { article?: { targetQuery?: string } } | undefined)?.article?.targetQuery;
    const topic = seed || brand.docs?.keywords?.[0]?.keyword || category || productName;
    const r = await api<{ result?: Record<string, unknown>; notes?: string[] }>('/api/growth/article', { topic, angle: category ? `A practical guide for ${icp || 'the buyer'}` : '', words: 1200, brief: brief('articles') });
    const a = item(r.result);
    if (!str(a.title) || !str(a.slug) || !str(a.metaDescription) || str(a.markdown).length < 600) throw new ApiError('The article came back incomplete, so it was not saved. Nothing extra was charged: run it again or shorten the article length.', undefined, 0);
    const d = await store.save('articles', { title: str(a.title), data: a });
    return { status: 'saved', summary: `Draft saved: ${str(a.title).slice(0, 60)}`, fix: arr<string>(r.notes).join(' ') || undefined, artifact: { article: a, docId: d.id } };
  }

  if (spec.id === 'social') {
    const r = await api<{ result?: { posts?: PlannedPost[] } }>('/api/marketing', { kind: 'social', days: 7, product: brief('x'), audience: icp, goal: 'Qualified signups', voice: own, brief: brief('x') });
    const planned = arr<PlannedPost>(r.result?.posts);
    if (!planned.length) throw new ApiError('The calendar came back empty, so nothing was saved. Try again.', undefined, 0);
    const sched = schedulePlannedPosts(planned);
    const saved = await Promise.all(sched.slice(0, 14).map(p => store.save('posts', { title: `${p.channel} post`, data: { channel: p.channel, when: p.when, at: p.at, text: p.text, hashtags: p.hashtags, approved: false } })));
    return { status: 'saved', summary: `${saved.length} posts scheduled`, artifact: { posts: sched.slice(0, 14), docIds: saved.map(s => s.id) } };
  }

  if (spec.id === 'ugc') {
    const r = await api<{ result?: { drafts?: Record<string, unknown>[] } }>('/api/growth/ugc', { count: 2, platform: 'TikTok', instructions: '', brief: brief('ugc'), language: 'English' });
    const drafts = arr<Record<string, unknown>>(r.result?.drafts);
    if (!drafts.length) throw new ApiError('The video scripts came back empty, so nothing was saved. Run it again.', undefined, 0);
    const ids: string[] = [];
    for (const d of drafts.slice(0, 4)) { const doc = await store.save('ugc', { title: str(d.title) || 'UGC script', data: d }); ids.push(doc.id); }
    return { status: 'saved', summary: `${ids.length} video scripts saved`, artifact: { drafts, docIds: ids } };
  }

  if (spec.id === 'meta') {
    const r = await api<{ plan?: unknown; ageMin?: number; ageMax?: number; genders?: number[]; interests?: unknown[]; locations?: unknown[]; demographics?: unknown[] }>('/api/meta/targeting', { product: brief('x'), audience: icp, markets: '' });
    const matched = (xs: unknown) => arr<Record<string, unknown>>(xs).filter(x => x.match).length;
    const d = await store.save('ads', { title: `Meta audience · ${productName}`, data: { kind: 'meta_audience', product: productName, targeting: r, at: new Date().toISOString() } });
    return { status: 'saved', summary: `Audience resolved · ${matched(r.interests)} interests, ${matched(r.locations)} locations, ${matched(r.demographics)} demographics`, artifact: { ...r, docId: d.id } };
  }

  const r = await api<{ creators?: Record<string, unknown>[]; sources?: Record<string, string> }>('/api/growth/influencers', { query: category || productName, minFollowers: 1000, maxFollowers: 500000 });
  const creators = arr<Record<string, unknown>>(r.creators);
  const ids: string[] = [];
  for (const c of creators.slice(0, 12)) { const d = await store.save('influencers', { title: str(c.name) || str(c.handle) || 'Creator', data: c }); ids.push(d.id); }
  return { status: 'saved', summary: `${creators.length} creators saved`, fix: creators.length ? undefined : 'No creators found for this niche yet. Try a broader query in the tab.', artifact: { creators, sources: r.sources, docIds: ids } };
}

// The Writer agent seeds its topic from the newest SEO run on screen. Module-level so `execute` (pure-ish) can read it.
let runsCache: Record<string, Run> = {};

export default function AgentsGrid({ brand, save }: { brand: Brand; save: (b: Brand) => Promise<unknown> }) {
  const { store, go, toast, status } = useWs();
  const [runs, setRuns] = useState<Record<string, Run>>({});
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<AgentId | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [viewing, setViewing] = useState<{ run: Run; name: string } | null>(null);

  useEffect(() => {
    let alive = true;
    store.list<{ run?: Run; lines?: unknown[] }>('logs').then(docs => {
      if (!alive) return;
      const next: Record<string, Run> = {};
      for (const d of docs) { const r = d.data?.run; if (r && typeof r.agent === 'string' && !next[r.agent]) next[r.agent] = r; }
      runsCache = next; setRuns(next);
    }).catch(() => {}).finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [store]);

  async function remember(run: Run, name: string) {
    runsCache = { ...runsCache, [run.agent]: run }; setRuns(runsCache);
    try {
      await store.save('logs', { title: `Agent run · ${name}`, data: { lines: [{ at: run.at, text: `${name}: ${run.summary}`, tone: run.status === 'saved' ? 'ok' : run.status === 'gate' ? 'warn' : 'err' }], run } });
    } catch { /* run history is best-effort; the artifact itself is already saved */ }
    if (run.status === 'saved') toast(`${name}: ${run.summary}`);
  }

  async function start(spec: Spec) {
    if (busy) return;
    setBusy(spec.id); setError(null);
    try {
      const outcome = await execute(spec, brand, store, save);
      await remember({ ...outcome, agent: spec.id, at: new Date().toISOString(), tab: spec.tab }, spec.name);
      if (outcome.status !== 'saved') setError(outcome.fix || outcome.summary);
    } catch (e) {
      const outcome = errOf(e);
      await remember({ ...outcome, agent: spec.id, at: new Date().toISOString(), tab: spec.tab }, spec.name);
      setError(e);
    } finally { setBusy(null); }
  }

  const anyRun = SPECS.some(s => runs[s.id]);
  if (!loaded) return <div className="row"><span className="spin" />Loading agents…</div>;

  return <section aria-label="Agents">
    <div className="row between" data-tour="agents"><h2 className="h2">Agents · {SPECS.length}</h2><div className="row"><span className="small muted">Every run saves a document · nothing publishes without you</span></div></div>
    {!anyRun && <div className="blank">
      <h3>Your CMO has not run yet</h3>
      <p>Ten agents, one click each. Start with a competitor scan: it finds real competitors, verifies their domains and saves the gap analysis to your workspace.</p>
      <button className="btn primary" disabled={!!busy} onClick={() => start(SPECS[0])}>{busy === 'competitors' ? <><span className="spin" />Running competitor scan…</> : 'Run competitor scan'}</button>
      <p className="small muted">Or pick any agent below. Each card shows the last run and where the result lives.</p>
    </div>}
    <div className="agents">{SPECS.map(spec => {
      const run = runs[spec.id];
      const working = busy === spec.id;
      const needs = spec.id === 'seo' && !status.google.ok ? 'Google not connected' : null;
      return <article key={spec.id} className="agent">
        <div className="row between"><b>{spec.name}</b>{run ? <span className={`pill ${run.status === 'saved' ? 'on' : run.status === 'gate' ? 'warn' : 'off'}`} title={run.fix || run.summary}><i />{run.status === 'saved' ? 'Saved' : run.status === 'gate' ? 'Needs setup' : 'Failed'}</span> : <span className="pill">Not run yet</span>}</div>
        <p className="small muted">{spec.what}</p>
        <div className="row between"><span className="small muted">{run ? `${fmtDate(run.at)} · ${run.summary}` : 'No run yet'}</span>{needs && <span className="small muted">{needs}</span>}</div>
        <div className="row">
          <button className="btn sm" disabled={!!busy} onClick={() => start(spec)}>{working ? <><span className="spin" />Running…</> : run ? 'Run again' : 'Run'}</button>
          {run && <button className="btn ghost sm" onClick={() => setViewing({ run, name: spec.name })}>Saved · open</button>}
          <button className="btn ghost sm icon" title={`Open ${spec.tab}`} aria-label={`Open ${spec.tab}`} onClick={() => go('marketing', spec.tab)}>→</button>
        </div>
      </article>;
    })}</div>
    {!!error && <div className="note"><div><strong>That agent stopped</strong><p>{error instanceof Error ? error.message : String(error)}</p></div></div>}
    {viewing && <div className="drawer" role="dialog" aria-modal="true" onClick={() => setViewing(null)}>
      <div className="drawer-body" onClick={e => e.stopPropagation()}>
        <div className="row between"><h2 className="h2">{viewing.name} · saved run</h2><button className="btn ghost sm" onClick={() => setViewing(null)}>Close</button></div>
        <p className="small muted">{fmtDate(viewing.run.at)} · {viewing.run.summary}</p>
        {viewing.run.fix && <p className="small muted">{viewing.run.fix}</p>}
        <pre className="small" style={{ whiteSpace: 'pre-wrap', maxHeight: '60vh', overflow: 'auto' }}>{artifactText(viewing.run)}</pre>
        <div className="row"><button className="btn primary" onClick={() => { const run = viewing.run; setViewing(null); go('marketing', run.tab); }}>Open the {viewing.run.tab} tab</button>{viewing.run.fixUrl && <a className="btn ghost" href={viewing.run.fixUrl}>Fix the connection</a>}</div>
      </div>
    </div>}
  </section>;
}

/** Human-readable saved artifact (the thing the user can reopen), never a wall of raw JSON when we have better. */
function artifactText(run: Run): string {
  const a = item(run.artifact);
  const article = item(a.article);
  if (str(article.title)) {
    const lines = [`${str(article.title)}`, `Target query: ${str(article.targetQuery)}`, str(article.angle) ? `Angle: ${str(article.angle)}` : '', '', 'Outline:', ...arr<unknown>(article.outline).map((o, i) => `${i + 1}. ${str(o)}`), '', `Why now: ${str(article.why)}`, '', `Intro: ${str(article.intro)}`, `CTA: ${str(article.cta)}`];
    return lines.filter((l, i, all) => !(l === '' && all[i - 1] === '')).join('\n');
  }
  const comps = arr<Record<string, unknown>>(a.competitors);
  if (comps.length) return comps.map(c => `${str(c.name)} — ${str(c.domain)}\n${str(c.why)}`).join('\n\n');
  const threads = arr<Record<string, unknown>>(a.threads);
  if (threads.length) return threads.map((t, i) => `${i + 1}. [${str(t.source) === 'hackernews' ? 'HN' : 'Reddit'}] ${str(t.title)}${t.intent ? ' (buying intent)' : ''}\n${str(t.url)}`).join('\n\n');
  return JSON.stringify(a, null, 2).slice(0, 8000);
}
