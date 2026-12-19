'use client';
import { useCallback, useEffect, useState } from 'react';
import { useWs, ErrorNote, Pill } from '../ws';
import { api } from '@/lib/client/api';

type Row = { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number };
export type Report = { range?: { start: string; end: string }; search?: { totals?: Row | null; previous?: Row | null; queries?: Row[]; pages?: Row[]; daily?: Row[] }; searchError?: string;
  analytics?: { metrics?: string[]; current?: number[]; previous?: number[]; daily?: [string, number][]; pages?: [string, number, number][]; channels?: [string, number][] }; analyticsError?: string };
type Conn = { configured: boolean; connected: boolean; sites?: string[]; properties?: { id: string; name: string }[]; sitesError?: string | null; propertiesError?: string | null };
const delta = (a?: number, b?: number) => a == null || !b ? null : Math.round(((a - b) / b) * 100);
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : 0;
const rows = (x: unknown): Row[] => (Array.isArray(x) ? x : []).map(r => { const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
  return { keys: Array.isArray(o.keys) ? o.keys.map(String) : undefined, clicks: num(o.clicks), impressions: num(o.impressions), ctr: num(o.ctr), position: num(o.position) }; });
function Stat({ label, v, prev, fmt = (x: number) => x.toLocaleString(), invert }: { label: string; v?: number; prev?: number; fmt?: (x: number) => string; invert?: boolean }) {
  const d = delta(v, prev); const good = d == null ? null : invert ? d < 0 : d > 0;
  return <div className="stat"><span className="small muted">{label}</span><b>{v == null ? '–' : fmt(v)}</b>{d != null && <span className={`small ${good ? 'ok-text' : 'err-text'}`}>{d > 0 ? '+' : ''}{d}% vs prior 28d</span>}</div>;
}
function Spark({ values }: { values: number[] }) { if (values.length < 2) return null; const m = Math.max(...values, 1);
  return <svg className="spark" viewBox={`0 0 ${values.length - 1} 40`} preserveAspectRatio="none"><polyline fill="none" stroke="var(--acc)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" points={values.map((v, i) => `${i},${40 - (v / m) * 38}`).join(' ')} /></svg>; }

export default function Analytics() {
  const { status, toast } = useWs(); const [conn, setConn] = useState<Conn | null>(null); const [site, setSite] = useState(''); const [prop, setProp] = useState('');
  const [rep, setRep] = useState<Report | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null);
  const [connErr, setConnErr] = useState<unknown>(null); const [connBusy, setConnBusy] = useState(false);
  const loadConn = useCallback(async () => {
    setConnBusy(true); setConnErr(null);
    try {
      const c = await api<Conn>('/api/google/report');
      setConn(c); setSite(c.sites?.[0] ?? ''); setProp(c.properties?.[0]?.id ?? '');
    } catch (e) { setConnErr(e); } finally { setConnBusy(false); }
  }, []);
  useEffect(() => { loadConn(); }, [loadConn]);
  async function load() { setBusy(true); setError(null); try { const r = await api<Report>('/api/google/report', { site, property: prop }); setRep(r); try { localStorage.setItem('kx_last_google_report', JSON.stringify(r)); } catch { /* private mode / quota: report still shows */ } } catch (e) { setError(e); } finally { setBusy(false); } }
  async function disconnect() { try { const r = await fetch('/api/google/disconnect', { method: 'POST' }); if (!r.ok) throw new Error(`Request failed (${r.status}).`); setConn(c => c && { ...c, connected: false }); setRep(null); toast('Google disconnected'); } catch { toast('Could not disconnect Google. Check your connection and try again.'); } }
  const s = rep?.search, a = rep?.analytics;
  const searches = rows(s?.queries); const days = rows(s?.daily);
  const metrics = Array.isArray(a?.metrics) ? a.metrics : []; const cur = Array.isArray(a?.current) ? a.current : []; const prev = Array.isArray(a?.previous) ? a.previous : [];
  const adaily = Array.isArray(a?.daily) ? a.daily.filter(d => Array.isArray(d)) : []; const apages = Array.isArray(a?.pages) ? a.pages.filter(p => Array.isArray(p)) : []; const achannels = Array.isArray(a?.channels) ? a.channels.filter(c => Array.isArray(c)) : [];
  const degraded = !!rep && (!!rep.searchError || !!rep.analyticsError);
  const range = rep?.range;
  return <div className="growth">
    <section className="panel">
      <div className="row between"><h2 className="h2">Search Console + GA4</h2><Pill ok={!!conn?.connected}>{conn?.connected ? 'Connected' : status.google.ok ? 'Not connected' : 'Not configured'}</Pill></div>
      <p className="small muted">Read-only access (<code>webmasters.readonly</code>, <code>analytics.readonly</code>). The refresh token is kept in an encrypted, http-only cookie on this browser.</p>
      {!status.google.ok ? <div className="note setup"><div><strong>Google Search Console and GA4 are not connected</strong><p>Clicks, impressions and sessions come from Google. Add the Google OAuth keys once in Integrations, then connect here and this tab fills with your last 28 days against the 28 before.</p><a className="btn primary sm" href="/app?view=integrations">Open Integrations</a></div></div>
        : connErr ? <div className="note"><div><strong>Could not check your Google connection</strong><p>{connErr instanceof Error ? connErr.message : 'The server did not answer.'}</p></div><button className="btn sm" onClick={loadConn} disabled={connBusy}>{connBusy ? 'Retrying…' : 'Try again'}</button></div>
        : !conn ? <p className="small muted">{connBusy ? 'Checking your Google connection…' : 'No connection loaded yet.'}</p>
        : !conn.connected ? <><p className="small muted">Connect Google to pull real Search Console and GA4 numbers. Nothing is written to your Google account.</p><a className="btn primary wide" href="/api/google/connect">Connect Google</a></> : <>
          <label className="label">Search Console property<select className="input" value={site} onChange={e => setSite(e.target.value)}><option value="">None</option>{(conn.sites ?? []).map(x => <option key={x}>{x}</option>)}</select></label>
          {conn.sitesError && <p className="small err-text">{conn.sitesError}</p>}
          <label className="label">GA4 property<select className="input" value={prop} onChange={e => setProp(e.target.value)}><option value="">None</option>{(conn.properties ?? []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          {conn.propertiesError && <p className="small err-text">{conn.propertiesError}</p>}
          <button className="btn primary wide" disabled={busy || (!site && !prop)} onClick={load}>{busy ? <><span className="spin" />Loading…</> : 'Load 28-day report'}</button>
          <button className="btn ghost sm" onClick={disconnect}>Disconnect</button>
          {!site && !prop && <p className="small muted">Pick at least one property above. Sites and properties appear once the Google account has Search Console or GA4 access.</p>}</>}
      {!!error && !busy && <button className="btn ghost sm" onClick={load} disabled={!site && !prop}>Try loading again</button>}
      <ErrorNote error={error} onClose={() => setError(null)} />
    </section>
    <section className="docs">
      {!rep ? <div className="blank"><h3>Real traffic, next to your content work</h3><p>Clicks, impressions, CTR and position from Search Console; sessions, users, conversions and channels from GA4. Last 28 days against the 28 before. The weekly report uses the latest load.</p></div> : <>
        {range && <p className="small muted">{range.start || '?'} → {range.end || '?'}</p>}
        {degraded && <div className="note"><div><strong>Partly loaded</strong><p>{[rep.searchError ? 'Search Console could not be read' : '', rep.analyticsError ? 'GA4 could not be read' : ''].filter(Boolean).join(' and ')}. Whatever loaded is shown below and is still usable in the weekly report. Reconnect Google if this persists.</p></div>{status.google.ok && <a className="btn ghost sm" href="/api/google/connect">Reconnect Google</a>}</div>}
        {s && <><h3>Search</h3><div className="stats"><Stat label="Clicks" v={s.totals?.clicks} prev={s.previous?.clicks} /><Stat label="Impressions" v={s.totals?.impressions} prev={s.previous?.impressions} /><Stat label="CTR" v={s.totals?.ctr} prev={s.previous?.ctr} fmt={x => `${(x * 100).toFixed(1)}%`} /><Stat label="Avg position" v={s.totals?.position} prev={s.previous?.position} fmt={x => x.toFixed(1)} invert /></div>
          <Spark values={days.map(d => d.clicks)} />
          {!!searches.length && <div className="table spaced">{searches.slice(0, 12).map((q, i) => <div key={`${q.keys?.[0] ?? 'q'}${i}`} className="tr"><span>{q.keys?.[0] || '(query not returned)'}</span><span className="chip">{q.clicks} clicks</span><span className="small muted">{q.impressions} impr · pos {q.position.toFixed(1)}</span></div>)}</div>}
          {!searches.length && <p className="small muted">No query rows in this range yet. New properties often need a few days of data.</p>}</>}
        {a && <><h3 className="spaced">Analytics</h3>{!!metrics.length && <div className="stats">{metrics.map((m, i) => <Stat key={m} label={m} v={cur[i]} prev={prev[i]} fmt={m === 'engagementRate' ? x => `${(x * 100).toFixed(0)}%` : undefined} />)}</div>}
          <Spark values={adaily.map(d => num(d[1]))} />
          <div className="two spaced"><div className="table">{apages.map((p, i) => <div key={`${p[0]}${i}`} className="tr"><span className="trunc">{p[0]}</span><span className="small muted">{p[1]} views</span></div>)}</div>
            <div className="table">{achannels.map((c, i) => <div key={`${c[0]}${i}`} className="tr"><span>{c[0]}</span><span className="small muted">{c[1]} sessions</span></div>)}</div></div>
          {!metrics.length && <p className="small muted">GA4 returned no metrics for this property and range.</p>}</>}
        {!s && !a && !degraded && <p className="small muted">No data came back for this selection. Try a different property, or reconnect Google.</p>}
      </>}
    </section>
  </div>;
}
