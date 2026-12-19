'use client';
import { useEffect, useState } from 'react';
import Icon from '../Icon';
import { useWs, Acts } from '../ws';
import AiErrorNote from './AiErrorNote';
import { api } from '@/lib/client/api';
import { useBrand, briefFor } from './useBrand';

type Metrics = { words: number; sentences: number; avgSentence: number; longSentences: number; readingEase: number; exclamations: number; passiveHints: number; cliches: string[]; emoji: number };
type VoiceAi = { score: number; verdict: string; issues: { quote: string; problem: string; fix: string }[]; rewrite: string };
type Variant = { headline: string; subhead: string; angle: string; hypothesis: string };
type VoiceResult = { metrics: Metrics; ai: VoiceAi | null; aiError: string | null };
const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x) ? x : 0;
const s = (x: unknown) => typeof x === 'string' ? x : '';
const HOME_COPY = { words: 0, sentences: 0, avgSentence: 0, longSentences: 0, readingEase: 0, exclamations: 0, passiveHints: 0, cliches: [], emoji: 0 } as Metrics;
/** Metrics and AI sections arrive from one request and can be partial; normalise before rendering. */
function normVoice(raw: unknown): VoiceResult {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const m = (o.metrics && typeof o.metrics === 'object' ? o.metrics : {}) as Record<string, unknown>;
  const ai = o.ai && typeof o.ai === 'object' ? o.ai as Record<string, unknown> : null;
  return {
    metrics: {
      ...HOME_COPY, words: n(m.words), sentences: n(m.sentences), avgSentence: n(m.avgSentence), longSentences: n(m.longSentences),
      readingEase: n(m.readingEase), exclamations: n(m.exclamations), passiveHints: n(m.passiveHints), emoji: n(m.emoji),
      cliches: Array.isArray(m.cliches) ? m.cliches.filter(c => typeof c === 'string') : [],
    },
    ai: ai ? {
      score: n(ai.score), verdict: s(ai.verdict), rewrite: s(ai.rewrite),
      issues: Array.isArray(ai.issues) ? ai.issues.filter(i => i && typeof i === 'object').map(i => { const x = i as Record<string, unknown>; return { quote: s(x.quote), problem: s(x.problem), fix: s(x.fix) }; }).filter(i => i.quote || i.problem || i.fix) : [],
    } : null,
    aiError: typeof o.aiError === 'string' ? o.aiError : null,
  };
}
function normVariants(raw: unknown): { variants: Variant[]; metric: string; notes: string } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    variants: Array.isArray(o.variants) ? o.variants.filter(x => x && typeof x === 'object').map(x => { const i = x as Record<string, unknown>; return { headline: s(i.headline), subhead: s(i.subhead), angle: s(i.angle), hypothesis: s(i.hypothesis) }; }).filter(x => x.headline) : [],
    metric: s(o.metric), notes: s(o.notes),
  };
}

export default function VoiceLab() {
  const { toast, status, act } = useWs(); const { brand } = useBrand();
  const [text, setText] = useState(''); const [traits, setTraits] = useState(''); const [dont, setDont] = useState('');
  const [v, setV] = useState<VoiceResult | null>(null);
  const [headline, setHeadline] = useState(''); const [placement, setPlacement] = useState('Landing page hero'); const [variants, setVariants] = useState<{ variants: Variant[]; metric: string; notes: string } | null>(null);
  const [busy, setBusy] = useState(''); const [error, setError] = useState<unknown>(null);
  useEffect(() => { const d = brand?.docs; if (d && !traits) { setTraits((d.voice?.traits ?? []).join(', ')); setDont((d.voice?.dont ?? []).join('\n')); setHeadline(d.product?.oneLiner ?? ''); } }, [brand, traits]);
  async function check() { setBusy('voice'); setError(null); try { setV(normVoice(await api('/api/growth/voice', { text, traits, do: (brand?.docs?.voice?.do ?? []).join('; '), dont: dont.split('\n').filter(Boolean) }))); } catch (e) { setError(e); } finally { setBusy(''); } }
  async function ab() { setBusy('ab'); setError(null); try { const r = await api<{ result: unknown }>('/api/growth/headlines', { headline, placement, brief: briefFor(brand) }); setVariants(normVariants(r.result)); } catch (e) { setError(e); } finally { setBusy(''); } }
  const m = v?.metrics; const ease = m ? (m.readingEase >= 60 ? 'Easy' : m.readingEase >= 40 ? 'Fairly hard' : 'Hard') : '';
  const ai = v?.ai;
  return <div className="growth">
    <section className="panel">
      <h2 className="h2">Brand-voice check</h2>
      <p className="small muted">Readability, sentence length, clichés and your own banned phrases are checked instantly (no AI needed). With AI turned on you also get a voice score with quoted fixes and a rewrite.</p>
      <label className="label">Voice traits<input className="input" value={traits} onChange={e => setTraits(e.target.value)} placeholder="Plain-spoken, specific, dry humour" /></label>
      <label className="label">Never say (one per line)<textarea rows={3} value={dont} onChange={e => setDont(e.target.value)} /></label>
      <label className="label">Copy to check<textarea rows={7} value={text} onChange={e => setText(e.target.value)} placeholder="Paste a post, email, landing section…" /></label>
      <button className="btn primary wide" disabled={!!busy || text.trim().length < 20} onClick={check}>{busy === 'voice' ? <><span className="spin" />Checking…</> : 'Check voice'}</button>
      {text.trim().length > 0 && text.trim().length < 20 && <p className="small muted">Paste at least 20 characters to check. Readability needs a real sentence.</p>}
      <div className="divider" />
      <h2 className="h2">A/B headline variants</h2>
      <label className="label">Current headline<input className="input" value={headline} onChange={e => setHeadline(e.target.value)} /></label>
      <label className="label">Placement<input className="input" value={placement} onChange={e => setPlacement(e.target.value)} /></label>
      <button className="btn wide" disabled={!!busy || headline.trim().length < 4} onClick={ab}>{busy === 'ab' ? <><span className="spin" />Writing variants…</> : 'Write 6 test variants'}</button>
      {!status.ai.ok && <p className="small muted">AI variants need a provider key. The readability check above still works and its results are saved with the run.</p>}
      {!!error && !busy && <button className="btn ghost sm" onClick={v ? ab : check}>{v ? 'Try the headline variants again' : 'Try the voice check again'}</button>}
      <AiErrorNote error={error} onClose={() => setError(null)} />
    </section>
    <section className="docs">
      {!v && !variants && <div className="blank"><h3>Sound like one company everywhere</h3><p>Check any copy against your voice, then generate headline variants that each test one hypothesis.</p></div>}
      {m && <article className="card"><h3>Voice report</h3><div className="stats">
        <div className="stat"><span className="small muted">Reading ease</span><b>{m.readingEase}</b><span className="small">{ease}</span></div>
        <div className="stat"><span className="small muted">Avg sentence</span><b>{m.avgSentence}</b><span className="small">{m.longSentences} over 28 words</span></div>
        <div className="stat"><span className="small muted">Clichés</span><b>{m.cliches.length}</b><span className="small">{m.exclamations} “!” · {m.emoji} emoji</span></div>
        {ai && <div className="stat"><span className="small muted">Voice match</span><b>{ai.score}</b><span className="small">{ai.verdict}</span></div>}</div>
        {!!m.cliches.length && <div className="chips">{m.cliches.map(c => <span key={c} className="chip bad">{c}</span>)}</div>}
        {!ai && <div className="note"><div><strong>AI review unavailable</strong><p>{v?.aiError || 'The AI voice review did not run. The readability numbers above are real and come from the text itself; they do not need an AI key.'}</p></div>{status.ai.ok && <button className="btn ghost sm" disabled={!!busy || text.trim().length < 20} onClick={check}>Retry AI review</button>}</div>}
        {!!ai?.issues.length && ai.issues.map((i, k) => <div key={k} className="quote small"><b>“{i.quote}”</b>{i.problem && <p>{i.problem}</p>}{i.fix && <p className="ok-text">→ {i.fix}</p>}</div>)}
        {!!ai?.rewrite && <><span className="label">Rewrite</span><p className="pre">{ai.rewrite}</p><button className="btn ghost sm" onClick={() => { navigator.clipboard.writeText(ai.rewrite).then(() => toast('Copied'), () => toast('Could not copy', 'err')); }}><Icon name="copy" />Copy</button><Acts items={[['Schedule the rewrite as a post', () => act({ kind: 'post', text: ai.rewrite, from: 'Voice check' })]]} /></>}
      </article>}
      {variants && <article className="card spaced"><h3>Test plan</h3>{variants.metric ? <p className="small muted">Primary metric: {variants.metric}. {variants.notes}</p> : <p className="small muted">The API returned no metric. Use click-through rate on the page, or ask for variants again.</p>}
        {!variants.variants.length && <div className="blank"><h3>No variants came back</h3><p>The AI answered without usable headline variants. Check that AI is configured, then try again with a short, clear headline.</p><button className="btn sm" disabled={!!busy || headline.trim().length < 4} onClick={ab}>Try again</button></div>}
        {!!variants.variants.length && <div className="table">{variants.variants.map((x, i) => <div key={i} className="tr ab"><span className="chip">{String.fromCharCode(66 + i)}</span><span><b>{x.headline}</b><br /><span className="small muted">{x.subhead}</span></span><span className="small"><b>{x.angle}</b>: {x.hypothesis}<Acts items={[['Build variant page', () => act({ kind: 'build', title: `Variant ${String.fromCharCode(66 + i)}: ${x.angle || x.headline}`.slice(0, 60), prompt: `A ${placement.toLowerCase()} test variant.\nHeadline: ${x.headline}\nSubhead: ${x.subhead}\nHypothesis: ${x.hypothesis}\nKeep everything else identical to the control so the test is clean.\n\nProduct:\n${briefFor(brand).slice(0, 1000)}`, from: 'A/B headlines' })], ['Ad with this hook', () => act({ kind: 'ad', angle: x.headline, from: 'A/B headlines' })]]} /></span></div>)}</div>}
        <p className="small muted">A is your current headline. Run one variant at a time against A until each arm has enough traffic to decide.</p></article>}
    </section>
  </div>;
}
