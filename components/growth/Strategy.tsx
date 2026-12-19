'use client';
import { useEffect, useMemo, useState } from 'react';
import Icon from '../Icon';
import { useWs, Acts } from '../ws';
import AiErrorNote from './AiErrorNote';
import { fixPagePrompt, routeTask, createPlan, planTotal, planDone, weekProgress, planProblems, taskKey } from './actions';
import { briefFor, docsGaps, safeDocs, useBrand, type Brand, type PlanWeek } from './useBrand';
import { api, download } from '@/lib/client/api';
import type { Check } from './types';

type AuditRes = { url: string; score: number; checks: Check[]; page: { title: string; description: string; h1: string[]; text: string; wordCount: number } };
const ORDER = ['fail', 'warn', 'pass'];

function toMarkdown(b: Brand, d: NonNullable<ReturnType<typeof safeDocs>>) {
  const done = b.done ?? []; const p = d.plan;
  return `# ${d.product.name || b.url}: strategy brief
Source: ${b.url}
${b.docsAt ? `Written: ${new Date(b.docsAt).toLocaleString()}` : ''}

## Product
${d.product.oneLiner}

${d.product.whatItDoes}

Category: ${d.product.category || '—'}
Features:
${d.product.features.map(f => `- ${f}`).join('\n')}
Pricing seen: ${d.product.pricingSeen || '—'}

## Positioning
${d.positioning.statement}

### Ideal customers
${d.positioning.icp.map(i => `- **${i.segment}**: ${i.pain}${i.trigger ? ` (trigger: ${i.trigger})` : ''}`).join('\n')}

### Messaging pillars
${d.positioning.messagingPillars.map(x => `- **${x.pillar}**: ${x.proof}`).join('\n')}

### Objections
${d.positioning.objections.map(o => `- *${o.objection}*: ${o.answer}`).join('\n')}

## Competitors
${d.competitors.map(c => `- **${c.name}**: ${c.angle}${c.howWeDiffer ? ` — we differ: ${c.howWeDiffer}` : ''}`).join('\n')}

## Brand voice
Traits: ${d.voice.traits.join(', ')}

Do:
${d.voice.do.map(x => `- ${x}`).join('\n')}

Don't:
${d.voice.dont.map(x => `- ${x}`).join('\n')}

> ${d.voice.sampleLine}

## Keywords
| Keyword | Intent | Why |
|---|---|---|
${d.keywords.map(k => `| ${k.keyword} | ${k.intent} | ${k.why.replace(/\|/g, '/')} |`).join('\n')}

## 30-day plan (${planDone(p, done)}/${planTotal(p)} done)
${p.map(w => `### Week ${w.week}${w.focus ? `: ${w.focus}` : ''} (${(w.actions ?? []).filter((_, i) => done.includes(taskKey(w.week, i))).length}/${(w.actions ?? []).length})\n${(w.actions ?? []).map((a, i) => `- [${done.includes(taskKey(w.week, i)) ? 'x' : ' '}] (${a.channel || '—'}, ${a.effort}) ${a.task}`).join('\n')}`).join('\n\n')}
`;
}

function csvCell(v: string) { return `"${String(v ?? '').replace(/"/g, '""')}"`; }
function toCsv(b: Brand, plan: PlanWeek[]) {
  const done = b.done ?? []; const rows: string[] = ['week,focus,day_task,channel,effort,task,done'];
  for (const w of plan) for (const [i, a] of (w.actions ?? []).entries())
    rows.push([w.week, w.focus, i + 1, a.channel, a.effort, a.task, done.includes(taskKey(w.week, i)) ? 'yes' : 'no'].map(x => csvCell(String(x))).join(','));
  return rows.join('\r\n');
}

export default function Strategy() {
  const { toast, status, act } = useWs(); const { brand, save, loading } = useBrand();
  const [url, setUrl] = useState(''); const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(''); const [error, setError] = useState<unknown>(null); const [last, setLast] = useState<'audit' | 'brief' | 'plan' | null>(null);
  useEffect(() => { if (brand) { setUrl(brand.url); setNotes(brand.notes); } }, [brand]);
  const d = useMemo(() => safeDocs(brand?.docs), [brand?.docs]);
  const a = brand?.audit;
  const done = useMemo(() => brand?.done ?? [], [brand?.done]);
  const plan = useMemo(() => d?.plan ?? [], [d]);
  const total = planTotal(plan); const finished = planDone(plan, done);
  const gaps = useMemo(() => docsGaps(d), [d]);
  const problems = useMemo(() => planProblems(plan), [plan]);

  async function audit() {
    setBusy('audit'); setError(null); setLast('audit');
    try { const r = await api<AuditRes>('/api/growth/audit', { url }); await save({ ...(brand ?? {}), url: r.url, notes, audit: { score: r.score, checks: r.checks, page: r.page, at: new Date().toISOString() } }, r.page.title || r.url); toast(`Audit complete · score ${r.score}`); }
    catch (e) { setError(e); } finally { setBusy(''); }
  }
  async function write() {
    if (!brand?.audit) return; setBusy('brief'); setError(null); setLast('brief');
    try {
      const r = await api<{ result: Brand['docs'] }>('/api/growth/brief', { url: brand.url, title: brand.audit.page.title, description: brand.audit.page.description, pageText: brand.audit.page.text, notes });
      await save({ ...brand, notes, docs: r.result, done: [], docsAt: new Date().toISOString() });
      toast('Strategy brief written · 30-day plan ready');
    } catch (e) { setError(e); } finally { setBusy(''); }
  }
  async function regenPlan() {
    if (!brand || !brand.docs) return; setBusy('plan'); setError(null); setLast('plan');
    try {
      const next = await createPlan(brand, notes);
      await save({ ...brand, notes, docs: { ...brand.docs, plan: next }, done: [], docsAt: brand.docsAt ?? new Date().toISOString() });
      toast(`30-day plan regenerated · ${planTotal(next)} tasks`);
    } catch (e) { setError(e); } finally { setBusy(''); }
  }
  const toggle = (key: string) => brand && save({ ...brand, done: done.includes(key) ? done.filter(k => k !== key) : [...done, key] });
  const fails = a?.checks.filter(c => c.status !== 'pass') ?? [];
  const byWeek = useMemo(() => new Map(weekProgress(plan, done).map(w => [w.week, w])), [plan, done]);

  return <div className="growth">
    <section className="panel">
      <div className="row between"><h2 className="h2">Website</h2>{a && <span className="small muted">Last audit {new Date(a.at).toLocaleString()}</span>}</div>
      <div className="url-row"><input className="input" placeholder="yourproduct.com" value={url} onChange={e => setUrl(e.target.value)} onKeyDown={e => e.key === 'Enter' && url && audit()} />
        <button className="btn primary" disabled={!url || !!busy} onClick={audit}>{busy === 'audit' ? <><span className="spin" />Reading site…</> : a ? 'Re-audit' : 'Analyze site'}</button></div>
      <label className="label">Notes for the strategist (optional)<textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Who it's for, pricing, what makes it different, what you've tried…" /></label>
      <AiErrorNote error={error} onClose={() => setError(null)} onRetry={last === 'plan' ? regenPlan : last === 'brief' ? write : last === 'audit' ? audit : undefined} busy={!!busy} retryLabel="Try again" />
      {loading ? null : !a ? <p className="small muted">The audit fetches your page plus robots.txt, sitemap.xml and llms.txt, then scores search and AI-assistant readiness. It needs no API key.</p> : <>
        <div className="audit-head"><div className={`score s${a.score >= 80 ? 'hi' : a.score >= 55 ? 'mid' : 'lo'}`}><b>{a.score}</b><span>/100</span></div>
          <div><h3>{a.page.title || brand?.url}</h3><p className="small muted">{a.page.description || 'No meta description'} · {a.page.wordCount} words · {fails.length} issues</p></div></div>
        <ul className="checks">{[...a.checks].sort((x, y) => ORDER.indexOf(x.status) - ORDER.indexOf(y.status)).map(c => <li key={c.id} className={c.status}><i />{c.label}<span className="small muted">{c.detail}</span></li>)}</ul>
        {fails.length > 0 && <div className="nextbar"><span>Fix it</span><Acts items={[
          ['Fix these in Build Studio', () => act({ kind: 'build', title: `${a.page.title || 'Homepage'} (fixed)`.slice(0, 60), prompt: fixPagePrompt({ url: brand!.url, title: a.page.title, description: a.page.description, h1: a.page.h1, text: a.page.text, issues: fails.map(c => ({ severity: c.status, message: `${c.label}: ${c.detail}` })), brief: briefFor(brand) }), from: 'Site audit' })],
          ['Open SEO fix PR', () => act({ kind: 'tab', tab: 'crawl', from: 'Site audit' })]]} /></div>}
        <button className="btn primary wide" disabled={!!busy} onClick={write}>{busy === 'brief' ? <><span className="spin" />Writing strategy brief…</> : d ? 'Rewrite strategy brief' : 'Write strategy brief + 30-day plan'}</button>
        {!status.ai.ok && <p className="small muted">The AI brief (product, positioning, competitors, voice, keywords, 30-day plan) needs a provider key. Add one in Integrations to turn it on.</p>}
      </>}
    </section>

    <section className="docs">
      {!d ? <div className="blank"><h3>One brief, every channel</h3><p>Analyze your site, then write the brief. Posts, articles, community replies and AI-visibility checks all read from it, so the messaging stays consistent.</p>
        {a && <button className="btn primary" disabled={!!busy} onClick={write}>{busy === 'brief' ? 'Writing strategy brief…' : 'Write the strategy brief + 30-day plan'}</button>}</div> : <>
        <div className="row between"><div><span className="kicker">Strategy brief{d?.plan.length ? ` · ${total} tasks in 30 days` : ''}</span><h2 className="display doc-title">{d.product.name || brand?.url}</h2><p className="muted">{d.product.oneLiner}</p></div>
          <div className="row">
            <button className="btn sm" disabled={!a || !!busy} onClick={write} title="Regenerate every section from your site">{busy === 'brief' ? 'Rewriting…' : 'Regenerate brief'}</button>
            <button className="btn sm" disabled={!a || !!busy} onClick={regenPlan} title="Regenerate only the 30-day plan, keeping the rest of the brief">{busy === 'plan' ? 'Regenerating plan…' : 'Regenerate plan'}</button>
            <button className="btn sm" onClick={() => brand && download(`${(d.product.name || 'strategy').toLowerCase().replace(/\W+/g, '-')}-brief.md`, toMarkdown(brand, d), 'text/markdown')}><Icon name="download" />Export .md</button>
            <button className="btn sm" disabled={!plan.length} onClick={() => brand && download(`${(d.product.name || 'strategy').toLowerCase().replace(/\W+/g, '-')}-30-day-plan.csv`, toCsv(brand, plan), 'text/csv')}><Icon name="download" />Export plan .csv</button>
          </div></div>
        {gaps.length > 0 && <div className="note setup" role="status"><div><strong>This brief is not complete yet</strong><p>Missing or thin: {gaps.join(' · ')}. Regenerate the brief or just the plan to fill it in.</p></div>
          <div className="row">{a && <button className="btn sm" disabled={!!busy} onClick={write}>Regenerate brief</button>}{brand?.docs && <button className="btn sm" disabled={!!busy} onClick={regenPlan}>Regenerate plan</button>}</div></div>}
        <div className="chips" style={{ marginTop: 10 }}>
          <span className="chip">{d.positioning.icp.length} ICP{d.positioning.icp.length === 1 ? '' : 's'}</span>
          <span className="chip">{d.competitors.length} competitors</span>
          <span className="chip">{d.keywords.length} keywords</span>
          <span className="chip">{total} tasks · {finished} done</span>
        </div>
        <div className="doc-grid">
          <article className="card doc-card"><span className="label">Positioning</span>{d.positioning.statement ? <p className="lead">{d.positioning.statement}</p> : <p className="small muted">Not written yet — regenerate the brief.</p>}
            {d.positioning.icp.map(i => <p key={i.segment} className="small"><b>{i.segment}.</b> {i.pain} {i.trigger && <span className="muted">Trigger: {i.trigger}</span>}</p>)}</article>
          <article className="card doc-card"><span className="label">Messaging pillars</span>{d.positioning.messagingPillars.length ? d.positioning.messagingPillars.map(x => <p key={x.pillar} className="small"><b>{x.pillar}.</b> {x.proof}</p>) : <p className="small muted">None yet.</p>}
            <span className="label">Objections</span>{d.positioning.objections.length ? d.positioning.objections.map(o => <p key={o.objection} className="small"><em>“{o.objection}”</em> {o.answer}</p>) : <p className="small muted">None yet.</p>}</article>
          <article className="card doc-card"><span className="label">Competitors</span>{d.competitors.length ? d.competitors.map(c => <div key={c.name}><p className="small"><b>{c.name}</b>{c.angle ? ` · ${c.angle}` : ''}{c.howWeDiffer && <><br /><span className="muted">{c.howWeDiffer}</span></>}</p><Acts items={[['Track & beat', () => act({ kind: 'tab', tab: 'competitors', from: 'Strategy brief' })]]} /></div>) : <p className="small muted">None yet.</p>}</article>
          <article className="card doc-card"><span className="label">Voice</span>{d.voice.traits.length ? <div className="chips">{d.voice.traits.map(t => <span key={t} className="chip">{t}</span>)}</div> : <p className="small muted">Not written yet.</p>}
            {d.voice.do.length > 0 && <p className="small"><b>Do:</b> {d.voice.do.join(' · ')}</p>}
            {d.voice.dont.length > 0 && <p className="small"><b>Don&apos;t:</b> {d.voice.dont.join(' · ')}</p>}
            {d.voice.sampleLine && <p className="quote small">{d.voice.sampleLine}</p>}</article>
          <article className="card doc-card wide-card"><span className="label">Keyword opportunities</span>{d.keywords.length ? <div className="kw">{d.keywords.map(k => <div key={k.keyword}><b>{k.keyword}</b><span className="chip">{k.intent}</span><span className="small muted">{k.why}</span><Acts items={[['Write article', () => act({ kind: 'article', topic: k.keyword, from: 'Keyword opportunities' })]]} /></div>)}</div> : <p className="small muted">No keywords yet — regenerate the brief.</p>}</article>
          <article className="card doc-card wide-card">
            <div className="row between"><span className="label">30-day plan</span><span className="small muted">{finished}/{total} done · {plan.length}/4 weeks</span></div>
            {problems.length > 0 && <div className="note setup"><div><strong>Plan incomplete</strong><p>{problems.join(' · ')}. Regenerate the plan to fill the missing weeks.</p></div><button className="btn sm" disabled={!!busy} onClick={regenPlan}>{busy === 'plan' ? 'Regenerating…' : 'Regenerate plan'}</button></div>}
            {total > 0 && <div className="meter" style={{ marginTop: 8 }}><i style={{ width: `${Math.round((finished / total) * 100)}%` }} /></div>}
            {plan.length === 0 ? <div className="blank" style={{ padding: '28px 16px' }}><h3 style={{ fontSize: 20 }}>No 30-day plan yet</h3><p>The brief was saved without a plan. Regenerate just the plan — the rest of the brief is kept.</p><button className="btn primary" disabled={!!busy} onClick={regenPlan}>{busy === 'plan' ? 'Writing plan…' : 'Regenerate the 30-day plan'}</button></div>
              : <div className="weeks">{[1, 2, 3, 4].map(n => { const w = plan.find(x => x.week === n); const prog = byWeek.get(n);
                if (!w) return <div key={n} className="week-missing"><b>Week {n}</b><p className="small muted">Not generated yet.</p></div>;
                return <div key={n}><div className="row between"><b>Week {n}{w.focus ? `: ${w.focus}` : ''}</b>{prog && <span className="small muted">{prog.done}/{prog.total}</span>}</div>
                  {prog && prog.total > 0 && <div className="meter" style={{ margin: '4px 0 6px' }}><i style={{ width: `${Math.round((prog.done / prog.total) * 100)}%` }} /></div>}
                  {(w.actions ?? []).map((x, i) => { const key = taskKey(w.week, i); const isDone = done.includes(key);
                    return <label key={key} className={`task ${isDone ? 'done' : ''}`}><input type="checkbox" checked={isDone} onChange={() => toggle(key)} /><span><span className="chip">{x.channel || 'General'}</span> {x.task} <span className="muted">· {x.effort}</span> <button className="btn act sm" onClick={e => { e.preventDefault(); act(routeTask(x.channel, x.task, `30-day plan, week ${w.week}`)); }}>Do it →</button></span></label>; })}
                </div>; })}
              </div>}
          </article>
        </div></>}
    </section>
  </div>;
}
