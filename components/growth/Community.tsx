'use client';
import { useEffect, useState } from 'react';
import Icon from '../Icon';
import { useWs, Pill } from '../ws';
import AiErrorNote from './AiErrorNote';
import { api } from '@/lib/client/api';
import { cachedSettings } from '@/lib/client/settings';
import { useBrand, briefFor } from './useBrand';

type Thread = { id: string; source: 'reddit' | 'hackernews'; community: string; title: string; text: string; url: string; score: number; comments: number; createdAt: string; intent: boolean };
type Draft = { fit: string; why: string; reply: string };
const ago = (s: string) => {
  const t = new Date(s).getTime();
  if (!Number.isFinite(t)) return 'recently';
  const h = (Date.now() - t) / 36e5;
  if (h < 0) return 'scheduled';
  return h < 24 ? `${Math.max(1, Math.round(h))}h ago` : `${Math.round(h / 24)}d ago`;
};
const str = (x: unknown) => typeof x === 'string' ? x : '';
const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x) ? x : 0;
/** Search results are external data: treat every field as optional and coerce types. */
function normThreads(raw: unknown): Thread[] {
  return (Array.isArray(raw) ? raw : []).filter(t => t && typeof t === 'object').map(t => { const o = t as Record<string, unknown>;
    return { id: str(o.id) || str(o.url) || Math.random().toString(36).slice(2), source: o.source === 'hackernews' ? 'hackernews' : 'reddit', community: str(o.community), title: str(o.title) || '(untitled thread)', text: str(o.text), url: str(o.url), score: num(o.score), comments: num(o.comments), createdAt: str(o.createdAt), intent: !!o.intent };
  });
}
function normSources(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, str(v) || 'unavailable']));
}
const normDraft = (raw: unknown): Draft => { const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>; return { fit: str(o.fit), why: str(o.why), reply: str(o.reply) }; };

export default function Community() {
  const { toast, store } = useWs(); const { brand } = useBrand();
  const [query, setQuery] = useState(''); const [days, setDays] = useState(30);
  const [threads, setThreads] = useState<Thread[] | null>(null); const [sources, setSources] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(''); const [error, setError] = useState<unknown>(null); const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [onlyIntent, setOnlyIntent] = useState(false);
  const [saved, setSaved] = useState<{ id: string; thread: Thread; draft: Draft }[]>([]);
  useEffect(() => { if (brand?.docs && !query) setQuery((brand.docs.keywords ?? [])[0]?.keyword || brand.docs.product?.category || ''); }, [brand, query]);
  // Saved replies live in the store; without this they vanished on reload even though they were persisted.
  useEffect(() => { store.list<{ thread: Thread; draft: Draft }>('threads').then(l => {
    const ok = l.map(d => ({ id: d.id, thread: normThreads([d.data.thread])[0], draft: normDraft(d.data.draft) })).filter(x => x.thread && x.draft.reply);
    setSaved(ok);
  }).catch(() => {}); }, [store]);
  const copySaved = (reply: string) => navigator.clipboard.writeText(reply).then(() => toast('Reply copied'), () => toast('Could not copy', 'err'));

  async function search() { setBusy('search'); setError(null); try { const r = await api<{ threads: unknown; sources: unknown }>('/api/growth/community', { query, days, subreddits: cachedSettings().agents?.reddit?.subreddits ?? [] }); setThreads(normThreads(r.threads)); setSources(normSources(r.sources)); } catch (e) { setError(e); } finally { setBusy(''); } }
  async function draft(t: Thread) {
    setBusy(t.id); setError(null);
    try { const r = await api<{ result: unknown }>('/api/growth/reply', { ...t, brief: briefFor(brand, 'reddit') }); const d = normDraft(r.result); setDrafts(x => ({ ...x, [t.id]: d })); try { await store.save('threads', { title: t.title, data: { thread: t, draft: d } }); } catch { /* saving history is best-effort */ } }
    catch (e) { setError(e); } finally { setBusy(''); }
  }
  const shown = (threads ?? []).filter(t => !onlyIntent || t.intent);
  return <div className="growth one">
    <section className="panel">
      <div className="url-row"><input className="input" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => e.key === 'Enter' && query && search()} placeholder='e.g. "bookkeeping for freelancers"' />
        <select className="input narrow" value={days} onChange={e => setDays(Number(e.target.value))}>{[7, 30, 90, 365].map(d => <option key={d} value={d}>Last {d} days</option>)}</select>
        <button className="btn primary" disabled={!query || !!busy} onClick={search}>{busy === 'search' ? <><span className="spin" />Listening…</> : 'Find conversations'}</button></div>
      <div className="row between"><div className="row">{Object.entries(sources).map(([k, v]) => <Pill key={k} ok={v.startsWith('ok')}>{k === 'hackernews' ? 'Hacker News' : 'Reddit'}: {v.startsWith('ok') ? v : 'unavailable'}</Pill>)}</div>
        {threads && <label className="small row"><input type="checkbox" checked={onlyIntent} onChange={e => setOnlyIntent(e.target.checked)} />Only buying-intent threads</label>}</div>
      {Object.entries(sources).filter(([, v]) => !v.startsWith('ok')).map(([k, v]) => <p key={k} className="small muted">One source is unavailable, so results may be incomplete. {v}</p>)}
      {!!error && !busy && <button className="btn ghost sm" onClick={search} disabled={!query}>Try the search again</button>}
      <AiErrorNote error={error} onClose={() => setError(null)} onRetry={search} busy={busy === 'search'} retryLabel="Try the search again" />
      <p className="small muted">Searches public Hacker News and Reddit. Replies are drafts. Nothing is ever posted for you; open the thread and reply as yourself.{!brand?.docs && ' Write a strategy brief first for on-brand drafts.'}</p>
    </section>
    {threads && !shown.length && <div className="blank"><h3>No matching threads</h3><p>{threads.length ? 'None of the results had buying intent. Untick the filter to see all of them.' : 'Nothing came back for this query. Try broader words, a competitor name, or a longer time window.'}</p></div>}
    {!!saved.length && <section className="docs"><h2 className="h2">Saved replies</h2><p className="small muted">Drafts you saved earlier. They survive a reload and nothing was posted.</p>
      {saved.slice(0, 10).map(s => <article key={s.id} className="card"><div className="row between"><span className="chip">{s.thread.community || s.thread.source}</span><button className="btn ghost sm" onClick={() => copySaved(s.draft.reply)}>Copy</button></div><h3>{s.thread.title}</h3>{s.thread.url && <a className="small link" href={s.thread.url} target="_blank" rel="noreferrer">Open the thread</a>}<p className="pre">{s.draft.reply}</p></article>)}
    </section>}
    <div className="threads">{shown.map(t => <article key={t.id} className="card thread">
      <div className="row between"><div className="row"><span className="chip">{t.community || t.source}</span>{t.intent && <span className="chip hot">buying intent</span>}<span className="small muted">{ago(t.createdAt)} · {t.score} pts · {t.comments} comments</span></div>
        {t.url ? <a className="btn ghost sm" href={t.url} target="_blank" rel="noreferrer">Open<Icon name="arrow" size={13} /></a> : <span className="small muted">No link returned</span>}</div>
      <h3>{t.title}</h3>{t.text && <p className="small muted clamp3">{t.text}</p>}
      {drafts[t.id] ? <div className="draft"><div className="row between"><span className="small"><b>Fit: {drafts[t.id].fit || 'n/a'}</b>{drafts[t.id].why ? ` · ${drafts[t.id].why}` : ''}</span>
        <button className="btn sm" onClick={() => { const reply = drafts[t.id].reply; if (!reply) return toast('The draft was empty; try drafting again', 'err'); navigator.clipboard.writeText(reply).then(() => toast('Reply copied'), () => toast('Could not copy', 'err')); }}><Icon name="copy" />Copy</button></div><p className="pre">{drafts[t.id].reply || 'No reply text was returned. Try drafting again.'}</p></div>
        : <button className="btn sm" disabled={!!busy} onClick={() => draft(t)}>{busy === t.id ? <><span className="spin" />Drafting…</> : 'Draft a helpful reply'}</button>}
    </article>)}</div>
  </div>;
}
