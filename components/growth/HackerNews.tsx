'use client';
import { useEffect, useState } from 'react';
import Icon from '../Icon';
import { useWs } from '../ws';
import AiErrorNote from './AiErrorNote';
import { api } from '@/lib/client/api';
import type { Doc } from '@/lib/client/store';
import { useBrand, briefFor } from './useBrand';

type Variant = { title: string; url: string; body: string; angle: string };
type Set = { variants: Variant[]; bestTime: string; firstCommentTips: string[] };
/** Drafts are saved locally: a partial or older saved set must not crash the tab. */
export function normHn(raw: unknown): Set {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const str = (x: unknown) => typeof x === 'string' ? x : '';
  return {
    variants: Array.isArray(o.variants)
      ? o.variants.filter(v => v && typeof v === 'object').map(v => { const x = v as Record<string, unknown>; return { title: str(x.title), url: str(x.url), body: str(x.body), angle: str(x.angle) }; }).filter(v => v.title || v.body)
      : [],
    bestTime: str(o.bestTime),
    firstCommentTips: Array.isArray(o.firstCommentTips) ? o.firstCommentTips.filter(t => typeof t === 'string') : [],
  };
}
export default function HackerNews() {
  const { store, toast, status } = useWs(); const { brand } = useBrand();
  const [notes, setNotes] = useState(''); const [list, setList] = useState<Doc<Set>[]>([]); const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null);
  useEffect(() => { store.list<Set>('hn').then(l => setList(l.map(d => ({ ...d, data: normHn(d.data) })))).catch(() => {}); }, [store]);
  async function gen() { setBusy(true); setError(null); try { const r = await api<{ result: unknown }>('/api/growth/hn', { brief: briefFor(brand, 'hn'), url: brand?.url, notes }); const data = normHn(r.result); const d = await store.save<Set>('hn', { title: data.variants[0]?.title ?? 'Show HN', data }); setList(l => [d, ...l]); } catch (e) { setError(e); } finally { setBusy(false); } }
  const cur = list[0]?.data;
  return <div className="growth">
    <section className="panel"><h2 className="h2">Show HN drafts</h2>
      <p className="small muted">Three plain, technical drafts. Hacker News has no posting API and dislikes automation, so you submit it yourself at news.ycombinator.com/submit.</p>
      {!status.ai.ok && <p className="small muted">Drafting needs an AI key. The HN tab will still show drafts generated earlier; other marketing tabs work without AI.</p>}
      <label className="label">Technical notes (stack, what is hard, what is rough)<textarea rows={5} value={notes} onChange={e => setNotes(e.target.value)} /></label>
      <button className="btn primary wide" disabled={busy || notes.trim().length < 20} onClick={gen}>{busy ? <><span className="spin" />Drafting…</> : cur ? 'Draft 3 new variations' : 'Draft 3 variations'}</button>
      {notes.trim().length < 20 && <p className="small muted">Add at least a couple of sentences of technical notes. Without them the drafts turn into generic templates instead of your build.</p>}
      <AiErrorNote error={error} onClose={() => setError(null)} /></section>
    <section className="docs">{!cur ? <div className="blank"><h3>Launch where builders read</h3><p>Honest first-person posts that invite feedback. Draft them here, then submit from your own HN account.</p></div> : <>
      {!cur.variants.length && <div className="blank"><h3>No drafts in this set</h3><p>The API answered but returned no usable drafts. Add technical notes (what you built, the stack, what is rough) and try again.</p><button className="btn sm" disabled={busy} onClick={gen}>Try again</button></div>}
      {cur.variants.map((v, i) => <article key={i} className="card spaced">{v.angle && <span className="chip">{v.angle}</span>}<h3>{v.title || 'Untitled draft'}</h3><p className="pre">{v.body || 'No body was returned for this draft.'}</p>
        <div className="row"><button className="btn sm" onClick={() => { navigator.clipboard.writeText(`${v.title}\n${v.url}\n\n${v.body}`).then(() => toast('Copied'), () => toast('Could not copy', 'err')); }}><Icon name="copy" />Copy</button><a className="btn ghost sm" href={`https://news.ycombinator.com/submitlink?u=${encodeURIComponent(v.url || brand?.url || '')}&t=${encodeURIComponent(v.title)}`} target="_blank" rel="noreferrer">Open HN submit</a></div></article>)}
      {cur.bestTime && <p className="small muted">Timing: {cur.bestTime}</p>}
      {!!cur.firstCommentTips.length && <ul className="ticks small">{cur.firstCommentTips.map((t, i) => <li key={`${t}${i}`}>{t}</li>)}</ul>}
      {!cur.firstCommentTips.length && <p className="small muted">No first-comment tips were returned. Prepare one honest answer to “how is this different?” before submitting.</p>}</>}</section>
  </div>;
}
