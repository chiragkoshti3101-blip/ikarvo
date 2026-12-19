import 'server-only';
import { NextResponse } from 'next/server';
import { requireActor, consumeQuota } from '@/lib/auth';
import { chat, chatJson, parseJson, AiError } from '@/lib/ai';
import { webSearch } from '@/lib/search';
import { fail, readJson } from '@/lib/http';
import { refund } from '@/lib/credits';

/* ==== strategy-shape:start ==== */
/* Pure shape layer: no framework imports, no network. The deterministic test harness in
   /tmp/agents/strategy extracts this block verbatim and drives it with a stubbed chat. */

export const NO_HYPE = 'Write like a sharp human operator. Be specific to this product. No invented statistics, customers, testimonials or features. Avoid: revolutionize, unlock, game-changer, elevate, seamless, cutting-edge, in today\'s fast-paced world.';

export type Json = Record<string, unknown>;
export type ChatLike = (o: { system: string; user: string; json?: boolean; temperature?: number; maxTokens?: number }) => Promise<{ content: string; model: string; finish?: string }>;
export type ParseLike = (text: string) => unknown;
export type AiPart = { label: string; system: string; user: string; maxTokens?: number; merge?: (target: Json, patch: Json) => void };
export type RepairCall = { label: string; system: string; user: string; maxTokens?: number; apply: (r: Json, patch: Json) => void };
export type AiSpec = {
  system: string; user: string; maxTokens?: number;
  /** Coerce types / weeks / counts before validation runs. Never invents content. */
  normalize?: (r: Json) => void;
  /** Return a short problem description when the document is not complete, else null. */
  validate?: (r: Json) => string | null;
  /** Small follow-up calls that fill only the invalid or missing sections. */
  repair?: (r: Json, problem: string) => RepairCall[] | null;
  /** Last-resort rebuild in independent parts when the single JSON call is cut off. */
  parts?: AiPart[];
  rounds?: number;
};

export class ShapeError extends Error { status = 502; constructor(m: string) { super(m); this.name = 'ShapeError'; } }

export const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
export const nonEmpty = (v: unknown, min = 1): v is string => typeof v === 'string' && v.trim().length >= min;
export const objs = (v: unknown): Json[] => (Array.isArray(v) ? v : []).filter(isObj);
export const txt = (v: unknown, max = 400): string => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '');
export const strList = (v: unknown, max = 20): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : [])
  .map(x => (typeof x === 'string' ? x.trim().slice(0, 300) : typeof x === 'number' ? String(x) : '')).filter(Boolean).slice(0, max);
export function pick<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return (allowed as readonly string[]).includes(s) ? (s as T) : fallback;
}
const keep = <T,>(x: T | null | undefined): x is T => x != null;
const num = (v: unknown): number => { const n = Number(String(v ?? '').replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? n : 0; };

/* ---------------- 30-day plan ---------------- */
export type PlanAction = { channel: string; task: string; effort: 'S' | 'M' | 'L' };
export type PlanWeek = { week: number; focus: string; actions: PlanAction[] };
const EFFORTS = ['S', 'M', 'L'] as const;

export function normAction(v: unknown): PlanAction | null {
  const o = isObj(v) ? v : typeof v === 'string' ? { task: v } : null; if (!o) return null;
  const task = txt(o.task ?? o.action ?? o.title ?? o.description ?? o.what, 300); if (!task) return null;
  const channel = txt(o.channel ?? o.platform ?? o.where ?? o.channelType ?? o.channel_name, 60);
  const raw = txt(o.effort ?? o.size ?? o.estimate ?? 'M', 10).toUpperCase();
  const effort = pick(raw, EFFORTS, raw.startsWith('S') ? 'S' : raw.startsWith('L') ? 'L' : 'M');
  return { channel, task, effort };
}

export function normWeek(v: unknown): PlanWeek | null {
  if (!isObj(v)) return null;
  const n = num(v.week ?? v.number ?? v.weekNumber ?? v.week_number);
  if (n < 1 || n > 4) return null;
  const raw = Array.isArray(v.actions) ? v.actions : Array.isArray(v.tasks) ? v.tasks : Array.isArray(v.items) ? v.items : [];
  return { week: n, focus: txt(v.focus ?? v.theme ?? v.goal, 200), actions: raw.map(normAction).filter((x): x is PlanAction => !!x).slice(0, 5) };
}

export function normPlan(r: Json) {
  const src = Array.isArray(r.plan) ? r.plan : Array.isArray(r.weeks) ? r.weeks : [];
  const byWeek = new Map<number, PlanWeek>();
  for (const x of src) { const w = normWeek(x); if (w) byWeek.set(w.week, w); }
  r.plan = [1, 2, 3, 4].map(n => byWeek.get(n)).filter((w): w is PlanWeek => !!w);
}

export function validatePlan(r: Json): string | null {
  const plan = objs(r.plan);
  const issues: string[] = [];
  for (const n of [1, 2, 3, 4]) {
    const w = plan.find(x => num(x.week) === n);
    if (!w) { issues.push(`week ${n} missing`); continue; }
    if (!nonEmpty(w.focus, 3)) issues.push(`week ${n} has no focus`);
    const acts = objs(w.actions);
    if (acts.length < 3 || acts.length > 5) issues.push(`week ${n} has ${acts.length} actions (needs 3-5)`);
    if (acts.some(a => !nonEmpty(a.task, 3))) issues.push(`week ${n} has an action without a task`);
    if (acts.some(a => !nonEmpty(a.channel))) issues.push(`week ${n} has an action without a channel`);
  }
  const total = plan.reduce((n, w) => n + objs(w.actions).length, 0);
  if (total < 12 || total > 20) issues.push(`${total} tasks in total (needs 12-20)`);
  return issues.length ? issues.join('; ') : null;
}

function replaceWeek(planRaw: unknown, n: number, raw: unknown) {
  const plan = objs(planRaw).filter(w => num(w.week) !== n);
  plan.push(isObj(raw) ? { ...raw, week: n } : { week: n });
  return plan.sort((a, b) => num(a.week) - num(b.week));
}

export function planRepairCalls(r: Json, ctx: string): RepairCall[] {
  const calls: RepairCall[] = [];
  const plan = objs(r.plan);
  for (const n of [1, 2, 3, 4]) {
    const w = plan.find(x => num(x.week) === n);
    const acts = w ? objs(w.actions) : [];
    const bad = !w || !nonEmpty(w.focus, 3) || acts.length < 3 || acts.length > 5 || acts.some(a => !nonEmpty(a.task, 3) || !nonEmpty(a.channel));
    if (!bad) continue;
    calls.push({
      label: `plan week ${n}`, maxTokens: 800,
      system: `You are a head of marketing writing week ${n} of a 30-day plan. ${NO_HYPE}
Return strict JSON only: {"week":${n},"focus":string,"actions":[{"channel":string,"task":string,"effort":"S"|"M"|"L"}]}
Rules: 3-5 actions; every action names a real channel (SEO, Blog, LinkedIn, X, Reddit, Email, Landing page, Communities, PR, Video) and one concrete task with a verb and a subject; effort is S, M or L.`,
      user: `Product context:\n${ctx.slice(0, 6000)}\n\nAlready written so far (avoid repeating it):\n${JSON.stringify(objs(r.plan).map(x => ({ week: x.week, focus: x.focus, tasks: objs(x.actions).map(a => a.task) }))).slice(0, 2500)}`,
      apply: (t, patch) => {
        // Models often wrap the single repaired week in {plan:[...]} or {weeks:[...]} despite the schema:
        // unwrap before replacing, otherwise a good repair gets dropped and the run dies as a 502.
        const pickWeek = (v: unknown): Json | null => {
          const arr = Array.isArray(v) ? objs(v) : isObj(v) ? [v] : [];
          const hit = arr.find(x => num(x.week) === n) ?? arr[0];
          return hit && isObj(hit) ? hit : null;
        };
        const patchObj = isObj(patch) ? patch : {};
        const w = pickWeek(patchObj.plan) ?? pickWeek(patchObj.weeks) ?? (isObj(patchObj.week) ? patchObj.week : (patchObj.actions || patchObj.focus) ? patchObj : null);
        if (w && (w.actions || w.focus)) t.plan = replaceWeek(t.plan, n, w);
      },
    });
  }
  return calls;
}

/* ---------------- strategy brief ---------------- */
const INTENTS = ['informational', 'commercial', 'transactional'] as const;

export function normBrief(r: Json) {
  const p = isObj(r.product) ? r.product : {};
  r.product = {
    name: txt(p.name, 120), oneLiner: txt(p.oneLiner ?? p.tagline ?? p.tag, 300),
    whatItDoes: txt(p.whatItDoes ?? p.description ?? p.what, 1200), features: strList(p.features ?? p.keyFeatures, 8),
    pricingSeen: txt(p.pricingSeen ?? p.pricing ?? p.price, 300), category: txt(p.category, 120),
  };
  const pos = isObj(r.positioning) ? r.positioning : {};
  const icp = Array.isArray(pos.icp) ? pos.icp : Array.isArray(pos.idealCustomers) ? pos.idealCustomers : [];
  const pillars = Array.isArray(pos.messagingPillars) ? pos.messagingPillars : Array.isArray(pos.pillars) ? pos.pillars : [];
  const objections = Array.isArray(pos.objections) ? pos.objections : [];
  r.positioning = {
    statement: txt(pos.statement ?? pos.positioning, 600),
    icp: icp.map(x => isObj(x)
      ? { segment: txt(x.segment ?? x.who ?? x.name, 160), pain: txt(x.pain ?? x.problem, 300), trigger: txt(x.trigger ?? x.moment, 200) }
      : typeof x === 'string' ? { segment: x.trim().slice(0, 160), pain: '', trigger: '' } : null
    ).filter((x): x is { segment: string; pain: string; trigger: string } => !!x && !!x.segment).slice(0, 4),
    messagingPillars: pillars.map(x => isObj(x)
      ? { pillar: txt(x.pillar ?? x.name ?? x.title, 160), proof: txt(x.proof ?? x.evidence ?? x.why, 300) }
      : typeof x === 'string' ? { pillar: x.trim().slice(0, 160), proof: '' } : null
    ).filter((x): x is { pillar: string; proof: string } => !!x && !!x.pillar).slice(0, 4),
    objections: objections.map(x => isObj(x)
      ? { objection: txt(x.objection ?? x.question ?? x.claim, 240), answer: txt(x.answer ?? x.response, 400) }
      : typeof x === 'string' ? { objection: x.trim().slice(0, 240), answer: '' } : null
    ).filter((x): x is { objection: string; answer: string } => !!x && !!x.objection).slice(0, 4),
  };
  const comps = Array.isArray(r.competitors) ? r.competitors : [];
  r.competitors = comps.map(x => isObj(x)
    ? { name: txt(x.name ?? x.company, 120), angle: txt(x.angle ?? x.positioning ?? x.why, 300), howWeDiffer: txt(x.howWeDiffer ?? x.difference ?? x.differentiator, 400) }
    : typeof x === 'string' ? { name: x.trim().slice(0, 120), angle: '', howWeDiffer: '' } : null
  ).filter((x): x is { name: string; angle: string; howWeDiffer: string } => !!x && !!x.name).slice(0, 6);
  const v = isObj(r.voice) ? r.voice : {};
  r.voice = { traits: strList(v.traits ?? v.personality, 6), do: strList(v.do ?? v.dos ?? v.doList, 8), dont: strList(v.dont ?? v.donts ?? v.avoid, 8), sampleLine: txt(v.sampleLine ?? v.sample ?? v.example, 400) };
  const kws = Array.isArray(r.keywords) ? r.keywords : [];
  const seen = new Set<string>();
  r.keywords = kws.map(x => isObj(x)
    ? { keyword: txt(x.keyword ?? x.term ?? x.query, 120), intent: pick(x.intent, INTENTS, 'informational'), why: txt(x.why ?? x.reason ?? x.note, 300) }
    : typeof x === 'string' ? { keyword: x.trim().slice(0, 120), intent: 'informational' as const, why: '' } : null
  ).filter((x): x is { keyword: string; intent: 'informational' | 'commercial' | 'transactional'; why: string } => !!x && !!x.keyword && !seen.has(x.keyword.toLowerCase()))
    .filter(x => { seen.add(x.keyword.toLowerCase()); return true; }).slice(0, 12);
  normPlan(r);
}

export function validateBrief(r: Json): string | null {
  const p = isObj(r.product) ? r.product : {}; const pos = isObj(r.positioning) ? r.positioning : {}; const v = isObj(r.voice) ? r.voice : {};
  const issues: string[] = [];
  if (!nonEmpty(p.name)) issues.push('product.name');
  if (!nonEmpty(p.oneLiner, 8)) issues.push('product.oneLiner');
  if (!nonEmpty(p.whatItDoes, 20)) issues.push('product.whatItDoes');
  if (strList(p.features).length < 3) issues.push('product.features (needs >=3)');
  if (!nonEmpty(p.category)) issues.push('product.category');
  if (!nonEmpty(pos.statement, 20)) issues.push('positioning.statement');
  if (objs(pos.icp).filter(x => nonEmpty(x.segment)).length < 2) issues.push('positioning.icp (needs >=2)');
  if (objs(pos.messagingPillars).filter(x => nonEmpty(x.pillar)).length < 2) issues.push('positioning.messagingPillars (needs >=2)');
  if (objs(pos.objections).filter(x => nonEmpty(x.objection)).length < 2) issues.push('positioning.objections (needs >=2)');
  const comps = objs(r.competitors).filter(c => nonEmpty(c.name)).length;
  if (comps < 3 || comps > 6) issues.push(`competitors (needs 3-6, got ${comps})`);
  if (strList(v.traits).length < 3) issues.push('voice.traits (needs >=3)');
  if (strList(v.do).length < 2) issues.push('voice.do (needs >=2)');
  if (strList(v.dont).length < 2) issues.push('voice.dont (needs >=2)');
  if (!nonEmpty(v.sampleLine, 10)) issues.push('voice.sampleLine');
  const kws = objs(r.keywords).filter(k => nonEmpty(k.keyword)).length;
  if (kws < 8 || kws > 12) issues.push(`keywords (needs 8-12, got ${kws})`);
  const plan = validatePlan(r); if (plan) issues.push(plan);
  return issues.length ? issues.join('; ') : null;
}

export function briefRepairCalls(r: Json, ctx: string): RepairCall[] {
  const calls: RepairCall[] = [];
  const p = isObj(r.product) ? r.product : {}; const pos = isObj(r.positioning) ? r.positioning : {}; const v = isObj(r.voice) ? r.voice : {};
  const facts = `URL, page text and owner notes:\n${ctx.slice(0, 6000)}`;
  const merge = (key: string) => (t: Json, patch: Json) => {
    const own = patch[key];
    const inner = Array.isArray(own) || isObj(own) ? own : Array.isArray(patch) ? patch : isObj(patch) && !('_root' in patch) ? patch : null;
    if (inner) t[key] = inner;
  };
  if (!nonEmpty(p.name) || !nonEmpty(p.oneLiner, 8) || !nonEmpty(p.whatItDoes, 20) || strList(p.features).length < 3 || !nonEmpty(p.category))
    calls.push({ label: 'product', maxTokens: 900, system: `Write the product profile from the page text. ${NO_HYPE}
Return strict JSON only: {"product":{"name":string,"oneLiner":string,"whatItDoes":string,"features":[string],"pricingSeen":string,"category":string}} with 3-6 features, each a concrete capability.`, user: facts, apply: merge('product') });
  if (!nonEmpty(pos.statement, 20) || objs(pos.icp).filter(x => nonEmpty(x.segment)).length < 2 || objs(pos.messagingPillars).filter(x => nonEmpty(x.pillar)).length < 2 || objs(pos.objections).filter(x => nonEmpty(x.objection)).length < 2)
    calls.push({ label: 'positioning', maxTokens: 1100, system: `Write the positioning section from the page text. ${NO_HYPE}
Return strict JSON only: {"positioning":{"statement":string,"icp":[{"segment":string,"pain":string,"trigger":string}],"messagingPillars":[{"pillar":string,"proof":string}],"objections":[{"objection":string,"answer":string}]}} with 2-3 ICPs, 2-4 pillars, 2-3 objections. Mark guesses "Assumption:".`, user: facts, apply: merge('positioning') });
  if (objs(r.competitors).filter(c => nonEmpty(c.name)).length < 3)
    calls.push({ label: 'competitors', maxTokens: 700, system: `Name real competitors from the same category as this product. ${NO_HYPE} Name only companies you are confident exist in this exact category; never invent one.
Return strict JSON only: {"competitors":[{"name":string,"angle":string,"howWeDiffer":string}]} with 3-5 entries.`, user: facts, apply: merge('competitors') });
  if (strList(v.traits).length < 3 || strList(v.do).length < 2 || strList(v.dont).length < 2 || !nonEmpty(v.sampleLine, 10))
    calls.push({ label: 'voice', maxTokens: 800, system: `Write the brand voice from the page copy. ${NO_HYPE}
Return strict JSON only: {"voice":{"traits":[string],"do":[string],"dont":[string],"sampleLine":string}} with 3-5 traits, 3 dos, 3 don'ts and one example line for this product.`, user: facts, apply: merge('voice') });
  if (objs(r.keywords).filter(k => nonEmpty(k.keyword)).length < 8)
    calls.push({
      label: 'keywords', maxTokens: 1300,
      system: `Write 8-12 search keywords this product can realistically rank for in the next 30 days. ${NO_HYPE}
Return strict JSON only: {"keywords":[{"keyword":string,"intent":"informational"|"commercial"|"transactional","why":string}]}
Prefer long-tail, specific phrases a buyer would type; no repeated keyword; no invented search volumes.`,
      user: `Product and positioning known so far:\n${JSON.stringify({ product: r.product, positioning: r.positioning }).slice(0, 3000)}\n\nPage facts:\n${ctx.slice(0, 4000)}`,
      apply: (t, patch) => { const q = Array.isArray(patch.keywords) ? patch.keywords : Array.isArray(patch) ? patch : null; if (q) t.keywords = q; },
    });
  calls.push(...planRepairCalls(r, ctx));
  return calls;
}

/** Fallback rebuild prompts for the brief: four small calls merged shallowly. */
export function briefParts(ctx: string): AiPart[] {
  const facts = `URL, page text and owner notes:\n${ctx.slice(0, 7000)}`;
  return [
    { label: 'product + positioning', maxTokens: 1600, system: `Write the product profile and positioning from the page text. ${NO_HYPE} Mark guesses "Assumption:".
Return strict JSON only: {"product":{"name":string,"oneLiner":string,"whatItDoes":string,"features":[string],"pricingSeen":string,"category":string},"positioning":{"statement":string,"icp":[{"segment":string,"pain":string,"trigger":string}],"messagingPillars":[{"pillar":string,"proof":string}],"objections":[{"objection":string,"answer":string}]}}
Give 3-6 features, 2-3 ICPs, 2-4 pillars, 2-3 objections.`, user: facts },
    { label: 'competitors + voice', maxTokens: 900, system: `Write the competitor list and brand voice from the page text. ${NO_HYPE} For competitors name only real companies you are confident operate in this exact category.
Return strict JSON only: {"competitors":[{"name":string,"angle":string,"howWeDiffer":string}],"voice":{"traits":[string],"do":[string],"dont":[string],"sampleLine":string}}
Give 3-5 competitors and 3-5 traits, 3 dos, 3 don'ts.`, user: facts },
    { label: 'keywords', maxTokens: 1100, system: `Write 8-12 long-tail search keywords this product can rank for in 30 days. ${NO_HYPE}
Return strict JSON only: {"keywords":[{"keyword":string,"intent":"informational"|"commercial"|"transactional","why":string}]}`, user: facts },
    { label: '30-day plan', maxTokens: 1700, system: `Write a 30-day marketing plan for this product. ${NO_HYPE}
Return strict JSON only: {"plan":[{"week":1|2|3|4,"focus":string,"actions":[{"channel":string,"task":string,"effort":"S"|"M"|"L"}]}]}
Exactly weeks 1-4, 3-5 concrete actions per week (12-20 total), each with a named channel and one specific task.`, user: facts },
  ];
}

/* ---------------- extra documents (competitors / calendar / content / design) ---------------- */
export const DOC_SHAPES: Record<string, string> = {
  competitors: '{"summary":string,"competitors":[{"name":string,"domain":string,"positioning":string,"pricing":string,"strengths":[string],"weaknesses":[string],"howToWin":string}],"gaps":[string],"verifyFirst":[string]}',
  calendar: '{"theme":string,"weeks":[{"week":number,"focus":string,"items":[{"day":number,"channel":string,"format":string,"title":string,"hook":string}]}]}',
  design: '{"personality":[string],"colors":[{"name":string,"hex":string,"use":string}],"typography":{"display":string,"body":string,"notes":string},"imagery":string,"doNot":[string],"adRules":[string]}',
  content: '{"pillars":[{"name":string,"why":string,"formats":[string],"exampleTitles":[string]}],"channels":[{"channel":string,"cadence":string,"role":string}],"seoClusters":[{"hub":string,"spokes":[string]}],"distribution":string,"metrics":[string]}',
};

export function normaliseDoc(doc: string, r: Json) {
  if (doc === 'competitors') {
    const comps = Array.isArray(r.competitors) ? r.competitors : [];
    r.summary = txt(r.summary ?? r.overview, 1200);
    r.competitors = comps.map(x => isObj(x) ? {
      name: txt(x.name ?? x.company, 120), domain: txt(x.domain ?? x.url ?? x.website, 200).replace(/^https?:\/\//, '').replace(/\/.*$/, ''),
      positioning: txt(x.positioning ?? x.angle ?? x.why, 400), pricing: txt(x.pricing ?? x.price, 300),
      strengths: strList(x.strengths ?? x.pros, 6), weaknesses: strList(x.weaknesses ?? x.cons, 6), howToWin: txt(x.howToWin ?? x.win ?? x.differentiator, 400),
    } : typeof x === 'string' ? { name: x.trim().slice(0, 120), domain: '', positioning: '', pricing: '', strengths: [], weaknesses: [], howToWin: '' } : null)
      .filter(keep).filter(x => !!x.name).slice(0, 6);
    r.gaps = strList(r.gaps ?? r.opportunities, 8);
    r.verifyFirst = strList(r.verifyFirst, 6);
  } else if (doc === 'calendar') {
    const weeks = Array.isArray(r.weeks) ? r.weeks : Array.isArray(r.calendar) ? r.calendar : [];
    const byWeek = new Map<number, Json>();
    for (const w of weeks) {
      if (!isObj(w)) continue;
      const n = num(w.week ?? w.number ?? w.week_number); if (n < 1 || n > 4) continue;
      const items = (Array.isArray(w.items) ? w.items : Array.isArray(w.days) ? w.days : []).map(d => isObj(d) ? {
        day: num(d.day ?? d.date ?? d.dayOffset), channel: txt(d.channel ?? d.platform, 60), format: txt(d.format ?? d.type, 80),
        title: txt(d.title ?? d.topic ?? d.what, 240), hook: txt(d.hook ?? d.angle, 300),
      } : typeof d === 'string' ? { day: 0, channel: '', format: '', title: d.trim().slice(0, 240), hook: '' } : null)
        .filter(keep).filter(d => nonEmpty(d.title)).slice(0, 12);
      byWeek.set(n, { week: n, focus: txt(w.focus ?? w.theme ?? w.goal, 200), items });
    }
    r.weeks = [1, 2, 3, 4].map(n => byWeek.get(n)).filter(Boolean);
    r.theme = txt(r.theme ?? r.title, 200);
  } else if (doc === 'content') {
    const pillars = Array.isArray(r.pillars) ? r.pillars : [];
    r.pillars = pillars.map(x => isObj(x) ? {
      name: txt(x.name ?? x.pillar ?? x.title, 160), why: txt(x.why ?? x.reason, 400), formats: strList(x.formats, 6), exampleTitles: strList(x.exampleTitles ?? x.examples, 6),
    } : typeof x === 'string' ? { name: x.trim().slice(0, 160), why: '', formats: [], exampleTitles: [] } : null)
      .filter(keep).filter(x => !!x.name).slice(0, 5);
    const chans = Array.isArray(r.channels) ? r.channels : [];
    r.channels = chans.map(x => isObj(x) ? { channel: txt(x.channel ?? x.name, 80), cadence: txt(x.cadence ?? x.frequency, 120), role: txt(x.role ?? x.why, 300) }
      : typeof x === 'string' ? { channel: x.trim().slice(0, 80), cadence: '', role: '' } : null)
      .filter(keep).filter(x => !!x.channel).slice(0, 8);
    const clusters = Array.isArray(r.seoClusters) ? r.seoClusters : Array.isArray(r.clusters) ? r.clusters : [];
    r.seoClusters = clusters.map(x => isObj(x) ? { hub: txt(x.hub ?? x.topic ?? x.name, 200), spokes: strList(x.spokes ?? x.pages, 8) }
      : typeof x === 'string' ? { hub: x.trim().slice(0, 200), spokes: [] } : null)
      .filter(keep).filter(x => !!x.hub).slice(0, 6);
    r.distribution = txt(r.distribution, 800);
    r.metrics = strList(r.metrics, 10);
  } else if (doc === 'design') {
    const colors = Array.isArray(r.colors) ? r.colors : [];
    const hex = (v: unknown) => { const s = txt(v, 30).replace(/^#/, ''); return /^([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) ? `#${s.toUpperCase()}` : ''; };
    r.colors = colors.map(x => isObj(x) ? { name: txt(x.name ?? x.role, 80), hex: hex(x.hex ?? x.value ?? x.color), use: txt(x.use ?? x.usage, 200) }
      : typeof x === 'string' ? { name: '', hex: hex(x), use: '' } : null)
      .filter(keep).filter(x => !!x.hex).slice(0, 8);
    const t = isObj(r.typography) ? r.typography : {};
    r.typography = { display: txt(t.display ?? t.heading ?? t.headings, 120), body: txt(t.body ?? t.text, 120), notes: txt(t.notes, 400) };
    r.personality = strList(r.personality ?? r.traits, 8);
    r.imagery = txt(r.imagery ?? r.images, 800);
    r.doNot = strList(r.doNot ?? r.dont ?? r.avoid, 8);
    r.adRules = strList(r.adRules ?? r.rules, 8);
  }
}

export function validateDoc(doc: string, r: Json): string | null {
  const issues: string[] = [];
  if (doc === 'competitors') {
    if (!nonEmpty(r.summary, 20)) issues.push('summary');
    const comps = objs(r.competitors);
    if (comps.length < 3 || comps.length > 6) issues.push(`competitors (needs 3-6, got ${comps.length})`);
    if (comps.some(c => !nonEmpty(c.positioning, 10))) issues.push('a competitor has no positioning');
    if (strList(r.gaps).length < 2) issues.push('gaps (needs >=2)');
  } else if (doc === 'calendar') {
    const weeks = objs(r.weeks);
    for (const n of [1, 2, 3, 4]) {
      const w = weeks.find(x => num(x.week) === n);
      if (!w) { issues.push(`week ${n} missing`); continue; }
      const items = objs(w.items);
      if (items.length < 3) issues.push(`week ${n} has ${items.length} items (needs >=3)`);
      if (items.some(i => !nonEmpty(i.channel))) issues.push(`week ${n} has an item without a channel`);
      if (items.some(i => num(i.day) < 1 || num(i.day) > 31)) issues.push(`week ${n} has an item without a valid day (1-31)`);
    }
  } else if (doc === 'content') {
    if (objs(r.pillars).length < 3) issues.push(`pillars (needs >=3, got ${objs(r.pillars).length})`);
    if (objs(r.channels).length < 3) issues.push(`channels (needs >=3, got ${objs(r.channels).length})`);
    if (objs(r.seoClusters).length < 3) issues.push(`seoClusters (needs >=3, got ${objs(r.seoClusters).length})`);
    if (objs(r.pillars).some(p => !nonEmpty(p.why))) issues.push('a content pillar has no why');
    if (objs(r.seoClusters).some(c => strList(c.spokes).length < 2)) issues.push('an SEO cluster has fewer than 2 spokes');
  } else if (doc === 'design') {
    if (objs(r.colors).length < 4) issues.push(`colors (needs >=4, got ${objs(r.colors).length})`);
    if (!nonEmpty((isObj(r.typography) ? r.typography.display : ''), 2)) issues.push('typography.display');
    if (!nonEmpty((isObj(r.typography) ? r.typography.body : ''), 2)) issues.push('typography.body');
    if (strList(r.doNot).length < 3) issues.push('doNot (needs >=3)');
  }
  return issues.length ? issues.join('; ') : null;
}

export function docRepairCalls(doc: string, r: Json, ctx: string): RepairCall[] {
  const calls: RepairCall[] = [];
  const facts = `Brief and live signals:\n${ctx.slice(0, 6000)}`;
  const mergeList = (key: string) => (t: Json, patch: Json) => {
    const q = Array.isArray(patch[key]) ? patch[key] : Array.isArray(patch) ? patch : null;
    if (q) t[key] = q;
  };
  if (doc === 'competitors') {
    if (objs(r.competitors).length < 3)
      calls.push({ label: 'competitors', maxTokens: 1600, system: `Write the competitor analysis from the brief. ${NO_HYPE} Never invent a company; mark uncertain claims "Assumption:".
Return strict JSON only: {"competitors":[{"name":string,"domain":string,"positioning":string,"pricing":string,"strengths":[string],"weaknesses":[string],"howToWin":string}]} with 3-5 real competitors.`, user: facts, apply: mergeList('competitors') });
    if (strList(r.gaps).length < 2 || !nonEmpty(r.summary, 20))
      calls.push({ label: 'summary + gaps', maxTokens: 900, system: `Summarise the competitive landscape and name the gaps we can win. ${NO_HYPE}
Return strict JSON only: {"summary":string,"gaps":[string],"verifyFirst":[string]} with 3-5 gaps and 2-4 facts worth verifying.`, user: facts,
        apply: (t, patch) => { if (nonEmpty(patch.summary, 20)) t.summary = patch.summary; if (Array.isArray(patch.gaps)) t.gaps = patch.gaps; if (Array.isArray(patch.verifyFirst)) t.verifyFirst = patch.verifyFirst; } });
  } else if (doc === 'calendar') {
    const weeks = objs(r.weeks);
    for (const n of [1, 2, 3, 4]) {
      const w = weeks.find(x => num(x.week) === n);
      const items = w ? objs(w.items) : [];
      const bad = !w || items.length < 3 || items.some(i => !nonEmpty(i.channel) || num(i.day) < 1 || num(i.day) > 31);
      if (!bad) continue;
      calls.push({
        label: `calendar week ${n}`, maxTokens: 1100,
        system: `Write week ${n} of a 30-day content calendar. ${NO_HYPE}
Return strict JSON only: {"week":${n},"focus":string,"items":[{"day":number,"channel":string,"format":string,"title":string,"hook":string}]}
4-7 items; day is 1-31 within week ${n === 1 ? '1-7' : n === 2 ? '8-14' : n === 3 ? '15-21' : '22-30'}; channel and title are required.`,
        user: facts,
        apply: (t, patch) => {
          const w1 = isObj(patch.week) ? { ...patch.week, week: n } : isObj(patch) && (patch.items || patch.week) ? { ...patch, week: n } : null;
          if (!w1) return;
          const keep = objs(t.weeks).filter(x => num(x.week) !== n); keep.push(w1);
          t.weeks = keep.sort((a, b) => num(a.week) - num(b.week));
        },
      });
    }
  } else if (doc === 'content') {
    if (objs(r.pillars).length < 3)
      calls.push({ label: 'pillars', maxTokens: 1400, system: `Write content pillars for this product. ${NO_HYPE}
Return strict JSON only: {"pillars":[{"name":string,"why":string,"formats":[string],"exampleTitles":[string]}]} with 3-4 pillars and 2-3 example titles each.`, user: facts, apply: mergeList('pillars') });
    if (objs(r.channels).length < 3 || objs(r.seoClusters).length < 3)
      calls.push({ label: 'channels + clusters', maxTokens: 1400, system: `Write the channel plan and SEO clusters. ${NO_HYPE}
Return strict JSON only: {"channels":[{"channel":string,"cadence":string,"role":string}],"seoClusters":[{"hub":string,"spokes":[string]}]} with 3-5 channels and 3-4 clusters, each with 2-5 spokes.`, user: facts, apply: (t, patch) => { mergeList('channels')(t, patch); mergeList('seoClusters')(t, patch); } });
  } else if (doc === 'design') {
    if (objs(r.colors).length < 4)
      calls.push({ label: 'colors', maxTokens: 700, system: `Define a brand colour palette. ${NO_HYPE}
Return strict JSON only: {"colors":[{"name":string,"hex":"#RRGGBB","use":string}]} with 4-6 colours and valid hex values.`, user: facts, apply: mergeList('colors') });
    if (!nonEmpty((isObj(r.typography) ? r.typography.display : ''), 2) || !nonEmpty((isObj(r.typography) ? r.typography.body : ''), 2) || strList(r.doNot).length < 3)
      calls.push({ label: 'typography + guardrails', maxTokens: 800, system: `Define typography and design guardrails. ${NO_HYPE}
Return strict JSON only: {"typography":{"display":string,"body":string,"notes":string},"doNot":[string],"adRules":[string]} with 3-4 don'ts.`, user: facts, apply: (t, patch) => { if (isObj(patch.typography)) t.typography = patch.typography; if (Array.isArray(patch.doNot)) t.doNot = patch.doNot; if (Array.isArray(patch.adRules)) t.adRules = patch.adRules; } });
  }
  return calls;
}

export function docParts(doc: string, ctx: string): AiPart[] {
  const facts = `Brief and live signals:\n${ctx.slice(0, 7000)}`;
  const shape = DOC_SHAPES[doc] ?? '{}';
  if (doc === 'calendar') return [1, 2, 3, 4].map(n => ({
    label: `calendar week ${n}`, maxTokens: 1100,
    merge: (t: Json, patch: Json) => { t.weeks = [...(Array.isArray(t.weeks) ? t.weeks : []), ...(Array.isArray(patch.weeks) ? patch.weeks : [])]; },
    system: `Write week ${n} of a 30-day content calendar. ${NO_HYPE}
Return strict JSON only: {"weeks":[{"week":${n},"focus":string,"items":[{"day":number,"channel":string,"format":string,"title":string,"hook":string}]}]}
4-7 items with a day inside week ${n}, a channel, and a specific title.`, user: facts,
  }));
  const split = doc === 'competitors' ? [{ label: 'competitor rows', maxTokens: 1600, system: `Write the competitor analysis rows from the brief. ${NO_HYPE} Name only real companies; mark guesses "Assumption:". Return strict JSON only: {"competitors":[{"name":string,"domain":string,"positioning":string,"pricing":string,"strengths":[string],"weaknesses":[string],"howToWin":string}]} with 3-5 entries.`, user: facts },
      { label: 'summary + gaps', maxTokens: 900, system: `Summarise the competitive landscape and the gaps we can win. ${NO_HYPE} Return strict JSON only: {"summary":string,"gaps":[string],"verifyFirst":[string]}`, user: facts }]
    : doc === 'content' ? [{ label: 'pillars', maxTokens: 1400, system: `Write content pillars for this product. ${NO_HYPE} Return strict JSON only: {"pillars":[{"name":string,"why":string,"formats":[string],"exampleTitles":[string]}]} with 3-4 pillars.`, user: facts },
      { label: 'channels + clusters', maxTokens: 1300, system: `Write the channel plan and SEO clusters. ${NO_HYPE} Return strict JSON only: {"channels":[{"channel":string,"cadence":string,"role":string}],"seoClusters":[{"hub":string,"spokes":[string]}],"distribution":string,"metrics":[string]}`, user: facts }]
    : [{ label: 'design (shape)', maxTokens: 1400, system: `Write the design guide from the brief and live site signals. ${NO_HYPE} Return strict JSON only: ${shape}`, user: facts }];
  return split;
}

/* ---------------- orchestrator ---------------- */
export async function generateValidated(spec: AiSpec, call: ChatLike, parse: ParseLike, opts: { retries?: number } = {}): Promise<{ result: Json; model: string; repaired: string[]; parts: boolean }> {
  const rounds = spec.rounds ?? 2;
  const repaired: string[] = []; let model = ''; let usedParts = false; let result: Json | null = null;
  const asObj = (v: unknown): Json | null => (isObj(v) ? v : null);
  const ask = async (system: string, user: string, maxTokens?: number, temperature = 0.6) => {
    const out = await call({ system, user, json: true, temperature, maxTokens: maxTokens ?? spec.maxTokens ?? 4000 });
    model = out.model || model;
    return asObj(parse(out.content));
  };
  let user = spec.user;
  for (let i = 0; i <= (opts.retries ?? (spec.parts ? 0 : 1)); i++) {
    try { result = await ask(spec.system, user, spec.maxTokens); } catch { result = null; }
    if (result) break;
    user = `${spec.user}\n\nYOUR PREVIOUS ANSWER WAS CUT OFF BEFORE IT WAS COMPLETE. Return only ONE complete, compact JSON object that matches the schema. Drop prose, drop markdown fences.`;
  }
  if (!result && spec.parts?.length) {
    usedParts = true; const merged: Json = {};
    for (const part of spec.parts) {
      let patch: Json | null = null;
      try { patch = await ask(part.system, part.user, part.maxTokens, 0.4); } catch { patch = null; }
      if (!patch) throw new ShapeError(`The AI cut off the ${part.label} part of the document. Nothing was saved — please try again.`);
      if (part.merge) part.merge(merged, patch); else Object.assign(merged, patch);
    }
    result = merged;
  }
  if (!result) throw new ShapeError('The AI answer was cut off before it was complete. Nothing was saved — please try again.');
  const doc = result;
  spec.normalize?.(doc);
  for (let round = 0; round < rounds; round++) {
    const problem = spec.validate?.(doc) ?? null; if (!problem) break;
    const calls = (spec.repair?.(doc, problem) ?? []).slice(0, 6);
    if (!calls.length) break;
    const outs = await Promise.all(calls.map(async c => {
      try { const patch = await ask(c.system, c.user, c.maxTokens ?? 1200, 0.25); return { c, patch }; } catch { return { c, patch: null }; }
    }));
    let applied = 0;
    for (const { c, patch } of outs) if (patch) { try { c.apply(doc, patch); applied++; repaired.push(c.label); } catch { /* section not applicable */ } }
    spec.normalize?.(doc);
    if (!applied) break;
  }
  spec.normalize?.(doc);
  const problem = spec.validate?.(doc) ?? null;
  if (problem) throw new ShapeError(`The AI could not finish a complete document (${problem}). Nothing was saved — please try again.`);
  return { result: doc, model, repaired: [...new Set(repaired)], parts: usedParts };
}
/* ==== strategy-shape:end ==== */

/** Shared route spec: either an advanced (validated/repairable) spec or the legacy chatJson path. */
export type RouteSpec = AiSpec & { ground?: string };

/** Shared wrapper: auth → JSON body → quota → AI JSON call → response. */
export function aiJsonRoute(build: (b: Record<string, unknown>) => RouteSpec | string) {
  return async (req: Request) => {
    const actor = await requireActor(); if (actor instanceof NextResponse) return actor;
    const b = await readJson(req); if (!b) return fail(400, 'Request body must be JSON.');
    const spec = build(b); if (typeof spec === 'string') return fail(400, spec);
    const action = new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? 'ai';
    const limited = await consumeQuota(actor, 30, action); if (limited) return limited;
    try {
      // Optional grounding: live web results the model must rely on instead of memory.
      let user = spec.user; const sources: { title: string; url: string }[] = [];
      if (spec.ground) {
        const hits = await webSearch(spec.ground, 8).catch(() => []); sources.push(...hits.map(h => ({ title: h.title, url: h.url })));
        if (hits.length) user += `\n\nLIVE WEB RESULTS (today; prefer these over memory, never invent facts beyond them and the brief):\n${hits.map((h, i) => `[${i + 1}] ${h.title} — ${h.url}\n${h.snippet}`).join('\n')}`;
      }
      // Advanced path: shaped documents get validation + bounded chunk repair.
      if (spec.parts || spec.repair || spec.normalize) {
        const out = await generateValidated({ ...spec, user }, chat, parseJson);
        return NextResponse.json({ result: out.result, model: out.model, ...(out.repaired.length ? { repaired: out.repaired } : {}), ...(out.parts ? { regrouped: true } : {}), ...(sources.length ? { sources } : {}) });
      }
      const { result, model } = await chatJson({ system: spec.system, user, validate: spec.validate, temperature: 0.6, maxTokens: spec.maxTokens ?? 4000 });
      return NextResponse.json({ result, model, ...(sources.length ? { sources } : {}) });
    } catch (e) {
      await refund(actor, action);
      if (e instanceof ShapeError) return fail(e.status, e.message);
      const err = e instanceof AiError ? e : new AiError(String(e));
      return fail(err.status, err.message, err.status === 503 ? ['AI_API_KEY'] : undefined);
    }
  };
}
export const briefText = (b: unknown) => (typeof b === 'string' ? b : JSON.stringify(b ?? '')).slice(0, 8000);
