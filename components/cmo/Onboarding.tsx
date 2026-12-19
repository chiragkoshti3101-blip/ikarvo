'use client';
import { useEffect, useRef, useState } from 'react';
import { useWs, ErrorNote } from '../ws';
import { api, ApiError } from '@/lib/client/api';
import { briefFor, type Brand, type BrandDocs, type Competitor, type PageSpeed } from '../growth/useBrand';
import { planTotal } from '../growth/actions';
import { cachedSettings, type Settings } from '@/lib/client/settings';

export type LogLine = { at: string; text: string; tone: 'run' | 'ok' | 'warn' | 'err' };
type Step = 'url' | 'run' | 'brief-failed' | 'socials' | 'connect';
type Audit = NonNullable<Brand['audit']>;
const now = () => new Date().toISOString();

const DOC_JOBS = [['competitors', 'Competitor analysis'], ['content', 'Content strategy'], ['calendar', 'Content calendar'], ['design', 'Design guide']] as const;

/** First run: website → real audit, crawl, design signals, speed → AI brief, competitors, documents → socials → analytics. */
export default function Onboarding({ settings, saveSettings, onDone, addMode, onCancel, onOpenPlan }: { settings: Settings; saveSettings: (s: Settings) => Promise<unknown>; onDone: () => void; addMode?: boolean; onCancel?: () => void; onOpenPlan?: () => void }) {
  const { store, status } = useWs();
  const [step, setStep] = useState<Step>('url'); const [url, setUrl] = useState(''); const [log, setLog] = useState<LogLine[]>([]); const [error, setError] = useState<unknown>(null);
  const [x, setX] = useState(settings.company.x); const [li, setLi] = useState(settings.company.linkedin);
  const [briefError, setBriefError] = useState(''); const [tasks, setTasks] = useState(0);
  const bRef = useRef<Brand>({ url: '', notes: '' }); const idRef = useRef<string | undefined>(undefined); const nameRef = useRef(''); const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollTo({ top: 1e6 }); }, [log, step]);
  // Escape leaves the add-website flow (only offered when there is already a brand to go back to).
  useEffect(() => { if (!onCancel) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && step === 'url') onCancel(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onCancel, step]);
  const say = (text: string, tone: LogLine['tone'] = 'run') => setLog(l => [...l, { at: now(), text, tone }]);
  const why = (e: unknown) => e instanceof ApiError ? `${e.message}${e.setup ? ` (needs ${e.setup.join(', ')})` : ''}` : e instanceof Error ? e.message : String(e) || 'unknown error';

  /** Persist after every step, so a later failure never loses the audit or the docs already written. */
  async function keep(next: Brand, title?: string) {
    bRef.current = next; if (title) nameRef.current = title;
    const d = await store.save<Brand>('brands', { id: idRef.current, title: nameRef.current || next.url || 'Brand', data: next });
    idRef.current = d.id; localStorage.setItem('ikarvo:activeBrand', d.id);
    window.dispatchEvent(new Event('ikarvo:brand'));
  }

  /** One AI call for the whole strategy brief (product, positioning, voice, keywords, 30-day plan). */
  async function writeBrief(): Promise<boolean> {
    const a = bRef.current.audit;
    say('Writing product information, positioning, voice, keywords and a 30-day plan…');
    try {
      const r = await api<{ result: BrandDocs }>('/api/growth/brief', { url: bRef.current.url, title: a?.page.title, description: a?.page.description, pageText: a?.page.text, notes: bRef.current.notes });
      await keep({ ...bRef.current, docs: r.result, done: [], docsAt: now() }, r.result.product.name);
      setTasks(planTotal(r.result.plan ?? [])); setBriefError('');
      say(`Strategy ready for ${r.result.product.name} (${r.result.product.category}): ${r.result.plan?.length ?? 0} weeks, ${planTotal(r.result.plan ?? [])} tasks, ${r.result.keywords?.length ?? 0} keywords`, 'ok');
      const s = cachedSettings(); if (!s.company.category && r.result.product.category) await saveSettings({ ...s, company: { ...s.company, category: r.result.product.category } });
      return true;
    } catch (e) {
      setBriefError(why(e)); say(`Strategy brief failed: ${why(e)}`, 'err'); return false;
    }
  }
  /** Competitor snapshots + the extra documents. Each failure is non-fatal and logged. */
  async function afterBrief() {
    if (!bRef.current.docs) return;
    try { say('Looking for competitors…'); const r = await api<{ competitors: Competitor[]; source: string; verified: boolean }>('/api/cmo/competitors', { name: bRef.current.docs.product.name, category: bRef.current.docs.product.category, domain: bRef.current.url, brief: briefFor(bRef.current) });
      await keep({ ...bRef.current, competitorsFound: r.competitors.map(c => ({ ...c, source: r.verified ? 'search' : 'AI suggestion (unverified)' })) }); say(`Found ${r.competitors.length} competitors (${r.verified ? 'from live search' : 'AI suggestions, unverified'}): ${r.competitors.map(c => c.name).join(', ')}`, 'ok'); }
    catch (e) { say(`Competitor search failed: ${why(e)}`, 'warn'); }
    for (const [doc, label] of DOC_JOBS) {
      try { say(`Writing ${label.toLowerCase()}…`); const r = await api<{ result: unknown }>('/api/cmo/docs', { doc, brief: briefFor(bRef.current), signals: doc === 'design' ? bRef.current.design : bRef.current.competitorsFound, instructions: cachedSettings().company.instructions, language: cachedSettings().personal.language });
        await keep({ ...bRef.current, extraDocs: { ...(bRef.current.extraDocs ?? {}), [doc]: { ...(r.result as object), at: now() } } }); say(`${label} ready`, 'ok'); }
      catch (e) { say(`${label} failed: ${why(e)}`, 'warn'); }
    }
  }

  async function run() {
    setStep('run'); setError(null); setLog([]); setTasks(0); setBriefError('');
    bRef.current = { url, notes: '' }; idRef.current = undefined; nameRef.current = '';
    if (addMode) localStorage.removeItem('ikarvo:activeBrand');
    try {
      say(`Reading ${url} (page, robots.txt, sitemap.xml, llms.txt)…`);
      const a = await api<{ url: string; score: number; checks: Audit['checks']; page: Audit['page'] }>('/api/growth/audit', { url });
      await keep({ ...bRef.current, url: a.url, audit: { score: a.score, checks: a.checks, page: a.page, at: now() } }, a.page.title || a.url);
      say(`Homepage readiness score ${a.score}/100 · ${a.checks.filter(c => c.status !== 'pass').length} issues · "${a.page.title}"`, 'ok');
    } catch (e) { say(`Could not read the site: ${why(e)}`, 'err'); setError(e); setStep('url'); return; }
    try { say('Crawling up to 5 pages from the sitemap…'); const c = await api<{ pages: unknown[]; score: number; discoveredBy: string }>('/api/growth/crawl', { url: bRef.current.url, maxPages: 5 }); await store.save('crawls', { title: bRef.current.url, data: c }); say(`Crawled ${c.pages.length} pages via ${c.discoveredBy} · site score ${c.score}`, 'ok'); }
    catch (e) { say(`Crawl skipped: ${why(e)}`, 'warn'); }
    try { say('Extracting colors, fonts and logo from the live site…'); const d = await api<{ colors: { hex: string }[]; fonts: string[] }>('/api/growth/design', { url: bRef.current.url }); await keep({ ...bRef.current, design: d }); say(`Design signals: ${d.colors.slice(0, 5).map(c => c.hex).join(' ')} · fonts ${d.fonts.slice(0, 3).join(', ') || 'none declared'}`, 'ok'); }
    catch (e) { say(`Design signals skipped: ${why(e)}`, 'warn'); }
    say('Measuring Lighthouse scores via PageSpeed Insights (runs in the background)…');
    api<PageSpeed>('/api/growth/pagespeed', { url: bRef.current.url })
      .then(p => {
        keep({ ...bRef.current, pagespeed: p });
        say(p.stale ? 'PageSpeed unavailable: showing the last successful Lighthouse run.' : p.estimated ? 'PageSpeed unavailable: speed scores estimated locally from the page HTML.' : 'Lighthouse scores measured.', p.estimated || p.stale ? 'warn' : 'ok');
      })
      .catch(e => say(`Speed scores skipped: ${why(e)}`, 'warn'));
    if (!status.ai.ok) { say('AI documents are coming soon: product info, strategy and competitors will be generated once AI is on. Skipping to socials; you can generate them later from the Context panel.', 'warn'); setStep('socials'); return; }
    const ok = await writeBrief();
    if (!ok) { setStep('brief-failed'); return; }
    await afterBrief();
    say('Context is ready. Add your social handles so agents can match your voice.', 'ok'); setStep('socials');
  }

  /** Retry only the brief: the audit, design and pagespeed data are already saved. */
  async function retryBrief() {
    setStep('run'); setError(null);
    const ok = await writeBrief();
    if (!ok) { setStep('brief-failed'); return; }
    await afterBrief();
    setStep('socials');
  }
  async function skipWebsite() {
    const name = url.trim() || 'My product';
    await keep({ url: '', notes: 'Pre-launch / no website yet', docs: undefined }, name);
    say('No website yet — saved. Build your first page in Build Studio, then add the URL here for a full audit.', 'warn');
    setStep('socials');
  }
  async function finishSocials(skip: boolean) { const s = cachedSettings(); const next = { ...s, company: { ...s.company, x: skip ? s.company.x : x.replace(/^@/, ''), linkedin: skip ? s.company.linkedin : li } }; await saveSettings(next); say(skip ? 'No handles added. Voice will come from your site copy.' : `Saved handles: ${[x && `@${x.replace(/^@/, '')}`, li].filter(Boolean).join(', ')}`, 'ok'); setStep('connect'); }
  async function finish(openPlan = false) { const s = cachedSettings(); await saveSettings({ ...s, onboarded: true }); await store.save('logs', { title: `Onboarding ${url}`, data: { lines: log, at: now() } }); window.dispatchEvent(new Event('ikarvo:brand')); if (openPlan && onOpenPlan) onOpenPlan(); else onDone(); }

  return <div className="onboard">
    <div className="onboard-card">
      <span className="kicker">{addMode ? 'Add a website' : 'Welcome to Ikarvo'}</span>
      {step === 'url' && <><h1 className="display">Start with your website.</h1><p className="muted">We read it the way a new marketing hire would: pages, speed, design, positioning, competitors. Then every agent works from what we learn. Nothing is published without your approval.</p>
        <form className="url-row" onSubmit={e => { e.preventDefault(); if (url.trim()) run(); }}><input className="input" autoFocus placeholder="yourproduct.com" value={url} onChange={e => setUrl(e.target.value)} /><button className="btn primary" disabled={!url.trim()}>Analyze</button>{onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}</form>
        <ErrorNote error={error} onClose={() => setError(null)} />
        {!status.ai.ok && <p className="small muted">The audit, crawl, design and speed checks run now. AI-written documents are coming soon.</p>}
        <p className="small muted">No website yet? <button type="button" className="plain" style={{textDecoration:'underline'}} onClick={skipWebsite}>Start without one</button> — build first, audit later.</p></>}
      {step !== 'url' && <div className="agentlog" ref={box} data-tour="log">{log.map((l, i) => <div key={i} className={`ll ${l.tone}`}><span>{new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>{l.text}</div>)}{(step === 'run' || step === 'brief-failed') && <div className="ll run"><span className="spin" />{step === 'brief-failed' ? 'stopped' : 'working…'}</div>}</div>}
      {step === 'brief-failed' && <div className="stepbox"><h3>The strategy brief didn&apos;t finish</h3>
        <p className="small muted">Your site audit, design signals and speed scores are saved. Only the AI-written brief failed{briefError ? `: ${briefError}` : '.'}</p>
        <p className="small muted">Retrying regenerates the brief and the 30-day plan. Nothing is published, and you can always regenerate from the Marketing tab.</p>
        <div className="row"><button className="btn primary" onClick={retryBrief}>Retry the strategy brief</button><button className="btn ghost" onClick={async () => { setStep('socials'); say('Skipped the strategy brief. Write it later from Marketing → Strategy.', 'warn'); }}>Continue without it</button></div></div>}
      {step === 'socials' && <div className="stepbox"><h3>Your social accounts</h3><p className="small muted">Used to study your existing voice. We never post without approval; posting needs channel tokens in Integrations.</p>
        {bRef.current.docs && <p className="small">{tasks ? `Your strategy and ${tasks}-task, 30-day plan are saved.` : 'Your strategy brief is saved.'}{!briefError ? '' : ' (Plan incomplete: regenerate it from Marketing → Strategy.)'}</p>}
        {bRef.current.pagespeed && (bRef.current.pagespeed.estimated || bRef.current.pagespeed.stale) && <p className="small muted" title={bRef.current.pagespeed.reason}>{bRef.current.pagespeed.stale ? 'Speed scores are from the last successful Lighthouse run' : 'Speed scores are a local estimate'} — Google PageSpeed quota unavailable.</p>}
        <div className="two"><label className="label">X handle<input className="input" placeholder="@yourbrand" value={x} onChange={e => setX(e.target.value)} /></label><label className="label">LinkedIn page<input className="input" placeholder="linkedin.com/company/yourbrand" value={li} onChange={e => setLi(e.target.value)} /></label></div>
        <div className="row"><button className="btn primary" onClick={() => finishSocials(false)}>Save & continue</button><button className="btn ghost" onClick={() => finishSocials(true)}>Do it later</button></div></div>}
      {step === 'connect' && <div className="stepbox"><h3>Connect your numbers (optional)</h3><p className="small muted">Search Console and GA4 feed the weekly report and the analytics view. Read-only.</p>
        {status.google.ok ? <a className="btn" href="/api/google/connect">Connect Google Search Console + GA4</a> : <ErrorNote error={Object.assign(new Error('Google OAuth is not configured on this server.'), { setup: status.google.missing })} />}
        <div className="row"><button className="btn primary" onClick={() => finish(false)}>Open my dashboard</button>{bRef.current.docs && onOpenPlan && <button className="btn" onClick={() => finish(true)}>{tasks ? `Open my 30-day plan (${tasks} tasks) →` : 'Open my strategy →'}</button>}</div></div>}
    </div>
  </div>;
}
