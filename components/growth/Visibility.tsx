'use client';
import { Component, useEffect, useMemo, useState, type ErrorInfo, type ReactNode } from 'react';
import { useWs, Acts, Pill } from '../ws';
import { api, fmtDate } from '@/lib/client/api';
import type { Doc } from '@/lib/client/store';
import { useBrand } from './useBrand';
import AiErrorNote from './AiErrorNote';

type Result = { prompt: string; model: string; mentioned: boolean; position: number | null; competitors?: { name: string; mentioned: boolean }[]; excerpt: string; citations?: string[]; cited?: boolean; citedPages?: string[] };
type Run = { brand: string; competitors?: string[]; results?: Result[]; share?: number; citedShare?: number | null; grounded?: boolean; models?: string[]; checkedAt: string };
type GeoAction = { id: string; title: string; why: string; evidence: string; effort: string; impact: string; horizon: string; tab: string; deliverable: string };
type Geo = { kind: 'geo'; brand: string; domain: string; score: number; pagesCrawled: number; sitemapUrls: number;
  categories: { id: string; label: string; score: number; checks: { label: string; ok: boolean; detail: string }[] }[];
  actions: GeoAction[]; artifacts: { llmsTxt: string; schemaJsonLd: string; robotsTxt: string };
  measurement: { prompts: string[]; engines: { engine: string; method: string }[]; target: string; cadence: string };
  aiPlan: { summary: string; priorities: { actionId: string; order: number; rationale: string }[]; contentIdeas: { title: string; prompt: string; angle: string }[] } | null;
  notes: string[]; honesty: string; checkedAt: string };
const MAX_PROMPTS = 15;
const splitPrompts = (s: string) => s.split('\n').map(x => x.trim()).filter(Boolean).slice(0, MAX_PROMPTS);

/** Last line of defence: a render bug in this tab shows a friendly note instead of the app error boundary. */
class VisibilityBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(_e: Error, _info: ErrorInfo) { /* saved runs are intact; the user can retry */ }
  render() {
    if (this.state.failed) return <div className="note err" role="alert">
      <div><strong>This panel hit a display problem</strong><p>Your saved runs are safe. Retry the check — nothing was charged.</p></div>
      <button className="btn sm" onClick={() => this.setState({ failed: false })}>Try again</button>
    </div>;
    return this.props.children;
  }
}

/** Old saved runs can be partial, null or a half-migrated shape; never let one white-screen the tab. */
function normaliseRun(raw: Partial<Run> | null | undefined): Run {
  const val = (raw ?? {}) as Partial<Run>;
  return {
    brand: typeof val.brand === 'string' ? val.brand : '',
    competitors: Array.isArray(val.competitors) ? val.competitors.filter(c => typeof c === 'string') : [],
    results: Array.isArray(val.results)
      ? val.results.filter(r => r && typeof r === 'object').map(r => ({
          prompt: typeof r.prompt === 'string' ? r.prompt : '',
          model: typeof r.model === 'string' ? r.model : 'unknown',
          mentioned: !!r.mentioned,
          position: typeof r.position === 'number' ? r.position : null,
          competitors: Array.isArray(r.competitors) ? r.competitors.filter(c => c && typeof c.name === 'string') : [],
          excerpt: typeof r.excerpt === 'string' ? r.excerpt : '',
          citations: Array.isArray(r.citations) ? r.citations.filter(c => typeof c === 'string') : [],
          cited: !!r.cited,
          citedPages: Array.isArray(r.citedPages) ? r.citedPages.filter(c => typeof c === 'string') : [],
        }))
      : [],
    share: typeof val.share === 'number' && Number.isFinite(val.share) ? val.share : 0,
    citedShare: typeof val.citedShare === 'number' && Number.isFinite(val.citedShare) ? val.citedShare : null,
    grounded: !!val.grounded,
    models: Array.isArray(val.models) ? val.models.filter(m => typeof m === 'string') : [],
    checkedAt: typeof val.checkedAt === 'string' ? val.checkedAt : new Date().toISOString(),
  };
}

export default function Visibility() {
  const { store, status, act } = useWs(); const { brand: b } = useBrand();
  const [brand, setBrand] = useState(''); const [competitors, setCompetitors] = useState(''); const [prompts, setPrompts] = useState('');
  const [runs, setRuns] = useState<Doc<Run>[]>([]); const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null); const [open, setOpen] = useState<number | null>(null); const [grounded, setGrounded] = useState(false);
  const [geo, setGeo] = useState<Geo | null>(null); const [geoBusy, setGeoBusy] = useState(false); const [geoError, setGeoError] = useState<unknown>(null); const [showArtifacts, setShowArtifacts] = useState(false);
  useEffect(() => { store.list<Run>('visibility').then(l => setRuns(l.map(d => ({ ...d, data: normaliseRun(d.data) })))).catch(() => {}); store.list<Geo>('reports').then(l => { const g = l.find(d => d.data?.kind === 'geo'); if (g) setGeo(g.data); }).catch(() => {}); store.list<{ pages: { url: string }[] }>('crawls').then(l => setCrawlPages(Array.isArray(l[0]?.data.pages) ? l[0].data.pages.map(p => p.url) : [])).catch(() => {}); }, [store]);
  const [crawlPages, setCrawlPages] = useState<string[]>([]);
  useEffect(() => {
    if (!b?.docs || brand) return; const d = b.docs; setBrand(d.product.name); setCompetitors(d.competitors.map(c => c.name).join(', '));
    setPrompts([`What are the best ${d.product.category} tools?`, ...d.positioning.icp.slice(0, 2).map(i => `${i.pain.replace(/\.$/, '')}. What should ${i.segment.toLowerCase()} use?`), ...d.competitors.slice(0, 2).map(c => `What are good alternatives to ${c.name}?`)].join('\n'));
  }, [b, brand]);
  // A brand can exist without a full strategy brief: fall back to the site host so the form is usable.
  useEffect(() => {
    if (brand || !b) return;
    const host = (() => { try { return new URL(b.url.startsWith('http') ? b.url : `https://${b.url}`).hostname.replace(/^www\./, ''); } catch { return ''; } })();
    if (host) setBrand(host.split('.')[0]);
  }, [b, brand]);
  const promptList = useMemo(() => splitPrompts(prompts), [prompts]);
  const missingBrand = !brand.trim();
  const missingPrompts = promptList.length === 0;
  const canRun = !busy && !missingBrand && !missingPrompts;
  const whyDisabled = missingBrand ? 'Add your brand name (that is the name we look for in each answer).' : missingPrompts ? 'Add at least one prompt: the questions your buyers actually ask.' : '';
  async function run() {
    if (busy) return; // Retry must not double-fire while a request is in flight.
    if (!canRun) return; // missing fields: the inline hint above already explains why
    setBusy(true); setError(null);
    try {
      const r = await api<Omit<Run, 'brand' | 'competitors'>>('/api/growth/visibility', { brand: brand.trim(), competitors: competitors.split(',').map(s => s.trim()).filter(Boolean), prompts: promptList, grounded, domain: b?.url ?? '', pages: crawlPages });
      const data = normaliseRun({ ...r, brand: brand.trim(), competitors: competitors.split(',').map(s => s.trim()).filter(Boolean) });
      const d = await store.save<Run>('visibility', { title: `${brand.trim()} visibility`, data }); setRuns(x => [d, ...x]);
    } catch (e) {
      // Never rethrow: an hourly quota hit (429), a network blip or an odd reply must show inline,
      // keep the saved runs above visible, and stay retryable.
      setError(e);
    } finally { setBusy(false); }
  }
  async function runGeo() {
    if (geoBusy || !b?.url) return;
    setGeoBusy(true); setGeoError(null);
    try {
      const latestRun = runs[0]?.data;
      const r = await api<Omit<Geo, 'kind'>>('/api/cmo/geo', { url: b.url, brand: brand.trim() || b.docs?.product.name || '', category: b.docs?.product.category ?? '',
        competitors: competitors.split(',').map(x => x.trim()).filter(Boolean), keywords: (b.docs?.keywords ?? []).map(k => k.keyword),
        prompts: promptList, visibility: latestRun ? { share: latestRun.share, citedShare: latestRun.citedShare, grounded: latestRun.grounded, checkedAt: latestRun.checkedAt, results: latestRun.results } : undefined });
      const data: Geo = { ...r, kind: 'geo' };
      setGeo(data);
      await store.save<Geo>('reports', { title: `${data.brand} · GEO/AEO audit`, data }).catch(() => {});
    } catch (e) { setGeoError(e); } finally { setGeoBusy(false); }
  }
  const latest = runs[0]?.data;
  const results = latest?.results ?? [];
  const models = latest?.models ?? [];
  const trackedCompetitors = latest?.competitors ?? [];
  const compRate = (name: string) => results.length ? results.filter(r => (r.competitors ?? []).some(c => c.name === name && c.mentioned)).length / results.length : 0;
  const ownSite = (() => { try { return b?.url ? new URL(b.url.startsWith('http') ? b.url : `https://${b.url}`).hostname.replace(/^www\./, '') : ''; } catch { return ''; } })();
  const citesOwn = (url: string, cited?: boolean) => { try { return !!cited && !!ownSite && new URL(url).hostname.replace(/^www\./, '').endsWith(ownSite); } catch { return false; } };
  return <VisibilityBoundary><div className="growth">
    <section className="panel">
      <div className="row between"><h2 className="h2">AI answer visibility</h2><Pill ok={!!status.ai.ok}>{status.ai.ok ? 'AI ready' : 'AI not configured'}</Pill></div>
      <p className="small muted">Asks AI models the questions your buyers ask, then records whether your brand and competitors get named. It uses the models in <code>VISIBILITY_MODELS</code> (or <code>AI_MODEL</code>) through your provider. Plain mode is a proxy from model memory. Search-grounded mode uses live web search answers with citations. Neither is a scrape of the ChatGPT or Gemini apps.</p>
      <label className="label">Brand <span className="small warn-text">required</span><input className="input" value={brand} onChange={e => setBrand(e.target.value)} aria-invalid={missingBrand} placeholder="Your product name, exactly as buyers would say it" /></label>
      <label className="label">Competitors (comma-separated)<input className="input" value={competitors} onChange={e => setCompetitors(e.target.value)} /></label>
      <label className="label">Prompts to track <span className="small warn-text">required</span> · {promptList.length}/{MAX_PROMPTS}<textarea rows={6} className="input" value={prompts} onChange={e => setPrompts(e.target.value)} aria-invalid={missingPrompts} placeholder={'What is the best invoicing app for freelancers?\nAlternatives to QuickBooks for solo founders'} /></label>
      {missingPrompts && <p className="small warn-text">Add at least one prompt, one per line (up to 15). Each line is one AI question we ask; the requirement is what the API returns 400 for.</p>}
      <label className="check"><input type="checkbox" checked={grounded} onChange={e => setGrounded(e.target.checked)} />Search-grounded (live web answers with citations{status.grounded.ok ? ` · ${status.grounded.note}` : ''})</label>
      {grounded && !status.grounded.ok && <p className="small muted">Search-grounded checks need a search key. Plain mode still measures whether the model names you from memory.</p>}
      {grounded && <p className="small muted">Checks whether answers cite your domain{crawlPages.length ? ` and which of your ${crawlPages.length} crawled pages` : ' (run a site crawl to match individual pages)'}.</p>}
      <button className="btn primary wide" disabled={!canRun} onClick={run}>{busy ? <><span className="spin" />Asking models…</> : 'Run visibility check'}</button>
      {!busy && whyDisabled && <p className="small muted">{whyDisabled}</p>}
      {!status.ai.ok && <p className="small muted">AI is not set up on this deployment yet. The crawl, backlinks and report tabs work without a key.</p>}
      {!!error && canRun && <button className="btn ghost sm" onClick={run}>Try again</button>}
      <AiErrorNote error={error} onClose={() => setError(null)} onRetry={run} busy={busy} />
    </section>
    <section className="docs">
      {!latest ? <div className="blank"><h3>Are you in the answer?</h3><p>Track how often assistants recommend you, and who they recommend instead. Each run is saved so you can compare over time.</p></div> : <>
        <div className="vis-head"><div className={`score s${(latest.share ?? 0) >= .5 ? 'hi' : (latest.share ?? 0) > 0 ? 'mid' : 'lo'}`}><b>{Math.round((latest.share ?? 0) * 100)}</b><span>%</span></div>
          <div><h3>Share of answers naming {latest.brand || brand || 'you'}</h3>{latest.grounded && latest.citedShare != null && <p className="small"><b>{Math.round(latest.citedShare * 100)}%</b> of answers cite your site</p>}<p className="small muted">{latest.grounded ? 'grounded · ' : 'plain mode · '}{results.length} answers{models.length ? ` · ${models.join(', ')}` : ''} · {fmtDate(latest.checkedAt)}</p>
            {!!trackedCompetitors.length && <div className="bars">{trackedCompetitors.map(c => <div key={c}><span className="small">{c}</span><i style={{ width: `${Math.max(2, compRate(c) * 100)}%` }} /><span className="small muted">{Math.round(compRate(c) * 100)}%</span></div>)}</div>}
            {!latest.grounded && <p className="small muted">Plain mode measures model memory, not a live AI answer surface. Tick search-grounded once it is configured for citation-level evidence.</p>}</div></div>
        {!results.length && <div className="blank"><h3>This run came back empty</h3><p>The API answered but produced no per-prompt results. Add at least one prompt and run it again.</p><button className="btn sm" disabled={!canRun} onClick={run}>Try again</button></div>}
        {(latest.share ?? 0) < 1 && !!results.length && <Acts items={[['Fix AI readiness (crawl + llms.txt PR)', () => act({ kind: 'tab', tab: 'crawl', from: 'AI visibility' })]]} />}
        {!!results.length && <div className="table">{results.map((r, i) => <div key={i}><div className="tr vis" onClick={() => setOpen(open === i ? null : i)}><span>{r.prompt || '(untitled prompt)'}</span><span className={`chip ${r.mentioned ? 'good' : ''}`}>{r.mentioned ? r.position != null ? `named · #${r.position}` : 'named' : 'not named'}</span><span className="small muted">{(r.competitors ?? []).filter(c => c.mentioned).map(c => c.name).join(', ') || 'no competitors named'}</span></div>
          {open === i && !r.mentioned && <Acts items={[['Write the answer article', () => act({ kind: 'article', topic: r.prompt || 'Answer-first page', angle: `Answer-first page that should make assistants name ${latest.brand || brand}; cover what they currently recommend: ${(r.competitors ?? []).filter(c => c.mentioned).map(c => c.name).join(', ') || 'n/a'}`, from: 'AI visibility' })],
            ['Build a comparison page', () => act({ kind: 'build', prompt: `A page that directly answers "${r.prompt}" with a fair comparison table including ${latest.brand || brand}${(r.competitors ?? []).filter(c => c.mentioned).length ? ` and ${(r.competitors ?? []).filter(c => c.mentioned).map(c => c.name).join(', ')}` : ''}, FAQ schema and Organization JSON-LD.`, from: 'AI visibility' })],
            ['Post about it', () => act({ kind: 'post', text: `${r.prompt} Here's our honest answer:`, from: 'AI visibility' })]]} />}
          {open === i && <div className="excerpt"><p className="pre small">{r.excerpt || 'No excerpt returned for this answer.'}</p>{!!r.citations?.length && <><span className="label">Sources cited</span><ul className="small">{r.citations.map(c => <li key={c} className={r.citedPages?.includes(c.replace(/\/+$/, '')) || citesOwn(c, r.cited) ? 'ok-text' : ''}><a className="link" href={c} target="_blank" rel="noreferrer">{c}</a></li>)}</ul></>}</div>}</div>)}</div>}
        {runs.length > 1 && <><h2 className="h2 spaced">History</h2><div className="table">{runs.slice(0, 10).map(r => <div key={r.id} className="tr"><span>{fmtDate(r.data.checkedAt)}</span><span className="chip">{Math.round((r.data.share ?? 0) * 100)}%</span><span className="small muted">{(r.data.results ?? []).length} answers</span></div>)}</div></>}
      </>}
    </section>
    <section className="panel">
      <div className="row between"><h2 className="h2">GEO / AEO audit + plan</h2>{geo && <span className="chip">{geo.score}/100 readiness</span>}</div>
      <p className="small muted">For your existing website: crawlability, entity/schema clarity, answerability and citability (llms.txt, sitemap, AI-crawler access, JSON-LD, thin pages), turned into a prioritised fix plan with ready-to-deploy llms.txt, schema and robots.txt drafts. The audit itself needs no AI key; AI only prioritises the evidence when a provider is configured.</p>
      <p className="small muted">Honest limits: readiness is not a ranking. No one can guarantee a mention or citation in ChatGPT, Perplexity, Gemini, Google AI, Copilot or Claude — we measure mention/citation share on the same buyer prompts, per method, over 60–90 days.</p>
      <button className="btn primary wide" disabled={geoBusy || !b?.url} onClick={runGeo}>{geoBusy ? <><span className="spin" />Auditing your site…</> : geo ? 'Re-run GEO/AEO audit' : 'Run GEO/AEO audit + plan'}</button>
      {!b?.url && <p className="small muted">Add your website in onboarding first — the audit reads the live site.</p>}
      <AiErrorNote error={geoError} onClose={() => setGeoError(null)} onRetry={runGeo} busy={geoBusy} />
      {geo && <>
        <p className="small muted">{geo.brand} · {geo.domain} · {geo.pagesCrawled} pages crawled · {geo.sitemapUrls} sitemap URLs · {fmtDate(geo.checkedAt)}</p>
        <div className="bars">{geo.categories.map(c => <div key={c.id}><span className="small">{c.label}</span><i style={{ width: `${Math.max(2, c.score)}%` }} /><span className="small muted">{c.score}</span></div>)}</div>
        {geo.categories.map(c => <div key={c.id}><h3 className="h3">{c.label} · {c.score}/100</h3><ul className="small">{c.checks.map(x => <li key={x.label} className={x.ok ? 'ok-text' : 'warn-text'}>{x.ok ? '✓' : '✗'} {x.label}{x.detail ? ` — ${x.detail}` : ''}</li>)}</ul></div>)}
        {geo.aiPlan?.summary && <p className="small"><b>AI prioritisation:</b> {geo.aiPlan.summary}</p>}
        <h3 className="h3">Fix plan (evidence-tied)</h3>
        <div className="table">{geo.actions.map(a => <div key={a.id}><div className="tr"><span><b>{a.title}</b><br /><span className="small muted">{a.why}</span><br /><span className="small muted">Evidence: {a.evidence}</span><br /><span className="small">Deliverable: {a.deliverable}</span></span><span className="chip">{a.horizon}</span><span className="small muted">{a.impact} impact · effort {a.effort}</span></div>
          <Acts items={a.tab === 'articles' ? [['Write it in Articles', () => act({ kind: 'article', topic: a.title, angle: a.deliverable, from: 'GEO/AEO plan' })]] : [[`Open ${a.tab}`, () => act({ kind: 'tab', tab: a.tab, from: 'GEO/AEO plan' })]]} /></div>)}</div>
        {!!geo.aiPlan?.contentIdeas?.length && <><h3 className="h3">Answer pages to write</h3><ul className="small">{geo.aiPlan.contentIdeas.map(x => <li key={x.title}><b>{x.title}</b> — answers “{x.prompt}”. {x.angle}</li>)}</ul></>}
        <h3 className="h3">How we measure (per engine, no guarantees)</h3>
        <ul className="small">{geo.measurement.engines.map(e => <li key={e.engine}><b>{e.engine}:</b> {e.method}</li>)}</ul>
        <p className="small muted">{geo.measurement.target} {geo.measurement.cadence}</p>
        <p className="small muted">Tracked prompts: {geo.measurement.prompts.join(' · ')}</p>
        <button className="btn ghost sm" onClick={() => setShowArtifacts(x => !x)}>{showArtifacts ? 'Hide' : 'Show'} deploy-ready drafts (llms.txt · schema · robots.txt)</button>
        {showArtifacts && <><span className="label">llms.txt</span><pre className="pre small excerpt">{geo.artifacts.llmsTxt}</pre>
          <span className="label">JSON-LD schema (fill TODO answers before publishing)</span><pre className="pre small excerpt">{geo.artifacts.schemaJsonLd}</pre>
          <span className="label">robots.txt (AI search crawlers)</span><pre className="pre small excerpt">{geo.artifacts.robotsTxt}</pre></>}
        {geo.notes.map(n => <p key={n} className="small muted">{n}</p>)}
        <p className="small muted">{geo.honesty}</p>
      </>}
    </section>
  </div></VisibilityBoundary>;
}
