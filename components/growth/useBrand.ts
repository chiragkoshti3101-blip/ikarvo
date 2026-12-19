'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useWs } from '../ws';
import type { Doc } from '@/lib/client/store';
import type { Check } from './types';
import { cachedSettings, type AgentKey } from '@/lib/client/settings';

export type PlanAction = { channel: string; task: string; effort: string };
export type PlanWeek = { week: number; focus: string; actions: PlanAction[] };
export type BrandDocs = {
  product: { name: string; oneLiner: string; whatItDoes: string; features: string[]; pricingSeen: string; category: string };
  positioning: { icp: { segment: string; pain: string; trigger: string }[]; statement: string; messagingPillars: { pillar: string; proof: string }[]; objections: { objection: string; answer: string }[] };
  competitors: { name: string; angle: string; howWeDiffer: string }[];
  voice: { traits: string[]; do: string[]; dont: string[]; sampleLine: string };
  keywords: { keyword: string; intent: string; why: string }[];
  plan: PlanWeek[];
};
export type Competitor = { name: string; domain: string; why?: string; source?: string };
/** PageSpeed payload. The route degrades to a labelled local estimate instead of failing, so these flags matter in the UI. */
export type PageSpeed = { scores: Record<string, number | null>; at: string; estimated?: boolean; source?: string; sourceLabel?: string; reason?: string; stale?: boolean; cached?: boolean };
export type Brand = { url: string; notes: string; competitorsFound?: Competitor[]; extraDocs?: Record<string, unknown>; design?: unknown; pagespeed?: PageSpeed; files?: { name: string; text: string; at: string }[]; audit?: { score: number; checks: Check[]; page: { title: string; description: string; h1: string[]; text: string; wordCount: number }; at: string }; docs?: BrandDocs; done?: string[]; docsAt?: string };

const s = (v: unknown, d = ''): string => (typeof v === 'string' ? v : v == null ? d : String(v));
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown): string[] => list(v).map(x => (typeof x === 'string' ? x : typeof x === 'number' ? String(x) : '')).filter(Boolean);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const pick = (v: unknown, allowed: string[], fallback: string) => { const x = s(v).toLowerCase(); return allowed.includes(x) ? x : fallback; };
const clampWeek = (v: unknown) => { const n = Number(String(v ?? '').replace(/[^0-9]/g, '')); return Number.isFinite(n) && n >= 1 && n <= 4 ? n : 0; };

/** Defensive shape for docs saved by older versions: every field exists, nothing crashes the UI. */
export function safeDocs(raw: unknown): BrandDocs | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = obj(raw); const p = obj(d.product); const pos = obj(d.positioning); const v = obj(d.voice);
  const weeks = new Map<number, PlanWeek>();
  for (const w of list(d.plan)) {
    const o = obj(w); const n = clampWeek(o.week); if (!n) continue;
    const actions: PlanAction[] = list(o.actions).map(a => obj(a)).map(a => ({ channel: s(a.channel), task: s(a.task), effort: pick(a.effort, ['S', 'M', 'L'], s(a.effort).toUpperCase().slice(0, 1) || 'M') }))
      .filter(a => a.task.trim()).slice(0, 5);
    weeks.set(n, { week: n, focus: s(o.focus), actions });
  }
  return {
    product: { name: s(p.name), oneLiner: s(p.oneLiner), whatItDoes: s(p.whatItDoes), features: strings(p.features), pricingSeen: s(p.pricingSeen), category: s(p.category) },
    positioning: {
      statement: s(pos.statement),
      icp: list(pos.icp).map(x => obj(x)).map(x => ({ segment: s(x.segment), pain: s(x.pain), trigger: s(x.trigger) })).filter(x => x.segment),
      messagingPillars: list(pos.messagingPillars).map(x => obj(x)).map(x => ({ pillar: s(x.pillar), proof: s(x.proof) })).filter(x => x.pillar),
      objections: list(pos.objections).map(x => obj(x)).map(x => ({ objection: s(x.objection), answer: s(x.answer) })).filter(x => x.objection),
    },
    competitors: list(d.competitors).map(x => obj(x)).map(x => ({ name: s(x.name), angle: s(x.angle), howWeDiffer: s(x.howWeDiffer) })).filter(x => x.name),
    voice: { traits: strings(v.traits), do: strings(v.do), dont: strings(v.dont), sampleLine: s(v.sampleLine) },
    keywords: list(d.keywords).map(x => (typeof x === 'string' ? { keyword: x, intent: 'informational', why: '' } : (() => { const k = obj(x); return { keyword: s(k.keyword), intent: pick(k.intent, ['informational', 'commercial', 'transactional'], 'informational'), why: s(k.why) }; })())).filter(k => k.keyword),
    plan: [...weeks.values()].sort((a, b) => a.week - b.week),
  };
}

/** What is missing or weak in the saved docs — used by the Strategy tab and CMO home instead of silently showing blanks. */
export function docsGaps(d: BrandDocs | null): string[] {
  if (!d) return ['No strategy brief yet'];
  const gaps: string[] = [];
  if (!d.product.name || !d.product.oneLiner) gaps.push('product profile');
  if (!d.positioning.statement) gaps.push('positioning statement');
  if (d.positioning.icp.length < 2) gaps.push('ideal customer profiles');
  if (d.competitors.length < 3) gaps.push(`competitors (${d.competitors.length}/3)`);
  if (!d.voice.traits.length || !d.voice.do.length || !d.voice.dont.length) gaps.push('brand voice do/don\'t');
  if (d.keywords.length < 8) gaps.push(`keywords (${d.keywords.length}/8)`);
  const present = d.plan.map(w => w.week); const missing = [1, 2, 3, 4].filter(n => !present.includes(n));
  if (missing.length) gaps.push(`30-day plan week${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`);
  else if (d.plan.some(w => w.actions.length < 3)) gaps.push('some weeks have fewer than 3 actions');
  else if (d.plan.reduce((n, w) => n + w.actions.length, 0) < 12) gaps.push('fewer than 12 tasks');
  return gaps;
}

/** The active brand brief: the latest saved document in the `brands` table. Shared context for every growth tool. */
export function useBrand() {
  const { store } = useWs();
  const [doc, setDoc] = useState<Doc<Brand> | null | undefined>(undefined);
  useEffect(() => { const load = () => store.list<Brand>('brands').then(l => { const a = localStorage.getItem('ikarvo:activeBrand'); setDoc(l.find(x => x.id === a) ?? l[0] ?? null); }).catch(() => setDoc(null));
    load(); window.addEventListener('ikarvo:brand', load); return () => window.removeEventListener('ikarvo:brand', load); }, [store]);
  const brand = useMemo(() => (doc?.data ? { ...doc.data, docs: doc.data.docs ? (safeDocs(doc.data.docs) ?? undefined) : undefined } : null), [doc]);
  const save = useCallback(async (data: Brand, title?: string) => { const clean: Brand = data.docs ? { ...data, docs: safeDocs(data.docs) ?? data.docs } : data;
      const d = await store.save<Brand>('brands', { id: doc?.id, title: title || clean.docs?.product.name || clean.url || 'Brand', data: clean }); setDoc(d); localStorage.setItem('ikarvo:activeBrand', d.id); return d; }, [store, doc?.id]);
  return { brand, brandId: doc?.id ?? null, loading: doc === undefined, save };
}

/** Compact text form of the brief that is sent as context to generators. */
export function briefFor(b: Brand | null, agent?: AgentKey) {
  const base = briefCore(b); if (typeof window === 'undefined') return base; const st = cachedSettings(); const a = agent ? st.agents[agent] as Record<string, unknown> : null;
  const extra = [st.company.instructions && `Owner's general instructions: ${st.company.instructions}`, a && ((a.instructions || a.voice || a.style) as string) && `Instructions for this channel: ${(a.instructions || a.voice || a.style) as string}`,
    st.personal.language && st.personal.language !== 'English' && `Write in: ${st.personal.language}`, b?.files?.length && `Owner-provided context files: ${b.files.map(f => `${f.name}: ${f.text.slice(0, 600)}`).join(' | ')}`].filter(Boolean);
  return extra.length ? `${base}\n${extra.join('\n')}` : base;
}
function briefCore(b: Brand | null) {
  if (!b?.docs) return b?.audit ? `Website: ${b.url}\nTitle: ${b.audit.page.title}\nDescription: ${b.audit.page.description}\nNotes: ${b.notes}` : '';
  const d = b.docs;
  return [`Product: ${d.product.name}. ${d.product.oneLiner} ${d.product.whatItDoes}`, `Features: ${d.product.features.join('; ')}`, `Category: ${d.product.category}`,
    `Positioning: ${d.positioning.statement}`, `ICP: ${d.positioning.icp.map(i => `${i.segment} (pain: ${i.pain})`).join('; ')}`,
    `Pillars: ${d.positioning.messagingPillars.map(p => p.pillar).join('; ')}`, `Objections: ${d.positioning.objections.map(o => `${o.objection} -> ${o.answer}`).join('; ')}`,
    `Voice: ${d.voice.traits.join(', ')}. Do: ${d.voice.do.join('; ')}. Don't: ${d.voice.dont.join('; ')}`,
    `Competitors: ${d.competitors.map(c => `${c.name} (${c.angle})`).join(', ')}`, `Keywords: ${d.keywords.map(k => k.keyword).join(', ')}`,
    `30-day plan: ${d.plan.map(w => `week ${w.week}: ${w.actions.map(a => a.task).join('; ')}`).join(' | ')}`, `Website: ${b.url}`].join('\n');
}
