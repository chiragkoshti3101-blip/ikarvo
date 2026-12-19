/**
 * SEO agent analysis — pure, dependency-free helpers shared by POST /api/cmo/seo and the
 * CMO chat `search_console` tool. Everything here is deterministic arithmetic over real
 * Search Console rows; the model only writes the article brief *from* these findings.
 */
export type GscRow = { keys?: unknown; clicks?: unknown; impressions?: unknown; ctr?: unknown; position?: unknown };

export type Totals = { clicks: number; impressions: number; ctr: number; position: number };
export type QueryStat = { query: string; clicks: number; impressions: number; ctr: number; position: number };
export type PageStat = { page: string; clicks: number; impressions: number; ctr: number; position: number };
/** A query ranking on page 1–2 but below the top three: small push, meaningful clicks. */
export type Striking = QueryStat & { upside: number };
export type LosingPage = { page: string; clicks: number; impressions: number; previousImpressions: number; change: number; previousPosition: number | null };
export type QuickWin = { kind: 'query' | 'page'; label: string; detail: string; clicks: number; impressions: number; ctr: number; position: number };
export type Deltas = { clicks: number | null; impressions: number | null; ctr: number | null; position: number | null };

export type Findings = {
  totals: Totals | null;
  previous: Totals | null;
  deltas: Deltas;
  striking: Striking[];
  losingPages: LosingPage[];
  quickWins: QuickWin[];
  topQueries: QueryStat[];
  topPages: PageStat[];
  queryCount: number;
  pageCount: number;
};

export const EMPTY_FINDINGS: Findings = { totals: null, previous: null, deltas: { clicks: null, impressions: null, ctr: null, position: null }, striking: [], losingPages: [], quickWins: [], topQueries: [], topPages: [], queryCount: 0, pageCount: 0 };

const n = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r1 = (v: number) => Math.round(v * 10) / 10;
/** CTR is a fraction (0.005 = 0.5%): keep 4 decimals so quick-win thresholds aren't rounded away. */
const r4 = (v: number) => Math.round(v * 10000) / 10000;
const pct = (cur: number, prev: number): number | null => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null);

function totalsOf(row: GscRow | null | undefined): Totals | null {
  if (!row || typeof row !== 'object') return null;
  return { clicks: n(row.clicks), impressions: n(row.impressions), ctr: r4(n(row.ctr)), position: r1(n(row.position)) };
}

/** Rows are usually [{keys:['query'], clicks, impressions, ctr, position}]; tolerate missing/extra fields. */
function queryRows(rows: unknown): QueryStat[] {
  return (Array.isArray(rows) ? rows : []).map(r => {
    if (!r || typeof r !== 'object') return null;
    const o = r as GscRow; const keys = Array.isArray(o.keys) ? o.keys.map(String) : [];
    const query = (keys[0] ?? '').trim(); if (!query) return null;
    return { query, clicks: n(o.clicks), impressions: n(o.impressions), ctr: r4(n(o.ctr)), position: r1(n(o.position)) };
  }).filter((x): x is QueryStat => x !== null);
}
function pageRows(rows: unknown): PageStat[] {
  return (Array.isArray(rows) ? rows : []).map(r => {
    if (!r || typeof r !== 'object') return null;
    const o = r as GscRow; const keys = Array.isArray(o.keys) ? o.keys.map(String) : [];
    const page = (keys[0] ?? '').trim(); if (!page) return null;
    return { page, clicks: n(o.clicks), impressions: n(o.impressions), ctr: r4(n(o.ctr)), position: r1(n(o.position)) };
  }).filter((x): x is PageStat => x !== null);
}

export type AnalyzeInput = { queries?: unknown; pages?: unknown; previousQueries?: unknown; previousPages?: unknown; totals?: GscRow | null; previousTotals?: GscRow | null };

/**
 * Turn raw Search Console rows into the three findings the UI promises:
 * striking-distance queries, pages losing impressions, and quick wins.
 */
export function analyzeSearchConsole(input: AnalyzeInput): Findings {
  const queries = queryRows(input.queries).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
  const pages = pageRows(input.pages).sort((a, b) => b.impressions - a.impressions);
  const prevPages = pageRows(input.previousPages);
  const totals = totalsOf(input.totals); const previous = totalsOf(input.previousTotals);
  const deltas: Deltas = totals && previous
    ? { clicks: pct(totals.clicks, previous.clicks), impressions: pct(totals.impressions, previous.impressions), ctr: r4(totals.ctr - previous.ctr), position: r1(totals.position - previous.position) }
    : { clicks: null, impressions: null, ctr: null, position: null };

  // Striking distance: already on page 1–2 (4–20) with real impressions. Upside = expected extra
  // clicks if the snippet/position moved into the top three, using conservative CTR targets.
  const striking: Striking[] = queries
    .filter(q => q.position >= 4 && q.position <= 20 && q.impressions >= 5)
    .map(q => ({ ...q, upside: Math.round(q.impressions * Math.max(0, (q.position <= 10 ? 0.12 : 0.05) - q.ctr)) }))
    .sort((a, b) => b.upside - a.upside || b.impressions - a.impressions)
    .slice(0, 8);

  // Pages losing impressions: compare the current page rows with the previous 28 days. Pages that
  // dropped out of the current rows entirely count with 0 impressions.
  const prevByPage = new Map(prevPages.map(p => [p.page, p]));
  const curByPage = new Map(pages.map(p => [p.page, p]));
  const allPages = [...new Set([...curByPage.keys(), ...prevByPage.keys()])];
  const losingPages: LosingPage[] = allPages.map(page => {
    const cur = curByPage.get(page); const prev = prevByPage.get(page);
    const curImp = cur?.impressions ?? 0; const prevImp = prev?.impressions ?? 0;
    return { page, clicks: cur?.clicks ?? 0, impressions: curImp, previousImpressions: prevImp, change: curImp - prevImp, previousPosition: prev ? prev.position : null };
  }).filter(x => x.change < 0 && (x.previousImpressions >= 20 || Math.abs(x.change) >= 20))
    .sort((a, b) => a.change - b.change || b.previousImpressions - a.previousImpressions)
    .slice(0, 8);

  // Quick wins: cheap on-page edits with evidence — poor CTR while already ranking, or a page that
  // earns impressions but almost no clicks.
  const quickWins: QuickWin[] = [
    ...queries.filter(q => q.position >= 3 && q.position <= 15 && q.impressions >= 10 && q.ctr < 0.02).slice(0, 4)
      .map(q => ({ kind: 'query' as const, label: q.query, detail: `Ranking ${q.position.toFixed(1)} with ${Math.round(q.impressions)} impressions but only ${(q.ctr * 100).toFixed(1)}% CTR. Rewrite the title and meta description to promise the answer this query asks for.`, clicks: q.clicks, impressions: q.impressions, ctr: q.ctr, position: q.position })),
    ...pages.filter(p => p.position <= 15 && p.impressions >= 30 && p.ctr < 0.01).slice(0, 3)
      .map(p => ({ kind: 'page' as const, label: shortPath(p.page), detail: `${Math.round(p.impressions)} impressions at position ${p.position.toFixed(1)} but ${(p.ctr * 100).toFixed(1)}% CTR. Tighten the snippet and make the H1 match the query language.`, clicks: p.clicks, impressions: p.impressions, ctr: p.ctr, position: p.position })),
  ].slice(0, 6);

  return { totals, previous, deltas, striking, losingPages, quickWins, topQueries: queries.slice(0, 8), topPages: pages.slice(0, 8), queryCount: queries.length, pageCount: pages.length };
}

export function shortPath(page: string): string {
  try { const u = new URL(page); return u.pathname === '/' ? u.hostname : `${u.hostname}${u.pathname}`; } catch { return page.slice(0, 80); }
}

/** The single query worth writing for next, picked deterministically from the findings. */
export function articleTarget(f: Findings): string {
  return f.striking[0]?.query ?? f.quickWins.find(w => w.kind === 'query')?.label ?? f.topQueries[0]?.query ?? '';
}

export type SeoBrief = { title: string; targetQuery: string; angle: string; outline: string[]; intro: string; cta: string; why: string };

/** Prompt for one article brief grounded in the findings. Kept small so provider truncation can't ship a half brief. */
export function briefPrompt(args: { product?: string; category?: string; domain?: string; findings: Findings; language?: string }): { system: string; user: string } {
  const f = args.findings;
  const compact = {
    range: 'last 28 days',
    totals: f.totals, previous: f.previous, deltas: f.deltas,
    striking: f.striking.slice(0, 6).map(s => ({ query: s.query, position: s.position, impressions: s.impressions, ctr: s.ctr, upside: s.upside })),
    losingPages: f.losingPages.slice(0, 5).map(p => ({ page: shortPath(p.page), change: p.change, previousImpressions: p.previousImpressions })),
    quickWins: f.quickWins.slice(0, 5).map(w => ({ label: w.label, detail: w.detail })),
    topQueries: f.topQueries.slice(0, 5).map(q => ({ query: q.query, clicks: q.clicks, impressions: q.impressions, position: q.position })),
  };
  return {
    system: `You are the SEO lead inside Ikarvo's AI CMO. Write ONE article brief from real Search Console data.
Rules: use only the numbers in the data — never invent traffic, positions or competitors. Answer-first, useful, specific; no hype words (revolutionary, game-changing, unlock, unleash, supercharge, 10x). The outline must be concrete sections an editor can follow.
Return strict JSON only: {"title": string (60 chars max, includes the target query naturally), "targetQuery": string (must be one of the striking/short queries in the data), "angle": string (one sentence: the reader, the promise), "outline": [5-7 strings], "intro": string (2-3 sentences opening the article), "cta": string (one sentence), "why": string (one sentence citing the impressions/position/CTR evidence)}.`,
    user: `Product: ${args.product || '(not given)'}\nCategory: ${args.category || '(not given)'}\nSite: ${args.domain || '(not given)'}\nLanguage: ${args.language || 'English'}\n\nSEARCH CONSOLE DATA (28d vs previous 28d):\n${JSON.stringify(compact).slice(0, 4500)}\n\nPick the target query with the best evidence, then write the brief.`,
  };
}

/** Defensive parse of the model's brief: null when the core fields are missing (caller retries once). */
export function normalizeBrief(raw: unknown): SeoBrief | null {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const s = (v: unknown, max = 400) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const title = s(o.title, 120); const targetQuery = s(o.targetQuery ?? o.target_query, 160);
  const outline = (Array.isArray(o.outline) ? o.outline : []).map(x => s(x, 240)).filter(Boolean).slice(0, 8);
  if (title.length < 8 || targetQuery.length < 2 || outline.length < 3) return null;
  return { title, targetQuery, angle: s(o.angle, 400), outline, intro: s(o.intro, 800), cta: s(o.cta, 300), why: s(o.why, 400) };
}

/** Markdown artifact saved to the user's workspace so a brief can be reopened and edited. */
export function briefMarkdown(b: SeoBrief, f: Findings, site: string): string {
  const t = f.totals;
  const meta = t ? `${Math.round(t.clicks)} clicks · ${Math.round(t.impressions)} impressions · ${(t.ctr * 100).toFixed(1)}% CTR · avg position ${t.position.toFixed(1)} (28 days)` : 'Search Console data unavailable';
  return [
    `# ${b.title}`, '',
    `**Target query:** ${b.targetQuery}`,
    `**Property:** ${site}`,
    `**Why now:** ${b.why || 'Striking-distance query from Search Console.'}`, '',
    b.angle ? `**Angle:** ${b.angle}` : '', '',
    '## Outline', ...b.outline.map((x, i) => `${i + 1}. ${x}`),
    '', '## Suggested intro', b.intro || '–', '', '## Call to action', b.cta || '–', '',
    `_Evidence: ${meta}._`,
  ].filter((line, i, all) => !(line === '' && all[i - 1] === '')).join('\n');
}

/** Plain-text summary for the chat tool (compact, factual, no markdown tables). */
export function findingsSummary(f: Findings): string {
  const line = (t: Totals | null) => (t ? `${Math.round(t.clicks)} clicks, ${Math.round(t.impressions)} impressions, ${(t.ctr * 100).toFixed(1)}% CTR, avg position ${t.position.toFixed(1)}` : 'no totals');
  return [
    `Totals (last 28 days): ${line(f.totals)}`,
    f.previous ? `Previous 28 days: ${line(f.previous)}` : '',
    f.deltas.clicks != null ? `Change vs previous: ${f.deltas.clicks > 0 ? '+' : ''}${f.deltas.clicks}% clicks, ${f.deltas.impressions != null ? `${f.deltas.impressions > 0 ? '+' : ''}${f.deltas.impressions}% impressions` : ''}` : '',
    f.striking.length ? `Striking distance: ${f.striking.slice(0, 4).map(s => `"${s.query}" (position ${s.position.toFixed(1)}, ${Math.round(s.impressions)} impressions, ~${s.upside} clicks available)`).join('; ')}` : '',
    f.losingPages.length ? `Pages losing impressions: ${f.losingPages.slice(0, 3).map(p => `${shortPath(p.page)} (${p.change} vs ${Math.round(p.previousImpressions)})`).join('; ')}` : '',
    f.quickWins.length ? `Quick wins: ${f.quickWins.slice(0, 3).map(w => `${w.label} — ${w.detail}`).join(' | ')}` : '',
  ].filter(Boolean).join('\n');
}
