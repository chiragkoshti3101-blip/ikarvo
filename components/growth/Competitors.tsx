'use client';
import { useEffect, useState } from 'react';
import { useWs, ErrorNote, Acts } from '../ws';
import AiErrorNote from './AiErrorNote';
import { beatPrompt } from './actions';
import { briefFor } from './useBrand';
import { api, fmtDate } from '@/lib/client/api';
import type { Doc } from '@/lib/client/store';
import { useBrand, type Competitor } from './useBrand';

type Page = { url: string; status: number; title?: string; desc?: string; heads?: string[]; prices?: string[]; ctas?: string[]; words?: number; hash?: string; error?: string };
type Snap = { input: string; domain: string; home: Page; pricing: Page; at: string };
type Run = { snapshots: Snap[]; at: string };
type Change = { field: string; before: string; after: string };
type Found = { competitors: { name: string; domain: string; why: string; verified: boolean }[]; source: string; verified: boolean; checked?: number; candidates?: number; note?: string; engine?: string };
const bare = (u: string) => u.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
function diff(a: Page | undefined, b: Page): Change[] {
  if (!a || !b || a.hash === b.hash) return []; const out: Change[] = [];
  if (a.title !== b.title) out.push({ field: 'Title', before: a.title ?? '', after: b.title ?? '' });
  const set = (x?: string[]) => new Set(x ?? []); const add = [...set(b.heads)].filter(h => !set(a.heads).has(h)), rem = [...set(a.heads)].filter(h => !set(b.heads).has(h));
  if (add.length || rem.length) out.push({ field: 'Headings', before: rem.join(' | '), after: add.join(' | ') });
  if ((a.prices ?? []).join() !== (b.prices ?? []).join()) out.push({ field: 'Prices', before: (a.prices ?? []).join(', '), after: (b.prices ?? []).join(', ') });
  return out;
}
export default function Competitors() {
  const { store, toast, act } = useWs(); const { brand, brandId, save } = useBrand(); const [urls, setUrls] = useState('');
  const [runs, setRuns] = useState<Doc<Run>[]>([]); const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null);
  // Auto-discovery (real domains, verified homepages, model-ranked) — the accuracy path.
  const [name, setName] = useState(''); const [category, setCategory] = useState(''); const [site, setSite] = useState('');
  const [found, setFound] = useState<Found | null>(null); const [finding, setFinding] = useState(false); const [findError, setFindError] = useState<unknown>(null); const [saving, setSaving] = useState(false);
  useEffect(() => { store.list<Run>('competitors').then(setRuns).catch(() => {}); }, [store]);
  useEffect(() => { const p = localStorage.getItem('ikarvo:pulse'); if (p) { localStorage.removeItem('ikarvo:pulse'); setUrls(p); } }, []);
  useEffect(() => { if (!urls && runs[0]) setUrls(runs[0].data.snapshots.map(s => s.input).join('\n')); }, [runs, urls]);
  useEffect(() => { const d = brand?.docs; setName(d?.product.name ?? ''); setCategory(d?.product.category ?? ''); setSite(bare(brand?.url ?? '')); }, [brandId, brand?.url, brand?.docs]);
  async function find() { if (!name.trim()) { setFindError(new Error('Add the product name first — or write the strategy brief so it fills in automatically.')); return; }
    setFinding(true); setFindError(null); setFound(null);
    try { const r = await api<Found>('/api/cmo/competitors', { name: name.trim(), category: category.trim(), domain: site.trim() || bare(brand?.url ?? ''), brief: brand ? briefFor(brand) : '' }); setFound(r); toast(r.verified ? `${r.competitors.length} verified competitors found` : r.source === 'live search' ? `${r.competitors.length} real domains found, relevance not confirmed` : `${r.competitors.length} AI-suggested competitors (not verified)`); }
    catch (e) { setFindError(e); } finally { setFinding(false); } }
  const savedDomains = new Set((brand?.competitorsFound ?? []).map(c => c.domain));
  async function keepItems(items: { name: string; domain: string; why: string; verified: boolean }[]) {
    if (!brand || !items.length) return; setSaving(true);
    try {
      const merged: Competitor[] = [...(brand.competitorsFound ?? [])];
      const fresh = items.filter(c => !merged.some(x => x.domain === c.domain));
      for (const c of fresh) merged.push({ name: c.name, domain: c.domain, why: c.why, source: c.verified ? 'live search (verified)' : 'AI suggestion (unverified)' });
      if (!fresh.length) { toast('Already saved to the brand'); return; }
      await save({ ...brand, competitorsFound: merged });
      toast(`${fresh.length} competitor(s) saved to the brand`); }
    catch (e) { setFindError(e); } finally { setSaving(false); }
  }
  async function snap() { setBusy(true); setError(null);
    try { const r = await api<{ snapshots: Snap[] }>('/api/growth/competitors', { urls: urls.split('\n').map(s => s.trim()).filter(Boolean) }); const d = await store.save<Run>('competitors', { title: 'Competitor snapshot', data: { snapshots: r.snapshots, at: new Date().toISOString() } }); setRuns(x => [d, ...x]); toast('Snapshot saved'); }
    catch (e) { setError(e); } finally { setBusy(false); } }
  const cur = runs[0]?.data, prev = runs[1]?.data;
  return <div className="growth">
    <section className="panel">
      <h2 className="h2">Find your real competitors</h2>
      <p className="small muted">Searches the live web, resolves results to real company domains, fetches each homepage to prove it exists, then ranks the verified ones. Directories, social posts, app stores and blog listicles are filtered out, and your own site is excluded.</p>
      <div className="composer">
        <label className="label">Product name<input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="Acme CRM" /></label>
        <label className="label">Category<input className="input" value={category} onChange={e => setCategory(e.target.value)} placeholder="CRM software for agencies" /></label>
        <label className="label">Your website<input className="input" value={site} onChange={e => setSite(e.target.value)} placeholder="acme.com" /></label>
      </div>
      <div className="row">
        <button className="btn primary" disabled={finding || !name.trim()} onClick={find}>{finding ? <><span className="spin" />Searching &amp; verifying…</> : found ? 'Find again' : 'Find competitors'}</button>
        {found && <span className="small muted">{found.verified ? `Live search · ${found.checked ?? 0} candidate sites checked · ${found.competitors.length} verified` : found.source === 'live search' ? `Live search · ${found.checked ?? 0} candidate sites checked · ${found.competitors.length} unconfirmed` : `AI suggestions · ${found.competitors.length} unverified`}{found.engine ? ` · ${found.engine}` : ''}</span>}
      </div>
      <AiErrorNote error={findError} onClose={() => setFindError(null)} onRetry={find} busy={finding} retryLabel="Try again" />
      {found && <div className="row between" style={{ marginTop: 14 }}>
        <span className={`chip ${found.verified ? 'good' : found.source === 'live search' ? '' : 'bad'}`}>{found.verified ? 'Live search, verified' : found.source === 'live search' ? 'Live search, relevance not confirmed' : 'Model only, unverified'}</span>
        {!!found.competitors.length && <div className="row">{!!brand && <button className="btn sm" disabled={saving} onClick={() => keepItems(found.competitors)}>{saving ? 'Saving…' : `Save all ${found.competitors.length} to brand`}</button>}</div>}
      </div>}
      {found?.note && <p className="small muted">{found.note}</p>}
      {found && found.competitors.length > 0 && <div className="docs" style={{ marginTop: 12 }}>{found.competitors.map(c => <article key={c.domain} className="card spaced">
        <div className="row between"><div className="row"><span className={`chip ${c.verified ? 'good' : 'bad'}`}>{c.verified ? 'verified' : 'unverified'}</span><h3 style={{ margin: 0 }}>{c.name}</h3></div>
          <div className="row"><a className="chip" href={`https://${c.domain}`} target="_blank" rel="noreferrer">{c.domain}</a>
            {!!brand && (savedDomains.has(c.domain) ? <span className="small muted">saved</span> : <button className="btn ghost sm" disabled={saving} onClick={() => keepItems([c])}>Save</button>)}</div></div>
        {!!c.why && <p className="small">{c.why}</p>}
        <Acts items={[['Write comparison article', () => act({ kind: 'article', topic: `${c.name} alternatives`, angle: `Honest comparison with ${c.domain}, including when they are the better choice`, from: `Competitor ${c.domain}` })]]} />
      </article>)}</div>}
      {found && !found.competitors.length && <div className="blank">
        <h3>{found.source === 'live search' ? 'No confirmed competitors found' : 'No verifiable competitors found'}</h3>
        <p>{found.note || 'Search only returned directories, articles or social posts. Add a more specific category, or enter competitor URLs below.'}</p>
        <button className="btn primary" disabled={finding} onClick={find}>{finding ? 'Trying again…' : 'Retry'}</button>
      </div>}
    </section>
    <section className="docs">
      {!!brand?.competitorsFound?.length && <article className="card spaced">
        <div className="row between"><h3>Saved to your brand · {brand.competitorsFound.length}</h3><button className="btn ghost sm" onClick={() => { localStorage.setItem('ikarvo:pulse', (brand.competitorsFound ?? []).map(c => `https://${c.domain}`).join('\n')); setUrls((brand.competitorsFound ?? []).map(c => `https://${c.domain}`).join('\n')); toast('Loaded into the tracker below'); }}>Load into tracker</button></div>
        <div className="chips">{brand.competitorsFound.map(c => <a key={c.domain} className="chip" href={`https://${c.domain}`} target="_blank" rel="noreferrer">{c.name} · {c.domain}</a>)}</div>
        <p className="small muted">{brand.competitorsFound[0]?.source} · this list feeds the strategy brief and the other agents</p>
      </article>}
    </section>
    <section className="panel">
      <h2 className="h2">Competitor tracker</h2>
      <p className="small muted">Snapshots each competitor&apos;s homepage and /pricing (title, headings, prices, calls to action) and shows what changed since the last snapshot. Run it weekly. No key needed.</p>
      {!!brand?.docs?.competitors.length && <p className="small muted">From your brief: {brand.docs.competitors.map(c => c.name).join(', ')}. Add their URLs below.</p>}
      <label className="label">Competitor URLs (one per line, up to 8)<textarea rows={6} value={urls} onChange={e => setUrls(e.target.value)} placeholder={'https://competitor-one.com\nhttps://competitor-two.io'} /></label>
      <button className="btn primary wide" disabled={busy || !urls.trim()} onClick={snap}>{busy ? <><span className="spin" />Snapshotting…</> : 'Take snapshot'}</button>
      <ErrorNote error={error} onClose={() => setError(null)} />
      {runs.length > 0 && <p className="small muted">{runs.length} snapshots saved · last {fmtDate(runs[0].data.at)}</p>}
    </section>
    <section className="docs">
      {!cur ? <div className="blank"><h3>Know when they change their pitch</h3><p>Pricing edits, new headlines and new calls to action, diffed week over week.</p></div> : cur.snapshots.map(s => {
        const before = prev?.snapshots.find(p => p.input === s.input); const ch = [...diff(before?.home, s.home), ...diff(before?.pricing, s.pricing).map(c => ({ ...c, field: `Pricing page: ${c.field}` }))];
        return <article key={s.input} className="card spaced"><div className="row between"><h3>{s.domain}</h3><span className={`chip ${ch.length ? 'bad' : before ? 'good' : ''}`}>{!before ? 'first snapshot' : ch.length ? `${ch.length} changes` : 'no change'}</span></div>
          {s.home.error ? <p className="small err-text">{s.home.error}</p> : <><p><b>{s.home.title}</b></p><p className="small muted">{s.home.desc}</p>
            <div className="chips">{s.home.heads?.slice(0, 5).map(h => <span key={h} className="chip">{h}</span>)}</div>
            <p className="small"><b>Pricing</b> {s.pricing.status === 200 ? (s.pricing.prices?.join(' · ') || 'no prices found on /pricing') : `(/pricing returned ${s.pricing.status || 'error'})`}{!!s.home.prices?.length && ` · homepage: ${s.home.prices.join(' · ')}`}</p>
            {!!s.home.ctas?.length && <p className="small muted">CTAs: {s.home.ctas.join(' · ')}</p>}</>}
          {!s.home.error && <div className="nextbar"><span>Beat them</span><Acts items={[
            ['Beat this competitor: build landing page', () => act({ kind: 'build', title: `Us vs ${s.domain}`, prompt: beatPrompt(s, briefFor(brand)), from: `Competitor ${s.domain}`, autorun: true })],
            ['Write counter-campaign', () => act({ kind: 'campaign', goal: `Win buyers comparing us with ${s.domain} (their pitch: "${s.home.title ?? ''}"; prices: ${[...(s.pricing.prices ?? []), ...(s.home.prices ?? [])].slice(0, 5).join(', ') || 'unpublished'})`, from: `Competitor ${s.domain}`, autorun: true })],
            ['Make a comparison ad', () => act({ kind: 'ad', angle: `Honest comparison against ${s.domain}: where they fall short for our buyers. No unverifiable claims.`, from: `Competitor ${s.domain}` })],
            ['Write "alternative to" article', () => act({ kind: 'article', topic: `${s.domain.split('.')[0]} alternatives`, angle: 'Honest comparison, including when they are the better choice', from: `Competitor ${s.domain}` })]]} /></div>}
          {ch.map((c, i) => <div key={i} className="quote small"><b>{c.field}</b><p className="err-text">− {c.before || '(none)'}</p><p className="ok-text">+ {c.after || '(none)'}</p></div>)}
        </article>; })}
    </section>
  </div>;
}
